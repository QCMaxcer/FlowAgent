import { execFile, fork, spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { temporaryHome } from './home.js';

temporaryHome();
const cli = fileURLToPath(new URL('../packages/cli/dist/main.js', import.meta.url));
const example = (name: string) => fileURLToPath(new URL('../examples/' + name, import.meta.url));
const lockHolder = fileURLToPath(new URL('./fixtures/lock-holder.mjs', import.meta.url));
const lockReplacement = new URL('./fixtures/lock-replacement.mjs', import.meta.url).href;
const lockPublication = new URL('./fixtures/lock-publication.mjs', import.meta.url).href;
const rulesWriteFailure = new URL('./fixtures/rules-write-failure.mjs', import.meta.url).href;

function invoke(args: string[], env: NodeJS.ProcessEnv = {}, nodeArgs: string[] = []) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
    execFile(process.execPath, [...nodeArgs, cli, ...args], { env: { ...process.env, ...env }, timeout: 15_000 },
      (error, stdout, stderr) => {
        if (error && typeof error.code !== 'number') { reject(error); return; }
        resolve({ code: typeof error?.code === 'number' ? error.code : 0, stdout, stderr });
      });
  });
}
async function json(args: string[], expected = 0, env?: NodeJS.ProcessEnv) {
  const result = await invoke(['--json', ...args], env);
  expect(result.code, result.stdout + result.stderr).toBe(expected);
  expect(result.stderr).toBe('');
  const envelope = JSON.parse(result.stdout);
  expect(envelope.ok).toBe(expected === 0);
  return expected === 0 ? envelope.result : envelope.error;
}
async function preset(id: string) {
  return json(['preset', 'apply', example('presets/' + id + '.json')]);
}
async function init(id: string, entry: string, options: string[] = []): Promise<string> {
  const { runId } = await json(['run', 'init', '--preset', id, '--entry', entry, ...options], 0, { FLOWAGENT_ACTOR: 'Environment actor' });
  expect(runId).toMatch(/^\d{8}-[a-z0-9]{4}$/);
  return runId;
}
const cases = [
  { presetId: 'linear', entry: 'intake', exits: ['accept', 'ready', 'delivered'] },
  { presetId: 'solo-agent', entry: 'implement', exits: ['implemented', 'fail', 'implemented', 'pass'] },
  { presetId: 'team-review', entry: 'intake', exits: ['scope', 'submit', 'revise', 'submit', 'approve'] },
];

it.each([
  { id: 'linear', roleIds: [], hasRules: false },
  { id: 'solo-agent', roleIds: ['builder'], hasRules: true },
  { id: 'team-review', roleIds: ['builder', 'operator', 'reviewer'], hasRules: true },
])('validates the $id starter with its shipped layout and rules', async ({ id, roleIds, hasRules }) => {
  const file = example(`presets/${id}.json`);
  const layoutFile = example(`presets/${id}.layout.json`);
  const rulesFile = example(`presets/${id}.rules.md`);
  await copyFile(example('roles.json'), join(process.env.FLOWAGENT_HOME!, 'roles.json'));
  const { flow, layout } = await json(['preset', 'apply', file, '--layout', layoutFile]);
  expect(await json(['check', id, '--no-orca'])).toMatchObject({ errors: [], warnings: [] });
  const nodes = Object.values(flow.nodes) as { roles: string[]; rules?: unknown; description: string }[];
  expect([...new Set(nodes.flatMap(node => node.roles))].sort()).toEqual(roleIds);
  for (const node of nodes) {
    expect(node).not.toHaveProperty('rules');
    expect(node.description.trim()).not.toBe('');
  }
  expect(layout).toEqual(JSON.parse(await readFile(layoutFile, 'utf8')));
  expect(Object.keys(layout.positions).sort()).toEqual(Object.keys(flow.nodes).sort());
  const initArgs = ['run', 'init', '--preset', id, '--entry', flow.entries[0]];
  if (hasRules) {
    const text = await readFile(rulesFile, 'utf8');
    expect(text.trim()).not.toBe('');
    expect(await json(['preset', 'rules', id, '--file', rulesFile])).toEqual({ version: 1, text });
    expect(await json(['preset', 'rules', id])).toEqual({ version: 1, text });
    expect((await json(initArgs)).presetRules).toMatchObject({ version: 1, text });
  } else {
    await expect(readFile(rulesFile)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await json(['preset', 'rules', id])).toEqual({ version: 0, text: '' });
    expect(await json(initArgs)).not.toHaveProperty('presetRules');
  }
}, 15_000);

it('prints rules after the run ID, reminds until updated, and reports a clear only once', async () => {
  const home = process.env.FLOWAGENT_HOME!;
  const file = join(home, 'instructions.txt');
  const replace = async (text: string) => {
    await writeFile(file, text);
    return json(['preset', 'rules', 'linear', '--file', file]);
  };
  await preset('linear');
  const legacy = await init('linear', 'intake');
  const seen = (id: string) => join(home, 'runs', id, 'rules-seen.json');
  const initArgs = ['run', 'init', '--preset', 'linear', '--entry', 'intake'];
  expect((await invoke(['preset', 'rules', 'linear', '--lang', 'zh-CN'])).stdout).toBe('这个预设还没有规矩\n');
  expect(await json(['status', legacy])).not.toHaveProperty('presetRules');
  await expect(readFile(seen(legacy))).rejects.toMatchObject({ code: 'ENOENT' });
  const text = '  甲🚀\n第二行';
  expect(await replace(text)).toEqual({ version: 1, text });
  expect(await replace(text)).toEqual({ version: 1, text });
  expect(await json(['preset', 'rules', 'linear'])).toEqual({ version: 1, text });
  const legacyStatus = await json(['status', legacy]);
  expect(legacyStatus.presetRules).toEqual({ version: 1, chars: 8, fresh: true, text });
  const initialized = await invoke([...initArgs, '--lang', 'zh-CN']);
  const id = initialized.stdout.split('\n')[0]!;
  expect(id).toMatch(/^\d{8}-[a-z0-9]{4}$/u);
  expect(initialized).toEqual({
    code: 0, stderr: '', stdout: `${id}\n本预设规矩已更新到第 1 版（高于下面的节点描述，低于条件规则）：\n${text}\n`,
  });
  const second = await json(initArgs);
  expect(second.presetRules).toEqual({ version: 1, chars: 8, fresh: true, text });
  expect(JSON.parse(await readFile(seen(id), 'utf8'))).toEqual({ schemaVersion: 1, version: 1, text });
  const status = (lang = 'en') => invoke(['status', id, '--lang', lang]);
  expect((await status('zh-CN')).stdout).toContain(`本预设规矩第 1 版（8 字）；没看过或会话压缩过，运行 fa rules ${id} 重读。\n`);
  expect(await replace('乙\n新规矩')).toEqual({ version: 2, text: '乙\n新规矩' });
  const updated = (await status()).stdout;
  expect(updated).toContain('Preset rules updated to v2 (override node descriptions below; condition rules override these):\n乙\n新规矩\n\nNode:');
  expect((await json(['status', id])).presetRules).toEqual({ version: 2, chars: 5, fresh: false });
  expect(await replace(' \n\t')).toEqual({ version: 3, text: '' });
  expect((await status('zh-CN')).stdout).toContain('本预设规矩已清空（第 3 版）。');
  expect((await status('zh-CN')).stdout).not.toContain('预设规矩');
  expect((await json(['status', second.runId])).presetRules).toEqual({ version: 3, chars: 0, fresh: true, text: '' });
  expect(await json(['status', second.runId])).not.toHaveProperty('presetRules');
  const afterClear = await json(initArgs);
  expect(afterClear).not.toHaveProperty('presetRules');
  expect(JSON.parse(await readFile(seen(afterClear.runId), 'utf8'))).toEqual({ schemaVersion: 1, version: 3, text: '' });
  expect(await json(['status', afterClear.runId])).not.toHaveProperty('presetRules');
  await writeFile(file, '🚀'.repeat(2001));
  const tooLong = await invoke(['preset', 'rules', 'linear', '--file', file, '--lang', 'zh-CN']);
  expect(tooLong).toMatchObject({ code: 1, stderr: expect.stringContaining('规矩保存失败：超过 2000 字') });
  expect(await json(['preset', 'rules', 'linear'])).toEqual({ version: 3, text: '' });
}, 20_000);

it('rereads on demand and follows the latest seen text across deletion and same-ID recreation', async () => {
  const file = join(process.env.FLOWAGENT_HOME!, 'instructions.txt');
  const replace = async (text: string) => {
    await writeFile(file, text);
    return json(['preset', 'rules', 'linear', '--file', file]);
  };
  await preset('linear');
  const id = await init('linear', 'intake');
  const unseen = await init('linear', 'intake');
  const read = () => invoke(['rules', id, '--lang', 'zh-CN']);
  const remove = () => json(['preset', 'remove', 'linear', '--yes']);
  expect(await replace('甲')).toEqual({ version: 1, text: '甲' });
  expect((await read()).stdout).toBe('甲\n');
  expect((await json(['status', id])).presetRules).toEqual({ version: 1, chars: 1, fresh: false });
  await remove();
  expect((await read()).stdout).toBe('预设已删除，以下是最后一次看到的版本：\n甲\n');
  expect(await json(['status', unseen])).not.toHaveProperty('presetRules');
  expect((await invoke(['rules', unseen, '--lang', 'zh-CN'])).stdout).toBe('这个预设已删除，没有可显示的规矩\n');
  await preset('linear');
  expect(await json(['status', id])).not.toHaveProperty('presetRules');
  expect(await replace('乙')).toEqual({ version: 1, text: '乙' });
  expect((await json(['status', id])).presetRules).toEqual({ version: 1, chars: 1, fresh: true, text: '乙' });
  await remove();
  expect((await json(['status', id])).presetRules).toEqual({ version: 1, chars: 1, fresh: false });
  expect((await read()).stdout).toBe('预设已删除，以下是最后一次看到的版本：\n乙\n');
  await preset('linear');
  await replace('丙');
  await replace('');
  expect((await read()).stdout).toBe('本预设规矩已清空（第 2 版）。\n');
  await remove();
  expect((await read()).stdout).toBe('预设已删除，以下是最后一次看到的版本：\n本预设规矩已清空（第 2 版）。\n');
}, 15_000);

it('serializes concurrent status and retries only a failed rules-seen write without changing run files or undo', async () => {
  const home = process.env.FLOWAGENT_HOME!;
  const file = join(home, 'instructions.txt');
  await preset('linear');
  const id = await init('linear', 'intake');
  await json(['run', 'rename', id, 'Renamed']);
  await json(['next', id, '--via', 'accept']);
  await writeFile(file, 'Current rules');
  await json(['preset', 'rules', 'linear', '--file', file]);
  const dir = join(home, 'runs', id);
  const tracked = () => Promise.all(['state.json', 'history.jsonl', 'meta.json'].map(name => readFile(join(dir, name))));
  const before = await tracked();
  const failing = await invoke(['status', id], {}, ['--import', rulesWriteFailure]);
  expect(failing).toMatchObject({ code: 0, stderr: '', stdout: expect.stringContaining('\nCurrent rules\n\nNode:') });
  await expect(readFile(join(dir, 'rules-seen.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  const results = await Promise.all([invoke(['status', id]), invoke(['status', id])]);
  expect(results.every(result => result.code === 0 && result.stderr === '')).toBe(true);
  expect(results.filter(result => result.stdout.includes('\nCurrent rules\n\nNode:'))).toHaveLength(1);
  expect(results.filter(result => result.stdout.includes('Preset rules v1 (13 chars)'))).toHaveLength(1);
  expect(await tracked()).toEqual(before);
  expect((await json(['undo', id])).state.positions).toEqual([{ id: 'main', node: 'intake' }]);
  await rm(join(dir, 'state.json'));
  expect(await json(['status', id], 4)).toMatchObject({ code: 'NOT_FOUND', data: { path: join(dir, 'state.json') } });
}, 15_000);

it.each(cases)('walks $presetId from init to close with both status languages', async ({ presetId, entry, exits }) => {
  await copyFile(example('roles.json'), join(process.env.FLOWAGENT_HOME!, 'roles.json'));
  await preset(presetId);
  const id = await init(presetId, entry, ['--title', 'Example run', '--link', 'orca-item:140']);
  const english = await invoke(['status', id, '--lang', 'en'], { FLOWAGENT_LANG: 'zh-CN' });
  const chinese = await invoke(['--lang', 'zh-CN', 'status', id]);
  expect(english).toMatchObject({ code: 0, stderr: '' });
  expect(chinese).toMatchObject({ code: 0, stderr: '' });
  expect(english.stdout).toContain('Description:');
  expect(chinese.stdout).toContain('描述:');
  const before = await json(['status', id]);
  expect(before.state.links).toEqual([{ type: 'orca-item', ref: 140 }]);
  expect(english.stdout).toContain(before.positions[0].description);
  expect(chinese.stdout).toContain(before.positions[0].description);
  expect(before.state.title).toBe('Example run');
  for (const via of exits) await json(['next', id, '--via', via]);
  const reached = await json(['status', id]);
  expect(reached.state.status).toBe('active');
  expect(reached.positions[0].atEnd).toBe(true);
  expect(reached.positions[0]).not.toHaveProperty('canClose');
  expect((await invoke(['status', id, '--lang', 'en'])).stdout).toContain('Run fa close');
  expect((await invoke(['status', id, '--lang', 'zh-CN'])).stdout).toContain('可执行 fa close');
  const { state: closed } = await json(['close', id]);
  expect(closed.status).toBe('done');
  const meta = join(process.env.FLOWAGENT_HOME!, 'runs', id, 'meta.json');
  expect(JSON.parse(await readFile(meta, 'utf8'))).toMatchObject({ schemaVersion: 1, archived: true });
  expect((await json(['status', id])).positions[0].atEnd).toBe(true);
  expect((await invoke(['status', id, '--lang', 'en'])).stdout).not.toContain('Run fa close');
  const history = await readFile(join(process.env.FLOWAGENT_HOME!, 'runs', id, 'history.jsonl'), 'utf8');
  expect(JSON.parse(history.split('\n')[0]!).actor).toBe('Environment actor');
  expect(await json(['list'])).toHaveLength(0);
  expect(await json(['list', '--all'])).toHaveLength(1);
}, 15_000);

it('archives independently of workflow bytes, version and undo, and requires explicit deletion', async () => {
  await preset('solo-agent');
  const id = await init('solo-agent', 'implement');
  const dir = join(process.env.FLOWAGENT_HOME!, 'runs', id);
  const bytes = () => Promise.all(['state.json', 'history.jsonl'].map(name => readFile(join(dir, name))));
  const meta = () => readFile(join(dir, 'meta.json'), 'utf8');
  await json(['next', id, '--via', 'implemented']);
  const before = await bytes();
  expect(await json(['status', id])).toMatchObject({ archived: false, state: { version: 2 } });
  expect(await json(['run', 'archive', id])).toMatchObject({ archived: true, state: { version: 2 } });
  const saved = await meta();
  expect(JSON.parse(saved)).toEqual({ schemaVersion: 1, archived: true, archivedAt: expect.any(String) });
  await json(['run', 'archive', id]);
  expect(await meta()).toBe(saved);
  expect(await bytes()).toEqual(before);
  expect(await json(['list'])).toEqual([]);
  expect(await json(['list', '--all'])).toMatchObject([{ runId: id, archived: true, status: 'active' }]);
  expect(await json(['run', 'unarchive', id])).toMatchObject({ archived: false, state: { version: 2 } });
  expect(await bytes()).toEqual(before);
  expect(await json(['list'])).toMatchObject([{ runId: id, archived: false }]);
  await json(['run', 'archive', id]);
  expect(await json(['undo', id])).toMatchObject({ archived: true, state: { version: 3 }, entry: { undoes: 2 } });
  expect((await json(['run', 'delete', id], 1)).message).toContain('--yes');
  expect(await json(['status', id])).toMatchObject({ archived: true });
  expect(await json(['run', 'delete', id, '--yes'])).toEqual({ id });
  expect(await json(['list', '--all'])).toEqual([]);
  expect(await json(['status', id], 4)).toMatchObject({ code: 'NOT_FOUND' });
  expect(await readdir(join(process.env.FLOWAGENT_HOME!, 'runs'))).toEqual([]);
}, 15_000);

it('warns with the remaining path and succeeds when deletion cleanup fails', async () => {
  await preset('solo-agent');
  const fixture = new URL('./fixtures/delete-cleanup-failure.mjs', import.meta.url).href;
  const dir = join(process.env.FLOWAGENT_HOME!, 'runs');
  const id = await init('solo-agent', 'implement');
  const result = await invoke(['run', 'delete', id, '--yes', '--lang', 'zh-CN'], {}, ['--import', fixture]);
  expect(result.code).toBe(0);
  const names = await readdir(dir);
  expect(names).toEqual([expect.stringMatching(/^\..+\.deleting$/u)]);
  expect(result.stdout.trim().split(/\r?\n/u)).toEqual(['已删除: ' + id, '警告：未能清理残留目录: ' + join(dir, names[0]!)]);
  const next = await init('solo-agent', 'implement');
  const machine = await invoke(['run', 'delete', next, '--yes', '--json'], {}, ['--import', fixture]);
  expect(machine).toMatchObject({ code: 0, stderr: '' });
  const { result: deleted } = JSON.parse(machine.stdout);
  expect(deleted).toMatchObject({ id: next, cleanupPending: true });
  expect(await readFile(join(deleted.cleanupPath, 'state.json'), 'utf8')).toContain(next);
  expect(await json(['list', '--all'])).toEqual([]);
});

it('takes over an expired, exited owner and accepts simultaneous writes without dropping a version', async () => {
  await preset('solo-agent');
  const id = await init('solo-agent', 'implement');
  const path = join(process.env.FLOWAGENT_HOME!, 'runs', id, '.lock');
  const holder = fork(lockHolder, [path], { execArgv: [] });
  expect(await once(holder, 'exit')).toEqual([0, null]);
  expect(() => process.kill(holder.pid!, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
  const results = await Promise.all([
    json(['jump', id, '--to', 'implement', '--reason', 'first']),
    json(['jump', id, '--to', 'implement', '--reason', 'second']),
  ]);
  expect(results.map(r => r.state.version).sort()).toEqual([2, 3]);
  expect((await json(['status', id])).state.visits).toEqual({ implement: 3 });
  const history = (await readFile(join(process.env.FLOWAGENT_HOME!, 'runs', id, 'history.jsonl'), 'utf8'))
    .trim().split('\n').map(line => JSON.parse(line));
  expect(history.map(h => h.seq)).toEqual([1, 2, 3]);
  expect(history.slice(1).map(h => h.reason).sort()).toEqual(['first', 'second']);
  await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' });
}, 18_000);

it('times out without replacing an expired lock owned by a live child', async () => {
  await preset('linear');
  const id = await init('linear', 'intake');
  const dir = join(process.env.FLOWAGENT_HOME!, 'runs', id);
  const path = join(dir, '.lock');
  const holder = fork(lockHolder, [path, 'hold'], { execArgv: [] });
  const exited = once(holder, 'exit');
  try {
    const [ready] = await Promise.race([once(holder, 'message'), exited]);
    expect(ready).toBe('ready');
    const lock = await readFile(path, 'utf8');
    expect(JSON.parse(lock).pid).toBe(holder.pid);
    const error = await json(['next', id, '--via', 'accept'], 3);
    expect(error).toMatchObject({ code: 'LOCK_TIMEOUT', data: { path, lockPath: path, holderUnknown: false } });
    expect(await readFile(path, 'utf8')).toBe(lock);
    expect(JSON.parse(await readFile(join(dir, 'state.json'), 'utf8')).version).toBe(1);
  } finally {
    holder.kill();
    await exited;
  }
}, 18_000);

function withLockPublication(args: string[], path: string, mode: string) {
  return invoke(['--json', ...args], {
    FLOWAGENT_TEST_LOCK_PATH: path, FLOWAGENT_TEST_LOCK_MODE: mode,
  }, ['--import', lockPublication]);
}

it.each(['write', 'fallback-write'])('cleans lock artifacts and allows an immediate retry after ENOSPC (%s)', async mode => {
  await preset('linear');
  const id = await init('linear', 'intake');
  const dir = join(process.env.FLOWAGENT_HOME!, 'runs', id);
  const path = join(dir, '.lock');
  const args = ['next', id, '--via', 'accept'];
  const failed = await withLockPublication(args, path, mode);
  expect(failed.code, failed.stdout + failed.stderr).toBe(1);
  expect(JSON.parse(failed.stdout)).toMatchObject({
    ok: false, error: { code: 'IO_ERROR', data: { path, systemCode: 'ENOSPC' } },
  });
  expect((await readdir(dir)).filter(name => name.startsWith('.lock'))).toEqual([]);
  const retried = mode === 'fallback-write'
    ? await withLockPublication(args, path, 'fallback')
    : await invoke(['--json', ...args]);
  expect(retried.code, retried.stdout + retried.stderr).toBe(0);
  expect(JSON.parse(retried.stdout)).toMatchObject({ ok: true, result: { state: { version: 2 } } });
  expect((await readdir(dir)).filter(name => name.startsWith('.lock'))).toEqual([]);
});

it('publishes only one initial lock under contention and retries the EEXIST contender', async () => {
  await preset('solo-agent');
  const id = await init('solo-agent', 'implement');
  const home = process.env.FLOWAGENT_HOME!;
  const dir = join(home, 'runs', id);
  const path = join(dir, '.lock');
  const results = await Promise.all(['first', 'second'].map(mode =>
    withLockPublication(['jump', id, '--to', 'implement', '--reason', mode], path, mode)));
  const versions = results.map(result => {
    expect(result.code, result.stdout + result.stderr).toBe(0);
    return JSON.parse(result.stdout).result.state.version;
  });
  expect(versions).toEqual([2, 3]);
  expect(await readFile(join(home, 'second.eexist'), 'utf8')).toBe('');
  expect((await readdir(dir)).filter(name => name.startsWith('.lock'))).toEqual([]);
});

it('keeps an expired unknown lock and reports its path with localized manual recovery', async () => {
  await preset('linear');
  const id = await init('linear', 'intake');
  const file = join(process.env.FLOWAGENT_HOME!, 'instructions.txt');
  await writeFile(file, 'Unread rules');
  await json(['preset', 'rules', 'linear', '--file', file]);
  const path = join(process.env.FLOWAGENT_HOME!, 'runs', id, '.lock');
  const expired = new Date(Date.now() - 11_000);
  await writeFile(path, '', { flag: 'wx' });
  await utimes(path, expired, expired);
  const [machine, english, chinese] = await Promise.all([
    json(['status', id], 3),
    invoke(['status', id, '--lang', 'en']),
    invoke(['status', id, '--lang', 'zh-CN']),
  ]);
  expect(machine).toMatchObject({ code: 'LOCK_TIMEOUT', data: { lockPath: path, holderUnknown: true } });
  expect(english.code).toBe(3);
  expect(english.stderr).toContain(path);
  expect(english.stderr).toContain('manually delete');
  expect(chinese.code).toBe(3);
  expect(chinese.stderr).toContain(path);
  expect(chinese.stderr).toContain('手动删除');
  expect(await readFile(path, 'utf8')).toBe('');
  await expect(readFile(join(process.env.FLOWAGENT_HOME!, 'runs', id, 'rules-seen.json'))).rejects.toMatchObject({ code: 'ENOENT' });
}, 18_000);

it.each(['before-commit', 'before-release'])('does not delete another owner token (%s)', async timing => {
  await preset('linear');
  const id = await init('linear', 'intake');
  const dir = join(process.env.FLOWAGENT_HOME!, 'runs', id);
  const state = join(dir, 'state.json');
  const history = join(dir, 'history.jsonl');
  const oldHistory = await readFile(history, 'utf8');
  const result = await invoke(['--json', 'next', id, '--via', 'accept'], {
    FLOWAGENT_TEST_SWAP_LOCK: timing,
  }, ['--import', lockReplacement]);
  const envelope = JSON.parse(result.stdout);
  expect(result.stderr).toBe('');
  expect(JSON.parse(await readFile(join(dir, '.lock'), 'utf8')).token).toBe('replacement-owner');
  if (timing === 'before-commit') {
    expect(result.code).toBe(3);
    expect(envelope).toMatchObject({ ok: false, error: { code: 'LOCK_TIMEOUT' } });
    expect(JSON.parse(await readFile(state, 'utf8')).version).toBe(1);
    expect(await readFile(history, 'utf8')).toBe(oldHistory);
  } else {
    expect(result.code).toBe(0);
    expect(envelope).toMatchObject({ ok: true, result: { state: { version: 2 } } });
    expect(JSON.parse(await readFile(state, 'utf8')).version).toBe(2);
  }
});

it('rejects normal close on a node with exits, allows --cancel anywhere, and closes at an end node', async () => {
  await preset('linear');
  const id = await init('linear', 'intake');
  const status = await json(['status', id]);
  expect(status.positions[0]).toMatchObject({ node: 'intake', atEnd: false });
  expect(status.positions[0]).not.toHaveProperty('canClose');
  expect((await invoke(['status', id, '--lang', 'en'])).stdout).not.toContain('Run fa close');

  const zh = await invoke(['close', id, '--lang', 'zh-CN']);
  expect(zh.code).toBe(1);
  expect(zh.stderr.trim()).toBe('当前节点「Intake」还有出口，不能结案。先用 fa next 走到终点，或用 --cancel 作废。');

  const en = await invoke(['close', id, '--lang', 'en']);
  expect(en.code).toBe(1);
  expect(en.stderr.trim()).toBe('Node "Intake" still has exits. Use fa next to reach an end node, or --cancel to cancel the run.');

  const machine = await invoke(['--json', '--lang', 'en', 'close', id]);
  expect(machine.code).toBe(1);
  expect(JSON.parse(machine.stdout)).toEqual({
    ok: false,
    error: {
      code: 'INVALID_ARGUMENT',
      message: 'Node "Intake" still has exits. Use fa next to reach an end node, or --cancel to cancel the run.',
      data: { reason: 'node_has_exits', title: 'Intake' },
    },
  });

  expect((await json(['close', id, '--cancel', '--reason', 'dropped'])).state.status).toBe('cancelled');

  const id2 = await init('linear', 'intake');
  await json(['next', id2, '--via', 'accept']);
  await json(['next', id2, '--via', 'ready']);
  await json(['next', id2, '--via', 'delivered']);
  expect((await json(['close', id2])).state.status).toBe('done');
});

it('keeps surviving preset coordinates without --layout and clears them only on explicit replacement', async () => {
  const dir = process.env.FLOWAGENT_HOME!;
  const flowFile = join(dir, 'flow.json');
  const layoutFile = join(dir, 'layout.json');
  const intake = { x: 1, y: 2 };
  const prepare = { x: 3, y: 4 };
  const wanted = { schemaVersion: 1, positions: { intake } };
  const flow = JSON.parse(await readFile(example('presets/linear.json'), 'utf8'));
  await writeFile(layoutFile, JSON.stringify({ schemaVersion: 1, positions: { intake, prepare } }));
  await json(['preset', 'apply', example('presets/linear.json'), '--layout', layoutFile]);
  flow.nodes.intake.description = 'Edited description';
  await writeFile(flowFile, JSON.stringify(flow));
  expect((await json(['preset', 'apply', flowFile])).layout.positions).toEqual({ intake, prepare });
  delete flow.nodes.prepare;
  flow.nodes.intake.exits[0].to = 'deliver';
  await writeFile(flowFile, JSON.stringify(flow));
  expect((await json(['preset', 'apply', flowFile])).layout).toEqual(wanted);
  const id = await init('linear', 'intake');
  expect(JSON.parse(await readFile(join(dir, 'runs', id, 'layout.json'), 'utf8'))).toEqual(wanted);
  const empty = { schemaVersion: 1, positions: {} };
  await writeFile(layoutFile, JSON.stringify(empty));
  expect((await json(['preset', 'apply', flowFile, '--layout', layoutFile])).layout).toEqual(empty);
});

it('rejects one simultaneous write when both claim the same expected version', async () => {
  await preset('solo-agent');
  const id = await init('solo-agent', 'implement');
  const outcomes = await Promise.all(['one', 'two'].map(reason => invoke([
    '--json', 'jump', id, '--to', 'implement', '--reason', reason, '--expected-version', '1',
  ])));
  expect(outcomes.map(o => o.code).sort()).toEqual([0, 3]);
  const conflict = outcomes.find(o => o.code === 3)!;
  expect(JSON.parse(conflict.stdout).error).toMatchObject({ code: 'VERSION_CONFLICT', data: { actual: 2, expected: 1 } });
  expect((await json(['status', id])).state.visits).toEqual({ implement: 2 });
}, 18_000);

it('uses env language, reports a jump, and enforces version and error envelopes', async () => {
  await preset('linear');
  const id = await init('linear', 'intake');
  const rejected = await json(['next', id, '--via', 'unknown'], 2);
  expect(rejected).toMatchObject({ code: 'INVALID_EXIT', data: { exits: [{ name: 'accept', to: 'prepare' }] } });
  const conflict = await json(['undo', id, '--expected-version', '0'], 3);
  expect(conflict).toMatchObject({ code: 'VERSION_CONFLICT' });
  const notFound = await json(['status', 'missing'], 4);
  expect(notFound.code).toBe('NOT_FOUND');
  expect((await json(['status', '../x'], 1)).code).toBe('INVALID_ID');
  expect((await json(['status', id, '--unknown'], 1)).code).toBe('INVALID_ARGUMENT');
  expect((await json(['jump', id, '--to', 'deliver'], 1)).code).toBe('REASON_REQUIRED');
  await json(['jump', id, '--to', 'deliver', '--reason', 'manual handoff', '--as', 'Owner'], 0, { FLOWAGENT_ACTOR: 'Other' });
  const status = await invoke(['status', id], { FLOWAGENT_LANG: 'zh-CN' });
  expect(status.stdout).toContain('最近一次有效操作是跳步: Owner — manual handoff');
  await json(['undo', id]);
  expect((await json(['status', id])).jump).toBeUndefined();
}, 15_000);

it('applies migrations, keeps run copies independent, and checks existing and external graphs', async () => {
  await preset('linear');
  const id = await init('linear', 'intake');
  const dir = process.env.FLOWAGENT_HOME!;
  const file = join(dir, 'replacement.json');
  const { flow } = await json(['preset', 'show', 'linear']);
  const layout = join(dir, 'layout.json');
  await writeFile(layout, JSON.stringify({ schemaVersion: 1, positions: { '新入口': { x: 5, y: 7 }, unknown: { x: 8, y: 1 } } }));
  flow.nodes['新入口'] = { ...flow.nodes.intake, title: 'Replacement' };
  delete flow.nodes.intake;
  await writeFile(file, JSON.stringify(flow));
  expect((await json(['check', '--file', file], 1)).data.errors).toContainEqual({ code: 'missing_entry', node: 'intake' });
  flow.entries = ['新入口'];
  await writeFile(file, JSON.stringify(flow));
  await json(['check', '--file', file]);
  const updated = await json(['preset', 'apply', file, '--layout', layout]);
  expect(updated.layout.positions).toEqual({ '新入口': { x: 5, y: 7 } });
  expect((await json(['status', id])).positions[0].node).toBe('intake');
  expect((await json(['run', 'apply-flow', id, file], 2)).code).toBe('MOVE_REQUIRED');
  await json(['run', 'apply-flow', id, file, '--move', 'intake=新入口']);
  expect((await json(['status', id])).state.visits).toEqual({ intake: 1, '新入口': 1 });
  expect((await json(['undo', id], 2)).data).toEqual({ kind: 'edit' });
  await json(['check', id]);
}, 15_000);

it('sets and removes roles and copies presets with a new name', async () => {
  await preset('solo-agent');
  const role = await json(['role', 'set', 'builder', '--name', 'Builder', '--color', '#369', '--bind', 'routing:backend:worker']);
  expect(role.role.binding).toEqual({ type: 'routing', text: 'backend:worker' });
  const copied = await json(['preset', 'copy', 'solo-agent', 'copy', '--name', 'Copy']);
  expect(copied.flow.name).toBe('Copy');
  expect((await json(['preset', 'list'])).map((f: { id: string }) => f.id)).toEqual(['copy', 'solo-agent']);
  expect((await json(['role', 'remove', 'builder'])).referencedBy).toEqual(['copy', 'solo-agent']);
  expect((await json(['check', 'copy'])).warnings).toContainEqual({ code: 'missing_role', node: 'implement', role: 'builder' });
}, 15_000);

function invokeWithStdin(args: string[], input: string, env: NodeJS.ProcessEnv = {}) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', code => resolve({ code: code ?? 1, stdout, stderr }));
    child.stdin.end(input);
  });
}

it('supports --bind-file (file and stdin), validates mutual exclusion, and formats structured routing in status and role list', async () => {
  const dir = process.env.FLOWAGENT_HOME!;
  const bindPath = join(dir, 'binding.json');
  await writeFile(bindPath, JSON.stringify({
    type: 'routing',
    text: 'General fallback note',
    rules: [
      { when: 'Backend', target: 'Model A', note: 'run unit tests' },
      { when: 'Bugfix', target: 'Model B' },
    ],
  }));

  await preset('solo-agent');
  await preset('linear');

  // Mutual exclusion & empty --bind-file
  expect((await json(['role', 'set', 'builder', '--bind', 'human', '--bind-file', bindPath], 1)).code).toBe('INVALID_ARGUMENT');
  expect((await json(['role', 'set', 'builder', '--bind-file', ''], 1)).code).toBe('INVALID_ARGUMENT');

  // File input
  const fromFile = await json(['role', 'set', 'builder', '--name', 'Dev Worker', '--color', '#16866F', '--bind-file', bindPath]);
  expect(fromFile.role.binding).toEqual({
    type: 'routing',
    text: 'General fallback note',
    rules: [
      { when: 'Backend', target: 'Model A', note: 'run unit tests' },
      { when: 'Bugfix', target: 'Model B' },
    ],
  });

  // fa role list formatting
  const listEn = await invoke(['role', 'list', '--lang', 'en']);
  expect(listEn.code).toBe(0);
  expect(listEn.stdout).toContain('builder · Dev Worker · #16866F · routing\n  · Backend → Model A (run unit tests)\n  · Bugfix → Model B\n  General fallback note');

  // fa status formatting (en & zh-CN)
  const runId = await init('solo-agent', 'implement');
  const statusEn = await invoke(['status', runId, '--lang', 'en']);
  expect(statusEn.code).toBe(0);
  expect(statusEn.stdout).toContain(
    'Roles:\n  - Dev Worker (routing)\n      · Backend → Model A (run unit tests)\n      · Bugfix → Model B\n      General fallback note',
  );
  const statusZh = await invoke(['status', runId, '--lang', 'zh-CN']);
  expect(statusZh.code).toBe(0);
  expect(statusZh.stdout).toContain(
    '岗位:\n  - Dev Worker (路由)\n      · Backend → Model A (run unit tests)\n      · Bugfix → Model B\n      General fallback note',
  );

  // No-roles status stays Roles: (none) / 岗位: （无）
  const linearRun = await init('linear', 'intake');
  expect((await invoke(['status', linearRun, '--lang', 'en'])).stdout).toContain('Roles: (none)');
  expect((await invoke(['status', linearRun, '--lang', 'zh-CN'])).stdout).toContain('岗位: （无）');

  // Stdin with UTF-8 BOM and multi-line plain text routing
  const fromStdin = await invokeWithStdin(
    ['--json', 'role', 'set', 'builder', '--bind-file', '-'],
    '\uFEFF' + JSON.stringify({ type: 'routing', text: 'Line 1\nLine 2' }),
  );
  expect(fromStdin.code, fromStdin.stdout + fromStdin.stderr).toBe(0);
  expect(JSON.parse(fromStdin.stdout).result.role.binding).toEqual({ type: 'routing', text: 'Line 1\nLine 2' });
  expect((await invoke(['status', runId, '--lang', 'en'])).stdout).toContain(
    'Roles:\n  - Dev Worker (routing)\n      Line 1\n      Line 2',
  );

  // Invalid JSON on stdin -> INVALID_JSON with path '-'
  const badStdin = await invokeWithStdin(['--json', 'role', 'set', 'builder', '--bind-file', '-'], '{broken');
  expect(badStdin.code).toBe(1);
  expect(JSON.parse(badStdin.stdout).error).toMatchObject({ code: 'INVALID_JSON', data: { path: '-' } });
}, 15_000);
