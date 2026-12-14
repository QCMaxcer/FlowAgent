import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';

const rm = fs.rm;
fs.rm = async (path, options) => {
  if (dirname(path) === join(process.env.FLOWAGENT_HOME, 'runs') && path.endsWith('.deleting') &&
      options?.recursive && options.maxRetries === 3) {
    throw Object.assign(new Error('Injected cleanup failure'), { code: 'EBUSY' });
  }
  return rm(path, options);
};
syncBuiltinESMExports();
