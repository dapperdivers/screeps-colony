const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { execFileSync } = require('child_process');
const { generateMap } = require('../sim/map.cjs');

// One server per process, so this runs in a process of its own. It pretends that `harvested` energy was mined at each
// source of a room and prints the invaders that stand in the world after `ticks`. The colony holds the `reserved` rooms, and the
// map is wide when there are any.
const SCRIPT = `
const { startColony, stopColony } = require(process.argv[1]);
const [harvested, ticks] = process.argv.slice(2).map(Number);
const out = process.stdout;
(async () => {
  const { server, bot } = await startColony({ src: process.argv[4], seed: '1', wide: process.argv.length > 6 });
  const { db } = server.common.storage;
  for (const room of process.argv.slice(6)) {
    await db['rooms.objects'].update({ room, type: 'controller' }, { $set: { reservation: { user: bot.id, endTime: 5000 } } });
  }
  await db['rooms.objects'].update({ room: process.argv[5], type: 'source' }, { $set: { invaderHarvested: harvested } });
  for (let i = 0; i < ticks; i++) await server.tick();
  const found = await db['rooms.objects'].find({ type: 'creep', user: '2' });
  stopColony(server);
  out.write(JSON.stringify(found.map((c) => [c.room, c.name, c.x, c.y])), () => process.exit(0));
})().catch((e) => { process.stderr.write(e.stack); process.exit(1); });
`;
const root = path.join(__dirname, '..');
const invaders = (harvested, ticks, room = 'W0N1', reserved = []) => JSON.parse(execFileSync(process.execPath, ['-e', SCRIPT, path.join(root, 'sim', 'world.cjs'), String(harvested), String(ticks), path.join(root, 'src'), room, ...reserved], { encoding: 'utf8', cwd: root }));

test('invaders come once 100,000 energy was harvested in a room, and the same ones every time', () => {
  assert.deepEqual(invaders(40000, 100), []);
  assert.deepEqual(invaders(60000, 99), []); // two sources
  const first = invaders(60000, 100);
  assert.ok(first.length >= 1);
  assert.ok(first.every(([room, name]) => room === 'W0N1' && name.startsWith('invader_')));
  assert.deepEqual(invaders(60000, 100), first);
});

test('they come to every neighbor room too, through the exit that leads away from home', () => {
  const neighbors = Object.keys(generateMap('1').rooms).filter((name) => ['W0N2', 'E0N1', 'W0N0', 'W1N1'].includes(name));
  assert.ok(neighbors.length >= 2);
  for (const name of neighbors) {
    const first = invaders(100001, 100, name);
    assert.ok(first.length >= 1, name);
    assert.ok(first.every(([room]) => room === name));
    assert.deepEqual(invaders(100001, 100, name), first);
  }
});

// The neighbor in front is reserved too, so the only way in is the exit to the empty room farther out. It is on the side
// of the room that faces away from home.
test('on a wide map they come to a reserved room behind a reserved neighbor', () => {
  const away = { W0N3: (x, y) => y === 0, E1N1: (x) => x === 49, W0S0: (x, y) => y === 49, W2N1: (x) => x === 0 };
  const front = { W0N3: 'W0N2', E1N1: 'E0N1', W0S0: 'W0N0', W2N1: 'W1N1' };
  const behind = Object.keys(generateMap('1').rooms).filter((name) => away[name]);
  assert.ok(behind.length >= 2);
  for (const name of behind) {
    const found = invaders(100001, 100, name, [name, front[name]]);
    assert.ok(found.length >= 1, name);
    assert.ok(found.every(([room, , x, y]) => room === name && away[name](x, y)), JSON.stringify(found));
  }
});

const CORES = `
const { startColony, stopColony } = require(process.argv[1]);
const { CORE_EVERY, addCores } = require(process.argv[2]);
const { neighborsOf } = require(process.argv[3]);
const out = process.stdout;
(async () => {
  const { server, bot, rooms } = await startColony({ src: process.argv[4], seed: '1' });
  const { db } = server.common.storage;
  const cores = await addCores(server, '1', neighborsOf(rooms), 5);
  const seen = [];
  const all = () => db['rooms.objects'].find({ type: 'invaderCore', level: 0 });
  const until = async (tick, from) => { for (let i = from; i <= tick; i++) await server.tick(); seen.push((await all()).map((c) => [c.room, c.x, c.y, c.hits])); };
  await until(4, 1);
  await until(5, 5);
  await db['rooms.objects'].removeWhere({ type: 'invaderCore', level: 0 });
  await until(4 + CORE_EVERY, 6);
  await until(5 + CORE_EVERY, 5 + CORE_EVERY);
  const result = cores.result();
  stopColony(server);
  out.write(JSON.stringify({ seen, result }), () => process.exit(0));
})().catch((e) => { process.stderr.write(e.stack); process.exit(1); });
`;

test('invader cores take one neighbor after the other, each only once, and are counted', () => {
  const sim = (name) => path.join(root, 'sim', name);
  const { seen, result } = JSON.parse(execFileSync(process.execPath, ['-e', CORES, sim('world.cjs'), sim('invaders.cjs'), sim('map.cjs'), path.join(root, 'src')], { encoding: 'utf8', cwd: root }));
  const [none, [first], gone, [second, ...more]] = seen;
  assert.deepEqual([none, gone, more], [[], [], []]);
  assert.ok(first[0] < second[0], 'in the order of their names');
  assert.deepEqual([first[3], second[3]], [100000, 100000]);
  const controller = generateMap('1').rooms[first[0]].objects.find((o) => o.type === 'controller');
  assert.ok(Math.max(Math.abs(first[1] - controller.x), Math.abs(first[2] - controller.y)) <= 5);
  assert.equal(result.coresKilled, 1);
});
