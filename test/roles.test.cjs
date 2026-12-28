const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

// Screeps modules load each other by bare name.
process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();
Object.assign(globalThis, {
  WORK: 'work', CARRY: 'carry', MOVE: 'move', CLAIM: 'claim', TOUGH: 'tough', RANGED_ATTACK: 'ranged_attack', RESOURCE_ENERGY: 'energy', LOOK_ENERGY: 'energy', BUILD_POWER: 5, OK: 0,
  ERR_NOT_IN_RANGE: -9, FIND_MY_SPAWNS: 'spawns', FIND_MY_CREEPS: 'creeps', LOOK_CREEPS: 'creeps',
  FIND_MY_STRUCTURES: 'structures', FIND_HOSTILE_CREEPS: 'hostiles', FIND_MY_CONSTRUCTION_SITES: 'sites',
  STRUCTURE_SPAWN: 'spawn', STRUCTURE_EXTENSION: 'extension', STRUCTURE_TOWER: 'tower', STRUCTURE_CONTAINER: 'container',
  STRUCTURE_RAMPART: 'rampart',
  FIND_DROPPED_RESOURCES: 'dropped', FIND_STRUCTURES: 'allStructures',
});
Object.assign(globalThis, { Game: { getObjectById: () => null }, Memory: {} });
const economy = require('economy');
const remote = require('remote');
const roles = require('roles');

const position = (x, y) => ({
  x,
  y,
  getRangeTo: (t) => Math.max(Math.abs((t.pos || t).x - x), Math.abs((t.pos || t).y - y)),
  isEqualTo: (t) => t.x === x && t.y === y,
  isNearTo: (t) => Math.max(Math.abs((t.pos || t).x - x), Math.abs((t.pos || t).y - y)) <= 1,
});

// What haulers move is booked for one tick, so each fake creep acts in its own unless a test says otherwise.
let tick = 0;

// The spot is 2 from the controller, as economy.dropSpot picks it. `taken` lists the tiles other creeps stand on.
function parked(role, x, y, taken = [], waited = 0, container = undefined, pile = { id: 'pile' }) {
  const tile = (tx, ty) => ({ ...position(tx, ty), lookFor: () => (taken.includes(`${tx},${ty}`) ? [{}] : []) });
  economy.dropSpot = () => tile(12, 10);
  economy.dropRing = () => ({ haulers: [tile(13, 9), tile(13, 10)], places: [tile(11, 9), tile(11, 10)] });
  economy.pilesBeside = () => (pile ? [pile] : []);
  economy.controllerContainer = () => container && { ...container, pos: tile(12, 10) };
  const did = [];
  Game.time = ++tick;
  roles.run({
    memory: { role, working: true, waited },
    pos: { ...position(x, y), findClosestByPath: () => null },
    room: { controller: { pos: position(10, 10) }, find: (what) => (what === 'spawns' ? [{ pos: position(30, 10) }] : []) },
    store: { energy: 50, getFreeCapacity: () => 0 },
    moveTo: (target) => did.push(['move', (target.pos || target).x, (target.pos || target).y]),
    drop: () => (did.push(['drop']), 0),
    pickup: (pile) => (did.push(['pickup', pile.id]), 0),
    withdraw: (from) => (did.push(['withdraw', from.id]), 0),
    transfer: (to) => (did.push(['transfer', to.id]), 0),
    upgradeController: () => 0,
    getActiveBodyparts: () => 50,
  });
  return did;
}

test('an upgrader on its place stays and refills from a pile beside it', () => {
  assert.deepEqual(parked('upgrader', 11, 10), [['pickup', 'pile']]);
});

test('an upgrader on the drop spot or a hauler tile walks to the first free place', () => {
  assert.deepEqual(parked('upgrader', 12, 10)[0], ['move', 11, 9]);
  assert.deepEqual(parked('upgrader', 13, 10, ['11,9'])[0], ['move', 11, 10]);
});

test('without a free place upgraders and idle builders wait away from the drop spot', () => {
  const full = ['11,9', '11,10'];
  for (const role of ['upgrader', 'builder']) {
    assert.deepEqual(parked(role, 13, 10, full)[0], ['move', 30, 10]);
    assert.deepEqual(parked(role, 20, 10, full)[0], ['move', 12, 10]);
    assert.deepEqual(parked(role, 15, 10, full), [['pickup', 'pile']]);
  }
});

test('a hauler drops on the spot, and beside it only after waiting for it', () => {
  assert.deepEqual(parked('hauler', 12, 10, ['12,10']), [['drop']]);
  assert.deepEqual(parked('hauler', 13, 10, ['12,10'], 2), [['move', 12, 10]]);
  assert.deepEqual(parked('hauler', 13, 10, ['12,10'], 3), [['drop']]);
  assert.deepEqual(parked('hauler', 13, 10, [], 3), [['move', 12, 10]]);
  assert.deepEqual(parked('hauler', 14, 10, ['12,10'], 3), [['move', 12, 10]]);
});

// Everything a creep can find is listed nearest first. Returns what the creep did, and to what.
function act(role, working, found) {
  const done = [];
  const record = (name) => (target) => (done.push([name, target.id]), 0);
  const find = (what, opts = {}) => (Array.isArray(what) ? what : found[what] || []).filter(opts.filter || (() => true));
  roles.run({
    memory: { role, working },
    store: { energy: working ? 50 : 0, getFreeCapacity: () => (working ? 0 : 50) },
    room: { find, controller: { id: 'controller', level: found.level } },
    pos: { findClosestByPath: (what, opts) => find(what, opts)[0] || null },
    ...Object.fromEntries(['transfer', 'build', 'pickup', 'withdraw', 'upgradeController'].map((name) => [name, record(name)])),
  });
  return done;
}
const store = (type, energy, capacity) => ({
  id: type,
  structureType: type,
  store: { energy, getFreeCapacity: () => capacity - energy, getCapacity: () => capacity },
});

test('a tower is filled first while hostiles are in the room', () => {
  const structures = [store('spawn', 0, 300), store('tower', 900, 1000)];
  for (const role of ['hauler', 'harvester']) {
    assert.deepEqual(act(role, true, { structures, hostiles: [{}] }), [['transfer', 'tower']]);
  }
  const full = [store('tower', 1000, 1000), store('spawn', 0, 300)];
  assert.deepEqual(act('harvester', true, { structures: full, hostiles: [{}] }), [['transfer', 'spawn']]);
});

test('with enough haulers the harvester starts level 2 instead of feeding the spawn, and only then', () => {
  const at = (level, haulers) => act('harvester', true, {
    level, structures: [store('spawn', 0, 300)], creeps: new Array(haulers).fill({ memory: { role: 'hauler' } }),
  });
  assert.deepEqual(at(1, 4), [['upgradeController', 'controller']]);
  assert.deepEqual(at(1, 3), [['transfer', 'spawn']]);
  assert.deepEqual(at(2, 4), [['transfer', 'spawn']]);
});

test('in peace a tower with half its energy waits for the spawn, and an emptier one does not', () => {
  const structures = (energy) => [store('tower', energy, 1000), store('spawn', 0, 300)];
  assert.deepEqual(act('harvester', true, { structures: structures(500) }), [['transfer', 'spawn']]);
  assert.deepEqual(act('harvester', true, { structures: structures(499) }), [['transfer', 'tower']]);
  assert.deepEqual(act('harvester', true, { structures: [store('tower', 500, 1000)] }), [['transfer', 'tower']]);
});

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

const box = (energy) => ({ ...store('container', energy, 2000), pos: position(9, 10) });

test('a hauler fills the container from beside it, and drops only when it stays too full', () => {
  const haul = (x, waited, energy) => parked('hauler', x, 10, [], waited, box(energy));
  assert.deepEqual(haul(13, 0, 0), [['transfer', 'container']]);
  assert.deepEqual(haul(14, 0, 0), [['move', 12, 10]]);
  assert.deepEqual(haul(13, 2, 2000), [['transfer', 'container']]);
  assert.deepEqual(haul(13, 3, 2000), [['drop']]);
  assert.deepEqual(haul(13, 3, 1000), [['transfer', 'container']]);
});

// A loaded hauler at (x, 10) beside the drop spot at 12,10, with a hungry extension in the home room.
function loaded(role, x, { energy = 300, capacity = 300, hostiles = 0, container = true } = {}) {
  const did = [];
  const tile = (tx, ty) => ({ ...position(tx, ty), lookFor: () => [] });
  const extension = { id: 'extension', structureType: 'extension', pos: position(20, 10), store: { getFreeCapacity: () => 50 } };
  economy.dropSpot = () => tile(12, 10);
  economy.dropRing = () => ({ haulers: [], places: [] });
  economy.pilesBeside = () => [];
  economy.controllerContainer = () => container && { ...box(0), pos: tile(12, 10) };
  remote.act = () => false;
  Game.time = ++tick;
  roles.run({
    memory: { role, working: true, waited: 0 },
    pos: { ...position(x, 10), findClosestByPath: (list) => list[0] || null },
    room: {
      energyAvailable: energy,
      energyCapacityAvailable: capacity,
      find: (what, { filter = () => true } = {}) =>
        what === 'structures' ? [extension].filter(filter) : what === 'hostiles' ? new Array(hostiles).fill({}) : [],
    },
    store: { energy: 50, getFreeCapacity: () => 0 },
    moveTo: (target) => did.push(['move', (target.pos || target).x, (target.pos || target).y]),
    drop: () => (did.push(['drop']), 0),
    transfer: (to) => (did.push(['transfer', to.id]), 0),
  });
  return did;
}

test('a loaded remote hauler skips the spawn for its container once the spawn is at least half full, in peace', () => {
  assert.deepEqual(loaded('remoteHauler', 13, { energy: 150 }), [['transfer', 'container']]);
  assert.deepEqual(loaded('remoteHauler', 13, { energy: 300 }), [['transfer', 'container']]);
  assert.deepEqual(loaded('remoteHauler', 13, { energy: 149 }), [['transfer', 'extension']]);
  assert.deepEqual(loaded('remoteHauler', 13, { energy: 150, hostiles: 1 }), [['transfer', 'extension']]);
  assert.deepEqual(loaded('remoteHauler', 13, { energy: 150, container: false }), [['transfer', 'extension']]);
  assert.deepEqual(loaded('remoteHauler', 13, { energy: 0, capacity: 0 }), [['transfer', 'extension']]);
  assert.deepEqual(loaded('hauler', 13, { energy: 300 }), [['transfer', 'extension']]);
});

test('an upgrader takes a real pile first, then the container, then crumbs', () => {
  const refill = (energy, pile) => parked('upgrader', 11, 10, [], 0, box(energy), pile);
  assert.deepEqual(refill(500, { id: 'pile', amount: 50 }), [['pickup', 'pile']]);
  assert.deepEqual(refill(500, { id: 'pile', amount: 49 }), [['withdraw', 'container']]);
  assert.deepEqual(refill(500, null), [['withdraw', 'container']]);
  assert.deepEqual(refill(0, { id: 'pile', amount: 49 }), [['pickup', 'pile']]);
});

// A miner or hauler at (x, 10), with its source at 10,10 and perhaps a container, or the site of one, at 9,10.
function atSource(role, x, { container, site, pile, taken = false, energy = 0, hungry = false, free = [], beside = [], spawnLost = false } = {}) {
  const did = [];
  const source = { id: 'source', pos: { ...position(10, 10), findInRange: (what) => (what === 'creeps' ? [] : pile ? [pile] : []) } };
  globalThis.Game = { getObjectById: () => source, time: ++tick };
  const holder = { id: 'holder' };
  const placed = (o) => o && { ...o, pos: { ...o.pos, lookFor: () => (taken ? [holder] : []) } };
  economy.sourceContainer = () => placed(container);
  economy.sourceSite = () => placed(site);
  economy.openAround = () => free.map((y) => ({ ...position(9, y), id: `9,${y}`, lookFor: () => [] }));
  const record = (name) => (target) => (did.push([name, target.id || target]), 0);
  roles.run({
    memory: { role, source: 'source', working: false },
    pos: { ...position(x, 10), findClosestByPath: () => null, isNearTo: (t) => position(x, 10).isNearTo(t.pos || t), inRangeTo: () => true, lookFor: () => [], findInRange: (_, n, { filter }) => beside.filter(filter) },
    room: {
      energyAvailable: hungry ? 100 : spawnLost === true ? 0 : 300,
      energyCapacityAvailable: spawnLost === true ? 0 : 300,
      find: (what) => (what === 'spawns' && !spawnLost ? [{}] : []),
    },
    store: { energy, getFreeCapacity: () => 50 - energy, getCapacity: () => 50 },
    getActiveBodyparts: () => 2,
    ...Object.fromEntries(['harvest', 'moveTo', 'pickup', 'withdraw', 'transfer', 'build', 'drop'].map((name) => [name, record(name)])),
  });
  return did;
}

test('the first miner stands on the container', () => {
  assert.deepEqual(atSource('miner', 9, { container: box(0), taken: true }), [['harvest', 'source']]);
  assert.deepEqual(atSource('miner', 11, { container: box(0) }), [['harvest', 'source'], ['moveTo', 'container']]);
  assert.deepEqual(atSource('miner', 11), [['harvest', 'source']]);
});

test('another miner stands beside the container and puts its energy in, so it makes no pile', () => {
  const at = (x, over) => atSource('miner', x, { container: box(0), taken: true, ...over });
  assert.deepEqual(at(11, { free: [9] }), [['harvest', 'source'], ['moveTo', '9,9']]);
  assert.deepEqual(at(11), [['harvest', 'source'], ['moveTo', 'source']]);
  assert.deepEqual(at(10, { energy: 4 }), [['harvest', 'source'], ['transfer', 'container']]);
});

test('miners build their own container once the spawn is full, and harvest until then', () => {
  const site = { id: 'site', pos: position(9, 10) };
  const at = (x, over) => atSource('miner', x, { site, taken: true, ...over });
  assert.deepEqual(at(9, { energy: 20 }), [['build', 'site']]);
  assert.deepEqual(at(9, { energy: 8 }), [['harvest', 'source']]);
  assert.deepEqual(at(9, { energy: 20, hungry: true }), [['harvest', 'source']]);
  assert.deepEqual(at(10, { energy: 4 }), [['harvest', 'source'], ['transfer', 'holder']]);
});

test('without a spawn miners build no container, even when extensions are left and full', () => {
  const site = { id: 'site', pos: position(9, 10) };
  const at = (over) => atSource('miner', 9, { site, taken: true, energy: 20, ...over });
  assert.deepEqual(at({ spawnLost: true }), [['harvest', 'source']]);
  // A spawn-less room with full extensions: the energy counts say all is full.
  const full = atSource('miner', 9, { site, taken: true, energy: 20, spawnLost: 'extensions' });
  assert.deepEqual(full, [['harvest', 'source']]);
});

test('a miner hands its energy to a waiting hauler beside it, so it never lies on the ground', () => {
  const hauler = (working, role = 'hauler') => ({ id: role, memory: { role, working }, store: { getFreeCapacity: () => 50 } });
  const at = (beside, energy) => atSource('miner', 9, { container: box(0), taken: true, energy, beside });
  assert.deepEqual(at([hauler(false)], 4), [['transfer', 'hauler'], ['harvest', 'source']]);
  for (const nothing of [at([hauler(true)], 4), at([hauler(false, 'builder')], 4), at([hauler(false)], 0)]) {
    assert.deepEqual(nothing, [['harvest', 'source']]);
  }
});

test('a hauler empties real piles before the container, and works without one', () => {
  const pile = { id: 'pile', amount: 60 };
  assert.deepEqual(atSource('hauler', 8, { container: box(500), pile }), [['pickup', 'pile'], ['moveTo', 'container']]);
  assert.deepEqual(atSource('hauler', 8, { container: box(500), pile: { ...pile, amount: 5 } }), [['withdraw', 'container'], ['moveTo', 'container']]);
  assert.deepEqual(atSource('hauler', 8, { pile: { ...pile, amount: 5 } }), [['pickup', 'pile']]);
  assert.deepEqual(atSource('hauler', 8, { container: box(0) }), []);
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

test('in peace a tower short of less than a load draws no hauler, and under attack it does', () => {
  const structures = [store('tower', 990, 1000)];
  assert.deepEqual(act('harvester', true, { structures }), [['upgradeController', 'controller']]);
  assert.deepEqual(act('harvester', true, { structures, hostiles: [{}] }), [['transfer', 'tower']]);
});

// A working hauler at 13,10, its source at 30,10 with a pile of 80, and the controller container at 12,10.
// `extensions` lists [x, free capacity]. `held` is what it carries of 100, `stored` what the container holds of 2000.
// Haulers given the same `now` act in the same tick. Returns what it called.
function hauling(extensions, over = {}) {
  const { role = 'hauler', held = 50, working = true, pile = 80, container = true } = over;
  const { x = working ? 13 : 28, stored = 0, energy = 0, now = ++tick } = over;
  const did = [];
  const tile = (tx, ty) => ({ ...position(tx, ty), lookFor: () => [] });
  const structures = extensions.map(([x, free]) => ({
    id: `extension ${x}`,
    structureType: 'extension',
    pos: position(x, 10),
    store: { getFreeCapacity: () => free },
  }));
  const found = { id: 'pile', amount: pile, pos: position(29, 10) };
  globalThis.Game = {
    time: now,
    getObjectById: () => ({ pos: { ...position(30, 10), findInRange: (what) => (what === 'dropped' ? [found] : []) } }),
  };
  economy.sourceContainer = () => undefined;
  economy.dropSpot = () => tile(12, 10);
  economy.controllerContainer = () => (container ? { ...box(stored), id: 'box', pos: tile(12, 10) } : undefined);
  const at = position(x, 10);
  remote.act = () => false;
  roles.run({
    memory: { role, source: 'source', working },
    pos: { ...at, findClosestByPath: (list) => list[0] || null, inRangeTo: () => false },
    room: {
      controller: { level: 2 },
      energyAvailable: energy,
      energyCapacityAvailable: 300,
      find: (what, { filter = () => true } = {}) => (what === 'structures' ? structures.filter(filter) : []),
    },
    store: { energy: held, getFreeCapacity: () => 100 - held },
    moveTo: (target) => (did.push(['move', (target.pos || target).x]), 0),
    transfer: (to) => (did.push(['transfer', to.id]), 0),
    pickup: () => (did.push(['pickup']), 0),
    withdraw: () => (did.push(['withdraw']), 0),
    drop: () => (did.push(['drop']), 0),
  });
  return did;
}

test('a hauler that empties itself heads for its next load in the same tick', () => {
  assert.deepEqual(hauling([[14, 50]]), [['transfer', 'extension 14'], ['move', 29]]);
  assert.deepEqual(hauling([], {}), [['transfer', 'box'], ['move', 29]]);
});

test('with energy left a hauler heads for the next hungry structure, unless that is in reach', () => {
  assert.deepEqual(hauling([[14, 20], [20, 50]]), [['transfer', 'extension 14'], ['move', 20]]);
  assert.deepEqual(hauling([[14, 20], [12, 50]]), [['transfer', 'extension 14']]);
  // Nothing else is hungry: on to the controller container, which is in reach at 13, or the drop spot without one.
  assert.deepEqual(hauling([[14, 20]]), [['transfer', 'extension 14']]);
  assert.deepEqual(hauling([[14, 20]], { container: false }), [['transfer', 'extension 14'], ['move', 12]]);
});

test('a load that fills a hauler is followed by the move to where it unloads, and a smaller one is not', () => {
  const load = (pile) => hauling([[20, 50]], { working: false, held: 0, pile });
  assert.deepEqual(load(100), [['pickup'], ['move', 20]]);
  assert.deepEqual(load(99), [['pickup']]);
});

test('a harvester that delivers does not get the extra move', () => {
  assert.deepEqual(hauling([[14, 50]], { role: 'harvester' }), [['transfer', 'extension 14']]);
});

test('a withdraw that fills a hauler is followed by the move too', () => {
  const did = atSource('hauler', 8, { container: box(500) });
  assert.deepEqual(did.map(([name]) => name), ['withdraw', 'moveTo']);
});

test('what a pile or the container does not fill, the other one does in the same tick', () => {
  const names = (found) => atSource('hauler', 8, found).map(([name]) => name);
  const pile = { id: 'pile', resourceType: 'energy' };
  // 50 free: the pile's 50 need no container, and 5 from a pile leave the container's 20 short of a load.
  assert.deepEqual(names({ container: box(500), pile: { ...pile, amount: 50 } }), ['pickup', 'moveTo']);
  assert.deepEqual(names({ container: box(20), pile: { ...pile, amount: 5 } }), ['withdraw', 'pickup']);
});

test('a remote hauler that unloads at home sets out in the same tick', (t) => {
  const setOut = t.mock.method(remote, 'setOut', () => {});
  loaded('remoteHauler', 13, { energy: 300 });
  assert.equal(setOut.mock.callCount(), 1);
});

test('a hauler stays at a container that cannot take its whole load', () => {
  assert.deepEqual(hauling([], { stored: 1950 }), [['transfer', 'box'], ['move', 29]]);
  assert.deepEqual(hauling([], { stored: 1951 }), [['transfer', 'box']]);
});

test('a hauler that drops its load on the spot heads for the next one', () => {
  assert.deepEqual(hauling([], { container: false, x: 12 }), [['drop'], ['move', 29]]);
});

test('energy just delivered counts when a remote hauler decides whether to skip the spawn', () => {
  const at = (energy) => hauling([[15, 50], [20, 50]], { role: 'remoteHauler', held: 100, x: 14, energy });
  assert.deepEqual(at(100), [['transfer', 'extension 15'], ['move', 12]]);
  assert.deepEqual(at(99), [['transfer', 'extension 15'], ['move', 20]]);
});

test('two haulers at one container in one tick count on its space only once', () => {
  const at = (now) => hauling([], { stored: 1930, now });
  assert.deepEqual(at(-1), [['transfer', 'box'], ['move', 29]]);
  assert.deepEqual(at(-1), [['transfer', 'box']]);
  // The next tick the store shows what was put in, so nothing is booked any more.
  assert.deepEqual(at(-2), [['transfer', 'box'], ['move', 29]]);
});

test('the second hauler at one extension in one tick goes on to the next with its load', () => {
  const at = () => hauling([[14, 50], [20, 50]], { now: -3 });
  assert.deepEqual(at(), [['transfer', 'extension 14'], ['move', 29]]);
  assert.deepEqual(at(), [['transfer', 'extension 14'], ['move', 20]]);
});

test('two haulers at one pile in one tick do not both count on it', () => {
  const at = () => hauling([[20, 50]], { working: false, held: 0, pile: 150, now: -4 });
  assert.deepEqual(at(), [['pickup'], ['move', 20]]);
  assert.deepEqual(at(), [['pickup']]);
});
