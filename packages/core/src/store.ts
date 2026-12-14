import { createHash, randomInt, randomUUID } from 'node:crypto';
import { link, lstat, mkdir, open, readFile, readdir, rename, rm, rmdir, stat, unlink } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { homedir, hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { initialize, transition, verifyVersion } from './engine.js';
import type { Action } from './engine.js';
import { emptyConditions, emptyLayout, emptyRoles, FlowError, own, schemaVersion } from './model.js';
import type { Condition, Conditions, Flow, FlowNode, Layout, Link, PresetRules, References, Role, Roles, Run, RunMeta, RunRulesView, State, WriteOptions } from './model.js';
import { assertId, checkFlow, normalizePresetRulesText, parseConditions, parseFlow, parseHistoryEntry, parseLayout, parsePresetRules, parseRoles, parseRunMeta, parseState, requireValidFlow } from './validate.js';

const errno = (e: unknown): string | undefined => (e as NodeJS.ErrnoException | undefined)?.code;
const absent = (e: unknown): boolean => errno(e) === 'ENOENT';
const json = (value: unknown): string => JSON.stringify(value, null, 2) + '\n';

async function io<T>(path: string, operation: () => Promise<T>): Promise<T> {
  try { return await operation(); }
  catch (e) {
    if (e instanceof FlowError) throw e;
    throw new FlowError('IO_ERROR', { path, systemCode: errno(e) });
  }
}

export async function readJson(path: string): Promise<unknown> {
  const raw = await readText(path);
  return decode(raw, path);
}
function decode(raw: string, path: string, line?: number): unknown {
  try { return JSON.parse(raw.replace(/^\uFEFF/u, '')); }
  catch { throw new FlowError('INVALID_JSON', { path, line }); }
}
export async function readText(path: string): Promise<string> {
  try { return await readFile(path, 'utf8'); }
  catch (e) {
    if (absent(e)) throw new FlowError('NOT_FOUND', { path });
    throw new FlowError('IO_ERROR', { path, systemCode: errno(e) });
  }
}
async function optionalText(path: string): Promise<string | undefined> {
  try { return await readText(path); }
  catch (e) {
    if (e instanceof FlowError && e.code === 'NOT_FOUND') return undefined;
    throw e;
  }
}
async function exists(path: string, includeDanglingLinks = false): Promise<boolean> {
  return io(path, async () => {
    try { await (includeDanglingLinks ? lstat : stat)(path); return true; }
    catch (e) { if (absent(e)) return false; throw e; }
  });
}
async function ensureDir(path: string): Promise<void> {
  await io(path, () => mkdir(path, { recursive: true }));
}

type Lease = () => Promise<void>;
type LockOwner = { token: string; pid: number; hostname: string; createdAt: string };

// Check every 25 ms with jitter, wait at most 12 s, and consider a lock
// stale after 10 s. Only a provably dead local process can be reaped:
// a paused owner can resume but a dead one cannot. PID reuse may make us
// conservatively treat a dead owner's lock as live and time out.
const staleMs = 10_000;
const localHost = hostname();

async function readLock(path: string): Promise<LockOwner | undefined> {
  const raw = await optionalText(path);
  if (raw === undefined) return undefined;
  try {
    const owner = JSON.parse(raw) as Partial<LockOwner> | null;
    if (owner && typeof owner.token === 'string' && owner.token.length > 0 &&
        typeof owner.pid === 'number' && Number.isSafeInteger(owner.pid) && owner.pid > 0 &&
        typeof owner.hostname === 'string' && typeof owner.createdAt === 'string' &&
        Number.isFinite(Date.parse(owner.createdAt))) return owner as LockOwner;
  } catch {
    // An empty, partial or legacy lock has no provable owner; do not reap it.
  }
  return undefined;
}

async function removeLockFile(path: string): Promise<void> {
  try { await unlink(path); }
  catch (e) { if (!absent(e)) throw e; }
}

async function restorePresetSidecar(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try { await rename(from, to); return; }
    catch (error) {
      const code = errno(error);
      if (attempt === 3 || (code !== 'EBUSY' && code !== 'EPERM' && code !== 'EACCES')) throw error;
      await delay(25 * (attempt + 1));
    }
  }
}

async function rollbackNewPresetSidecar(path: string, lease: Lease): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    await lease();
    try { await removeLockFile(path); return; }
    catch (error) {
      const code = errno(error);
      if (attempt === 3 || (code !== 'EBUSY' && code !== 'EPERM' && code !== 'EACCES')) throw error;
      await delay(25 * (attempt + 1));
    }
  }
}

async function cleanAfter<T>(work: () => Promise<T>, cleanup: () => Promise<void>): Promise<T> {
  let result: T;
  try { result = await work(); }
  catch (e) {
    // A secondary cleanup failure must not hide the original I/O error.
    await cleanup().catch(() => {});
    throw e;
  }
  await cleanup();
  return result;
}

async function writeLockIdentity(handle: FileHandle, identity: string): Promise<void> {
  await cleanAfter(async () => {
    await handle.writeFile(identity);
    await handle.sync();
  }, () => handle.close());
}

async function publishWithoutLink(path: string, identity: string): Promise<boolean> {
  let handle: FileHandle;
  try { handle = await open(path, 'wx', 0o600); }
  catch (e) {
    if (errno(e) === 'EEXIST') return false;
    throw e;
  }
  // This filesystem cannot publish by hard link. Exclusive open establishes
  // ownership, so an ordinary write error can remove the incomplete lock.
  // A crash between exclusive creation and identity write can still leave
  // an unknown lock in this fallback; automatic takeover remains forbidden.
  try { await writeLockIdentity(handle, identity); }
  catch (e) {
    await removeLockFile(path).catch(() => {});
    throw e;
  }
  return true;
}

async function createLock(path: string): Promise<string | undefined> {
  // Skip staging on known contention. A race after this check is resolved
  // by the atomic, non-replacing link, not by the check itself.
  if (await exists(path)) return undefined;
  const owner: LockOwner = {
    token: randomUUID(), pid: process.pid, hostname: localHost, createdAt: new Date().toISOString(),
  };
  const temporary = path + '.' + owner.token + '.tmp';
  const identity = JSON.stringify(owner);
  const handle = await open(temporary, 'wx', 0o600);
  let published = false;
  let fallback = false;
  try {
    await cleanAfter(async () => {
      await writeLockIdentity(handle, identity);
      try {
        await link(temporary, path);
        published = true;
      } catch (e) {
        const code = errno(e);
        if (code === 'EEXIST') return;
        if (code !== 'EPERM' && code !== 'ENOTSUP' && code !== 'EXDEV') throw e;
        fallback = true;
      }
    }, () => removeLockFile(temporary));
  } catch (e) {
    // If post-publication cleanup failed, do not strand an acquired lock
    // when the caller will receive an error instead of its token.
    if (published) await removeOwnedLock(path, owner.token).catch(() => {});
    throw e;
  }
  if (published || (fallback && await publishWithoutLink(path, identity))) return owner.token;
  return undefined;
}

async function removeOwnedLock(path: string, token: string): Promise<void> {
  if ((await readLock(path))?.token !== token) return;
  await removeLockFile(path);
}

async function expiredLocalOwner(path: string): Promise<LockOwner | undefined> {
  if (Date.now() - (await stat(path)).mtimeMs <= staleMs) return undefined;
  const owner = await readLock(path);
  // The file may have been replaced between stat and read. Check the
  // timestamp tied to this token as well, not an older lock's mtime.
  if (owner?.hostname !== localHost || Date.now() - Date.parse(owner.createdAt) <= staleMs) return undefined;
  try { process.kill(owner.pid, 0); }
  catch (e) { if (errno(e) === 'ESRCH') return owner; }
  return undefined;
}

async function evictStale(path: string): Promise<void> {
  if (!await expiredLocalOwner(path)) return;
  // Serialize reapers so two contenders cannot both unlink a dead owner's
  // lock. A reaper that itself crashes is recovered by the same protocol.
  const guard = path + '.reap';
  const token = await createLock(guard);
  if (token === undefined) {
    await evictStale(guard);
    return;
  }
  try {
    const owner = await expiredLocalOwner(path);
    if (owner) await removeOwnedLock(path, owner.token);
  } finally {
    await removeOwnedLock(guard, token);
  }
}

function locked<T>(path: string, work: (lease: Lease) => Promise<T>): Promise<T> {
  return io(path, () => withLease(path, work));
}
function lockTimeout(path: string, owner: LockOwner | undefined): FlowError {
  return new FlowError('LOCK_TIMEOUT', { path, lockPath: path, holderUnknown: owner === undefined });
}
async function withLease<T>(path: string, work: (lease: Lease) => Promise<T>): Promise<T> {
  const deadline = performance.now() + 12_000;
  let token: string | undefined;
  for (;;) {
    token = await createLock(path);
    if (token !== undefined) break;
    try { await evictStale(path); }
    catch (e) { if (!absent(e)) throw e; }
    if (performance.now() >= deadline) throw lockTimeout(path, await readLock(path));
    await delay(25 + randomInt(16));
  }
  const lease: Lease = async () => {
    const owner = await readLock(path);
    if (owner?.token !== token) throw lockTimeout(path, owner);
  };
  try {
    await lease();
    return await work(lease);
  } finally {
    await removeOwnedLock(path, token);
  }
}

type FileWrite = { path: string; text: string };
async function commit(writes: FileWrite[], lease?: Lease, published?: (path: string) => void): Promise<void> {
  const staged: { path: string; temporary: string; published?: boolean }[] = [];
  await cleanAfter(async () => {
    for (const file of writes) {
      const temporary = file.path + '.' + randomUUID() + '.tmp';
      const fd = await io(file.path, () => open(temporary, 'wx', 0o600));
      staged.push({ path: file.path, temporary });
      try {
        await io(file.path, async () => {
          await fd.writeFile(file.text);
          await fd.sync();
        });
      } finally {
        await fd.close();
      }
    }
    for (const file of staged) {
      await lease?.();
      await io(file.path, () => rename(file.temporary, file.path));
      file.published = true;
      published?.(file.path);
    }
  }, async () => {
    const results = await Promise.allSettled(staged.filter(file => !file.published).map(({ temporary }) =>
      io(temporary, () => rm(temporary, { force: true }))));
    for (const result of results) if (result.status === 'rejected') throw result.reason;
  });
}

// Quote strong tags so the exact value can be echoed in If-Match. Frame the
// inputs to distinguish absent files and the boundaries of the preset pair.
function revision(...files: (Buffer | undefined)[]): string {
  const hash = createHash('sha256');
  if (files.length === 1 && files[0] !== undefined) {
    return '"' + hash.update(files[0]).digest('hex') + '"';
  }
  for (const file of files) {
    hash.update(file === undefined ? '-:' : file.length + ':');
    if (file !== undefined) hash.update(file);
  }
  return '"' + hash.digest('hex') + '"';
}
async function optionalBytes(path: string): Promise<Buffer | undefined> {
  return io(path, async () => {
    try { return await readFile(path); }
    catch (e) { if (absent(e)) return undefined; throw e; }
  });
}
/** A trimmed title or name of 1 to 80 code points. */
function shortName(value: string, field: string): string {
  const name = value.trim();
  if (!name || [...name].length > 80) throw new FlowError('INVALID_ARGUMENT', { field });
  return name;
}
function verifyRevision(actual: string, expected?: string): void {
  if (expected !== undefined && actual !== expected) throw new FlowError('REVISION_CONFLICT');
}
async function librarySnapshot<T>(path: string, empty: T, parse: (value: unknown) => T, expected?: string) {
  const raw = await optionalBytes(path);
  const etag = revision(raw ?? Buffer.from(json(empty)));
  verifyRevision(etag, expected);
  return { library: raw === undefined ? empty : parse(decode(raw.toString('utf8'), path)), etag };
}

export type Preset = { flow: Flow; layout: Layout };
type PresetWithOptionalLayout = { flow: Flow; layout: Layout | null };
type NewRun = WriteOptions & { presetId: string; entry: string; title?: string; links?: Link[]; showPresetRules?: boolean };
const emptyPresetRules: PresetRules = { schemaVersion, version: 0, text: '' };
const rulesRevision = (raw?: Buffer) => raw === undefined ? 'none' : revision(raw);
const absentRulesEtag = revision(Buffer.from(json(emptyPresetRules)));

export class Store {
  readonly home: string;
  constructor(home = process.env.FLOWAGENT_HOME || join(homedir(), '.flowagent')) {
    this.home = resolve(home);
  }

  private get presetsDir(): string { return join(this.home, 'presets'); }
  private get runsDir(): string { return join(this.home, 'runs'); }
  private runDir(id: string): string {
    assertId(id);
    return join(this.runsDir, id);
  }
  private presetPaths(id: string) {
    assertId(id);
    return {
      flow: join(this.presetsDir, id + '.json'),
      layout: join(this.presetsDir, id + '.layout.json'),
      rules: join(this.presetsDir, id + '.rules.json'),
      lock: join(this.presetsDir, '.' + id + '.lock'),
      recovery: join(this.presetsDir, '.' + id + '.recovering'),
    };
  }

  private async requirePresetRecovered(id: string) {
    const { recovery } = this.presetPaths(id);
    const rulesPath = join(recovery, 'rules.json');
    const layoutPath = join(recovery, 'layout.json');
    const [rulesPending, layoutPending] = await Promise.all([exists(rulesPath), exists(layoutPath)]);
    if (rulesPending || layoutPending) throw new FlowError('PRESET_RECOVERY_REQUIRED', {
      id, ...(rulesPending ? { rulesPath } : {}), ...(layoutPending ? { layoutPath } : {}),
    });
  }

  private presetCleanupPath() { return join(this.presetsDir, '.' + randomUUID() + '.deleting'); }

  readRolesSnapshot(expected?: string) {
    return librarySnapshot(join(this.home, 'roles.json'), emptyRoles(), parseRoles, expected);
  }
  async readRoles(): Promise<Roles> {
    const path = join(this.home, 'roles.json');
    const raw = await optionalText(path);
    return raw === undefined ? emptyRoles() : parseRoles(decode(raw, path));
  }
  readConditionsSnapshot(expected?: string) {
    return librarySnapshot(join(this.home, 'conditions.json'), emptyConditions(), parseConditions, expected);
  }
  async readConditions(): Promise<Conditions> {
    const path = join(this.home, 'conditions.json');
    const raw = await optionalText(path);
    return raw === undefined ? emptyConditions() : parseConditions(decode(raw, path));
  }
  async setCondition(id: string, patch: Partial<Pick<Condition, 'name' | 'value'>>, options: { onlyNew?: boolean; expectedRevision?: string } = {}): Promise<Condition> {
    assertId(id);
    const { onlyNew, expectedRevision } = options;
    if (!await exists(this.home)) verifyRevision(revision(Buffer.from(json(emptyConditions()))), expectedRevision);
    await ensureDir(this.home);
    return locked(join(this.home, '.conditions.lock'), async lease => {
      const { library } = await this.readConditionsSnapshot(expectedRevision);
      const before = own(library.conditions, id);
      if (before && onlyNew) throw new FlowError('EXISTS', { id });
      if (!before && !onlyNew) throw new FlowError('NOT_FOUND', { object: 'condition', id });
      const next = parseConditions({ schemaVersion, conditions: {
        ...library.conditions, [id]: { type: 'bool', value: false, ...before, ...patch },
      } });
      await commit([{ path: join(this.home, 'conditions.json'), text: json(next) }], lease);
      return next.conditions[id]!;
    });
  }
  async removeCondition(id: string, expectedRevision?: string): Promise<References> {
    assertId(id);
    if (!await exists(this.home)) {
      await this.readConditionsSnapshot(expectedRevision);
      throw new FlowError('NOT_FOUND', { object: 'condition', id });
    }
    return locked(join(this.home, '.conditions.lock'), async lease => {
      const { library } = await this.readConditionsSnapshot(expectedRevision);
      if (!own(library.conditions, id)) throw new FlowError('NOT_FOUND', { object: 'condition', id });
      const referencedBy = (await this.readReferences('conditions', id)).get(id) ?? { presets: [], runs: [] };
      delete library.conditions[id];
      await commit([{ path: join(this.home, 'conditions.json'), text: json(library) }], lease);
      return referencedBy;
    });
  }
  async setRole(id: string, patch: Partial<Role>, expectedRevision?: string): Promise<Role> {
    assertId(id);
    if (!await exists(this.home)) verifyRevision(revision(Buffer.from(json(emptyRoles()))), expectedRevision);
    await ensureDir(this.home);
    return locked(join(this.home, '.roles.lock'), async lease => {
      const { library: roles } = await this.readRolesSnapshot(expectedRevision);
      const previous = own(roles.roles, id) ?? { name: id, color: '#808080', binding: { type: 'none' } as const };
      const next = parseRoles({ schemaVersion, roles: { ...roles.roles, [id]: { ...previous, ...patch } } });
      await commit([{ path: join(this.home, 'roles.json'), text: json(next) }], lease);
      return next.roles[id]!;
    });
  }
  async removeRole(id: string, expectedRevision?: string): Promise<string[]> {
    assertId(id);
    if (!await exists(this.home)) {
      await this.readRolesSnapshot(expectedRevision);
      throw new FlowError('NOT_FOUND', { object: 'role', id });
    }
    return locked(join(this.home, '.roles.lock'), async lease => {
      const { library: roles } = await this.readRolesSnapshot(expectedRevision);
      if (!own(roles.roles, id)) throw new FlowError('NOT_FOUND', { object: 'role', id });
      const referencedBy = (await this.listPresets())
        .filter(({ nodes }) => Object.values(nodes).some(n => n.roles.includes(id)))
        .map(f => f.id);
      delete roles.roles[id];
      await commit([{ path: join(this.home, 'roles.json'), text: json(roles) }], lease);
      return referencedBy;
    });
  }

  private async presetBytes(id: string) {
    const { flow, layout } = this.presetPaths(id);
    return Promise.all([optionalBytes(flow), optionalBytes(layout)]);
  }
  private decodePreset(id: string, bytes: readonly (Buffer | undefined)[], tolerateLayoutErrors: boolean): PresetWithOptionalLayout {
    const paths = this.presetPaths(id);
    const [rawFlow, rawLayout] = bytes;
    if (rawFlow === undefined) throw new FlowError('NOT_FOUND', { path: paths.flow });
    const flow = parseFlow(decode(rawFlow.toString('utf8'), paths.flow));
    if (flow.id !== id) throw new FlowError('INVALID_DATA', { field: 'id', id, actual: flow.id });
    try {
      return { flow, layout: rawLayout === undefined ? null : parseLayout(decode(rawLayout.toString('utf8'), paths.layout), flow) };
    } catch (error) {
      if (!tolerateLayoutErrors || !(error instanceof FlowError)) throw error;
      return { flow, layout: null };
    }
  }
  async readPresetSnapshot(id: string, tolerateLayoutErrors = false, includeRulesRevision = false) {
    const paths = this.presetPaths(id);
    if (!await exists(this.presetsDir)) throw new FlowError('NOT_FOUND', { object: 'preset', id });
    return locked(paths.lock, async () => {
      const bytes = await this.presetBytes(id);
      const preset = this.decodePreset(id, bytes, tolerateLayoutErrors);
      if (includeRulesRevision) await this.requirePresetRecovered(id);
      return { preset, etag: revision(...bytes),
        rulesRevision: includeRulesRevision ? rulesRevision(await optionalBytes(paths.rules)) : undefined };
    });
  }
  readPreset(id: string): Promise<Preset>;
  readPreset(id: string, options: { tolerateLayoutErrors: true }): Promise<PresetWithOptionalLayout>;
  async readPreset(id: string, options?: { tolerateLayoutErrors: true }): Promise<PresetWithOptionalLayout> {
    const { preset } = await this.readPresetSnapshot(id, options?.tolerateLayoutErrors);
    return options?.tolerateLayoutErrors ? preset : { ...preset, layout: preset.layout ?? emptyLayout() };
  }
  private async presetRulesSnapshot(id: string) {
    const paths = this.presetPaths(id);
    if (!await exists(paths.flow)) return undefined;
    await this.requirePresetRecovered(id);
    const raw = await optionalBytes(paths.rules);
    return {
      rules: raw === undefined ? { ...emptyPresetRules } : parsePresetRules(decode(raw.toString('utf8'), paths.rules)),
      etag: raw === undefined ? absentRulesEtag : revision(raw),
    };
  }
  private async findPresetRules(id: string) {
    const paths = this.presetPaths(id);
    if (!await exists(this.presetsDir)) return undefined;
    return locked(paths.lock, () => this.presetRulesSnapshot(id));
  }
  async readPresetRules(id: string) {
    const snapshot = await this.findPresetRules(id);
    if (!snapshot) throw new FlowError('NOT_FOUND', { object: 'preset', id });
    return snapshot;
  }
  async setPresetRules(id: string, text: unknown, expectedRevision?: string) {
    const paths = this.presetPaths(id);
    const missing = () => new FlowError('NOT_FOUND', { object: 'preset', id });
    if (!await exists(this.presetsDir)) throw missing();
    return locked(paths.lock, async lease => {
      const snapshot = await this.presetRulesSnapshot(id);
      if (!snapshot) throw missing();
      verifyRevision(snapshot.etag, expectedRevision);
      const next = normalizePresetRulesText(text);
      if (next === snapshot.rules.text) return snapshot;
      const rules = parsePresetRules({ schemaVersion, version: snapshot.rules.version + 1, text: next });
      const serialized = json(rules);
      await commit([{ path: paths.rules, text: serialized }], lease);
      return { rules, etag: revision(Buffer.from(serialized)) };
    });
  }
  private async names(path: string) {
    return io(path, async () => {
      try { return await readdir(path, { withFileTypes: true }); }
      catch (e) { if (absent(e)) return []; throw e; }
    });
  }
  async listPresetIds(): Promise<string[]> {
    return (await this.names(this.presetsDir))
      .filter(e => e.isFile() && /^[a-z0-9][a-z0-9_-]{0,63}\.json$/u.test(e.name))
      .map(e => e.name.slice(0, -5)).sort();
  }
  async listPresets(): Promise<Flow[]> {
    const flows: Flow[] = [];
    for (const id of await this.listPresetIds()) flows.push((await this.readPreset(id)).flow);
    return flows;
  }
  async applyPreset(value: unknown, layoutValue?: unknown, onlyNew = false, expectedRevision?: string) {
    const { preset } = await this.applyPresetWithRevision(value, layoutValue, onlyNew, expectedRevision);
    return preset;
  }
  async applyPresetWithRevision(value: unknown, layoutValue?: unknown, onlyNew = false, expectedRevision?: string) {
    return this.writePreset(value, layoutValue, onlyNew, expectedRevision);
  }
  async importPreset(value: unknown, layoutValue: unknown, rulesText?: string): Promise<Preset> {
    const rules = rulesText === undefined ? undefined : parsePresetRules({ schemaVersion, version: 1, text: rulesText });
    return (await this.writePreset(value, layoutValue, true, undefined, rules)).preset;
  }
  private async writePreset(value: unknown, layoutValue: unknown, onlyNew: boolean, expectedRevision?: string, rules?: PresetRules) {
    const flow = parseFlow(value);
    const paths = this.presetPaths(flow.id);
    if (expectedRevision !== undefined && !await exists(this.presetsDir)) throw new FlowError('REVISION_CONFLICT');
    await ensureDir(this.presetsDir);
    return locked(paths.lock, async lease => {
      if (onlyNew) {
        const main = await io(paths.flow, () => lstat(paths.flow).catch(error => {
          if (absent(error)) return undefined;
          throw error;
        }));
        if (main && !main.isFile()) throw new FlowError('INVALID_DATA', { field: 'preset', id: flow.id, path: paths.flow });
      }
      const rawFlow = await optionalBytes(paths.flow);
      if (expectedRevision !== undefined && rawFlow === undefined) throw new FlowError('REVISION_CONFLICT');
      if (onlyNew) {
        if (rawFlow !== undefined) {
          // Existing sidecars are not needed to classify the main file, and are never repaired here.
          requireValidFlow(this.decodePreset(flow.id, [rawFlow], false).flow, emptyRoles());
          throw new FlowError('EXISTS', { id: flow.id });
        }
        for (const path of [paths.layout, paths.rules, paths.recovery]) {
          if (await exists(path, true)) throw new FlowError('REVISION_CONFLICT', { id: flow.id, path });
        }
      }
      const bytes = [rawFlow, rawFlow === undefined ? undefined : await optionalBytes(paths.layout)] as const;
      verifyRevision(revision(...bytes), expectedRevision);
      if (rawFlow !== undefined) await this.requirePresetRecovered(flow.id);
      const report = requireValidFlow(flow, await this.readRoles(), undefined, await this.readConditions());
      let layout: Layout;
      if (layoutValue !== undefined) layout = parseLayout(layoutValue, flow);
      else if (rawFlow !== undefined) layout = parseLayout(this.decodePreset(flow.id, bytes, false).layout ?? emptyLayout(), flow);
      else layout = emptyLayout();
      const clearSidecars = async () => {
        const results = await Promise.allSettled([paths.layout, paths.rules].map(path => io(path, () => removeLockFile(path))));
        for (const result of results) if (result.status === 'rejected') throw result.reason;
      };
      if (rawFlow === undefined && !onlyNew) {
        // With no flow, sidecars belong to an interrupted creation or an old deletion.
        // Detach a committed deletion's residue before publishing this ID again.
        await lease();
        if (await exists(paths.recovery)) await io(paths.recovery, () => rename(paths.recovery, this.presetCleanupPath()));
        await clearSidecars();
      }
      const flowText = json(flow);
      const layoutText = json(layout);
      const writes = [{ path: paths.layout, text: layoutText }];
      if (rules) writes.push({ path: paths.rules, text: json({ ...rules, version: 1 }) });
      writes.push({ path: paths.flow, text: flowText });
      const published: string[] = [];
      try { await commit(writes, lease, onlyNew ? path => published.push(path) : undefined); }
      catch (error) {
        if (onlyNew && !published.includes(paths.flow)) {
          const cleanupPendingPaths: string[] = [];
          for (const path of published) {
            try { await rollbackNewPresetSidecar(path, lease); }
            catch { cleanupPendingPaths.push(path); }
          }
          if (cleanupPendingPaths.length) {
            const failure = error instanceof FlowError ? error : new FlowError('IO_ERROR', { systemCode: errno(error) });
            failure.data.cleanupPendingPaths = cleanupPendingPaths;
            throw failure;
          }
        } else if (!onlyNew && rawFlow === undefined) await (async () => {
          // The replacing path retains its existing best-effort cleanup behavior.
          await lease();
          if (!await exists(paths.flow)) await clearSidecars();
        })().catch(() => {});
        throw error;
      }
      return { preset: { flow, layout, ...report }, etag: revision(Buffer.from(flowText), Buffer.from(layoutText)) };
    });
  }
  /** Changes only the name; the layout file is not read into anything that is written back. */
  async renamePreset(id: string, name: string, expectedRevision?: string): Promise<{ id: string; name: string }> {
    const next = shortName(name, 'name');
    const paths = this.presetPaths(id);
    const missing = () => new FlowError('NOT_FOUND', { object: 'preset', id });
    if (!await exists(this.presetsDir)) throw missing();
    return locked(paths.lock, async lease => {
      const bytes = await this.presetBytes(id);
      const [rawFlow] = bytes;
      if (rawFlow === undefined) throw missing();
      verifyRevision(revision(...bytes), expectedRevision);
      const stored = decode(rawFlow.toString('utf8'), paths.flow);
      // A damaged flow is refused with the same error as reading it.
      if (parseFlow(stored).id !== id) throw new FlowError('INVALID_DATA', { field: 'id', id });
      await commit([{ path: paths.flow, text: json({ ...stored as Flow, name: next }) }], lease);
      return { id, name: next };
    });
  }
  async removePreset(id: string, expectedRevision?: string, expectedRulesRevision?: string): Promise<
    { id: string; cleanupPending?: never } | { id: string; cleanupPending: true; cleanupPath: string }
  > {
    const paths = this.presetPaths(id);
    const missing = () => new FlowError('NOT_FOUND', { object: 'preset', id });
    if (!await exists(this.presetsDir)) throw missing();
    return locked(paths.lock, async lease => {
      const bytes = await this.presetBytes(id);
      if (bytes[0] === undefined) throw missing();
      await this.requirePresetRecovered(id);
      verifyRevision(revision(...bytes), expectedRevision);
      const rawRules = await optionalBytes(paths.rules);
      verifyRevision(rulesRevision(rawRules), expectedRulesRevision);
      const sidecars = [
        ...(bytes[1] === undefined ? [] : [{ path: paths.layout, name: 'layout.json' }]),
        ...(rawRules === undefined ? [] : [{ path: paths.rules, name: 'rules.json' }]),
      ];
      const moved: { path: string; name: string; temporary: string }[] = [];
      let cleanupPath: string | undefined;
      try {
        await lease();
        if (sidecars.length) {
          // Reserve an ID-addressable location before moving any file. If rollback
          // fails (or is interrupted), readers can distinguish stranded data from absence.
          await ensureDir(paths.recovery);
          cleanupPath = paths.recovery;
          for (const { path, name } of sidecars) {
            const temporary = join(paths.recovery, name);
            await io(path, () => rename(path, temporary));
            moved.push({ path, name, temporary });
          }
        }
        // Removing the flow commits deletion. Until then the sidecars can be restored.
        await io(paths.flow, () => unlink(paths.flow));
      } catch (error) {
        const pending: { layoutPath?: string; rulesPath?: string } = {};
        for (const { path, name, temporary } of moved.reverse()) {
          try { await restorePresetSidecar(temporary, path); }
          catch { pending[name === 'rules.json' ? 'rulesPath' : 'layoutPath'] = temporary; }
        }
        if (pending.rulesPath || pending.layoutPath) throw new FlowError('PRESET_RECOVERY_REQUIRED', { id, ...pending });
        if (cleanupPath !== undefined) await rmdir(cleanupPath).catch(() => {});
        throw error;
      }
      if (cleanupPath !== undefined) {
        try {
          const aside = this.presetCleanupPath();
          await rename(cleanupPath, aside);
          cleanupPath = aside;
          for (const { name } of moved) await rm(join(aside, name), { force: true, maxRetries: 3 });
          await rmdir(cleanupPath);
        }
        catch { return { id, cleanupPending: true as const, cleanupPath }; }
      }
      return { id };
    });
  }
  async copyPreset(source: string, target: string, name?: string) {
    const paths = this.presetPaths(source);
    assertId(target);
    if (!await exists(this.presetsDir)) throw new FlowError('NOT_FOUND', { object: 'preset', id: source });
    const { flow, layout, rules } = await locked(paths.lock, async () => ({
      ...this.decodePreset(source, await this.presetBytes(source), false),
      rules: (await this.presetRulesSnapshot(source))?.rules,
    }));
    // Never hold both preset locks (including when source and target are the same ID).
    const { preset } = await this.writePreset({ ...flow, id: target, name: name ?? flow.name }, layout ?? emptyLayout(), true, undefined,
      rules?.version ? rules : undefined);
    return preset;
  }

  async initRun(input: NewRun): Promise<Run & { presetRules?: PresetRules }> {
    const paths = this.presetPaths(input.presetId);
    verifyVersion(0, input.expectedVersion);
    if (!await exists(this.presetsDir)) throw new FlowError('NOT_FOUND', { object: 'preset', id: input.presetId });
    const { flow, layout, rules } = await locked(paths.lock, async () => ({
      ...this.decodePreset(input.presetId, await this.presetBytes(input.presetId), false),
      rules: input.showPresetRules ? (await this.presetRulesSnapshot(input.presetId))?.rules : undefined,
    }));
    const roles = await this.readRoles();
    const at = new Date().toISOString();
    const prefix = at.slice(0, 10).replaceAll('-', '') + '-';
    const nextId = () => prefix + randomInt(36 ** 4).toString(36).padStart(4, '0');
    let run = initialize(flow, layout ?? emptyLayout(), roles, { ...input, at, runId: nextId() }, await this.readConditions());
    await ensureDir(this.runsDir);
    const staging = join(this.runsDir, '.' + randomUUID() + '.tmp');
    await io(staging, () => mkdir(staging));
    try {
      await commit([
        { path: join(staging, 'flow.json'), text: json(run.flow) },
        { path: join(staging, 'layout.json'), text: json(run.layout) },
        { path: join(staging, 'history.jsonl'), text: JSON.stringify(run.history[0]) + '\n' },
      ]);
      // Before publication the staging directory is private; readers cannot beat this initial mark.
      if (rules?.version) await this.tryRecordRules(staging, rules);
      for (;;) {
        const target = this.runDir(run.state.runId);
        if (!await exists(target)) {
          await commit([{ path: join(staging, 'state.json'), text: json(run.state) }]);
          try {
            await rename(staging, target);
            return rules?.text ? { ...run, presetRules: rules } : run;
          }
          catch (e) {
            if (!await exists(target)) throw new FlowError('IO_ERROR', { path: target, systemCode: errno(e) });
          }
        }
        run = { ...run, state: { ...run.state, runId: nextId() } };
      }
    } finally {
      // On success the staging directory has already been renamed. On failure
      // only these known files can remain; never recurse over a computed path.
      for (const name of ['flow.json', 'layout.json', 'state.json', 'history.jsonl', 'rules-seen.json']) {
        const path = join(staging, name);
        await io(path, () => rm(path, { force: true }));
      }
      await io(staging, async () => {
        try { await rmdir(staging); } catch (e) { if (!absent(e)) throw e; }
      });
    }
  }

  private async readRunFiles(dir: string, id: string): Promise<{
    run: Run; historyText: string; meta?: RunMeta; stored: { title?: string; presetName: string };
  }> {
    const flow = parseFlow(await readJson(join(dir, 'flow.json')));
    const layout = parseLayout(await readJson(join(dir, 'layout.json')), flow);
    const state = parseState(await readJson(join(dir, 'state.json')));
    const path = join(dir, 'history.jsonl');
    const historyText = await readText(path);
    const lines = historyText.split('\n');
    if (lines.at(-1) === '') lines.pop();
    const history = lines.map((line, i) => parseHistoryEntry(decode(line, path, i + 1)));
    if (state.runId !== id) throw new FlowError('INVALID_DATA', { field: 'runId', id, actual: state.runId });
    // History is published first and state last. Interrupted multi-file
    // commits are detected, not silently overwritten or automatically repaired.
    if (history.length !== state.version || history[0]?.kind !== 'init' ||
        history.some((h, i) => h.seq !== i + 1)) {
      throw new FlowError('INVALID_DATA', { field: 'history/version', id, version: state.version });
    }
    const metaPath = join(dir, 'meta.json');
    const raw = await optionalText(metaPath);
    const meta = raw === undefined ? undefined : parseRunMeta(decode(raw, metaPath));
    const archived = meta ? meta.archived : state.status !== 'active';
    const stored = { title: state.title, presetName: state.presetName };
    if (meta?.title !== undefined) state.title = meta.title;
    // A run has its own copy of the flow, so a removed preset only loses its name.
    if (!await exists(this.presetPaths(state.presetId).flow)) state.presetName = state.presetId;
    return { run: { flow, layout, state, history, archived }, historyText, meta, stored };
  }
  private async withRun<T>(id: string, work: (dir: string, lease: Lease) => Promise<T>): Promise<T> {
    const dir = this.runDir(id);
    if (!await exists(dir)) throw new FlowError('NOT_FOUND', { object: 'run', id });
    try {
      return await locked(join(dir, '.lock'), lease => work(dir, lease));
    } catch (error) {
      // A concurrent delete may have moved the directory while we waited for its lock.
      if (error instanceof FlowError && (
        (error.code === 'IO_ERROR' && error.data.systemCode === 'ENOENT') ||
        (error.code === 'NOT_FOUND' && error.data.path !== undefined) ||
        error.code === 'LOCK_TIMEOUT'
      ) && !await exists(dir)) {
        throw new FlowError('NOT_FOUND', { object: 'run', id });
      }
      throw error;
    }
  }
  async readRun(id: string): Promise<Run> {
    return this.withRun(id, async dir => (await this.readRunFiles(dir, id)).run);
  }
  private async tryRecordRules(dir: string, rules: PresetRules, lease?: Lease) {
    try { await commit([{ path: join(dir, 'rules-seen.json'), text: json(rules) }], lease); }
    catch { /* The caller can still show the rules. A later read will retry the mark. */ }
  }
  async readRunWithRules(id: string, options: {
    markSeen?: boolean; prepare?: (run: Run) => Promise<void>;
  } = {}): Promise<{ run: Run; presetRules: RunRulesView }> {
    return this.withRun(id, async (dir, lease) => {
      const { run } = await this.readRunFiles(dir, id);
      // If the caller cannot render this run, do not mark text it won't show.
      await options.prepare?.(run);
      const current = (await this.findPresetRules(run.state.presetId))?.rules;
      if (current?.version === 0) return { run, presetRules: { presetDeleted: false, fresh: false } };
      const path = join(dir, 'rules-seen.json');
      const raw = await optionalText(path);
      const seen = raw === undefined ? undefined : parsePresetRules(decode(raw, path));
      if (!current) return { run, presetRules: { rules: seen, presetDeleted: true, fresh: false } };
      const fresh = current.version !== seen?.version || current.text !== seen.text;
      if (fresh && options.markSeen) await this.tryRecordRules(dir, current, lease);
      return { run, presetRules: { rules: current, presetDeleted: false, fresh } };
    });
  }
  // Only an enumerated run disappearing is benign. Missing files inside it are still errors.
  async readListedRun(id: string): Promise<Run | undefined> {
    try { return await this.readRun(id); }
    catch (error) {
      if (error instanceof FlowError && error.code === 'NOT_FOUND' &&
          error.data.object === 'run' && error.data.id === id) return undefined;
      throw error;
    }
  }
  private async listRunIds(): Promise<string[]> {
    return (await this.names(this.runsDir))
      .filter(e => e.isDirectory() && /^[a-z0-9][a-z0-9_-]{0,63}$/u.test(e.name)).map(e => e.name).sort();
  }
  async listRuns(all = false) {
    const results: (State & { archived: boolean })[] = [];
    for (const id of await this.listRunIds()) {
      const run = await this.readListedRun(id);
      if (!run) continue;
      const { state, archived } = run;
      if (all || (state.status === 'active' && !archived)) results.push({ ...state, archived });
    }
    return results;
  }
  async readReferences(kind: 'roles' | 'conditions', onlyId?: string, tolerateBroken = false) {
    const refs = new Map<string, References>();
    const add = (type: keyof References, id: string, flow: Flow) => {
      const keys = new Set(Object.values(flow.nodes).flatMap((n: FlowNode) =>
        kind === 'roles' ? n.roles : (n.rules ?? []).map(rule => rule.cond)));
      for (const key of keys) {
        if (onlyId !== undefined && onlyId !== key) continue;
        const ref = refs.get(key) ?? { presets: [], runs: [] };
        ref[type].push(id);
        refs.set(key, ref);
      }
    };
    const read = async (type: keyof References, id: string, getFlow: () => Promise<Flow | undefined>) => {
      try {
        const flow = await getFlow();
        if (flow) add(type, id, flow);
      } catch (error) {
        if (!tolerateBroken || !(error instanceof FlowError)) throw error;
      }
    };
    for (const id of await this.listPresetIds()) {
      await read('presets', id, async () => (await this.readPreset(id, { tolerateLayoutErrors: true })).flow);
    }
    for (const id of await this.listRunIds()) {
      await read('runs', id, async () => {
        const run = await this.readListedRun(id);
        return run?.state.status === 'active' ? run.flow : undefined;
      });
    }
    return refs;
  }
  async setArchived(id: string, archived: boolean, expectedVersion?: number): Promise<Run> {
    return this.withRun(id, async (dir, lease) => {
      const { run, meta } = await this.readRunFiles(dir, id);
      verifyVersion(run.state.version, expectedVersion);
      if (run.state.status !== 'active') throw new FlowError(archived ? 'RUN_INACTIVE' : 'UNARCHIVE_INACTIVE');
      if (run.archived === archived) return run;
      const archivedAt = archived ? new Date().toISOString() : undefined;
      await commit([{ path: join(dir, 'meta.json'), text: json({ schemaVersion, archived, archivedAt, title: meta?.title }) }], lease);
      return { ...run, archived };
    });
  }
  /** A new title is metadata like the archive flag: no version, history or undo change. */
  async renameRun(id: string, title: string, expectedVersion?: number): Promise<Run> {
    const next = shortName(title, 'title');
    return this.withRun(id, async (dir, lease) => {
      const { run, meta } = await this.readRunFiles(dir, id);
      verifyVersion(run.state.version, expectedVersion);
      await commit([{ path: join(dir, 'meta.json'),
        text: json({ schemaVersion, archived: run.archived, archivedAt: meta?.archivedAt, title: next }) }], lease);
      return { ...run, state: { ...run.state, title: next } };
    });
  }
  async deleteRun(id: string, expectedVersion?: number): Promise<
    { id: string; cleanupPending?: never } | { id: string; cleanupPending: true; cleanupPath: string }
  > {
    return this.withRun(id, async (dir, lease) => {
      const { run } = await this.readRunFiles(dir, id);
      verifyVersion(run.state.version, expectedVersion);
      // Move the entire locked directory out of the run ID namespace before removing any file.
      const removed = join(this.runsDir, '.' + randomUUID() + '.deleting');
      await lease();
      await rename(dir, removed);
      // The rename committed deletion. Retrying the original ID cannot clean up this directory.
      try {
        await rm(removed, { recursive: true, force: true, maxRetries: 3 });
      } catch {
        return { id, cleanupPending: true as const, cleanupPath: removed };
      }
      return { id };
    });
  }
  async changeRun(id: string, action: Action, options: WriteOptions = {}): Promise<Run> {
    return this.withRun(id, async (dir, lease) => {
      const { run, historyText, meta, stored } = await this.readRunFiles(dir, id);
      const roles = await this.readRoles();
      const next = transition(run, roles, action, { ...options, at: new Date().toISOString() }, await this.readConditions());
      const current = parseState(await readJson(join(dir, 'state.json')));
      verifyVersion(current.version, run.state.version);
      // Publish the old byte prefix plus one new line atomically; existing
      // records are never edited. The trailing separator is restored if absent.
      const separator = historyText.endsWith('\n') ? '' : '\n';
      const writes: FileWrite[] = [{
        path: join(dir, 'history.jsonl'),
        text: historyText + separator + JSON.stringify(next.history.at(-1)) + '\n',
      }];
      if (action.kind === 'edit') {
        writes.push({ path: join(dir, 'flow.json'), text: json(next.flow) });
        if (action.layout !== undefined) {
          writes.push({ path: join(dir, 'layout.json'), text: json(next.layout) });
        }
      }
      if (action.kind === 'close') {
        writes.push({ path: join(dir, 'meta.json'),
          text: json({ schemaVersion, archived: true, archivedAt: next.history.at(-1)!.at, title: meta?.title }) });
      }
      // state.json keeps the names it was created with; what is shown instead is decided on reading.
      writes.push({ path: join(dir, 'state.json'), text: json({ ...next.state, ...stored }) });
      await commit(writes, lease);
      return next;
    });
  }
  async readCheckTarget(id: string): Promise<{ flow: Flow; state?: State }> {
    assertId(id);
    if (await exists(this.runDir(id))) {
      const { flow, state } = await this.readRun(id);
      return { flow, state };
    }
    return { flow: (await this.readPreset(id)).flow };
  }
  async check(id: string) {
    assertId(id);
    const roles = await this.readRoles();
    const { flow, state } = await this.readCheckTarget(id);
    return checkFlow(flow, roles, state, await this.readConditions());
  }
}
