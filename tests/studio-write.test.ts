import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs, { cp, mkdir, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import type { IncomingHttpHeaders, OutgoingHttpHeaders } from 'node:http';
import { join, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { expect, it, vi } from 'vitest';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import type { Flow, Layout, Store as StoreType } from '../packages/core/src/index.js';
import { createStudioServer, listenStudio } from '../packages/cli/src/studio.js';
import { createOrcaAdapter } from '../packages/orca-adapter/src/index.js';
import { newConditionId } from '../packages/studio/src/editor.js';
import { temporaryHome } from './home.js';

temporaryHome();
// Vite and the server must use the same runtime FlowError class; typecheck maps @flowagent/core to source.
const resolveFromStudio = createRequire(new URL('../packages/cli/package.json', import.meta.url));
const { Store }: { Store: typeof StoreType } = await import(pathToFileURL(resolveFromStudio.resolve('@flowagent/core')).href);
const cli = fileURLToPath(new URL('../packages/cli/dist/main.js', import.meta.url));
const clock = fileURLToPath(new URL('./fixtures/fixed-date.cjs', import.meta.url));
const root = () => process.env.FLOWAGENT_HOME!;
const invoke = (home: string, args: string[]) => promisify(execFile)(process.execPath,
  ['--require', clock, cli, ...args], { cwd: root(), env: { ...process.env, FLOWAGENT_HOME: home }, timeout: 10_000 });
async function cliJson(home: string, ...args: string[]) {
  const { stdout, stderr } = await invoke(home, ['--json', ...args]);
  expect(stderr).toBe('');
  const envelope = JSON.parse(stdout);
  expect(envelope.ok).toBe(true);
  return envelope.result;
}

const graph = (): Flow => ({
  schemaVersion: 1, id: 'demo', name: '原名', pages: [{ id: 'main', name: '主线' }], entries: ['a'],
  nodes: {
    a: { page: 'main', title: '起点', roles: ['team'], owner: false, description: '原始描述',
      kind: 'normal', exits: [{ name: 'go', to: 'b' }], rules: [{ cond: 'quiet', note: '不要打扰' }] },
    b: { page: 'main', title: '终点', roles: [], owner: false, description: '', kind: 'end', exits: [] },
  },
});
const layout: Layout = { schemaVersion: 1, positions: { a: { x: 40, y: 20 }, b: { x: 10, y: 10 } } };
async function files(dir: string): Promise<[string, Buffer][]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const names = entries.filter(e => e.isFile()).map(e => join(e.parentPath, e.name)).sort();
  return Promise.all(names.map(async file => [file.slice(dir.length + 1), await readFile(file)]));
}

async function withStudio<T>(callback: (client: {
  send: (method: string, path: string, body?: string, headers?: OutgoingHttpHeaders) => Promise<{
    status: number; headers: IncomingHttpHeaders; body: string; json: () => any;
  }>;
  call: (method: string, path: string, body: unknown, expected: number, etag?: string, extra?: OutgoingHttpHeaders) => Promise<any>;
  tag: (path: string) => Promise<string>;
  token: string; port: number;
}) => Promise<T>, options: { store?: StoreType; dist?: string; orca?: ReturnType<typeof createOrcaAdapter> } = {}) {
  const server = createStudioServer({ store: new Store(), locale: 'en', dist: join(root(), 'unbuilt'),
    orca: createOrcaAdapter({ disabled: true }), ...options });
  const { port } = await listenStudio(server, 0);
  const send = (method: string, path: string, body?: string, headers?: OutgoingHttpHeaders) =>
    new Promise<{ status: number; headers: IncomingHttpHeaders; body: string; json: () => any }>((resolve, reject) => {
      const req = request({ method, host: '127.0.0.1', port, path, headers, agent: false }, res => {
        res.setEncoding('utf8');
        let body = '';
        res.on('data', chunk => { body += chunk; });
        res.once('error', reject);
        res.once('end', () => resolve({ status: res.statusCode!, headers: res.headers, body, json: () => JSON.parse(body) }));
      });
      req.setTimeout(8_000, () => req.destroy(new Error('Studio HTTP read timed out')));
      req.once('error', error => reject(new Error(
        `${method} ${path} (${headers?.['Content-Length'] ?? headers?.['Transfer-Encoding'] ?? 'no length'}): ${error.message}`,
        { cause: error },
      )));
      if (body !== undefined) req.write(body);
      req.end();
    });
  try {
    const index = await send('GET', '/');
    const token = index.body.match(/name="flowagent-token" content="([a-f0-9]{64})"/u)?.[1];
    expect(token).toBeDefined();
    expect(index.headers['cache-control']).toBe('no-store');
    const call = async (method: string, path: string, body: unknown, expected: number, etag?: string, extra?: OutgoingHttpHeaders) => {
      const serialized = JSON.stringify(body);
      const res = await send(method, path, serialized, {
        'Content-Length': serialized === undefined ? 0 : Buffer.byteLength(serialized),
        'Content-Type': 'application/json', 'X-FlowAgent-Token': token!,
        Origin: 'http://localhost:' + port, ...(etag === undefined ? {} : { 'If-Match': etag }), ...extra,
      });
      expect(res.status, res.body).toBe(expected);
      expect(res.headers['access-control-allow-origin']).toBeUndefined();
      return res.json();
    };
    const tag = async (path: string) => {
      const res = await send('GET', path);
      expect(res.status, res.body).toBe(200);
      expect(res.headers.etag).toMatch(/^"[a-f0-9]{64}"$/u);
      return res.headers.etag!;
    };
    return await callback({ send, port, call, tag, token: token! });
  } finally {
    const closing = once(server, 'close');
    server.close(); server.closeAllConnections();
    await closing;
  }
}

it('gates example import behind the existing write authorization and validates the whole selection before writing', async () => {
  const home = join(root(), 'not-yet-created');
  await withStudio(async ({ call, send, token }) => {
    const endpoint = '/api/examples/import';
    const jsonHeaders = { 'Content-Type': 'application/json', 'X-FlowAgent-Token': token };
    const get = await send('GET', endpoint);
    expect(get.status).toBe(405);
    expect(get.headers.allow).toBe('POST');
    for (const headers of [
      { 'Content-Type': 'application/json' },
      { ...jsonHeaders, 'X-FlowAgent-Token': 'invalid' },
      { ...jsonHeaders, Origin: 'https://example.invalid' },
      { ...jsonHeaders, 'Content-Type': 'text/plain' },
    ]) {
      const response = await send('POST', endpoint, '{}', headers);
      expect(response.status).toBe(403);
      expect(response.json()).toMatchObject({ error: { code: 'FORBIDDEN' } });
    }
    for (const body of [null, [], 2, 'linear', { presets: null }, { presets: 'linear' }, { presets: [] },
      { presets: [true] }, { presets: ['linear', '../linear'] }, { presets: ['solo-agent', 'unknown'] }]) {
      expect(await call('POST', endpoint, body, 400)).toMatchObject({ error: { code: 'INVALID_ARGUMENT' } });
    }
    const malformed = await send('POST', endpoint, '{', jsonHeaders);
    expect(malformed.status).toBe(400);
    expect(malformed.json()).toMatchObject({ error: { code: 'INVALID_JSON' } });
    expect(await readdir(root())).toEqual([]);

    const accepted = await send('POST', endpoint, '{"presets":["linear","linear"]}', jsonHeaders);
    expect(accepted.status, accepted.body).toBe(200);
    expect(accepted.json()).toEqual({ importedPresets: ['linear'], skippedPresets: [], importedRoles: [], skippedRoles: [] });
    expect(await call('POST', endpoint, {}, 200)).toEqual({
      importedPresets: ['solo-agent', 'team-review'], skippedPresets: ['linear'],
      importedRoles: ['builder', 'operator', 'reviewer'], skippedRoles: [],
    });
    expect(await call('POST', endpoint, {}, 200)).toEqual({
      importedPresets: [], skippedPresets: ['linear', 'solo-agent', 'team-review'],
      importedRoles: [], skippedRoles: ['builder', 'operator', 'reviewer'],
    });
  }, { store: new Store(home) });
});

it('reports malformed stored preset data separately from a bad request, and preserves conflicting sidecars', async () => {
  const dir = join(root(), 'presets');
  await mkdir(dir);
  const main = join(dir, 'linear.json');
  const layout = join(dir, 'linear.layout.json');
  await writeFile(main, '{broken');
  await writeFile(layout, 'untouched');
  await withStudio(async ({ call }) => {
    const endpoint = '/api/examples/import';
    expect(await call('POST', endpoint, { presets: ['linear'] }, 422)).toMatchObject({ error: { code: 'INVALID_JSON' } });
    expect(await readFile(main, 'utf8')).toBe('{broken');
    await rm(main);
    expect(await call('POST', endpoint, { presets: ['linear'] }, 409)).toMatchObject({ error: { code: 'CONFLICT' } });
  });
  expect(await readdir(dir)).toEqual(['linear.layout.json']);
  expect(await readFile(layout, 'utf8')).toBe('untouched');
});

it.each([
  { preset: 'linear' }, { path: 'example.json' }, { presets: ['linear'], extra: 1 },
])('rejects unknown example import fields before creating the home (%j)', async body => {
  const home = join(root(), 'not-yet-created');
  await withStudio(async ({ send, token }) => {
    const response = await send('POST', '/api/examples/import', JSON.stringify(body), {
      'Content-Type': 'application/json', 'X-FlowAgent-Token': token,
    });
    expect.soft(response.status).toBe(400);
    expect.soft(response.json()).toMatchObject({ error: { code: 'INVALID_ARGUMENT' } });
    expect(await readdir(root())).toEqual([]);
  }, { store: new Store(home) });
});

it.each(['preset', 'roles'])('returns 422 for an invalid ID in the stored %s despite a valid example selection', async kind => {
  const dir = join(root(), 'presets');
  const original = kind === 'preset' ? { ...graph(), id: 'Bad!' } : { schemaVersion: 1, roles: {
    'Bad!': { name: 'Invalid ID', color: '#808080', binding: { type: 'human' } },
  } };
  if (kind === 'preset') await mkdir(dir);
  const path = kind === 'preset' ? join(dir, 'linear.json') : join(root(), 'roles.json');
  const bytes = JSON.stringify(original);
  await writeFile(path, bytes);
  const before = await files(root());
  await withStudio(async ({ call }) => {
    expect(await call('POST', '/api/examples/import', { presets: [kind === 'preset' ? 'linear' : 'solo-agent'] }, 422))
      .toMatchObject({ error: { code: 'INVALID_ID' } });
  });
  expect(await readFile(path, 'utf8')).toBe(bytes);
  expect(await files(root())).toEqual(before);
});

it('returns the original example publication error and pending rollback paths', async () => {
  const dir = join(root(), 'presets');
  const main = join(dir, 'solo-agent.json');
  const sidecar = join(dir, 'solo-agent.layout.json');
  const { rename, unlink } = fs;
  const publication = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (to === main) throw Object.assign(new Error('publication failed'), { code: 'EIO' });
    return rename(from, to);
  });
  const cleanup = vi.spyOn(fs, 'unlink').mockImplementation(async path => {
    if (path === sidecar) throw Object.assign(new Error('layout busy'), { code: 'EACCES' });
    return unlink(path);
  });
  syncBuiltinESMExports();
  try {
    await withStudio(async ({ call }) => {
      expect(await call('POST', '/api/examples/import', { presets: ['solo-agent'] }, 500)).toMatchObject({
        error: { code: 'IO_ERROR', details: { path: main, systemCode: 'EIO', cleanupPendingPaths: [sidecar] } },
      });
    });
  } finally {
    publication.mockRestore();
    cleanup.mockRestore();
    syncBuiltinESMExports();
  }
  expect(await readdir(dir)).toEqual(['solo-agent.layout.json']);
});

it('skips only runs removed between enumeration and reading in every scan', async () => {
  const store = new Store();
  await store.applyPreset(graph(), layout);
  const init = async () => (await store.initRun({ presetId: 'demo', entry: 'a' })).state.runId;
  const kept = await init();
  const read = store.readRun.bind(store);
  const duringDeletion = async (scan: () => Promise<unknown>) => {
    const gone = await init();
    const spy = vi.spyOn(store, 'readRun').mockImplementation(async id => {
      // Reaching this call proves the scanner enumerated the ID before the deletion.
      if (id === gone) await store.deleteRun(gone);
      return read(id);
    });
    try {
      const result = await scan();
      expect(spy).toHaveBeenCalledWith(gone);
      await expect(read(gone)).rejects.toMatchObject({ code: 'NOT_FOUND', data: { object: 'run', id: gone } });
      return result;
    } finally { spy.mockRestore(); }
  };
  expect(await duringDeletion(() => store.listRuns())).toMatchObject([{ runId: kept }]);
  await withStudio(async ({ call }) => {
    expect(await duringDeletion(() => call('GET', '/api/runs?all=1', undefined, 200)))
      .toMatchObject([{ id: kept, archived: false }]);
  }, { store });
  for (const [kind, key] of [['roles', 'team'], ['conditions', 'quiet']] as const) {
    expect(await duringDeletion(async () => (await store.readReferences(kind)).get(key)?.runs)).toEqual([kept]);
  }
  const path = join(root(), 'runs', kept, 'layout.json');
  await rm(path);
  await expect(store.listRuns()).rejects.toMatchObject({ code: 'NOT_FOUND', data: { path } });
  await expect(store.readReferences('conditions')).rejects.toMatchObject({ code: 'NOT_FOUND', data: { path } });
});

it('reports pending cleanup after rename without exposing the directory in Studio or scans', async () => {
  const store = new Store();
  await store.applyPreset(graph(), layout);
  const { state: { runId: id } } = await store.initRun({ presetId: 'demo', entry: 'a' });
  await withStudio(async ({ call }) => {
    const remove = vi.spyOn(fs, 'rm').mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EBUSY' }));
    syncBuiltinESMExports();
    try {
      expect(await call('DELETE', '/api/runs/' + id + '?expectedVersion=1', undefined, 200))
        .toEqual({ id, cleanupPending: true });
      expect(remove).toHaveBeenCalledWith(expect.stringMatching(/\.deleting$/u),
        { recursive: true, force: true, maxRetries: 3 });
    } finally {
      remove.mockRestore();
      syncBuiltinESMExports();
    }
    expect(await readdir(join(root(), 'runs'))).toEqual([expect.stringMatching(/^\..+\.deleting$/u)]);
    await call('GET', '/api/runs/' + id, undefined, 404);
    expect(await call('GET', '/api/runs?all=1', undefined, 200)).toEqual([]);
    expect(await cliJson(root(), 'list', '--all')).toEqual([]);
    expect((await store.readReferences('roles')).get('team')?.runs).toEqual([]);
    expect((await store.readReferences('conditions')).get('quiet')?.runs).toEqual([]);
  });
});

it('keeps archive and delete behind write authorization and version checks', async () => {
  const store = new Store();
  await store.applyPreset(graph(), layout);
  const { state: { runId: id } } = await store.initRun({ presetId: 'demo', entry: 'a' });
  const path = '/api/runs/' + id;
  const deletion = path + '?expectedVersion=1';
  await withStudio(async ({ call, send, token, port }) => {
    const baseline = await files(root());
    const headers = { 'Content-Type': 'application/json', Origin: 'http://localhost:' + port };
    for (const [method, url] of [['POST', path + '/archive'], ['POST', path + '/unarchive'], ['DELETE', deletion]] as const) {
      const body = method === 'DELETE' ? undefined : '{"expectedVersion":1}';
      expect((await send(method, url, body, headers)).status).toBe(403);
      expect((await send(method, url, body, { ...headers, 'X-FlowAgent-Token': token, Origin: 'https://example.org' })).status).toBe(403);
      const stale = method === 'DELETE' ? path + '?expectedVersion=2' : url;
      expect((await call(method, stale, { expectedVersion: 2 }, 409)).error.code).toBe('CONFLICT');
    }
    await call('DELETE', path, { expectedVersion: 1 }, 400);
    await call('DELETE', deletion + '&expectedVersion=1', undefined, 400);
    expect(await files(root())).toEqual(baseline);
    expect(await call('GET', '/api/runs', undefined, 200)).toMatchObject([{ id, archived: false }]);
    expect(await call('POST', path + '/archive', { expectedVersion: 1 }, 200))
      .toMatchObject({ archived: true, state: { version: 1 } });
    expect(await call('GET', '/api/runs', undefined, 200)).toEqual([]);
    expect(await call('GET', '/api/runs?all=1', undefined, 200)).toMatchObject([{ id, archived: true }]);
    expect(await call('GET', path, undefined, 200)).toMatchObject({ run: { archived: true }, status: { archived: true } });
    expect(await call('POST', path + '/unarchive', { expectedVersion: 1 }, 200))
      .toMatchObject({ archived: false, state: { version: 1 } });
    expect(await call('DELETE', deletion, undefined, 200)).toEqual({ id });
    await call('GET', path, undefined, 404);
    await call('DELETE', deletion, undefined, 404);
    expect(await call('GET', '/api/runs?all=1', undefined, 200)).toEqual([]);
  });
});

it('archives cancellation and treats legacy ended runs as archived without rewriting them', async () => {
  const store = new Store();
  await store.applyPreset(graph(), layout);
  const { state: { runId: id } } = await store.initRun({ presetId: 'demo', entry: 'a' });
  const meta = join(root(), 'runs', id, 'meta.json');
  await cliJson(root(), 'close', id, '--cancel', '--reason', 'stopped');
  expect(JSON.parse(await readFile(meta, 'utf8'))).toMatchObject({ schemaVersion: 1, archived: true });
  await rm(meta);
  expect(await cliJson(root(), 'list')).toEqual([]);
  expect(await cliJson(root(), 'list', '--all')).toMatchObject([{ runId: id, archived: true }]);
  await expect(invoke(root(), ['run', 'unarchive', id, '--lang', 'zh-CN']))
    .rejects.toMatchObject({ code: 2, stderr: expect.stringContaining('已结束的事项不能恢复') });
  await withStudio(async ({ call }) => {
    const path = '/api/runs/' + id;
    expect(await call('GET', '/api/runs', undefined, 200)).toEqual([]);
    expect(await call('GET', '/api/runs?all=1', undefined, 200)).toMatchObject([{ id, archived: true }]);
    await call('POST', path + '/archive', { expectedVersion: 2 }, 422);
    await call('POST', path + '/unarchive', { expectedVersion: 2 }, 422);
    await expect(readFile(meta)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await call('DELETE', path + '?expectedVersion=2', undefined, 200)).toEqual({ id });
  });
}, 15_000);

it('writes the same bytes as the CLI for every Studio write and preserves the Studio actor', async () => {
  const store = new Store();
  await store.applyPreset(graph(), layout);
  const { state: { runId } } = await store.initRun({ presetId: 'demo', entry: 'a' });
  const apiHome = root();
  // Mirror the initial snapshot before switching Studio/CLI to disjoint stores.
  const cliHome = join(root(), 'cli');
  await mkdir(cliHome);
  for (const folder of ['presets', 'runs']) await cp(join(apiHome, folder), join(cliHome, folder), { recursive: true });
  const inputs = join(root(), 'inputs');
  await mkdir(inputs);
  const flowFile = join(inputs, 'flow.json');
  const layoutFile = join(inputs, 'layout.json');
  const saveInputs = async (flow: Flow, coords: Layout = layout) => {
    await writeFile(flowFile, JSON.stringify(flow));
    await writeFile(layoutFile, JSON.stringify(coords));
  };
  const compare = async (...args: string[]) => {
    const result = await cliJson(cliHome, ...args);
    expect((await files(apiHome)).filter(([name]) => ![cliHome, inputs].some(dir => name.startsWith(dir.slice(apiHome.length + 1) + sep)))).toEqual(await files(cliHome));
    return result;
  };
  const time = new Date('2026-12-13T01:23:45.000Z');
  // Do not replace the network or lock timers. Only the run write clock is frozen.
  const RealDate = Date;
  const FixedDate = class extends RealDate {
    constructor(...args: [] | [string | number | Date]) { super(args.length ? args[0] : time); }
    static now() { return RealDate.now(); }
  };
  vi.stubGlobal('Date', FixedDate);
  try {
    await withStudio(async ({ call, tag, send }) => {
      const blank = await call('POST', '/api/presets', { mode: 'blank', id: 'blank', name: 'Blank' }, 201);
      expect(blank.flow).toMatchObject({ pages: [{ id: 'main', name: 'Main' }], entries: ['start'],
        nodes: { start: { title: 'Start', exits: [{ name: 'Continue', to: 'end' }] }, end: { title: 'End', kind: 'end' } } });
      await saveInputs(blank.flow, blank.layout);
      await compare('preset', 'apply', flowFile, '--layout', layoutFile);
      const draft = { ...graph(), name: '草稿' };
      await call('POST', '/api/presets', { mode: 'draft', id: 'draft', name: draft.name, flow: draft, layout }, 201);
      await saveInputs({ ...draft, id: 'draft' });
      const applied = await compare('preset', 'apply', flowFile, '--layout', layoutFile);
      expect(Object.keys(applied).sort()).toEqual(['errors', 'flow', 'layout', 'warnings']);
      await call('POST', '/api/presets', { mode: 'copy', id: 'copy', name: '副本', source: 'demo' }, 201);
      const copied = await compare('preset', 'copy', 'demo', 'copy', '--name', '副本');
      expect(Object.keys(copied).sort()).toEqual(['errors', 'flow', 'layout', 'warnings']);
      const changed = { ...graph(), name: '已改' };
      const movedLayout = { ...layout, positions: { ...layout.positions, a: { x: -12, y: 90 } } };
      await call('PUT', '/api/presets/demo', { flow: changed, layout: movedLayout }, 200, await tag('/api/presets/demo'));
      await saveInputs(changed, movedLayout);
      await compare('preset', 'apply', flowFile, '--layout', layoutFile);
      const role = { name: '协作', color: '#112233', binding: { type: 'human' } };
      await call('PUT', '/api/roles/team', role, 200, await tag('/api/roles'));
      await compare('role', 'set', 'team', '--name', role.name, '--color', role.color, '--bind', 'human');
      const roles = (await send('GET', '/api/roles')).json();
      expect(roles[0].usage).toEqual({ presets: 3, runs: 1 });
      const deletedRole = await call('DELETE', '/api/roles/team', {}, 200, await tag('/api/roles'));
      expect(deletedRole).toEqual({ referencedBy: ['copy', 'demo', 'draft'] });
      expect(await compare('role', 'remove', 'team')).toMatchObject(deletedRole);
      await call('POST', '/api/conditions', { id: 'quiet', name: '安静' }, 201, await tag('/api/conditions'));
      await compare('cond', 'add', 'quiet', '--name', '安静');
      await call('PATCH', '/api/conditions/quiet', { name: '静音时段', value: true }, 200, await tag('/api/conditions'));
      await compare('cond', 'set', 'quiet', '--name', '静音时段', '--value', 'yes');
      const next = await call('POST', '/api/runs/' + runId + '/next', { via: 'go', expectedVersion: 1 }, 200);
      expect(next.history.at(-1)).toMatchObject({ actor: 'studio', activeConditions: ['quiet'] });
      await compare('next', runId, '--via', 'go', '--expected-version', '1', '--as', 'studio');
      await call('POST', '/api/runs/' + runId + '/undo', { expectedVersion: 2 }, 200);
      await compare('undo', runId, '--expected-version', '2', '--as', 'studio');
      await call('POST', '/api/runs/' + runId + '/jump', { to: 'b', reason: '  手动跳步  ', expectedVersion: 3 }, 200);
      await compare('jump', runId, '--to', 'b', '--reason', '  手动跳步  ', '--expected-version', '3', '--as', 'studio');
      const editFlow = graph();
      delete editFlow.nodes.b;
      editFlow.nodes.a!.kind = 'end';
      editFlow.nodes.a!.exits = [];
      await saveInputs(editFlow, movedLayout);
      await call('PUT', '/api/runs/' + runId + '/flow', {
        flow: editFlow, layout: movedLayout, move: { from: 'b', to: 'a' }, expectedVersion: 4,
      }, 200);
      await compare('run', 'apply-flow', runId, flowFile, '--layout', layoutFile, '--move', 'b=a', '--expected-version', '4', '--as', 'studio');
      const deletedCond = await call('DELETE', '/api/conditions/quiet', undefined, 200, await tag('/api/conditions'));
      expect(deletedCond).toEqual({ referencedBy: { presets: ['copy', 'demo', 'draft'], runs: [runId] } });
      expect(await compare('cond', 'remove', 'quiet')).toMatchObject(deletedCond);
    });
  } finally { vi.unstubAllGlobals(); }
}, 30_000);

it('returns a fresh preset ETag after each save and rejects stale saves without changing files', async () => {
  const store = new Store();
  await store.applyPreset(graph(), layout);
  await store.setPresetRules('demo', 'Keep the preset rules');
  const path = '/api/presets/demo';
  await withStudio(async ({ send, tag, token, port }) => {
    const put = (flow: Flow, layout: Layout, etag: string) => {
      const body = JSON.stringify({ flow, layout });
      return send('PUT', path, body, {
        'Content-Length': Buffer.byteLength(body), 'Content-Type': 'application/json',
        'X-FlowAgent-Token': token, Origin: 'http://localhost:' + port, 'If-Match': etag,
      });
    };
    const initial = await tag(path);
    const flow = { ...graph(), name: '已改' };
    const first = await put(flow, layout, initial);
    expect(first.status, first.body).toBe(200);
    expect(first.headers.etag).toMatch(/^"[a-f0-9]{64}"$/u);
    expect(first.headers.etag).not.toBe(initial);
    expect(first.json()).toEqual({ flow, layout });

    const moved = { ...layout, positions: { ...layout.positions, a: { x: -12, y: 90 } } };
    const second = await put(flow, moved, first.headers.etag!);
    expect(second.status, second.body).toBe(200);
    expect(second.headers.etag).toMatch(/^"[a-f0-9]{64}"$/u);
    expect(second.headers.etag).not.toBe(first.headers.etag);
    expect(second.json()).toEqual({ flow, layout: moved });
    expect(await tag(path)).toBe(second.headers.etag);

    const dir = join(root(), 'presets');
    const saved = await files(dir);
    for (const stale of [first.headers.etag!, initial]) {
      const rejected = await put(graph(), layout, stale);
      expect(rejected.status, rejected.body).toBe(409);
      expect(rejected.json().error.code).toBe('CONFLICT');
      expect(await files(dir)).toEqual(saved);
    }
  }, { store });
});

it('uses locked file-content preconditions and rejects stale versions without changing data', async () => {
  const store = new Store();
  await store.applyPreset(graph(), layout);
  await store.setRole('team', { name: 'Team' });
  const { state: { runId } } = await store.initRun({ presetId: 'demo', entry: 'a' });
  const run = '/api/runs/' + runId;
  await withStudio(async ({ call, tag }) => {
    const conditionTag = await tag('/api/conditions');
    expect(await tag('/api/conditions')).toBe(conditionTag);
    await writeFile(join(root(), 'conditions.json'), JSON.stringify({ schemaVersion: 1, conditions: {} }, null, 2) + '\n');
    expect(await tag('/api/conditions')).toBe(conditionTag);
    const presetTag = await tag('/api/presets/demo');
    const layoutFile = join(root(), 'presets/demo.layout.json');
    await utimes(layoutFile, new Date(0), new Date(0));
    expect(await tag('/api/presets/demo')).toBe(presetTag);
    const rawLayout = await readFile(layoutFile, 'utf8');
    await writeFile(layoutFile, rawLayout + '\n');
    expect(await tag('/api/presets/demo')).not.toBe(presetTag);
    const validRole = { name: 'Team', color: '#123456', binding: { type: 'human' } };
    const baseline = await files(root());
    for (const [method, path, body] of [
      ['PUT', '/api/presets/demo', { flow: graph(), layout }],
      ['PUT', '/api/roles/team', validRole], ['DELETE', '/api/roles/team', {}],
      ['POST', '/api/conditions', { id: 'quiet', name: 'Quiet' }],
      ['PATCH', '/api/conditions/quiet', { value: true }], ['DELETE', '/api/conditions/quiet', {}],
    ] as const) {
      expect((await call(method, path, body, 428)).error.code).toBe('PRECONDITION_REQUIRED');
      expect((await call(method, path, body, 409, presetTag)).error.code).toBe('CONFLICT');
    }
    for (const [method, path, body] of [
      ['PUT', run + '/flow', { flow: graph(), layout }], ['POST', run + '/next', { via: 'go' }],
      ['POST', run + '/jump', { to: 'b', reason: 'jump' }], ['POST', run + '/undo', {}],
    ] as const) {
      expect((await call(method, path, { ...body, expectedVersion: 0 }, 409)).error.code).toBe('CONFLICT');
    }
    expect(await files(root())).toEqual(baseline);
    const roles = await tag('/api/roles');
    const attempts = await Promise.all([1, 2].map(async n => {
      try { return await store.setRole('team', { name: 'writer ' + n }, roles); }
      catch (error) { return (error as { code?: string }).code; }
    }));
    expect(attempts.filter(result => result === 'REVISION_CONFLICT')).toHaveLength(1);
  });
});

it('reports structural checks, includes run position in reachability, and never saves invalid edits', async () => {
  const store = new Store();
  await store.applyPreset(graph(), layout);
  const { state: { runId } } = await store.initRun({ presetId: 'demo', entry: 'a' });
  await store.changeRun(runId, { kind: 'next', via: 'go' });
  await withStudio(async ({ call, tag }) => {
    const edited = graph();
    edited.nodes.a!.exits = [{ name: 'loop', to: 'a' }];
    const baseline = await files(root());
    const withoutRun = await call('POST', '/api/check', { flow: edited }, 200);
    expect(withoutRun.warnings).toContainEqual({ code: 'unreachable', message: expect.any(String), nodeId: 'b' });
    const withRun = await call('POST', '/api/check', { flow: edited, runId }, 200);
    expect(withRun.warnings.map((issue: { code: string }) => issue.code)).not.toContain('unreachable');
    edited.nodes.a!.rules!.push({ cond: 'quiet', note: '  ' });
    const check = await call('POST', '/api/check', { flow: edited }, 200);
    expect(check.errors).toContainEqual({ code: 'duplicate_condition', message: expect.any(String), nodeId: 'a' });
    expect(check.warnings).toEqual(expect.arrayContaining([
      { code: 'missing_condition', message: expect.any(String), nodeId: 'a' },
      { code: 'empty_rule_note', message: expect.any(String), nodeId: 'a' },
    ]));
    expect(await call('PUT', '/api/presets/demo', { flow: edited, layout }, 422, await tag('/api/presets/demo')))
      .toEqual({ error: { code: 'CHECK_FAILED', message: expect.any(String), ...check } });
    edited.nodes.a!.rules!.pop();
    delete edited.nodes.b;
    expect((await call('PUT', '/api/runs/' + runId + '/flow', { flow: edited, layout, expectedVersion: 2 }, 422)).error.code).toBe('MOVE_REQUIRED');
    expect((await call('POST', '/api/runs/' + runId + '/jump', { to: 'a', reason: ' \t ', expectedVersion: 2 }, 400)).error.code).toBe('REASON_REQUIRED');
    expect((await call('POST', '/api/presets', { mode: 'blank', id: 'demo', name: 'Dup' }, 409)).error.code).toBe('EXISTS');
    expect((await call('POST', '/api/presets', { mode: 'blank', id: 'Invalid!', name: 'Invalid' }, 400)).error.code).toBe('INVALID_ID');
    expect(await files(root())).toEqual(baseline);
  });
});

it('protects write routes, bounds both declared and streamed bodies, and injects a per-server token', async () => {
  const dist = join(root(), 'built');
  await mkdir(dist);
  await writeFile(join(dist, 'index.html'), '<!doctype html><html><head><title>Test</title></head><body>Test</body></html>');
  const before = await files(root());
  await withStudio(async ({ port, send, token }) => {
    const index = await send('GET', '/index.html');
    expect(index.body).toContain('<head><meta name="flowagent-token" content="' + token + '">');
    const json = { 'Content-Type': 'application/json', 'X-FlowAgent-Token': token };
    const goodBody = JSON.stringify({ mode: 'blank', id: 'new', name: 'New' });
    for (const headers of [
      { 'Content-Type': 'application/json' }, { ...json, 'X-FlowAgent-Token': 'wrong' },
      { ...json, Origin: 'http://external.invalid:' + port }, { ...json, Origin: 'null' },
      { ...json, 'Content-Type': 'text/plain' }, { ...json, Host: 'external.invalid:' + port },
    ]) {
      const res = await send('POST', '/api/presets', goodBody, headers);
      expect(res.status).toBe(403);
      expect(res.json().error.code).toBe('FORBIDDEN');
      expect(res.headers['access-control-allow-origin']).toBeUndefined();
    }
    for (const [method, endpoint, allow] of [
      ['OPTIONS', '/api/presets', 'GET, POST'], ['POST', '/api/roles/team', 'PUT, DELETE'],
      ['PUT', '/api/conditions/quiet', 'PATCH, DELETE'], ['GET', '/api/check', 'POST'],
      ['DELETE', '/api/runs/demo/flow', 'PUT'], ['POST', '/', 'GET'],
    ] as const) {
      const res = await send(method, endpoint);
      expect(res.status).toBe(405);
      expect(res.headers.allow).toBe(allow);
    }
    expect((await send('POST', '/api/presets', '{', json)).status).toBe(400);
    const oversized = ' '.repeat(1024 * 1024 + 1);
    // The declared limit must reject on headers alone. Pushing 1 MB concurrently
    // can race the server closing the socket and turn the 413 into ECONNRESET.
    expect((await send('POST', '/api/presets', undefined, { ...json, 'Content-Length': oversized.length })).status).toBe(413);
    expect((await send('POST', '/api/presets', oversized, { ...json, 'Transfer-Encoding': 'chunked' })).status).toBe(413);
    expect(await files(root())).toEqual(before);
    await withStudio(async next => expect(next.token).not.toBe(token), { dist });
    const local = await send('POST', '/api/presets', goodBody, { ...json, Origin: 'http://127.0.0.1:' + port });
    expect(local.status, local.body).toBe(201);
  }, { dist });
});

it('keeps old flows compatible, exposes active rules in both locales, and excludes ended runs from usage', async () => {
  const store = new Store();
  const old = graph();
  delete old.nodes.a!.rules;
  await store.applyPreset(old, layout);
  const { state: { runId: oldId } } = await store.initRun({ presetId: 'demo', entry: 'a' });
  expect(await cliJson(root(), 'cond', 'list')).toEqual({ schemaVersion: 1, conditions: {} });
  expect((await cliJson(root(), 'status', oldId)).activeRules).toEqual([]);
  const oldNext = await cliJson(root(), 'next', oldId, '--via', 'go');
  expect(oldNext.entry).not.toHaveProperty('activeConditions');
  await store.applyPreset(graph(), layout);
  const { state: { runId } } = await store.initRun({ presetId: 'demo', entry: 'a' });
  const { state: { runId: ended } } = await store.initRun({ presetId: 'demo', entry: 'a' });
  await store.changeRun(ended, { kind: 'close', cancel: true, reason: 'ended' });
  await cliJson(root(), 'cond', 'add', 'quiet', '--name', '静音时段');
  expect((await cliJson(root(), 'status', runId)).activeRules).toEqual([]);
  await cliJson(root(), 'cond', 'set', 'quiet', '--value', 'yes');
  const status = await cliJson(root(), 'status', runId);
  expect(status.activeRules).toEqual([{ cond: 'quiet', name: '静音时段', note: '不要打扰' }]);
  const zh = (await invoke(root(), ['status', runId, '--lang', 'zh-CN'])).stdout;
  expect(zh).toContain('原始描述\n生效中的条件规则（优先于预设规矩和上面的描述）:\n  静音时段: 不要打扰');
  const en = (await invoke(root(), ['status', runId, '--lang', 'en'])).stdout;
  expect(en).toContain('原始描述\nActive condition rules (override preset rules and the description above):\n  静音时段: 不要打扰');
  await withStudio(async ({ send }) => {
    const res = await send('GET', '/api/conditions');
    expect(res.json()).toEqual([{ id: 'quiet', name: '静音时段', type: 'bool', value: true, usage: { presets: 1, runs: 1 } }]);
    expect((await send('GET', '/api/bots')).json()).toEqual({ available: false, bots: [] });
  });
  const removed = await cliJson(root(), 'cond', 'remove', 'quiet');
  expect(removed.referencedBy).toEqual({ presets: ['demo'], runs: [runId] });
  expect((await cliJson(root(), 'cond', 'list')).conditions).toEqual({});
});

it('preserves the run layout file across CLI flow edits that omit --layout', async () => {
  const store = new Store();
  const initial = graph();
  await store.applyPreset(initial, layout);
  const { state: { runId } } = await store.initRun({ presetId: initial.id, entry: 'a' });
  const layoutFile = join(root(), 'runs', runId, 'layout.json');
  const before = await readFile(layoutFile);
  const flowFile = join(root(), 'edited.json');
  const edited = graph();
  delete edited.nodes.b;
  edited.nodes.a!.kind = 'end';
  edited.nodes.a!.exits = [];
  await writeFile(flowFile, JSON.stringify(edited));
  const apply = (version: number) => cliJson(root(), 'run', 'apply-flow', runId, flowFile,
    '--expected-version', String(version));

  expect(await apply(1)).toMatchObject({ state: { version: 2 } });
  expect(await readFile(layoutFile)).toEqual(before);
  const run = await store.readRun(runId);
  expect(Object.keys(run.flow.nodes)).toEqual(['a']);
  expect(run.layout.positions).toEqual({ a: layout.positions.a });
  expect(await cliJson(root(), 'status', runId)).toMatchObject({
    state: { version: 2 }, positions: [{ node: 'a', atEnd: true }],
  });
  expect(await cliJson(root(), 'check', runId)).toMatchObject({ errors: [] });
  await withStudio(async ({ send }) => {
    const response = await send('GET', '/api/runs/' + runId);
    expect(response.status, response.body).toBe(200);
    expect(response.json()).toMatchObject({ layout: run.layout, status: { state: { version: 2 } } });
  });

  // A later edit can restore the original node and reuse its retained coordinates.
  await writeFile(flowFile, JSON.stringify(initial));
  expect(await apply(2)).toMatchObject({ state: { version: 3 } });
  expect(await readFile(layoutFile)).toEqual(before);
  expect((await store.readRun(runId)).layout).toEqual(layout);
});

it('holds presets to their entries but not a run\'s copy of the flow', async () => {
  const store = new Store();
  await store.applyPreset({ ...graph(), nodes: { ...graph().nodes, a: { ...graph().nodes.a!, rules: [] } } }, layout);
  const runId = (await store.initRun({ presetId: 'demo', entry: 'a' })).state.runId;
  const without = (entries: string[]): Flow => ({ ...graph(), entries, nodes: { b: graph().nodes.b! } });
  const moved = { schemaVersion: 1 as const, positions: { b: { x: 10, y: 10 } } };
  await withStudio(async ({ call, tag }) => {
    const codes = async (body: unknown) => (await call('POST', '/api/check', body, 200)).errors.map((e: any) => e.code);
    expect(await codes({ flow: without([]) })).toContain('empty_entries');
    expect(await codes({ flow: without(['a']) })).toContain('missing_entry');
    for (const entries of [[], ['a']]) {
      // The run still stands on the deleted node, which saving resolves with a move.
      expect(await codes({ flow: without(entries), runId })).toEqual(['missing_position']);
    }
    const refused = await call('PUT', '/api/presets/demo', { flow: without([]), layout: moved }, 422, await tag('/api/presets/demo'));
    expect(refused.error.errors.map((e: any) => e.code)).toEqual(['empty_entries']);
    const run = await call('PUT', '/api/runs/' + runId + '/flow',
      { flow: without([]), layout: moved, move: { from: 'a', to: 'b' }, expectedVersion: 1 }, 200);
    expect(run.flow.entries).toEqual([]);
    // The saved copy still reads as a healthy run.
    const rows = await call('GET', '/api/runs', undefined, 200);
    expect(rows[0]).toMatchObject({ id: runId, status: 'active', positions: ['b'] });
  });
  const file = join(root(), 'copy.json');
  await writeFile(file, JSON.stringify(without(['a'])));
  await cliJson(root(), 'run', 'apply-flow', runId, file);
  expect((await cliJson(root(), 'status', runId)).positions[0].node).toBe('b');
});

it('leaves a deleted condition\'s rules off when a new condition is created', async () => {
  const store = new Store();
  const old = newConditionId();
  await store.setCondition(old, { name: '旧条件', value: true }, { onlyNew: true });
  const flow = graph();
  flow.nodes.a = { ...flow.nodes.a!, rules: [{ cond: old, note: '不要打扰' }] };
  await store.applyPreset(flow, layout);
  const runId = (await store.initRun({ presetId: 'demo', entry: 'a' })).state.runId;
  await withStudio(async ({ call, tag }) => {
    await call('DELETE', '/api/conditions/' + old, {}, 200, await tag('/api/conditions'));
    const fresh = newConditionId();
    expect(fresh).not.toBe(old);
    await call('POST', '/api/conditions', { id: fresh, name: '新条件' }, 201, await tag('/api/conditions'));
    await call('PATCH', '/api/conditions/' + fresh, { value: true }, 200, await tag('/api/conditions'));
    const checked = await call('POST', '/api/check', { flow }, 200);
    expect(checked.warnings.map((w: any) => w.code)).toContain('missing_condition');
  });
  expect((await cliJson(root(), 'status', runId)).activeRules).toEqual([]);
});

it('finishes only from a step without exits, cancels with a reason, and archives both', async () => {
  const store = new Store();
  await store.applyPreset(graph(), layout);
  const start = async () => (await store.initRun({ presetId: 'demo', entry: 'a' })).state.runId;
  const finished = await start();
  const cancelled = await start();
  await withStudio(async ({ call, send, token, port }) => {
    const path = '/api/runs/' + finished + '/close';
    const headers = { 'Content-Type': 'application/json', Origin: 'http://localhost:' + port };
    expect((await send('POST', path, '{"expectedVersion":1}', headers)).status).toBe(403);
    const baseline = await files(root());
    const refused = await call('POST', path, { expectedVersion: 1 }, 400);
    expect(refused.error).toEqual({
      code: 'INVALID_ARGUMENT',
      message: 'Node "起点" still has exits. Use fa next to reach an end node, or --cancel to cancel the run.',
    });
    await call('POST', path, { expectedVersion: 1, cancel: 'yes' }, 400);
    for (const reason of [undefined, '   ']) {
      expect((await call('POST', path, { expectedVersion: 1, cancel: true, reason }, 400)).error.code).toBe('REASON_REQUIRED');
    }
    expect((await call('POST', path, { expectedVersion: 2 }, 409)).error.code).toBe('CONFLICT');
    expect(await files(root())).toEqual(baseline);

    await call('POST', '/api/runs/' + finished + '/next', { expectedVersion: 1, via: 'go' }, 200);
    const done = await call('POST', path, { expectedVersion: 2 }, 200);
    expect(done).toMatchObject({ archived: true, state: { status: 'done', version: 3 } });
    expect(done.history.at(-1)).toMatchObject({ kind: 'close', actor: 'studio' });
    await call('POST', path, { expectedVersion: 3 }, 422);

    // Cancelling is allowed on any step.
    expect(await call('POST', '/api/runs/' + cancelled + '/close', { expectedVersion: 1, cancel: true, reason: ' dropped ' }, 200))
      .toMatchObject({ archived: true, state: { status: 'cancelled' } });
    expect((await store.readRun(cancelled)).history.at(-1)).toMatchObject({ reason: 'dropped', actor: 'studio' });
    expect(await call('GET', '/api/runs', undefined, 200)).toEqual([]);
  });
});

it('renames through meta.json without touching the version, history or state, and keeps the title', async () => {
  const store = new Store();
  await store.applyPreset(graph(), layout);
  const { state: { runId: id } } = await store.initRun({ presetId: 'demo', entry: 'a', title: 'Before' });
  const file = (name: string) => readFile(join(root(), 'runs', id, name), 'utf8');
  const [state, history] = [await file('state.json'), await file('history.jsonl')];
  const path = '/api/runs/' + id + '/title';
  await withStudio(async ({ call }) => {
    for (const title of ['  ', 'x'.repeat(81), 7]) await call('PUT', path, { title, expectedVersion: 1 }, 400);
    expect((await call('PUT', path, { title: 'After', expectedVersion: 2 }, 409)).error.code).toBe('CONFLICT');
    expect(await call('PUT', path, { title: '  After  ', expectedVersion: 1 }, 200))
      .toMatchObject({ archived: false, state: { title: 'After', version: 1 } });
    expect(await call('GET', '/api/runs', undefined, 200)).toMatchObject([{ id, title: 'After' }]);
    expect(await call('GET', '/api/runs/' + id, undefined, 200))
      .toMatchObject({ run: { title: 'After' }, status: { state: { title: 'After', version: 1 } } });
    expect([await file('state.json'), await file('history.jsonl')]).toEqual([state, history]);

    // Archiving, stepping and closing keep the new title, and state.json keeps the original one.
    await call('POST', '/api/runs/' + id + '/archive', { expectedVersion: 1 }, 200);
    await call('POST', '/api/runs/' + id + '/next', { expectedVersion: 1, via: 'go' }, 200);
    await call('POST', '/api/runs/' + id + '/close', { expectedVersion: 2 }, 200);
    expect(JSON.parse(await file('state.json')).title).toBe('Before');
    expect(await call('GET', '/api/runs?all=1', undefined, 200)).toMatchObject([{ id, title: 'After', status: 'done' }]);
  });
  expect(await cliJson(root(), 'list', '--all')).toMatchObject([{ runId: id, title: 'After' }]);
  expect(await cliJson(root(), 'run', 'rename', id, 'Ended, renamed')).toMatchObject({ archived: true, state: { title: 'Ended, renamed' } });
}, 15_000);

it('removes a preset under its revision and leaves the runs made from it readable', async () => {
  const store = new Store();
  await store.applyPreset(graph(), layout);
  const { state: { runId: id, presetName } } = await store.initRun({ presetId: 'demo', entry: 'a' });
  const stateFile = () => readFile(join(root(), 'runs', id, 'state.json'), 'utf8');
  const stored = await stateFile();
  const presets = async () => (await readdir(join(root(), 'presets'))).filter(name => name.startsWith('demo'));
  await expect(invoke(root(), ['preset', 'remove', 'demo', '--lang', 'en']))
    .rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('--yes') });
  expect(await presets()).toHaveLength(2);
  await withStudio(async ({ call, send, token, port, tag }) => {
    const path = '/api/presets/demo';
    const etag = await tag(path);
    const rulesHeader = { 'X-FlowAgent-Rules-Revision': 'none' };
    const headers = { 'Content-Type': 'application/json', Origin: 'http://localhost:' + port, 'If-Match': etag };
    expect((await send('DELETE', path, undefined, headers)).status).toBe(403);
    expect((await call('DELETE', path, undefined, 428)).error.code).toBe('PRECONDITION_REQUIRED');
    expect((await call('DELETE', path, undefined, 428, etag)).error.code).toBe('PRECONDITION_REQUIRED');
    expect((await call('DELETE', path, undefined, 409, '"' + '0'.repeat(64) + '"', rulesHeader)).error.code).toBe('CONFLICT');
    expect(await presets()).toHaveLength(2);
    expect(await call('GET', '/api/runs', undefined, 200)).toMatchObject([{ presetName }]);
    expect(await call('DELETE', path, undefined, 200, etag, rulesHeader)).toEqual({ id: 'demo' });
    expect(await presets()).toEqual([]);
    await call('DELETE', path, undefined, 404, etag, rulesHeader);
    expect(await call('GET', '/api/runs', undefined, 200)).toMatchObject([{ id, presetId: 'demo', presetName: 'demo' }]);
    expect(await call('GET', '/api/runs/' + id, undefined, 200))
      .toMatchObject({ run: { presetName: 'demo' }, status: { state: { presetName: 'demo' } } });
    expect(await call('GET', '/api/roles', undefined, 200)).toBeInstanceOf(Array);
    expect(await call('GET', '/api/conditions', undefined, 200)).toBeInstanceOf(Array);
    // Writing the run afterwards keeps the name it was created with on disk.
    await call('POST', '/api/runs/' + id + '/next', { expectedVersion: 1, via: 'go' }, 200);
  });
  expect(await cliJson(root(), 'list')).toMatchObject([{ runId: id, presetName: 'demo' }]);
  expect(JSON.parse(await stateFile())).toMatchObject({ presetName: JSON.parse(stored).presetName });
}, 15_000);

it('removes a preset from the command line once --yes is given', async () => {
  const store = new Store();
  await store.applyPreset(graph(), layout);
  expect(await cliJson(root(), 'preset', 'remove', 'demo', '--yes')).toEqual({ id: 'demo' });
  expect(await cliJson(root(), 'preset', 'list')).toEqual([]);
});

it('reads and replaces preset rules with an independent byte revision and rejects stale deletion confirmations', async () => {
  const store = new Store();
  const dir = join(root(), 'presets');
  const rulesFile = join(dir, 'demo.rules.json');
  await store.applyPreset(graph(), layout);
  await withStudio(async ({ call, send, tag, token }) => {
    const path = '/api/presets/demo';
    const rules = path + '/rules';
    const presetTag = await tag(path);
    const empty = await send('GET', rules);
    expect(empty.status).toBe(200);
    expect(empty.json()).toEqual({ version: 0, text: '' });
    expect(empty.headers.etag).toMatch(/^"[a-f0-9]{64}"$/u);
    expect((await call('GET', path, undefined, 200)).rulesRevision).toBe('none');
    const rulesHeader = (value: string) => ({ 'X-FlowAgent-Rules-Revision': value });
    const text = '🚀'.repeat(1996) + '\n末 行';
    const expected = { version: 1, text };
    expect((await send('PUT', rules, '{', { 'Content-Type': 'application/json' })).status).toBe(403);
    await call('PUT', rules, { text }, 403, empty.headers.etag, { 'X-FlowAgent-Token': 'incorrect' });
    await call('PUT', rules, { text }, 428);
    await call('PUT', rules, { text: 42 }, 409, '"' + '0'.repeat(64) + '"');
    await call('PUT', rules, { text: 42 }, 400, empty.headers.etag);
    const tooLong = await call('PUT', rules, { text: text + '🚀' }, 400, empty.headers.etag);
    expect(tooLong.error.message).toBe('Could not save rules: over 2000 characters');
    await expect(readFile(rulesFile)).rejects.toMatchObject({ code: 'ENOENT' });
    const update = await send('PUT', rules, JSON.stringify({ text }), {
      'Content-Type': 'application/json', 'If-Match': empty.headers.etag,
      'X-FlowAgent-Token': token,
    });
    expect(update.status).toBe(200);
    expect(update.json()).toEqual(expected);
    const bytes = await readFile(rulesFile);
    const first = '"' + createHash('sha256').update(bytes).digest('hex') + '"';
    expect(update.headers.etag).toBe(first);
    expect(await tag(rules)).toBe(first);
    expect(await tag(path)).toBe(presetTag);
    expect((await call('GET', path, undefined, 200)).rulesRevision).toBe(first);
    const all = await files(dir);
    expect(all).toHaveLength(3);
    await call('DELETE', path, undefined, 428, presetTag);
    await call('DELETE', path, undefined, 409, presetTag, rulesHeader('none'));
    await call('PUT', rules, { text }, 409, empty.headers.etag);
    expect(await call('PUT', rules, { text }, 200, first)).toEqual(expected);
    expect(await files(dir)).toEqual(all);

    // A byte-only edit also invalidates the read validator, even with the same version and text.
    await writeFile(rulesFile, Buffer.concat([bytes, Buffer.from('\n')]));
    const reformatted = await tag(rules);
    expect(reformatted).not.toBe(first);
    await call('PUT', rules, { text: 'other' }, 409, first);
    expect(await call('PUT', rules, { text: ' \n\t' }, 200, reformatted)).toEqual({ version: 2, text: '' });
    const cleared = await tag(rules);
    expect(await call('PUT', rules, { text: '' }, 200, cleared)).toEqual({ version: 2, text: '' });
    const beforeDelete = await files(dir);
    await call('DELETE', path, undefined, 409, presetTag, rulesHeader(first));
    expect(await files(dir)).toEqual(beforeDelete);
    await call('DELETE', path, undefined, 200, presetTag, rulesHeader(cleared));
    await call('GET', rules, undefined, 404);
    await call('PUT', rules, { text }, 404, cleared);
  });
}, 15_000);

it('previews the same rules JSON as status without ever marking the run as seen', async () => {
  const store = new Store();
  await store.applyPreset(graph(), layout);
  const { state: { runId } } = await store.initRun({ presetId: 'demo', entry: 'a' });
  const path = '/api/runs/' + runId;
  const seen = join(root(), 'runs', runId, 'rules-seen.json');
  await withStudio(async ({ call }) => {
    expect((await call('GET', path, undefined, 200)).status).not.toHaveProperty('presetRules');
    await store.setPresetRules('demo', '甲🚀');
    const first = (await call('GET', path, undefined, 200)).status;
    expect(first.presetRules).toEqual({ version: 1, chars: 2, fresh: true, text: '甲🚀' });
    expect((await call('GET', path, undefined, 200)).status).toEqual(first);
    await expect(readFile(seen)).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await cliJson(root(), 'status', runId)).presetRules).toEqual(first.presetRules);
    const updated = await readFile(seen);
    expect((await call('GET', path, undefined, 200)).status.presetRules).toEqual({ version: 1, chars: 2, fresh: false });
    await store.setPresetRules('demo', '');
    expect((await call('GET', path, undefined, 200)).status.presetRules).toEqual({ version: 2, chars: 0, fresh: true, text: '' });
    expect(await readFile(seen)).toEqual(updated);
    expect((await cliJson(root(), 'status', runId)).presetRules).toEqual({ version: 2, chars: 0, fresh: true, text: '' });
    expect((await call('GET', path, undefined, 200)).status).not.toHaveProperty('presetRules');
  });
}, 15_000);

it('renames only the name of a preset and leaves its layout file exactly as it was', async () => {
  const store = new Store();
  await store.applyPreset(graph(), layout);
  const flowFile = join(root(), 'presets', 'demo.json');
  const layoutFile = join(root(), 'presets', 'demo.layout.json');
  const { state: { runId } } = await store.initRun({ presetId: 'demo', entry: 'a' });
  await withStudio(async ({ call, tag }) => {
    const path = '/api/presets/demo/name';
    // A damaged layout, then none at all: neither is replaced by what reading fell back to.
    for (const broken of ['{ not a layout', undefined]) {
      if (broken === undefined) await rm(layoutFile);
      else await writeFile(layoutFile, broken);
      const before = JSON.parse(await readFile(flowFile, 'utf8'));
      const etag = await tag('/api/presets/demo');
      expect((await call('PUT', path, { name: 'x' }, 428)).error.code).toBe('PRECONDITION_REQUIRED');
      expect((await call('PUT', path, { name: 'x' }, 409, '"' + '0'.repeat(64) + '"')).error.code).toBe('CONFLICT');
      expect(await call('PUT', path, { name: '  Renamed  ' }, 200, etag)).toEqual({ id: 'demo', name: 'Renamed' });
      expect(JSON.parse(await readFile(flowFile, 'utf8'))).toEqual({ ...before, name: 'Renamed' });
      if (broken === undefined) await expect(readFile(layoutFile)).rejects.toMatchObject({ code: 'ENOENT' });
      else expect(await readFile(layoutFile, 'utf8')).toBe(broken);
    }
    const etag = await tag('/api/presets/demo');
    for (const name of ['  ', '🚀'.repeat(81), 7]) await call('PUT', path, { name }, 400, etag);
    await call('PUT', path, { name: '🚀'.repeat(80) }, 200, etag);
    // Run titles have the same limit.
    await call('PUT', '/api/runs/' + runId + '/title', { title: '🚀'.repeat(81), expectedVersion: 1 }, 400);
    await call('PUT', '/api/runs/' + runId + '/title', { title: '🚀'.repeat(80), expectedVersion: 1 }, 200);

    const stale = await tag('/api/presets/demo');
    await writeFile(flowFile, '{ not a flow');
    expect((await call('PUT', path, { name: 'x' }, 422, await revisionOfFile())).error.code).toBe('INVALID_JSON');
    expect(await readFile(flowFile, 'utf8')).toBe('{ not a flow');
    await call('PUT', '/api/presets/absent/name', { name: 'x' }, 404, stale);
  });
  // The ETag of a pair without a layout file, which a damaged flow cannot report itself.
  async function revisionOfFile() {
    const hash = createHash('sha256');
    const bytes = await readFile(flowFile);
    hash.update(bytes.length + ':').update(bytes).update('-:');
    return '"' + hash.digest('hex') + '"';
  }
}, 15_000);

it('restores both preset sidecars on failed deletion and never hands them to a later preset', async () => {
  const store = new Store();
  const dir = join(root(), 'presets');
  const layoutFile = join(dir, 'demo.layout.json');
  await store.applyPreset(graph(), layout);
  await store.setPresetRules('demo', 'Do not inherit');
  const liveFiles = async () => (await files(dir)).filter(([name]) => !name.startsWith('.'));
  const whole = await liveFiles();
  await withStudio(async ({ call, tag }) => {
    const path = '/api/presets/demo';
    const rulesHeader = { 'X-FlowAgent-Rules-Revision': await tag(path + '/rules') };
    const rename = fs.rename;
    const failingMove = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (String(from).endsWith('demo.rules.json')) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      return rename(from, to);
    });
    syncBuiltinESMExports();
    try {
      expect((await call('DELETE', path, undefined, 422, await tag(path), rulesHeader)).error.code).toBe('IO_ERROR');
    } finally {
      failingMove.mockRestore();
      syncBuiltinESMExports();
    }
    expect(await liveFiles()).toEqual(whole);
    const unlink = fs.unlink;
    const failing = vi.spyOn(fs, 'unlink').mockImplementation(async file => {
      if (String(file).endsWith('demo.json')) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      return unlink(file);
    });
    syncBuiltinESMExports();
    try {
      expect((await call('DELETE', path, undefined, 422, await tag(path), rulesHeader)).error.code).toBe('IO_ERROR');
    } finally {
      failing.mockRestore();
      syncBuiltinESMExports();
    }
    expect(await liveFiles()).toEqual(whole);
    expect((await readdir(dir)).filter(name => name.endsWith('.deleting'))).toEqual([]);

    // Trying again works, and a new preset under the same ID starts without the old layout.
    expect(await call('DELETE', path, undefined, 200, await tag(path), rulesHeader)).toEqual({ id: 'demo' });
    expect(await readdir(dir)).toEqual([]);
    await store.applyPreset(graph());
    expect(JSON.parse(await readFile(layoutFile, 'utf8')).positions).toEqual({});

    await store.applyPreset(graph(), layout);
    await store.setPresetRules('demo', 'Do not inherit');
    rulesHeader['X-FlowAgent-Rules-Revision'] = await tag(path + '/rules');
    const remove = vi.spyOn(fs, 'rm').mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EBUSY' }));
    syncBuiltinESMExports();
    try {
      expect(await call('DELETE', path, undefined, 200, await tag(path), rulesHeader)).toEqual({ id: 'demo', cleanupPending: true });
    } finally {
      remove.mockRestore();
      syncBuiltinESMExports();
    }
    expect(await readdir(dir)).toEqual([expect.stringMatching(/^\..+\.deleting$/u)]);
    await call('GET', path, undefined, 404);
    expect(await store.listPresetIds()).toEqual([]);
    await store.applyPreset(graph());
    expect(JSON.parse(await readFile(layoutFile, 'utf8')).positions).toEqual({});
    expect((await store.readPresetRules('demo')).rules).toMatchObject({ version: 0, text: '' });
  });
}, 15_000);

it.each([false, true])('retries a failed preset rollback and blocks access to stranded rules (persistent=%s)', async persistent => {
  const store = new Store();
  const dir = join(root(), 'presets');
  const flowPath = join(dir, 'demo.json');
  const rulesPath = join(dir, 'demo.rules.json');
  const stranded = join(dir, '.demo.recovering', 'rules.json');
  const preset = '/api/presets/demo';
  await store.applyPreset(graph(), layout);
  await store.setPresetRules('demo', 'Old');
  await store.setPresetRules('demo', 'Important');
  const { state: { runId } } = await store.initRun({ presetId: 'demo', entry: 'a' });
  const original = await files(dir);
  await withStudio(async ({ call, tag }) => {
    const etag = await tag(preset);
    const rulesEtag = await tag(preset + '/rules');
    const headers = { 'X-FlowAgent-Rules-Revision': rulesEtag };
    const { unlink, rename } = fs;
    const fail = (code: string) => Object.assign(new Error('injected failure'), { code });
    const deleteFailure = vi.spyOn(fs, 'unlink').mockImplementation(async file => {
      if (String(file) === flowPath) throw fail('EBUSY');
      return unlink(file);
    });
    let restoreAttempts = 0;
    const restoreFailure = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (String(to) === rulesPath && String(from).endsWith('.recovering' + sep + 'rules.json')) {
        const transient = ['EBUSY', 'EPERM', 'EACCES'][restoreAttempts++];
        if (persistent || transient) throw fail(transient ?? 'EBUSY');
      }
      return rename(from, to);
    });
    syncBuiltinESMExports();
    let result;
    try { result = await call('DELETE', preset, undefined, 422, etag, headers); }
    finally { deleteFailure.mockRestore(); restoreFailure.mockRestore(); syncBuiltinESMExports(); }
    expect(restoreAttempts).toBe(4);
    expect(result!.error.code).toBe(persistent ? 'PRESET_RECOVERY_REQUIRED' : 'IO_ERROR');
    if (persistent) {
      expect(result!.error.message).toContain('demo');
      expect(result!.error.message).toContain(stranded);
      expect(await readFile(flowPath)).toEqual(original.find(([name]) => name === 'demo.json')![1]);
      expect(await readFile(stranded)).toEqual(original.find(([name]) => name === 'demo.rules.json')![1]);
      expect(await readFile(join(dir, 'demo.layout.json'))).toEqual(original.find(([name]) => name === 'demo.layout.json')![1]);
      await expect(readFile(rulesPath)).rejects.toMatchObject({ code: 'ENOENT' });
      for (const [method, path, body] of [
        ['GET', preset, undefined], ['GET', preset + '/rules', undefined], ['PUT', preset + '/rules', { text: 'Overwrite' }],
        ['DELETE', preset, undefined], ['GET', '/api/runs/' + runId, undefined],
      ] as const) {
        expect((await call(method, path, body, 422, method === 'PUT' ? rulesEtag : etag, headers)).error)
          .toMatchObject({ code: 'PRESET_RECOVERY_REQUIRED', message: expect.stringContaining(stranded) });
      }
      await expect(store.copyPreset('demo', 'copy')).rejects.toMatchObject({
        code: 'PRESET_RECOVERY_REQUIRED', data: { id: 'demo', rulesPath: stranded },
      });
      await expect(invoke(root(), ['preset', 'rules', 'demo', '--lang', 'zh-CN']))
        .rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('预设删除未完成') });
      await rename(stranded, rulesPath);
    }
    expect(await files(dir)).toEqual(original);
    expect(await call('GET', preset + '/rules', undefined, 200)).toEqual({ version: 2, text: 'Important' });
    expect(await call('PUT', preset + '/rules', { text: 'Restored' }, 200, rulesEtag))
      .toEqual({ version: 3, text: 'Restored' });
  });
}, 15_000);

it('round-trips structured routing rules via PUT and GET /api/roles and enforces non-empty routing', async () => {
  await withStudio(async ({ call, tag }) => {
    const etag1 = await tag('/api/roles');
    const saved = await call('PUT', '/api/roles/builder', {
      name: 'Builder',
      color: '#16866F',
      binding: {
        type: 'routing',
        text: 'General note',
        rules: [
          { when: '  Backend ', target: ' Model A ', note: ' run tests ' },
          { when: 'Docs', target: 'Model B', note: '   ' },
        ],
      },
    }, 200, etag1);
    expect(saved.binding).toEqual({
      type: 'routing',
      text: 'General note',
      rules: [
        { when: 'Backend', target: 'Model A', note: 'run tests' },
        { when: 'Docs', target: 'Model B' },
      ],
    });
    const list1 = await call('GET', '/api/roles', undefined, 200);
    expect(list1.find((r: { id: string }) => r.id === 'builder').binding).toEqual(saved.binding);

    // Delete all rules but keep non-empty text
    const etag2 = await tag('/api/roles');
    const noteOnly = await call('PUT', '/api/roles/builder', {
      name: 'Builder',
      color: '#16866F',
      binding: { type: 'routing', text: 'Only note left' },
    }, 200, etag2);
    expect(noteOnly.binding).toEqual({ type: 'routing', text: 'Only note left' });

    // Reject both empty
    const etag3 = await tag('/api/roles');
    const rejected = await call('PUT', '/api/roles/builder', {
      name: 'Builder',
      color: '#16866F',
      binding: { type: 'routing', text: '   ', rules: [] },
    }, 422, etag3);
    expect(rejected.error.code).toBe('INVALID_DATA');
  });
}, 15_000);
