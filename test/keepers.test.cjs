const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

// Screeps modules load each other by bare name.
process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();

class Pos {
  constructor(x, y, roomName) { Object.assign(this, { x, y, roomName }); }
  getRangeTo(t) { const p = t.pos || t; return p.roomName === this.roomName ? Math.max(Math.abs(p.x - this.x), Math.abs(p.y - this.y)) : Infinity; }
  inRangeTo(t, n) { return this.getRangeTo(t) <= n; }
  isNearTo(t) { return this.getRangeTo(t) <= 1; }
  isEqualTo(t) { return this.getRangeTo(t) === 0; }
  getDirectionTo(t) { return [t.x - this.x, t.y - this.y]; }
  findInRange() { return []; }
  lookFor() { return []; }
}
// Straight there: the rooms of these tests have no rock but what `rock` lists.
let rock = new Set();
const search = (from, { pos }) => {
  const tiles = [];
  for (let { x, y } = from; x !== pos.x || y !== pos.y; ) {
    x += Math.sign(pos.x - x);
    y += Math.sign(pos.y - y);
    tiles.push(new Pos(x, y, pos.roomName));
  }
  return { path: tiles, cost: tiles.length, incomplete: false };
};
Object.assign(globalThis, {
  WORK: 'work', CARRY: 'carry', MOVE: 'move', CLAIM: 'claim', ATTACK: 'attack', RANGED_ATTACK: 'ranged_attack', HEAL: 'heal', TOUGH: 'tough', OK: 0,
  RESOURCE_ENERGY: 'energy', CARRY_CAPACITY: 50, HARVEST_POWER: 2, CREEP_LIFE_TIME: 1500, CREEP_CLAIM_LIFE_TIME: 600, TOWER_ENERGY_COST: 10,
  BODYPART_COST: { work: 100, carry: 50, move: 50, claim: 600, attack: 80, ranged_attack: 150, heal: 250, tough: 10 },
  FIND_MY_SPAWNS: 'spawns', FIND_MY_CREEPS: 'creeps', FIND_HOSTILE_CREEPS: 'hostiles', FIND_SOURCES: 'sources', FIND_MINERALS: 'minerals', FIND_STRUCTURES: 'structures',
  FIND_HOSTILE_STRUCTURES: 'theirs', FIND_MY_STRUCTURES: 'mine', FIND_MY_CONSTRUCTION_SITES: 'sites', FIND_CONSTRUCTION_SITES: 'allSites', FIND_DROPPED_RESOURCES: 'dropped', LOOK_CREEPS: 'creep',
  STRUCTURE_KEEPER_LAIR: 'keeperLair', STRUCTURE_INVADER_CORE: 'invaderCore', STRUCTURE_TOWER: 'tower', STRUCTURE_RAMPART: 'rampart', STRUCTURE_CONTAINER: 'container',
  STRUCTURE_EXTENSION: 'extension', STRUCTURE_SPAWN: 'spawn', STRUCTURE_LAB: 'lab', STRUCTURE_TERMINAL: 'terminal', STRUCTURE_EXTRACTOR: 'extractor',
  CONTROLLER_STRUCTURES: { spawn: { 5: 1 }, extension: { 5: 30 } }, TERRAIN_MASK_WALL: 1, TERRAIN_MASK_SWAMP: 2, OBSTACLE_OBJECT_TYPES: [],
  RoomPosition: Pos, PathFinder: { search },
});
const economy = require('economy');
const keeper = require('role.keeper');
const keepers = require('keepers');
const remote = require('remote');
const situation = require('situation');

const digits = (tiles) => tiles.map(([x, y]) => String(x).padStart(2, '0') + String(y).padStart(2, '0')).join('');
const row = (y, from, to) => Array.from({ length: to - from + 1 }, (_, i) => [from + i, y]);
// Home, a neighbor and the keeper room behind it, all entered from the left. The source is at 25,25, its lair at 25,29,
// so the last tile of the way (24,25) that is off the lair's ground is 20,25.
const way = () => [['HOME', digits(row(25, 45, 49))], ['VIA', digits(row(25, 0, 49))], ['KEEP', digits(row(25, 0, 24))]];
const lairOf = (over = {}) => ({ x: 25, y: 29, to: { x: 25, y: 25 }, rest: { x: 25, y: 26 }, ...over });

let time = 1000;
let made = 0;
let record;
let creeps;
let found;
let near = {}; // what is beside the source
// `spawnsIn`: the ticks until the next keeper comes, or null while one is there.
function world({ capacity = 1600, level = 5, spawnsIn = null, over = {} } = {}) {
  time += 10000;
  rock = new Set();
  creeps = {};
  record = {
    seen: time, scouts: 0, via: 'VIA', sources: {}, lairs: { lair: lairOf() },
    mines: { s: { x: 25, y: 25, made: ++made, distance: 80, path: way() } }, ...over,
  };
  const guard = { id: 'k', name: 'Keeperlair', owner: { username: 'Source Keeper' }, hits: 5000, pos: new Pos(25, 26, 'KEEP'), getActiveBodyparts: () => 10 };
  found = {
    structures: [{ id: 'lair', structureType: 'keeperLair', pos: new Pos(25, 29, 'KEEP') }], sources: [{ id: 's', pos: new Pos(25, 25, 'KEEP') }],
    hostiles: spawnsIn === null ? [guard] : [],
  };
  const home = {
    name: 'HOME', energyCapacityAvailable: capacity, energyAvailable: capacity, controller: { my: true, level, safeMode: 5000 },
    find: (what) => (what === 'spawns' ? [{ id: 'a', pos: new Pos(30, 25, 'HOME') }] : []),
  };
  globalThis.Memory = { remote: { HOME: { VIA: { seen: time, scouts: 0, sources: {} }, KEEP: record } } };
  const source = { id: 's', pos: new Pos(25, 25, 'KEEP') };
  source.pos.findInRange = (what) => near[what] || [];
  globalThis.Game = {
    time, creeps, spawns: {}, cpu: { bucket: 10000, limit: 20 },
    rooms: { HOME: home, KEEP: { name: 'KEEP', find: (what) => found[what] || [] } },
    map: { describeExits: (name) => ({ HOME: { 3: 'VIA' }, VIA: { 3: 'KEEP', 7: 'HOME' } })[name] || {}, getRoomTerrain: () => ({ get: (x, y) => (rock.has(`${x},${y}`) ? 1 : 0) }) },
    getObjectById: (id) => ({ lair: { ticksToSpawn: spawnsIn ?? undefined }, s: source })[id] || null,
  };
  economy.reachableCapacity = () => capacity;
  situation.assess = () => ({ name: 'grow', why: '' });
  situation.read = () => /** @type {any} */ ({ bucket: Game.cpu.bucket });
  return home;
}
const PARTS = { keeper: { move: 6, ranged_attack: 2, heal: 4 }, remoteMiner: { work: 10, move: 10 }, remoteHauler: { carry: 16, move: 16 } };
function add(role, x, y, room = 'KEEP', over = {}) {
  const name = `${role}-${Object.keys(creeps).length}`;
  const did = [];
  const body = Object.entries(PARTS[role]).flatMap(([type, n]) => new Array(n).fill({ type, hits: 100 }));
  const call = (what) => (...args) => (did.push([what, ...args]), 0);
  return (creeps[name] = {
    name, did, body, hits: 1200, hitsMax: 1200, fatigue: 0, ticksToLive: 1400, pos: new Pos(x, y, room), room: { name: room, createConstructionSite: () => 0 },
    store: { energy: 0, getUsedCapacity() { return this.energy; }, getFreeCapacity() { return 800 - this.energy; } },
    getActiveBodyparts: (type) => PARTS[role][type] || 0,
    ...Object.fromEntries(['move', 'moveTo', 'heal', 'rangedAttack', 'harvest', 'pickup', 'suicide', 'build', 'repair', 'withdraw'].map((n) => [n, call(n)])),
    ...over, memory: { role, home: 'HOME', room: 'KEEP', ...(role === 'keeper' ? { crew: 7 } : { source: 's' }), ...over.memory },
  });
}
const survey = (home) => keepers.survey(home, remote.survey(home));
const step = (list) => list.forEach((c) => keepers.act(c));
const moved = (creep) => creep.did.filter(([what]) => what === 'move' || what === 'moveTo').map(([, to]) => (Array.isArray(to) ? to : [to.x, to.y]));

test('the crew is ordered one by one, then the miner and the haulers, and nothing when they are there', () => {
  const home = world();
  const first = survey(home).next;
  assert.deepEqual([first.role, first.room, first.crew, first.body.length], ['keeper', 'KEEP', time, 12]);
  assert.equal(first.body.reduce((n, part) => n + BODYPART_COST[part], 0), 1600);
  // One that is begun goes before the other rooms' miners and haulers.
  add('keeper', 5, 25);
  assert.equal(survey(home).urgent.crew, 7);
  add('keeper', 5, 25);
  add('keeper', 5, 25);
  const miner = survey(home);
  assert.deepEqual([miner.urgent, miner.next.role, miner.next.source], [null, 'remoteMiner', 's']);
  add('remoteMiner', 5, 25);
  assert.equal(survey(home).next.role, 'remoteHauler');
  for (let i = 0; i < 3; i++) add('remoteHauler', 5, 25);
  const { urgent, next, income } = survey(home);
  assert.deepEqual([urgent, next, income], [null, null, 12]);
});

test('the next crew is ordered in time to relieve the old one', () => {
  const home = world();
  const crew = [1, 2, 3].map(() => add('keeper', 5, 25));
  const live = (...ticks) => {
    crew.forEach((c, i) => (c.ticksToLive = ticks[i]));
    return survey(home).urgent;
  };
  // 36 ticks each in the spawn, 80 to walk, 15 to gather and 40 for what the spawn has begun.
  assert.equal(live(244, 244, 244), null);
  assert.equal(live(243, 243, 243).crew, time);
  // This one took home 100 ticks for each creep.
  assert.equal(live(436, 536, 636), null);
  assert.equal(live(435, 535, 635).crew, time);
});

test('without a keeper room in reach, or the energy for a crew, nothing is ordered and no extension added', () => {
  const none = { urgent: null, next: null, income: 0 };
  const poorer = world({ capacity: 1550 });
  assert.deepEqual(survey(poorer), none);
  assert.equal(keepers.wanted(poorer), true); // that is what the extensions are for
  for (const [options, change] of [
    [{ level: 4 }, () => {}],
    [{}, () => (record.mines.s.distance = 131)],
    [{}, () => delete record.mines],
    [{}, () => (Memory.remote = {})],
  ]) {
    const home = world(options);
    change();
    assert.deepEqual([survey(home), keepers.wanted(home)], [none, false]);
  }
});

test('two crews lost in a row close the room for 5,000 ticks, one that grew old starts the count again', () => {
  const home = world();
  const lose = (id, ticksToLive) => {
    const crew = add('keeper', 10, 25, 'KEEP', { ticksToLive, memory: { crew: id } });
    survey(home);
    delete creeps[crew.name];
    Game.time++;
    return survey(home).next;
  };
  assert.ok(lose(1, 900));
  assert.ok(lose(2, 5));
  assert.ok(lose(3, 900));
  assert.equal(lose(4, 900), null);
  const until = Game.time + 5000;
  Game.time = until - 1;
  assert.equal(survey(home).next, null);
  Game.time = until;
  assert.equal(survey(home).next.role, 'keeper');
});

test('an invader core, a tower or a rampart keeps everybody out, and an armed stranger closes the room, but no keeper does', () => {
  const home = world();
  const look = () => keeper.look(Game.rooms.KEEP, record);
  look();
  assert.deepEqual([record.fort, record.hostile], [undefined, undefined]);
  for (const structureType of ['invaderCore', 'tower', 'rampart']) {
    found.structures.push({ id: 'x', structureType });
    look();
    Game.time++;
    assert.equal(survey(home).next, null);
    found.structures.pop();
    look();
    Game.time++;
    assert.equal(survey(home).next.role, 'keeper');
  }
  const invader = { name: 'x', owner: { username: 'Invader' }, pos: new Pos(3, 3, 'KEEP'), getActiveBodyparts: (type) => (type === 'attack' ? 1 : 0) };
  found.hostiles.push(invader);
  look();
  assert.equal(record.hostile, Game.time);
  assert.equal(survey(home).next, null);
  const miner = add('remoteMiner', 10, 25);
  step([miner]);
  assert.deepEqual(moved(miner), [[-1, 0]]);
  found.hostiles.pop();
  look();
  assert.equal(record.hostile, undefined);
});

test('a crew that is there fights an invader itself: the room stays open for it, and the others leave', () => {
  world();
  const invader = { id: 'i', name: 'x', hits: 1000, owner: { username: 'Invader' }, pos: new Pos(12, 25, 'KEEP'), getActiveBodyparts: (type) => (type === 'attack' ? 1 : 0) };
  found.hostiles.push(invader);
  const crew = [8, 7, 6].map((x) => add('keeper', x, 25, 'KEEP', { memory: { inside: true, formed: true } }));
  const miner = add('remoteMiner', 10, 25);
  found.creeps = crew;
  keeper.look(Game.rooms.KEEP, record);
  assert.deepEqual([record.hostile, record.raid], [undefined, Game.time]);
  step([miner, ...crew]);
  assert.deepEqual(moved(miner), [[-1, 0]]);
  assert.deepEqual(moved(crew[0]), [[12, 25]]);
  invader.pos = new Pos(11, 25, 'KEEP');
  Game.time++;
  step(crew);
  assert.ok(crew[0].did.some(([what, target]) => what === 'rangedAttack' && target === invader));
  // Not a crowd, and not a player's.
  invader.owner = { username: 'other' };
  keeper.look(Game.rooms.KEEP, record);
  assert.deepEqual([record.hostile, record.raid], [Game.time, undefined]);
});

test('a highway gets no lairs or mines, a keeper room does, and neither has sources for the other rules', () => {
  world();
  const seen = (structures) => {
    found.structures = structures;
    Memory.remote.HOME.KEEP = { scouts: 0, via: 'VIA' };
    remote.run(Game.rooms.HOME);
    const { sources, mines, lairs } = Memory.remote.HOME.KEEP;
    return [sources, mines && Object.keys(mines), lairs && Object.keys(lairs)];
  };
  assert.deepEqual(seen([]), [{}, undefined, undefined]);
  assert.deepEqual(seen([{ id: 'lair', structureType: 'keeperLair', pos: new Pos(25, 29, 'KEEP') }]), [{}, ['s'], ['lair']]);
});

test('an incomplete crew waits before the entrance, off the way, and a complete one goes in', () => {
  world();
  const { gather } = keepers.siteOf('HOME', 'KEEP');
  assert.equal(gather.length, 3);
  assert.ok(gather.every((t) => t.roomName === 'VIA' && t.y !== 25 && t.x < 48));
  const crew = gather.slice(0, 2).map((t) => add('keeper', t.x, t.y, 'VIA'));
  step(crew);
  assert.deepEqual(crew.map((c) => [moved(c), c.memory.inside]), [[[], undefined], [[], undefined]]);
  crew.push(add('keeper', gather[2].x, gather[2].y, 'VIA'));
  Game.time++;
  step(crew);
  assert.ok(crew.every((c) => c.memory.inside));
  Game.time++;
  step(crew);
  assert.ok(crew.every((c) => moved(c).length === 1));
});

test('inside, the crew steps only while all are together and rested, and leaves when one is lost', () => {
  const inside = { memory: { inside: true, formed: true } };
  const play = (places, fatigue = 0) => {
    world();
    const crew = places.map(([x, y]) => add('keeper', x, y, 'KEEP', inside));
    crew[crew.length - 1].fatigue = fatigue;
    step(crew);
    return crew.map((c) => moved(c).length);
  };
  assert.deepEqual(play([[8, 25], [7, 25], [6, 25]]), [1, 1, 1]);
  assert.deepEqual(play([[8, 25], [7, 25], [6, 25]], 2), [0, 0, 0]);
  assert.deepEqual(play([[8, 25], [7, 25], [5, 25]]), [0, 0, 1]);
  const [first] = play([[8, 25], [7, 25]]);
  assert.equal(first, 1);
  assert.ok(Object.values(creeps).every((c) => !c.memory.inside));
});

test('in reach of a keeper all shoot it, and heal the one it has hurt', () => {
  world();
  const tiles = keeper.post('KEEP', record, 'lair');
  const crew = tiles.map(({ x, y }) => add('keeper', x, y, 'KEEP', { memory: { inside: true, formed: true, lair: 'lair' } }));
  crew[2].hits = 1100;
  step(crew);
  const [middle, , hurt] = crew;
  assert.ok(crew.every((c) => c.did.some(([what, target]) => what === 'rangedAttack' && target.id === 'k')));
  assert.ok([middle, hurt].every((c) => c.did.some(([what, target]) => what === 'heal' && target === hurt)));
  assert.ok(crew.every((c) => moved(c).length === 0));
});

test('the post is at range 3 of where the keeper rests and no nearer to its way around the rock', () => {
  world();
  // Its way leads along the left side, so the crew must not stand there.
  const bend = [[24, 28], [23, 27], [22, 26], [22, 25], [23, 24], [24, 24], [25, 24]];
  PathFinder.search = () => /** @type {any} */ ({ path: bend.map(([x, y]) => new Pos(x, y, 'KEEP')) });
  record.lairs = { bent: lairOf({ rest: { x: 25, y: 24 } }) };
  try {
    const tiles = keeper.post('KEEP', record, 'bent');
    assert.equal(tiles.length, 3);
    for (const t of tiles) {
      assert.equal(keeper.range(t, { x: 25, y: 24 }), 3);
      for (const [x, y] of bend) assert.ok(keeper.range(t, { x, y }) >= 3, `${t.x},${t.y}`);
    }
  } finally {
    PathFinder.search = /** @type {any} */ (search);
  }
});

test('a miner and a hauler are off the ground of a lair when its keeper comes', () => {
  for (const role of ['remoteMiner', 'remoteHauler']) {
    // 4 tiles to 20,25 and 4 ticks to spare.
    for (const [spawnsIn, leaves] of [[9, false], [8, true]]) {
      world({ spawnsIn });
      const creep = add(role, 24, 25);
      step([creep]);
      assert.deepEqual(moved(creep), leaves ? [[-1, 0]] : [], `${role} ${spawnsIn}`);
    }
    // It waits beside the way until there is time for something: 2 x 5 tiles, 4 to spare and 15 of work.
    for (const [spawnsIn, to] of [[null, [0, -1]], [29, [0, -1]], [30, [1, 0]]]) {
      world({ spawnsIn });
      const creep = add(role, 20, 25);
      step([creep]);
      const [[dx, dy]] = moved(creep);
      assert.ok(to[0] ? dx === 1 && dy === 0 : dy !== 0, `${role} ${spawnsIn}`);
    }
  }
});

test('the miner builds a container under itself, stands on it and mends it, and haulers empty it', () => {
  const built = [];
  const play = (role, x, energy, beside) => {
    world({ spawnsIn: 200 });
    near = beside;
    Game.rooms.KEEP.createConstructionSite = (...args) => built.push(args);
    const creep = add(role, x, 25, 'KEEP', { room: Game.rooms.KEEP });
    creep.store.energy = energy;
    step([creep]);
    return creep.did.map(([what]) => what);
  };
  const site = { structureType: 'container', pos: new Pos(24, 25, 'KEEP') };
  const box = (hits, energy = 0) => ({ structures: [{ ...site, hits, hitsMax: 250000, store: { energy } }] });
  try {
    assert.deepEqual(play('remoteMiner', 24, 100, {}), ['harvest']);
    assert.deepEqual(built, [[24, 25, 'container']]);
    assert.deepEqual(play('remoteMiner', 24, 49, { sites: [site] }), ['harvest']);
    assert.deepEqual(play('remoteMiner', 24, 50, { sites: [site] }), ['build']);
    assert.deepEqual(play('remoteMiner', 24, 100, box(150000)), ['harvest']);
    assert.deepEqual(play('remoteMiner', 24, 100, box(149999)), ['repair']);
    assert.deepEqual(play('remoteMiner', 23, 100, box(250000)), ['harvest', 'moveTo']);
    assert.deepEqual(play('remoteHauler', 23, 0, box(250000, 500)), ['withdraw']);
    assert.deepEqual(play('remoteHauler', 23, 0, box(250000, 800)), ['withdraw', 'move']);
  } finally {
    near = {};
  }
});

test('a loaded hauler goes straight to the controller while home has haulers of its own and energy to order with', () => {
  const unload = (energy, own) => {
    const home = world();
    home.energyAvailable = energy;
    home.find = (what) => (what === 'creeps' && own ? [{ memory: { role: 'hauler' } }] : []);
    economy.controllerContainer = () => undefined;
    economy.dropSpot = () => /** @type {any} */ (new Pos(10, 10, 'HOME'));
    const hauler = add('remoteHauler', 12, 10, 'HOME', { room: home, memory: { working: true } });
    hauler.store.energy = 800;
    return [keepers.act(hauler), moved(hauler)];
  };
  assert.deepEqual(unload(300, true), [true, [[10, 10]]]);
  // Else it unloads like any other remote hauler.
  assert.deepEqual(unload(299, true), [false, []]);
  assert.deepEqual(unload(1600, false), [false, []]);
});

test('a colony without creeps and with 200 energy orders for home first, keeper room or not', () => {
  const home = world();
  home.energyAvailable = 200;
  const orders = [];
  const spawn = { spawnCreep: (body, name, { memory }) => (orders.push([memory.role, body.length]), 0) };
  const spawning = require('spawning');
  const counts = require('survey');
  const original = counts.survey;
  home.find = (what) => (what === 'spawns' ? [spawn] : []);
  counts.survey = () => /** @type {any} */ ({
    sources: [{ id: 'h', distance: 20, miners: 0, maxMiners: 3, minerWork: 5, missingWork: 5, energyPerTick: 0, carry: 0 }],
    harvesters: 0, builders: 0, upgraders: 0, upgraderWork: 0, places: 6, level: 5, energy: 200, pile: 0, hasSites: false, towerSite: false,
  });
  try {
    spawning.run(home);
  } finally {
    counts.survey = original;
  }
  assert.equal(orders[0][0], 'harvester');
});
