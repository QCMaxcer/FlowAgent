import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import type { Server } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { Store } from '../packages/core/src/index.js';
import type { Flow } from '../packages/core/src/index.js';
import { createOrcaAdapter } from '../packages/orca-adapter/src/index.js';
import type { OrcaExecutor } from '../packages/orca-adapter/src/index.js';
import { createStudioServer, listenStudio, validStudioHost } from '../packages/cli/src/studio.js';
import { temporaryHome } from './home.js';

temporaryHome();
const cli = fileURLToPath(new URL('../packages/cli/dist/main.js', import.meta.url));
const cliPackage = new URL('../packages/cli/package.json', import.meta.url);
const fake = new URL('./fixtures/orca-fake.cjs', import.meta.url);
const example = new URL('../examples/presets/linear.json', import.meta.url);
const home = () => process.env.FLOWAGENT_HOME!;
const fakeEnv = { FLOWAGENT_ORCA: 'on', FLOWAGENT_ORCA_BIN: process.execPath };

const invoke = (args: string[], env: NodeJS.ProcessEnv = {}) =>
  promisify(execFile)(process.execPath, [cli, ...args], {
    cwd: home(), env: { ...process.env, ...env }, timeout: 15_000,
  });

async function cliJson(args: string[], env: NodeJS.ProcessEnv = {}) {
  const { stdout, stderr } = await invoke(['--json', ...args], env);
  expect(stderr).toBe('');
  const parsed = JSON.parse(stdout);
  expect(parsed.ok).toBe(true);
  return parsed.result;
}

function http(port: number, path: string, method = 'GET', host: string | null = '127.0.0.1:' + port) {
  return new Promise<{
    code: number | undefined; body: string; json: () => any; headers: import('node:http').IncomingHttpHeaders;
  }>((resolve, reject) => {
    const req = request({
      host: '127.0.0.1', port, path, method, setHost: false, headers: host === null ? undefined : { Host: host }, agent: false,
    }, res => {
      res.setEncoding('utf8');
      let body = '';
      res.on('data', (chunk: string) => { body += chunk; });
      res.once('end', () => resolve({
        code: res.statusCode, body, json: () => JSON.parse(body), headers: res.headers,
      }));
      res.once('error', reject);
    });
    req.setTimeout(13_000, () => req.destroy(new Error('HTTP request timed out')));
    req.once('error', reject);
    req.end();
  });
}

async function get(port: number, path: string) {
  const response = await http(port, path);
  expect(response.code, response.body).toBe(200);
  expect(response.headers['access-control-allow-origin']).toBeUndefined();
  return response.json();
}

async function close(server: Server) {
  const closing = once(server, 'close');
  server.close();
  server.closeAllConnections();
  await closing;
}

async function withCliStudio<T>(env: NodeJS.ProcessEnv, check: (port: number) => Promise<T>) {
  const reservation = createServer();
  const { port } = await listenStudio(reservation, 0);
  await close(reservation);
  const child = spawn(process.execPath, [cli, 'studio', '--no-open', '--port', String(port), '--json'], {
    cwd: home(), env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  let stdout = '';
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const stopped = new Promise<void>(resolve => child.once('close', () => resolve()));
  let startupTimeout: NodeJS.Timeout | undefined;
  try {
    const line = await new Promise<string>((resolve, reject) => {
      startupTimeout = setTimeout(() => reject(new Error('Studio startup timed out: ' + stderr)), 4_000);
      child.once('error', reject);
      child.once('exit', code => reject(new Error(`Studio exited (${code}): ${stderr}`)));
      child.stdout.setEncoding('utf8').on('data', chunk => {
        stdout += chunk;
        const end = stdout.indexOf('\n');
        if (end !== -1) resolve(stdout.slice(0, end));
      });
    });
    clearTimeout(startupTimeout);
    expect(JSON.parse(line)).toEqual({ ok: true, result: { url: 'http://127.0.0.1:' + port } });
    return await check(port);
  } finally {
    clearTimeout(startupTimeout);
    child.kill();
    await stopped;
  }
}

async function withServer<T>(check: (port: number) => Promise<T>, options: {
  dist?: string; orca?: ReturnType<typeof createOrcaAdapter>;
} = {}) {
  const server = createStudioServer({
    store: new Store(), orca: createOrcaAdapter({ disabled: true }),
    dist: join(home(), 'dist'), locale: 'zh-CN', ...options,
  });
  const address = await listenStudio(server, 0);
  try {
    expect(address).toEqual({ address: '127.0.0.1', family: 'IPv4', port: address.port });
    return await check(address.port);
  } finally {
    await close(server);
  }
}

async function setup() {
  const store = new Store();
  const roles = [
    { id: 'builder', name: 'Builder', color: '#123456', binding: { type: 'orca-bot', bot: 'fixture tester' } },
    { id: 'reviewer', name: 'Reviewer', color: '#654321', binding: { type: 'orca-bot', bot: 'Missing' } },
    { id: 'owner', name: 'Owner', color: '#445566', binding: { type: 'human' } },
  ] as const;
  for (const { id, ...role } of roles) await store.setRole(id, role);
  const flow: Flow = JSON.parse(await readFile(example, 'utf8'));
  flow.nodes.intake!.roles = ['owner'];
  flow.nodes.prepare!.roles = ['reviewer', 'builder'];
  flow.nodes.prepare!.owner = true;
  const preset = await store.applyPreset(flow, { schemaVersion: 1, positions: { intake: { x: 10, y: 20 } } });
  return { store, roles, flow: preset.flow, layout: preset.layout };
}

it('uses the same list/status data as the compiled CLI, including cached Orca items and full history', async () => {
  await copyFile(fake, join(home(), 'bot'));
  const { store, roles, flow, layout } = await setup();
  const { state: { runId: active } } = await store.initRun({
    presetId: flow.id, entry: 'intake', title: '按原文显示', links: [{ type: 'orca-item', ref: 140 }],
  });
  await store.changeRun(active, { kind: 'next', via: 'accept' });
  await store.changeRun(active, { kind: 'undo' });
  const snapshot = await store.changeRun(active, { kind: 'jump', to: 'prepare', reason: 'skip' }, { actor: 'worker' });
  const { state: { runId: done } } = await store.initRun({ presetId: flow.id, entry: 'intake' });
  await store.changeRun(done, { kind: 'jump', to: 'finish', reason: 'complete' });
  await store.changeRun(done, { kind: 'close' });
  const { state: { runId: cancelled } } = await store.initRun({ presetId: flow.id, entry: 'intake' });
  await store.changeRun(cancelled, { kind: 'close', cancel: true, reason: 'cancel' });
  const cliList = await cliJson(['list', '--all'], fakeEnv);
  const cliStatus = await cliJson(['status', active], fakeEnv);

  await withCliStudio(fakeEnv, async port => {
    expect(await get(port, '/api/meta')).toEqual({
      version: JSON.parse(await readFile(cliPackage, 'utf8')).version, locale: 'en', orca: { available: true },
    });
    const detail = await get(port, '/api/runs/' + active);
    expect(detail.status).toStrictEqual(cliStatus);
    expect(detail.history).toEqual(snapshot.history);
    expect(detail.history.map((x: { kind: string }) => x.kind)).toEqual(['init', 'next', 'undo', 'jump']);
    expect(detail.flow).toEqual(flow);
    expect(detail.layout).toEqual(layout);
    const listing = await get(port, '/api/runs?all=1');
    expect(listing.map((r: { id: string }) => r.id)).toEqual(cliList.map((r: { runId: string }) => r.runId));
    for (const state of cliList) {
      const cliDetail = state.runId === active ? cliStatus : await cliJson(['status', state.runId], fakeEnv);
      const position = cliDetail.positions[0];
      const item = state.orca?.[0]?.result;
      const lastAt = (await store.readRun(state.runId)).history.at(-1)!.at;
      expect(listing.find((r: { id: string }) => r.id === state.runId)).toEqual({
        id: state.runId, title: state.title ?? state.runId, presetId: state.presetId, presetName: state.presetName,
        status: state.status, archived: state.archived, positions: state.positions.map((p: { node: string }) => p.node),
        current: {
          nodeId: position.node, title: position.title, page: position.page,
          roles: position.roles.map(({ id, name, color }: { id: string; name: string; color: string }) => ({ id, name, color })),
          owner: position.owner, visits: position.visits,
        },
        lastAt, link: state.links.length ? { type: 'orca-item', n: state.links[0].ref } : null,
        orca: item ? { title: item.title, status: item.status } : null,
      });
    }
    expect(await get(port, '/api/runs')).toEqual([detail.run]);
    expect(await get(port, '/api/runs?all=0')).toEqual([detail.run]);
    expect(await get(port, '/api/presets')).toEqual([{
      id: flow.id, name: flow.name, pages: flow.pages, entries: flow.entries, nodeCount: Object.keys(flow.nodes).length,
    }]);
    expect(await get(port, '/api/presets/' + flow.id)).toEqual({ flow, layout, rulesRevision: 'none' });
    expect(await get(port, '/api/roles')).toEqual(roles.map(role => ({
      ...role, check: role.id === 'builder' ? 'ok' : role.id === 'reviewer' ? 'missing' : 'na',
      activeRuns: role.id === 'owner' ? [] : [active],
      usage: { presets: 1, runs: 1 },
    })));
  });
  const calls = (await readFile(join(home(), 'orca-calls.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  expect(calls).toEqual([
    ['item', 'show', '140', '--json'], ['item', 'show', '140', '--json'],
    ['list', '--json'], ['item', 'show', '140', '--json'],
  ]);
  expect((await store.readRun(active)).history).toEqual(snapshot.history);
}, 15_000);

it.each([
  { code: 'ORCA_NOT_FOUND', mode: 'missing' }, { code: 'ORCA_EXIT_NONZERO', mode: 'nonzero' },
])('returns 200 without Orca but preserves the nested CLI diagnostic ($code)', async ({ code, mode }) => {
  await copyFile(fake, join(home(), 'bot'));
  const { store, flow } = await setup();
  const run = await store.initRun({ presetId: flow.id, entry: 'intake', links: [{ type: 'orca-item', ref: 140 }] });
  const id = run.state.runId;
  const unavailable = {
    ...fakeEnv, FLOWAGENT_LANG: 'zh-CN', FLOWAGENT_TEST_ORCA_MODE: mode,
    FLOWAGENT_ORCA_BIN: mode === 'missing' ? join(home(), 'missing.exe') : process.execPath,
  };
  await withCliStudio(unavailable, async port => {
    expect(await get(port, '/api/meta')).toMatchObject({ locale: 'zh-CN', orca: { available: false } });
    const [row] = await get(port, '/api/runs');
    expect(row).toMatchObject({ id, link: { type: 'orca-item', n: 140 }, orca: null });
    const detail = await get(port, '/api/runs/' + id);
    expect(detail.run).toEqual(row);
    expect(detail.status).toEqual(await cliJson(['status', id], unavailable));
    expect(detail.status.orca).toMatchObject([{ ref: 140, ok: false, error: { code } }]);
    const roles = await get(port, '/api/roles');
    expect(roles.map((role: { check: string }) => role.check)).toEqual(['na', 'na', 'na']);
    expect(await get(port, '/api/presets')).toHaveLength(1);
    expect(await get(port, '/api/presets/' + flow.id)).toMatchObject({ flow });
  });
  if (mode === 'missing') await expect(readFile(join(home(), 'orca-calls.jsonl'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('degrades while an Orca item is pending, then reuses its cached result', async () => {
  const { store, flow } = await setup();
  await store.initRun({ presetId: flow.id, entry: 'intake', links: [{ type: 'orca-item', ref: 140 }] });
  const calls: (readonly string[])[] = [];
  const item = { number: 140, title: '测试事项', status: 'needs-you' };
  let completeItem!: () => void;
  const pendingItem = new Promise<Awaited<ReturnType<OrcaExecutor>>>(resolve => {
    completeItem = () => resolve({ ok: true, result: {
      exitCode: 0, stdout: JSON.stringify({ ok: true, result: { item } }),
    } });
  });
  const orca = createOrcaAdapter({
    env: fakeEnv,
    execute: async args => {
      calls.push(args);
      if (args[1] === 'list') return { ok: true, result: { exitCode: 0, stdout: '{"ok":true,"result":{"bots":[]}}' } };
      return pendingItem;
    },
  });
  await withServer(async port => {
    const start = performance.now();
    const [row] = await get(port, '/api/runs');
    expect(row.orca).toBeNull();
    expect(performance.now() - start).toBeLessThan(3_000);
    const expectedCalls = [['bot', 'list', '--json'], ['bot', 'item', 'show', '140', '--json']];
    expect(calls).toEqual(expectedCalls);
    completeItem();
    const [refreshed] = await get(port, '/api/runs');
    expect(refreshed).toEqual({ ...row, orca: { title: item.title, status: item.status } });
    expect(calls).toEqual(expectedCalls);
  }, { orca });
});

it('isolates unreadable and invalid runs and reads run snapshots even if their preset is gone', async () => {
  const { store, flow } = await setup();
  const id = async () => (await store.initRun({ presetId: flow.id, entry: 'intake' })).state.runId;
  const [good, malformed, missing, invalid] = [await id(), await id(), await id(), await id()];
  await writeFile(join(home(), 'runs', malformed, 'history.jsonl'), '{');
  await rm(join(home(), 'runs', missing, 'layout.json'));
  // Entries are not checked on a run's copy, so damage it with an exit that leads nowhere.
  await writeFile(join(home(), 'runs', invalid, 'flow.json'), JSON.stringify({ ...flow,
    nodes: { ...flow.nodes, intake: { ...flow.nodes.intake!, exits: [{ name: 'lost', to: 'missing' }] } } }));
  await rm(join(home(), 'presets', flow.id + '.json'));
  await withCliStudio({ FLOWAGENT_LANG: 'zh-CN' }, async port => {
    const rows = await get(port, '/api/runs');
    expect(rows.map((r: { id: string }) => r.id)).toEqual([good, malformed, missing, invalid].sort());
    expect(rows.find((r: { id: string }) => r.id === good)).toMatchObject({ status: 'active' });
    for (const [broken, code] of [[malformed, 'INVALID_JSON'], [missing, 'NOT_FOUND'], [invalid, 'CHECK_FAILED']]) {
      const row = rows.find((r: { id: string }) => r.id === broken);
      expect(row).toEqual({ id: broken, broken: true, error: { code, message: expect.any(String) } });
      const detail = await http(port, '/api/runs/' + broken);
      expect(detail.code).toBe(code === 'NOT_FOUND' ? 404 : 422);
      expect(detail.json()).toEqual({ error: row.error });
    }
    expect(await get(port, '/api/runs/' + good)).toMatchObject({ flow });
    expect(await get(port, '/api/presets')).toEqual([]);
    const preset = await http(port, '/api/presets/' + flow.id);
    expect(preset.code).toBe(404);
    expect(preset.json()).toEqual({ error: { code: 'NOT_FOUND', message: '找不到对象或文件。' } });
  });
});

it('isolates broken presets and returns valid presets with a null layout when the sidecar is unusable', async () => {
  const { store, flow, layout } = await setup();
  const brokenId = 'a-broken';
  const layoutId = 'z-layout';
  const brokenPath = join(home(), 'presets', brokenId + '.json');
  const layoutPath = join(home(), 'presets', layoutId + '.layout.json');
  const { flow: layoutFlow } = await store.applyPreset({ ...flow, id: layoutId }, layout);
  await writeFile(brokenPath, '{');
  await writeFile(layoutPath, JSON.stringify({ schemaVersion: 1, positions: null }));

  const { id, name, pages, entries, nodes } = flow;
  const summary = { id, name, pages, entries, nodeCount: Object.keys(nodes).length };
  await withCliStudio({ FLOWAGENT_LANG: 'zh-CN' }, async port => {
    const layoutRow = { ...summary, id: layoutId, layout: null };
    async function expectRowsAndBrokenDetail(error: { code: string; message: string }) {
      expect(await get(port, '/api/presets')).toEqual([{ id: brokenId, broken: true, error }, summary, layoutRow]);
      const detail = await http(port, '/api/presets/' + brokenId);
      expect(detail.code).toBe(422);
      expect(detail.json()).toEqual({ error });
    }
    await expectRowsAndBrokenDetail({ code: 'INVALID_JSON', message: 'JSON 已损坏。' });
    expect(await get(port, '/api/presets/' + id)).toEqual({ flow, layout, rulesRevision: 'none' });
    expect(await get(port, '/api/presets/' + layoutId)).toEqual({ flow: layoutFlow, layout: null, rulesRevision: 'none' });

    await rm(layoutPath);
    await writeFile(brokenPath, JSON.stringify({ ...flow, id: brokenId, entries: ['missing'] }));
    await expectRowsAndBrokenDetail({ code: 'CHECK_FAILED', message: '流程未通过结构检查。' });
    expect(await get(port, '/api/presets/' + layoutId)).toEqual({ flow: layoutFlow, layout: null, rulesRevision: 'none' });

    await writeFile(brokenPath, JSON.stringify({ ...flow, id: 'Invalid!' }));
    await expectRowsAndBrokenDetail({ code: 'INVALID_DATA', message: '数据无效或保存的状态不一致。' });
    expect((await http(port, '/api/presets/Invalid!')).code).toBe(400);
  });
});

it('checks the loopback Host and uses port 80 when the authority omits a port', () => {
  expect(validStudioHost(['127.0.0.1'], 80)).toBe(true);
  expect(validStudioHost(['LoCaLhOsT'], 80)).toBe(true);
  expect(validStudioHost(['127.0.0.1:80'], 80)).toBe(true);
  expect(validStudioHost(['localhost:80'], 80)).toBe(true);
  expect(validStudioHost(['127.0.0.1'], 4318)).toBe(false);
  expect(validStudioHost(['localhost'], 4318)).toBe(false);
  expect(validStudioHost(['127.0.0.1:4318'], 4318)).toBe(true);
  expect(validStudioHost(['LOCALHOST:4318'], 4318)).toBe(true);
  expect(validStudioHost(['localhost:80'], 4318)).toBe(false);
  expect(validStudioHost(['elsewhere.test:4318'], 4318)).toBe(false);
  expect(validStudioHost(undefined, 4318)).toBe(false);
  expect(validStudioHost(['localhost:4318', 'localhost:4318'], 4318)).toBe(false);
});

it('rejects non-GET and invalid Host, while an unbuilt Studio and empty data return 200', async () => {
  await withServer(async port => {
    for (const path of ['/api/runs', '/api/presets', '/api/roles']) expect(await get(port, path)).toEqual([]);
    expect(await get(port, '/api/meta')).toMatchObject({ locale: 'zh-CN', orca: { available: false } });
    for (const method of ['POST', 'PUT', 'HEAD', 'OPTIONS', 'DELETE']) {
      const response = await http(port, '/api/runs', method);
      expect(response.code).toBe(405);
      expect(response.headers.allow).toBe('GET');
      expect(response.headers['access-control-allow-origin']).toBeUndefined();
      if (method !== 'HEAD') {
        expect(response.json()).toEqual({ error: { code: 'METHOD_NOT_ALLOWED', message: '仅接受 GET 请求。' } });
      }
    }
    for (const host of [null, 'elsewhere.test:' + port, '127.0.0.1', 'localhost:1']) {
      const response = await http(port, '/', 'GET', host);
      expect(response.code).toBe(403);
      expect(response.json()).toEqual({ error: { code: 'FORBIDDEN', message: '禁止访问。' } });
    }
    const page = await http(port, '/', 'GET', 'localhost:' + port);
    expect(page.code).toBe(200);
    expect(page.body).toContain('网页尚未构建');
    expect(page.headers['content-type']).toContain('text/html');
    expect((await http(port, '/api/missing')).code).toBe(404);
    expect((await http(port, '/%2e%2e/roles.json')).code).toBe(403);
  });
});

it('serves a static asset from dist but rejects paths and links that escape it', async () => {
  const dist = join(home(), 'dist');
  const outside = join(home(), 'outside');
  await mkdir(join(dist, 'assets'), { recursive: true });
  await mkdir(outside);
  await writeFile(join(dist, 'index.html'), '<main>Studio</main>');
  await writeFile(join(dist, 'assets', 'test.js'), 'export {};');
  await writeFile(join(outside, 'private.txt'), 'outside dist');
  await symlink(outside, join(dist, 'linked'), 'junction');
  await withServer(async port => {
    expect(await http(port, '/')).toMatchObject({ code: 200,
      body: expect.stringMatching(/^<meta name="flowagent-token" content="[a-f0-9]{64}"><main>Studio<\/main>$/u),
    });
    expect(await http(port, '/assets/test.js?version=1')).toMatchObject({
      code: 200, body: 'export {};', headers: { 'content-type': 'text/javascript; charset=utf-8' },
    });
    for (const path of [
      '/../outside/private.txt', '/%2e%2e/outside/private.txt', '/..%2foutside/private.txt',
      '/..%5coutside/private.txt', '/linked/private.txt',
    ]) {
      const response = await http(port, path);
      expect(response.code, path).toBe(403);
      expect(response.json().error.code).toBe('FORBIDDEN');
    }
    expect((await http(port, '/missing.js')).code).toBe(404);
  });
});

it('exits with a localized --port hint when the requested listen port is used', async () => {
  await withServer(async port => {
    await expect(invoke(['studio', '--port', String(port), '--no-open', '--lang', 'zh-CN'])).rejects.toMatchObject({
      code: 1, stdout: '', stderr: expect.stringContaining('请用 --port 指定其他端口'),
    });
  });
  await expect(invoke(['studio', '--port', '65536', '--no-open'])).rejects.toMatchObject({ code: 1 });
});
