const test = require('node:test');
const assert = require('node:assert/strict');
const { parseArgs, parseNotice, table } = require('../tools/lab.cjs');

const lab = (average, change, extra = {}) => ({
  ticks: 20000,
  main: 100000,
  average,
  change,
  healthy: true,
  better: average > 100000,
  maps: [
    { map: 1, main: 100000, variant: average + 10, pass: true, raid: true },
    { map: 2, main: 100000, variant: average - 10, pass: true, raid: true },
  ],
  ...extra,
});

test('the issue number comes first, then the command', () => {
  assert.deepEqual(parseArgs(['37']), { issue: '37', command: 'show', wait: false });
  assert.deepEqual(parseArgs(['37', '--wait']), { issue: '37', command: 'show', wait: true });
  assert.deepEqual(parseArgs(['37', 'push', 'four-builders']), { issue: '37', command: 'push', name: 'four-builders' });
  assert.deepEqual(parseArgs(['37', 'clean']), { issue: '37', command: 'clean' });
});

test('bad arguments are errors, not guesses', () => {
  assert.throws(() => parseArgs([]), /issue number/);
  assert.throws(() => parseArgs(['push', 'a']), /issue number/);
  assert.throws(() => parseArgs(['37', 'push']), /variant name/);
  assert.throws(() => parseArgs(['37', 'push', 'Has/Slash']), /variant name/);
  assert.throws(() => parseArgs(['37', 'push', 'a', 'b']), /usage/);
  assert.throws(() => parseArgs(['37', 'measure']), /usage/);
});

test('the result is the JSON after LAB in the notice', () => {
  assert.deepEqual(parseNotice('map 1: main 1, variant 2\nLAB {"average":2}'), { average: 2 });
  assert.equal(parseNotice('no result here'), null);
  assert.equal(parseNotice('LAB {broken'), null);
  assert.equal(parseNotice(undefined), null);
});

test('variants are listed best first, unfinished ones below', () => {
  const out = table([
    { name: 'slow', state: 'done', lab: lab(90000, -10, { healthy: false }) },
    { name: 'pending', state: 'running' },
    { name: 'fast', state: 'done', lab: lab(120000, 20) },
  ]).split('\n');
  assert.match(out[0], /^variant\s+ticks\s+main\s+map 1\s+map 2\s+average\s+change\s+healthy\s+better$/);
  assert.match(out[1], /^fast\s+20,000\s+100,000\s+120,010\s+119,990\s+120,000\s+\+20%\s+yes\s+yes$/);
  assert.match(out[2], /^slow .* -10%\s+NO\s+no$/);
  assert.equal(out[3], 'pending: running');
});

test('a map where the simulator or the raid failed is marked', () => {
  const bad = lab(120000, 20);
  bad.maps[1].raid = false;
  const out = table([{ name: 'risky', state: 'done', lab: bad }]);
  assert.match(out, /119,990 !/);
  assert.match(out, /the simulator or the raid failed/);
});
