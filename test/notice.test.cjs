const test = require('node:test');
const assert = require('node:assert/strict');
const { notice } = require('../tools/notice.cjs');
const { report } = require('../sim/duel.cjs');

test('score lines go into one notice, other output does not', () => {
  const text = 'tick 250: {}\nbase RESULT {"rcl":2}\ntotal controller energy  1  2  1\nOK: no regression';
  assert.equal(notice('Scores', text), '::notice title=Scores::base RESULT {"rcl":2}%0Atotal controller energy  1  2  1%0AOK: no regression');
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
