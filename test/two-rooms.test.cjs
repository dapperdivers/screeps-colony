// No other check before the upload plays two rooms for their CPU (#214). A file of its own, so that it runs beside the
// others and adds no time to theirs.
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { run: child } = require('./child.cjs');
const { annotation } = require('../tools/notice.cjs');

// The bucket of this run, not the simulator's own limit: 4,000 ticks show a gross mistake, which leaves it under 500,
// while `main` stays above 7,000. They don't show a slow drain.
const MIN_BUCKET = 5000;

// It runs in CI only, because it is far slower in a knight's sandbox.
const SKIP = process.env.CI ? false : 'runs in CI';
test('a colony with two rooms keeps its CPU bucket', { skip: SKIP }, async () => {
  const args = [path.join(__dirname, '..', 'sim', 'run.cjs'), '4000', '--map', '1', '--wide', '--level', '4', '--gcl', '2'];
  const { err, stdout, stderr } = await child(args, { maxBuffer: 64 * 1024 * 1024, timeout: 600000 });
  const line = stdout.split('\n').find((l) => l.startsWith('RESULT '));
  // Before any assertion: knights can't read job logs.
  console.log(`\n${annotation('two-rooms', line || `did not finish: ${stderr.slice(-500)}`)}`);
  assert.ok(line, stderr.slice(-500));
  const { bucketMin, roomsAt = {} } = JSON.parse(line.slice('RESULT '.length));
  assert.ok(bucketMin >= MIN_BUCKET, `bucketMin ${bucketMin} is below ${MIN_BUCKET}\n${line}`);
  assert.ok(!err, line);
  assert.ok(Object.keys(roomsAt).length, `no second room was claimed\n${line}`);
});
