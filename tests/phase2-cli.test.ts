import { execFile } from 'node:child_process';
import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import type { Flow, Layout, Roles } from '../packages/core/src/index.js';
import { temporaryHome } from './home.js';

temporaryHome();
const cli = fileURLToPath(new URL('../packages/cli/dist/main.js', import.meta.url));
const fakeScript = fileURLToPath(new URL('./fixtures/orca-fake.cjs', import.meta.url));
const probe = fileURLToPath(new URL('./fixtures/orca-path-probe.cjs', import.meta.url)).replaceAll('\\', '/');
const home = () => process.env.FLOWAGENT_HOME!;
const presetFile = () => join(home(), 'fixture.json');
const artificialOrca = { FLOWAGENT_ORCA: 'on', FLOWAGENT_ORCA_BIN: process.execPath };
const callsFile = () => join(home(), 'orca-calls.jsonl');
const readCalls = async () => (await readFile(callsFile(), 'utf8')).trim().split('\n').map(l => JSON.parse(l));
const probeFile = () => join(home(), 'orca-path.jsonl');
const readProbe = async () => (await readFile(probeFile(), 'utf8')).trim().split('\n').map(l => JSON.parse(l));

function probeEnv(delay: number): NodeJS.ProcessEnv {
  const pathKey = Object.keys(process.env).find(k => k.toUpperCase() === 'PATH') ?? 'PATH';
  return {
    ...artificialOrca,
    [pathKey]: dirname(process.execPath),
    FLOWAGENT_ORCA_BIN: basename(process.execPath),
    NODE_OPTIONS: `--require="${probe}"`,
    FLOWAGENT_TEST_ORCA_STAT_DELAY: String(delay),
  };
}

function invoke(args: string[], env: NodeJS.ProcessEnv = {}) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
    execFile(process.execPath, [cli, ...args], {
      cwd: home(), timeout: 18_000, env: { ...process.env, ...env },
    }, (err, stdout, stderr) => {
      if (err && typeof err.code !== 'number') return reject(err);
      resolve({ code: typeof err?.code === 'number' ? err.code : 0, stdout, stderr });
    });
  });
}
async function json(args: string[], env?: NodeJS.ProcessEnv) {
  const outcome = await invoke(['--json', ...args], env);
  expect(outcome, outcome.stdout + outcome.stderr).toMatchObject({ code: 0, stderr: '' });
  const parsed = JSON.parse(outcome.stdout);
  expect(parsed.ok).toBe(true);
  return parsed.result;
}
const roles: Roles = {
  schemaVersion: 1,
  roles: {
    operator: { name: 'Operator', color: '#BE6541', binding: { type: 'orca-bot', bot: 'Fixture Operator' } },
    reviewer: { name: 'Reviewer', color: '#455ADD', binding: { type: 'orca-bot', bot: 'Fixture Reviewer' } },
    tester: { name: 'Tester', color: '#264B73', binding: { type: 'orca-bot', bot: 'Fixture Tester' } },
    writer: { name: 'Writer', color: '#71529A', binding: { type: 'orca-bot', bot: 'Fixture Writer' } },
    builder: { name: 'Builder', color: '#16866F', binding: { type: 'routing', text: 'Implementation agent' } },
  },
};
const pages = [
  { id: 'delivery', name: 'Delivery' }, { id: 'repair', name: 'Repair' },
  { id: 'revision', name: 'Revision' }, { id: 'scope', name: 'Scope change' }, { id: 'release', name: 'Release' },
];
type Stage = [id: string, roles: string[], exits?: [name: string, to: string][]];
const stages: Stage[][] = [
  [
    ['intake', ['writer', 'operator'], [['提交需求', 'triage']]],
    ['quick-entry', ['writer', 'operator'], [['select builder', 'select']]],
    ['triage', ['operator', 'reviewer'], [['accept scope', 'outline'], ['clarify', 'clarify'], ['hold scope', 'hold']]],
    ['clarify', ['operator', 'writer'], [['clarified', 'triage'], ['ask requester', 'decision']]],
    ['decision', ['writer', 'operator'], [['keep scope', 'triage'], ['restart scope', 'intake']]],
    ['hold', ['operator', 'writer'], [['resume', 'outline'], ['ask requester', 'decision'], ['restart scope', 'intake']]],
    ['outline', ['operator', 'writer'], [['outline ready', 'select']]],
    ['select', ['operator', 'builder'], [['assign change', 'implement']]],
    ['implement', ['builder'], [['submit evidence', 'submission'], ['pause work', 'blocked'], ['change scope', 'scope-request']]],
    ['submission', ['operator', 'builder'], [['request verification', 'verify-ready'], ['record exception', 'exception'],
      ['needs evidence', 'more-evidence'], ['pause work', 'blocked']]],
    ['more-evidence', ['operator', 'builder'], [['gather evidence', 'implement']]],
    ['blocked', ['operator', 'writer'], [['resume work', 'select'], ['change scope', 'scope-request']]],
    ['verify-ready', ['operator'], [['start verification', 'verify']]],
    ['exception', ['operator'], [['confirm exception', 'review-ready']]],
    ['verify', ['operator'], [['verification passed', 'review-ready'], ['verification failed', 'issue']]],
    ['issue', ['writer', 'operator'], [['open repair', 'report'], ['change scope', 'scope-request']]],
    ['review-ready', ['operator'], [['request review', 'review'], ['review not required', 'approval']]],
    ['review', ['operator', 'reviewer'], [['review passed', 'approval'], ['request revisions', 'feedback'],
      ['pause review', 'review-hold'], ['change scope', 'scope-request']]],
    ['approval', ['operator'], [['approval recorded', 'handoff'], ['open repair', 'report'], ['change scope', 'scope-request']]],
    ['handoff', ['operator'], [['revisit scope', 'outline'], ['complete delivery', 'delivered']]],
    ['delivered', ['operator']],
  ],
  [
    ['report', ['writer'], [['log issue', 'reproduce']]],
    ['reproduce', ['writer'], [['reproduced', 'diagnose']]],
    ['diagnose', ['writer'], [['trace symptoms', 'investigate'], ['cause found', 'fix-plan']]],
    ['investigate', ['writer', 'tester'], [['evidence ready', 'fix-plan']]],
    ['fix-plan', ['writer'], [['hand off fix', 'fix-ready']]],
    ['fix-ready', ['operator', 'builder'], [['start repair', 'fix']]],
    ['fix', ['builder', 'operator'], [['submit fix', 'repair-done'], ['pause work', 'blocked'], ['change scope', 'scope-request']]],
    ['repair-done', ['operator'], [['return to verification', 'verify']]],
  ],
  [
    ['feedback', ['operator', 'writer'], [['dismiss feedback', 'approval'], ['revise', 'revise'], ['change scope', 'scope-request']]],
    ['revise', ['operator', 'builder'], [['retest', 'revision-test'], ['review revision', 'revision-review'],
      ['pause work', 'blocked'], ['change scope', 'scope-request']]],
    ['revision-test', ['operator'], [['retest passed', 'revision-review'], ['open repair', 'report'], ['change scope', 'scope-request']]],
    ['revision-review', ['operator', 'reviewer'], [['approved', 'approval'], ['reopen feedback', 'feedback'],
      ['pause review', 'review-hold'], ['revise again', 'revise']]],
    ['review-hold', ['operator', 'writer'], [['resume review', 'approval'], ['change scope', 'scope-request']]],
  ],
  [
    ['scope-request', ['writer'], [['record request', 'scope-choice']]],
    ['scope-choice', ['writer'], [['adjust scope', 'scope-adjust'], ['restart scope', 'scope-replace']]],
    ['scope-adjust', ['writer'], [['write adjustment', 'adjustment']]],
    ['adjustment', ['operator', 'builder'], [['prepare update', 'update-ready']]],
    ['update-ready', ['builder'], [['resume implementation', 'implement']]],
    ['scope-replace', ['writer', 'operator'], [['draft new scope', 'new-scope']]],
    ['new-scope', ['operator'], [['get agreement', 'agreement']]],
    ['agreement', ['operator', 'writer'], [['return to intake', 'intake']]],
  ],
  [
    ['release-start', ['operator'], [['draft notes', 'notes']]],
    ['notes', ['operator', 'tester'], [['request sign-off', 'sign-off']]],
    ['sign-off', ['operator'], [['notes approved', 'package'], ['no release needed', 'released']]],
    ['package', ['operator', 'builder'], [['submit build', 'build-check']]],
    ['build-check', ['builder', 'operator'], [['request permission', 'permission'], ['build failed', 'release-error']]],
    ['permission', ['operator'], [['release approved', 'publish'], ['clarify notes', 'sign-off'], ['cancel release', 'released']]],
    ['publish', ['operator'], [['release complete', 'released'], ['release failed', 'release-error']]],
    ['released', ['operator']],
    ['release-error', ['operator', 'writer'], [['rebuild', 'package'], ['retry release', 'publish'], ['cancel release', 'released']]],
  ],
];
const entries = ['intake', 'quick-entry', 'release-start'];
const ownerSteps = new Set([
  'decision', 'verify-ready', 'verify', 'approval', 'report', 'repair-done', 'revision-test',
  'scope-request', 'scope-choice', 'scope-replace', 'new-scope', 'release-start', 'sign-off', 'permission',
]);
const nodes: Flow['nodes'] = {};
const positions: Layout['positions'] = {};
for (const [i, stagesOnPage] of stages.entries()) {
  for (const [j, [id, roles, exits = []]] of stagesOnPage.entries()) {
    nodes[id] = {
      title: id, page: pages[i]!.id, roles, owner: ownerSteps.has(id), kind: exits.length ? 'normal' : 'end',
      description: id === 'intake' ? '在同一事项内重走入口，无需重新初始化。' : `Handle the ${id} step.`,
      exits: exits.map(([name, to]) => ({ name, to })),
    };
    positions[id] = { x: i * 400, y: j * 160 };
  }
}
const flow: Flow = { schemaVersion: 1, id: 'delivery-fixture', name: 'Delivery fixture', pages, entries, nodes };
const layout: Layout = { schemaVersion: 1, positions };

async function importPreset() {
  const layoutFile = join(home(), 'fixture.layout.json');
  await writeFile(join(home(), 'roles.json'), JSON.stringify(roles));
  await writeFile(presetFile(), JSON.stringify(flow));
  await writeFile(layoutFile, JSON.stringify(layout));
  const result = await json(['preset', 'apply', presetFile(), '--layout', layoutFile]);
  expect(result).toMatchObject({ errors: [], warnings: [] });
  return result;
}
async function start(entry: string, ...options: string[]): Promise<string> {
  return (await json(['run', 'init', '--preset', flow.id, '--entry', entry, ...options])).runId;
}

it('enriches linked status and list without changing the stored run', async () => {
  await copyFile(fakeScript, join(home(), 'bot'));
  await importPreset();
  const plain = await start('intake', '--link', 'url:local');
  const first = await start('quick-entry', '--link', 'orca-item:140');
  const second = await start('release-start', '--link', 'orca-item:140', '--link', 'orca-item:141');
  const good = { ref: 140, ok: true, result: { number: 140, title: '测试事项', status: 'needs-you' } };
  const bad = { ref: 141, ok: false, error: { code: 'ORCA_REJECTED', orcaCode: 'item_not_found', exitCode: 1 } };
  const path = join(home(), 'runs', second, 'state.json');
  const persisted = await readFile(path, 'utf8');
  const state = await json(['status', second], artificialOrca);
  expect(state.orca).toEqual([good, bad]);
  expect((await readCalls()).length).toBe(2);
  const runs = await json(['list'], artificialOrca);
  expect(runs.find((r: { runId: string }) => r.runId === first).orca).toEqual([good]);
  expect(runs.find((r: { runId: string }) => r.runId === second).orca).toEqual([good, bad]);
  expect(runs.find((r: { runId: string }) => r.runId === plain)).not.toHaveProperty('orca');
  expect((await readCalls()).length).toBe(4); // Ref 140 is reused in a single list invocation.
  const human = await invoke(['list', '--lang', 'zh-CN'], artificialOrca);
  expect(human.stdout).toContain('Orca 事项 #140: 测试事项 · needs-you');
  expect(human.stdout.match(/部分 Orca 事项详情未加载/gu)).toHaveLength(1);
  expect(await readFile(path, 'utf8')).toBe(persisted);
}, 15_000);

it('skips linked reads when turned off by flag or environment', async () => {
  await copyFile(fakeScript, join(home(), 'bot'));
  await importPreset();
  const id = await start('intake', '--link', 'orca-item:140');
  expect((await json(['status', id, '--no-orca'], artificialOrca)).orca)
    .toEqual([{ ref: 140, ok: false, error: { code: 'ORCA_DISABLED' } }]);
  expect((await invoke(['status', id], { ...artificialOrca, FLOWAGENT_ORCA: 'off' })).stdout)
    .toContain('Orca integration is disabled');
  await expect(readFile(callsFile())).rejects.toMatchObject({ code: 'ENOENT' });
}, 15_000);

it.each([
  { mode: 'missing', code: 'ORCA_NOT_FOUND' }, { mode: 'nonzero', code: 'ORCA_EXIT_NONZERO' },
  { mode: 'bad-json', code: 'ORCA_BAD_JSON' }, { mode: 'timeout', code: 'ORCA_TIMEOUT' },
])('preserves CLI success when the executable fails ($mode)', async ({ mode, code }) => {
  await copyFile(fakeScript, join(home(), 'bot'));
  await importPreset();
  const id = await start('intake', '--link', 'orca-item:140');
  const response = await json(['status', id], {
    ...artificialOrca,
    FLOWAGENT_ORCA_BIN: mode === 'missing' ? join(home(), 'missing.exe') : process.execPath,
    FLOWAGENT_TEST_ORCA_MODE: mode,
  });
  expect(response.orca).toMatchObject([{ ref: 140, ok: false, error: { code } }]);
  expect(response.positions[0].node).toBe('intake');
}, 20_000);

it('times out during PATH lookup, never launches Orca, and exits with complete output', async () => {
  await copyFile(fakeScript, join(home(), 'bot'));
  await importPreset();
  const id = await start('intake', '--link', 'orca-item:140');
  const elapsedFrom = performance.now();
  const [human, machine] = await Promise.all([
    invoke(['status', id, '--lang', 'zh-CN'], probeEnv(14_000)),
    json(['status', id], probeEnv(14_000)),
  ]);
  const elapsed = performance.now() - elapsedFrom;
  expect(elapsed).toBeGreaterThanOrEqual(9_900);
  expect(elapsed).toBeLessThan(12_500);
  expect(human).toMatchObject({ code: 0, stderr: '' });
  expect(human.stdout).toContain('Orca 不可用（响应超时）');
  expect(human.stdout).toMatch(/合法出口: 提交需求.*\r?\n$/u);
  expect(machine.orca).toEqual([{ ref: 140, ok: false, error: { code: 'ORCA_TIMEOUT' } }]);
  const events = await readProbe();
  expect(events.filter(e => e.type === 'stat')).toEqual(Array.from({ length: 2 }, () => ({ type: 'stat', delay: 14_000 })));
  expect(events.filter(e => e.type === 'spawn')).toEqual(Array.from({ length: 2 }, () => ({ type: 'spawn', target: 'resolve-bin.js' })));
  await expect(readFile(callsFile())).rejects.toMatchObject({ code: 'ENOENT' });
}, 20_000);

it('shares PATH resolution and skips it for an absolute executable override', async () => {
  await copyFile(fakeScript, join(home(), 'bot'));
  await importPreset();
  const id = await start('intake', '--link', 'orca-item:140', '--link', 'orca-item:141');
  expect((await json(['status', id], probeEnv(0))).orca).toMatchObject([
    { ref: 140, ok: true }, { ref: 141, ok: false, error: { code: 'ORCA_REJECTED' } },
  ]);
  const events = await readProbe();
  expect(events).toEqual([
    { type: 'spawn', target: 'resolve-bin.js' }, { type: 'stat', delay: 0 },
    { type: 'spawn', target: 'bot' }, { type: 'spawn', target: 'bot' },
  ]);
  expect((await json(['status', id], { ...probeEnv(14_000), ...artificialOrca })).orca[0].ok).toBe(true);
  expect((await readProbe()).slice(events.length)).toEqual([
    { type: 'spawn', target: 'bot' }, { type: 'spawn', target: 'bot' },
  ]);
}, 15_000);

it('counts PATH lookup and execution against the same deadline', async () => {
  await copyFile(fakeScript, join(home(), 'bot'));
  await importPreset();
  const id = await start('intake', '--link', 'orca-item:140');
  const elapsedFrom = performance.now();
  const response = await json(['status', id], { ...probeEnv(4_000), FLOWAGENT_TEST_ORCA_MODE: 'timeout' });
  const elapsed = performance.now() - elapsedFrom;
  expect(elapsed).toBeGreaterThanOrEqual(9_900);
  expect(elapsed).toBeLessThan(12_500);
  expect(response.orca).toEqual([{ ref: 140, ok: false, error: { code: 'ORCA_TIMEOUT' } }]);
  expect(await readProbe()).toEqual([
    { type: 'spawn', target: 'resolve-bin.js' }, { type: 'stat', delay: 4_000 },
    { type: 'spawn', target: 'bot' },
  ]);
  expect(await readCalls()).toEqual([['item', 'show', '140', '--json']]);
}, 20_000);

it('checks referenced bindings, warns on unknown bots, and still saves the binding', async () => {
  await copyFile(fakeScript, join(home(), 'bot'));
  await importPreset();
  const known = await json(['check', flow.id], artificialOrca);
  expect(known).toEqual({ errors: [], warnings: [] });
  const args = ['role', 'set', 'operator', '--bind', 'orca-bot:Missing'];
  const warning = { code: 'orca_bot_missing', role: 'operator', bot: 'Missing' };
  expect(await json(args, artificialOrca)).toMatchObject({ warnings: [warning] });
  expect((await json(['role', 'list'])).roles.operator.binding).toEqual({ type: 'orca-bot', bot: 'Missing' });
  expect(await json(['check', flow.id], artificialOrca)).toEqual({ errors: [], warnings: [warning] });
  expect((await invoke(['check', flow.id, '--lang', 'zh-CN'], artificialOrca)).stdout).toContain('找不到绑定的 Orca Bot');
  const id = await start('intake');
  expect(await json(['check', id], artificialOrca)).toEqual({ errors: [], warnings: [warning] });
  const unavailable = { ...artificialOrca, FLOWAGENT_ORCA_BIN: join(home(), 'missing.exe') };
  expect(await json(['check', '--file', presetFile()], unavailable)).toEqual({
    errors: [], warnings: [], orca: { ok: false, error: { code: 'ORCA_NOT_FOUND' } },
  });
  expect((await invoke(['check', flow.id], unavailable)).stdout).toContain('Orca bot binding check skipped');
  expect(await json(['check', flow.id, '--no-orca'], artificialOrca)).toMatchObject({
    warnings: [], orca: { ok: false, error: { code: 'ORCA_DISABLED' } },
  });
  expect(await readCalls()).toEqual(Array.from({ length: 5 }, () => ['list', '--json']));
}, 20_000);

const development = [
  ['select builder', 'select'], ['assign change', 'implement'], ['submit evidence', 'submission'],
  ['request verification', 'verify-ready'], ['start verification', 'verify'],
];
const fullMain = [
  ['提交需求', 'triage'], ['accept scope', 'outline'], ['outline ready', 'select'],
  ...development.slice(1), ['verification passed', 'review-ready'], ['request review', 'review'],
  ['review passed', 'approval'], ['approval recorded', 'handoff'], ['complete delivery', 'delivered'],
];
const release = [
  ['draft notes', 'notes'], ['request sign-off', 'sign-off'], ['notes approved', 'package'],
  ['submit build', 'build-check'], ['request permission', 'permission'], ['release approved', 'publish'],
  ['release complete', 'released'],
];
const reportBug = [
  ...development, ['verification failed', 'issue'], ['open repair', 'report'], ['log issue', 'reproduce'],
  ['reproduced', 'diagnose'], ['trace symptoms', 'investigate'], ['evidence ready', 'fix-plan'],
  ['hand off fix', 'fix-ready'], ['start repair', 'fix'], ['submit fix', 'repair-done'], ['return to verification', 'verify'],
];

it.each([
  { entry: 'intake', steps: fullMain, end: 'delivered', atEnd: true, owner: false },
  { entry: 'release-start', steps: release, end: 'released', atEnd: true, owner: false },
  { entry: 'quick-entry', steps: development.slice(0, 1), end: 'select', atEnd: false, owner: false },
  { entry: 'quick-entry', steps: reportBug, end: 'verify', atEnd: false, owner: true },
])('imports and walks $entry → $end through real CLI exits', async ({ entry, steps, end, atEnd, owner }) => {
  const imported = await importPreset();
  expect(await json(['check', flow.id, '--no-orca'])).toMatchObject({ errors: [], warnings: [] });
  expect(imported.flow.entries).toEqual(['intake', 'quick-entry', 'release-start']);
  expect(imported.flow.pages.map((p: { name: string }) => p.name)).toEqual(['Delivery', 'Repair', 'Revision', 'Scope change', 'Release']);
  expect(Object.keys(imported.flow.nodes)).toHaveLength(51);
  expect(Object.keys(imported.layout.positions)).toEqual(Object.keys(imported.flow.nodes));
  const id = await start(entry);
  for (const [via, target] of steps) {
    expect((await json(['next', id, '--via', via!])).state.positions[0].node).toBe(target);
  }
  expect((await json(['status', id])).positions[0]).toMatchObject({ node: end, atEnd, owner });
  if (atEnd) expect((await json(['close', id])).state.status).toBe('done');
}, 30_000);

it('returns from the scope decision to intake and proceeds without creating another run', async () => {
  await importPreset();
  const id = await start('intake');
  const route = [
    ['提交需求', 'triage'], ['clarify', 'clarify'],
    ['ask requester', 'decision'], ['restart scope', 'intake'],
  ] as const;
  for (const [via, target] of route) {
    const { state } = await json(['next', id, '--via', via]);
    expect(state).toMatchObject({ runId: id, positions: [{ node: target }] });
    if (target === 'decision') {
      expect((await json(['status', id])).positions[0]).toMatchObject({ node: 'decision', owner: true });
    }
  }
  const atIntake = await json(['status', id]);
  expect(atIntake.positions[0]).toMatchObject({ node: 'intake', visits: 2, owner: false });
  expect(atIntake.positions[0].description).toContain('无需重新初始化');
  for (const [via, target] of fullMain.slice(0, 2)) {
    expect((await json(['next', id, '--via', via!])).state.positions[0].node).toBe(target);
  }
  const runs = await json(['list', '--all']);
  expect(runs).toHaveLength(1);
  expect(runs[0]).toMatchObject({ runId: id, positions: [{ node: 'outline' }], visits: { intake: 2 } });
}, 15_000);
