const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

// Screeps modules load each other by bare name.
process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();

// What stands on each tile, by "x,y".
const tiles = {};
Object.assign(globalThis, {
  WORK: 'work', CARRY: 'carry', RESOURCE_ENERGY: 'energy', STRUCTURE_TOWER: 'tower', STRUCTURE_CONTAINER: 'container', STRUCTURE_ROAD: 'road', FIND_STRUCTURES: 'allStructures',
  FIND_MY_CREEPS: 'creeps', FIND_SOURCES: 'sources', FIND_MY_CONSTRUCTION_SITES: 'mySites', FIND_DROPPED_RESOURCES: 'dropped',
  FIND_MY_SPAWNS: 'spawns', TERRAIN_MASK_WALL: 1, OBSTACLE_OBJECT_TYPES: ['creep', 'spawn', 'extension'],
  LOOK_STRUCTURES: 'structures', LOOK_CONSTRUCTION_SITES: 'sites',
  RoomPosition: class {
    constructor(x, y) { Object.assign(this, { x, y }); }
    getRangeTo(t) { return Math.max(Math.abs(t.x - this.x), Math.abs(t.y - this.y)); }
    findPathTo(t) { return new Array(this.getRangeTo(t)); }
    findInRange() { return []; }
    lookFor(type) { return (tiles[`${this.x},${this.y}`] || {})[type] || []; }
  },
});
const { dropSpot, dropRing, sourceContainer, survey } = require('economy');

const room = (name) => ({
  name,
  controller: { level: 2, pos: new RoomPosition(10, 10) },
  find: () => [{ pos: new RoomPosition(20, 10) }],
  getTerrain: () => ({ get: () => 0 }),
});
const put = (pos, type, structureType) => (tiles[`${pos.x},${pos.y}`] = { [type]: [{ structureType }] });

test('the drop spot is never a tile with a blocking structure or site', () => {
  for (const type of ['structures', 'sites']) {
    for (const key in tiles) delete tiles[key];
    const first = dropSpot(room(`fresh-${type}`));
    put(first, type, 'extension');
    const next = dropSpot(room(`built-${type}`));
    assert.notDeepEqual(next, first);
    assert.equal(next.getRangeTo({ x: 10, y: 10 }), 2);
  }
});

test('a drop spot that is built on later is picked again', () => {
  for (const key in tiles) delete tiles[key];
  const r = room('cached');
  const first = dropSpot(r);
  put(first, 'sites', 'extension');
  assert.notDeepEqual(dropSpot(r), first);
});

test('a road or container does not move the drop spot', () => {
  for (const key in tiles) delete tiles[key];
  const first = dropSpot(room('bare'));
  put(first, 'structures', 'road');
  assert.deepEqual(dropSpot(room('road')), first);
});

// The spawn is east of the controller, so the spot is east too and the haulers' side is x = 13.
const at = (list) => list.map((p) => `${p.x},${p.y}`).sort();
const walled = (name, walls) => ({ ...room(name), getTerrain: () => ({ get: (x, y) => (walls.includes(`${x},${y}`) ? 1 : 0) }) });

test('two tiles on the spawn side of the drop spot are kept for haulers', () => {
  for (const key in tiles) delete tiles[key];
  const r = room('ring');
  const spot = dropSpot(r);
  const { haulers, places } = dropRing(r);
  assert.equal(haulers.length, 2);
  assert.equal(places.length, 6);
  for (const tile of [...haulers, ...places]) assert.equal(spot.getRangeTo(tile), 1);
  assert.ok(haulers.every((t) => t.x === spot.x + 1));
  assert.ok(!at(places).some((p) => at(haulers).includes(p)));
});

test('walls and buildings in the ring cost the upgraders places, not the haulers', () => {
  for (const key in tiles) delete tiles[key];
  const spot = dropSpot(room('walls')); // cached by name, so the walls below don't move it
  const walls = [-1, 0, 1].map((dy) => `${spot.x + 1},${spot.y + dy}`);
  put({ x: spot.x, y: spot.y - 1 }, 'structures', 'extension');
  const { haulers, places } = dropRing(walled('walls', walls));
  const { x, y } = spot;
  assert.deepEqual(at([...haulers, ...places]), at([{ x, y: y + 1 }, { x: x - 1, y: y - 1 }, { x: x - 1, y }, { x: x - 1, y: y + 1 }]));
  assert.equal(haulers.length, 2);
  assert.ok(at(haulers).includes(`${x},${y + 1}`)); // the open tile nearest to the spawn
});

test('with only two open tiles the upgrader stands on the spot itself', () => {
  for (const key in tiles) delete tiles[key];
  const r = room('narrow');
  const spot = dropSpot(r);
  const { haulers, places } = dropRing(r);
  for (const p of places) put(p, 'structures', 'extension');
  assert.deepEqual(at(dropRing(r).haulers), at(haulers));
  assert.deepEqual(at(dropRing(r).places), at([spot]));
});

test('the survey adds up the miners of a source and counts its open tiles', () => {
  for (const key in tiles) delete tiles[key];
  const miner = (work, ticksToLive) => ({ memory: { role: 'miner', source: 's' }, ticksToLive, body: new Array(work).fill({ type: 'work' }) });
  const look = (creeps, walls = []) => {
    const r = walled('survey', walls);
    const found = { spawns: [{ pos: new RoomPosition(20, 10) }], creeps, mySites: [], sources: [{ id: 's', pos: new RoomPosition(30, 30) }] };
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

test('the container on the drop spot is never taken for the one of a source beside it', () => {
  for (const key in tiles) delete tiles[key];
  const r = room('beside');
  const spot = dropSpot(r);
  const at = (x, y) => ({ structureType: 'container', pos: { x, y, isEqualTo: (t) => t.x === x && t.y === y } });
  const source = (list) => ({ room: r, pos: { findInRange: () => list } });
  const own = at(spot.x + 2, spot.y);
  assert.equal(sourceContainer(source([at(spot.x, spot.y)])), undefined);
  assert.equal(sourceContainer(source([at(spot.x, spot.y), own])), own);
});

test('a site at a source asks for builders only when no miner there can build it', () => {
  for (const key in tiles) delete tiles[key];
  const r = room('own-site');
  const site = { id: 'site', structureType: 'container', pos: { isEqualTo: () => false } };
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
  site.structureType = 'road';
  assert.equal(hasSites(['work', 'move']), false);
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
