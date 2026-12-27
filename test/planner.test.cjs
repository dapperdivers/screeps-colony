const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

// Screeps modules load each other by bare name.
process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();

Object.assign(globalThis, {
  FIND_MY_SPAWNS: 'spawns', FIND_STRUCTURES: 'structures', FIND_CONSTRUCTION_SITES: 'sites', FIND_SOURCES: 'sources',
  STRUCTURE_EXTENSION: 'extension', STRUCTURE_TOWER: 'tower', TERRAIN_MASK_WALL: 1, OBSTACLE_OBJECT_TYPES: ['spawn', 'extension', 'tower'],
  CONTROLLER_STRUCTURES: { extension: { 1: 0, 2: 5, 3: 10 }, tower: { 1: 0, 2: 0, 3: 1 } },
  LOOK_STRUCTURES: 'structure', LOOK_CONSTRUCTION_SITES: 'site',
  RoomPosition: class {
    constructor(x, y) { Object.assign(this, { x, y }); }
    getRangeTo(t) { return Math.max(Math.abs(t.x - this.x), Math.abs(t.y - this.y)); }
    lookFor() { return []; }
  },
});
const economy = require('economy');
const { plan, run } = require('../src/planner.js');

const range = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const key = (p) => p.y * 50 + p.x;
const room = (extra = {}) => ({
  spawn: { x: 25, y: 25 },
  sources: [{ x: 10, y: 25 }, { x: 36, y: 12 }],
  controller: { x: 35, y: 35 },
  isWall: () => false,
  blocked: new Set([key({ x: 25, y: 25 })]),
  occupied: new Set(),
  count: 5,
  ...extra,
});

test('extensions go on a checkerboard around the spawn, never next to it', () => {
  const picked = plan(room());
  assert.equal(picked.length, 5);
  for (const p of picked) {
    assert.equal(range(p, { x: 25, y: 25 }), 2);
    assert.equal((p.x + p.y) % 2, 0);
  }
});

test('no extension is next to a source or the controller', () => {
  const sources = [{ x: 28, y: 25 }];
  const controller = { x: 22, y: 25 };
  const picked = plan(room({ sources, controller, count: 20 }));
  assert.equal(picked.length, 20);
  for (const p of picked) {
    for (const target of [controller, ...sources]) assert.ok(range(p, target) >= 2);
  }
});

test('occupied tiles and walls are skipped', () => {
  const occupied = new Set([key({ x: 23, y: 23 })]);
  const isWall = (x, y) => x === 27 && y === 27;
  const picked = plan(room({ occupied, isWall, count: 8 }));
  assert.ok(!picked.some((p) => (p.x === 23 && p.y === 23) || (p.x === 27 && p.y === 27)));
});

test('the only gap to a source stays open', () => {
  // A wall across the room with one gap, on a tile the checkerboard would otherwise use.
  const isWall = (x, y) => x === 23 && y !== 25 && y !== 23;
  const walled = (x, y) => isWall(x, y) || (x === 23 && y === 25);
  const picked = plan(room({ isWall: walled }));
  assert.equal(picked.length, 5);
  assert.ok(!picked.some((p) => p.x === 23 && p.y === 23));
});

function fakeRoom(level, structures = [], sites = [], controller = { x: 35, y: 35 }) {
  const created = [];
  const at = (x, y) => ({ pos: new RoomPosition(x, y) });
  const found = { spawns: [at(25, 25)], structures, sites, sources: [at(10, 25)] };
  return {
    created,
    name: `W${controller.x}N${controller.y}`,
    controller: { level, ...at(controller.x, controller.y) },
    find: (type) => found[type],
    getTerrain: () => ({ get: () => 0 }),
    createConstructionSite: (x, y, type) => created.push({ x, y, type }),
  };
}

test('built extensions and sites both count against the level limit', () => {
  const extension = (x, y) => ({ structureType: 'extension', pos: { x, y } });
  const r = fakeRoom(2, [extension(23, 23), extension(23, 25)], [extension(23, 27)]);
  run(r);
  assert.equal(r.created.length, 2);
  assert.ok(r.created.every((c) => c.type === 'extension'));
});

test('nothing is placed on the drop spot or the haulers\' tiles', () => {
  // The controller is 4 tiles from the spawn, so the drop spot is one of the nearest extension tiles.
  const r = fakeRoom(3, [], [], { x: 29, y: 25 });
  const spot = economy.dropSpot(r);
  assert.equal(range(spot, { x: 25, y: 25 }), 2);
  assert.equal((spot.x + spot.y) % 2, 0);
  run(r);
  assert.equal(r.created.length, 11); // a tower and 10 extensions
  for (const t of [spot, ...economy.dropRing(r).haulers]) assert.ok(!r.created.some((c) => c.x === t.x && c.y === t.y));
});

test('nothing is placed at level 1', () => {
  const r = fakeRoom(1);
  run(r);
  assert.equal(r.created.length, 0);
});

test('level 3 gets one tower, placed before the extensions and beside the spawn', () => {
  const r = fakeRoom(3);
  run(r);
  assert.deepEqual(r.created.map((c) => c.type), ['tower', ...new Array(10).fill('extension')]);
  assert.equal(range(r.created[0], { x: 25, y: 25 }), 2);
  assert.equal(new Set(r.created.map(key)).size, 11);
});

test('a second tower is not placed, and a lost one is replaced', () => {
  const extensions = Array.from({ length: 10 }, (_, i) => ({ structureType: 'extension', pos: { x: 5 + i, y: 5 } }));
  const full = fakeRoom(3, extensions, [{ structureType: 'tower', pos: { x: 23, y: 23 } }]);
  run(full);
  assert.equal(full.created.length, 0);
  const lost = fakeRoom(3, extensions);
  run(lost);
  assert.deepEqual(lost.created.map((c) => c.type), ['tower']);
});
