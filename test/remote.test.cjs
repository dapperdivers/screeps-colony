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
}
Object.assign(globalThis, {
  WORK: 'work', CARRY: 'carry', MOVE: 'move', OK: 0, RESOURCE_ENERGY: 'energy',
  FIND_HOSTILE_CREEPS: 'hostiles', FIND_SOURCES: 'sources', FIND_MY_SPAWNS: 'spawns', FIND_DROPPED_RESOURCES: 'dropped',
  RoomPosition: Pos,
});
const economy = require('economy');
const remote = require('remote');
const spawning = require('spawning');

// A home room whose neighbor to the east has one source, 60 steps away.
const plan = () => ({ x: 9, y: 10, distance: 60, made: 990, path: [['HOME', '4610471048104910'], ['EAST', '001001100210031004100510061007100810']] });
let rooms;
let creeps;
function world(record = { seen: 990, scouts: 0, taken: false, sources: { s: plan() } }, { time = 1000, exits = { 3: 'EAST' } } = {}) {
  rooms = record ? { EAST: record } : {};
  creeps = {};
  globalThis.Memory = { remote: { HOME: rooms } };
  globalThis.Game = { time, creeps, rooms: {}, spawns: { a: { owner: { username: 'me' } } }, map: { describeExits: () => exits }, getObjectById: () => null };
}
const home = (capacity = 550) => ({ name: 'HOME', energyCapacityAvailable: capacity });
const body = (...parts) => parts.flatMap(([type, n]) => new Array(n).fill({ type }));
const add = (role, over = {}) => (creeps[`${role}-${Object.keys(creeps).length}`] = {
  memory: { role, home: 'HOME', room: 'EAST', source: 's' }, ticksToLive: 1400,
  body: role === 'remoteMiner' ? body(['work', 3], ['move', 2]) : body(['carry', 13], ['move', 13]), ...over,
});
const next = (capacity = 550) => remote.nextCreep(remote.survey(home()), capacity);
const visible = (over = {}) => {
  const found = { hostiles: [], sources: [{ id: 's', pos: { x: 9, y: 10 } }], ...over };
  Game.rooms.EAST = { name: 'EAST', controller: over.controller, find: (what) => found[what] };
};

test('home creeps come first, and a remote one is ordered only when home wants nothing', () => {
  world();
  const orders = [];
  const spawn = { spawnCreep: (parts, name, opts) => (orders.push(opts.memory), 0) };
  const room = { ...home(), find: () => [spawn] };
  const colony = (carry) => ({
    sources: [{ id: 'h', distance: 20, miners: 1, maxMiners: 3, missingWork: 0, energyPerTick: 4, carry }],
    harvesters: 0, builders: 0, upgraders: 1, upgraderWork: 2, places: 6, level: 2, energy: 550, pile: 0, hasSites: false, towerSite: false,
  });
  const { survey } = economy;
  try {
    economy.survey = () => colony(3);
    spawning.run(room);
    economy.survey = () => colony(4);
    spawning.run(room);
  } finally {
    economy.survey = survey;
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

test('without neighbor rooms, or before 550 capacity, nothing is ordered', () => {
  for (const exits of [{}, null]) {
    world(null, { exits });
    remote.run(home());
    assert.equal(next(), null);
  }
  world(null);
  remote.run(home(500));
  assert.deepEqual(rooms, {});
  world();
  assert.equal(next(500), null);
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

test('a room with a hostile is left alone, then scouted before anyone mines there again', () => {
  world();
  visible({ hostiles: [{}] });
  remote.run(home());
  assert.equal(next(), null);
  Game.rooms = {};
  Game.time = 2000;
  assert.equal(next(), null);
  Game.time = 2001;
  assert.equal(next().role, 'scout');
  rooms.EAST.sources.s.made = 2001;
  visible();
  remote.run(home());
  assert.equal(next().role, 'remoteMiner');
});

test('the miner comes first, then haulers for 5 energy per tick over the round trip', () => {
  world();
  assert.deepEqual(next(), { role: 'remoteMiner', room: 'EAST', source: 's', body: ['work', 'work', 'work', 'move', 'move'] });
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
    memory: { role, home: 'HOME', room: 'EAST', source: 's', working }, pos: new Pos(x, y, room), room: { name: room }, fatigue: 0, ticksToLive,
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
    memory: { role: 'remoteMiner', home: 'HOME', room: 'EAST', source: 's' }, pos: new Pos(3, 10, 'EAST'), room: { name: 'EAST' }, fatigue: 0, store: { energy: 0 },
    move: () => did.push('step'), moveTo: () => did.push('walk'),
  };
  for (let i = 0; i < 5; i++, Game.time++) remote.act(creep);
  assert.deepEqual(did, ['step', 'step', 'step', 'walk', 'walk']);
});
