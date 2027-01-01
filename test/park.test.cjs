const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();

Object.assign(globalThis, {
  FIND_STRUCTURES: 'structures', FIND_MY_CONSTRUCTION_SITES: 'sites', FIND_SOURCES: 'sources',
  FIND_EXIT_TOP: 'top', FIND_EXIT_RIGHT: 'right', FIND_EXIT_BOTTOM: 'bottom', FIND_EXIT_LEFT: 'left',
  OBSTACLE_OBJECT_TYPES: ['spawn', 'controller'], STRUCTURE_ROAD: 'road', TERRAIN_MASK_WALL: 1,
});

const around = ({ x, y }) => [-1, 0, 1].flatMap((dx) => [-1, 0, 1].map((dy) => ({ x: x + dx, y: y + dy }))).filter((p) => p.x !== x || p.y !== y);

// A room with a wall across it at y 20 that has one gap, at x 25: the spawn is above it, the drop spot below.
let wall = (x, y) => y === 20 && x !== 25;
const terrain = { get: (x, y) => (x < 1 || x > 48 || y < 1 || y > 48 || wall(x, y) ? 1 : 0) };

globalThis.RoomPosition = class {
  constructor(x, y) { Object.assign(this, { x, y }); }
  getRangeTo(to) { return Math.max(Math.abs(this.x - to.x), Math.abs(this.y - to.y)); }
};

// A shortest way, as PathFinder.search finds it, with every tile costing the same.
globalThis.PathFinder = {
  CostMatrix: class { blocked = new Set(); set(x, y) { this.blocked.add(`${x},${y}`); } },
  search(from, { pos: to, range }, { roomCallback } = {}) {
    const blocked = roomCallback ? roomCallback().blocked : new Set();
    const back = new Map([[`${from.x},${from.y}`, null]]);
    const queue = [from];
    for (const at of queue) {
      if (Math.max(Math.abs(at.x - to.x), Math.abs(at.y - to.y)) <= range) {
        const way = [];
        for (let step = at; back.get(`${step.x},${step.y}`); step = back.get(`${step.x},${step.y}`)) way.unshift(step);
        return { path: way.map((p) => new RoomPosition(p.x, p.y)), incomplete: false };
      }
      for (const next of around(at)) {
        if (back.has(`${next.x},${next.y}`) || blocked.has(`${next.x},${next.y}`) || terrain.get(next.x, next.y)) continue;
        back.set(`${next.x},${next.y}`, at);
        queue.push(next);
      }
    }
    return { path: [], incomplete: true };
  },
};

const economy = require('economy');
const park = require('park');

let rooms = 0;

// A room of a name of its own, as the list is kept by room, and an empty hauler in the gap.
function setup(t, { memory = {}, others = [] } = {}) {
  const spawn = { structureType: 'spawn', pos: Object.assign(new RoomPosition(25, 8), { findClosestByPath: () => null }) };
  const controller = { structureType: 'controller', pos: { x: 25, y: 40 } };
  const source = { pos: { x: 10, y: 10 } };
  const found = { structures: [spawn, controller], sites: [], sources: [source] };
  const room = { name: `W${rooms++}N1`, find: (what) => found[what] || [], getTerrain: () => terrain };
  globalThis.Game = { time: 1, creeps: Object.fromEntries(others.map((tile, i) => [i, { room, memory: { park: tile } }])) };
  t.mock.method(economy, 'dropSpot', () => new RoomPosition(25, 38));
  const creep = { room, memory, pos: { x: 25, y: 20 } };
  return { creep, spawn };
}

test('an empty hauler of a closed room does not wait on the only way between spawn and drop spot', (t) => {
  const { creep, spawn } = setup(t);
  const tile = park.tileFor(creep, spawn);
  assert.ok(tile);
  assert.deepEqual(creep.memory.park, tile);
  assert.ok(Math.abs(tile.x - 25) > 1 || Math.abs(tile.y - 20) > 1, `${tile.x},${tile.y} is beside the gap`);
  const way = PathFinder.search(spawn.pos, { pos: { x: 25, y: 38 }, range: 1 }).path;
  assert.ok(way.every((p) => Math.max(Math.abs(tile.x - p.x), Math.abs(tile.y - p.y)) > 1), `${tile.x},${tile.y} is beside the way`);
  assert.ok(tile.x >= 6 && tile.x < 44 && tile.y >= 6 && tile.y < 44);
});

test('it keeps its tile, and takes one that nobody else has', (t) => {
  const first = setup(t);
  const tile = park.tileFor(first.creep, first.spawn);
  assert.equal(park.tileFor(first.creep, first.spawn), tile);
  const second = setup(t, { others: [tile] });
  assert.notDeepEqual(park.tileFor(second.creep, second.spawn), tile);
});

test('a tile in a closed pocket of rock is none, and without any tile there is none', (t) => {
  const open = wall;
  t.after(() => (wall = open));
  // Rock everywhere but the way, and a pocket off to the side that nothing leads to.
  wall = (x, y) => x !== 25 && !(x >= 30 && x <= 34 && y >= 18 && y <= 22) && y !== 10;
  const pocket = setup(t, { memory: { park: { x: 32, y: 20 } } });
  const tile = park.tileFor(pocket.creep, pocket.spawn);
  assert.ok(!tile || tile.x < 30 || tile.x > 34 || tile.y < 18);
  wall = (x, y) => x !== 25 && !(x >= 10 && x <= 25 && y === 10);
  const none = setup(t, { memory: { park: { x: 32, y: 20 } } });
  assert.equal(park.tileFor(none.creep, none.spawn), undefined);
  assert.equal(none.creep.memory.park, undefined);
});

test('the gap is on a way, and a corner of the room is on none', (t) => {
  const { creep, spawn } = setup(t);
  assert.equal(park.inWay(creep, spawn), true);
  creep.pos = { x: 45, y: 45 };
  assert.equal(park.inWay(creep, spawn), false);
});

// Whether the way is narrow with the terrain `walls`.
function narrowWith(t, walls) {
  const before = wall;
  t.after(() => (wall = before));
  wall = walls;
  const { creep, spawn } = setup(t);
  return park.narrow(creep.room, spawn);
}

test('a way through a gap of one or two tiles near the drop spot is narrow', (t) => {
  assert.equal(narrowWith(t, (x, y) => y === 34 && x !== 25), true);
  assert.equal(narrowWith(t, (x, y) => y === 34 && x !== 25 && x !== 26), true);
});

test('open ground is not narrow, nor is a wide gap, nor one far from the drop spot', (t) => {
  assert.equal(narrowWith(t, () => false), false);
  assert.equal(narrowWith(t, (x, y) => y === 34 && (x < 20 || x > 30)), false);
  assert.equal(narrowWith(t, (x, y) => y === 20 && x !== 25), false);
});

test('asking whether the way is narrow searches no parking tiles, and the answer is kept for 500 ticks', (t) => {
  const before = wall;
  t.after(() => (wall = before));
  wall = () => false;
  const { creep, spawn } = setup(t);
  const exits = t.mock.method(spawn.pos, 'findClosestByPath', () => null);
  const search = t.mock.method(PathFinder, 'search');
  assert.equal(park.narrow(creep.room, spawn), false);
  assert.equal(exits.mock.callCount(), 0);
  const searches = search.mock.callCount();
  wall = (x, y) => y === 34 && x !== 25;
  Game.time = 500;
  assert.equal(park.narrow(creep.room, spawn), false);
  assert.equal(search.mock.callCount(), searches);
  Game.time = 501;
  assert.equal(park.narrow(creep.room, spawn), true);
});
