import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { hostname } from 'node:os';
import { basename, dirname, join } from 'node:path';

const replacement = JSON.stringify({
  token: 'replacement-owner', pid: process.pid, hostname: hostname(), createdAt: new Date().toISOString(),
});
const replace = async path => {
  const lock = join(dirname(path), '.lock');
  const prior = JSON.parse(await fs.readFile(lock, 'utf8'));
  assert.match(prior.token, /^[0-9a-f-]{36}$/u);
  assert.equal(prior.pid, process.pid);
  assert.equal(prior.hostname, hostname());
  assert.ok(Number.isFinite(Date.parse(prior.createdAt)));
  await fs.writeFile(lock, replacement);
};
if (process.env.FLOWAGENT_TEST_SWAP_LOCK === 'before-commit') {
  const open = fs.open;
  fs.open = async (path, ...args) => {
    if (basename(path).startsWith('state.json.') && path.endsWith('.tmp')) await replace(path);
    return open(path, ...args);
  };
} else {
  const rename = fs.rename;
  fs.rename = async (source, target) => {
    await rename(source, target);
    if (basename(target) === 'state.json') await replace(target);
  };
}
syncBuiltinESMExports();
