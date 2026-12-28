const test = require('node:test');
const assert = require('node:assert/strict');
const { run } = require('./child.cjs');

test('a child that is killed fails with a message that says so, and the end of its stderr', async () => {
  const hang = "process.stderr.write('last words\\n'); setInterval(() => {}, 1000);";
  await assert.rejects(run(['-e', hang], { timeout: 2000 }), { message: 'killed after 2 seconds\nlast words' });
});

test('a child that fails by itself resolves with its exit code', async () => {
  const { err, stdout } = await run(['-e', "console.log('out'); process.exit(3);"]);
  assert.equal(err.code, 3);
  assert.equal(stdout, 'out\n');
});
