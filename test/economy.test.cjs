const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

// Screeps modules load each other by bare name.
process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();

// What stands on each tile, by "x,y".
const tiles = {};
Object.assign(globalThis, {
  WORK: 'work', CARRY: 'carry', RESOURCE_ENERGY: 'energy', STRUCTURE_TOWER: 'tower', STRUCTURE_CONTAINER: 'container', FIND_STRUCTURES: 'allStructures', FIND_CONSTRUCTION_SITES: 'allSites',
  FIND_MY_CREEPS: 'creeps', FIND_SOURCES: 'sources', FIND_MY_CONSTRUCTION_SITES: 'mySites', FIND_DROPPED_RESOURCES: 'dropped',
  FIND_MY_SPAWNS: 'spawns', TERRAIN_MASK_WALL: 1, OBSTACLE_OBJECT_TYPES: ['creep', 'spawn', 'extension'],
  LOOK_STRUCTURES: 'structures', LOOK_CONSTRUCTION_SITES: 'sites',
  PathFinder: { search: () => ({ incomplete: false }) },
  RoomPosition: class {
    constructor(x, y) { Object.assign(this, { x, y }); }
    getRangeTo(t) { return Math.max(Math.abs(t.x - this.x), Math.abs(t.y - this.y)); }
    findPathTo(t) { return new Array(this.getRangeTo(t)); }
    findInRange() { return []; }
    lookFor(type) { return (tiles[`${this.x},${this.y}`] || {})[type] || []; }
  },
});
const { dropSpot, dropRing, rearPlaces, sourceContainer } = require('economy');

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

test('the second row is in upgrade range, beside a place, and never beside the drop spot or a hauler tile', () => {
  for (const key in tiles) delete tiles[key];
  const check = (r) => {
    const { haulers, places } = dropRing(r);
    const rear = rearPlaces(r);
    for (const tile of rear) {
      assert.equal(dropSpot(r).getRangeTo(tile), 2);
      assert.ok(tile.getRangeTo(r.controller.pos) <= 3);
      assert.ok(places.some((p) => p.getRangeTo(tile) === 1));
      assert.ok(haulers.every((h) => h.getRangeTo(tile) > 1));
      assert.ok(![...haulers, ...places].some((p) => p.x === tile.x && p.y === tile.y));
    }
    return rear;
  };
  const free = check(room('rear'));
  assert.equal(free.length, 1);
  // What is built on or walled off is left out.
  assert.deepEqual(check(walled('rear', at(free))), []);
  put(free[0], 'sites', 'extension');
  assert.deepEqual(check(room('rear')), []);
});

test('a second-row tile that no upgrader can walk to past a full first row is left out', (t) => {
  for (const key in tiles) delete tiles[key];
  let taken;
  t.mock.method(PathFinder, 'search', (from, goal, { roomCallback }) => {
    taken = roomCallback().tiles;
    return { incomplete: true };
  });
  PathFinder.CostMatrix = class {
    constructor() { this.tiles = []; }
    set(x, y) { this.tiles.push({ x, y }); }
  };
  const r = { ...room('shut'), find: (what) => (what === 'spawns' ? [{ pos: new RoomPosition(20, 10) }] : []) };
  assert.deepEqual(rearPlaces(r), []);
  assert.deepEqual(at(taken), at(dropRing(r).places));
  // Searched once, not on every tick.
  rearPlaces(r);
  assert.equal(PathFinder.search.mock.callCount(), 1);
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
