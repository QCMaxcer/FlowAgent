const childProcess = require('node:child_process');
const fs = require('node:fs');
const promises = require('node:fs/promises');
const { syncBuiltinESMExports } = require('node:module');
const { basename, join } = require('node:path');
const log = message => fs.appendFileSync(join(process.env.FLOWAGENT_HOME, 'orca-path.jsonl'), JSON.stringify(message) + '\n');
const originalStat = promises.stat;
const originalSpawn = childProcess.spawn;

promises.stat = async function (path, ...args) {
  if (typeof path === 'string' && basename(path) === basename(process.execPath)) {
    const ready = process.env.FLOWAGENT_TEST_ORCA_STAT_READY_FILE;
    const delay = ready && fs.existsSync(ready) ? 0 : Number(process.env.FLOWAGENT_TEST_ORCA_STAT_DELAY);
    log({ type: 'stat', delay });
    // Keep a referenced operation alive after the caller's deadline, as an outstanding
    // filesystem request would. Let it eventually succeed to catch a late spawn.
    if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
  }
  return originalStat(path, ...args);
};
childProcess.spawn = function (command, args, ...options) {
  log({ type: 'spawn', target: basename(args[0]) });
  return originalSpawn.call(this, command, args, ...options);
};
syncBuiltinESMExports();
