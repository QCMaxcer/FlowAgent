import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const { FLOWAGENT_TEST_LOCK_PATH: lock, FLOWAGENT_TEST_LOCK_MODE: mode, FLOWAGENT_HOME: home } = process.env;
const { link, open } = fs;
let injected = false;
let firstPublish = true;
const codedError = code => Object.assign(new Error(code), { code });

async function waitFor(name) {
  const deadline = performance.now() + 5_000;
  while (performance.now() < deadline) {
    try {
      await fs.access(join(home, name));
      return;
    } catch (e) {
      if (e?.code !== 'ENOENT') throw e;
      await delay(10);
    }
  }
  throw new Error('Lock publication fixture timed out: ' + name);
}

fs.open = async (path, ...args) => {
  const handle = await open(path, ...args);
  if (!injected && ((mode === 'fallback-write' && path === lock) ||
      (mode === 'write' && (path === lock || path.startsWith(lock + '.') && path.endsWith('.tmp'))))) {
    handle.writeFile = async () => {
      injected = true;
      throw codedError('ENOSPC');
    };
  }
  return handle;
};

fs.link = async (source, target) => {
  if (target !== lock) return link(source, target);
  if (mode === 'fallback' || mode === 'fallback-write') throw codedError('ENOTSUP');
  if (!firstPublish || (mode !== 'first' && mode !== 'second')) return link(source, target);
  firstPublish = false;
  await fs.writeFile(join(home, mode + '.ready'), '');
  await waitFor((mode === 'first' ? 'second' : 'first') + '.ready');
  if (mode === 'first') {
    await link(source, target);
    await fs.writeFile(join(home, 'first.published'), '');
    await waitFor('second.eexist');
  } else {
    await waitFor('first.published');
    try { await link(source, target); }
    catch (e) {
      if (e?.code === 'EEXIST') await fs.writeFile(join(home, 'second.eexist'), '');
      throw e;
    }
  }
};
syncBuiltinESMExports();
