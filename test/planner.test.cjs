const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

// Screeps modules load each other by bare name.
process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();

Object.assign(globalThis, {
  Game: { cpu: { limit: 100 }, rooms: {}, map: { describeExits: () => ({}) } }, Memory: {},
  WORK: 'work', CARRY: 'carry', MOVE: 'move', CLAIM: 'claim', ATTACK: 'attack', RANGED_ATTACK: 'ranged_attack', HEAL: 'heal', TOUGH: 'tough',
  FIND_MY_SPAWNS: 'spawns', FIND_STRUCTURES: 'structures', FIND_MY_STRUCTURES: 'structures', FIND_MY_CONSTRUCTION_SITES: 'sites', FIND_CONSTRUCTION_SITES: 'sites', FIND_SOURCES: 'sources',
  STRUCTURE_SPAWN: 'spawn', STRUCTURE_EXTENSION: 'extension', STRUCTURE_TOWER: 'tower', STRUCTURE_CONTAINER: 'container', STRUCTURE_RAMPART: 'rampart', OK: 0, TERRAIN_MASK_WALL: 1, OBSTACLE_OBJECT_TYPES: ['spawn', 'extension', 'tower', 'lab', 'terminal'],
  FIND_MINERALS: 'minerals', STRUCTURE_EXTRACTOR: 'extractor', STRUCTURE_TERMINAL: 'terminal', STRUCTURE_LAB: 'lab',
  CONTROLLER_STRUCTURES: { spawn: { 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 1, 7: 2, 8: 3 }, extension: { 1: 0, 2: 5, 3: 10, 4: 20, 5: 30, 6: 40, 7: 50, 8: 60 }, tower: { 1: 0, 2: 0, 3: 1, 4: 1, 5: 2, 6: 2, 7: 2, 8: 2 } },
  FIND_DROPPED_RESOURCES: 'dropped', RESOURCE_ENERGY: 'energy', LOOK_STRUCTURES: 'structure', LOOK_CONSTRUCTION_SITES: 'site',
  RoomPosition: class {
    constructor(x, y) { Object.assign(this, { x, y }); }
    getRangeTo(t) { return Math.max(Math.abs(t.x - this.x), Math.abs(t.y - this.y)); }
    lookFor() { return []; }
    findInRange() { return []; }
  },
});
const economy = require('economy');
const remote = require('remote');
const { plan, planLab, planSourceContainer, run } = require('../src/planner.js');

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

// The room has all its containers unless a test passes `bare`.
function fakeRoom(level, structures = [], sites = [], controller = { x: 35, y: 35 }, bare = false) {
  const created = [];
  const at = (x, y) => ({ pos: new RoomPosition(x, y) });
  const found = { spawns: [at(25, 25)], structures, sites, sources: [at(10, 25)] };
  const r = {
    created,
    name: `W${controller.x}N${controller.y}`,
    controller: { level, ...at(controller.x, controller.y) },
    find: (type) => found[type],
    getTerrain: () => ({ get: () => 0 }),
    createConstructionSite: (x, y, type) => (created.push({ x, y, type }), 0),
  };
  structures.push({ structureType: 'spawn', pos: found.spawns[0].pos });
  if (!bare && level > 1) structures.push({ structureType: 'container', pos: economy.dropSpot(r) }, container(11, 25));
  return r;
}

const extensions = (n) => Array.from({ length: n }, (_, i) => ({ structureType: 'extension', pos: { x: 5 + 2 * i, y: 5 } }));
const container = (x, y) => ({ structureType: 'container', pos: { x, y } });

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

test('only the sources\' containers are placed at level 1', () => {
  const r = fakeRoom(1);
  run(r);
  assert.deepEqual(r.created.map((c) => [c.type, range(c, { x: 10, y: 25 })]), [['container', 1]]);
});

test('level 3 gets one tower, placed before the extensions and beside the spawn', () => {
  const r = fakeRoom(3);
  run(r);
  assert.deepEqual(r.created.map((c) => c.type), ['tower', ...new Array(10).fill('extension')]);
  assert.equal(range(r.created[0], { x: 25, y: 25 }), 2);
  assert.equal(new Set(r.created.map(key)).size, 11);
});

test('level 4 keeps the ten extensions of level 3, and a lost one is replaced', () => {
  const towers = [{ structureType: 'tower', pos: { x: 23, y: 23 } }];
  const full = fakeRoom(4, extensions(10), towers);
  run(full);
  assert.equal(full.created.length, 0);
  const lost = fakeRoom(4, extensions(9), towers);
  run(lost);
  assert.deepEqual(lost.created.map((c) => c.type), ['extension']);
});

test('level 4 allows one tower', () => {
  const r = fakeRoom(4, extensions(10));
  run(r);
  assert.deepEqual(r.created.map((c) => c.type), ['tower']);
});

test('level 5 keeps ten extensions, gets its second tower, and replaces a lost extension', () => {
  const towers = () => [{ structureType: 'tower', pos: { x: 23, y: 23 } }];
  const full = fakeRoom(5, extensions(10), towers());
  run(full);
  assert.deepEqual(full.created.map((c) => c.type), ['tower']);
  const lost = fakeRoom(5, extensions(9), towers());
  run(lost);
  assert.deepEqual(lost.created.map((c) => c.type), ['tower', 'extension']);
});

test('a level 5 room that already has 30 extensions is left alone', () => {
  const r = fakeRoom(5, extensions(30), [{ structureType: 'tower', pos: { x: 23, y: 23 } }]);
  run(r);
  assert.deepEqual(r.created.map((c) => c.type), ['tower']);
});

test('level 6 keeps ten extensions too, and level 7 allows them all', () => {
  const towers = () => [{ structureType: 'tower', pos: { x: 23, y: 23 } }, { structureType: 'tower', pos: { x: 27, y: 27 } }];
  const placed = (level) => {
    const r = fakeRoom(level, extensions(10), towers());
    run(r);
    return r.created.filter((c) => c.type === 'extension').length;
  };
  assert.equal(placed(6), 0);
  assert.equal(placed(7), 40);
});

// One neighbor to the east, with as many sources as given.
function nextTo(sources, run) {
  const { Game, Memory } = globalThis;
  globalThis.Game = { cpu: { limit: 100 }, rooms: {}, map: { describeExits: () => ({ 3: 'EAST' }) } };
  globalThis.Memory = { remote: { W35N35: { EAST: { seen: 1, taken: false, sources } } } };
  try {
    run();
  } finally {
    Object.assign(globalThis, { Game, Memory });
  }
}
const placedAt = (level) => {
  const r = fakeRoom(level, [], [{ structureType: 'tower', pos: { x: 23, y: 23 } }, { structureType: 'tower', pos: { x: 27, y: 27 } }]);
  run(r);
  return r.created.filter((c) => c.type === 'extension').length;
};

test('beside neighbors with little to mine, seven extensions from level 3 to 6', () => {
  nextTo({ a: {} }, () => assert.deepEqual([2, 3, 4, 6, 7].map(placedAt), [5, 7, 7, 7, 50]));
});

test('beside neighbors with enough to mine, ten as before', () => {
  nextTo({ a: {}, b: {} }, () => assert.deepEqual([3, 4, 6].map(placedAt), [10, 10, 10]));
});

test('a second tower is not placed, and a lost one is replaced', () => {
  const full = fakeRoom(3, extensions(10), [{ structureType: 'tower', pos: { x: 23, y: 23 } }]);
  run(full);
  assert.equal(full.created.length, 0);
  const lost = fakeRoom(3, extensions(10));
  run(lost);
  assert.deepEqual(lost.created.map((c) => c.type), ['tower']);
});

// Runs the planner and finishes what it placed, until it places nothing more. Returns the types and tiles of each round.
function buildAll(r) {
  const rounds = [];
  for (let i = 0; i < 20; i++) {
    r.created.length = 0;
    run(r);
    if (r.created.length === 0) return rounds;
    rounds.push([...r.created]);
    r.find('structures').push(...r.created.map((c) => ({ structureType: c.type, pos: { x: c.x, y: c.y } })));
  }
  throw new Error('the planner never finishes');
}

test('containers come before the extensions: both sources first, then the drop spot', () => {
  const r = fakeRoom(3, [], [], undefined, true);
  r.find('sources').splice(0, 1, { pos: new RoomPosition(8, 25) }, { pos: new RoomPosition(32, 14) });
  const rounds = buildAll(r);
  assert.deepEqual(rounds.map((round) => round.map((c) => c.type).join()), [
    'container,container,tower', 'rampart,container', ['rampart', ...new Array(10).fill('extension')].join(),
  ]);
  const [[near, far], round] = rounds;
  const spot = round.find((c) => c.type === 'container');
  assert.equal(range(spot, economy.dropSpot(r)), 0);
  assert.equal(range(near, { x: 32, y: 14 }), 1);
  assert.equal(range(far, { x: 8, y: 25 }), 1);
  assert.equal(far.x, 9); // the side facing the spawn
});

test('while a container is still built, extensions start once 1000 energy waits at the controller', () => {
  const placed = (dropped, stored) => {
    const r = fakeRoom(3, [], [container(9, 25)], { x: 35, y: 33 });
    const spot = economy.dropSpot(r); // cached by room name, so every call below sets both
    spot.findInRange = () => [{ resourceType: 'energy', amount: dropped }];
    spot.lookFor = () => [{ structureType: 'container', store: { energy: stored } }];
    run(r);
    return r.created.map((c) => c.type);
  };
  const extensionsToo = ['tower', ...new Array(10).fill('extension')];
  assert.deepEqual(placed(999, 0), ['tower']);
  assert.deepEqual(placed(1000, 0), extensionsToo);
  assert.deepEqual(placed(400, 599), ['tower']);
  assert.deepEqual(placed(400, 600), extensionsToo);
});

test('while a neighbor is free to reserve, extensions do not wait for the container, and only then', () => {
  const placed = ({ safeMode = 10000, capacity = 550, record = {} }, time) => {
    const r = fakeRoom(3, [], [container(9, 25)], { x: 35, y: 34 });
    Object.assign(r.controller, { safeMode });
    r.energyCapacityAvailable = capacity;
    const spot = economy.dropSpot(r);
    spot.findInRange = () => [];
    spot.lookFor = () => [];
    Game.time = time;
    Memory.remote = { [r.name]: { W1N1: { seen: 1, controller: { x: 1, y: 1 }, sources: { a: { distance: 40 } }, ...record } } };
    run(r);
    return r.created.map((c) => c.type);
  };
  assert.deepEqual(placed({}, 1), ['tower', ...new Array(10).fill('extension')]);
  assert.deepEqual(placed({ safeMode: 0 }, 2), ['tower']);
  assert.deepEqual(placed({ capacity: 650 }, 3), ['tower']);
  assert.deepEqual(placed({ record: { taken: true } }, 4), ['tower']);
  assert.deepEqual(placed({ record: { reserved: 1e9 } }, 5), ['tower']);
});

test('at level 2 with safe mode, extensions are sited beside the source containers if the neighbors have two sources', () => {
  const rounds = (level, { safeMode = 10000, record = {} }, time) => {
    const r = fakeRoom(level, [], [], { x: 36, y: 32 }, true);
    Object.assign(r.controller, { safeMode });
    r.energyCapacityAvailable = 300;
    Game.time = time;
    Memory.remote = { [r.name]: { W1N1: { seen: 1, controller: { x: 1, y: 1 }, sources: { a: { distance: 40 }, b: { distance: 45 } }, ...record } } };
    run(r);
    return r.created.map((c) => c.type);
  };
  const first = ['container', ...new Array(5).fill('extension')];
  assert.deepEqual(rounds(2, {}, 11), first);
  assert.deepEqual(rounds(2, { record: { reserved: 1e9 } }, 12), first);
  assert.deepEqual(rounds(2, { record: { sources: { a: { distance: 40 } } } }, 17), ['container']);
  assert.deepEqual(rounds(2, { record: { taken: true } }, 18), ['container']);
  assert.deepEqual(rounds(2, { safeMode: 0 }, 13), ['container']);
  // At level 3 the source containers are placed still, and only a free neighbor puts the extensions beside the tower.
  assert.deepEqual(rounds(3, {}, 14), ['container', 'tower', ...new Array(10).fill('extension')]);
  assert.deepEqual(rounds(3, { record: { taken: true } }, 15), ['container', 'tower']);
  assert.deepEqual(rounds(3, { safeMode: 0 }, 16), ['container', 'tower']);
});

test('ramparts cover the spawn, then each tower, and only once a tower stands', () => {
  const tower = { structureType: 'tower', pos: { x: 23, y: 23 } };
  const early = fakeRoom(3, extensions(10), [tower]);
  run(early);
  assert.equal(early.created.length, 0);
  const rounds = buildAll(fakeRoom(3, [...extensions(10), tower]));
  assert.deepEqual(rounds, [[{ x: 25, y: 25, type: 'rampart' }], [{ x: 23, y: 23, type: 'rampart' }]]);
});

test('the container on the drop spot waits for the ones at the sources', () => {
  const busy = fakeRoom(3, [], [container(11, 25), { structureType: 'tower', pos: { x: 23, y: 23 } }], undefined, true);
  run(busy);
  assert.equal(busy.created.length, 0);
});

test('a destroyed container is placed again', () => {
  const lostSource = fakeRoom(2, [...extensions(5), container(33, 33)], [], undefined, true);
  run(lostSource);
  assert.deepEqual(lostSource.created.map((c) => [c.type, range(c, { x: 10, y: 25 })]), [['container', 1]]);
  const lostSpot = fakeRoom(2, [...extensions(5), container(11, 25)], [], undefined, true);
  run(lostSpot);
  assert.deepEqual(lostSpot.created, [{ x: 33, y: 33, type: 'container' }]);
});

test('a container that cannot be placed does not hold up the extensions', () => {
  const r = fakeRoom(3, [], [], undefined, true);
  r.createConstructionSite = (x, y, type) => (type === 'container' ? -14 : (r.created.push({ x, y, type }), 0));
  run(r);
  assert.equal(r.created.filter((c) => c.type === 'extension').length, 10);
});

const beside = (extra) => planSourceContainer({
  spawn: { x: 25, y: 25 }, sources: [{ x: 10, y: 25 }], isWall: () => false,
  blocked: new Set([key({ x: 25, y: 25 }), key({ x: 10, y: 25 })]), occupied: new Set(), parked: [], ...extra,
});

test('a source container never closes a path', () => {
  // A wall at x = 11 whose only gap is beside the source: the nearest tile is the way to everything behind it.
  const gap = beside({ isWall: (x, y) => x === 11 && y !== 25 });
  assert.equal(range(gap, { x: 10, y: 25 }), 1);
  assert.notEqual(gap.x, 11);
  // A corridor one tile wide past the source: every tile beside it is needed.
  assert.equal(beside({ isWall: (x, y) => y !== 26 && !(x === 25 && y === 25) }), null);
  // Its dead end is not.
  assert.deepEqual(beside({ isWall: (x, y) => (y !== 26 || x < 11) && !(x === 25 && y === 25) }), { x: 11, y: 26 });
});

test('a source container stays off occupied tiles, such as the ring around the drop spot', () => {
  const ring = [24, 25, 26].map((y) => ({ x: 11, y }));
  const tile = beside({ occupied: new Set(ring.map(key)) });
  assert.equal(range(tile, { x: 10, y: 25 }), 1);
  assert.notEqual(tile.x, 11);
});

test('extensions leave a way to a container a miner stands on', () => {
  // The container at 21,25 sits in a pocket that opens at 22,25, which is a tile extensions like.
  const isWall = (x, y) => range({ x, y }, { x: 21, y: 25 }) === 1 && !(x === 22 && y === 24);
  const open = room({ isWall, sources: [{ x: 20, y: 25 }], count: 60, spawn: { x: 24, y: 24 }, blocked: new Set([key({ x: 24, y: 24 })]) });
  assert.ok(plan(open).some((p) => p.x === 22 && p.y === 24));
  assert.ok(!plan({ ...open, parked: [{ x: 21, y: 25 }] }).some((p) => p.x === 22 && p.y === 24));
});

// A finished level 6 room, whose creeps walk in straight lines. `market` is what the market has decided.
function grown(market, { level = 6, structures = [], sites = [] } = {}) {
  const tower = (x, y) => ({ structureType: 'tower', store: {}, pos: { x, y } });
  const ramparts = [[25, 25], [23, 23], [27, 23]].map(([x, y]) => ({ structureType: 'rampart', pos: { x, y } }));
  const r = fakeRoom(level, [...extensions(10), tower(23, 23), tower(27, 23), ...ramparts, ...structures], sites, { x: 37, y: 31 });
  const find = r.find;
  const line = (from) => (to) => {
    const steps = [];
    let { x, y } = from;
    while (x !== to.x || y !== to.y) steps.push({ x: (x += Math.sign(to.x - x)), y: (y += Math.sign(to.y - y)) });
    return steps;
  };
  for (const { pos } of [...find('spawns'), ...find('sources')]) pos.findPathTo = line(pos);
  r.find = (type) => (type === 'minerals' ? [{ pos: new RoomPosition(30, 42) }] : find(type));
  Memory.market = market && { [r.name]: market };
  return r;
}

test('the extractor is placed only when our mineral is to be sold', () => {
  assert.deepEqual(buildAll(grown({ build: true, mine: false })).map((round) => round.map((c) => c.type).join()), ['terminal', 'lab']);
});

test('extractor, terminal and lab are placed one after the other, only when the market says so', () => {
  const r = grown({ build: true, mine: true });
  assert.deepEqual(buildAll(r).map((round) => round.map((c) => c.type).join()), ['extractor', 'terminal', 'lab']);
  const at = (type) => r.find('structures').find((s) => s.structureType === type).pos;
  assert.deepEqual(at('extractor'), { x: 30, y: 42 });
  const way = r.find('spawns')[0].pos.findPathTo(economy.dropSpot(r));
  for (const pos of [at('terminal'), at('lab')]) assert.ok(!way.some((step) => range(step, pos) === 0));
  assert.ok(way.some((step) => range(step, at('lab')) === 1));
  assert.ok([1, 2].includes(range(at('lab'), at('terminal'))));
  for (const off of [undefined, {}, { build: false }]) assert.deepEqual(buildAll(grown(off)), []);
  assert.deepEqual(buildAll(grown({ build: true, mine: true }, { level: 5 })), []);
});

test('nothing for the boosts is placed beside another site, or before the extensions stand', () => {
  const site = { structureType: 'terminal', pos: { x: 30, y: 20 } };
  const busy = grown({ build: true }, { sites: [site] });
  run(busy);
  assert.deepEqual(busy.created, []);
  const short = grown({ build: true });
  short.find('structures').splice(0, 1);
  run(short);
  assert.deepEqual(short.created.map((c) => c.type), ['extension']);
});

test('for a sale of our mineral extractor and terminal are placed, and no lab', () => {
  const sale = { build: true, mine: true, orders: [], yes: 3 };
  const extractor = { structureType: 'extractor', pos: { x: 30, y: 42 } };
  const terminal = { structureType: 'terminal', pos: { x: 27, y: 27 }, store: {} };
  const placed = (market, structures = [], options = {}) => {
    const r = grown(market, { structures, ...options });
    run(r);
    return r.created.map((c) => c.type);
  };
  assert.deepEqual(placed({ sale }), ['extractor']);
  assert.deepEqual(placed({ sale }, [extractor]), ['terminal']);
  assert.deepEqual(placed({ sale }, [extractor, terminal]), []);
  assert.deepEqual(placed({ sale }, [], { level: 5 }), []);
  assert.deepEqual(placed({ sale: { ...sale, build: false } }), []);
});

test('the terminal waits until the partners\' rooms are connected', () => {
  const extractor = { structureType: 'extractor', pos: { x: 30, y: 42 } };
  const r = grown({ build: true, buy: [{ room: 'W9N9' }], sell: [] }, { structures: [extractor] });
  let joined = false;
  Game.map.hasTerminalConnection = () => joined;
  run(r);
  assert.deepEqual(r.created, []);
  joined = true;
  run(r);
  delete Game.map.hasTerminalConnection;
  assert.deepEqual(r.created.map((c) => c.type), ['terminal']);
});

test('lab and terminal cut no path, and none is found where they would', () => {
  const spawn = { x: 25, y: 25 };
  const way = Array.from({ length: 10 }, (_, i) => ({ x: 26 + i, y: 25 }));
  const input = (isWall) => ({
    spawn, spot: { x: 36, y: 25 }, way, ways: new Set(way.map(key)), isWall, blocked: new Set([key(spawn)]), occupied: new Set(), parked: [], reach: [{ x: 38, y: 25 }], avoid: [],
  });
  const open = planLab(input(() => false));
  assert.equal(range(open.lab, spawn), 2); // the first tile of the way that has room beside it
  // A corridor of one tile: whatever is not a wall is the way itself.
  assert.equal(planLab(input((x, y) => y !== 25)), null);
  // Two tiles wide, with a rock on the way: only the tile beside it leads past.
  const rock = planLab(input((x, y) => (y !== 25 && y !== 24) || (x === 28 && y === 25)));
  assert.ok(rock === null || (range(rock.lab, { x: 28, y: 24 }) > 0 && range(rock.terminal, { x: 28, y: 24 }) > 0));
});

test('a lab is found for a terminal that stands, also when the creeps\' way has moved off it', () => {
  const spawn = { x: 25, y: 25 };
  const way = Array.from({ length: 10 }, (_, i) => ({ x: 26 + i, y: 25 }));
  const lab = (terminal, over = {}) => planLab({
    spawn, spot: { x: 36, y: 25 }, way, ways: new Set(way.map(key)), isWall: () => false, blocked: new Set([key(spawn), key(terminal)]), occupied: new Set(), parked: [], reach: [terminal], avoid: [], terminal, ...over,
  }).lab;
  const besideWay = (tile) => way.some((step) => range(step, tile) === 1);
  const near = lab({ x: 28, y: 23 });
  assert.ok(besideWay(near) && range(near, { x: 28, y: 23 }) <= 2);
  // Too far for a tile that touches both: beside the way comes first.
  assert.ok(besideWay(lab({ x: 28, y: 35 })));
  // No tile beside the way is free: near the terminal then.
  const taken = new Set(way.flatMap(({ x, y }) => [-1, 0, 1].flatMap((dx) => [-1, 0, 1].map((dy) => key({ x: x + dx, y: y + dy })))));
  assert.ok(range(lab({ x: 28, y: 23 }, { occupied: taken }), { x: 28, y: 23 }) <= 5);
});

const spawnsPlaced = (r) => r.created.filter((c) => c.type === 'spawn');

// Whether rooms behind the neighbors are mined, which is what asks for a second spawn (remote.shortOfTime).
const short = (t, value = true) => t.mock.method(remote, 'shortOfTime', () => value);

test('a second spawn is placed at levels 7 and 8 before anything else, and none below', (t) => {
  for (const level of [1, 2, 3, 4, 5, 6, 7, 8]) {
    Object.assign(CONTROLLER_STRUCTURES.extension, { 8: 60 });
    CONTROLLER_STRUCTURES.tower[8] = 6;
    const r = fakeRoom(level);
    short(t);
    run(r);
    assert.equal(spawnsPlaced(r).length, level >= 7 ? 1 : 0, `level ${level}`);
    if (level >= 7) assert.equal(r.created.find((c) => c.type !== 'container').type, 'spawn');
  }
});

test('a second spawn that stands or has its site is not placed again, and a lost one is not added below level 7', (t) => {
  short(t);
  const second = { structureType: 'spawn', pos: { x: 27, y: 25 } };
  for (const r of [fakeRoom(7, [second]), fakeRoom(7, [], [second]), fakeRoom(6, [])]) {
    run(r);
    assert.equal(spawnsPlaced(r).length, 0);
  }
});

test('a second spawn is placed only while time is short, and one that stands is kept', (t) => {
  for (const [value, placed] of [[false, 0], [true, 1]]) {
    short(t, value);
    const r = fakeRoom(7);
    run(r);
    assert.equal(spawnsPlaced(r).length, placed, `short ${value}`);
  }
  short(t, false);
  const second = { structureType: 'spawn', pos: { x: 27, y: 25 }, destroy: () => assert.fail('destroyed') };
  const r = fakeRoom(7, [second]);
  run(r);
  assert.equal(spawnsPlaced(r).length, 0);
});

test('the second spawn and the extensions placed after it keep every path, to the new spawn too', (t) => {
  short(t);
  const r = fakeRoom(7);
  run(r);
  const [spawn] = spawnsPlaced(r);
  assert.equal(range(spawn, { x: 25, y: 25 }), 2);
  for (const c of r.created.filter((o) => o.type !== 'spawn')) assert.notDeepEqual([c.x, c.y], [spawn.x, spawn.y]);
  // Walls all around the spawn but one gap: no extension may close it.
  const gap = { x: 29, y: 25 };
  const walled = (x, y) => range({ x, y }, { x: 29, y: 27 }) === 1 && !(x === 29 && y === 26);
  const picked = plan(room({ isWall: walled, keep: [{ x: 29, y: 27 }], count: 40 }));
  assert.ok(!picked.some((p) => range(p, gap) === 0 && p.y === 26) && !picked.some((p) => p.x === 29 && p.y === 26));
});

test('a tile that no creep can get to takes no spawn', () => {
  const pocket = { x: 27, y: 25 };
  const walled = (x, y) => range({ x, y }, pocket) === 1;
  assert.ok(!plan(room({ isWall: walled, reached: true, count: 40 })).some((p) => range(p, pocket) === 0));
});

// A level 7 room whose every tile beside `pocket` is a wall but `door`.
function pocketRoom(pocket, door, structures = []) {
  const r = fakeRoom(7, structures);
  const walled = (x, y) => range({ x, y }, pocket) === 1 && !(door && x === door.x && y === door.y);
  r.getTerrain = () => ({ get: (x, y) => (walled(x, y) ? 1 : 0) });
  return r;
}
const on = (r, tile) => r.created.filter((c) => range(c, tile) === 0);

test('the planner leaves a spawn that stands its only way out', (t) => {
  short(t);
  const door = { x: 28, y: 26 };
  const r = pocketRoom({ x: 29, y: 27 }, door, [{ structureType: 'spawn', pos: { x: 29, y: 27 } }]);
  run(r);
  assert.ok(r.created.length > 40);
  assert.deepEqual(on(r, door), []);
});

test('the planner leaves the spawn it has just picked its only way out', (t) => {
  short(t);
  // The first candidate for the spawn.
  const [pocket, door] = [{ x: 23, y: 23 }, { x: 22, y: 22 }];
  const r = pocketRoom(pocket, door);
  run(r);
  assert.deepEqual(spawnsPlaced(r).map(({ x, y }) => ({ x, y })), [pocket]);
  assert.deepEqual(on(r, door), []);
});

test('the planner puts no spawn where no creep can get to', (t) => {
  short(t);
  const pocket = { x: 23, y: 23 };
  const r = pocketRoom(pocket, null);
  run(r);
  assert.equal(spawnsPlaced(r).length, 1);
  assert.ok(!spawnsPlaced(r).some((c) => range(c, pocket) === 0));
});

// Walls on every tile beside `at` but `gap`.
const pocket = (at, gap) => (x, y) => range({ x, y }, at) === 1 && !(x === gap.x && y === gap.y);

test('no extension goes on a tile that no creep gets to', () => {
  const isWall = (x, y) => range({ x, y }, { x: 23, y: 23 }) === 1;
  assert.ok(!plan(room({ isWall, count: 20 })).some((p) => p.x === 23 && p.y === 23));
});

test('no extension locks in one picked in the same call', () => {
  const picked = plan(room({ isWall: pocket({ x: 23, y: 23 }, { x: 22, y: 22 }), count: 20 }));
  assert.ok(picked.some((p) => p.x === 23 && p.y === 23));
  assert.ok(!picked.some((p) => p.x === 22 && p.y === 22));
});

test('nothing locks in a standing extension or a site', () => {
  for (const site of [false, true]) {
    const extension = { structureType: 'extension', pos: new RoomPosition(21, 21) };
    const r = site ? fakeRoom(3, [], [extension]) : fakeRoom(3, [extension]);
    const isWall = pocket(extension.pos, { x: 22, y: 22 });
    r.getTerrain = () => ({ get: (x, y) => (isWall(x, y) ? 1 : 0) });
    run(r);
    assert.ok(r.created.length >= 10);
    assert.ok(!r.created.some((c) => c.x === 22 && c.y === 22));
  }
});

test('a source container does not take the last tile beside an extension', () => {
  const extension = { x: 12, y: 23 };
  const isWall = pocket(extension, { x: 11, y: 24 });
  const blocked = new Set([key({ x: 25, y: 25 }), key({ x: 10, y: 25 }), key(extension)]);
  assert.deepEqual(beside({ isWall, blocked }), { x: 11, y: 24 });
  const kept = beside({ isWall, blocked, keep: [extension] });
  assert.ok(kept && !(kept.x === 11 && kept.y === 24));
});

test('a colony short of CPU builds 20 extensions at level 4 and 26 at 5 and 6, also beside poor neighbors, and a young home the usual', (t) => {
  t.mock.method(remote, 'cramped', () => true);
  const placed = () => {
    Memory.cramped = { on: 1, done: { W35N35: true } };
    return [2, 3, 4, 5, 6, 7].map(placedAt);
  };
  nextTo({ a: {}, b: {} }, () => assert.deepEqual(placed(), [5, 10, 20, 26, 26, 26]));
  nextTo({ a: {} }, () => assert.deepEqual(placed(), [5, 7, 20, 26, 26, 26]));
});

test('extensions beyond the limit stay when the colony is no longer short of CPU', () => {
  const r = fakeRoom(5, extensions(26), [{ structureType: 'tower', pos: { x: 23, y: 23 } }, { structureType: 'tower', pos: { x: 27, y: 27 } }]);
  run(r);
  assert.equal(r.created.filter((c) => c.type === 'extension').length, 0);
});

// Rooms of ours by name, with a level each, at a tick. remote.owned() reads them, and so does the planner's turn.
function colonyOf(levels, time = 1) {
  const spawn = { pos: { x: 25, y: 25 } };
  Object.assign(Game, { time, cpu: { limit: 20 }, creeps: {}, rooms: Object.fromEntries(Object.entries(levels).map(([name, level]) => [name, { name, controller: { my: true, level }, find: () => [spawn] }])) });
}

test('the switch goes on only after the brake has kept a source idle for 1,500 ticks, stays on, and goes off with two rooms', () => {
  nextTo({ a: {}, b: {} }, () => {
    const three = { A: 5, B: 5, C: 5 };
    const at = (time, resting, home = 'A') => (colonyOf(three, time), remote.rests(home, resting), remote.cramped());
    assert.equal(at(100, true), false);
    assert.equal(at(1599, true), false);
    assert.equal(at(1600, false), false); // nothing held back: counted from the start again
    assert.equal(at(1700, true), false);
    assert.equal(at(3100, false, 'B'), false); // another home's brake doesn't reset this one
    colonyOf(three, 3250);
    assert.equal(remote.cramped(), false); // nobody saw it held back that long
    assert.equal(at(3251, true), true);
    assert.equal(at(3300, false), true);
    colonyOf({ A: 5, B: 5 }, 3400);
    assert.equal(remote.cramped(), false);
    assert.ok(!('cramped' in Memory));
    remote.rests('A', true);
    assert.ok(!('cramped' in Memory)); // never counted with two rooms
  });
});

// Runs the planner in rooms of the given levels while the CPU is the limit, and gives the home whose turn it is then.
function turns(t, levels, { haulers = {}, standing = {}, sites = {}, spawnless = [], full = [] } = {}) {
  const rooms = Object.fromEntries(Object.entries(levels).map(([name, level]) => {
    const towers = [{ structureType: 'tower', pos: { x: 23, y: 23 } }, { structureType: 'tower', pos: { x: 27, y: 27 } }];
    const home = fakeRoom(level, extensions(standing[name] ?? 10), [...towers, ...(sites[name] || [])]);
    Object.assign(home, { name });
    home.controller.my = true;
    if (spawnless.includes(name)) home.find(FIND_MY_SPAWNS).length = 0;
    // Walls everywhere but on the way from the spawn to the source.
    if (full.includes(name)) home.getTerrain = () => ({ get: (x, y) => (y === 25 && x > 10 && x < 26 ? 0 : 1) });
    return [name, home];
  }));
  Object.assign(Game, { cpu: { limit: 20 }, rooms, creeps: Object.fromEntries(Object.entries(haulers).flatMap(([home, n]) => Array.from({ length: n }, (_, i) => [home + i, { memory: { role: 'remoteHauler', home } }]))) });
  Object.values(rooms).forEach(run);
  return Memory.cramped.turn?.home;
}

test('the crowded numbers are built in one home at a time, first where most remote haulers are, until they stand', (t) => {
  nextTo({ a: {}, b: {} }, () => {
    Game.time = 1;
    Memory.cramped = { on: 1 };
    const three = { A: 5, B: 5, C: 4 };
    assert.equal(turns(t, three, { haulers: { A: 2, B: 5, C: 3 } }), 'B');
    assert.deepEqual(['A', 'B', 'C'].map((name) => Game.rooms[name].created.filter((c) => c.type === 'extension').length), [0, 16, 0]);
    assert.equal(turns(t, three, { haulers: { A: 9, B: 1, C: 3 }, standing: { B: 20 } }), 'B'); // kept though the count changed
    turns(t, three, { haulers: { A: 2, C: 3 }, standing: { B: 26 } });
    assert.equal(turns(t, three, { haulers: { A: 2, C: 3 }, standing: { B: 26 } }), 'C');
    assert.deepEqual(Memory.cramped.done, { B: true });
    // What is done keeps its number: a lost one is replaced.
    turns(t, three, { standing: { B: 25 } });
    assert.equal(Game.rooms.B.created.filter((c) => c.type === 'extension').length, 1);
  });
});

test('no home blocks the next one: below level 4, without a spawn, without a tile left, or after 5,000 ticks', (t) => {
  nextTo({ a: {}, b: {} }, () => {
    const haulers = { A: 9, B: 1 };
    const start = (levels, options) => {
      Game.time = 1;
      Memory.cramped = { on: 1 };
      return turns(t, levels, { haulers, ...options });
    };
    assert.equal(start({ A: 3, B: 5, C: 7 }), 'B');
    assert.equal(start({ A: 5, B: 5, C: 7 }, { spawnless: ['A'] }), 'B');
    start({ A: 5, B: 5, C: 7 }, { full: ['A'] });
    assert.ok(Memory.cramped.done.A);
    assert.equal(turns(t, { A: 5, B: 5, C: 7 }, { haulers, full: ['A'] }), 'B');
    assert.equal(start({ A: 5, B: 5, C: 7 }), 'A');
    Game.time = 5000;
    assert.equal(turns(t, { A: 5, B: 5, C: 7 }, { haulers }), 'A');
    Game.time = 5001;
    turns(t, { A: 5, B: 5, C: 7 }, { haulers });
    assert.ok(Memory.cramped.done.A);
    assert.equal(turns(t, { A: 5, B: 5, C: 7 }, { haulers }), 'B');
    // A spawn lost in the middle of its turn.
    assert.equal(start({ A: 5, B: 5, C: 7 }), 'A');
    assert.equal(turns(t, { A: 5, B: 5, C: 7 }, { haulers, spawnless: ['A'] }), 'B');
  });
});

// How many extensions a home with `standing` of them orders, in a colony of these levels. `state` is Memory.cramped.
function ordered(levels, { home = 'A', standing = 10, limit = 20, state, poor = false } = {}) {
  let count;
  nextTo({}, () => {
    const rooms = Object.fromEntries(Object.entries(levels).map(([name, level]) => {
      const towers = [[23, 23], [27, 27], [23, 27]].map(([x, y]) => ({ structureType: 'tower', pos: { x, y } }));
      const own = Object.assign(fakeRoom(level, extensions(name === home ? standing : 10), towers), { name });
      own.controller.my = true;
      return [name, own];
    }));
    Object.assign(Game, { time: 100, creeps: {}, rooms });
    Game.cpu.limit = limit;
    Memory.remote = Object.fromEntries(Object.keys(levels).map((name) => [name, { EAST: { seen: 1, taken: false, sources: poor ? { a: {} } : { a: {}, b: {} } } }]));
    if (state) Memory.cramped = structuredClone(state);
    run(rooms[home]);
    count = rooms[home].created.filter((c) => c.type === 'extension').length;
  });
  return count;
}
const ON = { on: 1, done: {} };

test('with one room a home at level 7 or 8 gets all the extensions there are, whatever the neighbors offer', () => {
  for (const poor of [false, true]) {
    assert.equal(ordered({ A: 7 }, { poor }), 40);
    assert.equal(ordered({ A: 8 }, { poor }), 50);
  }
});

test('with two rooms a home at level 7 keeps what it has from level 6, and one at level 8 stops at 26', () => {
  assert.equal(ordered({ A: 7, B: 5 }), 0);
  assert.equal(ordered({ A: 7, B: 5 }, { standing: 7 }), 3);
  assert.equal(ordered({ A: 7, B: 5 }, { standing: 7, poor: true }), 0);
  for (const poor of [false, true]) {
    assert.equal(ordered({ A: 8, B: 5 }, { poor }), 16);
    for (const standing of [26, 40, 60]) assert.equal(ordered({ A: 8, B: 5 }, { poor, standing }), 0);
  }
  // A colony that gets its second room in the middle of what it builds with one orders no more, and takes nothing down.
  assert.equal(ordered({ A: 7 }, { standing: 30 }), 20);
  assert.equal(ordered({ A: 7, B: 1 }, { standing: 30 }), 0);
});

test('with three rooms and more than 20 CPU the switch never comes, and the numbers are those of two rooms', () => {
  assert.equal(ordered({ A: 7, B: 5, C: 5 }, { limit: 100 }), 0);
  assert.equal(ordered({ A: 8, B: 5, C: 5 }, { limit: 100 }), 16);
});

test('with three rooms at 20 CPU a home at level 8 stops at 26 before and after the switch, without a turn', () => {
  for (const poor of [false, true]) {
    for (const state of [undefined, ON, { on: 1, done: { A: true } }]) {
      assert.equal(ordered({ A: 8, B: 5, C: 5 }, { state, poor }), 16);
      assert.equal(ordered({ A: 8, B: 5, C: 5 }, { state, poor, standing: 26 }), 0);
    }
  }
});

test('with three rooms at 20 CPU a home at level 7 stops at 26, before and after the switch to big crews, its turn or not', () => {
  const three = { A: 7, B: 5, C: 5 };
  for (const poor of [false, true]) {
    for (const state of [undefined, ON, { on: 1, done: { A: true } }, { on: 1, done: {}, turn: { home: 'B', since: 99 } }]) {
      const says = `${JSON.stringify(state)} ${poor}`;
      assert.equal(ordered(three, { state, poor, standing: 26 }), 0, says);
      assert.equal(ordered(three, { state, poor, standing: 50 }), 0, says); // what stands is left alone
    }
    for (const state of [undefined, ON, { on: 1, done: { A: true } }]) assert.equal(ordered(three, { state, poor }), 16);
  }
});

test('with three rooms at 20 CPU homes up to level 6 keep their ten until their turn, and get 26 then', () => {
  for (const [poor, usual] of /** @type {[boolean, number][]} */ ([[false, 10], [true, 7]])) {
    for (const level of [5, 6]) {
      assert.equal(ordered({ A: level, B: 5, C: 5 }, { poor, standing: 0 }), usual);
      assert.equal(ordered({ A: level, B: 5, C: 5 }, { poor, standing: 0, state: { on: 1, done: { A: true } } }), 26);
    }
  }
});

test('a home that reaches level 7 in its turn builds on to the same number, and holds up nobody', () => {
  const state = { on: 1, done: {}, turn: { home: 'A', since: 99 } };
  assert.equal(ordered({ A: 6, B: 5, C: 5 }, { state, standing: 20 }), 6);
  assert.equal(ordered({ A: 7, B: 5, C: 5 }, { state, standing: 20 }), 6);
  assert.equal(ordered({ A: 7, B: 5, C: 5 }, { home: 'B', state: { ...state, done: { A: true } } }), 16);
});
