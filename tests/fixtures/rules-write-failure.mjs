import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { basename } from 'node:path';

const rename = fs.rename;
fs.rename = async (from, to) => {
  if (basename(to) === 'rules-seen.json') throw Object.assign(new Error('test write failure'), { code: 'ENOSPC' });
  return rename(from, to);
};
syncBuiltinESMExports();
