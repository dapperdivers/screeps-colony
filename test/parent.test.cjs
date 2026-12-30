const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { run } = require('./child.cjs');
const { failure } = require('../sim/parent.cjs');

const RUN = path.join(__dirname, '..', 'sim', 'run.cjs');

// The environment of a run of run.cjs in GitHub Actions with `code` loaded first, in the parent and in the child.
function env(t, code) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parent-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'preload.cjs');
  fs.writeFileSync(file, code);
  return { ...process.env, GITHUB_ACTIONS: 'true', NODE_OPTIONS: `--require ${file}`, DIR: dir };
}

// Acts only in the child: prints as a run does, then dies from a segfault or exits.
const child = (lines, end = "process.kill(process.pid, 'SIGSEGV')") => `
if (process.env.SIM_CHILD) {
  const fs = require('fs');
  ${lines.map((line) => `fs.writeSync(1, ${JSON.stringify(`${line}\n`)});`).join('\n  ')}
  fs.writeSync(2, 'one\\ntwo\\nthree\\nfour\\nfive\\nsix\\n');
  ${end};
}`;

// Not printed by a failing assertion: GitHub would take such a line for a real error.
const errors = (stderr) => stderr.split('\n').filter((l) => l.startsWith('::error'));

const RESULT = 'RESULT {"pass":true}';

for (const [name, lines, when] of [
  ['before', ['tick 250: {}', 'tick 500: {}'], 'before the RESULT line, the last seen was tick 500'],
  ['after', ['tick 250: {}', RESULT, 'an error of the colony'], `after the RESULT line, so in the shutdown: ${RESULT}`],
]) {
  test(`a simulator that segfaults ${name} the RESULT line gives one annotation, no RESULT and the same signal`, async (t) => {
    const args = [RUN, '2000', '--map', '3', '--scenario', 'raid'];
    await assert.rejects(run(args, { env: env(t, child(lines)) }), /^Error: died from SIGSEGV/);
    // run() keeps only the end of stderr, so run it once more to read everything.
    const { signal, stdout, stderr } = await spawned(args, env(t, child(lines))).done;
    assert.equal(signal, 'SIGSEGV');
    assert.equal(stdout, 'tick 250: {}\n' + (name === 'before' ? 'tick 500: {}\n' : ''));
    const found = errors(stderr);
    assert.equal(found.length, 1, 'not exactly one error line');
    const expected = `::error title=Simulator::map 3, scenario raid, 2000 ticks: died from SIGSEGV ${when}%0Atwo%0Athree%0Afour%0Afive%0Asix`;
    assert.ok(found[0] === expected, 'the error line is not as expected');
  });
}

function spawned(args, environment) {
  const proc = spawn(process.execPath, args, { env: environment });
  let stdout = '';
  let stderr = '';
  proc.stdout.on('data', (d) => (stdout += d));
  proc.stderr.on('data', (d) => (stderr += d));
  const done = new Promise((resolve) => proc.on('close', (code, signal) => resolve({ code, signal, stdout, stderr })));
  return { proc, done };
}

test('a child that ends by itself keeps its output and exit code, without another annotation', async (t) => {
  const lines = ['tick 250: {}', RESULT, 'an error of the colony'];
  for (const status of [0, 1, 2]) {
    const { err, stdout, stderr } = await run([RUN, '30'], { env: env(t, child(lines, `process.exit(${status})`)) });
    assert.equal(err ? err.code : 0, status);
    assert.equal(stdout, `${lines.join('\n')}\n`);
    assert.equal(errors(stderr).length, 0);
  }
});

test('a SIGTERM to the parent ends the child too, without a crash annotation', { timeout: 60000 }, async (t) => {
  const wait = child([`tick 250: {}`], 'fs.writeFileSync(`${process.env.DIR}/pid`, String(process.pid)); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)');
  const environment = env(t, wait);
  const { proc, done } = spawned([RUN, '30'], environment);
  t.after(() => proc.kill('SIGKILL'));
  const file = path.join(environment.DIR, 'pid');
  while (!fs.existsSync(file) || !fs.readFileSync(file, 'utf8')) await new Promise((r) => setTimeout(r, 20));
  const pid = Number(fs.readFileSync(file, 'utf8'));
  proc.kill('SIGTERM');
  const { signal, stderr } = await done;
  assert.equal(signal, 'SIGTERM');
  assert.equal(errors(stderr).length, 0);
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});

test('a child that ignores SIGTERM gets SIGKILL, so it cannot outlive the parent', { timeout: 60000 }, async (t) => {
  const deaf = child(['tick 250: {}'], "process.on('SIGTERM', () => {}); fs.writeFileSync(`${process.env.DIR}/pid`, String(process.pid)); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)");
  const environment = env(t, deaf);
  const { proc, done } = spawned([RUN, '30'], environment);
  t.after(() => proc.kill('SIGKILL'));
  const file = path.join(environment.DIR, 'pid');
  while (!fs.existsSync(file) || !fs.readFileSync(file, 'utf8')) await new Promise((r) => setTimeout(r, 20));
  const pid = Number(fs.readFileSync(file, 'utf8'));
  proc.kill('SIGTERM');
  const { signal } = await done;
  assert.equal(signal, 'SIGKILL');
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});

test('only GitHub Actions gets a second process', async (t) => {
  const environment = env(t, "require('fs').appendFileSync(`${process.env.DIR}/pids`, 'x');");
  const processes = async (more) => {
    const file = path.join(environment.DIR, 'pids');
    fs.rmSync(file, { force: true });
    // A source folder that isn't there ends the run at once.
    const { err } = await run([RUN, '30', '--src', path.join(environment.DIR, 'missing')], { env: more });
    assert.equal(err.code, 1);
    return fs.readFileSync(file, 'utf8').length;
  };
  const local = { ...environment };
  delete local.GITHUB_ACTIONS;
  assert.equal(await processes(local), 1);
  assert.equal(await processes(environment), 2);
});

test('the annotation names the run in the order of its options', () => {
  const line = failure(['500', '--late', '3', '--map', '1', '--poor', '--split', '--contest', '6700', '--raiders', '1000', '--gcl', '2', '--level', '4'], 'why');
  assert.ok(line.includes('::map 1, level 4, --poor, --contest 6700, --split, --raiders 1000, --gcl 2, --late 3, 500 ticks: why\n'), 'the name differs');
  assert.ok(failure(['--late', '0'], 'why').includes('::map default, 1500 ticks: why\n'), 'the defaults differ');
});
