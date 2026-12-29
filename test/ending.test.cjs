const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { run } = require('./child.cjs');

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
