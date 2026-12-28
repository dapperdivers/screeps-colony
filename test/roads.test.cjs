const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

// Screeps modules load each other by bare name.
process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();

class Pos {
  constructor(x, y, roomName) { Object.assign(this, { x, y, roomName }); }
  getRangeTo(x, y) { return Math.max(Math.abs(x - this.x), Math.abs(y - this.y)); }
  inRangeTo(t, n) { return this.roomName === t.roomName && this.getRangeTo(t.x, t.y) <= n; }
  getDirectionTo(t) { return `${t.x},${t.y}`; }
  findClosestByPath(what, { filter }) { return Game.rooms.HOME.find(what, { filter })[0] || null; }
  lookFor() { return []; }
  createConstructionSite(type) { return placed.push([type, this.roomName, this.x, this.y]), 0; }
}
Object.assign(globalThis, {
  WORK: 'work', CARRY: 'carry', MOVE: 'move', OK: 0, ERR_NOT_IN_RANGE: -9, RESOURCE_ENERGY: 'energy',
  FIND_STRUCTURES: 'structures', FIND_CONSTRUCTION_SITES: 'sites', FIND_MY_CONSTRUCTION_SITES: 'sites', FIND_SOURCES: 'sources',
  FIND_MY_SPAWNS: 'spawns', FIND_DROPPED_RESOURCES: 'dropped', LOOK_CREEPS: 'creeps',
  STRUCTURE_ROAD: 'road', STRUCTURE_CONTAINER: 'container', TERRAIN_MASK_SWAMP: 2, OBSTACLE_OBJECT_TYPES: ['spawn'],
  BODYPART_COST: { work: 100, carry: 50, move: 50 }, RoomPosition: Pos,
});
const economy = require('economy');
const roads = require('roads');

const line = (n, y = 10, room = 'HOME') => Array.from({ length: n }, (_, i) => new Pos(i + 5, y, room));
const road = (pos, hits = 5000) => ({ id: `road-${pos.x}`, structureType: 'road', pos, hits, hitsMax: 5000 });
let placed;
let swamps;
// A home room with a network of `tiles` that was planned a moment ago.
function world({ tiles = line(5), structures = [], sites = [], energy = 2500, level = 5, dropped = [] } = {}) {
  placed = [];
  swamps = new Set();
  const found = { spawns: [{ pos: new Pos(30, 30, 'HOME') }], sources: [], dropped, structures, sites };
  const find = (what, { filter = () => true } = {}) => found[what].filter(filter);
  const room = { name: 'HOME', controller: { level }, energyCapacityAvailable: 800, find };
  const byId = Object.fromEntries([...structures, ...sites].map((o) => [o.id, o]));
  globalThis.Game = {
    time: 1025, rooms: { HOME: room }, creeps: {}, spawns: {}, getObjectById: (id) => byId[id] || null,
    map: { getRoomTerrain: (name) => ({ get: (x, y) => (swamps.has(`${name},${x},${y}`) ? 2 : 0) }) },
  };
  globalThis.Memory = { roads: { HOME: { made: 1000, path: roads.pack(tiles), home: {} } } };
  economy.dropSpot = () => new Pos(4, 10, 'HOME');
  economy.controllerContainer = () => ({ pos: new Pos(4, 10, 'HOME'), store: { energy } });
  economy.pilesBeside = () => [];
  economy.openAround = (r, { x, y }) => [new Pos(x + 1, y, 'HOME'), new Pos(x, y + 1, 'HOME')];
  return room;
}

test('tiles survive being packed into Memory', () => {
  const tiles = [...line(3), new Pos(49, 7, 'HOME'), new Pos(0, 7, 'EAST')];
  assert.deepEqual(roads.unpack(roads.pack(tiles)), tiles);
});

test('two CARRY for each MOVE once the way is practically finished, never on plain ground or swamp', () => {
  const tiles = (road, plain, swamp = 0) => [
    ...new Array(road).fill({ road: true, swamp: false }), ...new Array(plain).fill({ road: false, swamp: false }),
    ...new Array(swamp).fill({ road: false, swamp: true }),
  ];
  assert.deepEqual(roads.travel(tiles(0, 20)), { perMove: 1, distance: 20 });
  assert.deepEqual(roads.travel(tiles(20, 0)), { perMove: 2, distance: 20 });
  assert.equal(roads.travel(tiles(17, 3)).perMove, 1);
  assert.deepEqual(roads.travel(tiles(18, 2)), { perMove: 2, distance: 21 }); // full, it needs 2 ticks on plain ground
  assert.deepEqual(roads.travel(tiles(0, 0, 10)), { perMove: 1, distance: 30 });
});

test('a hauler for roads carries more per energy its body costs', () => {
  const cost = (body) => body.reduce((n, p) => n + BODYPART_COST[p], 0);
  const carry = (body) => body.filter((p) => p === 'carry').length;
  const [plain, road] = [economy.haulerBody(800, 20), economy.haulerBody(800, 20, 2)];
  assert.deepEqual([carry(plain), cost(plain), carry(road), cost(road)], [8, 800, 10, 750]);
  assert.equal(economy.haulerBody(5600, 60, 2).length, 48); // a creep has 50 parts at most
});

test('shared tiles come first, then whole routes, the shortest first, and swamp before plain ground', () => {
  world();
  const trunk = line(2);
  const long = [...trunk, new Pos(7, 11, 'HOME'), new Pos(8, 11, 'HOME')];
  const short = [...trunk, new Pos(7, 9, 'HOME'), new Pos(49, 9, 'HOME')];
  const order = () => roads.rank([{ flow: 10, tiles: long }, { flow: 10, tiles: [...short, new Pos(0, 9, 'EAST')] }, { flow: 5, tiles: trunk }])
    .map((p) => `${p.x},${p.y}`);
  assert.deepEqual(order(), ['5,10', '6,10', '7,11', '8,11', '7,9']); // and none on an exit
  swamps.add('HOME,7,9');
  assert.deepEqual(order(), ['5,10', '6,10', '7,9', '7,11', '8,11']);
});

test('a few sites at a time are placed, in the order of the network, and only from a surplus', () => {
  const tiles = line(6);
  roads.run(world({ tiles, structures: [road(tiles[0])] }));
  assert.deepEqual(placed.map(([type, , x]) => [type, x]), [['road', 6], ['road', 7], ['road', 8]]);
  const site = { id: 'site', structureType: 'road', pos: tiles[0], progress: 0 };
  roads.run(world({ tiles, sites: [site] }));
  assert.equal(placed.length, 2);
  roads.run(world({ tiles, energy: 2000 }));
  assert.equal(placed.length, 0);
  roads.run(world({ tiles, sites: [{ ...site, structureType: 'extension' }] }));
  assert.equal(placed.length, 0);
  roads.run(world({ tiles, level: 4 }));
  assert.equal(placed.length, 0);
});

test('a worker is ordered to build from a surplus, and without one only for a road that is half gone', () => {
  const [tile] = line(1);
  const site = { id: 'site', structureType: 'road', pos: tile, progress: 0 };
  const order = (over, pile) => {
    const room = world({ tiles: [tile], ...over });
    roads.run(room);
    return roads.nextCreep(room, pile);
  };
  assert.equal(order({}, 3000), null);
  assert.equal(order({ sites: [site] }, 2000), null);
  assert.equal(order({ sites: [site] }, 2500).role, 'roadWorker');
  assert.equal(order({ structures: [road(tile, 3000)] }, 0), null);
  assert.equal(order({ structures: [road(tile, 2400)] }, 0).role, 'roadWorker');
  const room = Game.rooms.HOME;
  Game.creeps.w = { memory: { role: 'roadWorker', home: 'HOME' } };
  assert.equal(roads.nextCreep(room, 0), null);
});

function act(at, { memory = {}, energy = 100 } = {}) {
  const did = [];
  const creep = {
    memory: { role: 'roadWorker', home: 'HOME', working: energy > 0, ...memory }, pos: new Pos(...at, 'HOME'), room: Game.rooms.HOME,
    store: { energy }, move: (to) => did.push(`step ${to}`), moveTo: (t) => did.push(`to ${(t.pos || t).x},${(t.pos || t).y}`),
    ...Object.fromEntries(['build', 'repair', 'pickup', 'withdraw'].map((n) => [n, (t) => (did.push(`${n} ${t.id}`), 0)])),
  };
  roads.act(creep);
  return { did, memory: creep.memory };
}

test('a worker builds and repairs what is nearest, from beside the route', () => {
  const tiles = line(20);
  const site = { id: 'site', structureType: 'road', pos: tiles[0], progress: 0 };
  roads.run(world({ tiles, sites: [site], structures: [road(tiles[10], 2000)] }));
  assert.deepEqual(act([6, 11]).did, ['build site']);
  assert.deepEqual(act([6, 10]).did, ['build site', 'step 6,11']);
  assert.deepEqual(act([14, 11]).did, ['repair road-15']);
  assert.deepEqual(act([14, 11], { memory: { job: 'site' } }).did, ['to 5,10']);
});

test('a worker fills up at the controller, never from a source\'s container, and abroad from what lies there', () => {
  const tiles = line(1);
  const site = { id: 'site', structureType: 'road', pos: tiles[0], progress: 0 };
  const pile = { id: 'pile', resourceType: 'energy', amount: 60 };
  const income = { id: 'income', structureType: 'container', pos: new Pos(6, 11, 'HOME'), store: { energy: 2000 } };
  roads.run(world({ tiles, sites: [site], structures: [income], dropped: [pile] }));
  economy.controllerContainer = () => ({ id: 'stock', store: { energy: 60 } });
  assert.deepEqual(act([6, 11], { energy: 0 }).did, ['withdraw stock']);
  economy.pilesBeside = () => [{ id: 'beside', amount: 60 }];
  assert.deepEqual(act([6, 11], { energy: 0 }).did, ['pickup beside']);
  Game.rooms.HOME.name = 'EAST';
  assert.deepEqual(act([6, 11], { energy: 0 }).did, ['pickup pile']);
});

test('a worker without work is recycled, after the next check has had time to find some', () => {
  world({ tiles: [] });
  roads.run(Game.rooms.HOME);
  Game.spawns.s = { room: { name: 'HOME' }, pos: new Pos(30, 30, 'HOME'), recycleCreep: () => -9 };
  assert.deepEqual(act([6, 11], { memory: { idle: 50 } }).did, []);
  assert.deepEqual(act([6, 11], { memory: { idle: 100 } }).did, ['to 30,30']);
  Game.rooms.HOME.name = 'EAST'; // abroad it doesn't wait: hostiles may be why the work is gone
  assert.deepEqual(act([6, 11]).did, ['to 25,25']);
});

test('until a road stands, routes are searched and haulers sized as if there were none', () => {
  const tiles = line(3);
  const room = world({ tiles });
  Memory.roads.HOME.home = { s: { perMove: 2, slower: 1.5 } };
  const drawn = () => {
    const set = [];
    roads.attract({ set: (...a) => set.push(a) }, 'HOME', 'HOME');
    return set.length;
  };
  roads.run(room);
  assert.deepEqual(roads.searchCosts('HOME'), { plainCost: 1, swampCost: 5 });
  assert.equal(drawn(), 0);
  assert.deepEqual(roads.haulage('HOME', 's'), { perMove: 1, slower: 1 });
  roads.run(world({ tiles, structures: [road(tiles[0])] }));
  assert.equal(roads.searchCosts('HOME').plainCost, 4);
  assert.ok(drawn() > 0);
});

test('roads in a room we can no longer see are remembered', () => {
  world();
  Memory.remote = { HOME: { EAST: { seen: 1, sources: {} } } };
  Memory.roads.HOME.built = true;
  roads.run(Game.rooms.HOME);
  assert.equal(roads.built('HOME'), true);
  delete Memory.remote;
  roads.run(Game.rooms.HOME);
  assert.equal(roads.built('HOME'), false);
});
