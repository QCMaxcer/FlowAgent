import assert from 'node:assert/strict';
import { chmod, copyFile, mkdir, unlink, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createOrcaAdapter } from '../../packages/orca-adapter/dist/index.js';

const scenario = process.argv[2];
const home = process.env.FLOWAGENT_HOME;
const binDir = join(home, 'bin');
const name = basename(process.execPath);
const fake = join(binDir, name);
const ready = join(home, 'stat-ready');
await mkdir(binDir);
await copyFile(fileURLToPath(new URL('./orca-fake.cjs', import.meta.url)), join(home, 'bot'));
async function installFake() {
  await copyFile(process.execPath, fake);
  if (process.platform !== 'win32') await chmod(fake, 0o755);
}
if (scenario !== 'missing') await installFake();

const pathKey = Object.keys(process.env).find(key => key.toUpperCase() === 'PATH') ?? 'PATH';
let time = 0;
const orca = createOrcaAdapter({
  ttlMs: 100,
  now: () => time,
  env: {
    ...process.env, FLOWAGENT_ORCA: 'on', FLOWAGENT_ORCA_BIN: name, [pathKey]: binDir,
    FLOWAGENT_TEST_ORCA_STAT_DELAY: scenario === 'timeout' ? '14000' : '0',
    FLOWAGENT_TEST_ORCA_STAT_READY_FILE: ready,
  },
});
const error = code => ({ ok: false, error: { code } });
const assertBots = response => assert.deepEqual(response, {
  ok: true, result: ['Fixture Operator', 'Fixture Reviewer', 'Fixture Tester', 'Fixture Writer'].map(name => ({ name })),
});
const assertItem = response => assert.deepEqual(response, {
  ok: true, result: { number: 140, title: '测试事项', status: 'needs-you' },
});

if (scenario === 'missing' || scenario === 'timeout') {
  const code = scenario === 'missing' ? 'ORCA_NOT_FOUND' : 'ORCA_TIMEOUT';
  assert.deepEqual(await orca.listBots(), error(code));
  if (scenario === 'missing') await installFake();
  else await writeFile(ready, '');
  time = 80;
  assert.deepEqual(await orca.showItem(140), error(code));
  // A cached miss observed by a different command must not get a fresh TTL.
  time = 101;
  assertItem(await orca.showItem(140));
} else if (scenario === 'disappeared') {
  assertBots(await orca.listBots());
  await unlink(fake);
  assert.deepEqual(await orca.showItem(140), error('ORCA_NOT_FOUND'));
  await installFake();
  assertItem(await orca.showItem(140));
} else if (scenario === 'concurrent') {
  const [bots, item] = await Promise.all([orca.listBots(), orca.showItem(140)]);
  assertBots(bots);
  assertItem(item);
} else {
  throw new Error('Unknown scenario: ' + scenario);
}
