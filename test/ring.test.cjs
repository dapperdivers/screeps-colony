const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

// Screeps modules load each other by bare name.
process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();

class Pos {
  constructor(x, y, roomName) { Object.assign(this, { x, y, roomName }); }
  getRangeTo(t) { const p = t.pos || t; return Math.max(Math.abs(p.x - this.x), Math.abs(p.y - this.y)); }
  inRangeTo(t, n) { return this.getRangeTo(t) <= n; }
  isNearTo(t) { const p = t.pos || t; return p.roomName === this.roomName && this.getRangeTo(p) <= 1; }
  getDirectionTo(t) { return `${t.x},${t.y}`; }
}
Object.assign(globalThis, {
  WORK: 'work', CARRY: 'carry', MOVE: 'move', CLAIM: 'claim', OK: 0, RESOURCE_ENERGY: 'energy', ATTACK: 'attack', RANGED_ATTACK: 'ranged_attack', HEAL: 'heal', TOUGH: 'tough',
  FIND_HOSTILE_CREEPS: 'hostiles', FIND_SOURCES: 'sources', FIND_MINERALS: 'minerals', FIND_STRUCTURES: 'allStructures', FIND_CREEPS: 'all', FIND_MY_SPAWNS: 'spawns',
  FIND_HOSTILE_STRUCTURES: 'hostileStructures', STRUCTURE_KEEPER_LAIR: 'keeperLair', STRUCTURE_INVADER_CORE: 'invaderCore', FIND_DROPPED_RESOURCES: 'dropped', FIND_MY_CREEPS: 'creeps',
  FIND_MY_CONSTRUCTION_SITES: 'sites', FIND_CONSTRUCTION_SITES: 'allSites', FIND_MY_STRUCTURES: 'structures', STRUCTURE_TOWER: 'tower', STRUCTURE_SPAWN: 'spawn', STRUCTURE_CONTAINER: 'container', TOWER_ENERGY_COST: 10,
  TERRAIN_MASK_WALL: 1, OBSTACLE_OBJECT_TYPES: ['constructedWall'], CARRY_CAPACITY: 50, HARVEST_POWER: 2, ATTACK_POWER: 30, HEAL_POWER: 12, MAX_CREEP_SIZE: 50, CREEP_LIFE_TIME: 1500, CREEP_CLAIM_LIFE_TIME: 600, TERRAIN_MASK_SWAMP: 2,
  EVENT_HARVEST: 5, EVENT_ATTACK: 1,
  BODYPART_COST: { work: 100, carry: 50, move: 50, claim: 600, attack: 80, ranged_attack: 150, heal: 250, tough: 10 },
  GCL_NOVICE: 3, GCL_NOVICE: 3, ERR_FULL: -8, ERR_GCL_NOT_ENOUGH: -15, RoomPosition: Pos,
});

const remote = require('../src/remote.js');
const ring = require('../src/ring.js');
const far = require('../src/far.js');
const totals = require('../src/totals.js');
const economy = require('../src/economy.js');
const spawning = require('../src/spawning.js');
const survey = require('../src/survey.js');

// HOME, A, B and C in a row: C is three steps away. OTHER is a second room of ours elsewhere.
const WAY = ['HOME', 'A', 'B', 'C'];
const plan = (distance) => ({ x: 9, y: 10, distance, made: 990, path: [['HOME', '4910'], ['A', '0010'], ['B', '0010'], ['C', '0010']] });
const seen = (over = {}) => ({ seen: 990, steps: 3, sources: 2, controller: true, x: 20, y: 20, made: 990, way: [...WAY], distance: 130, ...over });
const record = (over = {}) => ({ seen: 990, scouts: 0, taken: false, sources: {}, ...over });
const third = (over = {}) => record({ via: 'B', ring: [...WAY], sources: { near: plan(120), long: plan(140) }, controller: plan(130), ...over });
const room = (name, { level = 5 } = {}) => {
  const spawn = { id: `${name}-spawn`, pos: new Pos(25, 25, name), isActive: () => true };
  const lists = { spawns: [spawn], structures: [{ structureType: 'tower', store: { energy: 1000 } }] };
  return { name, getEventLog: () => [], energyCapacityAvailable: 800, energyAvailable: 800, controller: { my: true, level, safeMode: 100, owner: { username: 'me' }, pos: new Pos(20, 20, name) }, find: (what, opts = {}) => (lists[what] || []).filter(opts.filter || (() => true)) };
};
let rooms;
function world({ known = {}, scouting = {}, ours = ['HOME', 'OTHER'], bucket = 10000, limit = 20 } = {}) {
  const exits = { HOME: ['A'], A: ['HOME', 'B'], B: ['A', 'C'], C: ['B'] };
  globalThis.Game = {
    time: 1001, creeps: {}, rooms: {}, gcl: { level: 2 }, spawns: { a: { owner: { username: 'me' } } }, cpu: { bucket, limit }, getObjectById: () => null,
    map: { describeExits: (name) => ({ ...(exits[name] || []) }), getRoomTerrain: () => ({ get: () => 0 }) },
  };
  for (const name of ours) Game.rooms[name] = room(name);
  rooms = { A: record(), B: record({ via: 'A' }), ...known };
  globalThis.Memory = { homes: {}, remote: { HOME: rooms }, scouting: { A: seen({ steps: 1, way: ['HOME', 'A'] }), B: seen({ steps: 2, way: ['HOME', 'A', 'B'] }), C: seen(), ...scouting } };
}
const add = (role, over = {}, body = []) => {
  const name = `${role}-${Object.keys(Game.creeps).length}`;
  Game.creeps[name] = { name, memory: { role, home: 'HOME', room: 'C', ...over }, room: { name: 'C' }, pos: new Pos(9, 11, 'C'), ticksToLive: 1000, body: body.map((type) => ({ type, hits: 100 })), getActiveBodyparts: () => 1 };
};
const crew = (source, carry = 60) => {
  add('remoteMiner', { source }, new Array(5).fill('work'));
  add('remoteHauler', { source }, new Array(carry).fill('carry'));
};
const idle = (n) => { for (let i = 0; i < n; i++) add('upgrader', { home: undefined, room: undefined }); };
const listed = (open = true) => (ring.list('HOME', rooms, open), rooms.C);
const next = () => remote.nextRing(remote.survey(Game.rooms.HOME), 800);

test('a room three steps out that the explorer has seen joins the ring, one further out does not', () => {
  world({ scouting: { D: seen({ steps: 4, way: [...WAY, 'D'] }) } });
  assert.deepEqual(listed(), { scouts: 0, via: 'B', ring: WAY, controller: { x: 20, y: 20 } });
  assert.equal(rooms.D, undefined);
});

test('without a record, or with none or a broken way, nothing changes', () => {
  for (const C of [undefined, seen({ way: undefined }), seen({ way: [] }), seen({ way: 'HOME' }), seen({ way: ['OTHER', 'A', 'B', 'C'] }), seen({ seen: undefined })]) {
    world({ scouting: { C } });
    if (!C) delete Memory.scouting.C;
    assert.equal(listed(), undefined);
  }
  world();
  delete rooms.B; // the room before it is not known to the home yet
  assert.equal(listed(), undefined);
  world();
  delete Memory.scouting;
  assert.equal(listed(), undefined);
});

test('never into a room that is owned, reserved or dangerous', () => {
  for (const over of [{ owner: 'other' }, { reserved: 'other' }, { keeper: true }, { core: true }, { armed: true }, { sources: 0 }, { controller: false }]) {
    world({ scouting: { C: seen(over) } });
    assert.equal(listed(), undefined, JSON.stringify(over));
  }
});

test('never through a room that is owned, reserved or hostile, wherever it is on the way, and totals.js agrees', () => {
  const way = ['HOME', 'A', 'B', 'X', 'C'];
  const blocks = [{ taken: true, claimed: true }, { taken: true, claimed: false }, { hostile: 995 }];
  for (const name of ['A', 'B', 'X']) {
    for (const over of blocks) {
      world({ known: { C: third({ ring: way, via: 'X' }) }, scouting: { X: seen() } });
      const closed = () => (add('remoteMiner', { source: 'near' }), (Object.values(Game.creeps)[0].pos = new Pos(40, 40, 'C')), Memory.creeps = Object.fromEntries(Object.entries(Game.creeps).map(([n, c]) => [n, c.memory])), Memory.stats = undefined, totals.begin(), Memory.stats.totals.remote.C.closed);
      assert.equal(remote.closed(rooms, rooms.C), false);
      assert.equal(closed(), 0);
      Game.creeps = {};
      rooms[name] = { ...(rooms[name] || record()), ...over };
      assert.equal(remote.closed(rooms, rooms.C), true, name + JSON.stringify(over));
      assert.equal(closed(), 2);
    }
  }
  // Rooms that only the explorer knows.
  for (const over of [{ owner: 'other' }, { reserved: 'other' }, { armed: true }, { core: true }, { keeper: true }]) {
    world({ known: { C: third({ ring: way, via: 'X' }) }, scouting: { X: seen(over) } });
    assert.equal(remote.closed(rooms, rooms.C), true, JSON.stringify(over));
  }
});

test('with one room, with three or with a young one there is no ring, and its record goes once its creeps are gone', () => {
  world({ known: { C: third() } });
  assert.equal(next().role, 'remoteMiner');
  for (const young of ['HOME', 'OTHER']) {
    world({ known: { C: third() } });
    Game.rooms[young].controller.level = 3;
    assert.equal(next(), null, young);
  }
  for (const ours of [['HOME'], ['HOME', 'OTHER', 'THIRD']]) {
    world({ known: { C: third() }, ours });
    assert.equal(next(), null);
  }
  crew('near');
  assert.ok(listed(false));
  Game.creeps = {};
  assert.equal(listed(false), undefined);
});

test('while one more room may be claimed the ring waits, for 5,000 ticks at most', () => {
  world({ known: { C: third() } });
  Game.gcl.level = 3;
  assert.equal(next(), null);
  Memory.settle = { since: 1000 };
  assert.equal(next(), null);
  Memory.settle.since = Game.time - 5000;
  assert.equal(next().role, 'remoteMiner');
});

test('with more than 20 CPU the ring does not wait for a fourth claim that a novice area forbids', () => {
  for (const [status, role] of [['novice', 'remoteMiner'], ['normal', undefined]]) {
    world({ known: { C: third() }, ours: ['HOME', 'OTHER', 'THIRD'], limit: 30 });
    Game.gcl.level = 4;
    Game.map.getRoomStatus = () => ({ status });
    assert.equal(next()?.role, role, status);
  }
});

test('the best source gets its whole crew, then the room its reserver, then the next source starts', () => {
  world({ known: { C: third() } });
  assert.deepEqual([next().role, next().source], ['remoteMiner', 'near']);
  add('remoteMiner', { source: 'near' }, new Array(5).fill('work'));
  assert.deepEqual([next().role, next().source], ['remoteHauler', 'near']);
  add('remoteHauler', { source: 'near' }, new Array(60).fill('carry'));
  assert.deepEqual([next().role, next().room], ['reserver', 'C']);
  add('reserver', {}, ['claim', 'move']);
  assert.deepEqual([next().role, next().source], ['remoteMiner', 'long']);
});

test('a ring source that was started comes before a better one', () => {
  world({ known: { C: third() } });
  add('remoteMiner', { source: 'long' }, new Array(5).fill('work'));
  assert.deepEqual([next().role, next().source], ['remoteHauler', 'long']);
});

test('a ring room whose reservation lapsed is not renewed ahead of the home, unlike a neighbor', () => {
  world({ known: { C: third({ reserved: 900 }) } });
  crew('near');
  assert.equal(remote.renewal(remote.survey(Game.rooms.HOME), 800), null);
  const abroad = remote.survey(Game.rooms.HOME);
  assert.equal(abroad.reservations.find((r) => r.room === 'C').lapsed, true);
});

test('a source that leaves too little is not mined', () => {
  world({ known: { C: third({ sources: { long: plan(260) }, controller: plan(260) }) } });
  assert.equal(next(), null);
});

test('nothing new starts when spends() says no, and a crew is kept only from a bucket of 9,000', () => {
  world({ known: { C: third() }, bucket: 9500 });
  assert.equal(next(), null);
  add('remoteMiner', { source: 'near' }, new Array(5).fill('work'));
  assert.equal(next().role, 'remoteHauler');
  Game.cpu.bucket = 8999;
  assert.equal(next(), null);
  Game.cpu.bucket = 10000;
  idle(71);
  assert.equal(next(), null);
});

test('the reservation of the ring is renewed while miners are there, whatever the bucket', () => {
  world({ known: { C: third({ reserved: 1100 }) }, bucket: 5000 });
  assert.equal(remote.renewal(remote.survey(Game.rooms.HOME), 800), null);
  crew('near');
  assert.deepEqual(remote.renewal(remote.survey(Game.rooms.HOME), 800), { role: 'reserver', room: 'C', body: ['claim', 'move'] });
});

test('the usual orders never name a room of the ring, and it makes no home short of time', () => {
  world({ known: { C: third() } });
  assert.equal(remote.nextCreep(remote.survey(Game.rooms.HOME), 800), null);
  assert.equal(remote.shortOfTime(Game.rooms.HOME), false);
});

test('a room that the ring mines can still be claimed from afar', () => {
  world({ known: { C: third() } });
  assert.deepEqual(far.candidates(2), ['C']);
  delete rooms.C.ring;
  assert.deepEqual(far.candidates(2), []);
});

test('its creeps are handed over once the room is ours', () => {
  world({ known: { C: third() }, ours: ['HOME', 'OTHER', 'C'] });
  crew('near');
  listed(false);
  const [miner] = Object.values(Game.creeps);
  miner.store = { energy: 0 };
  miner.pos = new Pos(20, 20, 'C');
  assert.equal(remote.act(miner), true);
  assert.equal(miner.memory.role, 'miner');
  assert.equal(miner.memory.home, undefined);
});

// What the spawn orders, with the home as survey.survey() describes it.
function ordered(colony, energy = 800) {
  const orders = [];
  const { HOME } = Game.rooms;
  HOME.energyAvailable = energy;
  HOME.find(FIND_MY_SPAWNS)[0].spawnCreep = (body, name, { memory }) => (orders.push(memory), OK);
  const original = survey.survey;
  survey.survey = () => /** @type {any} */ ({
    sources: [{ id: 'h', distance: 20, miners: 1, maxMiners: 1, missingWork: 0, energyPerTick: 10, carry: 40 }], harvesters: 0, builders: 0, upgraders: 1, upgraderWork: 8, places: 1, level: 5,
    energy, pile: 0, hasSites: false, towerSite: false, ...colony,
  });
  try {
    spawning.run(HOME);
  } finally {
    survey.survey = original;
  }
  return orders[0];
}

test('the ring is asked only when nothing else is wanted', () => {
  world({ known: { C: third() } });
  assert.deepEqual(ordered({}), { role: 'remoteMiner', working: false, source: 'near', home: 'HOME', room: 'C' });
  // The whole memory: an order for home carries no `home` or `room` of a ring room.
  assert.deepEqual(ordered({ upgraders: 0, upgraderWork: 0, pile: 500 }), { role: 'upgrader', working: false });
  rooms.A.sources = { a: { ...plan(50), path: [['HOME', '4910'], ['A', '0010']] } };
  assert.equal(ordered({}).room, 'A');
});

test('without creeps and with 200 energy the first order is a harvester, whatever the ring wants', () => {
  world({ known: { C: third() } });
  const dead = [{ id: 'h', distance: 20, miners: 0, maxMiners: 1, missingWork: 5, energyPerTick: 0, carry: 0 }];
  assert.equal(ordered({ sources: dead, upgraders: 0, upgraderWork: 0 }, 200).role, 'harvester');
});

test('a claimer goes on to a room that we reserve ourselves', () => {
  const claimer = require('../src/role.claimer.js');
  world({ known: { C: third() } });
  Memory.settle = { rooms: { C: { home: 'HOME', way: [...WAY], x: 20, y: 20, made: 990, ticks: 300 } } };
  let claimed = false;
  const controller = { reservation: { username: 'me', ticksToEnd: 900 }, pos: new Pos(20, 20, 'C') };
  claimer.run(/** @type {any} */ ({ name: 'c', memory: { role: 'claimer', home: 'HOME', room: 'C' }, owner: { username: 'me' }, room: { name: 'C', controller }, pos: new Pos(20, 21, 'C'), claimController: () => (claimed = true) }));
  assert.equal(claimed, true);
});

// A creep of ours on a way of two tiles per room, with what it did.
const PATH = [['HOME', '48104910'], ['A', '00104910'], ['B', '00104910'], ['C', '00100110']];
function walker(role, at, x = 48, over = {}) {
  const did = [];
  const act = (what) => (to) => did.push(to?.roomName ? `${what} ${to.roomName}` : what);
  const creep = {
    memory: { role, home: 'HOME', room: 'C', ...over.memory }, room: { name: at, find: () => [] }, pos: new Pos(x, 10, at), fatigue: 0, ticksToLive: 1000, spawning: false,
    store: { energy: 0, getFreeCapacity: () => 100 }, body: [], getActiveBodyparts: () => 1,
    move: act('move'), moveTo: act('to'), harvest: act('harvest'), suicide: act('suicide'), transfer: act('transfer'),
  };
  return { creep, did };
}

test('a hostile room in the middle of the way cuts the crew off: the miner keeps mining, the hauler waits', () => {
  for (const name of ['A', 'B']) {
    for (const role of ['remoteMiner', 'remoteHauler']) {
      world({ known: { C: third({ sources: { near: { ...plan(120), path: PATH } } }) } });
      rooms[name].hostile = 995;
      const { creep, did } = walker(role, 'C', 10, { memory: { source: 'near' } });
      creep.pos = Object.assign(new Pos(10, 10, 'C'), { findInRange: () => [] });
      Game.getObjectById = () => ({ id: 'near', energy: 100, pos: Object.assign(new Pos(11, 10, 'C'), { findInRange: () => [] }) });
      assert.equal(remote.act(creep), true);
      assert.deepEqual(did, role === 'remoteMiner' ? ['harvest'] : [], `${role} ${name}`);
    }
  }
});

test('a fighter goes to a ring room over the rooms of its way, one after the other', () => {
  for (const [at, goal] of [['HOME', 'A'], ['A', 'B'], ['B', 'C']]) {
    world({ known: { C: third() } });
    const { creep, did } = walker('fighter', at);
    remote.act(creep);
    assert.deepEqual(did, [`to ${goal}`], at);
  }
});

test('the scout of a ring room walks the way to its controller', () => {
  world({ known: { C: third({ controller: { ...plan(130), path: PATH } }) } });
  const { creep, did } = walker('scout', 'HOME');
  remote.act(creep);
  assert.deepEqual(did, ['move']);
});

test('a room that another home knows by itself is not of the ring', () => {
  world({ known: { C: third() } });
  Memory.remote.OTHER = { C: record({ sources: { near: plan(200), long: plan(200) }, controller: plan(200) }) };
  assert.equal(listed(), undefined);
  // While creeps of the ring's home are still there its record stays, and the other home mines.
  rooms.C = third();
  add('remoteMiner', { source: 'near' });
  assert.ok(listed());
  assert.deepEqual(remote.survey(Game.rooms.HOME).sources.filter((s) => s.room === 'C'), []);
});

test('a young home builds no hauler for the ring', () => {
  const help = () => {
    world({ known: { C: third() } });
    add('remoteMiner', { source: 'near' }, new Array(5).fill('work'));
    Game.rooms.YOUNG = room('YOUNG', { level: 2 });
    Game.rooms.HOME.find(FIND_MY_SPAWNS)[0].spawning = {};
  };
  help();
  assert.equal(remote.help(Game.rooms.YOUNG), null);
  help();
  delete rooms.C.ring; // the same room behind a neighbor gets one
  assert.equal(remote.help(Game.rooms.YOUNG).room, 'C');
});

test('what a ring record says of a room does not close the way of the settlers', () => {
  world({ known: { B: record({ hostile: 995, ring: ['HOME', 'A', 'B'] }) } });
  const way = { home: 'HOME', way: ['HOME', 'B', 'Z'] };
  assert.equal(far.open(way), true);
  delete rooms.B.ring;
  assert.equal(far.open(way), false);
});

test('the way of a ring room is searched over all of its rooms', () => {
  world({ known: { C: third({ seen: undefined, sources: {}, controller: { x: 20, y: 20 } }) } });
  delete rooms.A;
  delete rooms.B;
  rooms.A = record({ made: 1 });
  rooms.B = record({ via: 'A' });
  const crossed = [];
  globalThis.PathFinder = {
    CostMatrix: class { set() {} },
    search: (from, goal, { roomCallback }) => {
      for (const name of ['A', 'B', 'C', 'Z']) if (roomCallback(name) !== false) crossed.push(name);
      return { path: [], incomplete: true };
    },
  };
  remote.run(Game.rooms.HOME);
  assert.deepEqual(crossed, ['A', 'B', 'C']);
});

test('a ring room whose way has changed is listed anew', () => {
  world({ known: { C: third() } });
  Memory.scouting.C = seen({ way: ['HOME', 'D', 'B', 'C'] });
  assert.equal(listed(), undefined);
});

test('the ring orders its own scout and fighter, nobody else does', () => {
  world({ known: { C: third({ hostile: 995 }) } });
  const abroad = () => ({ ...remote.survey(Game.rooms.HOME), third: new Set(['C']) });
  const fighting = { ...abroad(), fights: [{ room: 'C', body: ['move'] }] };
  assert.equal(remote.nextRing(fighting, 800).role, 'fighter');
  assert.equal(remote.nextCreep(fighting, 800), null);
  const scouting = { ...abroad(), scout: ['C'] };
  assert.equal(remote.nextRing(scouting, 800).role, 'scout');
  assert.equal(remote.nextCreep(scouting, 800), null);
});

test('the routes of a ring room are searched again after 1,500 ticks, not after 500', () => {
  const searched = (made) => {
    world({ known: { C: third({ sources: { near: { ...plan(120), made } }, controller: { ...plan(130), made: 990 } }) } });
    let searches = 0;
    globalThis.PathFinder = { CostMatrix: class { set() {} }, search: () => (searches++, { path: [], incomplete: true }) };
    Game.time = 1601;
    const { dropSpot } = economy;
    economy.dropSpot = () => new Pos(25, 25, 'HOME');
    try {
      remote.run(Game.rooms.HOME);
    } finally {
      economy.dropSpot = dropSpot;
    }
    return searches;
  };
  assert.equal(searched(990), 0);
  assert.equal(searched(100), 1);
});

test('with one free tile the ring orders no second reserver while the present one has life left', () => {
  const ordered = (lives, terrain) => {
    world({ known: { C: third({ reserved: 1051, sources: { near: plan(120) } }) } });
    for (const name in remote.tilesCache) delete remote.tilesCache[name];
    Game.map.getRoomTerrain = () => ({ get: terrain });
    crew('near');
    add('reserver', {}, ['claim', 'move']);
    Object.values(Game.creeps).at(-1).ticksToLive = lives;
    return next()?.role;
  };
  const one = (x, y) => (x === 8 && y === 9 ? 0 : 1);
  assert.equal(ordered(300, one), undefined);
  assert.equal(ordered(100, one), 'reserver');
  assert.equal(ordered(300, () => 0), 'reserver');
});
