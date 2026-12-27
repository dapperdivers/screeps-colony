const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

// Screeps modules load each other by bare name.
process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();

// What stands on each tile, by "x,y".
const tiles = {};
Object.assign(globalThis, {
  FIND_MY_SPAWNS: 'spawns', TERRAIN_MASK_WALL: 1, OBSTACLE_OBJECT_TYPES: ['creep', 'spawn', 'extension'],
  LOOK_STRUCTURES: 'structures', LOOK_CONSTRUCTION_SITES: 'sites',
  RoomPosition: class {
    constructor(x, y) { Object.assign(this, { x, y }); }
    getRangeTo(t) { return Math.max(Math.abs(t.x - this.x), Math.abs(t.y - this.y)); }
    lookFor(type) { return (tiles[`${this.x},${this.y}`] || {})[type] || []; }
  },
});
const { dropSpot } = require('economy');

const room = (name) => ({
  name,
  controller: { pos: new RoomPosition(10, 10) },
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
