import { execFile } from 'node:child_process';
import fs, { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, it, vi } from 'vitest';
import { importExamples } from '../packages/cli/src/examples.js';
import type { Flow, Store as StoreType } from '../packages/core/src/index.js';
import { temporaryHome } from './home.js';

temporaryHome();
const requireFromCli = createRequire(new URL('../packages/cli/package.json', import.meta.url));
const { Store }: { Store: typeof StoreType } = await import(pathToFileURL(requireFromCli.resolve('@flowagent/core')).href);
const cli = fileURLToPath(new URL('../packages/cli/dist/main.js', import.meta.url));
const asset = (file: string) => new URL('../examples/' + file, import.meta.url);
const root = () => process.env.FLOWAGENT_HOME!;
const presetIds = ['linear', 'solo-agent', 'team-review'];
const roleIds = ['builder', 'operator', 'reviewer'];

function invoke(args: string[], home = root()) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
    execFile(process.execPath, [cli, ...args], { cwd: root(), env: { ...process.env, FLOWAGENT_HOME: home }, timeout: 10_000 },
      (error, stdout, stderr) => {
        if (error && typeof error.code !== 'number') { reject(error); return; }
        resolve({ code: typeof error?.code === 'number' ? error.code : 0, stdout, stderr });
      });
  });
}

async function cliJson(...args: string[]) {
  const { code, stdout, stderr } = await invoke(['--json', ...args]);
  expect(code, stdout + stderr).toBe(0);
  expect(stderr).toBe('');
  const { ok, result } = JSON.parse(stdout);
  expect(ok).toBe(true);
  return result;
}

const sourceFlow = async (id: string): Promise<Flow> =>
  JSON.parse(await readFile(asset(`presets/${id}.json`), 'utf8'));
const sourceLayout = async (id: string): Promise<unknown> =>
  JSON.parse(await readFile(asset(`presets/${id}.layout.json`), 'utf8'));
const sourceRules = (id: string) => readFile(asset(`presets/${id}.rules.md`), 'utf8');
function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { resolve, promise };
}

it('imports all examples from outside the checkout, with valid flows, original layouts and exact rules', async () => {
  expect(await cliJson('init')).toEqual({
    importedPresets: presetIds, skippedPresets: [], importedRoles: roleIds, skippedRoles: [],
  });
  expect(await cliJson('init')).toEqual({
    importedPresets: [], skippedPresets: presetIds, importedRoles: [], skippedRoles: roleIds,
  });
  for (const id of presetIds) {
    const { entries } = await sourceFlow(id);
    expect(await cliJson('check', id)).toEqual({ errors: [], warnings: [] });
    expect(await new Store().check(id)).toEqual({ errors: [], warnings: [] });
    expect((await cliJson('preset', 'show', id)).layout).toEqual(await sourceLayout(id));
    const rules = await cliJson('preset', 'rules', id);
    const run = await cliJson('run', 'init', '--preset', id, '--entry', entries[0]!);
    if (id === 'linear') {
      expect(rules).toEqual({ version: 0, text: '' });
      expect(run).not.toHaveProperty('presetRules');
      await expect(readFile(join(root(), 'presets', 'linear.rules.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    } else {
      const text = await sourceRules(id);
      expect(text).toMatch(/\n$/u);
      expect(rules).toEqual({ version: 1, text });
      expect(run.presetRules).toMatchObject({ version: 1, text });
    }
  }
}, 15_000);

it.each([
  { id: 'linear', roles: [] },
  { id: 'solo-agent', roles: ['builder'] },
  { id: 'team-review', roles: roleIds },
])('imports only the roles needed by $id', async ({ id, roles }) => {
  expect(await cliJson('init', '--preset', id)).toEqual({
    importedPresets: [id], skippedPresets: [], importedRoles: roles, skippedRoles: [],
  });
  expect(Object.keys((await new Store().readRoles()).roles).sort()).toEqual(roles);
  expect(await new Store().listPresetIds()).toEqual([id]);
  if (id === 'linear') expect(await readdir(root())).toEqual(['presets']);
});

it('rejects an unknown ID before creating the home and localizes help and output', async () => {
  const home = join(root(), 'missing');
  const error = await invoke(['init', '--preset', '../presets/linear', '--json', '--lang', 'zh-CN'], home);
  expect(error.code).toBe(1);
  expect(JSON.parse(error.stdout)).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT', message: expect.stringContaining('内置示例') } });
  for (const lang of ['en', 'zh-CN']) {
    expect((await invoke(['init', '--help', '--lang', lang], home)).stdout).toContain('init [--preset linear|solo-agent|team-review]');
  }
  expect(await readdir(root())).toEqual([]);
  expect((await invoke(['init', '--preset', 'linear', '--lang', 'zh-CN'])).stdout).toContain('已导入的预设: linear');
  expect((await invoke(['init', '--preset', 'linear', '--lang', 'en'])).stdout).toContain('Skipped presets: linear');
});

it('does not change any bytes or add sidecars for an existing valid preset', async () => {
  const dir = join(root(), 'presets');
  const main = join(dir, 'solo-agent.json');
  const flow = { ...await sourceFlow('solo-agent'), name: 'User-defined, no sidecars' };
  const original = Buffer.from(JSON.stringify(flow, null, 4) + '\r\n');
  await mkdir(dir);
  await writeFile(main, original);
  expect(await cliJson('init', '--preset', 'solo-agent')).toEqual({
    importedPresets: [], skippedPresets: ['solo-agent'], importedRoles: ['builder'], skippedRoles: [],
  });
  expect(await readFile(main)).toEqual(original);
  expect(await readdir(dir)).toEqual(['solo-agent.json']);
});

it('preserves a role created by a competing writer after the importer reads its revision', async () => {
  const user = new Store();
  const importer = new Store();
  const role = { name: 'User builder', color: '#FFFFFF', binding: { type: 'human' } } as const;
  const setRole = importer.setRole.bind(importer);
  const race = vi.spyOn(importer, 'setRole').mockImplementationOnce(async (id, patch, revision) => {
    expect(revision).toBeDefined();
    await user.setRole(id, role);
    return setRole(id, patch, revision);
  });
  expect(await importExamples(importer, ['solo-agent'])).toEqual({
    importedPresets: ['solo-agent'], skippedPresets: [], importedRoles: [], skippedRoles: ['builder'],
  });
  expect(race).toHaveBeenCalledTimes(1);
  expect((await importer.readRoles()).roles).toEqual({ builder: role });
});

it('waits for a competing preset publisher and preserves its flow and layout', async () => {
  const store = new Store();
  const flow = { ...await sourceFlow('linear'), name: 'User linear' };
  const layout = { schemaVersion: 1, positions: { [flow.entries[0]!]: { x: 123, y: 456 } } };
  const dir = join(root(), 'presets');
  const main = join(dir, 'linear.json');
  const lock = join(dir, '.linear.lock');
  const atPublish = gate();
  const attemptedLock = gate();
  const release = gate();
  const { rename, stat } = fs;
  const paused = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (to === main) {
      atPublish.resolve();
      await release.promise;
    }
    return rename(from, to);
  });
  const observed = vi.spyOn(fs, 'stat').mockImplementation(async (...args: Parameters<typeof stat>) => {
    if (args[0] === lock) attemptedLock.resolve();
    return stat(...args);
  });
  syncBuiltinESMExports();
  const writer = store.applyPreset(flow, layout, true);
  try {
    await Promise.race([atPublish.promise, writer]);
    await expect(readFile(main)).rejects.toMatchObject({ code: 'ENOENT' });
    const importer = importExamples(new Store(), ['linear']);
    try {
      await Promise.race([attemptedLock.promise, importer]);
    } finally { release.resolve(); }
    await writer;
    expect(await importer).toEqual({ importedPresets: [], skippedPresets: ['linear'], importedRoles: [], skippedRoles: [] });
  } finally {
    release.resolve();
    await writer.catch(() => {});
    paused.mockRestore();
    observed.mockRestore();
    syncBuiltinESMExports();
  }
  expect(await store.readPreset('linear')).toEqual({ flow, layout });
}, 8_000);

it.each([
  ['linear.json', '{broken', 'INVALID_JSON'],
  ['linear.layout.json', '{"keep":"layout"}', 'REVISION_CONFLICT'],
  ['linear.rules.json', '{"keep":"rules"}', 'REVISION_CONFLICT'],
  ['.linear.recovering/rules.json', 'stranded rules', 'REVISION_CONFLICT'],
  ['.linear.recovering', null, 'REVISION_CONFLICT'],
] as const)('rejects an existing %s without replacing or removing anything', async (name, original, code) => {
  const dir = join(root(), 'presets');
  const target = join(dir, name);
  if (name.startsWith('.linear.recovering')) await mkdir(join(dir, '.linear.recovering'), { recursive: true });
  else await mkdir(dir);
  if (original !== null) await writeFile(target, original);
  await expect(importExamples(new Store(), ['linear'])).rejects.toMatchObject({ code });
  expect(await readdir(dir)).toEqual([name.split('/')[0]]);
  if (original !== null) expect(await readFile(target, 'utf8')).toBe(original);
  else expect(await readdir(target)).toEqual([]);
});

it('does not treat a parseable main file with a broken graph as an existing valid preset', async () => {
  const dir = join(root(), 'presets');
  const main = join(dir, 'linear.json');
  const original = JSON.stringify({ ...await sourceFlow('linear'), entries: ['not-a-node'] });
  await mkdir(dir);
  await writeFile(main, original);
  await expect(importExamples(new Store(), ['linear'])).rejects.toMatchObject({ code: 'CHECK_FAILED' });
  expect(await readdir(dir)).toEqual(['linear.json']);
  expect(await readFile(main, 'utf8')).toBe(original);
});

it.each([
  ['solo-agent.layout.json', []],
  ['solo-agent.rules.json', ['solo-agent.layout.json']],
  ['solo-agent.json', ['solo-agent.layout.json', 'solo-agent.rules.json']],
] as const)('rolls back a failed publication of %s while holding the lock and can retry', async (file, published) => {
  const store = new Store();
  const dir = join(root(), 'presets');
  const target = join(dir, file);
  const lock = join(dir, '.solo-agent.lock');
  const { rename, unlink } = fs;
  const removed: string[] = [];
  let visible: string[] | undefined;
  const fail = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (to === target) {
      visible = await store.listPresetIds();
      expect((await readdir(dir)).filter(name => name.endsWith('.json')).sort()).toEqual(published);
      throw Object.assign(new Error('simulated publication failure'), { code: 'EBUSY' });
    }
    return rename(from, to);
  });
  const observe = vi.spyOn(fs, 'unlink').mockImplementation(async path => {
    if (typeof path === 'string' && path.endsWith('.json')) {
      expect(JSON.parse(await readFile(lock, 'utf8')).pid).toBe(process.pid);
      removed.push(path);
    }
    return unlink(path);
  });
  syncBuiltinESMExports();
  try {
    await expect(importExamples(store, ['solo-agent'])).rejects.toMatchObject({
      code: 'IO_ERROR', data: { path: target, systemCode: 'EBUSY' },
    });
  } finally {
    fail.mockRestore();
    observe.mockRestore();
    syncBuiltinESMExports();
  }
  expect(visible).toEqual([]);
  expect(removed.sort()).toEqual(published.map(name => join(dir, name)));
  expect(await readdir(dir)).toEqual([]);
  expect(await importExamples(store, ['solo-agent'])).toEqual({
    importedPresets: ['solo-agent'], skippedPresets: [], importedRoles: [], skippedRoles: ['builder'],
  });
  expect((await store.readPreset('solo-agent')).layout).toEqual(await sourceLayout('solo-agent'));
  expect((await store.readPresetRules('solo-agent')).rules.text).toBe(await sourceRules('solo-agent'));
});

it.each([
  { fault: 'transient', attempts: 2, pending: [] },
  { fault: 'persistent', attempts: 4, pending: ['solo-agent.layout.json'] },
  { fault: 'lost lease', attempts: 1, pending: ['solo-agent.layout.json', 'solo-agent.rules.json'] },
])('reports the original publication error when rollback encounters $fault', async ({ fault, attempts, pending }) => {
  const store = new Store();
  const dir = join(root(), 'presets');
  const main = join(dir, 'solo-agent.json');
  const layout = join(dir, 'solo-agent.layout.json');
  const lock = join(dir, '.solo-agent.lock');
  const { rename, unlink } = fs;
  let layoutAttempts = 0;
  const publication = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (to === main) throw Object.assign(new Error('publication failed'), { code: 'EIO' });
    return rename(from, to);
  });
  const cleanup = vi.spyOn(fs, 'unlink').mockImplementation(async path => {
    if (path === layout) {
      const owner = JSON.parse(await readFile(lock, 'utf8'));
      expect(owner.pid).toBe(process.pid);
      layoutAttempts++;
      if (fault === 'lost lease') {
        await writeFile(lock, JSON.stringify({ ...owner, token: 'replacement' }));
      }
      if (fault !== 'transient' || layoutAttempts === 1) {
        throw Object.assign(new Error('layout busy'), { code: fault === 'persistent' ? 'EPERM' : 'EBUSY' });
      }
    }
    return unlink(path);
  });
  syncBuiltinESMExports();
  try {
    await expect(importExamples(store, ['solo-agent'])).rejects.toMatchObject({
      code: 'IO_ERROR', data: {
        path: main, systemCode: 'EIO',
        ...(pending.length ? { cleanupPendingPaths: pending.map(name => join(dir, name)) } : {}),
      },
    });
  } finally {
    publication.mockRestore();
    cleanup.mockRestore();
    syncBuiltinESMExports();
  }
  expect(layoutAttempts).toBe(attempts);
  if (fault === 'lost lease') {
    expect(JSON.parse(await readFile(lock, 'utf8')).token).toBe('replacement');
    await unlink(lock);
  }
  expect(await readdir(dir)).toEqual(pending);
  if (pending.length) {
    const original = await readFile(layout);
    await expect(importExamples(store, ['solo-agent'])).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    expect(await readdir(dir)).toEqual(pending);
    expect(await readFile(layout)).toEqual(original);
  } else {
    expect(await importExamples(store, ['solo-agent'])).toEqual({
      importedPresets: ['solo-agent'], skippedPresets: [], importedRoles: [], skippedRoles: ['builder'],
    });
    expect((await store.readPreset('solo-agent')).layout).toEqual(await sourceLayout('solo-agent'));
    expect((await store.readPresetRules('solo-agent')).rules.text).toBe(await sourceRules('solo-agent'));
  }
});
