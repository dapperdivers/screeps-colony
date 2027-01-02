const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

// Screeps modules load each other by bare name.
process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();

// What stands on each tile, by "x,y".
const tiles = {};
Object.assign(globalThis, {
  Game: { rooms: {}, map: { describeExits: () => ({}) } }, Memory: {},
  WORK: 'work', CARRY: 'carry', RESOURCE_ENERGY: 'energy', STRUCTURE_TOWER: 'tower', STRUCTURE_CONTAINER: 'container', FIND_STRUCTURES: 'allStructures',
  FIND_MY_CREEPS: 'creeps', FIND_SOURCES: 'sources', FIND_MY_CONSTRUCTION_SITES: 'mySites', FIND_DROPPED_RESOURCES: 'dropped',
  FIND_MY_SPAWNS: 'spawns', TERRAIN_MASK_WALL: 1, TERRAIN_MASK_SWAMP: 2, MOVE: 'move', CLAIM: 'claim', TOUGH: 'tough', RANGED_ATTACK: 'ranged_attack', OBSTACLE_OBJECT_TYPES: ['creep', 'spawn', 'extension'],
  LOOK_STRUCTURES: 'structures', LOOK_CONSTRUCTION_SITES: 'sites',
  PathFinder: { search: () => ({ incomplete: false }) },
  RoomPosition: class {
    constructor(x, y) { Object.assign(this, { x, y }); }
    getRangeTo(t) { return Math.max(Math.abs(t.x - this.x), Math.abs(t.y - this.y)); }
    findPathTo(t) {
      const toward = (from, to, i) => from + Math.sign(to - from) * Math.min(i, Math.abs(to - from));
      return Array.from({ length: this.getRangeTo(t) }, (_, i) => ({ x: toward(this.x, t.x, i + 1), y: toward(this.y, t.y, i + 1) }));
    }
    findInRange() { return []; }
    lookFor(type) { return (tiles[`${this.x},${this.y}`] || {})[type] || []; }
  },
});
const { dropSpot } = require('economy');
const { survey, replaceAhead } = require('survey');
const { nextCreep } = require('spawning');
const remote = require('remote');
const upgraderRole = require('role.upgrader');

const room = (name) => ({
  name,
  controller: { level: 2, pos: new RoomPosition(10, 10) },
  find: () => [{ pos: new RoomPosition(20, 10) }],
  getTerrain: () => ({ get: () => 0 }),
});
const put = (pos, type, structureType) => (tiles[`${pos.x},${pos.y}`] = { [type]: [{ structureType }] });
const walled = (name, walls) => ({ ...room(name), getTerrain: () => ({ get: (x, y) => (walls.includes(`${x},${y}`) ? 1 : 0) }) });

test('the survey adds up the miners of a source and counts its open tiles', () => {
  for (const key in tiles) delete tiles[key];
  const miner = (work, ticksToLive) => ({ memory: { role: 'miner', source: 's' }, ticksToLive, body: new Array(work).fill({ type: 'work' }) });
  const look = (creeps, walls = []) => {
    const r = walled('survey', walls);
    const found = { spawns: [{ pos: new RoomPosition(20, 10) }], creeps, mySites: [], sources: [{ id: 's', room: r, pos: new RoomPosition(30, 30) }] };
    r.find = (what) => found[what];
    return survey(r, found.spawns[0]).sources[0];
  };
  const two = look([miner(2, 1000), miner(2, 1000)]);
  assert.deepEqual([two.miners, two.missingWork, two.energyPerTick, two.maxMiners], [2, 1, 8, 3]);
  // One is due for replacement: it still mines, but its WORK is ordered again.
  const old = look([miner(2, 5), miner(3, 1000)]);
  assert.deepEqual([old.miners, old.missingWork, old.energyPerTick], [1, 2, 10]);
  assert.equal(look([miner(5, 5), miner(5, 1000)]).energyPerTick, 10);
  const walls = ['29,29', '29,30', '29,31', '30,29', '30,31', '31,29'];
  assert.equal(look([], walls).maxMiners, 2);
});

test('energy in the container on the drop spot counts as waiting for upgraders', () => {
  for (const key in tiles) delete tiles[key];
  const r = room('stored');
  const spawn = { pos: new RoomPosition(20, 10) };
  const found = { spawns: [spawn], creeps: [], mySites: [], sources: [] };
  r.find = (what) => found[what];
  assert.equal(survey(r, spawn).pile, 0);
  const spot = dropSpot(r);
  tiles[`${spot.x},${spot.y}`] = { structures: [{ structureType: 'container', store: { energy: 700 } }] };
  assert.equal(survey(r, spawn).pile, 700);
});

test('the survey counts the tiles of the second row, and none where the neighbors offer little', (t) => {
  for (const key in tiles) delete tiles[key];
  const r = room('rear');
  const spawn = { pos: new RoomPosition(20, 10) };
  const found = { spawns: [spawn], creeps: [], mySites: [], sources: [] };
  r.find = (what) => found[what];
  const poor = t.mock.method(remote, 'poorNeighbors', () => false);
  assert.ok(survey(r, spawn).rear > 0);
  poor.mock.mockImplementation(() => true);
  assert.equal(survey(r, spawn).rear, 0);
});

test('a site at a source asks for builders only when no miner there can build it', () => {
  for (const key in tiles) delete tiles[key];
  const r = room('own-site');
  const site = { id: 'site', structureType: 'container', pos: { isEqualTo: () => false }, store: { getFreeCapacity: () => 100 } };
  const source = { id: 's', room: r, pos: Object.assign(new RoomPosition(30, 30), { findInRange: () => [site] }) };
  const spawn = { pos: new RoomPosition(20, 10) };
  const hasSites = (body) => {
    const creeps = [{ memory: { role: 'miner', source: 's' }, ticksToLive: 1000, body: body.map((type) => ({ type })) }];
    const found = { spawns: [spawn], creeps, mySites: [site], sources: [source] };
    r.find = (what) => found[what];
    return survey(r, spawn).hasSites;
  };
  assert.equal(hasSites(['work', 'carry', 'move']), false);
  assert.equal(hasSites(['work', 'move']), true);
  // A miner that empties the source carries to repair: builders still help it.
  assert.equal(hasSites(['work', 'work', 'work', 'work', 'work', 'carry', 'move']), true);
});

test('the survey says of each source whether its container is full', () => {
  for (const key in tiles) delete tiles[key];
  const r = room('full');
  const full = (free) => {
    const container = { structureType: 'container', pos: { isEqualTo: () => false }, store: { getFreeCapacity: () => free } };
    const source = { id: 's', room: r, pos: Object.assign(new RoomPosition(30, 30), { findInRange: () => (free === null ? [] : [container]) }) };
    const found = { spawns: [{ pos: new RoomPosition(20, 10) }], creeps: [], mySites: [], sources: [source] };
    r.find = (what) => found[what];
    return survey(r, found.spawns[0]).sources[0].full;
  };
  assert.deepEqual([full(0), full(50), full(null)], [true, false, false]);
});

test('haulers are sized for the way to the spawn until upgraders wait at the controller', () => {
  for (const key in tiles) delete tiles[key];
  const r = room('trips');
  const spawn = { pos: new RoomPosition(28, 30) };
  const distance = (creeps) => {
    const found = { spawns: [spawn], creeps, mySites: [], sources: [{ id: 'trips', room: r, pos: new RoomPosition(30, 30) }] };
    r.find = (what) => found[what];
    return survey(r, spawn).sources[0].distance;
  };
  assert.equal(distance([]), 2);
  assert.ok(distance([{ memory: { role: 'upgrader' }, body: [] }]) > 15);
});

test('a miner with a longer walk is replaced earlier', () => {
  assert.ok(replaceAhead(40, 2) > replaceAhead(10, 2));
});

// The survey of a room whose spawn is `way` tiles from the drop spot, all of them `terrain`, with these upgraders.
const upgrading = (name, upgraders, terrain = 0, way = 20) => {
  for (const key in tiles) delete tiles[key];
  const r = room(name);
  const spot = dropSpot(r);
  r.getTerrain = () => ({ get: () => terrain });
  const spawn = { pos: new RoomPosition(spot.x + way, spot.y) };
  const found = { spawns: [spawn], creeps: upgraders, mySites: [], sources: [] };
  r.find = (what) => found[what];
  return survey(r, spawn);
};
// 7 WORK, 1 CARRY, 1 MOVE: 27 ticks to spawn, and 7 for every plain tile of the way.
const upgrader = (ticksToLive, moves = 1) => ({
  memory: { role: 'upgrader' },
  ticksToLive,
  body: [...new Array(7).fill('work'), 'carry', ...new Array(moves).fill('move')].map((type) => ({ type })),
});

test('an upgrader that is due for replacement is not counted, one in the spawn is', () => {
  const count = (...upgraders) => {
    const colony = upgrading('due', upgraders);
    return [colony.upgraders, colony.upgraderWork, colony.way];
  };
  assert.deepEqual(count(upgrader(168)), [1, 7, 20]);
  assert.deepEqual(count(upgrader(167)), [0, 0, 20]);
  assert.deepEqual(count(upgrader(undefined)), [1, 7, 20]);
  // Two MOVE walk twice as fast: 30 ticks to spawn and 4 for every tile.
  assert.deepEqual(count(upgrader(111, 2)), [1, 7, 20]);
  assert.deepEqual(count(upgrader(110, 2)), [0, 0, 20]);
});

test('swamp on the way makes an upgrader due sooner, but never more than 500 ticks ahead', () => {
  assert.equal(upgrading('swamp', [upgrader(300)], 2, 10).way, 50);
  assert.equal(upgrading('swamp', [upgrader(300)], 2, 10).upgraders, 0);
  assert.equal(upgrading('plain', [upgrader(300)], 0, 10).upgraders, 1);
  assert.equal(upgrading('deep-swamp', [upgrader(501)], 2, 30).upgraders, 1);
  assert.equal(upgrading('deep-swamp', [upgrader(500)], 2, 30).upgraders, 0);
});

test('one replacement is ordered for the last upgrader, and none early for upgraders that stay', () => {
  const order = (upgraders, energyPerTick = 30) => {
    const colony = upgrading('order', upgraders);
    const sources = [{ id: 's', distance: 10, miners: 1, maxMiners: 3, missingWork: 0, energyPerTick, carry: 20 }];
    return nextCreep({ ...colony, sources, pile: 900, places: 3 }, 800);
  };
  assert.equal(order([upgrader(100)]).role, 'upgrader');
  // Its 7 WORK take the 6 energy per tick that are mined.
  assert.equal(order([upgrader(100), upgrader(undefined)], 6), null);
  const staying = [upgrader(1000), upgrader(1000), upgrader(1000)];
  assert.equal(order(staying), null);
  assert.equal(order([...staying.slice(1), upgrader(100)]).role, 'upgrader');
});

test('where the creeps\' cost comes off, the survey adds up what keeps the home\'s living creeps replaced', (t) => {
  for (const key in tiles) delete tiles[key];
  Object.assign(globalThis, { CREEP_LIFE_TIME: 1500, CREEP_CLAIM_LIFE_TIME: 600, BODYPART_COST: { work: 100, move: 50, claim: 600 } });
  const before = Game.creeps;
  const body = (...types) => types.map((type) => ({ type }));
  Game.creeps = {
    here: { name: 'here', memory: {}, room: { name: 'upkeep' }, body: body('work', 'work', 'work', 'move', 'move', 'move') }, // 450 / 1500
    remote: { name: 'remote', memory: { home: 'upkeep' }, room: { name: 'far' }, body: body('claim', 'move') }, // 650 / 600
    other: { name: 'other', memory: { home: 'far' }, room: { name: 'upkeep' }, body: body('work') },
  };
  const r = room('upkeep');
  const found = { spawns: [{ pos: new RoomPosition(20, 10) }], creeps: [], mySites: [], sources: [] };
  r.find = (what) => found[what];
  const shares = t.mock.method(upgraderRole, 'shares', () => true);
  assert.equal(survey(r, found.spawns[0]).upkeep, 450 / 1500 + 650 / 600);
  // One that died is forgotten: its name is worked out anew.
  const { here } = Game.creeps;
  delete Game.creeps.here;
  Game.time++;
  assert.equal(survey(r, found.spawns[0]).upkeep, 650 / 600);
  Game.creeps.here = { ...here, body: body('work') };
  Game.time++;
  assert.equal(survey(r, found.spawns[0]).upkeep, 650 / 600 + 100 / 1500);
  shares.mock.mockImplementation(() => false);
  assert.equal(survey(r, found.spawns[0]).upkeep, undefined);
  Game.creeps = before;
});

// The survey of a room at level 5 whose one source is `tiles` straight tiles from the spawn, with `swamp` of them swamp,
// and with a miner of 5 WORK that dies in `ticksToLive`. The drop spot at the controller is 19 or so from x 15.
const swampWay = (name, { length = 20, swamp = 0, ticksToLive = 1000, upgraders = [] } = {}) => {
  for (const key in tiles) delete tiles[key];
  const r = room(name);
  r.controller.level = 5;
  r.getTerrain = () => ({ get: (x, y) => (y === 30 && x > 10 && x <= 10 + swamp ? 2 : 0) });
  const spawn = { pos: new RoomPosition(10, 30) };
  const miner = { memory: { role: 'miner', source: name }, ticksToLive, body: ['work', 'work', 'work', 'work', 'work', 'move'].map((type) => ({ type })) };
  const source = { id: name, room: r, pos: new RoomPosition(10 + length, 30) };
  const found = { spawns: [spawn], creeps: [miner, ...upgraders], mySites: [], sources: [source] };
  r.find = (what) => found[what];
  return survey(r, spawn).sources[0];
};
const several = (t, value) => t.mock.method(remote, 'spread', () => value);

test('with several rooms a way through swamp orders the next miner sooner, and plains stay as they were', (t) => {
  globalThis.CREEP_LIFE_TIME = 1500;
  several(t, true);
  // 3 * 6 ticks to spawn and 5 for each of the 20 tiles: due at 118. 4 swamp tiles add 80.
  assert.equal(swampWay('plain', { ticksToLive: 119 }).miners, 1);
  assert.equal(swampWay('plain-due', { ticksToLive: 118 }).miners, 0);
  assert.equal(swampWay('swampy', { swamp: 4, ticksToLive: 199 }).miners, 1);
  assert.equal(swampWay('swampy-due', { swamp: 4, ticksToLive: 198 }).miners, 0);
});

test('a source far away in swamp does not order miners without end', (t) => {
  globalThis.CREEP_LIFE_TIME = 1500;
  several(t, true);
  assert.equal(swampWay('endless', { length: 39, swamp: 39, ticksToLive: 751 }).miners, 1);
});

test('the hauler is sized for swamp by the loaded way only', (t) => {
  several(t, true);
  const plain = swampWay('haul-plain');
  assert.deepEqual([plain.distance, plain.haul], [20, 20]);
  // A round trip is 2 * 20 + 4 * 4 ticks, as for 28 plain tiles. The sources are still sorted by their steps.
  const swampy = swampWay('haul-swamp', { swamp: 4 });
  assert.deepEqual([swampy.distance, swampy.haul], [20, 28]);
});

test('with one room swamp changes nothing', (t) => {
  globalThis.CREEP_LIFE_TIME = 1500;
  several(t, false);
  // Without the swamp this miner is due at 118: it stays, and the hauler is sized by the steps.
  const s = swampWay('one-room', { swamp: 4, ticksToLive: 119 });
  assert.deepEqual([s.minerWork, s.miners, s.haul], [5, 1, 20]);
});

test('where the drop spot is farther than the spawn, a little swamp does not delay the next miner', (t) => {
  globalThis.CREEP_LIFE_TIME = 1500;
  several(t, true);
  const over = { length: 5, swamp: 1, upgraders: [upgrader(1000)] };
  const { distance } = swampWay('spot-lead', over);
  assert.ok(distance > 15, `${distance}`);
  // The plain lead to the drop spot is 18 + 5 per tile, the swamp lead to the spawn only 63.
  const lead = 18 + 5 * distance;
  assert.equal(swampWay('spot-lasting', { ...over, ticksToLive: lead + 1 }).miners, 1);
  assert.equal(swampWay('spot-due', { ...over, ticksToLive: lead }).miners, 0);
});

test('the hauler is sized for the way to the drop spot where upgraders wait and it is the longer one', (t) => {
  several(t, true);
  const s = swampWay('spot-haul', { length: 5, upgraders: [upgrader(1000)] });
  assert.ok(s.distance > 15, `${s.distance}`);
  assert.equal(s.haul, s.distance);
});
