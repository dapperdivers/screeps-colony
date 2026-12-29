const test = require('node:test');
const assert = require('node:assert/strict');
const { position, act, box } = require('./fakes.cjs');
const economy = require('economy');
const roles = require('roles');
const { bodyFor } = require('role.builder');

// Controller level 3 below 650 capacity, safe mode running, and a neighbor nobody has reserved.
let tick = 1000;
function racing({ safeMode = 10000, capacity = 550, record = {} } = {}) {
  const rooms = { W0N1: { seen: 1, sources: { a: { distance: 40 } }, controller: { x: 1, y: 1 }, ...record } };
  Object.assign(global.Game, { time: ++tick });
  global.Memory.remote = { W1N1: rooms };
  return { name: 'W1N1', controller: { level: 3, safeMode }, energyCapacityAvailable: capacity };
}

test('builders build the tower before anything nearer', () => {
  const sites = [{ id: 'near', structureType: 'extension' }, { id: 'tower', structureType: 'tower' }];
  assert.deepEqual(act('builder', true, { sites }), [['build', 'tower']]);
  assert.deepEqual(act('builder', true, { sites: sites.slice(0, 1) }), [['build', 'near']]);
});

test('builders put up ramparts, which cost one energy, before containers', () => {
  const sites = [{ id: 'box', structureType: 'container' }, { id: 'rampart', structureType: 'rampart' }];
  assert.deepEqual(act('builder', true, { sites }), [['build', 'rampart']]);
});

test('builders finish the site that is furthest along before they start another', () => {
  const sites = [{ id: 'near', structureType: 'extension', progress: 0 }, { id: 'begun', structureType: 'extension', progress: 50 }];
  assert.deepEqual(act('builder', true, { sites }), [['build', 'begun']]);
});

test('builders draw from containers as well as piles', () => {
  const sites = [{ id: 'site', structureType: 'extension' }];
  const fetch = (found) => act('builder', false, { sites, ...found });
  assert.deepEqual(fetch({ allStructures: [box(500)] }), [['withdraw', 'container']]);
  assert.deepEqual(fetch({ allStructures: [box(49)] }), []);
  assert.deepEqual(fetch({ allStructures: [box(49)], dropped: [{ id: 'pile', resourceType: 'energy', amount: 80 }] }), [['pickup', 'pile']]);
});

test('builders put a lost container before extensions that are already begun, but after the tower', () => {
  const sites = [{ id: 'begun', structureType: 'extension', progress: 50 }, { id: 'box', structureType: 'container', progress: 0 }];
  assert.deepEqual(act('builder', true, { sites }), [['build', 'box']]);
  assert.deepEqual(act('builder', true, { sites: [...sites, { id: 'tower', structureType: 'tower' }] }), [['build', 'tower']]);
});

test('a builder without a site upgrades for 100 ticks, then walks to the spawn and is recycled', () => {
  economy.dropRing = () => ({ places: [{ x: 0, y: 0 }] });
  const spawn = { id: 'spawn', pos: position(30, 10), recycleCreep: () => -9 };
  const moves = [];
  const builder = (memory) => ({
    memory,
    pos: { ...position(0, 0), isEqualTo: () => true },
    store: { energy: 0, getFreeCapacity: () => 50 },
    room: { controller: {}, find: (what) => (what === 'spawns' ? [spawn] : []) },
    moveTo: (target) => moves.push(target.id),
    getActiveBodyparts: () => 0,
  });
  economy.pilesBeside = () => [];
  economy.controllerContainer = () => undefined;
  const memory = { role: 'builder' };
  for (let i = 0; i < 100; i++) roles.run(builder(memory));
  assert.deepEqual(moves, []);
  roles.run(builder(memory));
  assert.deepEqual(moves, ['spawn']);
  const recycled = [];
  spawn.recycleCreep = (creep) => (recycled.push(creep.memory), 0);
  roles.run(builder(memory));
  assert.deepEqual(recycled, [memory]);
  assert.deepEqual(moves, ['spawn']);
});

test('a builder that gets a site again starts its wait anew', () => {
  const memory = { role: 'builder', working: true, idle: 90 };
  roles.run({ memory, store: { energy: 50, getFreeCapacity: () => 0 }, pos: { findClosestByPath: () => ({ id: 's' }) },
    room: { find: () => [{ id: 's' }] }, build: () => 0 });
  assert.equal(memory.idle, 0);
});

test('builder bodies fit the budget and stop growing at three units', () => {
  const unit = ['work', 'carry', 'carry', 'move', 'move'];
  assert.equal(bodyFor(299, unit).length, 0);
  assert.deepEqual(bodyFor(300, unit), unit);
  assert.equal(bodyFor(5000, unit).length, 15);
});

test('while a neighbor is free to reserve, extensions come before tower, ramparts and containers', () => {
  const sites = ['tower', 'rampart', 'container', 'extension'].map((type) => ({ id: type, structureType: type, progress: 0 }));
  const built = (options) => {
    const done = [];
    act('builder', true, { sites }); // sets up the fake game
    const room = { ...racing(options), find: (what, opts) => (opts ? sites.filter(opts.filter) : [...sites]) };
    const pos = { findClosestByPath: (what, opts) => sites.filter(opts.filter)[0] };
    roles.run({ memory: { role: 'builder', working: true }, store: { energy: 50, getFreeCapacity: () => 0 }, pos, room, build: (s) => (done.push(s.id), 0) });
    return done[0];
  };
  assert.equal(built(), 'extension');
  assert.equal(built({ safeMode: 2000 }), 'tower'); // without safe mode for long, the tower is first again
  assert.equal(built({ safeMode: 0 }), 'tower');
  assert.equal(built({ capacity: 650 }), 'tower');
  assert.equal(built({ record: { taken: true } }), 'tower');
  assert.equal(built({ record: { reserved: 1e9 } }), 'tower');
});

test('builders build a spawn after tower, rampart and container, and before extensions that are already begun', () => {
  const sites = [{ id: 'begun', structureType: 'extension', progress: 50 }, { id: 'spawn', structureType: 'spawn', progress: 0 }];
  assert.deepEqual(act('builder', true, { sites }), [['build', 'spawn']]);
  for (const type of ['tower', 'rampart', 'container']) {
    assert.deepEqual(act('builder', true, { sites: [...sites, { id: type, structureType: type }] }), [['build', type]]);
  }
});

test('a builder is recycled at a spawn that is on, also when the main one is off', () => {
  Object.assign(global, { CONTROLLER_STRUCTURES: { spawn: { 6: 1 } }, STRUCTURE_SPAWN: 'spawn' });
  const recycled = [];
  const spawn = (id, active) => ({ id, pos: position(1, 1), isActive: () => active, recycleCreep: () => (recycled.push(id), 0) });
  // The main one, with the lower id, is off: the level allows one.
  const spawns = [spawn('a', false), spawn('b', true)];
  const room = { name: 'W2N2', controller: { level: 6 }, find: (what) => (what === 'spawns' ? spawns : []) };
  roles.run({ memory: { role: 'builder', idle: 100 }, store: { energy: 0, getFreeCapacity: () => 50 }, room });
  assert.deepEqual(recycled, ['b']);
});
