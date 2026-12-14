import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, it, vi } from 'vitest';
import { createOrcaAdapter } from '../packages/orca-adapter/src/index.js';
import type { OrcaExecutor } from '../packages/orca-adapter/src/index.js';
import { temporaryHome } from './home.js';

temporaryHome();
const env = { FLOWAGENT_ORCA: 'on' };
const completed = (response: unknown, exitCode = 0) => ({
  ok: true as const, result: { stdout: JSON.stringify(response), exitCode },
});
const reply = (result: unknown) => completed({ ok: true, result });
const row = { number: 17, title: '用户标题', status: 'in-progress', links: [{ url: 'private' }], owner: { private: true } };
const projected = { number: 17, title: '用户标题', status: 'in-progress' };

it('uses only the three read commands and projects their response data', async () => {
  const execute = vi.fn<OrcaExecutor>()
    .mockResolvedValueOnce(reply({ bots: [{ name: 'Example Bot', purpose: 'private' }], servers: [] }))
    .mockResolvedValueOnce(reply({ item: row, events: ['private'] }))
    .mockResolvedValueOnce(reply({ items: [row], nextCursor: 'position:17', counts: {} }))
    .mockResolvedValueOnce(reply({ items: [], nextCursor: null }));
  const orca = createOrcaAdapter({ env, execute });
  expect(await orca.listBots()).toEqual({ ok: true, result: [{ name: 'Example Bot' }] });
  expect(await orca.showItem(17)).toEqual({ ok: true, result: projected });
  const page = await orca.listItems('Bot & Group');
  expect(page).toEqual({ ok: true, result: { items: [projected], nextCursor: 'position:17' } });
  if (!page.ok) throw new Error('Expected item page');
  expect(await orca.listItems('Bot & Group', page.result.nextCursor)).toEqual({ ok: true, result: { items: [] } });
  expect(execute.mock.calls.map(([args]) => args)).toEqual([
    ['bot', 'list', '--json'], ['bot', 'item', 'show', '17', '--json'],
    ['bot', 'item', 'list', '--bot', 'Bot & Group', '--json'],
    ['bot', 'item', 'list', '--bot', 'Bot & Group', '--cursor', 'position:17', '--json'],
  ]);
});

it('rejects user inputs that could become command options without spawning', async () => {
  const execute = vi.fn<OrcaExecutor>();
  const orca = createOrcaAdapter({ env, execute });
  for (const result of await Promise.all([
    orca.showItem('--help'), orca.showItem(0), orca.listItems('--everyone'), orca.listItems('Example Bot', '--everyone'),
  ])) expect(result).toEqual({ ok: false, error: { code: 'ORCA_INVALID_ARGUMENT' } });
  expect(execute).not.toHaveBeenCalled();
});

it.each([
  [{ ok: true, result: { stdout: 'not JSON', exitCode: 0 } }, { code: 'ORCA_BAD_JSON' }],
  [{ ok: true, result: { stdout: 'not JSON', exitCode: 5 } }, { code: 'ORCA_EXIT_NONZERO', exitCode: 5 }],
  [completed({ ok: false, error: { code: 'item_not_found', message: 'private' } }, 1),
    { code: 'ORCA_REJECTED', exitCode: 1, orcaCode: 'item_not_found' }],
  [completed({ ok: false }), { code: 'ORCA_REJECTED' }],
  [reply({ bots: [{}] }), { code: 'ORCA_BAD_RESPONSE' }],
] as const)('structures invalid process outcomes (%#)', async (execution, error) => {
  const orca = createOrcaAdapter({ env, execute: async () => execution });
  expect(await orca.listBots()).toEqual({ ok: false, error });
});

it('maps promise rejection from the executor to a result', async () => {
  const orca = createOrcaAdapter({ env, execute: async () => { throw new Error('failed to run'); } });
  expect(await orca.listBots()).toEqual({ ok: false, error: { code: 'ORCA_SPAWN_FAILED' } });
});

it.each([{ disabled: true, env }, { env: { FLOWAGENT_ORCA: 'off' } }])('honors both shutdown controls (%#)', async options => {
  const execute = vi.fn<OrcaExecutor>();
  const orca = createOrcaAdapter({ ...options, execute });
  expect(await orca.listBots()).toEqual({ ok: false, error: { code: 'ORCA_DISABLED' } });
  expect(execute).not.toHaveBeenCalled();
});

it.each([{ ttlMs: undefined, ttl: 10_000 }, { ttlMs: 50, ttl: 50 }])('coalesces concurrent reads and expires the cache after $ttl ms', async ({ ttlMs, ttl }) => {
  let time = 0;
  const execute = vi.fn<OrcaExecutor>().mockResolvedValue(reply({ bots: [] }));
  const orca = createOrcaAdapter({ env, execute, ttlMs, now: () => time });
  const calls = await Promise.all([orca.listBots(), orca.listBots()]);
  expect(calls).toEqual([{ ok: true, result: [] }, { ok: true, result: [] }]);
  time = ttl - 1;
  await orca.listBots();
  expect(execute).toHaveBeenCalledTimes(1);
  time = ttl;
  await orca.listBots();
  expect(execute).toHaveBeenCalledTimes(2);
});

const lookupCache = fileURLToPath(new URL('./fixtures/orca-lookup-cache.mjs', import.meta.url));
const probe = fileURLToPath(new URL('./fixtures/orca-path-probe.cjs', import.meta.url)).replaceAll('\\', '/');
it.each([
  { scenario: 'missing', delays: [0, 0] },
  { scenario: 'timeout', delays: [14_000, 0] },
  { scenario: 'disappeared', delays: [0, 0] },
  { scenario: 'concurrent', delays: [0] },
])('validates executable lookup caching: $scenario', async ({ scenario, delays }) => {
  const home = process.env.FLOWAGENT_HOME!;
  await promisify(execFile)(process.execPath, [lookupCache, scenario], {
    cwd: home, timeout: 18_000, env: { ...process.env, NODE_OPTIONS: `--require="${probe}"` },
  });
  const probes = (await readFile(join(home, 'orca-path.jsonl'), 'utf8')).trim().split('\n')
    .map(line => JSON.parse(line) as { type: string; target?: string; delay?: number });
  expect(probes.filter(probe => probe.type === 'stat').map(probe => probe.delay)).toEqual(delays);
  expect(probes.filter(probe => probe.type === 'spawn' && probe.target === 'resolve-bin.js')).toHaveLength(delays.length);
}, 20_000);
