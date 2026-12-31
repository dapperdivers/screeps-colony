const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { runScript } = require('./child.cjs');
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
  const result = JSON.stringify(found.map((c) => [c.room, c.name, c.x, c.y]));
  require('fs').writeFileSync(process.env.SIM_RESULT, result);
  stopColony(server);
  out.write(result, () => process.exit(0));
})().catch((e) => { process.stderr.write(e.stack); process.exit(1); });
`;
const root = path.join(__dirname, '..');

// What a script printed. It fails as the script does.
async function printed(args, env) {
  const { err, stdout, stderr } = await runScript(args, { cwd: root, env });
  if (err) throw new Error(stderr || err.message);
  return JSON.parse(stdout);
}
const invaders = (harvested, ticks, room = 'W0N1', reserved = [], env) => printed(['-e', SCRIPT, path.join(root, 'sim', 'world.cjs'), String(harvested), String(ticks), path.join(root, 'src'), room, ...reserved], env);

test('invaders come once 100,000 energy was harvested in a room, and the same ones every time', async () => {
  assert.deepEqual(await invaders(40000, 100), []);
  assert.deepEqual(await invaders(60000, 99), []); // two sources
  const first = await invaders(60000, 100);
  assert.ok(first.length >= 1);
  assert.ok(first.every(([room, name]) => room === 'W0N1' && name.startsWith('invader_')));
  assert.deepEqual(await invaders(60000, 100), first);
});

test('they come to every neighbor room too, through the exit that leads away from home', async () => {
  const neighbors = Object.keys(generateMap('1').rooms).filter((name) => ['W0N2', 'E0N1', 'W0N0', 'W1N1'].includes(name));
  assert.ok(neighbors.length >= 2);
  for (const name of neighbors) {
    const first = await invaders(100001, 100, name);
    assert.ok(first.length >= 1, name);
    assert.ok(first.every(([room]) => room === name));
    assert.deepEqual(await invaders(100001, 100, name), first);
  }
});

// The neighbor in front is reserved too, so the only way in is the exit to the empty room farther out. It is on the side
// of the room that faces away from home.
test('on a wide map they come to a reserved room behind a reserved neighbor', async () => {
  const away = { W0N3: (x, y) => y === 0, E1N1: (x) => x === 49, W0S0: (x, y) => y === 49, W2N1: (x) => x === 0 };
  const front = { W0N3: 'W0N2', E1N1: 'E0N1', W0S0: 'W0N0', W2N1: 'W1N1' };
  const behind = Object.keys(generateMap('1').rooms).filter((name) => away[name]);
  assert.ok(behind.length >= 2);
  for (const name of behind) {
    const found = await invaders(100001, 100, name, [name, front[name]]);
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
  const result = JSON.stringify({ seen, result: cores.result() });
  require('fs').writeFileSync(process.env.SIM_RESULT, result);
  stopColony(server);
  out.write(result, () => process.exit(0));
})().catch((e) => { process.stderr.write(e.stack); process.exit(1); });
`;

test('invader cores take one neighbor after the other, each only once, and are counted', async () => {
  const sim = (name) => path.join(root, 'sim', name);
  const { seen, result } = await printed(['-e', CORES, sim('world.cjs'), sim('invaders.cjs'), sim('map.cjs'), path.join(root, 'src')]);
  const [none, [first], gone, [second, ...more]] = seen;
  assert.deepEqual([none, gone, more], [[], [], []]);
  assert.ok(first[0] < second[0], 'in the order of their names');
  assert.deepEqual([first[3], second[3]], [100000, 100000]);
  const controller = generateMap('1').rooms[first[0]].objects.find((o) => o.type === 'controller');
  assert.ok(Math.max(Math.abs(first[1] - controller.x), Math.abs(first[2] - controller.y)) <= 5);
  assert.equal(result.coresKilled, 1);
});

// Loaded before SCRIPT: it dies from SIGSEGV `when` the result file is written, `before` it, or `after` it the first time
// only. `times` says how often the script was played.
function crashing(t, when) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'invaders-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const preload = path.join(dir, 'crash.cjs');
  const count = path.join(dir, 'count');
  fs.writeFileSync(preload, `
const fs = require('fs');
const write = fs.writeFileSync;
fs.appendFileSync(${JSON.stringify(count)}, '.');
const first = fs.readFileSync(${JSON.stringify(count)}, 'utf8').length === 1;
// The signal may take a moment to arrive.
const die = () => { process.kill(process.pid, 'SIGSEGV'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10000); };
fs.writeFileSync = (file, ...rest) => {
  if (file !== process.env.SIM_RESULT) return write(file, ...rest);
  if (${JSON.stringify(when)} === 'before') die();
  write(file, ...rest);
  if (first) die();
};`);
  return { env: { ...process.env, NODE_OPTIONS: `--require ${JSON.stringify(preload)}` }, times: () => fs.readFileSync(count, 'utf8').length };
}

test('an invader script that dies from SIGSEGV after its result is played once more', async (t) => {
  const said = t.mock.method(console, 'log', () => {});
  const { env, times } = crashing(t, 'after');
  assert.ok((await invaders(60000, 100, 'W0N1', [], env)).length >= 1);
  assert.equal(times(), 2);
  assert.equal(said.mock.calls.length, 1);
});

test('an invader script that dies from SIGSEGV before its result fails', async (t) => {
  const { env, times } = crashing(t, 'before');
  await assert.rejects(invaders(60000, 100, 'W0N1', [], env), { message: /^died from SIGSEGV before the result was written/ });
  assert.equal(times(), 1);
});
