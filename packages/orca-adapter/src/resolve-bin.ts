import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { delimiter, resolve } from 'node:path';

const windows = process.platform === 'win32';
const name = process.argv[2]!;
const path = windows ? Object.entries(process.env).find(([key]) => key.toUpperCase() === 'PATH')?.[1]
  : process.env.PATH;

async function find(): Promise<string | null> {
  for (const entry of (path ?? '').split(delimiter)) {
    const dir = windows ? entry.replace(/^"(.*)"$/u, '$1') : entry;
    if (!dir) continue;
    const candidate = resolve(dir, name);
    try {
      if (!(await stat(candidate)).isFile()) continue;
      if (!windows) await access(candidate, constants.X_OK);
      return candidate;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR' && (windows || code !== 'EACCES')) throw error;
    }
  }
  return null;
}

try {
  process.stdout.write(JSON.stringify(await find()));
} catch {
  process.exitCode = 1;
}
