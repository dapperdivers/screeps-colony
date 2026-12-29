const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

// Screeps modules load each other by bare name.
process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();

const placed = [];
class Pos {
  constructor(x, y, roomName) { Object.assign(this, { x, y, roomName }); }
  createConstructionSite(type) {
    placed.push(`${this.roomName} ${this.x},${this.y}`);
    Game.constructionSites[placed.length] = { structureType: type, pos: this };
    return 0;
  }
}
Object.assign(globalThis, {
  WORK: 'work', CARRY: 'carry', MOVE: 'move', CLAIM: 'claim', TOUGH: 'tough', ATTACK: 'attack', RANGED_ATTACK: 'ranged_attack', HEAL: 'heal',
  OK: 0, RESOURCE_ENERGY: 'energy', CREEP_LIFE_TIME: 1500, FIND_STRUCTURES: 'structures', STRUCTURE_ROAD: 'road', TERRAIN_MASK_SWAMP: 2,
  BODYPART_COST: { work: 100, carry: 50, move: 50 }, RoomPosition: Pos,
});
const economy = require('economy');
const remote = require('remote');
const roads = require('roads');
const roadWorker = require('role.roadWorker');

const ground = (length, road = 0, swamp = 0) => Array.from({ length }, (_, i) => ({ road: i < road, swamp: i >= length - swamp }));
const route = (id, length, rate = 10, more = {}) => ({ id, rate, ground: ground(length, more.road, more.swamp) });
const ids = (list) => list.map((r) => r.id);
const pair = (n, y) => Array.from({ length: n }, (_, i) => String(i + 5).padStart(2, '0') + String(y).padStart(2, '0')).join('');
const standing = (list, hits = 5000) => list.map(([x, y]) => ({ structureType: 'road', hits, hitsMax: 5000, pos: { x, y } }));

// A home with two sources next door: `near`, 5 tiles away and not reserved, and `rich`, 8 tiles away and reserved.
function world({ level = 5, abroad = [], seen = true } = {}) {
  placed.length = 0;
  const record = (id, n, y) => ({ sources: { [id]: { distance: n, path: [['EAST', pair(n, y)]] } } });
  globalThis.Memory = { remote: { HOME: { EAST: { sources: { ...record('near', 5, 10).sources, ...record('rich', 8, 20).sources } } } } };
  const room = { name: 'HOME', controller: { level }, energyCapacityAvailable: 1800 };
  globalThis.Game = {
    time: 25, creeps: {}, constructionSites: {}, map: { getRoomTerrain: () => ({ get: () => 0 }) },
    rooms: { HOME: room, ...(seen && { EAST: { find: () => abroad } }) },
  };
  return room;
}
const sources = () => ({ sources: [{ id: 'near', distance: 5, rate: 5, income: 5 }, { id: 'rich', distance: 8, rate: 10, income: 10 }] });
const check = (room, short = true) => roads.run(room, sources, () => short);

test('no road below level 5, or where the spawn is not the limit, and nothing is kept in Memory', () => {
  check(world({ level: 4 }));
  assert.deepEqual([placed, Memory.roads, roads.jobsOf('HOME')], [[], undefined, []]);
  check(world(), false);
  assert.deepEqual([placed, Memory.roads, roads.jobsOf('HOME')], [[], undefined, []]);
  check(world());
  assert.equal(placed.length, 6);
});

test('the route that saves most per energy comes first: reserved, begun, then the shorter one', () => {
  const list = [route('unreserved', 20, 5), route('long', 60), route('short', 30), route('begun', 70, 10, { road: 40 })];
  assert.deepEqual(ids(roads.choose(list, 300)), ['begun', 'short', 'long', 'unreserved']);
  // Swamp costs five times as much and saves nine times as much.
  assert.deepEqual(ids(roads.choose([route('plain', 30), route('swamp', 40, 10, { swamp: 40 })], 300)), ['swamp', 'plain']);
});

test('a route that takes over 45,000 ticks to pay back gets none, which is so for all where only energy counts', () => {
  assert.deepEqual(roads.choose([route('reserved', 30), route('unreserved', 30, 5)], 50), []);
  assert.deepEqual(ids(roads.choose([route('reserved', 30), route('unreserved', 30, 5)], 100)), ['reserved']);
  assert.deepEqual(roads.choose([route('finished', 30, 10, { road: 30 })], 300), []);
});

test('a whole route is built before the next, 6 sites at a time', () => {
  const room = world();
  check(room);
  assert.deepEqual(placed, [5, 6, 7, 8, 9, 10].map((x) => `EAST ${x},20`));
  assert.equal(roads.jobsOf('HOME').length, 6);
  check(room);
  assert.equal(placed.length, 6);
});

test('roads that stand are kept and repaired when no new ones may be started', () => {
  const room = world({ abroad: standing([[5, 20], [6, 20]], 2400) });
  check(room);
  placed.length = 0;
  Game.constructionSites = {};
  check(room, false);
  assert.deepEqual(placed, []);
  assert.deepEqual(roads.jobsOf('HOME').map((j) => [j.at, j.build, j.urgent]), [['0520', false, true], ['0620', false, true]]);
});

test('in a room we cannot see the last count of its roads holds', () => {
  const room = world({ abroad: standing([5, 6, 7, 8, 9, 10, 11, 12].map((x) => [x, 20])) });
  check(room);
  assert.deepEqual(roads.haulage('HOME', 'rich'), { perMove: 2, distance: 8 });
  assert.equal(roads.haulage('HOME', 'near'), undefined);
  delete Game.rooms.EAST;
  check(room);
  assert.deepEqual(roads.haulage('HOME', 'rich'), { perMove: 2, distance: 8 });
});

test('two CARRY for each MOVE from a third of road on, with the time that takes', () => {
  assert.deepEqual(roads.travel(ground(30)), { perMove: 1, distance: 30 });
  assert.deepEqual(roads.travel(ground(30, 9)), { perMove: 1, distance: 30 });
  assert.deepEqual(roads.travel(ground(30, 12)), { perMove: 2, distance: 39 });
  assert.deepEqual(roads.travel(ground(30, 30)), { perMove: 2, distance: 30 });
});

test('the hauler of a source gets the body for its road', () => {
  const count = (body, type) => body.filter((p) => p === type).length;
  const source = { distance: 40, rate: 10, carry: 0 };
  const plain = remote.haulerFor(1800, source, false);
  assert.deepEqual([count(plain, CARRY), count(plain, MOVE)], [17, 17]);
  const road = remote.haulerFor(1800, { ...source, haul: 40, perMove: 2 }, false);
  assert.deepEqual([count(road, CARRY), count(road, MOVE)], [17, 9]);
  // It crawls where the road has gaps, so more is under way.
  assert.equal(count(remote.haulerFor(1800, { ...source, haul: 50, perMove: 2 }, false), CARRY), 21);
  assert.deepEqual(economy.haulerBody(300, 9, 2), [CARRY, CARRY, CARRY, CARRY, MOVE, MOVE]);
});

test('one worker is ordered, and only while there is something to build or badly worn', () => {
  const room = world();
  assert.equal(roadWorker.next({ ...room, name: 'OTHER' }), null);
  check(room);
  const { role, body } = roadWorker.next(room);
  assert.deepEqual([role, body.length], ['roadWorker', 28]);
  Game.creeps.w = { memory: { role: 'roadWorker', home: 'HOME' }, body: [] };
  assert.equal(roadWorker.next(room), null);
  const worn = world({ abroad: standing([[5, 20]], 3000) });
  Memory.roads = { HOME: { tiles: {}, routes: {} } };
  check(worn, false);
  assert.equal(roads.jobsOf('HOME').length, 1);
  assert.equal(roadWorker.next(worn), null);
});

// A worker at 5,21 in EAST, beside the route along y = 20, with its next site at 5,20.
function working({ creeps = [], energy = 100, x = 5, y = 21, closed = false } = {}) {
  const room = world();
  Game.rooms.EAST.name = 'EAST';
  check(room);
  t.closedTo = closed;
  const did = [];
  const pos = Object.assign(new Pos(x, y, 'EAST'), {
    getRangeTo: (a, b) => Math.max(Math.abs((b === undefined ? a.x : a) - x), Math.abs((b === undefined ? a.y : b) - y)),
    inRangeTo(o, n) { return o.roomName === 'EAST' && this.getRangeTo(o) <= n; },
    findInRange: (_what, _n, { filter }) => creeps.filter(filter),
  });
  roadWorker.run({
    name: 'w', pos, room: Game.rooms.EAST, memory: { role: 'roadWorker', home: 'HOME' },
    store: { energy, getFreeCapacity: () => 800 - energy },
    build: (o) => did.push(['build', o.pos.x, o.pos.y]),
    moveTo: (o) => did.push(['move', o.roomName, o.x, o.y]),
  });
  return did;
}
const t = { closedTo: false };
remote.closedTo = () => t.closedTo;
Pos.prototype.lookFor = function (what) {
  const sites = Object.values(Game.constructionSites).filter((o) => o.pos.roomName === this.roomName && o.pos.x === this.x && o.pos.y === this.y);
  return what === 'sites' ? sites.map((o) => ({ ...o, my: true, progress: 0 })) : [];
};
Object.assign(globalThis, { LOOK_CONSTRUCTION_SITES: 'sites', LOOK_STRUCTURES: 'structures', LOOK_CREEPS: 'creeps', FIND_MY_CREEPS: 'myCreeps' });

test('a worker builds from beside the route, and stays there', () => {
  assert.deepEqual(working(), [['build', 5, 20]]);
});

test('a worker on the route steps off it', () => {
  economy.openAround = () => [new Pos(5, 20, 'EAST'), new Pos(6, 21, 'EAST')];
  assert.deepEqual(working({ y: 20 }), [['build', 5, 20], ['move', 'EAST', 6, 21]]);
});

test('a loaded hauler that passes gives the worker its energy, but an empty one or one that is being renewed does not', () => {
  const given = [];
  const passing = (name, memory, energy = 500) => ({ name, memory: { role: 'remoteHauler', home: 'HOME', working: true, ...memory }, store: { energy }, transfer: () => given.push(name) });
  assert.deepEqual(working({ energy: 0, creeps: [passing('empty', { working: false }), passing('renewed', { renew: 5 }), passing('loaded')] }), []);
  assert.deepEqual(given, ['loaded']);
});

test('a worker leaves a room that hostiles have closed', () => {
  assert.deepEqual(working({ closed: true }), [['move', 'HOME', 25, 25]]);
});
