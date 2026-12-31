const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

// Screeps modules load each other by bare name.
process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();

// What stands on each tile, by "x,y".
const tiles = {};
Object.assign(globalThis, {
  Game: { rooms: {}, map: { describeExits: () => ({}) } }, Memory: {}, CREEP_LIFE_TIME: 1500,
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

test('a home miner is due 40 ticks sooner with several rooms of ours', (t) => {
  for (const key in tiles) delete tiles[key];
  const r = room('slack');
  const spread = (on) => t.mock.method(remote, 'slack', () => (on ? 40 : 0));
  const miners = (ticksToLive) => {
    const creeps = [{ memory: { role: 'miner', source: 's' }, ticksToLive, body: new Array(5).fill({ type: 'work' }) }];
    const found = { spawns: [{ pos: new RoomPosition(20, 10) }], creeps, mySites: [], sources: [{ id: 's', room: r, pos: new RoomPosition(30, 30) }] };
    r.find = (what) => found[what];
    return survey(r, found.spawns[0]).sources[0];
  };
  spread(false);
  const due = replaceAhead(miners(1000).distance, 5);
  assert.deepEqual([miners(due).miners, miners(due + 1).miners], [0, 1]);
  spread(true);
  assert.deepEqual([miners(due + 40).miners, miners(due + 41).miners], [0, 1]);
  // A home without creeps orders as before.
  const found = { spawns: [{ pos: new RoomPosition(20, 10) }], creeps: [], mySites: [], sources: [{ id: 's', room: r, pos: new RoomPosition(30, 30) }] };
  r.find = (what) => found[what];
  const empty = survey(r, found.spawns[0]).sources[0];
  assert.deepEqual([empty.miners, empty.carry, empty.missingWork], [0, 0, 5]);
});

test('a miner with a longer walk is replaced earlier', () => {
  assert.ok(replaceAhead(40, 2) > replaceAhead(10, 2));
  // With several rooms 40 ticks sooner, but never so much that it is due in the first half of its life.
  assert.equal(replaceAhead(10, 5, 40), replaceAhead(10, 5) + 40);
  assert.equal(replaceAhead(146, 5, 40), 750);
  assert.equal(replaceAhead(200, 5, 40), replaceAhead(200, 5));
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
    here: { memory: {}, room: { name: 'upkeep' }, body: body('work', 'work', 'work', 'move', 'move', 'move') }, // 450 / 1500
    remote: { memory: { home: 'upkeep' }, room: { name: 'far' }, body: body('claim', 'move') }, // 650 / 600
    other: { memory: { home: 'far' }, room: { name: 'upkeep' }, body: body('work') },
  };
  const r = room('upkeep');
  const found = { spawns: [{ pos: new RoomPosition(20, 10) }], creeps: [], mySites: [], sources: [] };
  r.find = (what) => found[what];
  const shares = t.mock.method(upgraderRole, 'shares', () => true);
  assert.equal(survey(r, found.spawns[0]).upkeep, 450 / 1500 + 650 / 600);
  shares.mock.mockImplementation(() => false);
  assert.equal(survey(r, found.spawns[0]).upkeep, undefined);
  Game.creeps = before;
});
