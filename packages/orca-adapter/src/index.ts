import { spawn } from 'node:child_process';
import { dirname, extname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Link } from '@flowagent/core';

const timeoutMs = 10_000;
const outputLimit = 4 * 1024 * 1024;
const cacheLimit = 256;

export type OrcaErrorCode =
  | 'ORCA_DISABLED' | 'ORCA_NOT_FOUND' | 'ORCA_TIMEOUT' | 'ORCA_SPAWN_FAILED'
  | 'ORCA_EXIT_NONZERO' | 'ORCA_OUTPUT_LIMIT' | 'ORCA_BAD_JSON' | 'ORCA_BAD_RESPONSE'
  | 'ORCA_REJECTED' | 'ORCA_INVALID_ARGUMENT';
export type OrcaFailure = {
  ok: false;
  error: { code: OrcaErrorCode; exitCode?: number; orcaCode?: string };
};
export type OrcaResult<T> = { ok: true; result: T } | OrcaFailure;
export type OrcaBot = { name: string };
export type OrcaItem = { number: number; title: string; status: string };
export type OrcaItemPage = { items: OrcaItem[]; nextCursor?: string };

type Execution = OrcaResult<{ stdout: string; exitCode: number | null }>;
export type OrcaExecutor = (args: readonly string[], env: NodeJS.ProcessEnv) => Promise<Execution>;
type AdapterOptions = {
  disabled?: boolean;
  env?: NodeJS.ProcessEnv;
  ttlMs?: number;
  now?: () => number;
  execute?: OrcaExecutor;
};

function failure(code: OrcaErrorCode, details: Omit<OrcaFailure['error'], 'code'> = {}): OrcaFailure {
  return { ok: false, error: { code, ...details } };
}
const success = <T>(result: T): OrcaResult<T> => ({ ok: true, result });
const nonempty = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}
function item(value: unknown): OrcaItem | undefined {
  const row = record(value);
  if (row && typeof row.number === 'number' && Number.isSafeInteger(row.number) && row.number > 0 &&
      typeof row.title === 'string' && nonempty(row.status)) {
    return { number: row.number, title: row.title, status: row.status };
  }
  return undefined;
}
function rows<T>(value: unknown, select: (row: unknown) => T | undefined): T[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const selected: T[] = [];
  for (const row of value) {
    const entry = select(row);
    if (entry === undefined) return undefined;
    selected.push(entry);
  }
  return selected;
}

type Executable = OrcaResult<string | null>;
type Deadline = { at: number; timedOut: boolean };

function expired(deadline: Deadline): boolean {
  if (performance.now() >= deadline.at) deadline.timedOut = true;
  return deadline.timedOut;
}

async function executable(env: NodeJS.ProcessEnv, deadline: Deadline): Promise<Executable> {
  const windows = process.platform === 'win32';
  const override = env.FLOWAGENT_ORCA_BIN;
  const name = windows ? (override ? (extname(override) ? override : override + '.exe') : 'orca.exe')
    : override || 'orca';
  if (windows && extname(name).toLowerCase() !== '.exe') return success(null);
  if (isAbsolute(name)) return success(name);
  if (dirname(name) !== '.' || name.includes('/') || (windows && /[\\:]/u.test(name))) {
    return success(resolve(name));
  }
  // Racing stat() in this process would leave its libuv request alive after the result,
  // preventing the CLI from exiting. Isolate filesystem probes in a killable Node process.
  const helper = fileURLToPath(new URL('./resolve-bin.js', import.meta.url));
  const lookup = await runProcess(process.execPath, [helper, name], env, deadline);
  if (!lookup.ok) return lookup;
  if (lookup.result.exitCode !== 0) return failure('ORCA_SPAWN_FAILED');
  const path: unknown = JSON.parse(lookup.result.stdout);
  return path === null || (typeof path === 'string' && isAbsolute(path))
    ? success(path) : failure('ORCA_SPAWN_FAILED');
}

function runProcess(bin: string, args: readonly string[], env: NodeJS.ProcessEnv, deadline: Deadline): Promise<Execution> {
  if (expired(deadline)) return Promise.resolve(failure('ORCA_TIMEOUT'));
  return new Promise<Execution>(resolve => {
    const child = spawn(bin, args, { env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const chunks: Buffer[] = [];
    let bytes = 0;
    let done = false;
    function finish(result: Execution, kill = false) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (kill) {
        child.stdout.destroy();
        try { child.kill('SIGKILL'); } catch { /* The timeout/limit remains the primary failure. */ }
        child.unref();
      }
      resolve(result);
    }
    const timeout = () => {
      deadline.timedOut = true;
      finish(failure('ORCA_TIMEOUT'), true);
    };
    const timer = setTimeout(timeout, Math.max(0, Math.ceil(deadline.at - performance.now())));
    child.stdout.on('data', (chunk: Buffer) => {
      if (done) return;
      if (expired(deadline)) return timeout();
      bytes += chunk.length;
      if (bytes > outputLimit) finish(failure('ORCA_OUTPUT_LIMIT'), true);
      else chunks.push(chunk);
    });
    child.on('error', (error: NodeJS.ErrnoException) => {
      if (expired(deadline)) return timeout();
      finish(failure(error.code === 'ENOENT' ? 'ORCA_NOT_FOUND' : 'ORCA_SPAWN_FAILED'));
    });
    child.stdout.on('error', () => finish(failure('ORCA_SPAWN_FAILED'), true));
    child.on('close', exitCode => {
      if (expired(deadline)) return timeout();
      finish(success({ stdout: Buffer.concat(chunks).toString('utf8'), exitCode }));
    });
  });
}

function subprocessExecutor(ttl: number, now: () => number) {
  let cached: { bin: Executable; expires?: number } | undefined;
  let pending: Promise<Executable> | undefined;

  function lookup(env: NodeJS.ProcessEnv, deadline: Deadline): Promise<Executable> {
    if (pending) return pending;
    if (cached && (cached.expires === undefined || now() < cached.expires)) {
      return Promise.resolve(cached.bin);
    }
    cached = undefined;
    // A shared lookup always has the same or an earlier deadline than its callers.
    pending = executable(env, deadline).then(bin => {
      if (bin.ok && bin.result) cached = { bin };
      else if (ttl > 0 && (bin.ok || bin.error.code === 'ORCA_NOT_FOUND' || bin.error.code === 'ORCA_TIMEOUT')) {
        cached = { bin, expires: now() + ttl };
      }
      return bin;
    }).finally(() => { pending = undefined; });
    return pending;
  }

  return async (args: readonly string[], env: NodeJS.ProcessEnv): Promise<{ execution: Execution; cacheResponse: boolean }> => {
    const deadline = { at: performance.now() + timeoutMs, timedOut: false };
    const bin = await lookup(env, deadline);
    // Discovery failures already share one expiry; a per-command cache would extend it.
    if (!bin.ok) return { execution: bin, cacheResponse: false };
    if (expired(deadline)) return { execution: failure('ORCA_TIMEOUT'), cacheResponse: false };
    if (!bin.result) return { execution: failure('ORCA_NOT_FOUND'), cacheResponse: false };
    const execution = await runProcess(bin.result, args, env, deadline);
    const missing = !execution.ok && execution.error.code === 'ORCA_NOT_FOUND';
    // An older concurrent spawn must not invalidate a more recent lookup.
    if (missing && cached?.bin === bin) cached = undefined;
    return { execution, cacheResponse: !missing };
  };
}

function decode<T>(execution: Execution, select: (result: unknown) => T | undefined): OrcaResult<T> {
  if (!execution.ok) return execution;
  const { stdout, exitCode } = execution.result;
  const details = exitCode === null || exitCode === 0 ? {} : { exitCode };
  const bad = (code: OrcaErrorCode) => exitCode === 0 ? failure(code) : failure('ORCA_EXIT_NONZERO', details);
  let envelope: Record<string, unknown> | undefined;
  try { envelope = record(JSON.parse(stdout)); }
  catch { return bad('ORCA_BAD_JSON'); }
  if (envelope?.ok === false) {
    const code = record(envelope.error)?.code;
    const orcaCode = typeof code === 'string' && /^[a-z0-9_]{1,80}$/iu.test(code) ? code : undefined;
    return failure('ORCA_REJECTED', { ...details, ...(orcaCode ? { orcaCode } : {}) });
  }
  if (envelope?.ok !== true || exitCode !== 0) return bad('ORCA_BAD_RESPONSE');
  const result = select(envelope.result);
  return result === undefined ? failure('ORCA_BAD_RESPONSE') : success(result);
}

export function createOrcaAdapter(options: AdapterOptions = {}) {
  const env = { ...(options.env ?? process.env) };
  const disabled = options.disabled || env.FLOWAGENT_ORCA?.toLowerCase() === 'off';
  const requestedTtl = options.ttlMs ?? 10_000;
  const ttl = Number.isFinite(requestedTtl) && requestedTtl > 0 ? requestedTtl : 0;
  const now = options.now ?? (() => performance.now());
  const run = subprocessExecutor(ttl, now);
  const cache = new Map<string, { expires: number; result: OrcaResult<unknown> }>();
  const pending = new Map<string, Promise<OrcaResult<unknown>>>();

  async function read<T>(args: readonly string[], select: (result: unknown) => T | undefined): Promise<OrcaResult<T>> {
    if (disabled) return failure('ORCA_DISABLED');
    try {
      const key = JSON.stringify(args);
      const time = now();
      for (const [entry, hit] of cache) if (time >= hit.expires) cache.delete(entry);
      const cached = cache.get(key);
      if (cached) return cached.result as OrcaResult<T>;
      const inFlight = pending.get(key);
      if (inFlight) return await inFlight as OrcaResult<T>;
      const request = (async () => {
        const { execution, cacheResponse } = options.execute
          ? { execution: await options.execute(args, env), cacheResponse: true }
          : await run(args, env);
        const result = decode(execution, select);
        if (cacheResponse && ttl > 0) {
          if (cache.size >= cacheLimit) cache.delete(cache.keys().next().value!);
          cache.set(key, { expires: now() + ttl, result });
        }
        return result;
      })();
      pending.set(key, request);
      try { return await request; }
      finally { pending.delete(key); }
    } catch {
      return failure('ORCA_SPAWN_FAILED');
    }
  }

  return {
    listBots(): Promise<OrcaResult<OrcaBot[]>> {
      return read(['bot', 'list', '--json'], result => rows(record(result)?.bots, row => {
        const name = record(row)?.name;
        return nonempty(name) ? { name } : undefined;
      }));
    },
    showItem(ref: Link['ref']): Promise<OrcaResult<OrcaItem>> {
      const number = typeof ref === 'string' && /^\d+$/u.test(ref) ? Number(ref) : ref;
      if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1) {
        return Promise.resolve(failure('ORCA_INVALID_ARGUMENT'));
      }
      return read(['bot', 'item', 'show', String(number), '--json'], result => {
        const row = item(record(result)?.item);
        return row?.number === number ? row : undefined;
      });
    },
    listItems(bot: string, cursor?: string): Promise<OrcaResult<OrcaItemPage>> {
      // Do not let user-supplied values be interpreted as Orca flags.
      if (!nonempty(bot) || bot.startsWith('-') || (cursor !== undefined && (!nonempty(cursor) || cursor.startsWith('-')))) {
        return Promise.resolve(failure('ORCA_INVALID_ARGUMENT'));
      }
      return read(['bot', 'item', 'list', '--bot', bot, ...(cursor === undefined ? [] : ['--cursor', cursor]), '--json'], result => {
        const page = record(result);
        const items = rows(page?.items, item);
        const next = page?.nextCursor;
        if (!items || (next !== undefined && next !== null && !nonempty(next))) return undefined;
        return { items, ...(next ? { nextCursor: next } : {}) };
      });
    },
  };
}
