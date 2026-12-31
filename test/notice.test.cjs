const test = require('node:test');
const assert = require('node:assert/strict');
const { notice } = require('../tools/notice.cjs');
const { report } = require('../sim/duel.cjs');

test('score lines go into one notice, other output does not', () => {
  const text = 'tick 250: {}\nbase RESULT {"rcl":2}\ntotal controller energy  1  2  1\nOK: no regression';
  assert.equal(notice('Scores', text), '::notice title=Scores::base RESULT {"rcl":2}%0Atotal controller energy  1  2  1%0AOK: no regression');
});

test('the summary line of the benchmark is let through', () => {
  const line = 'benchmark seconds: 9999 summed over all runs, 4 at once; limit 3000, took 2700; never started: none; stopped: none';
  assert.equal(notice('Scores', `map 1\n${line}`), `::notice title=Scores::${line}`);
});

test('the rows of compare about mining, the mineral, cores and invaders are let through', () => {
  const rows = ['mined at home', 'mined away', 'ticks not reserved', 'no miner: closed', 'no miner: not reserved', 'no miner: on its way', 'no miner: none ordered', 'mineral sold', 'credits', 'cores destroyed', 'neighbor ticks held by invaders'];
  const lines = rows.map((label) => `${label}  1  2  +1`);
  assert.equal(notice('Scores', lines.join('\n')), `::notice title=Scores::${lines.join('%0A')}`);
});

test('a run without scores says so', () => {
  assert.match(notice('Scores', 'npm error'), /No scores/);
});

test('each map heading is kept before its own table', () => {
  const lines = [
    'each side ran for 20000 ticks on the default room',
    'level (rcl)  4  4  0',
    'each side ran for 20000 ticks on map 1',
    'level (rcl)  3  3  0',
  ];
  assert.equal(notice('Scores', lines.join('\n')), `::notice title=Scores::${lines.join('%0A')}`);
});

test('nothing in the table of a duel is dropped', () => {
  const side = { energy: 1, rooms: 1, rcl: 1, spawns: 1, spawnLostAt: 250, creeps: 1, lost: 1, damage: 1, cpuMax: 1, errors: 0, errorKinds: [] };
  const lines = report('hivemind', { ticks: 500, seed: '1', safe: 0, sides: [side, side] });
  const [, , ...table] = lines.filter(Boolean);
  for (const line of [lines[0], ...table]) assert.ok(notice('Duel', lines.join('\n')).includes(line), line);
});

// The lines that arrive, and the size of each notice.
const PREFIX = '::notice title=Scores::';
function read(output) {
  const notices = output.split('\n');
  assert.ok(notices.every((n) => n.startsWith(PREFIX)));
  return {
    count: notices.length,
    sizes: notices.map((n) => Buffer.byteLength(n)),
    lines: notices.flatMap((n) => n.slice(PREFIX.length).split('%0A')),
  };
}
// A RESULT line of 400 bytes, some of them two to a character.
const long = (i) => {
  const start = `RESULT {"n":${i},"x":"${'é'.repeat(20)}`;
  return `${start}${'a'.repeat(400 - Buffer.byteLength(start) - 2)}"}`;
};

test('long output is split at line ends into notices that fit', () => {
  const lines = Array.from({ length: 20 }, (_, i) => long(i));
  assert.ok(lines.every((l) => Buffer.byteLength(l) === 400));
  const got = read(notice('Scores', lines.join('\n')));
  assert.ok(got.count > 1);
  assert.ok(got.sizes.every((size) => size <= 4000), String(got.sizes));
  assert.deepEqual(got.lines, lines);
});

test('there are at most 10 notices, and the last one says how many lines are missing', () => {
  const lines = Array.from({ length: 200 }, (_, i) => long(i));
  const got = read(notice('Scores', lines.join('\n')));
  assert.equal(got.count, 10);
  assert.ok(got.sizes.every((size) => size <= 4000), String(got.sizes));
  const note = got.lines.pop();
  assert.deepEqual(got.lines, lines.slice(0, got.lines.length));
  assert.equal(note, `${200 - got.lines.length} more lines are missing: GitHub shows only 10 notices.`);
});

test('a line too long for a notice is cut, and the others arrive', () => {
  const got = read(notice('Scores', [long(1), `RESULT ${'é'.repeat(5000)}`, long(2)].join('\n')));
  assert.ok(got.sizes.every((size) => size <= 4000), String(got.sizes));
  assert.equal(got.lines.length, 3);
  assert.ok(got.lines[1].startsWith('RESULT é'));
  assert.deepEqual([got.lines[0], got.lines[2]], [long(1), long(2)]);
});

test('the rows about the spawn are published', () => {
  const lines = ['spawn busy                        0.76           0.8          0.04', 'remote hauler parts                  -          0.36             -'];
  assert.equal(notice('Scores', lines.join('\n')), `::notice title=Scores::${lines.join('%0A')}`);
});
