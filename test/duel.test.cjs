const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { run } = require('./child.cjs');
const { generateArena } = require('../sim/map.cjs');
const { control, parse, report, winner } = require('../sim/duel.cjs');
const { notice } = require('../tools/notice.cjs');

const DUEL = path.join(__dirname, '..', 'sim', 'duel.cjs');
const IDLE = 'module.exports.loop = () => {};';
// Sends small attackers at the other side's spawn.
const RUSH = `module.exports.loop = () => {
  const spawn = Object.values(Game.spawns)[0];
  if (spawn && !spawn.spawning) spawn.spawnCreep(['attack', 'attack', 'move', 'move'], 'a' + Game.time);
  for (const creep of Object.values(Game.creeps)) {
    const target = creep.pos.findClosestByRange(FIND_HOSTILE_SPAWNS);
    if (!target) creep.moveTo(new RoomPosition(25, 25, 'W0N1'));
    else if (creep.attack(target) !== OK) creep.moveTo(target);
  }
};`;

async function play(t, codes, ticks, safe) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'duel-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dirs = codes.map((code, i) => {
    const d = path.join(dir, String(i));
    fs.mkdirSync(d);
    fs.writeFileSync(path.join(d, 'main.js'), code);
    return d;
  });
  const out = path.join(dir, 'out.json');
  const { err, stderr } = await run([DUEL, '--play', ...dirs, String(ticks), '1', String(safe), out], { result: out });
  if (err) throw new Error(stderr || err.message);
  return JSON.parse(fs.readFileSync(out, 'utf8')).sides;
}

test('one side can destroy the other, but not while safe mode lasts', async (t) => {
  const [open, safe] = await Promise.all([play(t, [RUSH, IDLE], 750, 0), play(t, [RUSH, IDLE], 750, 20000)]);
  assert.equal(open[1].spawns, 0);
  assert.ok(open[1].spawnLostAt > 0);
  assert.ok(open[0].damage >= 5000, `only ${open[0].damage} damage`);
  assert.equal(open[0].spawns, 1);
  assert.equal(safe[1].spawns, 1);
  assert.equal(safe[0].damage, 0);
});

test('in every arena the two homes mirror each other and all exits line up', () => {
  for (let seed = 1; seed <= 30; seed++) {
    const { homes, rooms } = generateArena(String(seed));
    const open = (room, x, y) => rooms[room].terrain[y * 50 + x] !== '1';
    assert.deepEqual(homes.map((h) => h.room), ['W2N1', 'W0N1']);
    assert.equal(homes[0].spawn.x, 49 - homes[1].spawn.x);
    assert.equal(homes[0].spawn.y, homes[1].spawn.y);
    for (const [a, b] of [['W2N1', 'W1N1'], ['W1N1', 'W0N1'], ['W2N2', 'W1N2'], ['W1N2', 'W0N2']]) {
      const sides = [49, 0].map((x, i) => Array.from({ length: 50 }, (_, y) => open([a, b][i], x, y)));
      assert.deepEqual(sides[0], sides[1], `seed ${seed}: ${a} to ${b}`);
      assert.ok(sides[0].includes(true));
    }
    for (const x of ['W2', 'W1', 'W0']) {
      const [upper, lower] = [[`${x}N2`, 49], [`${x}N1`, 0]].map(([room, y]) => Array.from({ length: 50 }, (_, i) => open(room, i, y)));
      assert.deepEqual(upper, lower, `seed ${seed}: ${x}`);
      assert.ok(upper.includes(true));
    }
    for (const [name, { objects }] of Object.entries(rooms)) {
      assert.deepEqual(['controller', 'mineral', 'spawn'].map((type) => objects.filter((o) => o.type === type).length), [1, 1, 0], name);
    }
  }
});

test('a side that lost its spawn loses the duel, whatever it scored', () => {
  assert.equal(winner({ spawns: 0, energy: 900 }, { spawns: 1, energy: 5 }), 'theirs');
  assert.equal(winner({ spawns: 1, energy: 900 }, { spawns: 1, energy: 5 }), 'ours');
  assert.equal(winner({ spawns: 0, energy: 5 }, { spawns: 0, energy: 5 }), null);
});

test('safe mode lasts 20,000 ticks unless --safe says otherwise', () => {
  assert.equal(parse(['hivemind']).safe, 20000);
  assert.deepEqual(parse(['--safe', '0', 'hivemind', '--map', '2']), { bot: 'hivemind', ticks: 1500, map: '2', jsonOut: null, safe: 0 });
  assert.throws(() => parse(['hivemind', '--safe']), /--safe/);
  assert.throws(() => parse(['hivemind', '--safe', '-1']), /--safe/);
});

test('the report says when each side had what, how long our rooms were closed and who has each room', () => {
  const history = [{ tick: 4750, energy: 1 }, { tick: 5000, energy: 12345 }];
  const side = { energy: 1, rooms: 1, rcl: 1, spawns: 1, spawnLostAt: null, creeps: 1, lost: 0, damage: 0, cpuMax: 1, errors: 0, errorKinds: [], history };
  const rooms = control(
    [
      { room: 'W2N1', reservation: { user: 'b', endTime: 101 } },
      { room: 'W1N1', user: 'a', level: 3 },
      { room: 'W3N1' },
      { room: 'W4N1', reservation: { user: '2', endTime: 5000 } },
      { room: 'W5N1', reservation: { user: 'b', endTime: 100 } }, // run out
    ],
    ['a', 'b'],
    100,
  );
  const lines = report('hivemind', { ticks: 5000, seed: '1', safe: 0, closedTicks: 1500, closedBy: { invaders: 100, hurt: 400, unhurt: 1000 }, control: rooms, sides: [side, side] });
  const text = lines.join('\n');
  assert.match(text, /^tick 5000 energy +12,345 +12,345$/m);
  assert.doesNotMatch(text, /tick 4750/);
  assert.match(text, /^neighbor ticks closed, a player who did not +- +1,000$/m);
  assert.match(text, /^neighbor ticks closed +- +1,500$/m);
  assert.deepEqual(lines.filter((l) => l.startsWith('room ')), [
    'room W1N1 at the end: owned by our colony',
    'room W2N1 at the end: reserved by hivemind',
    'room W3N1 at the end: reserved by nobody',
    'room W4N1 at the end: reserved by invaders',
    'room W5N1 at the end: reserved by nobody',
  ]);
  const published = notice('Duel', text);
  for (const line of lines.filter((l) => /^(tick|neighbor|room) /.test(l))) assert.ok(published.includes(line), line);
});
