// The crews a grown home sends to a young third home whose spawn stands (#365).
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

// Screeps modules load each other by bare name.
process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();

class Pos {
  constructor(x, y, roomName) { Object.assign(this, { x, y, roomName }); }
  getRangeTo(t) { const p = t.pos || t; return Math.max(Math.abs(p.x - this.x), Math.abs(p.y - this.y)); }
  findPathTo(t) { return Array.from({ length: this.getRangeTo(t) }, () => ({ x: 25, y: 25 })); }
  findInRange() { return []; }
  lookFor() { return []; }
}
Object.assign(globalThis, {
  WORK: 'work', CARRY: 'carry', MOVE: 'move', CLAIM: 'claim', OK: 0, RESOURCE_ENERGY: 'energy', ATTACK: 'attack', RANGED_ATTACK: 'ranged_attack', HEAL: 'heal', TOUGH: 'tough',
  FIND_HOSTILE_CREEPS: 'hostiles', FIND_SOURCES: 'sources', FIND_STRUCTURES: 'allStructures', FIND_MY_SPAWNS: 'spawns', FIND_HOSTILE_STRUCTURES: 'hostileStructures', STRUCTURE_INVADER_CORE: 'invaderCore',
  FIND_DROPPED_RESOURCES: 'dropped', FIND_MY_CREEPS: 'creeps', FIND_MY_CONSTRUCTION_SITES: 'sites', FIND_MY_STRUCTURES: 'structures', STRUCTURE_TOWER: 'tower', STRUCTURE_CONTAINER: 'container', TOWER_ENERGY_COST: 10,
  OBSTACLE_OBJECT_TYPES: ['constructedWall'], LOOK_STRUCTURES: 'lookStructures', LOOK_CONSTRUCTION_SITES: 'lookSites', TERRAIN_MASK_WALL: 1, TERRAIN_MASK_SWAMP: 2,
  HARVEST_POWER: 2, ATTACK_POWER: 30, HEAL_POWER: 12, MAX_CREEP_SIZE: 50, CREEP_LIFE_TIME: 1500, CREEP_CLAIM_LIFE_TIME: 600,
  BODYPART_COST: { work: 100, carry: 50, move: 50, claim: 600, attack: 80, ranged_attack: 150, heal: 250, tough: 10 },
  RoomPosition: Pos,
});
const economy = require('economy');
const settle = require('settle');
const { nextCreep } = require('spawning');

const YOUNG = 'W5N5';
const SOURCES = { near: 35, far: 45 }; // x of each, 10 and 20 tiles from the spawn at 25,25
const NEED = { near: economy.carryNeeded(10, 10), far: economy.carryNeeded(20, 10) };

function room(name, { level = 5, capacity = 800, spawn = true, towers = true } = {}) {
  const r = (Game.rooms[name] = { name, energyCapacityAvailable: capacity, energyAvailable: capacity, controller: { level, my: true, owner: { username: 'me' }, pos: new Pos(25, 30, name) }, getTerrain: () => ({ get: () => 0 }) });
  const lists = {
    spawns: spawn ? [{ id: 'spawn', pos: new Pos(25, 25, name), isActive: () => true }] : [],
    structures: towers ? [{ structureType: 'tower', store: { energy: 1000 } }] : [],
    sources: name === YOUNG ? Object.entries(SOURCES).map(([id, x]) => ({ id, room: r, pos: new Pos(x, 25, name) })) : [],
  };
  r.find = (what, { filter = () => true } = {}) => (what === 'creeps' ? Object.values(Game.creeps).filter((c) => c.room === r) : lists[what] || []).filter(filter);
  return r;
}
// Two grown homes and a young one that A settled from afar.
function world({ level = 2, capacity = 300, limit = 20, grown = {} } = {}) {
  const time = (globalThis.Game?.time || 0) + 1000; // what is kept for a tick must not reach the next test
  globalThis.Game = { time, creeps: {}, rooms: {}, gcl: { level: 3 }, spawns: { a: { owner: { username: 'me' } } }, cpu: { bucket: 10000, limit }, getObjectById: () => null, map: { describeExits: () => ({}), getRoomTerrain: () => ({ get: () => 0 }) } };
  globalThis.Memory = { remote: { A: {}, B: {} }, settle: { rooms: { [YOUNG]: { home: 'A', way: ['A', 'X', YOUNG], made: time, ticks: 400, x: 25, y: 30 } } } };
  room('A', grown);
  room('B');
  return room(YOUNG, { level, capacity });
}
const body = (parts) => Object.entries(parts).flatMap(([type, n]) => new Array(n).fill({ type }));
const BIG = { miner: { work: 5, move: 3 }, hauler: { carry: 8, move: 8 } };
function creep(role, source, parts = BIG[role], over = {}) {
  return (Game.creeps[`c${Object.keys(Game.creeps).length}`] = { memory: { role, source }, body: body(parts), ticksToLive: 1400, room: Game.rooms[YOUNG], ...over });
}
const coming = (as, source, parts = BIG[as], from = 'A') => creep('settler', source, parts, { memory: { role: 'settler', as, source, settles: YOUNG, room: YOUNG, home: from }, room: Game.rooms[from] });
const wish = (home) => (settle.run(Game.rooms[home]), settle.nextCreep(Game.rooms[home]));
// A tick of all homes: what A wants to send.
const tick = () => { Game.time++; settle.run(Game.rooms[YOUNG]); return wish('A'); };
// The sources as the young home's survey gives them for its creeps in the room.
const seen = () => Object.keys(SOURCES).map((id) => {
  const at = (role) => Object.values(Game.creeps).filter((c) => c.room === Game.rooms[YOUNG] && c.memory.role === role && c.memory.source === id);
  const parts = (role, type) => at(role).flatMap((c) => c.body).filter((p) => p.type === type).length;
  const distance = SOURCES[id] - 25;
  return { id, distance, haul: distance, full: false, miners: at('miner').length, maxMiners: 3, minerWork: 5, missingWork: Math.max(0, 5 - parts('miner', WORK)), energyPerTick: Math.min(10, 2 * parts('miner', WORK)), carry: parts('hauler', CARRY) };
});
const own = (over = {}) => nextCreep({
  sources: settle.relieve(Game.rooms[YOUNG], seen()), harvesters: 0, builders: 0, upgraders: 1, upgraderWork: 99, mostWork: 8, way: 10, upkeep: 0, level: 2, places: 0, rear: 0, pile: 0, energy: 300, hasSites: false, towerSite: false, several: true, ...over,
}, 300);
const orders = (it) => it && [it.as || it.role, it.source];
const staffed = () => { for (const id in SOURCES) { creep('miner', id); creep('hauler', id, { carry: NEED.near, move: NEED.near }); } };

test('a grown home sends miners and haulers as big as it can pay for, until the young one is at level 4', () => {
  world();
  const first = tick();
  assert.deepEqual([first.role, first.as, first.source, first.room, first.body.length], ['settler', 'miner', 'near', YOUNG, 8]);
  coming('miner', 'near');
  const second = tick();
  assert.deepEqual(orders(second), ['hauler', 'near']);
  assert.equal(second.body.filter((p) => p === CARRY).length, NEED.near);
  coming('hauler', 'near');
  assert.deepEqual(orders(tick()), ['miner', 'far']);
  coming('miner', 'far');
  assert.deepEqual(orders(tick()), ['hauler', 'far']);
  coming('hauler', 'far', { carry: NEED.far });
  assert.equal(tick(), null);
  for (const level of [3, 4]) {
    world({ level, capacity: 650 });
    assert.equal(tick()?.role, level === 3 ? 'settler' : undefined);
    assert.equal(Boolean(Memory.settle.rooms[YOUNG].help), level === 3);
  }
});

test('with two rooms, more CPU, or a grown home that can not pay for the miner nobody helps', () => {
  world();
  delete Game.rooms.B;
  assert.equal(tick(), null);
  world({ limit: 100 });
  assert.equal(tick(), null);
  world({ grown: { capacity: 600 } });
  assert.equal(tick(), null);
  assert.equal(Memory.settle.rooms[YOUNG].help, undefined);
});

test('a creep of the help counts no crew, so the help does not rest', () => {
  world();
  settle.ordered('A', tick());
  assert.equal(Memory.settle.rooms[YOUNG].crews, undefined);
});

test('a small miner at a source gets a big one beside it, and a miner about to die is replaced once', () => {
  world();
  creep('miner', 'near', { work: 2, carry: 1, move: 1 });
  assert.deepEqual(orders(tick()), ['miner', 'near']);
  world();
  staffed();
  creep('hauler', 'far');
  Object.values(Game.creeps)[0].ticksToLive = 420; // the next one walks 400 ticks and takes 24 to spawn
  assert.deepEqual(orders(tick()), ['miner', 'near']);
  coming('miner', 'near');
  assert.equal(tick(), null);
  assert.equal(own(), null);
});

test('only the home of the far room sends, and of two that know a room nearby the second sees what the first ordered', () => {
  world();
  tick();
  assert.equal(wish('B'), null);
  world();
  delete Memory.settle;
  for (const home of ['A', 'B']) Memory.remote[home][YOUNG] = { seen: 1, sources: {}, controller: { x: 25, y: 30, distance: 60, made: 1, path: [] } };
  Game.time++;
  assert.deepEqual(orders(wish('A')), ['miner', 'near']);
  coming('miner', 'near');
  assert.deepEqual(orders(wish('B')), ['hauler', 'near']);
});

test('the young home leaves what is missing to the help, but not a source without a miner or a hauler', () => {
  world();
  tick();
  assert.equal(own().role, 'harvester'); // nobody lives there
  creep('miner', 'near');
  assert.equal(own().role, 'harvester');
  creep('hauler', 'near', { carry: 1, move: 1 });
  assert.deepEqual(orders(own()), ['miner', 'far']);
  creep('miner', 'far', { work: 2, carry: 1, move: 1 });
  assert.deepEqual(orders(own()), ['hauler', 'far']);
  creep('hauler', 'far', { carry: 1, move: 1 });
  assert.equal(own(), null);
});

test('creeps on the way are counted where one of theirs works, and are no supply', () => {
  world();
  for (const id in SOURCES) { coming('miner', id); coming('hauler', id); }
  tick();
  assert.equal(own().role, 'harvester'); // it lost every creep: 400 ticks are too long to wait
  for (const id in SOURCES) { creep('miner', id, { work: 2, carry: 1, move: 1 }); creep('hauler', id, { carry: 1, move: 1 }); }
  Game.time += 10; // the help is over, and they still come
  assert.equal(own(), null);
});

test('what stays missing for 300 ticks the young home orders itself, and waits afresh once it came', () => {
  world();
  staffed();
  tick();
  assert.equal(own(), null); // the far source lacks haulers
  for (let i = 0; i < 299; i++) tick();
  assert.equal(own(), null);
  tick();
  assert.deepEqual(orders(own()), ['hauler', 'far']);
  const sent = coming('hauler', 'far');
  assert.equal(own(), null);
  delete Game.creeps[Object.keys(Game.creeps).find((name) => Game.creeps[name] === sent)];
  tick();
  assert.equal(own(), null);
});

test('with a closed way, a low bucket, or a grown home without a spawn or under attack the young home orders for itself', () => {
  const cases = {
    closed: () => (Memory.scouting = { X: { seen: Game.time, owner: 'other' } }),
    bucket: () => (Game.cpu.bucket = 4000),
    spawn: () => room('A', { spawn: false }),
    attack: () => room('A', { towers: false }),
  };
  for (const [name, spoil] of Object.entries(cases)) {
    world();
    staffed();
    tick();
    assert.equal(own(), null, name);
    globalThis.PathFinder = { CostMatrix: class {}, search: () => ({ path: [], incomplete: true }) };
    spoil();
    for (let i = 0; i < 3; i++) assert.equal(tick(), null, name);
    assert.deepEqual(orders(own()), ['hauler', 'far'], name);
  }
});

test('with two rooms the sources stay as the survey saw them', () => {
  world();
  delete Game.rooms.B;
  coming('miner', 'near');
  const sources = seen();
  assert.equal(settle.relieve(Game.rooms[YOUNG], sources), sources);
});

test('with plenty of energy a young home of a crowded colony gets four builders, and with two rooms eight', () => {
  world();
  staffed();
  coming('hauler', 'far', { carry: NEED.far });
  const builds = (builders, level = 2) => own({ hasSites: true, builders, level, pile: 1000, remoteIncome: 1 })?.role;
  assert.deepEqual([builds(3), builds(4), builds(4, 4)], ['builder', undefined, 'builder']);
  delete Game.rooms.B;
  creep('hauler', 'far', { carry: NEED.far });
  assert.deepEqual([builds(7), builds(8)], ['builder', undefined]);
});
