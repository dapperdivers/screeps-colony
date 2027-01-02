const test = require('node:test');
const assert = require('node:assert/strict');
const { notice } = require('../tools/notice.cjs');
const { report } = require('../sim/duel.cjs');
const { random } = require('../sim/random.cjs');

test('score lines go into one notice, other output does not', () => {
  const text = 'tick 250: {}\nbase RESULT {"rcl":2}\ntotal controller energy  1  2  1\nOK: no regression';
  assert.equal(notice('Scores', text), '::notice title=Scores::base RESULT {"rcl":2}%0Atotal controller energy  1  2  1%0AOK: no regression');
});

test('the means of the live-like lines are let through', () => {
  const line = 'live-like gcl 3 at tick 4000: mean 15010; map 1 15005, map 2 15010, map 3 15015';
  assert.equal(notice('Scores', `map 1\n${line}`), `::notice title=Scores::${line}`);
});

test('the summary line of the benchmark is let through', () => {
  const line = 'benchmark seconds: 9999 summed over all runs, 4 at once; limit 3120, took 2700; never started: none; stopped: none';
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

// The bytes of the RESULT lines of the benchmark of 8dc4237, with those of `raider came:` before the RESULT of their run.
// Then what #317 changed: the poor line from level 4 is gone, the first live-like line and the deep one are trimmed and the one with two rooms
// has the levels of both homes, and four short ones came for maps 2 and 3. #321 dropped the lines of maps 2 and 3 from
// level 1, of the deep poor map 2, of the level 6 market and of level 5.
// #388 added the grown line with its first home at level 7 (1,160, and a limit of 3120).
// #325 added the live-like line without the made-up rooms (1,100) and `decayedAt` on the four lines with `spent` (90 each).
const raiders = (count) => Array(count).fill('raider');
const BENCH = [[856], [825], [882], [974], [884], [845], [853], [...raiders(7), 1659], [877], [590], [590], [591], [...raiders(7), 1086], [1389, 134], [1041], [944], [1044], [1030], [869], [1372], [1481], [928], [1255], [390], [390], [390], [390], [1100 + 4 * 90], [1160]];
const RAIDER = 'raider came: tick 5500, room W1N1, melee 1200/120/24, killed after 132 ticks, room closed 117 ticks, 1 of them after that';

test('the lines of the benchmark fit into ten notices in whatever order the runs end', () => {
  const next = random('309');
  const runs = BENCH.map((own, i) => own.map((bytes) => (bytes === 'raider' ? RAIDER : `RESULT {"n":${i},"x":"`.padEnd(bytes - 2, 'a') + '"}')));
  // These come when all runs have ended.
  const last = [
    'live-like gcl 3 at tick 4000 without the made-up rooms: mean 291234; map 1 291234, map 2 291234, map 3 291234',
    'live-like gcl 2 at tick 4000 without the made-up rooms: mean 291234; map 1 291234, map 2 291234, map 3 291234',
    'benchmark seconds: 10000 summed over all runs, 4 at once; limit 3120, took 2700; never started: none; stopped: none; sum: 4.7 times the long run',
  ];
  for (let k = 0; k < 2000; k++) {
    for (let i = runs.length - 1; i > 0; i--) {
      const j = Math.floor(next() * (i + 1));
      [runs[i], runs[j]] = [runs[j], runs[i]];
    }
    const lines = [...runs.flat(), ...last];
    const got = read(notice('Scores', lines.join('\n')));
    assert.ok(got.count <= 10, `${got.count} notices`);
    assert.ok(got.lines.length === lines.length && got.lines.every((line, i) => line === lines[i]), `order ${k}: ${got.lines.at(-1)}`);
  }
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

test('the lines of the daily benchmark and their mean fit into ten notices', () => {
  // The RESULT lines of the three maps as measured on a runner (#366), in bytes.
  const results = [1642, 1639, 1653].map((bytes, i) => `RESULT {"daily":true,"n":${i},"x":"`.padEnd(bytes - 2, 'a') + '"}');
  const lines = [
    ...results,
    'daily live-like gcl 3 detour at tick 40000: mean of 3 maps; controllerEnergy mean 2559010; map 1 2433721, map 2 2518012, map 3 2725298; per tick in the last 10000 mean 74.83; map 1 71.07, map 2 74.53, map 3 78.90',
    'benchmark seconds: 5918 summed over all runs, 4 at once; limit 2460, took 2073; never started: none; stopped: none; sum: no long run to compare with',
  ];
  const got = read(notice('Scores', lines.join('\n')));
  assert.ok(got.count <= 10 && got.sizes.every((size) => size <= 4000), String(got.sizes));
  assert.deepEqual(got.lines, lines);
});
