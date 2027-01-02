const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

// Screeps modules load each other by bare name.
process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();

// What stands on each tile, by "x,y".
const tiles = {};
Object.assign(globalThis, {
  Memory: {},
  Game: { time: 1 },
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
const economy = require('economy');
const { dropSpot, dropRing, rearPlaces, sourceContainer } = economy;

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
  Game.time++; // a site created in one tick is seen in the next
  assert.notDeepEqual(dropSpot(r), first);
});

test('the drop spot and the ring around it are worked out once per room and tick', () => {
  for (const key in tiles) delete tiles[key];
  const r = room('once');
  const [ring, rear] = [dropRing(r), rearPlaces(r)];
  assert.equal(dropRing(r), ring);
  assert.equal(rearPlaces(r), rear);
  Game.time++;
  assert.notEqual(dropRing(r), ring);
  assert.deepEqual(dropRing(r), ring);
});

test('two rooms at the same tick get their own answers', () => {
  for (const key in tiles) delete tiles[key];
  const here = room('twin-a');
  const there = { ...room('twin-b'), controller: { level: 2, pos: new RoomPosition(30, 30) } };
  const [a, b] = [dropRing(here), dropRing(there)];
  assert.notDeepEqual(a, b);
  assert.equal(dropRing(here), a);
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
  Game.time++;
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

// Spawns in a level `level` room, in the order that find gives them.
function withSpawns(spawns, { level = 7, at } = {}) {
  globalThis.Memory = at ? { homes: { R: { at } } } : {};
  globalThis.CONTROLLER_STRUCTURES = { spawn: { 6: 1, 7: 2, 8: 3 } };
  globalThis.STRUCTURE_SPAWN = 'spawn';
  return { name: 'R', controller: { level }, find: () => spawns };
}
const spawnAt = (id, x, active = true) => ({ id, pos: { x, y: 1 }, isActive: () => active });

test('the main spawn is the one at the kept place, else the one with the lowest id, in any order of find', () => {
  const [a, b] = [spawnAt('a', 1), spawnAt('b', 2)];
  for (const spawns of [[a, b], [b, a]]) {
    assert.equal(economy.mainSpawn(withSpawns(spawns)), a);
    assert.equal(economy.mainSpawn(withSpawns(spawns, { at: b.pos })), b); // the second one has the lower id
    assert.equal(economy.mainSpawn(withSpawns(spawns, { at: { x: 40, y: 40 } })), a);
    assert.deepEqual(economy.workingSpawns(withSpawns(spawns, { at: b.pos })), [b, a]);
  }
  assert.equal(economy.mainSpawn(withSpawns([])), undefined);
});

test('with more spawns than the level allows, only those that are on are used, also when the main one is off', () => {
  const [main, other] = [spawnAt('a', 1, false), spawnAt('b', 2)];
  assert.deepEqual(economy.workingSpawns(withSpawns([main, other], { level: 6, at: main.pos })), [other]);
  assert.equal(economy.mainSpawn(withSpawns([main, other], { level: 6, at: main.pos })), main);
  // Within the limit nothing is asked.
  const unasked = [{ id: 'a', pos: { x: 1, y: 1 } }, { id: 'b', pos: { x: 2, y: 1 } }];
  assert.equal(economy.workingSpawns(withSpawns(unasked)).length, 2);
});
