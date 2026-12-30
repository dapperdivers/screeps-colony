const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { run } = require('./child.cjs');

test('a child that is killed fails with a message that says so, and the end of its stderr', async () => {
  const hang = "process.stderr.write('last words\\n'); setInterval(() => {}, 1000);";
  await assert.rejects(run(['-e', hang], { timeout: 2000 }), { message: 'killed after 2 seconds\nlast words' });
});

test('a child that dies from a signal fails with a message that names it, and the end of its stderr', async () => {
  const crash = "process.stderr.write('a warning\\n', () => process.kill(process.pid, 'SIGSEGV'));";
  await assert.rejects(run(['-e', crash]), { message: 'died from SIGSEGV\na warning' });
});

test('a child that fails by itself resolves with its exit code', async () => {
  const { err, stdout } = await run(['-e', "console.log('out'); process.exit(3);"]);
  assert.equal(err.code, 3);
  assert.equal(stdout, 'out\n');
});

// A child that counts how often it was played, and does `steps[n]` the n-th time: `crash` after the result, `early`
// before it, `hang` after it, or `good`.
function played(t, steps, { timeout } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'child-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const [result, count] = ['out.json', 'count'].map((name) => path.join(dir, name));
  const said = t.mock.method(console, 'log', () => {});
  const code = `
const fs = require('fs');
const [steps, result, count] = [${JSON.stringify(steps)}, ${JSON.stringify(result)}, ${JSON.stringify(count)}];
fs.appendFileSync(count, '.');
const step = steps[fs.readFileSync(count, 'utf8').length - 1];
if (step !== 'early') fs.writeFileSync(result, '{}');
if (step === 'good') console.log('done');
else if (step === 'hang') setInterval(() => {}, 1000);
else process.kill(process.pid, 'SIGSEGV');`;
  return { done: run(['-e', code], { result, timeout }), times: () => fs.readFileSync(count, 'utf8').length, said: () => said.mock.calls.map((c) => c.arguments[0]) };
}

test('a child that dies from SIGSEGV after its result is played once more, and the output says so', async (t) => {
  const { done, times, said } = played(t, ['crash', 'good']);
  assert.equal((await done).stdout, 'done\n');
  assert.equal(times(), 2);
  assert.deepEqual(said(), ['-e died from SIGSEGV after the result was written, so in the shutdown: played once more']);
});

for (const [name, steps, message, times, timeout] of [
  ['dies after its result twice', ['crash', 'crash', 'good'], /^died from SIGSEGV after the result was written/, 2],
  ['dies before its result the second time', ['crash', 'early', 'good'], /^died from SIGSEGV before the result was written/, 2],
  ['dies before its result', ['early', 'good'], /^died from SIGSEGV before the result was written/, 1],
  ['runs into the limit after its result', ['hang', 'good'], /^killed after 2 seconds/, 1, 2000],
]) {
  test(`a child that ${name} fails`, async (t) => {
    const child = played(t, steps, { timeout });
    await assert.rejects(child.done, { message });
    assert.equal(child.times(), times);
  });
}

test('the simulator gets a result file of its own, so that its crash in the shutdown is told apart', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'child-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const preload = path.join(dir, 'crash.cjs');
  const count = path.join(dir, 'count');
  // Stands in for sim/run.cjs: writes the --json file and dies, the first time only.
  fs.writeFileSync(preload, `
const fs = require('fs');
const file = process.argv[process.argv.indexOf('--json') + 1];
fs.appendFileSync(${JSON.stringify(count)}, file + '\\n');
fs.writeFileSync(file, '{}');
if (fs.readFileSync(${JSON.stringify(count)}, 'utf8').split('\\n').length === 2) process.kill(process.pid, 'SIGSEGV');
process.exit(0);`);
  t.mock.method(console, 'log', () => {});
  const env = { ...process.env, NODE_OPTIONS: `--require ${JSON.stringify(preload)}` };
  const { err } = await run([path.join('sim', 'run.cjs'), '30'], { cwd: path.join(__dirname, '..'), env });
  assert.equal(err, null);
  const [first, second] = fs.readFileSync(count, 'utf8').split('\n');
  assert.equal(first, second);
  assert.ok(!fs.existsSync(first), 'the file is left behind');
});
