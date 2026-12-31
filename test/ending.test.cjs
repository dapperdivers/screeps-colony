const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { run } = require('./child.cjs');
const { main: versus } = require('../sim/versus.cjs');

const SIM = path.join(__dirname, '..', 'sim');

// The child writes its result, or not, and dies from a signal, as the engine sometimes does in its shutdown.
for (const [written, when] of [
  ['{"sides":[]}', 'after the result was written, so in the shutdown'],
  ['{"sides":', 'before the result was written'],
  [null, 'before the result was written'],
]) {
  test(`a child that dies from a signal ${written === null ? 'without a result' : `with ${written}`} says when`, async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ending-test-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const out = path.join(dir, 'out.json');
    const preload = path.join(dir, 'crash.cjs');
    const write = written === null ? '' : `require('fs').writeFileSync(${JSON.stringify(out)}, ${JSON.stringify(written)});`;
    fs.writeFileSync(preload, `${write}process.kill(process.pid, 'SIGSEGV');`);
    const env = { ...process.env, NODE_OPTIONS: `--require ${JSON.stringify(preload)}` };
    await assert.rejects(run(['-e', ''], { env, result: out }), { message: `died from SIGSEGV ${when}` });
  });
}

// The bot isn't downloaded. The process that plays writes its result, or not, and dies.
const PRELOAD = (written) => `
const { basename } = require('path');
const [, file = '', first] = process.argv;
if (basename(file) === 'score.cjs' || first === '--play') {
  ${written === null ? '' : `require('fs').writeFileSync(process.argv.at(-1), ${JSON.stringify(written)});`}
  process.kill(process.pid, 'SIGSEGV');
} else if (basename(file) === 'duel.cjs') require(${JSON.stringify(path.join(SIM, 'versus.cjs'))}).download = async () => 'bot';
`;

for (const [written, when] of [['{}', 'after the result was written, so in the shutdown'], [null, 'before the result was written']]) {
  const options = (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ending-test-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const preload = path.join(dir, 'crash.cjs');
    fs.writeFileSync(preload, PRELOAD(written));
    return `--require ${JSON.stringify(preload)}`;
  };

  test(`a duel that dies ${when} says so and fails`, async (t) => {
    const env = { ...process.env, NODE_OPTIONS: options(t) };
    const { err, stderr } = await run([path.join(SIM, 'duel.cjs'), 'hivemind', '--ticks', '100'], { env });
    assert.equal(err && err.code, 1);
    assert.ok(stderr.includes(`the duel did not finish: died from SIGSEGV ${when}`), stderr);
  });

  if (written !== null) continue; // a score run with its result counts: test/versus.test.cjs
  test(`a score run that dies ${when} says so and fails`, async (t) => {
    const error = t.mock.method(console, 'error', () => {});
    const before = process.env.NODE_OPTIONS;
    t.after(() => { if (before === undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS = before; });
    process.env.NODE_OPTIONS = options(t);
    assert.equal(await versus(['hivemind', '--ticks', '100'], { fetchBot: async () => 'bot' }), 1);
    const said = error.mock.calls.map((c) => c.arguments[0]).join('\n');
    assert.ok(said.includes(`our colony did not finish: died from SIGSEGV ${when}`), said);
  });
}
