// The fakes that the role tests share: a creep of a role in a small room, run once through roles.run().
const path = require('node:path');

// Screeps modules load each other by bare name.
process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();
Object.assign(globalThis, {
  BODYPART_COST: { move: 50, work: 100, carry: 50 },
  CARRY_CAPACITY: 50, WORK: 'work', CARRY: 'carry', MOVE: 'move', CLAIM: 'claim', TOUGH: 'tough', RANGED_ATTACK: 'ranged_attack', RESOURCE_ENERGY: 'energy', LOOK_ENERGY: 'energy', BUILD_POWER: 5, HARVEST_POWER: 2, OK: 0,
  ERR_NOT_IN_RANGE: -9, FIND_MY_SPAWNS: 'spawns', FIND_MY_CREEPS: 'creeps', LOOK_CREEPS: 'creeps',
  FIND_MY_STRUCTURES: 'structures', FIND_HOSTILE_CREEPS: 'hostiles', FIND_MY_CONSTRUCTION_SITES: 'sites',
  FIND_HOSTILE_STRUCTURES: 'theirs', FIND_HOSTILE_CONSTRUCTION_SITES: 'theirSites',
  STRUCTURE_SPAWN: 'spawn', STRUCTURE_EXTENSION: 'extension', STRUCTURE_TOWER: 'tower', STRUCTURE_CONTAINER: 'container',
  STRUCTURE_RAMPART: 'rampart', STRUCTURE_LAB: 'lab', STRUCTURE_TERMINAL: 'terminal', STRUCTURE_EXTRACTOR: 'extractor',
  FIND_DROPPED_RESOURCES: 'dropped', FIND_STRUCTURES: 'allStructures',
});
Object.assign(globalThis, { Game: { getObjectById: () => null, map: { describeExits: () => ({}) } }, Memory: {} });
const economy = require('economy');
const remote = require('remote');
const roles = require('roles');
// No container until a test puts one there: the harvester's and the hauler's way looks for it.
economy.controllerContainer = () => undefined;

const position = (x, y) => ({
  x,
  y,
  getRangeTo: (t) => Math.max(Math.abs((t.pos || t).x - x), Math.abs((t.pos || t).y - y)),
  isEqualTo: (t) => t.x === x && t.y === y,
  isNearTo: (t) => Math.max(Math.abs((t.pos || t).x - x), Math.abs((t.pos || t).y - y)) <= 1,
});

// What haulers move is booked for one tick, so each fake creep acts in its own unless a test says otherwise.
let tick = 0;

// The spot is 2 from the controller, as economy.dropSpot picks it. `taken` lists the tiles other creeps stand on, `rear` the
// tiles of the second row, and `front` who stands on which tile: { '11,9': creep }.
function parked(role, x, y, taken = [], waited = 0, container = undefined, pile = { id: 'pile' }, { energy = 50, work = 50, rear = [], front = {} } = {}) {
  const tile = (tx, ty) => ({ ...position(tx, ty), lookFor: () => (front[`${tx},${ty}`] ? [front[`${tx},${ty}`]] : taken.includes(`${tx},${ty}`) ? [{}] : []) });
  economy.dropSpot = () => tile(12, 10);
  economy.rearPlaces = () => rear.map(([tx, ty]) => tile(tx, ty));
  economy.dropRing = () => ({ haulers: [tile(13, 9), tile(13, 10)], places: [tile(11, 9), tile(11, 10)] });
  economy.pilesBeside = () => (pile ? [pile] : []);
  economy.controllerContainer = () => container && { ...container, pos: tile(12, 10) };
  const did = [];
  Game.time = ++tick;
  roles.run({
    memory: { role, working: true, waited },
    pos: { ...position(x, y), findClosestByPath: () => null },
    room: { controller: { pos: position(10, 10) }, find: (what) => (what === 'spawns' ? [{ pos: position(30, 10) }] : []) },
    store: { energy, getFreeCapacity: () => 50 - energy },
    moveTo: (target) => did.push(['move', (target.pos || target).x, (target.pos || target).y]),
    drop: () => (did.push(['drop']), 0),
    repair: (target) => (did.push(['repair', target.id]), 0),
    pickup: (pile) => (did.push(['pickup', pile.id]), 0),
    withdraw: (from) => (did.push(['withdraw', from.id]), 0),
    transfer: (to) => (did.push(['transfer', to.id]), 0),
    upgradeController: () => (work < 50 && did.push(['upgrade']), 0),
    getActiveBodyparts: () => work,
  });
  return did;
}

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

const box = (energy) => ({ ...store('container', energy, 2000), pos: position(9, 10) });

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
      controller: { level: 2 },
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

// A miner or hauler at (x, 10), with its source at 10,10 and perhaps a container, or the site of one, at 9,10.
function atSource(role, x, { container, site, pile, taken = false, energy = 0, hungry = false, free = [], beside = [], spawnLost = false, parts = {}, left = 3000, rooms = 2, bucket = 8999 } = {}) {
  const did = [];
  const source = { id: 'source', energy: left, pos: { ...position(10, 10), findInRange: (what) => (what === 'creeps' ? [] : pile ? [pile] : []) } };
  const owned = Object.fromEntries(Array.from({ length: rooms }, (_, i) => [`W${i}N0`, { controller: { my: true } }]));
  globalThis.Game = { getObjectById: () => source, rooms: owned, cpu: { bucket }, time: ++tick, map: { describeExits: () => ({}) } };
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
      name: 'W0N0',
      energyAvailable: hungry ? 100 : spawnLost === true ? 0 : 300,
      energyCapacityAvailable: spawnLost === true ? 0 : 300,
      find: (what) => (what === 'spawns' && !spawnLost ? [{}] : []),
    },
    store: { energy, getFreeCapacity: () => 50 - energy, getCapacity: () => 50 },
    getActiveBodyparts: (part) => (part in parts ? parts[part] : 2),
    ...Object.fromEntries(['repair', 'harvest', 'moveTo', 'pickup', 'withdraw', 'transfer', 'build', 'drop'].map((name) => [name, record(name)])),
  });
  return did;
}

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

module.exports = { position, parked, act, store, box, loaded, atSource, hauling };
