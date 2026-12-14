const { appendFileSync } = require('node:fs');
const { join } = require('node:path');

const args = process.argv.slice(2);
appendFileSync(join(process.env.FLOWAGENT_HOME, 'orca-calls.jsonl'), JSON.stringify(args) + '\n');
const send = result => process.stdout.write(JSON.stringify({ ok: true, result }));
if (process.env.FLOWAGENT_TEST_ORCA_MODE === 'timeout') {
  setInterval(() => {}, 1_000);
} else if (process.env.FLOWAGENT_TEST_ORCA_MODE === 'nonzero') {
  process.exitCode = 9;
} else if (process.env.FLOWAGENT_TEST_ORCA_MODE === 'bad-json') {
  process.stdout.write('{broken');
} else if (args.length === 2 && args[0] === 'list' && args[1] === '--json') {
  send({ bots: ['Fixture Operator', 'Fixture Reviewer', 'Fixture Tester', 'Fixture Writer'].map(name => ({ name, purpose: 'ignored' })) });
} else if (args.length === 4 && args[0] === 'item' && args[1] === 'show' && args[3] === '--json') {
  const number = Number(args[2]);
  if (number === 140) {
    send({ item: { number, title: '测试事项', status: 'needs-you', owner: 'ignored' }, events: ['ignored'] });
  } else {
    process.stdout.write(JSON.stringify({ ok: false, error: { code: 'item_not_found' } }));
    process.exitCode = 1;
  }
} else {
  throw new Error('Unexpected Orca arguments: ' + JSON.stringify(args));
}
