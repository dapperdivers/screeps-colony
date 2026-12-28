const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const C = require('@screeps/common/lib/constants');
const { STORAGE_START, finish, parseLevel, standing } = require('../sim/level.cjs');

// The engine asks for its driver by this name. The server sets it when it starts, and there is none here.
process.env.DRIVER_MODULE = '@screeps/driver';

const BAD = [undefined, '', '0', '1', '9', '5.5', '-5', '10', 'five', '--map'];
const controller = (level) => ({ _id: 'c', type: 'controller', user: 'us', level, x: 40, y: 40 });
const site = (structureType, x = 10) => ({ _id: `site-${x}`, type: 'constructionSite', structureType, user: 'us', room: 'W0N1', x, y: 10, progress: 0, progressTotal: 5000, name: 'Spawn2' });
const room = (level, ...objects) => ({ objects: [controller(level), ...objects], terrain: '0'.repeat(2500), gameTime: 100 });
const node = (...args) => new Promise((resolve) => {
  execFile(process.execPath, args, { cwd: path.join(__dirname, '..'), maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
    resolve({ code: err ? err.code : 0, stdout, stderr });
  });
});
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

// Plays a short warm-up and 100 ticks. It has its own process, because a server keeps the one it is in alive.
const SHORT = `
const { log } = console; // the server replaces it
const { energySpent, setLevel, standing, warmUp } = require('./sim/level.cjs');
const { ROOM, startColony } = require('./sim/world.cjs');
(async () => {
  const { server, bot, errors } = await startColony({ src: 'src', seed: '1', prepare: (world) => setLevel(world, ROOM, 8) });
  const state = async () => {
    const objects = await server.world.roomObjects(ROOM);
    const { level, progress } = objects.find((o) => o.type === 'controller');
    return { level, progress, energy: await energySpent(server, bot), ...standing(objects) };
  };
  await warmUp(server, ROOM, 8, 160);
  const start = await state();
  for (let i = 0; i < 100; i++) await server.tick();
  log(JSON.stringify({ errors, start, end: await state() }));
  process.exit(0);
})();`;

test('after the warm-up the buildings stand, and at level 8 energy counts although progress stays 0', async () => {
  const { stdout, stderr } = await node('-e', SHORT);
  assert.equal(stderr, '');
  const { errors, start, end } = JSON.parse(stdout);
  assert.deepEqual([errors, start.level, start.progress, end.level, end.progress], [[], 8, 0, 8, 0]);
  assert.ok(start.buildings.extension > 0 && start.buildings.tower > 0, JSON.stringify(start));
  assert.ok(end.energy > start.energy);
});

// The whole warm-up takes minutes in a knight's sandbox, so this one runs in CI only.
test('a run from level 5 passes, and its fields agree', { skip: process.env.CI ? false : 'runs in CI' }, async () => {
  const { code, stdout } = await run('run.cjs', '100', '--level', '5', '--map', '1');
  const result = JSON.parse(stdout.split('\n').find((l) => l.startsWith('RESULT ')).slice('RESULT '.length));
  assert.deepEqual([code, result.level, result.rcl, result.ticks, result.pass], [0, 5, 5, 100, true]);
  // The colony writes its progress before it acts, so it may miss the last tick.
  assert.ok(Math.abs(result.progress - result.controllerPerTick * 100) <= 40, JSON.stringify(result));
  assert.ok(result.buildings.extension > 0 && result.storage >= 0);
});
