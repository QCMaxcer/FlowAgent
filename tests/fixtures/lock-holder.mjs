import { utimes, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';

const [path, hold] = process.argv.slice(2);
const expired = new Date(Date.now() - 11_000);
await writeFile(path, JSON.stringify({
  token: 'fixture-owner', pid: process.pid, hostname: hostname(), createdAt: expired.toISOString(),
}), { flag: 'wx' });
await utimes(path, expired, expired);
if (hold === 'hold') {
  setInterval(() => {}, 1_000);
  process.send('ready');
} else {
  process.disconnect();
}
