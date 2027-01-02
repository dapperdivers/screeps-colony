const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

// Screeps modules load each other by bare name.
process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();

class Pos {
  constructor(x, y, roomName) { Object.assign(this, { x, y, roomName }); }
  getRangeTo(t) { return Math.max(Math.abs(t.x - this.x), Math.abs(t.y - this.y)); }
  inRangeTo(t, n) { return this.getRangeTo(t) <= n; }
  isNearTo(t) { const p = t.pos || t; return p.roomName === this.roomName && this.getRangeTo(p) <= 1; }
  getDirectionTo(t) { return `${t.x},${t.y}`; }
  findInRange() { return []; }
  lookFor() { return []; }
}
Object.assign(globalThis, {
  WORK: 'work', CARRY: 'carry', MOVE: 'move', CLAIM: 'claim', OK: 0, RESOURCE_ENERGY: 'energy', ATTACK: 'attack', RANGED_ATTACK: 'ranged_attack', HEAL: 'heal', TOUGH: 'tough',
  TERRAIN_MASK_WALL: 1, FIND_STRUCTURES: 'allStructures', STRUCTURE_RAMPART: 'rampart', STRUCTURE_WALL: 'constructedWall', FIND_EXIT: 10, CONSTRUCTION_COST: { constructedWall: 1, rampart: 1 }, STRUCTURE_CONTAINER: 'container', STRUCTURE_CONTROLLER: 'controller', OBSTACLE_OBJECT_TYPES: ['constructedWall', 'controller', 'spawn'],
  FIND_TOMBSTONES: 'tombstones', EVENT_ATTACK: 1, EVENT_HARVEST: 5, ATTACK_POWER: 30, RANGED_ATTACK_POWER: 10,
  BOOSTS: { attack: { UH: { attack: 2 } }, ranged_attack: { KO: { rangedAttack: 2 } }, tough: { GO: { damage: 0.7 } }, heal: { LO: { heal: 2 } } }, HEAL_POWER: 12, MAX_CREEP_SIZE: 50,
  FIND_HOSTILE_CREEPS: 'hostiles', FIND_SOURCES: 'sources', FIND_MY_SPAWNS: 'spawns', STRUCTURE_SPAWN: 'spawn', CONTROLLER_STRUCTURES: { spawn: [0, 1, 1, 1, 1, 1, 1, 2, 3] }, FIND_HOSTILE_STRUCTURES: 'hostileStructures', STRUCTURE_INVADER_CORE: 'invaderCore', FIND_DROPPED_RESOURCES: 'dropped',
  FIND_MY_CREEPS: 'creeps', LOOK_CREEPS: 'creep', FIND_MY_CONSTRUCTION_SITES: 'sites', FIND_MY_STRUCTURES: 'structures', STRUCTURE_TOWER: 'tower', TOWER_ENERGY_COST: 10, HARVEST_POWER: 2, CREEP_LIFE_TIME: 1500, CREEP_CLAIM_LIFE_TIME: 600,
  BODYPART_COST: { work: 100, carry: 50, move: 50, claim: 600, attack: 80, ranged_attack: 150, heal: 250, tough: 10 },
  RoomPosition: Pos,
});
const economy = require('economy');
const strategy = require('strategy');
const survey = require('survey');
const remote = require('remote');
const totals = require('totals');
const spawning = require('spawning');

// A home room whose neighbor to the east has one source, 60 steps away.
const plan = () => ({ x: 9, y: 10, distance: 60, made: 990, path: [['HOME', '4610471048104910'], ['EAST', '001001100210031004100510061007100810']] });
let rooms;
let creeps;
// Wall tiles of every room, and a fresh count of them for each world.
let walls = new Set();
function world(record = { seen: 990, scouts: 0, taken: false, sources: { s: plan() } }, { time = 1000, exits = { 3: 'EAST' } } = {}) {
  rooms = record ? { EAST: record } : {};
  walls = new Set();
  for (const name in remote.tilesCache) delete remote.tilesCache[name];
  creeps = {};
  globalThis.Memory = { remote: { HOME: rooms } };
  globalThis.Game = { time, creeps, rooms: {}, spawns: { a: { owner: { username: 'me' } } }, map: { describeExits: () => exits, getRoomTerrain: () => ({ get: (x, y) => (walls.has(`${x},${y}`) ? 1 : 0) }) }, getObjectById: () => null, cpu: { bucket: 10000 } };
}
// It has a spawn, or the colony would be rebuilding.
const home = (capacity = 550, level = 2) => ({
  name: 'HOME', energyCapacityAvailable: capacity, controller: { level }, find: (what) => (what === 'spawns' ? [{}] : []),
});
const body = (...parts) => parts.flatMap(([type, n]) => new Array(n).fill({ type, hits: 100 }));
const add = (role, over = {}) => (creeps[`${role}-${Object.keys(creeps).length}`] = {
  getActiveBodyparts: fit, memory: { role, home: 'HOME', room: 'EAST', source: 's' }, ticksToLive: 1400, room: { name: 'HOME' },
  getActiveBodyparts(type) { return this.body.filter((p) => p.type === type && p.hits > 0).length; },
  body: { remoteMiner: body(['work', 3], ['move', 2]), reserver: body(['claim', 1], ['move', 1]), fighter: body(['attack', 6], ['move', 6]) }[role] || body(['carry', 13], ['move', 13]), ...over,
});
const next = (capacity = 550) => remote.nextCreep(remote.survey(home(capacity)), capacity);
const visible = (over = {}) => {
  const found = { hostiles: [], creeps: [], tombstones: [], sources: [{ id: 's', pos: { x: 9, y: 10 } }], ...over };
  Game.rooms.EAST = { name: 'EAST', controller: over.controller && { pos: { x: 9, y: 20 }, ...over.controller }, find: (what) => found[what] || [], getEventLog: () => over.events || [] };
};

// Every part of the creep still works.
const fit = () => 1;

// Another player's creep. The parts listed are the ones that still work.
const foreign = (...active) => ({
  id: 'foe', owner: { username: 'other' }, body: active.map((type) => ({ type, hits: 100 })),
  getActiveBodyparts: (type) => active.filter((p) => p === type).length,
});

// The game's own, which closes a neighbor without having hurt anybody.
const npc = (...active) => ({ ...foreign(...active), owner: { username: 'Invader' } });

test('home creeps come first, and a remote one is ordered only when home wants nothing', () => {
  world();
  const orders = [];
  const spawn = { spawnCreep: (parts, name, opts) => (orders.push(opts.memory), 0) };
  const room = { ...home(), find: (what) => (what === 'spawns' ? [spawn] : []) };
  const colony = (carry) => ({
    sources: [{ id: 'h', distance: 20, miners: 1, maxMiners: 3, missingWork: 0, energyPerTick: 4, carry }],
    harvesters: 0, builders: 0, upgraders: 1, upgraderWork: 2, places: 6, level: 2, energy: 550, pile: 0, hasSites: false, towerSite: false,
  });
  const original = survey.survey;
  try {
    survey.survey = () => colony(3);
    spawning.run(room);
    survey.survey = () => colony(4);
    spawning.run(room);
  } finally {
    survey.survey = original;
  }
  assert.deepEqual(orders, [
    { role: 'hauler', working: false, source: 'h' },
    { role: 'remoteMiner', working: false, source: 's', home: 'HOME', room: 'EAST' },
  ]);
});

test('remote income lets more upgraders work', () => {
  const colony = {
    sources: [{ id: 'h', distance: 20, miners: 1, maxMiners: 3, missingWork: 0, energyPerTick: 4, carry: 4 }],
    harvesters: 0, builders: 0, upgraders: 2, upgraderWork: 4, places: 6, level: 3, pile: 500, hasSites: false, towerSite: false,
  };
  assert.equal(spawning.nextCreep(colony, 550), null);
  assert.equal(spawning.nextCreep({ ...colony, remoteIncome: 5 }, 550).role, 'upgrader');
});

test('without neighbor rooms, or before level 2 or 300 capacity, nothing is ordered', () => {
  for (const exits of [{}, null]) {
    world(null, { exits });
    remote.run(home());
    assert.equal(next(), null);
  }
  for (const early of [home(250), home(300, 1)]) {
    world(null);
    remote.run(early);
    assert.deepEqual(rooms, {});
    world();
    assert.equal(remote.nextCreep(remote.survey(early), early.energyCapacityAvailable), null);
  }
});

test('at 300 capacity a scout, a small miner and then haulers are ordered, each affordable', () => {
  world(null);
  remote.run(home(300));
  const scout = next(300);
  assert.equal(scout.role, 'scout');
  assert.ok(cost(scout.body) <= 300);
  world();
  const miner = next(300);
  assert.deepEqual(miner, { role: 'remoteMiner', room: 'EAST', source: 's', body: ['work', 'work', 'move', 'carry'] });
  assert.ok(cost(miner.body) <= 300);
  add('remoteMiner', { body: body(['work', 2], ['move', 1]) });
  const hauler = next(300);
  assert.equal(hauler.role, 'remoteHauler');
  assert.equal(cost(hauler.body), 300);
  assert.equal(next(399).role, 'remoteHauler'); // the miner is not ordered twice
});

test('a miner counts as enough from 1 energy per tick short of its source', () => {
  for (const reserved of [false, true]) {
    for (const work of [2, 3, 4, 5]) {
      world();
      if (reserved) rooms.EAST.reserved = Game.time + 1000;
      add('remoteMiner', { body: body(['work', work], ['move', 3]) });
      const [source] = remote.survey(home(800)).sources;
      assert.equal(source.miners, work >= (reserved ? 5 : 2) ? 1 : 0, `${work} WORK, reserved: ${reserved}`);
    }
  }
});

test('while the first tower is a site nothing is ordered, while a second one is, mining goes on', () => {
  const ordered = (sites, structures, level = 3) => {
    world();
    const found = { sites, structures, spawns: [{}] };
    const find = (what, opts = {}) => (found[what] || []).filter(opts.filter || (() => true));
    return remote.nextCreep(remote.survey({ ...home(550, level), find }), 550);
  };
  const tower = { structureType: 'tower', store: { energy: 1000 } };
  assert.equal(ordered([tower], []), null);
  assert.equal(ordered([tower], [tower]).role, 'remoteMiner');
  assert.equal(ordered([{ structureType: 'extension' }], [], 2).role, 'remoteMiner');
});

test('an unknown neighbor gets one scout at a time, and is given up when none arrives', () => {
  world(null);
  remote.run(home());
  assert.deepEqual(next(), { role: 'scout', room: 'EAST', body: ['move'] });
  add('scout');
  assert.equal(next(), null);
  delete creeps['scout-0'];
  for (let i = 0; i < 3; i++) remote.ordered('HOME', { role: 'scout', room: 'EAST' });
  assert.equal(next(), null);
});

test('rooms owned or reserved by others are left alone, one we reserved is not', () => {
  const look = (controller) => {
    world();
    visible({ controller });
    remote.run(home());
    return next();
  };
  assert.equal(look({ owner: { username: 'other' } }), null);
  assert.equal(look({ reservation: { username: 'other' } }), null);
  assert.equal(look({ reservation: { username: 'me' } }).role, 'remoteMiner');
  assert.equal(look({}).role, 'remoteMiner');
});

test('a room with an armed creep is left alone, then scouted before anyone mines there again', () => {
  world();
  visible({ hostiles: [npc(...new Array(20).fill('attack'))] }); // too strong for a fighter
  remote.run(home());
  assert.equal(next(), null);
  Game.rooms = {};
  Game.time = 1200;
  assert.equal(next(), null);
  Game.time = 1201;
  assert.equal(next().role, 'scout');
  rooms.EAST.sources.s.made = 1201;
  visible();
  remote.run(home());
  assert.equal(next().role, 'remoteMiner');
});

test('unarmed foreign creeps neither close a room nor keep it closed', () => {
  const unarmed = [foreign('move'), foreign('work', 'carry', 'move'), foreign('heal', 'move'), foreign()];
  world();
  visible({ hostiles: unarmed });
  remote.run(home());
  assert.equal(next().role, 'remoteMiner');
  for (const part of ['attack', 'ranged_attack']) {
    world();
    visible({ hostiles: [...unarmed, npc(...new Array(20).fill(part))] });
    remote.run(home());
    assert.equal(next(), null);
    visible({ hostiles: unarmed });
    Game.time = 1201;
    rooms.EAST.sources.s.made = 1201;
    remote.run(home());
    assert.equal(next().role, 'remoteMiner');
  }
});

test('the miner comes first, then haulers for 5 energy per tick over the round trip', () => {
  world();
  assert.deepEqual(next(), { role: 'remoteMiner', room: 'EAST', source: 's', body: ['work', 'work', 'work', 'move', 'move', 'carry', 'carry', 'carry'] });
  add('remoteMiner');
  // 5 * (2 * 60 + 4) / 50 = 12.4, so 13 CARRY.
  assert.equal(next(5600).body.filter((p) => p === 'carry').length, 13);
  assert.equal(next(550).body.length, 10);
  add('remoteHauler', { body: body(['carry', 12], ['move', 12]) });
  assert.deepEqual(next(), { role: 'remoteHauler', room: 'EAST', source: 's', body: ['carry', 'move'] });
  add('remoteHauler', { body: body(['carry', 1], ['move', 1]) });
  assert.equal(next(), null);
  rooms.EAST.sources.s.distance = 80;
  assert.equal(next(5600).body.filter((p) => p === 'carry').length, 4);
});

test('with several rooms a crew has room for 8 tiles more per way, and a small leftover stays unserved', () => {
  const carry = (distance, have, several) => {
    const body = remote.haulerFor(5600, distance, 5, have, several);
    return body ? body.filter((p) => p === 'carry').length : 0;
  };
  // 5 * (2 * 60 + 4) / 50 = 12.4 with one room, 5 * (2 * 68 + 4) / 50 = 14 with several.
  assert.deepEqual([carry(60, 0, false), carry(60, 0, true)], [13, 14]);
  assert.deepEqual([carry(50, 0, false), carry(50, 0, true)], [11, 12]);
  assert.deepEqual([carry(60, 11, false), carry(60, 12, false), carry(60, 13, false)], [2, 1, 0]);
  assert.deepEqual([carry(60, 11, true), carry(60, 12, true), carry(60, 14, true)], [3, 0, 0]);
});

test('the slack is 8 tiles, not 7', () => {
  // At 10 per tick 58 tiles take 10 * (2 * 66 + 4) / 50 = 27.2, so 28 CARRY; with 7 tiles of slack it would be 27.
  // One body holds 25, so the crew has 8 already and 20 are missing.
  const body = remote.haulerFor(5600, 58, 10, 8, true);
  assert.equal(body.filter((p) => p === 'carry').length, 20);
});

test('the nearest source comes first', () => {
  world();
  rooms.EAST.sources.near = { ...plan(), distance: 40 };
  assert.equal(next().source, 'near');
});

test('the next miner is ordered early enough for its walk', () => {
  world();
  const miner = add('remoteMiner', { ticksToLive: 136 });
  add('remoteHauler');
  assert.equal(next(), null);
  miner.ticksToLive = 135; // 15 to spawn and 2 for each of the 60 tiles
  assert.equal(next().role, 'remoteMiner');
  add('remoteMiner', { ticksToLive: undefined }); // spawning
  assert.equal(next(), null);
});

test('one route is searched per tick, and stored', () => {
  world({ seen: 990, scouts: 0, taken: false, sources: { a: { x: 9, y: 10 }, b: { x: 20, y: 20 } } }, { time: 1001 });
  let searches = 0;
  const { dropSpot } = economy;
  economy.dropSpot = () => new Pos(40, 10, 'HOME');
  globalThis.PathFinder = {
    search: () => (searches++, { path: [new Pos(49, 9, 'HOME'), new Pos(0, 9, 'EAST'), new Pos(1, 9, 'EAST')], cost: 7, incomplete: false }),
  };
  try {
    remote.run(home());
    remote.run(home());
    assert.equal(searches, 1);
    assert.deepEqual(rooms.EAST.sources.a, { x: 9, y: 10, made: 1001, distance: 5, path: [['HOME', '4909'], ['EAST', '00090109']] });
    Game.time++;
    remote.run(home());
    Game.time++;
    remote.run(home());
    assert.equal(searches, 2);
  } finally {
    economy.dropSpot = dropSpot;
  }
});

// What a remote creep does at a tile, and whether that is all.
function act(role, at, { energy = 0, working = energy > 0, ticksToLive = 1000, piles = [] } = {}) {
  const did = [];
  const [x, y, room] = at;
  const { pilesBeside } = economy;
  economy.pilesBeside = () => piles;
  const creep = {
    getActiveBodyparts: fit, memory: { role, home: 'HOME', room: 'EAST', source: 's', working }, pos: new Pos(x, y, room), room: { name: room }, fatigue: 0, ticksToLive,
    store: { energy, getFreeCapacity: () => 100 - energy },
    move: (to) => did.push(`step ${to}`),
    moveTo: (to) => did.push(`walk ${to.x},${to.y}`),
    pickup: () => did.push('pickup'),
    harvest: () => did.push('harvest'),
    suicide: () => did.push('suicide'),
  };
  try {
    did.push(remote.act(creep));
  } finally {
    economy.pilesBeside = pilesBeside;
  }
  return did;
}

test('a hauler walks out, fills up, turns back in the same tick and unloads at home', () => {
  world();
  assert.deepEqual(act('remoteHauler', [30, 30, 'HOME']), ['walk 49,10', true]);
  assert.deepEqual(act('remoteHauler', [47, 10, 'HOME']), ['step 48,10', true]);
  assert.deepEqual(act('remoteHauler', [7, 10, 'EAST'], { piles: [{ amount: 60 }] }), ['pickup', true]);
  assert.deepEqual(act('remoteHauler', [7, 10, 'EAST'], { piles: [{ amount: 100 }] }), ['pickup', 'step 6,10', true]);
  assert.deepEqual(act('remoteHauler', [5, 10, 'EAST'], { energy: 100 }), ['step 4,10', true]);
  assert.deepEqual(act('remoteHauler', [48, 10, 'HOME'], { energy: 100 }), ['step 47,10', true]);
  assert.deepEqual(act('remoteHauler', [47, 10, 'HOME'], { energy: 100 }), [false]);
});

test('a remote hauler that unloaded sets out in the same tick, unless it is too old for another trip', () => {
  world();
  const setOut = (ticksToLive) => {
    const did = [];
    remote.setOut({
      getActiveBodyparts: fit, memory: { role: 'remoteHauler', home: 'HOME', room: 'EAST', source: 's' },
      pos: new Pos(47, 10, 'HOME'),
      fatigue: 0,
      ticksToLive,
      move: (to) => did.push(`step ${to}`),
      moveTo: (to) => did.push(`walk ${to.x},${to.y}`),
    });
    return did;
  };
  assert.deepEqual(setOut(1000), ['step 48,10']);
  assert.deepEqual(setOut(121), ['step 48,10']);
  assert.deepEqual(setOut(120), []); // next tick it has 119 left and collect() recycles it
});

test('a hauler too old for another trip makes room for the next one', () => {
  world();
  assert.deepEqual(act('remoteHauler', [30, 30, 'HOME'], { ticksToLive: 119 }), ['suicide', true]);
  assert.deepEqual(act('remoteHauler', [7, 10, 'EAST'], { energy: 50, working: false, ticksToLive: 79 }), ['step 6,10', true]);
});

test('a creep abroad goes home when a hostile shows up, and one at home stays there', () => {
  world();
  rooms.EAST.hostile = 1000;
  for (const role of ['remoteMiner', 'remoteHauler']) {
    assert.deepEqual(act(role, [5, 10, 'EAST']), ['step 4,10', true]);
    assert.deepEqual(act(role, [47, 10, 'HOME']), [true]);
  }
  assert.deepEqual(act('remoteHauler', [47, 10, 'HOME'], { energy: 50 }), [false]);
});

test('a creep that is stuck leaves the route for a while', () => {
  world();
  const did = [];
  const creep = {
    getActiveBodyparts: fit, memory: { role: 'remoteMiner', home: 'HOME', room: 'EAST', source: 's' }, pos: new Pos(3, 10, 'EAST'), room: { name: 'EAST' }, fatigue: 0, store: { energy: 0 },
    move: () => did.push('step'), moveTo: () => did.push('walk'),
  };
  for (let i = 0; i < 5; i++, Game.time++) remote.act(creep);
  assert.deepEqual(did, ['step', 'step', 'step', 'walk', 'walk']);
});

test('a creep that changes rooms every tick counts as stuck and starts its detour, on either side', () => {
  world();
  const did = [];
  const creep = {
    getActiveBodyparts: fit, memory: { role: 'remoteMiner', home: 'HOME', room: 'EAST', source: 's' }, fatigue: 0, store: { energy: 0 },
    move: () => did.push('step'), moveTo: (to) => did.push(`walk ${to.roomName} ${to.x},${to.y}`),
  };
  // The game moves it from an exit tile to the other room, as long as something is in its way there.
  const sides = [new Pos(0, 10, 'EAST'), new Pos(49, 10, 'HOME')];
  for (let i = 0; i < 7; i++, Game.time++) {
    creep.pos = sides[i % 2];
    creep.room = { name: creep.pos.roomName };
    remote.act(creep);
  }
  // At home the route's next tile is in the other room, so nothing moves there. The fifth tick counts three.
  assert.deepEqual(did, ['step', 'step', 'walk EAST 8,10', 'walk HOME 49,10', 'walk EAST 8,10']);
});

test('a creep that turns around once is not stuck', () => {
  world();
  const creep = { getActiveBodyparts: fit, memory: { role: 'remoteMiner', home: 'HOME', room: 'EAST', source: 's' }, room: { name: 'EAST' }, fatigue: 0, store: { energy: 0 }, move: () => 0, moveTo: () => 0 };
  const seen = [3, 4, 3, 2].map((x) => {
    creep.pos = new Pos(x, 10, 'EAST');
    Game.time++;
    remote.act(creep);
    return creep.memory.stuck;
  });
  assert.deepEqual(seen, [0, 0, 1, 0]);
});

// The neighbor with a way to its controller, and what a reserved source needs: 5 WORK, and 25 CARRY for 60 steps.
const claimable = (over = {}) => ({
  seen: 990, scouts: 0, taken: false, sources: { s: plan() },
  controller: { x: 9, y: 20, made: 990, distance: 70, path: [['EAST', '00100110']] }, ...over,
});
const staff = (carry, work = 3) => {
  add('remoteMiner', { body: body(['work', work], ['move', 3]) });
  add('remoteHauler', { body: body(['carry', carry], ['move', carry]) });
};

test('a room gets its reserver only after its miner and haulers', () => {
  world(claimable());
  assert.equal(next(800).role, 'remoteMiner');
  add('remoteMiner');
  assert.equal(next(800).role, 'remoteHauler');
  add('remoteHauler');
  assert.equal(next(600), null);
  assert.equal(next(650).role, 'reserver');
  assert.deepEqual(next(800), { role: 'reserver', room: 'EAST', body: ['claim', 'move'] });
  assert.deepEqual(next(1300).body, ['claim', 'claim', 'move', 'move']);
  add('reserver', { ticksToLive: undefined });
  assert.equal(next(800), null);
});

test('one room is reserved at a time, nearest first, and only when all are staffed', () => {
  world(claimable());
  rooms.WEST = claimable({ sources: { w: { ...plan(), distance: 40 } } });
  staff(13);
  assert.equal(next(800).source, 'w');
  add('remoteMiner', { getActiveBodyparts: fit, memory: { role: 'remoteMiner', home: 'HOME', room: 'WEST', source: 'w' } });
  add('remoteHauler', { getActiveBodyparts: fit, memory: { role: 'remoteHauler', home: 'HOME', room: 'WEST', source: 'w' } });
  assert.equal(next(800).room, 'WEST');
  const reserver = add('reserver', { getActiveBodyparts: fit, memory: { role: 'reserver', home: 'HOME', room: 'WEST' }, ticksToLive: 500 });
  assert.equal(next(800), null);
  rooms.WEST.reserved = 1002;
  assert.equal(next(800).role, 'remoteMiner'); // the reserved room is staffed for its new income first
  reserver.memory.room = 'EAST';
  rooms.WEST.reserved = 990;
  assert.equal(next(800), null);
});

test('no reserver for a taken or hostile room, one without a way, or one too far to pay back', () => {
  for (const over of [{ taken: true, claimed: false }, { hostile: 900 }, { controller: undefined }, { controller: { x: 9, y: 20 } }]) {
    world(claimable(over));
    staff(13);
    assert.equal(next(800), null);
  }
  world(claimable());
  staff(50);
  rooms.EAST.sources.s.distance = 200;
  assert.equal(next(800), null);
});

// EAST is mined and was never reserved. WEST is nearer, has no controller and lacks part of its crew.
function unreserved(lacks, { ours = ['HOME', 'OTHER'] } = {}) {
  world(claimable());
  rooms.WEST = claimable({ controller: undefined, sources: { w: { ...plan(), distance: 40 } } });
  own(...ours);
  staff(28, 5);
  const role = lacks === 'remoteMiner' ? 'remoteHauler' : 'remoteMiner';
  add(role, { memory: { role, home: 'HOME', room: 'WEST', source: 'w' } });
}

test('with several rooms the first reserver of a mined neighbor goes before a due miner and a nearer hauler', () => {
  for (const lacks of ['remoteMiner', 'remoteHauler']) {
    unreserved(lacks);
    assert.deepEqual(next(800), { role: 'reserver', room: 'EAST', body: ['claim', 'move'] }, lacks);
    unreserved(lacks);
    assert.equal(next(600).role, lacks, 'below 650');
    unreserved(lacks, { ours: ['HOME'] });
    assert.equal(next(800).role, lacks, 'one room');
  }
});

test('the first reserver does not come first for a neighbor that is not mined yet', () => {
  unreserved('remoteHauler');
  delete creeps[Object.keys(creeps)[1]]; // EAST's hauler
  assert.equal(next(800).role, 'remoteHauler');
});

test('the first reserver of a room behind the neighbors does not come first', () => {
  rings({ ...farRecord(), controller: { x: 9, y: 20, made: 990, distance: 70, path: [['EAST', '00100110']] } });
  own('HOME', 'OTHER');
  staffFar();
  Object.values(creeps).find((c) => c.memory.role === 'remoteHauler' && c.memory.room === 'FAR').body = body(['carry', 50]);
  rooms.EAST.sources.t = { ...plan(), distance: 40 };
  assert.equal(nextAt(800).role, 'remoteMiner');
});

test('a reserver is replaced once, in time for the walk', () => {
  world(claimable({ reserved: 1002 }));
  staff(28, 5);
  // 6 ticks to spawn, 70 to walk and 100 to spare: 176, of which the reservation itself still lasts 2.
  const old = add('reserver', { ticksToLive: 175 });
  assert.equal(next(800), null);
  old.ticksToLive = 174;
  assert.equal(next(800).role, 'reserver');
  add('reserver', { ticksToLive: undefined });
  assert.equal(next(800), null);
  // A reserve that was built up needs nobody there.
  creeps = Game.creeps = {};
  staff(28, 5);
  rooms.EAST.reserved = 1177;
  assert.equal(next(800), null);
  rooms.EAST.reserved = 1176;
  assert.equal(next(800).role, 'reserver');
});

// Two rooms of ours, of which this one is at level 4 and wants an upgrader. Returns the roles it orders, one per tick.
const orderedBy = (ticks, { rooms: ours = ['OTHER', 'HOME'], colony = {} } = {}) => {
  const orders = [];
  for (const name of ours) Game.rooms[name] = { ...home(800, 4), name, controller: { my: true, level: 4, safeMode: 5000 } };
  const spawn = {
    spawnCreep(parts, name, { memory }) {
      orders.push(memory.role === 'reserver' ? `reserver ${memory.room}` : memory.role);
      if (memory.home) creeps[`${name}-${orders.length}`] = { ...add(memory.role, { memory, ticksToLive: undefined, body: parts.map((type) => ({ type, hits: 100 })) }) };
      return 0;
    },
  };
  const room = { ...home(800, 4), controller: { my: true, level: 4, safeMode: 5000 }, energyAvailable: 800, find: (what) => (what === 'spawns' ? [spawn] : []) };
  Game.rooms.HOME.find = room.find;
  const original = survey.survey;
  survey.survey = () => ({
    sources: [{ id: 'h', distance: 20, miners: 1, maxMiners: 3, missingWork: 0, energyPerTick: 4, carry: 4 }],
    harvesters: 0, builders: 0, upgraders: 0, upgraderWork: 0, places: 6, level: 4, energy: 800, pile: 0, hasSites: false, towerSite: false, ...colony,
  });
  try {
    for (let i = 0; i < ticks; i++, Game.time++) spawning.run(room);
  } finally {
    survey.survey = original;
  }
  return orders;
};
const reservedRoom = (id) => claimable({ reserved: 1170, sources: { [id]: plan() } });
const crewFor = (room, id, roles = ['remoteMiner', 'remoteHauler']) => {
  if (roles.includes('remoteMiner')) add('remoteMiner', { memory: { role: 'remoteMiner', home: 'HOME', room, source: id }, body: body(['work', 5], ['move', 3]) });
  if (roles.includes('remoteHauler')) add('remoteHauler', { memory: { role: 'remoteHauler', home: 'HOME', room, source: id }, body: body(['carry', 28], ['move', 28]) });
};

test('a second home with three reservations about to end renews all of them before its next upgrader and remote miner', () => {
  world(reservedRoom('s'), { exits: { 1: 'NORTH', 3: 'EAST', 5: 'SOUTH' } });
  Object.assign(rooms, { NORTH: reservedRoom('n'), SOUTH: reservedRoom('t') });
  crewFor('EAST', 's');
  crewFor('NORTH', 'n');
  crewFor('SOUTH', 't');
  // One more source there lacks its miner.
  rooms.SOUTH.sources.u = plan();
  assert.deepEqual(orderedBy(4), ['reserver EAST', 'reserver NORTH', 'reserver SOUTH', 'upgrader']);
});

test('with several rooms a reservation gets its next reserver with 400 ticks to spare, with one room with 100', () => {
  // 6 ticks to spawn and 70 to walk come on top.
  for (const [ours, most] of [[['HOME', 'OTHER'], 476], [['HOME'], 176]]) {
    for (const [left, role] of [[most, 'reserver'], [most + 1, undefined]]) {
      world(claimable({ reserved: 1000 + left }));
      own(...ours);
      staff(28, 5);
      assert.equal(next(800)?.role, role, `${ours}, ${left} left`);
    }
  }
  // One that is on its way counts with its whole life.
  world(claimable({ reserved: 1300 }));
  own('HOME', 'OTHER');
  staff(28, 5);
  add('reserver', { ticksToLive: undefined });
  assert.equal(next(800), null);
});

test('the reserve is built up after the crews of the room itself and before those further away', () => {
  world(claimable({ reserved: 1300 }));
  rooms.WEST = claimable({ controller: undefined, sources: { w: { ...plan(), distance: 80 } } });
  own('HOME', 'OTHER');
  assert.deepEqual([next(800).role, next(800).room], ['remoteMiner', 'EAST']);
  add('remoteMiner', { body: body(['work', 5], ['move', 3]) });
  assert.deepEqual([next(800).role, next(800).room], ['remoteHauler', 'EAST']);
  add('remoteHauler', { body: body(['carry', 28], ['move', 28]) });
  assert.deepEqual([next(800).role, next(800).room], ['reserver', 'EAST']);
  // About to run out it doesn't wait for them.
  rooms.EAST.reserved = 1100;
  delete creeps[Object.keys(creeps)[1]];
  assert.deepEqual([next(800).role, next(800).room], ['reserver', 'EAST']);
});

test('upgraders wait for a reservation about to run out, not for the reserve', () => {
  for (const [reserved, first] of [[1170, 'reserver EAST'], [1300, 'upgrader']]) {
    world(claimable({ reserved }));
    crewFor('EAST', 's');
    assert.deepEqual(orderedBy(1), [first]);
  }
});

test('behind the neighbors the reserve is built up only while there is CPU for the rooms there', () => {
  for (const [bucket, role] of [[4999, undefined], [5000, 'reserver']]) {
    rings({ ...farRecord(), reserved: 1300, controller: { x: 9, y: 20, made: 990, distance: 70, path: [['EAST', '00100110']] } });
    own('HOME', 'OTHER');
    staffFar();
    Object.values(creeps).find((c) => c.memory.role === 'remoteMiner' && c.memory.room === 'FAR').body = body(['work', 5], ['move', 3]);
    Game.cpu.bucket = bucket;
    assert.equal(nextAt(800)?.role, role);
  }
});

test('home\'s harvester, first miner and first hauler go before a reservation that is due', () => {
  const near = { id: 'h', distance: 20, miners: 1, maxMiners: 3, missingWork: 0, energyPerTick: 4, carry: 4 };
  for (const [over, role] of [[{ miners: 0, energyPerTick: 0, carry: 0 }, 'harvester'], [{ miners: 0 }, 'miner'], [{ carry: 1 }, 'hauler']]) {
    for (const reserved of [1050, 990]) {
      world(claimable({ reserved }));
      crewFor('EAST', 's');
      assert.deepEqual(orderedBy(1, { colony: { sources: [{ ...near, ...over }] } }), [role]);
    }
  }
});

test('rooms that lapsed get one reserver each before the next upgrader, also several at once', () => {
  world(claimable({ reserved: 990 }), { exits: { 1: 'NORTH', 3: 'EAST' } });
  rooms.NORTH = claimable({ reserved: 900, sources: { n: plan() } });
  crewFor('EAST', 's', ['remoteMiner']); // no hauler, so nothing comes in
  crewFor('NORTH', 'n');
  assert.deepEqual(orderedBy(3), ['reserver EAST', 'reserver NORTH', 'upgrader']);
});

test('a lapsed room is due only with several rooms, for 1,500 ticks, where a miner of ours lives and nobody else holds it', () => {
  const due = (over = {}, { ours = ['HOME', 'OTHER'], miner = true, capacity = 800 } = {}) => {
    world(claimable({ reserved: 990, ...over }), { time: 2000 });
    own(...ours);
    if (miner) add('remoteMiner');
    return remote.renewal(remote.survey(home(capacity)), capacity)?.room;
  };
  assert.equal(due({ reserved: 501 }), 'EAST');
  assert.equal(due({ reserved: 500 }), undefined);
  assert.equal(due({ reserved: undefined }), undefined);
  assert.equal(due({}, { ours: ['HOME'] }), undefined);
  assert.equal(due({}, { miner: false }), undefined);
  assert.equal(due({ taken: true, claimed: false }), undefined);
  assert.equal(due({ core: { hits: 1 } }), undefined);
  assert.equal(due({ reservers: 3, reserverAt: 1990 }), undefined); // given up
});

test('a home below 650 never waits for a lapsed room', () => {
  for (const [capacity, room] of [[600, undefined], [650, 'EAST']]) {
    world(claimable({ reserved: 990 }));
    own('HOME', 'OTHER');
    add('remoteMiner');
    assert.equal(remote.renewal(remote.survey(home(capacity)), capacity)?.room, room);
  }
});

test('a lapsed room behind the neighbors is due only while there is CPU for the rooms there', () => {
  for (const [bucket, room] of [[4999, undefined], [5000, 'FAR']]) {
    rings({ ...farRecord(), reserved: 990, controller: { x: 9, y: 20, made: 990, distance: 70, path: [['EAST', '00100110']] } });
    own('HOME', 'OTHER');
    staffFar();
    Game.cpu.bucket = bucket;
    assert.equal(remote.renewal(remote.survey(at4(800)), 800)?.room, room);
  }
});

test('with one room of ours the upgrader still goes before the reservation', () => {
  world(reservedRoom('s'));
  crewFor('EAST', 's');
  assert.deepEqual(orderedBy(1, { rooms: ['HOME'] }), ['upgrader']);
});

test('miners and reservers that die together: the reservation is renewed before the haulers are replaced', () => {
  const busy = { upgraders: 1, upgraderWork: 8 };
  world(reservedRoom('s'));
  assert.deepEqual(orderedBy(3, { colony: busy }), ['remoteMiner', 'reserver EAST', 'remoteHauler']);
  world(reservedRoom('s'));
  crewFor('EAST', 's', ['remoteHauler']);
  assert.deepEqual(orderedBy(2, { colony: busy }), ['remoteMiner', 'reserver EAST']);
});

// A reserved room with a rival on record: 6 ticks to spawn, 70 to walk and 1,100 of reserve make 1,176.
const rivaled = (over = {}) => claimable({ reserved: 2176, rival: 900, ...over });

test('with a rival the reservation is built up to 1,100 ticks, without one it only has to last', () => {
  world(rivaled());
  staff(28, 5);
  assert.deepEqual(next(800), { role: 'reserver', room: 'EAST', body: ['claim', 'move'] });
  rooms.EAST.reserved = 2177;
  assert.equal(next(800), null);
  rooms.EAST.reserved = 2176;
  delete rooms.EAST.rival;
  assert.equal(next(800), null);
  // A reserve close to the 5,000 the game allows is never added to.
  rooms.EAST.rival = 900;
  rooms.EAST.reserved = 5900;
  assert.equal(next(1300), null);
});

test('a rival seen in one neighbor counts for the reservations of the others', () => {
  world(claimable({ reserved: 2176 }));
  rooms.WEST = { seen: 990, scouts: 0, taken: true, claimed: false, until: 3000, rival: 900, sources: {} };
  staff(28, 5);
  assert.equal(next(800).room, 'EAST');
});

test('the reserve goes before a missing miner, only in a room with income and with two reservers at most', () => {
  world(rivaled());
  assert.equal(next(800).role, 'remoteMiner'); // nothing comes in yet
  add('remoteMiner', { body: body(['work', 5], ['move', 3]) });
  assert.equal(next(800).role, 'remoteHauler'); // still nothing
  add('remoteHauler');
  rooms.EAST.sources.t = { ...plan(), distance: 61 };
  for (let i = 0; i < 2; i++) {
    assert.equal(next(800).role, 'reserver'); // though half the haulers and a miner are missing
    remote.ordered('HOME', { role: 'reserver', room: 'EAST' });
  }
  assert.equal(next(800).role, 'remoteHauler');
  add('remoteHauler');
  assert.equal(next(800).role, 'remoteMiner');
});

test('without a rival a missing miner goes before any reserve', () => {
  world(rivaled({ rival: undefined }));
  staff(28, 5);
  rooms.EAST.sources.t = { ...plan(), distance: 61 };
  assert.equal(next(800).role, 'remoteMiner');
});

test('two reservers on their way are enough for the reserve, so the room is not given up', () => {
  world(rivaled({ reserved: 1500 }));
  staff(28, 5);
  for (let i = 0; i < 2; i++) {
    assert.equal(next(800).role, 'reserver');
    remote.ordered('HOME', { role: 'reserver', room: 'EAST' });
  }
  assert.equal(next(800), null);
  assert.equal(rooms.EAST.reservers, 2);
  // Alive ones count too, after a reservation was seen.
  rooms.EAST.reservers = 0;
  add('reserver', { ticksToLive: 100 });
  add('reserver', { ticksToLive: 100 });
  assert.equal(next(800), null);
});

test('a room whose first reserver is still on its way gets no second one for the reserve', () => {
  world(rivaled({ reserved: 900 }));
  staff(28, 5);
  add('reserver', { ticksToLive: undefined });
  assert.equal(next(800), null);
});

test('a reservation or a CLAIM creep of another player is a rival, an owner, the invaders and our own are not', () => {
  const rival = (over) => {
    world();
    visible(over);
    remote.run(home());
    return rooms.EAST.rival;
  };
  const reservedBy = (username) => ({ controller: { reservation: { username, ticksToEnd: 300 } } });
  assert.equal(rival(reservedBy('other')), 1000);
  assert.equal(rival(reservedBy('Invader')), undefined);
  assert.equal(rival(reservedBy('me')), undefined);
  assert.equal(rival({ controller: { owner: { username: 'other' } } }), undefined);
  assert.equal(rival({ hostiles: [foreign('claim', 'move')] }), 1000);
  assert.equal(rival({ hostiles: [foreign('move')] }), undefined);
  assert.equal(rival({ hostiles: [{ ...foreign('claim'), owner: { username: 'Invader' } }] }), undefined);
});

test('reservers that never arrive are given up for a while', () => {
  world(claimable());
  staff(13);
  for (let i = 0; i < 3; i++) {
    assert.equal(next(800).role, 'reserver');
    remote.ordered('HOME', { role: 'reserver', room: 'EAST' });
  }
  assert.equal(next(800), null);
  Game.time = 6000;
  assert.equal(next(800).role, 'reserver');
});

test('a reserved source is planned with 10 energy per tick, and with 5 again when the reservation ends', () => {
  world(claimable({ reserved: 5000 }));
  staff(13);
  assert.equal(remote.survey(home(800)).sources[0].income, 5.2); // 13 of 25 CARRY
  assert.deepEqual(next(800).body, [...new Array(5).fill('work'), 'move', 'move', 'move', 'carry', 'carry', 'carry']);
  add('remoteMiner', { body: body(['work', 5], ['move', 3]) });
  assert.equal(next(5600).body.filter((p) => p === 'carry').length, 12);
  add('remoteHauler', { body: body(['carry', 11], ['move', 11]) });
  assert.equal(next(800).body.length, 10); // one CARRY is missing, but no creep is that small
  assert.equal(next(550), null); // cannot pay for the bigger miner
  add('remoteHauler', { body: body(['carry', 1], ['move', 1]) });
  assert.equal(remote.survey(home(800)).sources[0].income, 10);
  rooms.EAST.reserved = 1000;
  assert.equal(remote.survey(home(800)).sources[0].rate, 5);
  assert.equal(remote.survey(home(800)).sources[0].income, 5);
  // A short gap while the next reserver is there or on its way changes nothing.
  add('reserver');
  assert.equal(remote.survey(home(800)).sources[0].rate, 10);
  Game.time = 1050;
  assert.equal(remote.survey(home(800)).sources[0].rate, 5);
});

test('the end of our reservation is written down, also in a room that was on record before', () => {
  world();
  const controller = { pos: { x: 9, y: 20 }, reservation: { username: 'me', ticksToEnd: 300 } };
  visible({ controller });
  rooms.EAST.reservers = 2;
  remote.run(home());
  assert.deepEqual([rooms.EAST.reserved, rooms.EAST.reservers, rooms.EAST.controller], [1300, 0, { x: 9, y: 20 }]);
  Game.rooms = {};
  Game.time = 1100;
  remote.run(home());
  assert.equal(rooms.EAST.reserved, 1300);
  visible({ controller: { pos: controller.pos } });
  remote.run(home());
  assert.equal(rooms.EAST.reserved, 1100);
});

test('a room we reserved stays ours when the spawn is lost', () => {
  world(claimable());
  visible({ controller: { reservation: { username: 'me', ticksToEnd: 300 } } });
  Game.spawns = {};
  add('remoteMiner', { owner: { username: 'me' } });
  remote.run(home());
  assert.deepEqual([rooms.EAST.taken, rooms.EAST.reserved], [false, 1300]);
});

test('a reserver walks to the controller, reserves it, and goes home from a hostile', () => {
  world(claimable());
  const did = [];
  const at = (x, y) => {
    did.length = 0;
    const controller = { pos: new Pos(9, 20, 'EAST'), x: 9, y: 20, roomName: 'EAST' };
    remote.act({
      getActiveBodyparts: fit, memory: { role: 'reserver', home: 'HOME', room: 'EAST' }, pos: new Pos(x, y, 'EAST'), room: { name: 'EAST', controller }, fatigue: 0,
      move: (to) => did.push(`step ${to}`), moveTo: (to) => did.push(`walk ${to.x},${to.y}`), reserveController: () => did.push('reserve'),
    });
    return did;
  };
  assert.deepEqual(at(0, 10), ['step 1,10']);
  assert.deepEqual(at(8, 18), ['walk 9,20']);
  assert.deepEqual(at(8, 19), ['reserve']);
  rooms.EAST.hostile = 1000;
  assert.deepEqual(at(1, 10), ['step 0,10']);
});

test('the small miner leaves when the bigger one for the reserved source is there', () => {
  world(claimable({ reserved: 1100 }));
  const small = { getActiveBodyparts: fit, memory: { role: 'remoteMiner', home: 'HOME', room: 'EAST', source: 's' }, body: body(['work', 3], ['move', 2]) };
  const big = { getActiveBodyparts: fit, memory: small.memory, body: body(['work', 5], ['move', 3]) };
  const run = (creep, near) => {
    const did = [];
    const source = { id: 's', pos: { findInRange: (what, range, { filter }) => near.filter(filter) } };
    Game.getObjectById = () => source;
    remote.act({ getActiveBodyparts: fit, ...creep, pos: { isNearTo: () => true }, room: { name: 'EAST' }, harvest: () => did.push('harvest'), suicide: () => did.push('suicide'), store: { energy: 0 } });
    return did;
  };
  assert.deepEqual(run(small, [small]), ['harvest']);
  assert.deepEqual(run(small, [small, big]), ['suicide']);
  assert.deepEqual(run(big, [small, big]), ['harvest']);
});

const invader = (over = {}, ...more) => ({ ...foreign('tough', 'tough', 'move', 'move', 'move', 'move', 'ranged_attack', 'work', 'attack', 'move', ...more), owner: { username: 'Invader' }, ...over });
const shooter = (over = {}, ...more) => ({ ...foreign('tough', 'tough', 'move', 'move', 'move', 'move', 'ranged_attack', 'ranged_attack', 'ranged_attack', 'move', ...more), id: 'shooter', owner: { username: 'Invader' }, ...over });
const healer = () => ({ ...foreign('move', 'move', 'move', 'move', 'heal', 'heal', 'heal', 'heal', 'heal', 'move'), id: 'healer', owner: { username: 'Invader' } });
const cost = (parts) => parts.reduce((n, part) => n + BODYPART_COST[part], 0);
const meet = (hostiles, over = {}) => {
  visible({ hostiles, ...over });
  remote.run(home());
};

test('one fighter is ordered for a lone invader in a room we mine', () => {
  world();
  meet([invader(), foreign('move'), foreign('work', 'carry')]);
  Game.rooms = {}; // our creeps have fled
  assert.deepEqual(next(800), { role: 'fighter', room: 'EAST', body: [...new Array(5).fill('move'), ...new Array(6).fill('attack'), 'move'] });
  assert.equal(next(650).body.length, 10);
  assert.equal(next(550).body.length, 8);
  assert.equal(next(300), null); // two pairs would lose, so the room waits
  add('fighter');
  assert.equal(next(800), null);
});

test('a boosted invader takes a bigger fighter, and a scout goes before any fighter', () => {
  const boosts = { tough: 'GO', ranged_attack: 'KO', attack: 'UH', work: 'ZH' };
  world();
  const plain = invader();
  meet([{ ...plain, body: plain.body.map((p) => ({ ...p, boost: boosts[p.type] })) }]);
  assert.equal(next(550), null);
  assert.equal(next(650).body.length, 10);
  rooms.WEST = { scouts: 0 };
  assert.equal(next(650).role, 'scout');
});

test('home creeps come before a fighter, and none is ordered before the first tower stands', () => {
  world();
  meet([invader()]);
  const orders = [];
  const found = { spawns: [{ spawnCreep: (parts, name, opts) => (orders.push(opts.memory.role), 0) }], sites: [], structures: [] };
  const room = { ...home(800, 3), find: (what) => found[what] || [] };
  const original = survey.survey;
  try {
    survey.survey = () => ({ sources: [], harvesters: 0, builders: 0, upgraders: 0, energy: 800, pile: 0 });
    spawning.run(room);
    assert.deepEqual(orders, ['harvester']);
  } finally {
    survey.survey = original;
  }
  found.sites = [{ structureType: 'tower' }];
  assert.equal(remote.nextCreep(remote.survey(room), 800), null);
});

test('no fighter for a crowd, enemies too strong for us, or a room we do not mine', () => {
  const strong = invader({}, ...new Array(20).fill('attack'));
  for (const hostiles of [[invader(), shooter(), shooter()], [invader(), invader()], [strong], [strong, healer()], [shooter({}, ...new Array(3).fill('ranged_attack'))]]) {
    world();
    meet(hostiles);
    assert.equal(next(800), null);
  }
  for (const over of [{ sources: { s: { x: 9, y: 10, made: 990 } } }, { sources: {} }]) {
    world({ seen: 990, scouts: 0, taken: false, ...over });
    meet([invader()]);
    assert.equal(next(800), null);
  }
  world();
  meet([invader()], { controller: { owner: { username: 'other' } } });
  assert.equal(next(800), null);
});

test('a melee invader with a healer takes one fighter that outdoes the healing', () => {
  world();
  meet([invader(), healer()]);
  assert.equal(next(550), null); // 4 ATTACK do 120 damage per tick and the healer gives 60 back
  const { role, body: parts } = next(800);
  assert.deepEqual([role, parts.filter((p) => p === 'attack').length], ['fighter', 6]);
  const boosted = healer();
  meet([invader(), { ...boosted, body: boosted.body.map((p) => (p.type === 'heal' ? { ...p, boost: 'LO' } : p)) }]);
  assert.equal(next(800).body.filter((p) => p === 'attack').length, 6);
});

test('against a melee invader with a shooter one fighter of each kind goes, one after the other', () => {
  world();
  meet([invader(), shooter()]);
  assert.equal(next(749), null); // the second one could not be paid for, so the first would be wasted
  assert.ok(next(750).body.includes('attack'));
  remote.ordered('HOME', { role: 'fighter', room: 'EAST' });
  const first = add('fighter');
  assert.equal(next(800), null);
  meet([shooter()]);
  const second = next(800);
  assert.ok(second.body.includes('ranged_attack') && !second.body.includes('attack'));
  assert.ok(cost(second.body) <= 800);
  remote.ordered('HOME', { role: 'fighter', room: 'EAST' });
  add('fighter', { body: second.body.map((type) => ({ type, hits: 100 })) });
  assert.equal(next(800), null);
  // Both are lost. One more of the second kind, then no more: three for one pair of invaders (#373).
  creeps = Game.creeps = {};
  assert.equal(next(800).role, 'fighter');
  remote.ordered('HOME', { role: 'fighter', room: 'EAST' });
  meet([shooter()]);
  assert.equal(next(800), null);
  assert.ok(first);
});

test('a pair of invaders gets three fighters at most, also when the first and the melee one die in the same tick', () => {
  world();
  meet([invader(), shooter()]);
  assert.equal(next(750).body.filter((p) => p === 'attack').length, 6);
  remote.ordered('HOME', { role: 'fighter', room: 'EAST' });
  // Both dead with nobody there to see: the melee one stays on record, and another one of the same kind goes.
  Game.rooms = {};
  assert.ok(next(750).body.includes('attack'));
  remote.ordered('HOME', { role: 'fighter', room: 'EAST' });
  meet([shooter()]);
  assert.equal(rooms.EAST.fighters, 2);
  assert.ok(next(750).body.includes('tough'));
  remote.ordered('HOME', { role: 'fighter', room: 'EAST' });
  for (let i = 0; i < 3; i++) {
    meet([shooter()]);
    assert.equal(next(750), null);
  }
  // Clear, then a new pair starts at zero.
  meet([]);
  meet([invader(), shooter()]);
  assert.equal(rooms.EAST.fighters, undefined);
  assert.ok(next(750).body.includes('attack'));
});

test("the count starts again when the first of a player's pair is dead, and the pair gets two of each kind", () => {
  world();
  const hit = { creeps: [{ id: 'ours', memory: { role: 'remoteMiner' } }], events: ['foe', 'other'].map((objectId) => ({ event: 1, objectId, data: { targetId: 'ours' } })) };
  const second = { ...foreign('ranged_attack', 'move'), id: 'other' };
  meet([foreign('attack', 'move'), second], hit);
  remote.ordered('HOME', { role: 'fighter', room: 'EAST' });
  meet([second], hit);
  assert.equal(rooms.EAST.fighters, undefined);
});

test('a fighter that has lost its weapons does not hold up the next one', () => {
  world();
  meet([invader()]);
  const broken = add('fighter', { body: [{ type: 'attack', hits: 0 }, { type: 'move', hits: 50 }] });
  assert.equal(next(800).role, 'fighter');
  broken.body[0].hits = 1;
  assert.equal(next(800), null);
});

test("a player's creep is fought only after it has hurt one of ours", () => {
  const player = foreign('attack', 'move');
  const hit = (targetId, objectId = 'foe') => [{ event: 1, objectId, data: { targetId } }];
  const wanted = (over) => {
    world();
    meet([player], over);
    return next(800)?.role === 'fighter';
  };
  const ours = { id: 'ours', memory: { role: 'remoteMiner' } };
  assert.equal(wanted({}), false);
  assert.equal(wanted({ creeps: [ours], events: hit('theirs') }), false);
  assert.equal(wanted({ creeps: [ours], events: hit('ours', 'another') }), false);
  assert.equal(wanted({ tombstones: [{ creep: { id: 'ours', my: false } }], events: hit('ours') }), false);
  assert.equal(wanted({ tombstones: [{ creep: { id: 'ours', my: true } }], events: hit('ours') }), true);
  assert.equal(wanted({ creeps: [ours], events: hit('ours') }), true);
  meet([player]); // remembered while it is the same creep
  assert.equal(next(800).role, 'fighter');
  meet([{ ...player, id: 'new' }]);
  assert.notEqual(next(800)?.role, 'fighter');
});

test('after two fighters that did not clear the room only scouts go there', () => {
  world();
  for (let i = 0; i < 2; i++) {
    meet([invader()]);
    assert.equal(next(800).role, 'fighter');
    remote.ordered('HOME', { role: 'fighter', room: 'EAST' });
  }
  meet([invader()]);
  assert.equal(next(800), null);
  Game.rooms = {};
  Game.time = 1201;
  assert.equal(next(800).role, 'scout');
  meet([invader()]);
  assert.equal(next(800), null);
});

test('a room is mined again as soon as the fighter has cleared it', () => {
  world();
  meet([invader()]);
  const guard = add('fighter');
  Game.time = 1010;
  meet([], { creeps: [guard] });
  assert.equal(rooms.EAST.hostile, undefined);
  assert.equal(next(800).role, 'remoteMiner');
});

// Where a fighter goes and what it hits.
function fight(at, { hostiles = [], memory = {}, weapon = 'attack', range = 1 } = {}) {
  const did = [];
  const found = { hostiles };
  const pick = (type, { filter }) => found[type].filter(filter);
  const creep = {
    memory: { role: 'fighter', home: 'HOME', room: 'EAST', ...memory }, room: { name: at, find: pick }, body: body([weapon, 1]),
    getActiveBodyparts: (type) => Number(type === weapon),
    pos: { findClosestByRange: (type, opts) => pick(type, opts)[0] || null, inRangeTo: (to, n) => range <= n },
    attack: (c) => did.push(`attack ${c.id}`), rangedAttack: (c) => did.push(`shoot ${c.id}`), moveTo: (to) => did.push(`to ${to.id || to.roomName}`),
  };
  assert.equal(remote.act(creep), true);
  return did;
}

test('a fighter goes to its room, fights, finishes a disarmed enemy, and guards the room after that', () => {
  world();
  meet([invader()]);
  assert.deepEqual(fight('HOME'), ['to EAST']);
  assert.deepEqual(fight('EAST', { hostiles: [foreign('move'), invader({ id: 'inv' })] }), ['attack inv', 'to inv']);
  delete rooms.EAST.hostile;
  assert.deepEqual(fight('EAST', { hostiles: [{ ...foreign('move'), id: 'inv' }], memory: { enemy: 'inv' } }), ['attack inv', 'to inv']);
  assert.deepEqual(fight('EAST', { hostiles: [foreign('move')] }), ['to EAST']);
});

test('a fighter goes home from what it must not fight, and helps another room when its own is clear', () => {
  world();
  meet([invader(), invader({ id: 'second' })]);
  assert.deepEqual(fight('EAST', { hostiles: [invader()] }), ['to HOME']);
  assert.deepEqual(fight('HOME'), ['to HOME']);
  delete rooms.EAST.hostile;
  rooms.WEST = { hostile: 1000, threat: { id: 'x', melee: { hits: 1000, damage: 40, heal: 0 }, hurt: true }, sources: {} };
  assert.deepEqual(fight('EAST'), ['to WEST']);
});

test('of a pair the melee fighter takes the melee one, and leaves the shooter to one that shoots', () => {
  world();
  meet([shooter(), invader({ id: 'inv' })]);
  assert.deepEqual(fight('EAST', { hostiles: [shooter(), invader({ id: 'inv' })] }), ['attack inv', 'to inv']);
  meet([shooter()]);
  assert.deepEqual(fight('EAST', { hostiles: [shooter()] }), ['to HOME']);
  // It stops at the distance where the enemy stands still.
  const armedWith = { hostiles: [shooter()], weapon: 'ranged_attack' };
  assert.deepEqual(fight('EAST', { ...armedWith, range: 5 }), ['shoot shooter', 'to shooter']);
  assert.deepEqual(fight('EAST', { ...armedWith, range: 3 }), ['shoot shooter']);
});

// Behind EAST lies FAR. Its other exits lead back home and to NORTH, another neighbor.
const EXITS = { HOME: { 3: 'EAST', 1: 'NORTH' }, EAST: { 1: 'NORTH', 3: 'FAR', 7: 'HOME' }, NORTH: { 3: 'EAST', 5: 'HOME' } };
const farRecord = (over = {}) => ({
  seen: 990, scouts: 0, taken: false, via: 'EAST', sources: { f: { ...plan(), distance: 110 } }, controller: { x: 9, y: 20 }, ...over,
});
// EAST is staffed, with one source. NORTH has been seen and has one that has no way to it: enough for level 4 to hold.
function rings(far = farRecord(), near = {}) {
  world({ seen: 990, scouts: 0, taken: false, sources: { s: plan() }, ...near });
  Game.map.describeExits = (name) => EXITS[name] || {};
  rooms.NORTH = { seen: 990, scouts: 0, taken: false, sources: { n: { x: 1, y: 1, made: 990 } } };
  if (far) rooms.FAR = far;
  staff(13);
}
// The way of a scout, as findWay() leaves it.
const way = (via, over = {}) => ({ x: 25, y: 25, via, made: 990, distance: 90, path: [['HOME', '48104910'], [via, '00100110'], ['FAR', '0010']], ...over });
const staffFar = () => {
  add('remoteMiner', { getActiveBodyparts: fit, memory: { role: 'remoteMiner', home: 'HOME', room: 'FAR', source: 'f' } });
  add('remoteHauler', { getActiveBodyparts: fit, memory: { role: 'remoteHauler', home: 'HOME', room: 'FAR', source: 'f' }, body: body(['carry', 50]) });
};
// In safe mode, or a colony without a tower would order nothing at all from level 3 on.
const at4 = (capacity, level = 4) => ({ ...home(capacity), controller: { level, safeMode: 100 } });
const nextAt = (capacity = 550, level = 4) => remote.nextCreep(remote.survey(at4(capacity, level)), capacity);

test('a room behind a neighbor is scouted and mined at level 4 and not at level 3', () => {
  rings(null);
  remote.run(at4(550, 3));
  assert.deepEqual(Object.keys(rooms), ['EAST', 'NORTH']);
  remote.run(at4(550));
  // Home and the neighbors are never recorded as rooms behind a neighbor.
  assert.deepEqual(Object.keys(rooms), ['EAST', 'NORTH', 'FAR']);
  assert.deepEqual(rooms.FAR, { scouts: 0, via: 'EAST' });
  // No scout before its way has been searched.
  assert.equal(nextAt(), null);
  rooms.FAR.way = way('EAST');
  assert.equal(rooms.EAST.via, undefined);
  assert.equal(rooms.NORTH.via, undefined);
  assert.equal(nextAt(550, 3), null);
  assert.deepEqual(nextAt(), { role: 'scout', room: 'FAR', body: ['move'] });
  rooms.FAR = farRecord();
  assert.deepEqual([nextAt().role, nextAt().room], ['remoteMiner', 'FAR']);
});

test('a room behind a neighbor is shut while the neighbor is hostile or taken, and open again afterwards', () => {
  for (const over of [{ hostile: 990 }, { taken: true }, { seen: 0 }]) {
    for (const far of [farRecord(), { scouts: 0, via: 'EAST' }, farRecord({ hostile: 990, threat: { hurt: true, melee: { hits: 100, damage: 30, heal: 0 } } })]) {
      rings(far, over);
      const survey = remote.survey(at4(800));
      assert.deepEqual([survey.scout, survey.fights, survey.sources.filter((s) => s.room === 'FAR')].flat().filter((e) => e === 'FAR' || e.room === 'FAR'), []);
    }
    rings(farRecord(), over);
    Object.assign(rooms.EAST, { hostile: undefined, taken: false, seen: 990 });
    assert.equal(nextAt().room, 'FAR');
  }
});

test('a room behind a neighbor without a controller is not mined, fought in or scouted again', () => {
  rings({ scouts: 1, via: 'EAST' });
  Game.rooms.FAR = { name: 'FAR', find: (what) => (what === 'hostiles' ? [foreign('attack')] : [{ id: 'k', pos: { x: 1, y: 1 } }]), getEventLog: () => [] };
  remote.run(at4(800));
  Game.rooms = {};
  Game.time = 9000;
  assert.equal(rooms.FAR.hostile, undefined);
  const survey = remote.survey(at4(800));
  assert.ok(!survey.scout.includes('FAR') && survey.fights.length === 0 && !survey.sources.some((s) => s.room === 'FAR'));
});

test('a staffed neighbor is reserved before the crews of the rooms behind the neighbors', () => {
  rings(farRecord(), { controller: { x: 9, y: 20, made: 990, distance: 70, path: [['EAST', '00100110']] } });
  assert.deepEqual([nextAt(800).role, nextAt(800).room], ['reserver', 'EAST']);
  add('reserver', { memory: { role: 'reserver', home: 'HOME', room: 'EAST' }, ticksToLive: 500 });
  assert.deepEqual([nextAt(800).role, nextAt(800).room], ['remoteMiner', 'FAR']); // while it walks
});

test('nothing is ordered behind the neighbors while CPU is short, and the neighbors go on', () => {
  for (const far of [farRecord(), { scouts: 0, via: 'EAST', way: way('EAST') }]) {
    rings(far);
    Game.cpu.bucket = 4999;
    assert.equal(nextAt(), null);
    delete creeps[Object.keys(creeps)[0]];
    assert.equal(nextAt().room, 'EAST');
    staff(13);
    Game.cpu.bucket = 5000;
    assert.equal(nextAt().room, 'FAR');
  }
});

test('a due reservation is renewed also while CPU is short, behind a neighbor as long as a miner works there', () => {
  const reserved = { reserved: Game.time + 50, controller: { x: 9, y: 20, made: 990, distance: 70, path: [['EAST', '00100110']] } };
  rings({ ...farRecord(), ...reserved });
  staffFar();
  Game.cpu.bucket = 4999;
  assert.deepEqual([nextAt(800).role, nextAt(800).room], ['reserver', 'FAR']);
  rings({ ...farRecord(), ...reserved });
  Game.cpu.bucket = 4999;
  assert.equal(nextAt(800), null); // nobody mines there
  rings(farRecord(), reserved);
  staff(26);
  Game.cpu.bucket = 4999;
  assert.deepEqual([nextAt(800).role, nextAt(800).room], ['reserver', 'EAST']);
});

test('a hauler on its way through a neighbor leaves the piles there', () => {
  rings();
  rooms.FAR.sources.f.path = [['HOME', '4610'], ['EAST', '00100710'], ['FAR', '0010']];
  const did = [];
  const { pilesBeside } = economy;
  economy.pilesBeside = () => [{ amount: 500 }];
  try {
    remote.act({
      getActiveBodyparts: fit, memory: { role: 'remoteHauler', home: 'HOME', room: 'FAR', source: 'f' }, pos: new Pos(7, 10, 'EAST'), room: { name: 'EAST' }, fatigue: 0, ticksToLive: 1000,
      store: { energy: 0, getFreeCapacity: () => 100 }, pickup: () => did.push('pickup'), move: () => did.push('step'), moveTo: () => did.push('walk'),
    });
  } finally {
    economy.pilesBeside = pilesBeside;
  }
  assert.ok(!did.includes('pickup'));
});

test('beyond a hostile neighbor the miner mines on, the others wait, and those short of it go home', () => {
  rings(farRecord({ sources: { s: { ...plan(), made: 991, path: [['HOME', '4610'], ['EAST', '00100110'], ['FAR', '001001100210031004100510']] } } }), { hostile: 1000 });
  const at = (role, x, room, energy = 0) => {
    const did = [];
    const result = remote.act({
      getActiveBodyparts: fit, memory: { role, home: 'HOME', room: 'FAR', source: 's', working: energy > 0 }, pos: new Pos(x, 10, room), room: { name: room }, fatigue: 0, ticksToLive: 1000,
      store: { energy }, move: () => did.push('step'), moveTo: () => did.push('walk'),
    });
    assert.ok(result === true || result === false);
    return did;
  };
  assert.deepEqual(at('remoteMiner', 3, 'FAR'), ['step']);
  assert.deepEqual(at('remoteHauler', 3, 'FAR'), []);
  assert.deepEqual(at('remoteHauler', 3, 'FAR', 50), []);
  assert.equal(at('remoteHauler', 0, 'FAR').length, 1); // off the exit
  assert.equal(at('remoteMiner', 7, 'EAST').length, 1);
});

test('a fighter is not sent behind a neighbor with hostiles in it', () => {
  const melee = { hurt: true, melee: { hits: 100, damage: 30, heal: 0 } };
  // The one in the neighbor only shoots, so this melee fighter can do nothing there.
  rings(farRecord({ hostile: 1000, threat: melee }), { hostile: 1000, threat: { hurt: true, shooter: { hits: 100, damage: 30, heal: 0 } } });
  const creep = add('fighter', {
    memory: { role: 'fighter', home: 'HOME', room: 'NORTH' }, pos: new Pos(25, 25, 'HOME'), room: { name: 'HOME', find: () => [] }, moveTo: () => {},
  });
  remote.act(creep);
  assert.equal(creep.memory.room, 'NORTH');
  delete rooms.EAST.hostile;
  remote.act(creep);
  assert.equal(creep.memory.room, 'FAR');
});

test('the route to a room behind a neighbor may cross that neighbor and no other', () => {
  rings(farRecord({ sources: { f: { x: 9, y: 10 } }, controller: undefined }));
  Game.time = 1001;
  const allowed = [];
  const { dropSpot } = economy;
  economy.dropSpot = () => new Pos(40, 10, 'HOME');
  globalThis.PathFinder = {
    CostMatrix: class {},
    search: (from, goal, { roomCallback }) => {
      allowed.push(...['HOME', 'EAST', 'FAR', 'NORTH'].filter((name) => roomCallback(name) !== false));
      return { path: [], cost: 0, incomplete: true };
    },
  };
  Game.rooms = {};
  try {
    // Home isn't visible to costs() here, so it too gets an empty matrix.
    remote.run(at4(550));
  } finally {
    economy.dropSpot = dropSpot;
  }
  assert.deepEqual(allowed, ['HOME', 'EAST', 'FAR']);
});

test('creeps short of the room behind a neighbor turn back when the neighbor closes', () => {
  const path = [['HOME', '4610'], ['EAST', '001006100710' + '0810'], ['FAR', '0010']];
  for (const over of [{ hostile: 1000 }, { taken: true }]) {
    rings(farRecord({ sources: { s: { ...plan(), made: 992, path } } }), over);
    for (const role of ['remoteMiner', 'remoteHauler', 'reserver']) {
      rooms.FAR.controller = { x: 9, y: 20, made: 992, distance: 110, path };
      const did = [];
      remote.act({
        getActiveBodyparts: fit, memory: { role, home: 'HOME', room: 'FAR', source: 's' }, pos: new Pos(7, 10, 'EAST'), room: { name: 'EAST' }, fatigue: 0, ticksToLive: 1000,
        store: { energy: 0 }, move: (to) => did.push(`step ${to}`), moveTo: () => did.push('walk'),
      });
      assert.deepEqual(did, ['step 6,10'], role); // 8,10 would be on toward the far room
    }
  }
});

// The colony beside NORTH, as `north` describes it: whether it looks behind EAST.
function farAt(level, north, east = {}) {
  rings(null, east);
  rooms.NORTH = north;
  remote.run(at4(550, level));
  return 'FAR' in rooms;
}
const farAt3 = (north, east) => farAt(3, north, east);
const two = { a: { x: 1, y: 1, made: 990 }, b: { x: 2, y: 2, made: 990 } };
const north = (over = {}) => ({ seen: 990, scouts: 0, taken: false, sources: {}, ...over });

// EAST has one source.
test('with 1 free neighbor source the rooms behind are mined from level 3', () => {
  assert.equal(farAt3(north()), true);
  rooms.FAR = farRecord();
  assert.deepEqual([nextAt(550, 3).role, nextAt(550, 3).room], ['remoteMiner', 'FAR']);
  // Below level 3 they are not opened.
  assert.equal(farAt(2, north()), false);
});

test('with no free neighbor source the rooms behind are mined from level 2', () => {
  assert.equal(farAt(2, north(), { sources: {} }), true);
  rooms.FAR = farRecord();
  assert.deepEqual([nextAt(550, 2).role, nextAt(550, 2).room], ['remoteMiner', 'FAR']);
  assert.equal(farAt(2, north({ taken: true, sources: two }), { sources: {} }), true);
  // An unscouted neighbor may still offer something.
  assert.equal(farAt(2, { scouts: 1 }, { sources: {} }), false);
});

test('a room behind a neighbor stays open once a source in it is known', () => {
  // NORTH is free again: two sources, so level 4 holds for what was never opened.
  rings(farRecord(), {});
  assert.deepEqual([nextAt(550, 2).role, nextAt(550, 2).room], ['remoteMiner', 'FAR']);
  rings({ scouts: 0, via: 'EAST' });
  remote.run(at4(550, 2));
  assert.deepEqual(rooms.FAR, { scouts: 0, via: 'EAST' });
  assert.ok(!remote.survey(at4(550, 2)).far.has('FAR'));
});

test('neighbors with fewer than 2 free sources are poor, with none too', () => {
  for (const [sources, poor] of [[{}, true], [{ a: two.a }, true], [two, false]]) {
    rings(null, { sources: {} });
    rooms.NORTH = north({ sources });
    assert.equal(remote.poorNeighbors('HOME'), poor, JSON.stringify(sources));
  }
});

test('with 2 free neighbor sources the rooms behind wait for level 4', () => {
  assert.equal(farAt3(north({ sources: two })), false);
  assert.equal(farAt3(north({ sources: { n: two.a } })), false);
  rooms.FAR = { scouts: 0, via: 'EAST', way: way('EAST') };
  assert.equal(nextAt(550, 3), null);
  assert.equal(nextAt(550, 4).room, 'FAR');
});

test('the sources of a taken neighbor are not free', () => {
  assert.equal(farAt3(north({ taken: true, sources: two })), true);
});

test('until every neighbor has been seen the usual level holds', () => {
  assert.equal(farAt3({ scouts: 1 }), false);
});

test('a neighbor closed by hostiles still counts as free, so the rule does not flip with every raid', () => {
  assert.equal(farAt3(north({ hostile: 990, sources: two })), false);
  assert.equal(farAt3(north(), { hostile: 990 }), true);
});

test('records from before the rule, without taken or hostile, count too', () => {
  assert.equal(farAt3({ seen: 990, scouts: 0, sources: two }), false);
  assert.equal(farAt3({ seen: 990, scouts: 0, sources: {} }), true);
});

// The live colony's rooms: NORTH has an owner, WEST is reserved by a player, and both border CORNER.
const LIVE = { HOME: { 1: 'NORTH', 7: 'WEST' }, NORTH: { 5: 'HOME', 7: 'CORNER' }, WEST: { 1: 'CORNER', 3: 'HOME' } };
const owner = (over = {}) => ({ seen: 990, scouts: 0, taken: true, claimed: true, sources: {}, ...over });
const reservedBy = (over = {}) => ({ seen: 990, scouts: 0, taken: true, claimed: false, sources: { w: { x: 1, y: 1 } }, ...over });
const corner = (via) => ({ ...farRecord(), via, reach: 110 });
function live(records) {
  world(null);
  Game.map.describeExits = (name) => LIVE[name] || {};
  Object.assign(rooms, records);
}
const cornerSources = () => remote.survey(at4(550, 3)).sources.map((s) => s.room);

test('the way behind a neighbor that somebody only reserved is open, and nothing is done in that neighbor', () => {
  live({ NORTH: owner(), WEST: reservedBy(), CORNER: corner('WEST') });
  const survey = remote.survey(at4(800, 3));
  assert.deepEqual(survey.sources.map((s) => s.room), ['CORNER']);
  assert.ok(![...survey.scout, ...survey.reservations.map((r) => r.room), ...survey.fights.map((f) => f.room)].includes('WEST'));
  assert.equal(remote.closedTo('HOME', 'CORNER'), false);
});

test('the way behind a neighbor with an owner is closed', () => {
  live({ NORTH: owner(), WEST: owner(), CORNER: corner('WEST') });
  assert.deepEqual(cornerSources(), []);
});

test('the way behind a reserved neighbor with armed hostiles is closed', () => {
  live({ NORTH: owner(), WEST: reservedBy({ hostile: 990 }), CORNER: corner('WEST') });
  assert.deepEqual(cornerSources(), []);
});

test('a record from before `claimed` stays closed, and a scout goes there at once', () => {
  const old = reservedBy();
  delete old.claimed;
  live({ NORTH: owner(), WEST: old, CORNER: corner('WEST') });
  assert.deepEqual(cornerSources(), []);
  assert.deepEqual(remote.survey(at4(550, 3)).scout, ['WEST']);
});

test('a scout that sees a room writes down whether it has an owner', () => {
  for (const [controller, claimed] of [[{ owner: { username: 'other' } }, true], [{ reservation: { username: 'other', ticksToEnd: 100 } }, false]]) {
    live({ NORTH: owner(), WEST: { scouts: 1 } });
    Game.rooms.WEST = { name: 'WEST', controller: { pos: { x: 9, y: 20 }, ...controller }, find: () => [], getEventLog: () => [] };
    remote.run(at4(550, 3));
    assert.deepEqual([rooms.WEST.taken, rooms.WEST.claimed], [true, claimed]);
  }
});

test('a far room takes the open neighbor as its way in, not the first one', () => {
  live({ NORTH: owner(), WEST: reservedBy() });
  remote.run(at4(550, 3));
  assert.deepEqual(rooms.CORNER, { scouts: 0, via: 'WEST' });
});

test('the way in changes when an owner closes it, and the routes are searched again', () => {
  live({ NORTH: owner(), WEST: reservedBy(), CORNER: { ...corner('NORTH'), scouts: 3, controller: { x: 9, y: 20, made: 990, distance: 5, path: [] } } });
  remote.run(at4(550, 3));
  const record = rooms.CORNER;
  assert.deepEqual([record.via, record.scouts, record.reach], ['WEST', 0, undefined]);
  assert.deepEqual(record.sources.f, { x: 9, y: 10 });
  assert.deepEqual(record.controller, { x: 9, y: 20 });
});

test('a raid does not change the way in', () => {
  const free = { seen: 990, scouts: 0, taken: false, sources: {} };
  live({ NORTH: { ...free, hostile: 990 }, WEST: { ...free }, CORNER: corner('NORTH') });
  remote.run(at4(550, 3));
  assert.equal(rooms.CORNER.via, 'NORTH');
});

// PathFinder as findWay() sees it: `ways` names the neighbors with a way through. The others come back incomplete.
function finder(ways, tiles = [[49, 10, 'HOME'], [0, 10, 'WEST'], [10, 0, 'WEST'], [10, 49, 'CORNER']]) {
  const searched = [];
  globalThis.PathFinder = {
    CostMatrix: class { set() {} },
    search: (from, goal, { roomCallback }) => {
      const via = ['NORTH', 'WEST', 'EAST'].find((name) => roomCallback(name) !== false);
      searched.push([via, goal.range]);
      if (!ways.includes(via)) return { path: [], cost: 0, incomplete: true };
      const path = tiles.map(([x, y, room]) => new Pos(x, y, room === 'WEST' ? via : room));
      return { path, cost: path.length, incomplete: false };
    },
  };
  return searched;
}
// The colony at tick `time` with a spawn that costs() can be asked about.
function runAt(time, level = 4) {
  Game.time = time;
  const spawn = { pos: new Pos(20, 20, 'HOME') };
  const room = { ...at4(550, level), find: (what) => (what === 'spawns' ? [spawn] : []) };
  remote.run(room);
}
const scoutsNow = () => remote.survey(at4(550)).scout.filter((room) => room === 'CORNER');

test('the way of a scout is searched before one is ordered, one per tick', () => {
  live({ NORTH: owner(), WEST: reservedBy(), CORNER: { scouts: 0, via: 'WEST' } });
  assert.deepEqual(scoutsNow(), []);
  const searched = finder(['WEST']);
  runAt(20001);
  assert.deepEqual(searched, [['WEST', 24]]);
  assert.deepEqual(rooms.CORNER.way.path.map(([room]) => room), ['HOME', 'WEST', 'CORNER']);
  assert.deepEqual(scoutsNow(), ['CORNER']);
  runAt(20002);
  assert.equal(searched.length, 1);
  // Buildings can close a way: it is searched again, but not while a scout walks it.
  add('scout', { memory: { role: 'scout', home: 'HOME', room: 'CORNER' } });
  runAt(20501);
  assert.equal(searched.length, 1);
  creeps = Game.creeps = {};
  runAt(20502);
  assert.equal(searched.length, 2);
});

test('the scout follows its way through a split neighbor, past the pocket', () => {
  live({ NORTH: owner(), WEST: reservedBy(), CORNER: { scouts: 0, via: 'WEST' } });
  // Into WEST, back through HOME's side of the border, and into WEST's other part.
  finder(['WEST'], [[49, 20, 'HOME'], [0, 20, 'WEST'], [1, 20, 'WEST'], [1, 0, 'WEST'], [1, 49, 'CORNER']]);
  runAt(30001);
  const did = [];
  const scout = { memory: { role: 'scout', home: 'HOME', room: 'CORNER' }, fatigue: 0, move: (to) => did.push(to), suicide: () => {} };
  const step = (x, y, room) => {
    Game.time++;
    Object.assign(scout, { pos: new Pos(x, y, room), room: { name: room } });
    remote.act(scout);
    return did.pop();
  };
  assert.equal(step(0, 20, 'WEST'), '1,20');
  assert.equal(step(1, 20, 'WEST'), '1,0');
  assert.equal(step(1, 49, 'CORNER'), undefined);
});

test('without a way through any neighbor no scout is ordered, and settle does not wait', () => {
  live({ NORTH: reservedBy(), WEST: reservedBy(), CORNER: { scouts: 0, via: 'NORTH' } });
  const searched = finder([]);
  assert.equal(remote.unseen(rooms, rooms.CORNER), true);
  runAt(40001);
  // The other neighbor that borders it is tried next.
  assert.equal(rooms.CORNER.via, 'WEST');
  runAt(40002);
  assert.deepEqual(searched.map(([via]) => via), ['NORTH', 'WEST']);
  runAt(40003);
  runAt(45001);
  assert.equal(searched.length, 2);
  assert.deepEqual(scoutsNow(), []);
  assert.equal(remote.unseen(rooms, rooms.CORNER), false);
  // After a long while both get a new try.
  runAt(45002);
  runAt(45003);
  assert.deepEqual(searched.map(([via]) => via), ['NORTH', 'WEST', 'WEST', 'NORTH']);
});

test('a neighbor without a way gives way to the other one', () => {
  live({ NORTH: reservedBy(), WEST: reservedBy(), CORNER: { scouts: 0, via: 'NORTH' } });
  finder(['WEST']);
  runAt(50001);
  runAt(50002);
  assert.deepEqual([rooms.CORNER.via, rooms.CORNER.failed, scoutsNow()], ['WEST', undefined, ['CORNER']]);
});

test('a room given up is tried again after 5,000 ticks, with one scout', () => {
  world(null);
  remote.run(home());
  for (let i = 0; i < 3; i++) remote.ordered('HOME', { role: 'scout', room: 'EAST' });
  assert.deepEqual([scoutedAt(5999), scoutedAt(6000)], [false, true]);
  remote.ordered('HOME', { role: 'scout', room: 'EAST' });
  assert.deepEqual([scoutedAt(6001), scoutedAt(10999), scoutedAt(11000)], [false, false, true]);
  // Nothing waits for these later tries.
  assert.equal(remote.unseen(rooms, rooms.EAST), false);
});

test('a record from before `scoutAt` with 3 lost scouts gets a new try', () => {
  world({ scouts: 3 });
  assert.equal(next().role, 'scout');
  assert.equal(remote.unseen(rooms, rooms.EAST), false);
});

// A route that crosses home twice: the two parts of the neighbor join only through it.
const TWICE = [[48, 10, 'HOME'], [49, 10, 'HOME'], [0, 10, 'WEST'], [0, 30, 'WEST'], [49, 30, 'HOME'], [49, 40, 'HOME'], [0, 40, 'WEST'], [10, 0, 'CORNER']];

test('a new scout beside the spawn takes the first stretch of a route that crosses home twice', () => {
  live({ NORTH: owner(), WEST: reservedBy(), CORNER: { scouts: 0, via: 'WEST' } });
  finder(['WEST'], TWICE);
  runAt(60001);
  const goals = [];
  const scout = { memory: { role: 'scout', home: 'HOME', room: 'CORNER' }, fatigue: 0, move: () => {}, moveTo: (to) => goals.push([to.x, to.y]) };
  const at = (x, y, room) => {
    Game.time++;
    Object.assign(scout, { pos: new Pos(x, y, room), room: { name: room } });
    remote.act(scout);
  };
  at(20, 21, 'HOME');
  assert.deepEqual(goals, [[49, 10]]);
  // Past the first stretch and off the route back home: now the second one.
  at(0, 30, 'WEST');
  at(40, 30, 'HOME');
  assert.deepEqual(goals[1], [49, 40]);
});

test('a scout that gets no further has the way searched once more, and then dies', () => {
  live({ NORTH: owner(), WEST: reservedBy(), CORNER: { scouts: 0, via: 'WEST' } });
  const searched = finder(['WEST']);
  runAt(70001);
  let dead = false;
  const scout = {
    memory: { role: 'scout', home: 'HOME', room: 'CORNER' }, fatigue: 0, pos: new Pos(20, 20, 'HOME'), room: { name: 'HOME' },
    move: () => {}, moveTo: () => {}, suicide: () => (dead = true),
  };
  Game.rooms.HOME = { name: 'HOME', find: (what) => (what === 'spawns' ? [{ pos: new Pos(20, 20, 'HOME') }] : []) };
  const until = (time) => {
    while (Game.time < time && !dead) {
      Game.time++;
      remote.act(scout);
    }
  };
  until(70052);
  assert.deepEqual([searched.length, dead], [1, false]);
  until(70053);
  assert.deepEqual([searched.length, dead], [2, false]);
  until(71000);
  assert.deepEqual([searched.length, dead, Game.time < 70110], [2, true, true]);
});

test('two neighbors that players walled off do not take turns for good', () => {
  live({ NORTH: reservedBy(), WEST: reservedBy(), CORNER: { scouts: 0, via: 'NORTH' } });
  Object.assign(globalThis, { OBSTACLE_OBJECT_TYPES: ['constructedWall'], FIND_CONSTRUCTION_SITES: 'allSites' });
  // The walls show only while somebody is in the neighbor: unseen, the search finds a way through it.
  finder(['NORTH', 'WEST']);
  const { search } = globalThis.PathFinder;
  globalThis.PathFinder.search = (from, goal, options) => {
    const via = ['NORTH', 'WEST'].find((name) => options.roomCallback(name) !== false);
    return Game.rooms[via] ? { path: [], cost: 0, incomplete: true } : search(from, goal, options);
  };
  const HOME = { name: 'HOME', find: (what) => (what === 'spawns' ? [{ pos: new Pos(20, 20, 'HOME') }] : []) };
  const controller = { pos: { x: 9, y: 20 }, reservation: { username: 'other', ticksToEnd: 5000 } };
  const orders = [];
  let scout = null;
  let blocked = 0;
  for (let time = 100001; time <= 120000; time++) {
    Game.rooms = { HOME };
    // The scout gets no further than the neighbor, which it sees.
    const via = scout && scout.room.name;
    if (via) Game.rooms[via] = { name: via, controller, find: () => [], getEventLog: () => [] };
    runAt(time);
    if (scout) remote.act(scout);
    else if (scoutsNow().length > 0) {
      remote.ordered('HOME', { role: 'scout', room: 'CORNER' });
      orders.push(time);
      const name = rooms.CORNER.via;
      scout = {
        memory: { role: 'scout', home: 'HOME', room: 'CORNER' }, fatigue: 0, pos: new Pos(1, 1, name), room: { name },
        move: () => {}, moveTo: () => {}, suicide: () => (scout = null),
      };
    }
    if (remote.unseen(rooms, rooms.CORNER)) blocked++;
  }
  // Three scouts, then one every 5,000 ticks, and settle waits for the first three only.
  assert.equal(orders.length, 6);
  assert.ok(orders.slice(3).every((time, i) => time - orders[i + 2] >= 5000), `${orders}`);
  assert.ok(blocked < 200, `${blocked}`);
  assert.equal(remote.unseen(rooms, rooms.CORNER), false);
});

// EAST as a scout finds it at tick 1000 with this controller, then nobody there.
function seenHeld(controller) {
  world();
  visible({ controller });
  remote.run(home());
  Game.rooms = {};
}
const scoutedAt = (time) => {
  Game.time = time;
  return next()?.role === 'scout';
};
const held = (ticksToEnd) => ({ reservation: { username: 'other', ticksToEnd } });

test('a reserved room is not scouted before the reservation can have ended, and is after it', () => {
  seenHeld(held(2000));
  assert.equal(rooms.EAST.until, 3000);
  assert.deepEqual([scoutedAt(1301), scoutedAt(3000), scoutedAt(3001)], [false, false, true]);
});

test('a reserved room is scouted after 300 ticks when its end is earlier or unknown', () => {
  for (const controller of [held(10), { reservation: { username: 'other' } }]) {
    seenHeld(controller);
    assert.equal(rooms.EAST.taken, true);
    assert.deepEqual([scoutedAt(1300), scoutedAt(1301)], [false, true]);
  }
});

test('a room with an owner is not scouted again before 5,000 ticks', () => {
  seenHeld({ owner: { username: 'other' } });
  assert.deepEqual([scoutedAt(1301), scoutedAt(6000), scoutedAt(6001)], [false, false, true]);
});

test('a room seen free again orders its miner at once, without another scout', () => {
  seenHeld(held(100));
  Game.time = 1301;
  visible({ controller: {} });
  remote.run(home());
  assert.deepEqual([rooms.EAST.taken, rooms.EAST.until], [false, undefined]);
  assert.equal(next().role, 'remoteMiner');
});

test('a reservation that has run out counts as none', () => {
  for (const [ticksToEnd, taken] of [[0, false], [1, false], [2, true]]) {
    seenHeld(held(ticksToEnd));
    assert.equal(rooms.EAST.taken, taken, `${ticksToEnd}`);
  }
});

test('a room reserved again gets the new end', () => {
  seenHeld(held(100));
  Game.time = 1400;
  visible({ controller: held(900) });
  remote.run(home());
  assert.equal(rooms.EAST.until, 2300);
});

const HOLD = 8;

test('the miner harvests and, in the same tick, hands what it holds to an empty remote hauler beside it', () => {
  const run = (energy, others, { ours = ['HOME'], free = 400, left = 100, bucket = 8999 } = {}) => {
    world();
    Game.cpu.bucket = bucket;
    own(...ours);
    const did = [];
    const hauler = ({ role = 'remoteHauler', working = false, free = 100 }) => ({ getActiveBodyparts: fit, memory: { role, working }, store: { getFreeCapacity: () => free } });
    const near = others.map(hauler);
    Game.getObjectById = () => ({ id: 's', energy: left, pos: { x: 9, y: 10, findInRange: () => [] } });
    remote.act({
      getActiveBodyparts: fit, memory: { role: 'remoteMiner', home: 'HOME', room: 'EAST', source: 's' }, room: { name: 'EAST' }, store: { energy, getFreeCapacity: () => free }, body: body(['work', 3], ['move', 2]),
      pos: { isNearTo: () => true, findInRange: (what, range, { filter }) => (range === 1 ? near.filter(filter) : []) },
      harvest: () => did.push('harvest'),
      transfer: (to) => did.push(`transfer ${near.indexOf(to)}`),
    });
    return did;
  };
  assert.deepEqual(run(50, [{}]), ['harvest', 'transfer 0']);
  assert.deepEqual(run(50, [{ working: true }, { free: 0 }, { role: 'remoteMiner' }, {}]), ['harvest', 'transfer 3']);
  assert.deepEqual(run(50, [{ working: true }, { free: 0 }]), ['harvest']);
  assert.deepEqual(run(0, [{}]), ['harvest']);
  // With several rooms it waits until two more harvests don't fit, or the source is empty (fit() says 1 WORK).
  const several = (over) => run(50, [{}], { ours: ['HOME', 'YOUNG'], ...over });
  assert.deepEqual(several({ free: 4 }), ['harvest']);
  assert.deepEqual(several({ free: 4, bucket: 9000 }), ['harvest', 'transfer 0']); // CPU to spare
  assert.deepEqual(several({ free: 3 }), ['harvest', 'transfer 0']);
  assert.deepEqual(several({ left: 0 }), ['harvest', 'transfer 0']);
});

test('a hauler that finds no pile walks up to the miner that holds energy', () => {
  const run = (at, held) => {
    world();
    const miner = { memory: { role: 'remoteMiner' }, store: { energy: held }, x: 9, y: 11, pos: new Pos(9, 11, 'EAST') };
    const { findInRange } = Pos.prototype;
    Pos.prototype.findInRange = (what, range, opts) => (what === 'creeps' ? [miner].filter(opts.filter) : []);
    try {
      return act('remoteHauler', at);
    } finally {
      Pos.prototype.findInRange = findInRange;
    }
  };
  assert.deepEqual(run([7, 10, 'EAST'], 50), ['walk 9,11', true]);
  assert.deepEqual(run([7, 10, 'EAST'], 0), [true]);
  assert.deepEqual(run([8, 10, 'EAST'], 50), [true]); // beside it already: it waits to be handed the energy
});

test('the miner takes as much CARRY as is left, and every body is affordable at its capacity', () => {
  for (const [capacity, reserved, work] of [[300, false, 2], [400, false, 3], [550, false, 3], [650, false, 3], [800, false, 3], [650, true, 5], [800, true, 5]]) {
    world();
    if (reserved) rooms.EAST.reserved = Game.time + 1000;
    const miner = next(capacity);
    assert.equal(miner.role, 'remoteMiner');
    const count = (type) => miner.body.filter((p) => p === type).length;
    assert.equal(count('work'), work, `WORK at ${capacity}`);
    assert.ok(cost(miner.body) <= capacity, `${cost(miner.body)} at ${capacity}`);
    const fixed = cost(miner.body.filter((p) => p !== 'carry'));
    assert.equal(count('carry'), Math.min(HOLD, Math.floor((capacity - fixed) / 50)), `CARRY at ${capacity}`);
  }
});

test('extensions come first at level 2 with two neighbor sources, from level 3 for a free neighbor, with safe mode left', () => {
  const racing = (record, { capacity = 550, level = 3, safeMode = 10000, behind } = {}) => {
    world(record);
    if (behind) rooms.WEST = behind;
    Game.time += ++raceTests; // worked out once a tick
    const room = home(capacity, level);
    room.controller.safeMode = safeMode;
    return remote.racing(room);
  };
  // Below 650 the way to a controller is not searched.
  const free = claimable({ controller: { x: 9, y: 20 } });
  assert.equal(racing(free), true);
  assert.equal(racing(free, { level: 1 }), false);
  const two = (over) => claimable({ sources: { s: { distance: 40 }, t: { distance: 45 } }, ...over });
  assert.equal(racing(free, { level: 2 }), false); // one source is too few
  assert.equal(racing(two(), { level: 2 }), true);
  assert.equal(racing(two({ reserved: 1e9 }), { level: 2 }), true);
  assert.equal(racing(two({ taken: true }), { level: 2 }), false);
  // Neither a source behind a neighbor nor one without a known way counts.
  assert.equal(racing(free, { level: 2, behind: two({ via: 'EAST' }) }), false);
  assert.equal(racing(two({ sources: { s: { distance: 40 }, t: { x: 1, y: 1 } } }), { level: 2 }), false);
  assert.equal(racing(two(), { level: 2, safeMode: 2000 }), false);
  assert.equal(racing(free, { capacity: 650 }), false);
  assert.equal(racing(free, { safeMode: 2000 }), false);
  assert.equal(racing(claimable({ taken: true, claimed: false })), false);
  assert.equal(racing(claimable({ reserved: 1e9 })), false);
  assert.equal(racing(claimable({ controller: undefined })), false);
  assert.equal(racing(claimable({ sources: { s: { x: 1, y: 1 } } })), false);
});
let raceTests = 0;

const crew = (room, source) => {
  add('remoteMiner', { memory: { role: 'remoteMiner', home: 'HOME', room, source } });
  add('remoteHauler', { memory: { role: 'remoteHauler', home: 'HOME', room, source }, body: body(['carry', 28], ['move', 28]) });
};
// EAST has two sources 60 and 80 steps away, WEST one further off.
function neighbors(east = {}, west = {}) {
  world(claimable({ sources: { s: plan(), t: { ...plan(), distance: 80 } }, ...east }));
  rooms.WEST = claimable({ sources: { w: { ...plan(), distance: 90 } }, ...west });
}
const reserverFor = (capacity = 800) => {
  const { role, room, source } = next(capacity);
  return [role, room, source];
};

test('a neighbor gets its reserver once its own sources are staffed, though a further source has no miner', () => {
  neighbors();
  crew('EAST', 's');
  assert.deepEqual(reserverFor(), ['remoteMiner', 'EAST', 't']); // one of two is not enough
  crew('EAST', 't');
  assert.deepEqual(reserverFor(), ['reserver', 'EAST', undefined]);
});

test('of two staffed neighbors the nearer starts first, and only one at a time', () => {
  neighbors();
  for (const [room, source] of [['EAST', 's'], ['EAST', 't'], ['WEST', 'w']]) crew(room, source);
  assert.deepEqual(reserverFor(), ['reserver', 'EAST', undefined]);
  add('reserver', { memory: { role: 'reserver', home: 'HOME', room: 'EAST' }, ticksToLive: 500 });
  assert.equal(next(800), null);
});

test('below 650 capacity, and for a room that is not allowed, the crews further away go on', () => {
  for (const [capacity, east] of [[600, {}], [800, { core: 2000 }], [800, { reservers: 3, reserverAt: 990 }]]) {
    neighbors(east);
    crew('EAST', 's');
    crew('EAST', 't');
    assert.deepEqual(reserverFor(capacity), ['remoteMiner', 'WEST', 'w']);
  }
});

test('a staffed room behind the neighbors waits for its reserver until every source is staffed, and then gets it', () => {
  const { controller } = claimable();
  rings(farRecord({ controller: { ...controller, distance: 90 } }), { controller, reserved: 3000 });
  rooms.NORTH.sources.n = { ...plan(), distance: 130 };
  add('remoteMiner', { body: body(['work', 5], ['move', 3]) });
  add('remoteHauler', { body: body(['carry', 50]) });
  staffFar();
  assert.deepEqual([nextAt(800).role, nextAt(800).room], ['remoteMiner', 'NORTH']);
  crew('NORTH', 'n');
  add('remoteHauler', { memory: { role: 'remoteHauler', home: 'HOME', room: 'NORTH', source: 'n' }, body: body(['carry', 50]) });
  assert.deepEqual([nextAt(800).role, nextAt(800).room], ['reserver', 'FAR']);
});

test('renewing a reservation and building it up against a rival come before the first one elsewhere', () => {
  for (const [east, over] of [[{ reserved: 1100 }, {}], [{ reserved: 2000, rival: 900 }, {}]]) {
    neighbors(east, over);
    add('remoteMiner', { body: body(['work', 5], ['move', 3]) });
    add('remoteHauler', { body: body(['carry', 28], ['move', 28]) });
    crew('WEST', 'w');
    assert.deepEqual(reserverFor(), ['reserver', 'EAST', undefined]);
  }
});

test('a miner gets no spare CARRY in a grown home while it orders for the rooms behind its neighbors', () => {
  const carry = (level, far, bucket, capacity = 800) => {
    rings(far, {});
    delete creeps[Object.keys(creeps)[0]]; // the miner at EAST
    Game.cpu.bucket = bucket;
    const miner = nextAt(capacity, level);
    assert.deepEqual([miner.role, miner.room], ['remoteMiner', 'EAST']);
    assert.ok(cost(miner.body) <= capacity);
    return miner.body.filter((p) => p === 'carry').length;
  };
  // A known source keeps the far room open at level 3 too.
  assert.equal(carry(3, farRecord(), 5000), 8);
  assert.equal(carry(4, farRecord(), 5000), 0);
  assert.equal(carry(4, farRecord(), 4999), 8);
  assert.equal(carry(4, null, 5000), 8);
  // A room behind a neighbor without a source, a highway, takes no spawn time.
  assert.equal(carry(4, farRecord({ sources: {} }), 5000), 8);
  for (const capacity of [400, 550, 650, 1300]) assert.equal(carry(4, farRecord(), 5000, capacity), 0);
});

test('with several rooms such a home gives its miners 3 CARRY at most, and only for a reserved source', () => {
  const miner = (reserved, far, capacity = 800) => {
    rings(far, { reserved });
    delete creeps[Object.keys(creeps)[0]]; // the miner at EAST
    secondRoom();
    Game.cpu.bucket = 10000;
    const next = nextAt(capacity);
    assert.deepEqual([next.role, next.room], ['remoteMiner', 'EAST']);
    return ['work', 'carry'].map((type) => next.body.filter((p) => p === type).length);
  };
  assert.deepEqual(miner(5000, farRecord()), [5, 3]);
  assert.deepEqual(miner(5000, farRecord(), 750), [5, 2]);
  assert.deepEqual(miner(5000, farRecord(), 1300), [6, 3]);
  assert.deepEqual(miner(0, farRecord()), [3, 0]);
  // With nothing behind its neighbors to order for it holds what it can.
  assert.deepEqual(miner(0, null), [3, 8]);
});

test('with one room such a home gives its miners no CARRY for a reserved source either, and 5 WORK at any capacity', () => {
  for (const capacity of [750, 800, 1300]) {
    rings(farRecord(), { reserved: 5000 });
    delete creeps[Object.keys(creeps)[0]]; // the miner at EAST
    Game.cpu.bucket = 10000;
    const next = nextAt(capacity);
    assert.deepEqual([next.role, next.room], ['remoteMiner', 'EAST']);
    assert.deepEqual(['work', 'carry'].map((type) => next.body.filter((p) => p === type).length), [5, 0]);
  }
});

test('a room behind a neighbor with more sources does not get its reserver before the neighbor', () => {
  const controller = claimable().controller;
  const far = farRecord({ sources: { f: { ...plan(), distance: 110 }, g: { ...plan(), distance: 110 } }, controller: { ...controller, distance: 120 } });
  rings(far, { controller });
  staff(13);
  for (const source of ['f', 'g']) {
    add('remoteMiner', { getActiveBodyparts: fit, memory: { role: 'remoteMiner', home: 'HOME', room: 'FAR', source } });
    add('remoteHauler', { getActiveBodyparts: fit, memory: { role: 'remoteHauler', home: 'HOME', room: 'FAR', source }, body: body(['carry', 50]) });
  }
  const abroad = remote.survey(at4(800));
  assert.ok(abroad.further && abroad.far.has('FAR'));
  assert.ok(abroad.reservations.some((r) => r.room === 'FAR' && r.allowed));
  const next = remote.nextCreep(abroad, 800);
  assert.deepEqual([next.role, next.room], ['reserver', 'EAST']);
});

// An empty hauler waiting at (1,10) of EAST, on the route, and another creep beside the exit or wherever `at` says.
function yields(role, at, { working = false, ticksToLive = 1000, sourceAt = plan(), idleAt = 1 } = {}) {
  world({ seen: 990, scouts: 0, taken: false, sources: { s: sourceAt }, controller: { ...plan(), x: 9, y: 20 } });
  const did = [];
  const [x, y] = at;
  const creature = (name, pos, memory) => ({
    getActiveBodyparts: fit,
    name, pos, room: { name: pos.roomName, controller: { pos: new Pos(9, 20, 'EAST') } }, body: [], fatigue: 0, ticksToLive, memory: { home: 'HOME', room: 'EAST', ...memory },
    store: { energy: memory.working ? 100 : 0, getFreeCapacity: () => (memory.working ? 0 : 100) },
    move: (to) => did.push(`${name} ${to}`),
    moveTo: (to) => did.push(`${name} walk ${to.x},${to.y}`),
    harvest: () => did.push(`${name} harvest`),
    reserveController: () => did.push(`${name} reserve`),
    suicide: () => did.push(`${name} suicide`),
  });
  const other = creature(role, new Pos(x, y, 'EAST'), { role, working, ...(role !== 'reserver' && { source: 's' }) });
  const hauler = creature('idle', new Pos(idleAt, 10, 'EAST'), { role: 'remoteHauler', source: 's' });
  hauler.pos.findInRange = (what, range, { filter }) => [hauler, other].filter(filter);
  Game.getObjectById = () => ({ pos: new Pos(sourceAt.x, sourceAt.y, 'EAST') });
  const { pilesBeside } = economy;
  economy.pilesBeside = () => [];
  hauler.pos.inRangeTo = () => true;
  try {
    remote.act(hauler);
    remote.act(other);
  } finally {
    economy.pilesBeside = pilesBeside;
  }
  return { did, hauler, other };
}

test('a waiting hauler on the route swaps with the miner on the exit tile, which gets on to its source', () => {
  const { did, hauler } = yields('remoteMiner', [0, 10]);
  assert.deepEqual(did, ['idle 0,10', 'remoteMiner 1,10']);
  assert.equal(hauler.memory.pushed, true);
  // And from the tile it got, the next step is the one towards its source.
  assert.deepEqual(yields('remoteMiner', [1, 10], { idleAt: 9 }).did, ['remoteMiner 2,10']);
});

test('only a hauler within 2 tiles of an exit makes way', () => {
  assert.deepEqual(yields('remoteMiner', [1, 10], { idleAt: 2 }).did, ['idle 1,10', 'remoteMiner 2,10']);
  assert.deepEqual(yields('remoteMiner', [2, 10], { idleAt: 3 }).did, ['remoteMiner 3,10']);
});

test('it makes way for a loaded hauler going home, and for a reserver on its way', () => {
  assert.deepEqual(yields('remoteHauler', [2, 10], { working: true }).did, ['idle 2,10', 'remoteHauler 1,10']);
  assert.deepEqual(yields('reserver', [0, 10]).did, ['idle 0,10', 'reserver 1,10']);
});

test('no swap with another empty hauler, one going elsewhere, a miner at its source or a reserver at its controller', () => {
  assert.deepEqual(yields('remoteHauler', [0, 10]).did.filter((d) => d.startsWith('idle')), []);
  // Beside the hauler, but its route goes on the other way.
  assert.deepEqual(yields('remoteMiner', [2, 10]).did, ['remoteMiner 3,10']);
  assert.deepEqual(yields('remoteMiner', [0, 10], { sourceAt: { ...plan(), x: 1, y: 11 } }).did, ['remoteMiner harvest']);
  const reserving = yields('reserver', [8, 20]);
  assert.deepEqual(reserving.did, ['reserver reserve']);
});

test('a hauler pushed over the exit is not recycled there', () => {
  world();
  const did = [];
  const creep = {
    getActiveBodyparts: fit, memory: { role: 'remoteHauler', home: 'HOME', room: 'EAST', source: 's', pushed: true }, pos: new Pos(49, 10, 'HOME'), room: { name: 'HOME' }, fatigue: 0, ticksToLive: 100,
    store: { energy: 0, getFreeCapacity: () => 100 }, move: () => did.push('step'), suicide: () => did.push('suicide'),
  };
  remote.act(creep);
  assert.deepEqual(did, []);
  // Back in its own room, off the exit, it is an ordinary hauler again.
  Object.assign(creep, { pos: new Pos(1, 10, 'EAST'), room: { name: 'EAST' } });
  creep.store.energy = 0;
  remote.act({ ...creep, pos: Object.assign(new Pos(5, 10, 'EAST'), { inRangeTo: () => false }) });
  assert.equal(creep.memory.pushed, undefined);
});

// A miner 2 tiles from its source, on the route. `beside` are the creeps next to the source, and `taken` says whether
// somebody stands on the last tile of the route, (8,10).
function arriving(beside, { taken = true } = {}) {
  world();
  const did = [];
  const at = new Pos(9, 10, 'EAST');
  at.findInRange = (what, range, { filter }) => beside.filter(filter);
  Game.getObjectById = () => ({ pos: at });
  const { lookFor } = Pos.prototype;
  Pos.prototype.lookFor = function () { return taken && this.x === 8 && this.y === 10 && this.roomName === 'EAST' ? [{}] : []; };
  try {
    remote.act({
      getActiveBodyparts: fit, memory: { role: 'remoteMiner', home: 'HOME', room: 'EAST', source: 's' }, pos: new Pos(7, 10, 'EAST'), room: { name: 'EAST' }, fatigue: 0, store: { energy: 0 },
      move: (to) => did.push(`step ${to}`), moveTo: (to, { range }) => did.push(`walk ${to.pos.x},${to.pos.y} to ${range}`),
    });
  } finally {
    Pos.prototype.lookFor = lookFor;
  }
  return did;
}

const waitingHauler = { memory: { role: 'remoteHauler', source: 's' } };

test('a miner close to its source goes for any free tile at it when the end of its route is taken', () => {
  assert.deepEqual(arriving([waitingHauler]), ['walk 9,10 to 1']);
});

test('with the end of its route free, a miner close to its source keeps to the route', () => {
  assert.deepEqual(arriving([waitingHauler], { taken: false }), ['step 8,10']);
});

test('a relief miner keeps to the route while a miner works the source', () => {
  assert.deepEqual(arriving([{ memory: { role: 'remoteMiner', source: 's' } }]), ['step 8,10']);
});

// An empty hauler waiting at (1,10), and another empty one behind it at (0,10) whose route goes on through that tile.
function meetsEmpty(source) {
  world({ seen: 990, scouts: 0, taken: false, sources: { s: plan(), t: plan() } });
  const did = [];
  const hauler = (name, x, own) => ({
    pos: new Pos(x, 10, 'EAST'), room: { name: 'EAST' }, fatigue: 0, ticksToLive: 1000, getActiveBodyparts: fit, memory: { role: 'remoteHauler', home: 'HOME', room: 'EAST', source: own },
    store: { energy: 0, getFreeCapacity: () => 100 }, move: (to) => did.push(`${name} ${to}`), moveTo: () => 0,
  });
  const waiting = hauler('waiting', 1, 's');
  const coming = hauler('coming', 0, source);
  waiting.pos.inRangeTo = () => true;
  waiting.pos.findInRange = (what, range, { filter }) => [waiting, coming].filter(filter);
  const { pilesBeside } = economy;
  economy.pilesBeside = () => [];
  try {
    remote.act(waiting);
  } finally {
    economy.pilesBeside = pilesBeside;
  }
  return did;
}

test('a waiting hauler makes way for an empty one bound for another source, not for one of its own', () => {
  assert.deepEqual(meetsEmpty('t'), ['waiting 0,10']);
  assert.deepEqual(meetsEmpty('s'), []);
});

// A player's creep that hits `ours` in the tick of this look.
const hitBy = (...ids) => ({ creeps: [{ id: 'ours', memory: { role: 'remoteMiner' } }], events: ids.map((objectId) => ({ event: 1, objectId, data: { targetId: 'ours' } })) });
const raiderAs = (id) => ({ ...foreign('move', 'attack', 'move'), id });

test('the mark of a raider that hurt us stays when it leaves the room and comes back', () => {
  world();
  meet([raiderAs('a')], hitBy('a'));
  assert.equal(rooms.EAST.threat.hurt, true);
  meet([raiderAs('a')]); // still there at the next look
  assert.equal(rooms.EAST.threat.hurt, true);
  meet([]);
  assert.equal(rooms.EAST.threat, undefined);
  meet([raiderAs('a')]);
  assert.equal(rooms.EAST.threat.hurt, true);
  assert.equal(next(800).role, 'fighter');
});

test('a second armed creep is fought only once both have hurt us', () => {
  world();
  meet([raiderAs('a')], hitBy('a'));
  const pair = [raiderAs('a'), { ...foreign('move', 'ranged_attack'), id: 'b' }];
  meet(pair);
  assert.equal(rooms.EAST.threat.hurt, false); // the second has hurt nobody
  assert.equal(next(800), null);
  meet([raiderAs('a')]); // it leaves again
  assert.equal(rooms.EAST.threat.hurt, true);
  meet(pair, hitBy('b'));
  assert.equal(rooms.EAST.threat.hurt, true);
  meet([...pair, { ...raiderAs('c') }], hitBy('c'));
  assert.equal(rooms.EAST.threat, null); // still not more than two
});

test('the mark ends 1,500 ticks after the last hit, and a creep that never hit is never marked', () => {
  world();
  meet([raiderAs('a')], hitBy('a'));
  Game.time += 1000;
  meet([raiderAs('a')], hitBy('a'));
  Game.time += 1499;
  meet([raiderAs('a')]);
  assert.equal(rooms.EAST.threat.hurt, true);
  Game.time += 1;
  meet([raiderAs('a')]);
  assert.equal(rooms.EAST.threat.hurt, false);
  assert.equal(rooms.EAST.hurtBy, undefined);
  meet([raiderAs('new')]);
  assert.equal(rooms.EAST.threat.hurt, false);
});

// The raider Hivemind sends into a neighbor: 400 hits, 10 damage and 12 healing per tick (#138).
const raider = () => foreign('move', 'ranged_attack', 'heal', 'move');

test('a raider that shoots and heals itself gets a small shooter that 650 capacity pays for and that wins', () => {
  world();
  meet([raider()], hitBy('foe'));
  for (const [capacity, moves] of [[550, 2], [650, 3], [800, 3]]) {
    const parts = next(capacity).body;
    assert.equal(parts.filter((p) => p === 'ranged_attack').length, 3, `at ${capacity}`);
    assert.equal(parts.filter((p) => p === 'move').length, moves, `at ${capacity}`);
    assert.equal(parts.at(-1), 'move');
    assert.ok(cost(parts) <= capacity);
    // What wins() asks: it lasts 1.5 times longer than the raider, whose healing comes off its damage.
    assert.ok((parts.length * 100) / 10 >= (1.5 * 400) / (3 * 10 - 12));
  }
  assert.equal(next(500), null); // two MOVE less would leave a third of the pace
});

test('a raider that has hurt nobody is not fought', () => {
  world();
  meet([raider()]);
  // The room stays open and is mined.
  assert.equal(next(800).role, 'remoteMiner');
});

test('an invader that shoots still gets the 800-energy body or nothing', () => {
  world();
  meet([shooter()]);
  for (const capacity of [550, 650, 799]) assert.equal(next(capacity), null);
  assert.equal(cost(next(800).body), 800);
});

// A creep of ours in EAST, or wherever `room` says, with the given working parts left. Destroyed ones stay in the body.
function hurt(role, at, { left, room = 'EAST', fatigue = 0, spawning = false } = {}) {
  const full = { remoteMiner: ['work', 'work', 'work', 'move', 'move'], reserver: ['claim', 'move'], remoteHauler: ['carry', 'move'] }[role];
  const rest = [...left];
  const parts = full.map((type) => {
    const i = rest.indexOf(type);
    if (i >= 0) rest.splice(i, 1);
    return { type, hits: i >= 0 ? 100 : 0 };
  });
  const did = [];
  const creep = add(role, {
    pos: new Pos(at[0], at[1], room), room: { name: room, controller: { pos: new Pos(9, 20, 'EAST') } }, body: parts, fatigue, spawning,
    store: { energy: 0, getFreeCapacity: () => 100 },
    suicide: () => did.push('suicide'), harvest: () => did.push('harvest'), reserveController: () => did.push('reserve'),
    move: () => did.push('step'), moveTo: () => did.push('walk'),
  });
  return { creep, did };
}

// What one hurt creep does in its tick: beside the source or controller, or away from it.
function acts(role, at, opts) {
  world({ seen: 990, scouts: 0, taken: false, sources: { s: plan() }, controller: { ...plan(), x: 9, y: 20 } });
  const { creep, did } = hurt(role, at, opts);
  if (role === 'reserver') delete creep.memory.source;
  Game.getObjectById = () => ({ pos: new Pos(9, 10, 'EAST') });
  const { pilesBeside } = economy;
  economy.pilesBeside = () => [];
  if (role === 'remoteHauler') creep.pos.inRangeTo = () => false;
  creep.pos.findInRange = () => [];
  try {
    remote.act(creep);
  } finally {
    economy.pilesBeside = pilesBeside;
  }
  return did;
}

const WORKS = ['work', 'work', 'work'];

test('a miner without MOVE away from its source ends itself, one beside it goes on, and a tired one does neither', () => {
  assert.deepEqual(acts('remoteMiner', [5, 10], { left: WORKS }), ['suicide']);
  assert.deepEqual(acts('remoteMiner', [8, 10], { left: WORKS }), ['harvest']);
  assert.deepEqual(acts('remoteMiner', [5, 10], { left: [...WORKS, 'move'], fatigue: 8 }), []);
});

test('a miner without WORK ends itself even beside its source, and one with some WORK left goes on', () => {
  assert.deepEqual(acts('remoteMiner', [8, 10], { left: ['move', 'move'] }), ['suicide']);
  assert.deepEqual(acts('remoteMiner', [8, 10], { left: ['work', 'move'] }), ['harvest']);
});

test('a reserver without CLAIM, or without MOVE away from its controller, and a hauler without MOVE end themselves', () => {
  assert.deepEqual(acts('reserver', [8, 20], { left: ['move'] }), ['suicide']);
  assert.deepEqual(acts('reserver', [5, 20], { left: ['claim'] }), ['suicide']);
  assert.deepEqual(acts('reserver', [8, 20], { left: ['claim'] }), ['reserve']);
  assert.deepEqual(acts('remoteHauler', [5, 10], { left: ['carry'] }), ['suicide']);
});

test('a hurt creep at home waits for the tower, and a spawning one is left alone', () => {
  assert.ok(!acts('remoteMiner', [5, 10], { left: [], room: 'HOME' }).includes('suicide'));
  assert.ok(!acts('remoteMiner', [5, 10], { left: [], spawning: true }).includes('suicide'));
});

test('a creep that can no longer work is not counted, so one successor is ordered, and one at home still is', () => {
  const orders = (at, opts) => {
    world();
    hurt('remoteMiner', at, opts);
    return next();
  };
  assert.equal(orders([5, 10], { left: WORKS }).role, 'remoteMiner');
  assert.equal(orders([8, 10], { left: ['move', 'move'] }).role, 'remoteMiner');
  assert.equal(orders([8, 10], { left: WORKS }).role, 'remoteHauler');
  assert.equal(orders([5, 10], { left: WORKS, room: 'HOME' }).role, 'remoteHauler');
  // Its successor, still spawning, is counted: no second one follows.
  add('remoteMiner');
  assert.equal(next().role, 'remoteHauler');
});

// EAST with an invader core in it. Its controller has a known way of 40 steps.
const CORE = { structureType: 'invaderCore', level: 0, pos: { x: 12, y: 22 }, hits: 100000 };
const theirs = (ticksToEnd = 500) => ({ reservation: { username: 'Invader', ticksToEnd } });
function cored({ core = {}, controller = theirs(), over = {}, structures = [] } = {}) {
  world();
  rooms.EAST.controller = { ...plan(), distance: 40 };
  visible({ controller, hostileStructures: [...(core ? [{ ...CORE, ...core }] : []), ...structures], ...over });
  remote.run(home(800, 4));
}
const attacking = (over = {}) => add('attacker', { name: `attacker-${Object.keys(creeps).length}`, body: body(['move', 6], ['attack', 6]), room: { name: 'EAST' }, pos: new Pos(11, 21, 'EAST'), ...over });

test('an attacker is ordered for a level 0 core, also while the reservation is still ours', () => {
  cored();
  const { role, room, body: parts } = next(800);
  assert.deepEqual([role, room], ['attacker', 'EAST']);
  assert.ok(cost(parts) <= 800);
  assert.ok(parts.filter((p) => p === 'attack').length >= 6);
  assert.deepEqual(rooms.EAST.core, { x: 12, y: 22, hits: 100000 });
  cored({ controller: { reservation: { username: 'me', ticksToEnd: 50 } } });
  assert.equal(next(800).role, 'attacker');
});

test('no attacker for a core of level 1 or more, one with a tower, a player\'s reservation, an owned room, or armed creeps', () => {
  const cases = {
    'level 1': { core: { level: 1 } },
    'level 1, reserved by us': { core: { level: 1 }, controller: { reservation: { username: 'me', ticksToEnd: 50 } } },
    'a tower': { structures: [{ structureType: 'tower', pos: { x: 1, y: 1 } }] },
    'a player reserves it': { controller: held(500) },
    'a player owns it': { controller: { owner: { username: 'other' } } },
    'an armed creep': { over: { hostiles: [npc('attack')] } },
    'no core': { core: null },
  };
  for (const [name, options] of Object.entries(cases)) {
    cored(options);
    assert.notEqual(next(800)?.role, 'attacker', name);
    if (name !== 'no core') assert.notEqual(next(800)?.role, 'reserver', name);
  }
  cored();
  delete rooms.EAST.sources.s.distance;
  assert.notEqual(next(800)?.role, 'attacker', 'no way to a source');
  cored();
  assert.notEqual(next(250)?.role, 'attacker', 'a body too small to finish');
});

test('home creeps come before an attacker', () => {
  cored();
  const orders = [];
  const room = { ...home(800, 4), find: (what) => (what === 'spawns' ? [{ spawnCreep: (parts, name, opts) => (orders.push(opts.memory.role), 0) }] : what === 'structures' ? [{ structureType: 'tower', store: { energy: 1000 } }] : []) };
  const original = survey.survey;
  try {
    survey.survey = () => ({ sources: [], harvesters: 0, builders: 0, upgraders: 0, energy: 800, pile: 0 });
    spawning.run(room);
  } finally {
    survey.survey = original;
  }
  assert.deepEqual(orders, ['harvester']);
  assert.equal(remote.nextCreep(remote.survey(room), 800).role, 'attacker');
});

test('no third attacker after two that never arrived, for 5,000 ticks, and the next core starts the count again', () => {
  cored();
  Game.rooms = {};
  for (let i = 0; i < 2; i++) {
    assert.equal(next(800).role, 'attacker');
    remote.ordered('HOME', { role: 'attacker', room: 'EAST' });
  }
  assert.notEqual(next(800)?.role, 'attacker');
  Game.time += 5000;
  rooms.EAST.seen = Game.time;
  assert.equal(next(800).role, 'attacker');
  // One of ours is there: it has arrived.
  visible({ controller: theirs(), hostileStructures: [CORE], creeps: [{ memory: { role: 'attacker' } }] });
  remote.run(home(800, 4));
  assert.equal(rooms.EAST.attackers, 0);
  rooms.EAST.attackers = 2;
  visible({ controller: theirs() });
  remote.run(home(800, 4));
  assert.deepEqual([rooms.EAST.core, rooms.EAST.attackers, rooms.EAST.attackerAt], [undefined, undefined, undefined]);
});

test('two attackers per core, a third only if they die too soon, and one that has finished takes the next core', () => {
  cored();
  const creep = attacking({ ticksToLive: 1000 });
  assert.equal(next(800).role, 'attacker');
  const second = attacking({ ticksToLive: 1000 });
  assert.notEqual(next(800)?.role, 'attacker');
  creep.ticksToLive = second.ticksToLive = 200;
  assert.equal(next(800).role, 'attacker');
  creep.ticksToLive = second.ticksToLive = 1000;
  delete rooms.EAST.core;
  rooms.WEST = { ...rooms.EAST, core: { x: 5, y: 5, hits: 100000 } };
  assert.notEqual(next(800)?.role, 'attacker');
  creep.moveTo = (to) => (creep.went = to.roomName);
  remote.act(creep);
  assert.deepEqual([creep.memory.room, creep.went], ['WEST', 'WEST']);
  delete creeps[second.name];
  // One that would not live long enough stays, and another one is ordered.
  Object.assign(creep, { ticksToLive: 300, went: null });
  creep.memory.room = 'EAST';
  assert.equal(next(800).role, 'attacker');
  remote.act(creep);
  assert.deepEqual([creep.memory.room, creep.went], ['EAST', 'EAST']);
});

test('an attacker walks to the core, hits it, and leaves a room with armed creeps', () => {
  cored();
  const did = [];
  const structure = { ...CORE, id: 'core' };
  const creep = attacking({
    room: { name: 'EAST', find: (what, { filter }) => [structure].filter(filter) },
    attack: (target) => did.push(target.id), moveTo: (to) => did.push(`to ${to.roomName}`),
  });
  remote.act(creep);
  creep.pos = new Pos(30, 30, 'EAST');
  remote.act(creep);
  rooms.EAST.hostile = Game.time;
  remote.act(creep);
  assert.deepEqual(did, ['core', 'to EAST', 'to HOME']);
});

test('no reserver is ordered while a core stands, also to renew, and one comes for what the core has reserved', () => {
  // Ours for a while still, with everything staffed.
  cored({ controller: { reservation: { username: 'me', ticksToEnd: 60 } } });
  attacking();
  attacking();
  add('remoteMiner', { body: body(['work', 5], ['move', 3]) });
  add('remoteHauler', { body: body(['carry', 40], ['move', 40]) });
  assert.equal(next(800), null);
  delete rooms.EAST.core;
  assert.equal(next(800).role, 'reserver');
  // Theirs: none before the core is about to fall.
  cored();
  const pair = [attacking(), attacking()];
  assert.equal(next(800), null);
  rooms.EAST.core.hits = 360 * 47;
  assert.equal(next(800), null);
  rooms.EAST.core.hits = 360 * 46;
  assert.deepEqual([next(800).role, next(800).room], ['reserver', 'EAST']);
  for (const creep of pair) creep.room = { name: 'HOME' };
  assert.equal(next(800), null);
  cored({ core: null });
  assert.equal(next(800).role, 'reserver');
  assert.equal(next(550), null);
  add('reserver');
  assert.equal(next(800), null);
});

test('a reserver takes down what a core has reserved, then reserves the room', () => {
  cored({ core: null });
  rooms.EAST.reservers = 1;
  const did = [];
  const controller = { pos: new Pos(9, 11, 'EAST'), ...theirs() };
  const creep = add('reserver', {
    pos: new Pos(9, 10, 'EAST'), room: { name: 'EAST', controller }, fatigue: 0,
    attackController: () => did.push('attack'), reserveController: () => did.push('reserve'), move: () => did.push('move'), moveTo: () => did.push('move'),
  });
  creep.memory.source = undefined;
  remote.act(creep);
  assert.equal(rooms.EAST.reservers, 0);
  delete controller.reservation;
  rooms.EAST.taken = false;
  remote.act(creep);
  assert.deepEqual(did, ['attack', 'reserve']);
});

test('once the core is gone and its reservation has ended, the room is looked at and mined without a wait', () => {
  cored({ core: null, controller: theirs(120) });
  Game.rooms = {};
  Game.time = 1120;
  assert.notEqual(next(550)?.role, 'scout');
  Game.time = 1121;
  assert.equal(next(550).role, 'scout');
  visible({ controller: {} });
  remote.run(home());
  assert.deepEqual([rooms.EAST.taken, rooms.EAST.invaded], [false, undefined]);
  assert.equal(next(550).role, 'remoteMiner');
});

test('a core renews its reservation, so a last tick of it is not the end', () => {
  cored({ controller: theirs(1) });
  assert.equal(rooms.EAST.taken, true);
  cored({ core: null, controller: theirs(1) });
  assert.equal(rooms.EAST.taken, false);
});

test('a core does not change what the colony thinks of its neighbors', () => {
  const poor = () => {
    rooms.EAST.sources = { s: plan(), t: plan() };
    return remote.poorNeighbors('HOME');
  };
  cored();
  assert.equal(poor(), false);
  cored({ core: null });
  assert.equal(poor(), false);
  cored({ controller: held(500) });
  assert.equal(poor(), true);
});

// Rooms of ours beside HOME, which the tests don't otherwise show.
const own = (...names) => names.forEach((name) => (Game.rooms[name] = { name, controller: { my: true } }));

test('with one room a source gets a hauler also for 1 or 2 missing CARRY', () => {
  world();
  own('HOME');
  add('remoteMiner');
  const hauled = add('remoteHauler');
  for (const by of [1, 2]) {
    hauled.body = body(['carry', 13 - by], ['move', 13 - by]);
    assert.equal(next(5600).body.filter((p) => p === 'carry').length, by);
  }
});

test('with two rooms a source with a hauler gets no second one for 1 or 2 missing CARRY, one without gets one however little it needs', () => {
  world();
  own('HOME', 'YOUNG');
  add('remoteMiner');
  const hauled = add('remoteHauler'); // 14 CARRY is the whole need, with the slack
  const short = (by) => (hauled.body = body(['carry', 14 - by], ['move', 14 - by]));
  for (const by of [1, 2]) {
    short(by);
    assert.equal(next(5600), null);
  }
  short(3);
  assert.equal(next(5600).body.filter((p) => p === 'carry').length, 3);
  delete creeps[Object.keys(creeps)[1]];
  // With the slack 2 tiles need 3 CARRY, 20 tiles 6: nothing is there, so both are served.
  for (const [distance, carry] of [[2, 3], [20, 6]]) {
    rooms.EAST.sources.s.distance = distance;
    assert.equal(next(5600).body.filter((p) => p === 'carry').length, carry);
  }
});

test('with several rooms a hauler leaves a pile lying until it fills it, while a miner adds to it', () => {
  const at = ({ amount = 60, left = 100, miner = true, ours = ['HOME', 'YOUNG'], bucket = 8999, ...over } = {}) => {
    world();
    Game.cpu.bucket = bucket;
    own(...ours);
    const mining = { memory: { role: 'remoteMiner' } };
    const pos = { x: 9, y: 10, findInRange: (what, range, { filter }) => (miner ? [mining].filter(filter) : []) };
    Game.getObjectById = () => ({ id: 's', energy: left, pos });
    return act('remoteHauler', [7, 10, 'EAST'], { piles: [{ amount }], ...over });
  };
  assert.deepEqual(at(), [true]);
  assert.deepEqual(at({ bucket: 9000 }), ['pickup', true]);
  assert.deepEqual(at({ amount: 100 }), ['pickup', 'step 6,10', true]);
  assert.deepEqual(at({ left: 0 }), ['pickup', true]);
  assert.deepEqual(at({ miner: false }), ['pickup', true]);
  assert.deepEqual(at({ ours: ['HOME'] }), ['pickup', true]);
  assert.deepEqual(at({ energy: 50, working: false, ticksToLive: 79 }), ['step 6,10', true]); // too old to wait
});

// HOME, grown and with a busy spawn, mines EAST. YOUNG has a full spawn and nothing to do.
function helping({ level = 2, energy = 550, capacity = 550, bucket = 10000, spawns = [{ spawning: {} }], miner = true } = {}) {
  world();
  Game.cpu.bucket = bucket;
  const grown = { ...home(800, 4), controller: { level: 4, my: true, safeMode: 1000 }, find: (what) => (what === 'spawns' ? spawns : []) };
  const young = { name: 'YOUNG', energyCapacityAvailable: capacity, energyAvailable: energy, controller: { level, my: true }, find: (what) => (what === 'spawns' ? [{}] : []) };
  Object.assign(Game.rooms, { HOME: grown, YOUNG: young });
  if (miner) add('remoteMiner');
  return { grown, young };
}

test('a young home with a full spawn builds a hauler for another home whose spawns are all busy', () => {
  const { young } = helping();
  assert.deepEqual(remote.help(young), {
    role: 'remoteHauler', room: 'EAST', source: 's', home: 'HOME', body: economy.haulerBody(550, 13),
  });
});

test('a young home builds no hauler for what another home holds back behind its neighbors', () => {
  const { young } = helping();
  creeps = {};
  Game.creeps = creeps;
  Memory.remote.HOME.FAR = { seen: 990, scouts: 0, taken: false, via: 'EAST', way: { via: 'EAST', path: [] }, sources: { b: { ...plan(), distance: 90 } } };
  add('remoteMiner', { memory: { role: 'remoteMiner', home: 'HOME', room: 'FAR', source: 'b' } });
  Game.cpu.limit = 20;
  assert.equal(remote.help(young).room, 'FAR');
  Game.cpu.bucket = 4999;
  assert.equal(remote.help(young), null);
});

test('a hauler built for another home is sized as that home would order it, with the slack', () => {
  const { young } = helping({ capacity: 5600, energy: 5600 });
  Memory.remote.HOME.EAST.sources.s.distance = 58;
  // Both homes are ours, so 5 per tick over 66 tiles: 13.6, so 14 CARRY. Without the slack 12.
  const carry = (body) => body.filter((p) => p === 'carry').length;
  assert.equal(carry(remote.help(young).body), 14);
  assert.equal(carry(remote.haulerFor(5600, 58, 5, 0, true)), 14);
});

test('a spawn that is off does not count as free', () => {
  const spawns = [{ spawning: {}, isActive: () => true }, { spawning: null, isActive: () => false }];
  assert.equal(remote.help(helping({ spawns }).young).home, 'HOME');
});

const onSpawn = (id, spawning) => ({ id, spawning, pos: { x: 1, y: 1 }, isActive: () => true });
// A room behind EAST that HOME knows the way to: it mines it.
const BEHIND = { seen: 990, via: 'EAST', taken: false, sources: { b: { distance: 40, made: 1 } } };

test('another spawn than the first orders only while a room behind a neighbor is mined', () => {
  world();
  const [a, b] = [onSpawn('a', {}), onSpawn('b', null)];
  const room = { name: 'HOME', controller: { level: 7 }, find: () => [b, a] };
  assert.deepEqual(remote.orderingSpawns(room), [a]);
  assert.equal(remote.shortOfTime(room), false);
  Memory.remote.HOME.FAR = { ...BEHIND };
  assert.equal(remote.shortOfTime(room), true);
  assert.deepEqual(remote.orderingSpawns(room), [a, b]);
  Memory.remote.HOME.FAR.hostile = true;
  assert.deepEqual(remote.orderingSpawns(room), [a]);
});

test('a spawn that is held back does not count as free', () => {
  const rooms = helping({ spawns: [onSpawn('a', {}), onSpawn('b', null)] });
  rooms.grown.controller.level = 7;
  assert.equal(remote.help(rooms.young).home, 'HOME');
  Memory.remote.HOME.FAR = { ...BEHIND }; // now the second one orders, so the home has a free spawn
  assert.equal(remote.help(rooms.young), null);
});

test('nobody is helped by a grown, unfilled or small home, at a bucket that is not full, or while it has a free spawn', () => {
  for (const over of [
    { level: 4 },
    { energy: 549 },
    { capacity: 250, energy: 250 },
    { bucket: 9999 },
    { spawns: [{ spawning: null }] },
    { spawns: [{ spawning: {}, isActive: () => true }, { spawning: null, isActive: () => true }] },
    { spawns: [] },
    { miner: false },
  ]) {
    const rooms = helping(over);
    Memory.remote.HOME.FAR = { ...BEHIND }; // short of time, so a second spawn that stands may order
    assert.equal(remote.help(rooms.young), null, JSON.stringify(over));
  }
});

test('nobody is helped who is not ours or not growing, and nobody helps who is not growing', () => {
  for (const [why, change] of [
    ['a home we lost', ({ grown }) => (grown.controller.my = false)],
    ['a home we cannot see', () => delete Game.rooms.HOME],
    // Without safe mode or a tower it fortifies.
    ['a home that is not growing', ({ grown }) => delete grown.controller.safeMode],
    ['a helper that is not growing', ({ young }) => (young.controller.level = 3)],
  ]) {
    const both = helping();
    change(both);
    assert.equal(remote.help(both.young), null, why);
  }
  // Level 3 is not the reason: a safe one helps.
  const { young } = helping({ level: 3 });
  young.controller.safeMode = 1000;
  assert.equal(remote.help(young).home, 'HOME');
});

// A creep ordered this tick is in Game.creeps at once, spawning, with its body and memory; spawn.spawning is not set yet.
test('the two homes do not order the same hauler, whichever runs first', () => {
  let rooms = helping();
  add('remoteHauler', { spawning: true, ticksToLive: 1500 });
  assert.equal(remote.help(rooms.young), null);

  rooms = helping();
  Memory.remote.HOME.EAST.sources.s.distance = 20; // 5 CARRY, what one hauler of the young home has
  const order = remote.help(rooms.young);
  add('remoteHauler', { spawning: true, ticksToLive: 1500, body: order.body.map((type) => ({ type, hits: 100 })) });
  assert.equal(remote.nextCreep(remote.survey(rooms.grown), 800), null);
});

test('a raider with a broken weapon keeps the room closed and the count', () => {
  world();
  meet([raider()], hitBy('foe'));
  const healed = next(800).body;
  remote.ordered('HOME', { role: 'fighter', room: 'EAST' });
  const broken = raider();
  broken.body = broken.body.map((p) => (p.type === 'ranged_attack' ? { ...p, hits: 0 } : p));
  broken.getActiveBodyparts = (type) => broken.body.filter((p) => p.type === type && p.hits > 0).length;
  Game.time += 1;
  meet([broken]);
  assert.equal(rooms.EAST.hostile, Game.time);
  assert.equal(rooms.EAST.fighters, 1);
  assert.equal(rooms.EAST.threat.hurt, true);
  assert.deepEqual(next(800).body, healed); // not a smaller one: it counts as it will be once healed
  meet([]);
  assert.equal(rooms.EAST.fighters, undefined);
});

test('a melee raider with a broken ATTACK keeps the count, and one that never hurt us does not count', () => {
  world();
  const claws = { ...foreign('attack', 'heal', 'move'), ticksToLive: 1000 };
  meet([claws], hitBy('foe'));
  rooms.EAST.fighters = 2;
  const broken = { ...claws, body: claws.body.map((p) => (p.type === 'attack' ? { ...p, hits: 0 } : p)), getActiveBodyparts: (t) => Number(t === 'heal' || t === 'move') };
  meet([broken]);
  assert.equal(rooms.EAST.fighters, 2);
  assert.ok(rooms.EAST.threat.melee);
  world();
  meet([broken]);
  assert.equal(rooms.EAST.hostile, undefined);
});

// A raider with these parts broken.
function breakParts(creep, ...types) {
  const broken = { ...creep, body: creep.body.map((p) => (types.includes(p.type) ? { ...p, hits: 0 } : p)) };
  broken.getActiveBodyparts = (type) => broken.body.filter((p) => p.type === type && p.hits > 0).length;
  return broken;
}

test('a fighter that arrives while the weapon is broken goes for that raider', () => {
  world();
  meet([raider()], hitBy('foe'));
  const broken = breakParts(raider(), 'ranged_attack');
  meet([broken]);
  assert.deepEqual(fight('EAST', { hostiles: [broken], weapon: 'ranged_attack' }), ['shoot foe']);
});

test('a raider with its weapon and its HEAL broken keeps no room closed', () => {
  world();
  meet([raider()], hitBy('foe'));
  Game.time += 1;
  meet([breakParts(raider(), 'ranged_attack', 'heal')]);
  assert.equal(rooms.EAST.threat, undefined);
});

test('the mark of a raider ends when it can have no life left', () => {
  world();
  meet([raider()], hitBy('foe'));
  const until = rooms.EAST.hurtBy.foe;
  assert.equal(until, Game.time + CREEP_LIFE_TIME);
  Game.time = until - 1;
  meet([breakParts(raider(), 'ranged_attack')]);
  assert.equal(rooms.EAST.threat.hurt, true);
  Game.time = until;
  meet([breakParts(raider(), 'ranged_attack')]);
  assert.equal(rooms.EAST.threat, undefined);
});

// A second room of ours. With `busy` it mines a room behind one of its neighbors, so its spawn is short of time.
function neighbor({ level = 4, spawns = 1, busy = false } = {}) {
  Game.rooms.SECOND = { name: 'SECOND', controller: { my: true, level }, find: () => new Array(spawns).fill({}) };
  if (busy) Memory.remote.SECOND = { W: { seen: 990, scouts: 0, taken: false, sources: {} }, BEYOND: { seen: 990, scouts: 0, taken: false, via: 'W', sources: {}, reach: 50 } };
  else delete Memory.remote.SECOND;
}
// Whether a level 2 home with two free neighbor sources looks behind EAST, beside what `over` describes.
function youngBeside(over) {
  rings(null);
  rooms.NORTH = north({ sources: two });
  if (over) neighbor(over);
  remote.run(at4(550, 2));
  return 'FAR' in rooms;
}

test('a young home beside a grown one of ours mines behind its neighbors from level 2', () => {
  assert.equal(youngBeside({}), true);
  assert.equal(remote.poorNeighbors('HOME'), false);
  rooms.FAR = farRecord();
  assert.deepEqual([nextAt(550, 2).role, nextAt(550, 2).room], ['remoteMiner', 'FAR']);
});

test('alone, or beside a young one, one without a spawn or one short of time, it waits for level 4', () => {
  for (const over of [null, { level: 3 }, { spawns: 0 }, { busy: true }]) {
    assert.equal(youngBeside(over), false, JSON.stringify(over));
    assert.equal(remote.poorNeighbors('HOME'), false, JSON.stringify(over));
    rooms.FAR = { scouts: 0, via: 'EAST', way: way('EAST') };
    assert.equal(nextAt(550, 3), null, JSON.stringify(over));
    assert.equal(nextAt(550, 4).room, 'FAR', JSON.stringify(over));
  }
});

test('a room opened early stays open through its sources once the grown home is short of time', () => {
  assert.equal(youngBeside({}), true);
  rooms.FAR = farRecord();
  neighbor({ busy: true });
  assert.ok(remote.shortOfTime(Game.rooms.SECOND));
  assert.deepEqual([nextAt(550, 2).role, nextAt(550, 2).room], ['remoteMiner', 'FAR']);
});

test('with three rooms at 20 CPU a young home waits for level 4, with more CPU it does not', () => {
  for (const [limit, early] of [[20, false], [30, true]]) {
    rings(null);
    rooms.NORTH = north({ sources: two });
    Game.cpu.limit = limit;
    Game.rooms.THIRD = { name: 'THIRD', controller: { my: true, level: 3 }, find: () => [] };
    Game.rooms.HOME = { name: 'HOME', controller: { my: true, level: 2 }, find: () => [] };
    neighbor();
    remote.run(at4(550, 2));
    assert.equal('FAR' in rooms, early, String(limit));
  }
});

// Three rooms of ours at 20 CPU. HOME can mine EAST, NORTH as `over` describes it, and FAR behind EAST. Beside the other
// two lies one room each, with the sources given.
function crowd(over, far = farRecord(), others = { a: two.a }) {
  rings(far);
  Game.cpu.limit = 20;
  const exits = Game.map.describeExits;
  Game.map.describeExits = (name) => ({ SECOND: { 1: 'BESIDE' }, THIRD: { 1: 'BESIDE' } })[name] || exits(name);
  for (const name of ['SECOND', 'THIRD']) Memory.remote[name] = { BESIDE: north({ sources: others }) };
  rooms.NORTH = north(over);
  for (const name of ['HOME', 'SECOND', 'THIRD']) Game.rooms[name] = { name, controller: { my: true, level: 4 }, find: () => [] };
}

test('a crowded colony mines behind its neighbors while there is CPU for it, whatever these offer', () => {
  for (const [over, others] of [[{ sources: {} }, two], [{ sources: two }, two], [{ sources: {} }, {}]]) {
    crowd(over, farRecord(), others);
    assert.equal(nextAt().room, 'FAR');
    assert.ok(remote.crowded());
  }
  Game.cpu.bucket = 4999;
  Game.cpu.bucket = 5000;
  assert.equal(nextAt().room, 'FAR');
  Game.cpu.bucket = 4999;
  assert.equal(nextAt(), null);
  Game.cpu.bucket = 9999; // closed until it is full again
  assert.equal(nextAt(), null);
  Game.cpu.bucket = 10000;
  assert.equal(nextAt().room, 'FAR');
  // With two rooms the limit counts by itself.
  crowd({ sources: {} });
  delete Game.rooms.THIRD;
  Game.cpu.bucket = 4999;
  assert.equal(nextAt(), null);
  Game.cpu.bucket = 5000;
  assert.equal(nextAt().room, 'FAR');
});

test('a home that stands at 600 of 650 orders no reserver, and leaves its room to one that can', () => {
  const record = () => ({ seen: 199990, scouts: 0, taken: false, reserved: 200500, controller: { distance: 40, made: 990 }, sources: { s: plan() } });
  world(record(), { time: 200000 }); // past every tick the room was asked at before
  const stuck = { ...home(650, 3), name: 'HOME', energyAvailable: 600, controller: { level: 3, my: true } };
  const other = { ...home(800, 3), name: 'OTHER', energyAvailable: 800, controller: { level: 3, my: true } };
  other.find = stuck.find = (what) => (what === 'spawns' ? [{ spawning: null }] : []);
  Object.assign(Game.rooms, { HOME: stuck, OTHER: other });
  Memory.remote.OTHER = { EAST: { ...record(), sources: { s: { ...plan(), distance: 80 } } } };
  add('remoteHauler');
  const reserved = (room) => remote.survey(room).reservations.map((r) => r.room);
  economy.reachableCapacity(stuck);
  assert.deepEqual([reserved(stuck), reserved(other)], [['EAST'], []]);
  Game.time += 150;
  assert.deepEqual([reserved(stuck), reserved(other)], [[], ['EAST']]);
  delete Memory.remote.OTHER;
  delete Game.rooms.OTHER;
  const abroad = remote.survey(stuck);
  assert.equal(abroad.sources[0].rate, 5); // no reservation of ours counts for it
  assert.notEqual(remote.nextCreep(abroad, economy.reachableCapacity(stuck))?.role, 'reserver');
});

// Our young room EAST beside the grown HOME: a spawn, 550 capacity, and no tower unless `over` gives one.
function young(over = {}, hostiles = [invader()]) {
  world({ seen: 990, scouts: 0, taken: false, sources: { s: plan() } });
  meet(hostiles, { controller: { my: true, owner: { username: 'me' }, level: 2 } });
  const spawn = { spawning: null, pos: new Pos(40, 40, 'EAST') };
  const found = { hostiles, spawns: [spawn], sources: [], creeps: [], structures: [], sites: [], ...over };
  const room = {
    name: 'EAST', energyAvailable: 550, energyCapacityAvailable: 550,
    controller: { my: true, level: 2, pos: new Pos(9, 20, 'EAST'), owner: { username: 'me' } },
    find: (what) => found[what] || [], getEventLog: () => [],
  };
  const grownSpawn = { spawning: null, pos: new Pos(25, 25, 'HOME') };
  const grown = {
    ...home(800, 4), energyAvailable: 800, controller: { my: true, level: 4, safeMode: 5000 },
    find: (what) => (what === 'spawns' ? [grownSpawn] : []),
  };
  Game.rooms = { HOME: grown, EAST: room };
  remote.run(grown);
  return { grown, room };
}
const tower = (energy) => ({ structureType: 'tower', store: { energy } });
const fights = (from) => remote.survey(from).fights.map((f) => f.room);

test('a fighter is ordered for our room with an armed invader and no ready tower, one at a time', () => {
  for (const structures of [[], [tower(0)]]) {
    const { grown } = young({ structures });
    assert.equal(rooms.EAST.taken, true);
    assert.deepEqual(fights(grown), ['EAST']);
    add('fighter');
    assert.deepEqual(fights(grown), []);
  }
});

test('no fighter for our room with a ready tower, for one another player owns, or against creeps that hurt nobody', () => {
  assert.deepEqual(fights(young({ structures: [tower(10)] }).grown), []);
  assert.deepEqual(fights(young({}, [foreign('attack', 'move')]).grown), []);
  const { grown } = young();
  delete Game.rooms.EAST.controller.my;
  assert.deepEqual(fights(grown), []);
});

test('two grown homes send one fighter for our room between them', () => {
  const { grown } = young();
  Memory.remote.WEST = { EAST: structuredClone(rooms.EAST) };
  const second = Game.rooms.WEST = { ...grown, name: 'WEST' };
  assert.deepEqual([fights(grown), fights(second)], [['EAST'], ['EAST']]);
  add('fighter', { memory: { role: 'fighter', home: 'WEST', room: 'EAST' } });
  assert.deepEqual([fights(grown), fights(second)], [[], []]);
});

test('a room of ours behind a neighbor gets its fighter while nothing else is ordered that far', () => {
  const { grown } = young();
  const abroad = remote.survey(grown);
  abroad.far.add('EAST');
  abroad.further = false;
  assert.equal(remote.nextCreep(abroad, 800).role, 'fighter');
  abroad.fights = [{ room: 'EAST', body: abroad.fights[0].body }]; // not ours
  assert.equal(remote.nextCreep(abroad, 800), null);
});

test('survey() goes on without the fighter when the danger to our room cannot be told', (t) => {
  const { grown } = young();
  t.mock.method(console, 'log', () => {});
  t.mock.method(require('situation'), 'danger', () => { throw new Error('boom'); });
  assert.deepEqual(fights(grown), []);
});

test('in fortify a young room orders abroad only beside a grown one whose tower shoots', (t) => {
  const situation = require('situation');
  const { grown, room } = young();
  t.mock.method(situation, 'assess', () => ({ name: 'fortify' }));
  let defense = 'ready';
  t.mock.method(situation, 'danger', () => ({ defense }));
  assert.equal(remote.growing(room), true);
  assert.equal(remote.growing(grown), false); // level 4 stays as it was
  defense = 'empty';
  assert.equal(remote.growing(room), false);
  defense = 'ready';
  delete Game.rooms.HOME;
  assert.equal(remote.growing(room), false); // a lone room
});

test("a player's creep that has hurt nobody leaves a neighbor open, and its first hit closes it and brings the fighter", () => {
  world();
  meet([raiderAs('a')]);
  assert.equal(rooms.EAST.hostile, undefined);
  assert.equal(next(800).role, 'remoteMiner');
  meet([raiderAs('a')], hitBy('a'));
  assert.equal(rooms.EAST.hostile, Game.time);
  assert.equal(next(800).role, 'fighter');
});

test('what an open room kept of a quiet raider goes when it has left', () => {
  world();
  meet([raiderAs('a')]);
  meet([]);
  assert.equal(rooms.EAST.threat, undefined);
  assert.equal(rooms.EAST.hostile, undefined);
});

test('an invader beside a quiet player keeps the neighbor closed, and so does a crowd', () => {
  const quiet = [raiderAs('a'), raiderAs('b'), raiderAs('c')];
  for (const hostiles of [[raiderAs('a'), npc('attack', 'move')], quiet]) {
    world();
    meet(hostiles);
    assert.equal(rooms.EAST.hostile, Game.time);
  }
});

test('a pair of which only one has hurt us keeps the neighbor closed', () => {
  world();
  meet([raiderAs('a'), { ...foreign('move', 'ranged_attack'), id: 'b' }], hitBy('a'));
  assert.equal(rooms.EAST.threat.hurt, false);
  assert.equal(rooms.EAST.hostile, Game.time);
});

test('a quiet raider closes a room of ours and one behind a neighbor, as before', () => {
  world();
  meet([raiderAs('a')], { controller: { my: true, owner: { username: 'me' } } });
  assert.equal(rooms.EAST.hostile, Game.time);
  world({ seen: 990, scouts: 0, taken: false, via: 'NORTH', sources: { s: plan() } });
  meet([raiderAs('a')], { controller: {} }); // without one it is a highway, where nothing is looked at
  assert.equal(rooms.EAST.hostile, Game.time);
});

test('a fighter that stands in an open room leaves a quiet raider alone', () => {
  world();
  const hostiles = [raiderAs('a')];
  meet(hostiles);
  assert.deepEqual(fight('EAST', { hostiles }), ['to EAST']);
  meet(hostiles, hitBy('a'));
  assert.deepEqual(fight('EAST', { hostiles }), ['attack a', 'to a']);
});

test("a slow SHOOTER left from another fight does not stand in for the fast one against a player's shooter", () => {
  world();
  const small = { ...foreign('move', 'ranged_attack', 'ranged_attack', 'heal'), id: 'a' };
  small.body = [...new Array(2).fill({ type: 'move', hits: 100 }), ...small.body];
  meet([small], hitBy('a'));
  const slow = add('fighter', { body: body(['tough', 10], ['move', 5], ['ranged_attack', 3]) });
  const order = next(800);
  assert.equal(order.role, 'fighter');
  assert.ok(!order.body.includes('tough'));
  slow.body = order.body.map((type) => ({ type, hits: 100 }));
  assert.notEqual(next(800)?.role, 'fighter');
});

test('a slow SHOOTER does stand in against an invader, which stands still', () => {
  world();
  meet([npc('move', 'move', 'ranged_attack')]);
  add('fighter', { body: body(['tough', 10], ['move', 5], ['ranged_attack', 3]) });
  assert.notEqual(next(800)?.role, 'fighter');
});

// A grown home west of a young one, which mines a neighbor with a raider that six pairs beat and four don't (#264).
const sixPairs = () => ({ id: 'foe', hurt: true, melee: { hits: 1400, damage: 150, heal: 24 } });
const settlersWay = () => ({ x: 20, y: 20, distance: 50, made: 990, path: [['HOME', '46104710'], ['YOUNG', '001021102010']] });
function lending({ capacity = 550, level = 2, record = {}, way: settlers = settlersWay() } = {}) {
  creeps = {};
  const found = { spawns: [{}] };
  const room = (name, lvl, cap) => ({ name, energyCapacityAvailable: cap, controller: { my: true, level: lvl, safeMode: 100 }, find: (what) => found[what] || [] });
  const far = { seen: 990, scouts: 0, taken: false, sources: { s: plan() }, hostile: 990, threat: sixPairs(), ...record };
  globalThis.Memory = { remote: { HOME: { YOUNG: { seen: 990, scouts: 0, taken: true, claimed: true, sources: {}, controller: settlers } }, YOUNG: { FAR: far } } };
  const exits = { HOME: { 3: 'YOUNG' }, YOUNG: { 3: 'FAR', 7: 'HOME' } };
  globalThis.Game = { time: 1000, creeps, rooms: {}, spawns: { a: { owner: { username: 'me' } } }, map: { describeExits: (name) => exits[name] || {} }, getObjectById: () => null, cpu: { bucket: 10000, limit: 20 } };
  Game.rooms.HOME = room('HOME', 4, 800);
  Game.rooms.YOUNG = room('YOUNG', level, capacity);
  return far;
}
const order = () => remote.nextCreep(remote.survey(Game.rooms.HOME), 800);
const lent = () => add('fighter', { memory: { role: 'fighter', home: 'YOUNG', room: 'FAR' } });

test('a grown home orders the fighter that a young home cannot pay for', () => {
  lending();
  const next = order();
  assert.deepEqual([next.role, next.room, next.home], ['fighter', 'FAR', 'YOUNG']);
  assert.equal(next.body.filter((p) => p === 'attack').length, 6);
});

test('no lent fighter when the young home can pay, one is on its way, two were lost, or nobody was hurt', () => {
  lending({ capacity: 800 });
  assert.equal(order(), null);
  lending();
  lent();
  assert.equal(order(), null);
  for (const record of [{ fighters: 2 }, { threat: { ...sixPairs(), hurt: false } }, { hostile: 700 }, { taken: true }]) {
    lending({ record });
    assert.equal(order(), null, JSON.stringify(record));
  }
  lending({ level: 4 });
  assert.equal(order(), null);
});

test('no lent fighter without a way to the young home, or while it is closed', () => {
  lending({ way: { x: 20, y: 20, made: 990 } });
  assert.equal(order(), null);
  lending();
  Memory.remote.HOME.YOUNG.hostile = 990;
  assert.equal(order(), null);
});

test('the lent fighter is counted in the young home, and two grown homes send one', () => {
  const far = lending();
  const orders = [];
  const spawn = { spawnCreep: (parts, name, { memory }) => (orders.push(memory), add('fighter', { memory, body: body(['attack', 6]) }), 0) };
  const grown = (name) => ({ ...Game.rooms.HOME, name, energyAvailable: 800, find: (what) => (what === 'spawns' ? [spawn] : []) });
  Memory.remote.OTHER = { YOUNG: { ...Memory.remote.HOME.YOUNG } };
  Game.rooms.OTHER = grown('OTHER');
  const original = survey.survey;
  try {
    survey.survey = () => ({ sources: [], harvesters: 1, builders: 9, upgraders: 9, energy: 800, pile: 0 });
    spawning.run(grown('HOME'));
    spawning.run(Game.rooms.OTHER);
  } finally {
    survey.survey = original;
  }
  const fighters = orders.filter((m) => m.role === 'fighter');
  assert.equal(fighters.length, 1);
  assert.deepEqual(fighters[0], { role: 'fighter', working: false, home: 'YOUNG', room: 'FAR', from: 'HOME' });
  assert.equal(far.fighters, 1);
  assert.equal(Memory.remote.HOME.YOUNG.fighters, undefined);
});

test("a lent fighter walks the grown home's way to the young one, and then to the raider", () => {
  lending();
  const did = [];
  const creep = {
    memory: { role: 'fighter', home: 'YOUNG', room: 'FAR', from: 'HOME' }, room: { name: 'HOME', find: () => [] }, fatigue: 0,
    pos: new Pos(46, 10, 'HOME'), body: body(['attack', 1]), getActiveBodyparts: () => 0,
    move: (to) => did.push(`move ${to}`), moveTo: (to) => did.push(`to ${to.roomName}`),
  };
  remote.act(creep);
  assert.deepEqual(did.splice(0), ['move 47,10']);
  Object.assign(creep, { room: { name: 'YOUNG', find: () => [] }, pos: new Pos(20, 10, 'YOUNG') });
  remote.act(creep);
  assert.deepEqual(creep.memory, { role: 'fighter', home: 'YOUNG', room: 'FAR' });
  assert.deepEqual(did, ['to FAR']);
});

test("what is wrong with the young home's record leaves the grown home's own order", () => {
  lending();
  Memory.remote.HOME.SOUTH = { seen: 990, scouts: 0, taken: false, sources: { s: plan() }, hostile: 990, threat: sixPairs() };
  Object.defineProperty(Memory.remote.YOUNG.FAR, 'threat', { get: () => { throw new Error('broken'); } });
  const { log } = console;
  const logged = [];
  console.log = (line) => logged.push(line);
  try {
    assert.deepEqual([order().room, order().home], ['SOUTH', undefined]);
  } finally {
    console.log = log;
  }
  assert.match(logged[0], /broken/);
});

// A creep that vanishes counts as hit (#281). A tick ends with our creeps where they stand, and the next one starts
// without `dead` and with the rooms dark, as totals.js sees it in main.js. `act` happens before the end of the first.
function lose(dead, { act, run = () => remote.run(home()) } = {}) {
  Game.cpu.getUsed = () => 1;
  for (const [name, c] of Object.entries(creeps)) Object.assign(c, { name, id: name, suicide: () => 0, pos: c.pos || { roomName: 'HOME', x: 25, y: 25 } });
  Memory.creeps = Object.fromEntries(Object.entries(creeps).map(([name, c]) => [name, c.memory]));
  totals.begin();
  if (act) act();
  totals.end();
  Game.time++;
  for (const c of dead) delete creeps[c.name ?? Object.keys(creeps).find((name) => creeps[name] === c)];
  Game.rooms = {};
  totals.begin();
  run();
}
const inEast = (role, over = {}) => add(role, { room: { name: 'EAST' }, ...over });
const loneReserver = () => {
  world(claimable());
  staff(13);
  return inEast('reserver');
};

test('one blow on a lone reserver closes the room, marks the raider and no second reserver is ordered', () => {
  for (const type of ['attack', 'ranged_attack']) {
    const reserver = loneReserver();
    remote.ordered('HOME', { role: 'reserver', room: 'EAST' });
    meet([{ ...foreign('move', type, 'move'), id: 'a' }]);
    assert.equal(rooms.EAST.hostile, undefined);
    lose([reserver]);
    assert.equal(rooms.EAST.hostile, Game.time);
    assert.equal(rooms.EAST.threat.hurt, true);
    assert.ok(rooms.EAST.hurtBy.a > Game.time);
    assert.equal(next(800).role, 'fighter');
    add('fighter', { body: next(800).body.map((part) => ({ type: part, hits: 100 })) });
    assert.equal(next(800), null);
  }
});

test('a creep that dies of age, ends itself or walks out closes nothing', () => {
  for (const [ticksToLive, act] of [[1, null], [1400, (c) => totals.suicide(c)], [1400, null]]) {
    const reserver = loneReserver();
    reserver.ticksToLive = ticksToLive;
    meet([raiderAs('a')]);
    const walks = ticksToLive > 1 && !act;
    lose(walks ? [] : [reserver], { act: act && (() => act(reserver)) });
    assert.equal(rooms.EAST.hostile, undefined);
    assert.equal(rooms.EAST.hurtBy, undefined);
  }
});

test('a creep lost in a dark room without an armed creep on record closes nothing', () => {
  const reserver = loneReserver();
  meet([]);
  lose([reserver]);
  assert.equal(rooms.EAST.hostile, undefined);
});

test('of two armed creeps neither is marked, and they keep the room closed for as long as a creep lives', () => {
  const reserver = loneReserver();
  const pair = [{ ...foreign('move', 'ranged_attack'), id: 'a' }, { ...foreign('move', 'ranged_attack'), id: 'b' }];
  meet(pair);
  assert.equal(rooms.EAST.hostile, undefined);
  lose([reserver]);
  const lostAt = Game.time;
  assert.equal(rooms.EAST.hostile, lostAt);
  assert.equal(rooms.EAST.threat.hurt, false);
  assert.equal(rooms.EAST.hurtBy, undefined);
  assert.notEqual(next(800)?.role, 'fighter');
  Game.time += 201; // a scout looks again
  meet(pair);
  assert.equal(rooms.EAST.hostile, Game.time);
  assert.equal(rooms.EAST.hurtBy, undefined);
  Game.time = lostAt + 1500;
  rooms.EAST.sources.s.made = rooms.EAST.controller.made = Game.time; // no route is searched again
  meet(pair);
  assert.equal(rooms.EAST.hostile, undefined);
  assert.equal(rooms.EAST.wary, undefined);
});

test('every home with a record of the room closes it', () => {
  const reserver = loneReserver();
  Memory.remote.OTHER = { EAST: claimable() };
  const both = () => {
    remote.run(home());
    remote.run({ ...home(), name: 'OTHER' });
  };
  visible({ hostiles: [raiderAs('a')] });
  both();
  lose([reserver], { run: both });
  assert.equal(Memory.remote.HOME.EAST.hostile, Game.time);
  assert.equal(Memory.remote.OTHER.EAST.hostile, Game.time);
});

test('a reserver that dies in the neighbor closes it and is no try of the room behind it', () => {
  rings(farRecord({ reservers: 1 }));
  const reserver = inEast('reserver', { memory: { role: 'reserver', home: 'HOME', room: 'FAR' } });
  remote.ordered('HOME', { role: 'reserver', room: 'FAR' });
  visible({ hostiles: [raiderAs('a')] });
  remote.run(at4(800));
  lose([reserver], { run: () => remote.run(at4(800)) });
  assert.equal(rooms.EAST.hostile, Game.time);
  assert.equal(rooms.FAR.reservers, 1);
  assert.ok(!remote.survey(at4(800)).far.has('FAR'));
});

test('after three lost reservers, a look at the empty room allows the next one', () => {
  world(claimable({ reservers: 3, reserverAt: 990, hostile: 700, threat: { id: 'a', hurt: true } }));
  staff(13);
  meet([]);
  assert.equal(rooms.EAST.reservers, 0);
  assert.equal(next(800).role, 'reserver');
});

test('miners in a clear room do not start the three tries again', () => {
  world(claimable({ reservers: 3, reserverAt: 990 }));
  staff(13);
  meet([]);
  assert.equal(rooms.EAST.reservers, 3);
  assert.equal(next(800), null);
});

// A second room of ours: the rules for miners apply only then.
const secondRoom = () => (Game.rooms.HOME = { ...home(800, 4), name: 'HOME', controller: { my: true, level: 4, safeMode: 5000 } }, Game.rooms.OTHER = { ...Game.rooms.HOME, name: 'OTHER' });
const miner = (ticksToLive, work = 5, over = {}) => add('remoteMiner', { ticksToLive, body: body(['work', work], ['move', 3]), ...over });

test('with several rooms the next miner is ordered 40 ticks sooner, and not twice', () => {
  world();
  // 24 ticks to spawn 8 parts and 120 to walk.
  const old = miner(185);
  secondRoom();
  assert.equal(next(800)?.role, 'remoteHauler');
  old.ticksToLive = 184;
  assert.equal(next(800).role, 'remoteMiner');
  miner(undefined);
  assert.notEqual(next(800)?.role, 'remoteMiner');
  delete creeps['remoteMiner-1'];
  delete Game.rooms.OTHER;
  old.ticksToLive = 145;
  assert.equal(next(800).role, 'remoteHauler');
  old.ticksToLive = 144;
  assert.equal(next(800).role, 'remoteMiner');
});

test('the slack is at most 60, and never makes a miner due in the first half of its life', () => {
  assert.equal(remote.replaceAhead(60, 8, 500), 144 + 60);
  assert.equal(remote.replaceAhead(350, 8, 40), 750);
  assert.equal(remote.replaceAhead(400, 8, 40), 824);
});

test('with several rooms a miner for a reserved source holds energy, and has 6 WORK from 950 capacity on', () => {
  const miner = (capacity, reserved = 2000) => {
    world(claimable({ reserved }));
    secondRoom();
    Game.rooms.HOME.energyCapacityAvailable = capacity;
    return remote.nextCreep(remote.survey(Game.rooms.HOME), capacity).body;
  };
  const parts = (body) => ['work', 'move', 'carry'].map((type) => body.filter((p) => p === type).length);
  assert.deepEqual(parts(miner(800)), [5, 3, 3]);
  assert.deepEqual(parts(miner(750)), [5, 3, 2]);
  assert.deepEqual(parts(miner(949)), [5, 3, 5]);
  assert.deepEqual(parts(miner(950)), [6, 3, 4]);
  assert.deepEqual(parts(miner(800, 0)), [3, 2, 8]);
});

test('a miner of 5 WORK is not too small for a reserved source', () => {
  world(claimable({ reserved: 2000 }));
  secondRoom();
  miner(1000);
  assert.equal(next(800).role, 'remoteHauler');
});

test('a miner that is due goes before the haulers of a nearer source, a source without a crew does not', () => {
  world();
  rooms.EAST.sources.far = { ...plan(), distance: 80 };
  secondRoom();
  miner(1000);
  assert.deepEqual([next(800).role, next(800).source], ['remoteHauler', 's']);
  miner(100, 5, { memory: { role: 'remoteMiner', home: 'HOME', room: 'EAST', source: 'far' } });
  assert.deepEqual([next(800).role, next(800).source], ['remoteMiner', 'far']);
  // It has just died, its haulers live.
  delete creeps['remoteMiner-1'];
  add('remoteHauler', { memory: { role: 'remoteHauler', home: 'HOME', room: 'EAST', source: 'far' } });
  assert.deepEqual([next(800).role, next(800).source], ['remoteMiner', 'far']);
});

// The tiles beside the controller at 9,20: those but the first `free` are walls.
const narrow = (free) => {
  const tiles = [[8, 19], [9, 19], [10, 19], [8, 20], [10, 20], [8, 21], [9, 21], [10, 21]];
  for (const [x, y] of tiles.slice(free)) walls.add(`${x},${y}`);
};
// A reservation that is due: 6 ticks to spawn and 70 to walk, so 96 ticks of life are enough for a successor.
function dueAt(free, lives, { ours = ['HOME', 'OTHER'], rival, reserved = 1050 } = {}) {
  world(claimable({ reserved, ...(rival && { rival }) }));
  own(...ours);
  narrow(free);
  staff(28, 5);
  for (const ticksToLive of lives) add('reserver', { ticksToLive });
}

test('with one free tile the next reserver waits until the present one is about to die', () => {
  dueAt(1, [300]);
  assert.equal(next(800), null);
  dueAt(1, [97]);
  assert.equal(next(800), null);
  dueAt(1, [96]);
  assert.equal(next(800).role, 'reserver');
  dueAt(1, []);
  assert.equal(next(800).role, 'reserver');
});

test('with one free tile and a rival on record none is ordered for the reserve either', () => {
  dueAt(1, [300], { rival: 900, reserved: 1500 });
  assert.equal(next(800), null);
  dueAt(2, [300], { rival: 900, reserved: 1500 });
  assert.equal(next(800).role, 'reserver');
});

test('with two free tiles no more reservers than two, and one about to die blocks no successor', () => {
  dueAt(2, [300]);
  assert.equal(next(800).role, 'reserver');
  dueAt(2, [300, 50]);
  assert.equal(next(800).role, 'reserver');
  dueAt(2, [200, 200], { rival: 900 });
  assert.equal(next(800), null);
});

test('one room of ours with a rival on record orders as before at one free tile', () => {
  dueAt(1, [300], { ours: ['HOME'], rival: 900, reserved: 1500 });
  assert.equal(next(800).role, 'reserver');
});

test('a wall seen beside the controller takes a tile until it is gone', () => {
  dueAt(2, [300]);
  const wall = { structureType: 'constructedWall', pos: { x: 9, y: 19 } };
  const see = (structures) => {
    const known = Game.rooms;
    visible({ controller: { reservation: { username: 'me', ticksToEnd: 50 } }, allStructures: structures });
    remote.run({ ...home(), controller: { level: 2 } });
    delete known.EAST;
  };
  see([wall, { structureType: 'road', pos: { x: 8, y: 19 } }]);
  assert.deepEqual(rooms.EAST.blocked, ['9,19']);
  assert.equal(next(800), null);
  see([]);
  assert.equal(rooms.EAST.blocked, undefined);
  assert.equal(next(800).role, 'reserver');
});

test('a rampart beside the controller takes a tile only when it is foreign and not public', () => {
  dueAt(2, [300]);
  const blocked = (over) => {
    visible({ controller: {}, allStructures: [{ structureType: 'rampart', pos: { x: 9, y: 19 }, ...over }] });
    remote.run({ ...home(), controller: { level: 2 } });
    delete Game.rooms.EAST;
    return rooms.EAST.blocked;
  };
  assert.equal(blocked({ my: true, isPublic: false }), undefined);
  assert.equal(blocked({ my: false, isPublic: true }), undefined);
  assert.deepEqual(blocked({ my: false, isPublic: false }), ['9,19']);
});

test('from 1,300 capacity the wait for the next reserver allows for the bigger body', () => {
  // 4 parts take 12 ticks to spawn: 102 ticks of life are enough for a successor, not 96.
  dueAt(1, [103]);
  assert.equal(next(1300), null);
  dueAt(1, [102]);
  assert.equal(next(1300).role, 'reserver');
  dueAt(1, [102]);
  assert.equal(next(800), null);
});

// Three rooms of ours after the brake, and EAST seen with its source and what stands beside it.
function crowdedWorld({ done = { HOME: true }, beside = [], on = true } = {}) {
  world();
  Game.cpu.limit = 20;
  own('HOME', 'TWO', 'THREE');
  Memory.cramped = on ? { on: 1, done } : { since: {} };
  const pos = { x: 9, y: 10, findInRange: (what) => (what === 'allStructures' ? beside : []) };
  Game.getObjectById = () => ({ id: 's', energy: 100, pos });
}

test('the miner places a container once three rooms have grown, and its home has its extensions', () => {
  const placed = (over) => {
    crowdedWorld(over);
    const sites = [];
    remote.act({
      getActiveBodyparts: () => 1, body: [], memory: { role: 'remoteMiner', home: 'HOME', room: 'EAST', source: 's' },
      room: { name: 'EAST', createConstructionSite: (x, y) => sites.push(`${x},${y}`) }, store: { energy: 0, getFreeCapacity: () => 50 },
      pos: { x: 8, y: 10, isNearTo: () => true, findInRange: () => [] }, harvest: () => {}, moveTo: () => {},
    });
    return sites;
  };
  const { extensions } = strategy.of(home());
  const { of } = strategy;
  const row = (usual, crowded) => ({ extensions: usual, poorExtensions: usual, sharedExtensions: usual, sharedPoorExtensions: usual, crowdedExtensions: crowded, crowdedPoorExtensions: crowded });
  strategy.of = () => row(extensions, extensions + 6);
  try {
    assert.deepEqual(placed(), ['8,10']);
    assert.deepEqual(placed({ on: false }), []);
    assert.deepEqual(placed({ done: {} }), []);
    strategy.of = () => row(20, 20);
    assert.deepEqual(placed({ done: {} }), ['8,10']); // planner.js never notes a home with no more to build
  } finally {
    strategy.of = of;
  }
});

test('a route may end on the container of its own source, and on no other', () => {
  world({ seen: 990, scouts: 0, taken: false, sources: { a: { x: 9, y: 10 } } }, { time: 1001 });
  Object.assign(globalThis, { OBSTACLE_OBJECT_TYPES: ['constructedWall'], FIND_CONSTRUCTION_SITES: 'allSites' });
  const found = {
    allStructures: [{ structureType: 'container', pos: { x: 8, y: 10 } }, { structureType: 'container', pos: { x: 30, y: 30 } }],
    allSites: [], sources: [{ id: 'a', pos: { x: 9, y: 10 } }],
  };
  Game.rooms.EAST = { name: 'EAST', find: (what) => found[what] || [], getEventLog: () => [] };
  const blocked = [];
  const { dropSpot } = economy;
  economy.dropSpot = () => new Pos(40, 10, 'HOME');
  const { PathFinder } = globalThis;
  globalThis.PathFinder = {
    CostMatrix: class { set(x, y) { blocked.push(`${x},${y}`); } },
    search: (from, goal, { roomCallback }) => (roomCallback('EAST'), { path: [new Pos(1, 9, 'EAST')], cost: 1, incomplete: false }),
  };
  try {
    remote.run(home());
    assert.deepEqual(blocked, ['30,30']);
  } finally {
    economy.dropSpot = dropSpot;
    globalThis.PathFinder = PathFinder;
  }
});

// A miner beside its source at 8,10, and where it places a site.
function placedBy(home) {
  const sites = [];
  remote.act({
    getActiveBodyparts: () => 1, body: [], memory: { role: 'remoteMiner', home, room: 'EAST', source: 's' },
    room: { name: 'EAST', createConstructionSite: (x, y) => sites.push(`${x},${y}`) }, store: { energy: 0, getFreeCapacity: () => 50 },
    pos: { x: 8, y: 10, isNearTo: () => true, findInRange: () => [] }, harvest: () => {}, moveTo: () => {},
  });
  return sites;
}

test('one home more builds its containers every 2,500 ticks from the brake on, by name', () => {
  crowdedWorld({ done: { HOME: true, TWO: true, THREE: true } });
  Memory.remote.TWO = Memory.remote.THREE = rooms;
  const building = (time) => {
    Game.time = time;
    rooms.EAST.seen = time - 10;
    return ['HOME', 'THREE', 'TWO'].filter((home) => placedBy(home).length > 0);
  };
  assert.deepEqual(building(1), ['HOME']);
  assert.deepEqual(building(2500), ['HOME']);
  assert.deepEqual(building(2501), ['HOME', 'THREE']);
  assert.deepEqual(building(5001), ['HOME', 'THREE', 'TWO']);
});

test('a miner whose home is gone places no container', () => {
  crowdedWorld();
  delete Game.rooms.HOME;
  Memory.remote.HOME = rooms;
  own('FOUR'); // still three rooms of ours
  assert.deepEqual(placedBy('HOME'), []);
});

test('a hauler takes a full load at a container and turns for home, also after the brake', () => {
  world();
  assert.equal(remote.cramped(), false);
  const container = { pos: new Pos(8, 10, 'EAST'), store: { energy: 800 } };
  const miner = { memory: { role: 'remoteMiner' } };
  const pos = Object.assign(new Pos(9, 10, 'EAST'), {
    findInRange: (what, range, { filter = () => true } = {}) => (what === 'allStructures' ? [container] : [miner].filter(filter)),
  });
  Game.getObjectById = () => ({ id: 's', energy: 100, pos });
  const did = [];
  const creep = {
    getActiveBodyparts: fit, memory: { role: 'remoteHauler', home: 'HOME', room: 'EAST', source: 's', working: false },
    pos: new Pos(7, 10, 'EAST'), room: { name: 'EAST' }, fatigue: 0, ticksToLive: 1000,
    store: { energy: 0, getFreeCapacity: () => 400 },
    withdraw: (from) => did.push(from === container ? 'withdraw' : 'withdraw elsewhere'),
    move: (to) => did.push(`step ${to}`),
  };
  const { pilesBeside } = economy;
  economy.pilesBeside = () => [];
  try {
    assert.equal(remote.act(creep), true);
  } finally {
    economy.pilesBeside = pilesBeside;
  }
  assert.deepEqual(did, ['withdraw', 'step 6,10']);
  assert.equal(creep.memory.working, true);
});

test('a crew gets no slack where a container stands at its source, also after the brake', () => {
  const missing = (carry, boxed) => remote.haulerFor(2000, 60, 10, carry, true, boxed);
  assert.ok(missing(economy.carryNeeded(60, 10), false));
  assert.equal(missing(economy.carryNeeded(60, 10), true), null);
  crowdedWorld({ on: false, beside: [{}] });
  assert.equal(remote.survey(home()).sources[0].boxed, true);
  crowdedWorld();
  assert.equal(remote.survey(home()).sources[0].boxed, undefined);
});
