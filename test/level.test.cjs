const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { run: child, runScript } = require('./child.cjs');
const C = require('@screeps/common/lib/constants');
const { STORAGE_START, fillStock, finish, isOwn, parseLevel, parseStock, standing, wantStock } = require('../sim/level.cjs');

// The engine asks for its driver by this name. The server sets it when it starts, and there is none here.
process.env.DRIVER_MODULE = '@screeps/driver';

const BAD = [undefined, '', '0', '1', '9', '5.5', '-5', '10', 'five', '--map'];
const controller = (level) => ({ _id: 'c', type: 'controller', user: 'us', level, x: 40, y: 40 });
const site = (structureType, x = 10) => ({ _id: `site-${x}`, type: 'constructionSite', structureType, user: 'us', room: 'W0N1', x, y: 10, progress: 0, progressTotal: 5000, name: 'Spawn2' });
const room = (level, ...objects) => ({ objects: [controller(level), ...objects], terrain: '0'.repeat(2500), gameTime: 100 });
const node = async (...args) => {
  const { err, stdout, stderr } = await child(args, { cwd: path.join(__dirname, '..'), maxBuffer: 64 * 1024 * 1024 });
  return { code: err ? err.code : 0, stdout, stderr };
};
const run = (script, ...args) => node(path.join('sim', script), ...args);

test('--level takes whole numbers from 2 to 8 only', () => {
  assert.deepEqual(['2', '5', '8'].map(parseLevel), [2, 5, 8]);
  for (const bad of BAD) assert.throws(() => parseLevel(bad), /--level needs a whole number from 2 to 8/, String(bad));
});

test('a bad level, or a level with a scenario, exits 2 with a message and runs nothing', async () => {
  const cases = [
    ...['run.cjs', 'compare.cjs', 'inspect.cjs'].flatMap((script) => [[script, '--level', '9'], [script, '--level']]),
    ['run.cjs', '2000', '--level', '5', '--scenario', 'raid'],
  ];
  const results = await Promise.all(cases.map((args) => run(...args)));
  for (const [i, { code, stdout, stderr }] of results.entries()) {
    assert.equal(code, 2, cases[i].join(' '));
    assert.match(stderr, /--level/);
    assert.doesNotMatch(stdout, /RESULT/);
  }
});

test('every type of building can be finished', () => {
  for (const type of Object.keys(C.CONTROLLER_STRUCTURES)) {
    const s = site(type);
    const built = finish(s, room(8, s));
    assert.deepEqual([built.type, built.x, built.y, built.room], [type, 10, 10, 'W0N1']);
    // A type that the engine does not know would stand without hits.
    assert.ok(built.hits > 0, type);
  }
});

test('spawns, extensions and towers start full, a storage with a reserve, the rest empty', () => {
  const energy = (type, level) => finish(site(type), room(level, site(type))).store.energy;
  assert.deepEqual([4, 7, 8].map((level) => energy('extension', level)), [50, 100, 200]);
  assert.deepEqual(['spawn', 'tower', 'storage', 'terminal', 'link', 'container'].map((type) => energy(type, 8)), [300, 1000, STORAGE_START, 0, 0, 0]);
});

test('a creep on the tile holds up a building it could not stand in, but not a road', () => {
  const creep = { _id: 'a', type: 'creep', user: 'us', x: 10, y: 10 };
  for (const [type, stands] of [['extension', false], ['container', true], ['road', true]]) {
    assert.equal(finish(site(type), room(5, creep, site(type))) !== null, stands, type);
  }
});

test('the result counts buildings by type and the energy in storage', () => {
  const objects = [controller(5), site('extension'), { type: 'creep' }, { type: 'extension' }, { type: 'extension' }, { type: 'spawn' }];
  assert.deepEqual(standing(objects), { storage: 0, buildings: { spawn: 1, extension: 2 } });
  const storage = { type: 'storage', store: { energy: 700 } };
  assert.deepEqual(standing([...objects, storage]), { storage: 700, buildings: { spawn: 1, extension: 2, storage: 1 } });
});

test('--stock takes a compound for upgraders, from level 6 on, and exits 2 on anything else', async () => {
  assert.deepEqual(['GH', 'GH2O', 'XGH2O'].map((type) => parseStock(type, 6)), ['GH', 'GH2O', 'XGH2O']);
  for (const [type, level] of [['KH', 6], ['energy', 6], [undefined, 6], ['GH', 5], ['GH', null]]) assert.throws(() => parseStock(type, level), /--stock/);
  const cases = ['run.cjs', 'inspect.cjs', 'compare.cjs'].flatMap((script) => [[script, '--level', '6', '--stock', 'KH'], [script, '--stock', 'GH']]);
  const results = await Promise.all(cases.map((args) => run(...args)));
  for (const [i, { code, stdout, stderr }] of results.entries()) {
    assert.equal(code, 2, cases[i].join(' '));
    assert.match(stderr, /--stock/);
    assert.doesNotMatch(stdout, /RESULT/);
  }
});

test('a stock tells the colony to build, fills the terminal, and fails only our own code without one', async () => {
  const updates = [];
  const kept = {};
  const env = { keys: { MEMORY: 'memory:' }, get: async (k) => kept[k], set: async (k, v) => { kept[k] = v; } };
  const server = (objects) => ({
    world: { gameTime: Promise.resolve(1), roomObjects: async () => objects },
    common: { storage: { env, db: { 'rooms.objects': { update: async (_, change) => updates.push(change.$set.store) } } } },
  });
  await wantStock(server([]), { id: 'us' }, 'W0N1', 'GH');
  assert.deepEqual(JSON.parse(kept['memory:us']).market.W0N1, { next: 1502, compound: 'GH', build: true, mine: false, yes: 0 });
  const terminal = { _id: 't', type: 'terminal', store: { energy: 0 } };
  await fillStock(server([terminal, { type: 'lab' }]), 'W0N1', 'GH', 5000, true);
  assert.deepEqual(updates, [{ energy: 0, GH: 7500 }]);
  await assert.rejects(fillStock(server([terminal]), 'W0N1', 'GH', 5000, true), /no lab/);
  await assert.rejects(fillStock(server([]), 'W0N1', 'GH', 5000, true), /no terminal/);
  await fillStock(server([]), 'W0N1', 'GH', 5000, false);
  assert.equal(updates.length, 1);
  assert.deepEqual([isOwn('src'), isOwn('/tmp/base/src')], [true, false]);
});

// Plays a short warm-up, too short for the controller to gain energy. It has its own process, because a server keeps the
// one it is in alive.
const SHORT = `
const { log } = console; // the server replaces it
const { setLevel, standing, warmUp } = require('./sim/level.cjs');
const { ROOM, startColony } = require('./sim/world.cjs');
(async () => {
  const { server, errors } = await startColony({ src: 'src', seed: '1', prepare: (world) => setLevel(world, ROOM, 8) });
  await warmUp(server, ROOM, 8, 160);
  const objects = await server.world.roomObjects(ROOM);
  const { level, progress } = objects.find((o) => o.type === 'controller');
  const result = JSON.stringify({ errors, level, progress, buildings: standing(objects).buildings });
  require('fs').writeFileSync(process.env.SIM_RESULT, result);
  log(result);
  process.exit(0);
})();`;

test('after the warm-up the level is right, and what the planner places at that level stands', async () => {
  const { stdout, stderr } = await runScript(['-e', SHORT], { cwd: path.join(__dirname, '..') });
  assert.equal(stderr, '');
  const { errors, level, progress, buildings } = JSON.parse(stdout);
  assert.deepEqual([errors, level, progress], [[], 8, 0]);
  assert.equal(buildings.tower, C.CONTROLLER_STRUCTURES.tower[8]);
  assert.ok(buildings.extension > C.CONTROLLER_STRUCTURES.extension[7], JSON.stringify(buildings));
});

// The whole warm-up takes minutes in a knight's sandbox, so this one runs in CI only.
test('runs from levels 5 and 8 pass, and count energy where progress stays 0', { skip: process.env.CI ? false : 'runs in CI' }, async () => {
  const runs = await Promise.all(['5', '8'].map((level) => run('run.cjs', '100', '--level', level, '--map', '1')));
  const [five, eight] = runs.map(({ stdout }) => JSON.parse(stdout.split('\n').find((l) => l.startsWith('RESULT ')).slice('RESULT '.length)));
  assert.deepEqual([five.level, five.rcl, five.ticks, five.pass], [5, 5, 100, true]);
  // The colony writes its progress before it acts, so it misses the last tick.
  assert.ok(five.progress > 0 && five.progress <= five.controllerPerTick * 100, JSON.stringify(five));
  assert.deepEqual([eight.level, eight.rcl, eight.progress, eight.pass], [8, 8, 0, true]);
  assert.ok(eight.controllerPerTick > 0);
  for (const r of [five, eight]) assert.ok(Number.isFinite(r.storageStart) && r.decayPerTick > 0, JSON.stringify(r));
});

test('--late takes 0 to 30, and no scenario', async () => {
  const cases = [[['--late'], /from 0 to 30/], [['--late', '31'], /from 0 to 30/], [['--late', '-1'], /from 0 to 30/], [['--late', 'x'], /from 0 to 30/], [['--late', '3', '--scenario', 'raid'], /cannot be combined/]];
  const results = await Promise.all(cases.map(([args]) => run('run.cjs', '2000', ...args)));
  for (const [i, { code, stderr }] of results.entries()) {
    assert.equal(code, 2, cases[i][0].join(' '));
    assert.match(stderr, cases[i][1]);
  }
});

test('a late bot keeps its own main, and calls it only after those ticks', () => {
  const { lateModules } = require('../sim/world.cjs');
  const modules = { main: 'the colony', roles: 'roles' };
  assert.equal(lateModules(modules, 0), modules);
  const late = lateModules(modules, 3);
  assert.equal(late.late_main, 'the colony');
  let calls = 0;
  const module = { exports: {} };
  const Game = { time: 0 };
  new Function('require', 'module', 'Game', late.main)(() => ({ loop: () => calls++ }), module, Game);
  for (Game.time = 1; Game.time <= 5; Game.time++) module.exports.loop();
  assert.equal(calls, 2);
});
