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
  TERRAIN_MASK_WALL: 1, FIND_STRUCTURES: 'allStructures', FIND_HOSTILE_CREEPS: 'hostiles', FIND_SOURCES: 'sources', FIND_MY_SPAWNS: 'spawns', FIND_HOSTILE_STRUCTURES: 'hostileStructures', STRUCTURE_INVADER_CORE: 'invaderCore', FIND_DROPPED_RESOURCES: 'dropped', FIND_MY_CREEPS: 'creeps',
  FIND_MY_CONSTRUCTION_SITES: 'sites', FIND_MY_STRUCTURES: 'structures', STRUCTURE_TOWER: 'tower', TOWER_ENERGY_COST: 10,
  HARVEST_POWER: 2, ATTACK_POWER: 30, HEAL_POWER: 12, MAX_CREEP_SIZE: 50, CREEP_LIFE_TIME: 1500, CREEP_CLAIM_LIFE_TIME: 600,
  BODYPART_COST: { work: 100, carry: 50, move: 50, claim: 600, attack: 80, ranged_attack: 150, heal: 250, tough: 10 },
  GCL_NOVICE: 3, ERR_FULL: -8, ERR_GCL_NOT_ENOUGH: -15, ERR_BUSY: -4, RoomPosition: Pos,
});
const economy = require('economy');
const survey = require('survey');
const remote = require('remote');
const settle = require('settle');
const spawning = require('spawning');
const claimer = require('role.claimer');
const settler = require('role.settler');

const route = (over) => ({ x: 25, y: 25, distance: 80, made: 990, path: [['HOME', '471048104910'], ['EAST', '001001104910'], ['FAR', '0010011002100310']], ...over });
const sources = (n, distance = 80) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`s${n}${i}`, route({ distance })]));
const seen = (over) => ({ seen: 990, scouts: 0, taken: false, sources: sources(2), controller: route(), ...over });

let rooms;
let creeps;
let orders;
// A room of ours. `spawn` false is one that has none yet.
const owned = (name, { level = 4, capacity = 800, spawn = true, controller = {}, found = {} } = {}) => {
  const structure = { spawnCreep: (body, id, { memory }) => (orders.push({ body, ...memory }), 0) };
  const lists = { spawns: spawn ? [structure] : [], structures: [{ structureType: 'tower', store: { energy: 1000 } }], ...found };
  return (Game.rooms[name] = {
    name, energyCapacityAvailable: capacity, energyAvailable: capacity, controller: { level, my: true, owner: { username: 'me' }, ...controller },
    find: (what, opts = {}) => (lists[what] || []).filter(opts.filter || (() => true)),
  });
};
// Home at level 4. Its neighbor to the east has one source, and FAR behind it two.
function world(over = {}) {
  rooms = { EAST: seen({ sources: sources(1, 40), controller: route({ distance: 40 }) }), FAR: seen({ via: 'EAST' }), ...over };
  creeps = {};
  orders = [];
  globalThis.Memory = { remote: { HOME: rooms } };
  globalThis.Game = { time: 1000, creeps, rooms: {}, gcl: { level: 2 }, spawns: { a: { owner: { username: 'me' } } }, cpu: { bucket: 10000 }, getObjectById: () => null, map: { describeExits: () => ({}), getRoomTerrain: () => ({ get: () => 0 }) } };
  return owned('HOME');
}
const add = (role, over = {}, memory = {}) => (creeps[`${role}-${Object.keys(creeps).length}`] = { memory: { role, ...memory }, ticksToLive: 1400, body: [], ...over });
const wish = (room = Game.rooms.HOME) => (settle.run(room), settle.nextCreep(room));

test('a claimer goes to the nearest room with two sources', () => {
  world({ OTHER: seen({ controller: route({ distance: 81 }) }) });
  assert.deepEqual(wish(), { role: 'claimer', room: 'FAR', body: ['claim', 'move'] });
  rooms.OTHER.controller.distance = 79;
  assert.equal(wish().room, 'OTHER');
});

test('no claimer is ordered when any one condition fails', () => {
  const cases = {
    'global level 1': () => (Game.gcl.level = 1),
    'as many rooms as the global level allows': () => owned('SECOND'),
    'home below level 4': () => owned('HOME', { level: 3 }),
    'home without a spawn': () => owned('HOME', { spawn: false }),
    'posture is not grow': () => owned('HOME', { found: { structures: [] } }),
    'bucket below 5,000': () => { Game.cpu.bucket = 4999; owned('HOME'); }, // its facts are kept for the tick
    'too little capacity': () => owned('HOME', { capacity: 600 }),
    'one is on its way': () => add('claimer'),
    'one source': () => { rooms.FAR.sources = sources(1); rooms.EAST.sources = {}; }, // and none would stay
    'no controller': () => delete rooms.FAR.controller,
    'no route': () => delete rooms.FAR.controller.distance,
    'taken': () => (rooms.FAR.taken = true),
    'an invader core in it': () => (rooms.FAR.core = { x: 1, y: 1, hits: 100000 }),
    'reserved by the invaders': () => Object.assign(rooms.FAR, { taken: true, claimed: false, invaded: true }),
    'hostile': () => (rooms.FAR.hostile = 990),
    'the way is closed': () => (rooms.EAST.hostile = 990),
    'a room nobody has seen yet': () => (rooms.NEW = { scouts: 1 }),
  };
  for (const [name, spoil] of Object.entries(cases)) {
    world();
    assert.equal(wish().role, 'claimer');
    spoil();
    assert.equal(wish(), null, name);
  }
  world({ NEW: { scouts: 3 } });
  assert.equal(wish().role, 'claimer'); // no scout ever got there
});

test('a room behind a closed neighbor, where no scout is sent, does not hold up the claim', () => {
  for (const closed of [{ taken: true }, { hostile: 990 }]) {
    world({ WEST: seen(closed), BEYOND: { scouts: 0, via: 'WEST' } });
    assert.equal(wish()?.room, 'FAR', JSON.stringify(closed));
  }
  // Through an open neighbor a scout still gets there.
  world({ WEST: seen({ sources: sources(1) }), BEYOND: { scouts: 0, via: 'WEST' } });
  assert.equal(wish(), null);
});

// Two neighbors with one source each.
const single = (distance) => seen({ sources: sources(1, distance), controller: route({ distance }) });
const singles = (over) => world({ EAST: single(40), WEST: single(50), FAR: undefined, ...over });
const without = (over) => { singles(over); if (!over?.FAR) delete rooms.FAR; return Game.rooms.HOME; };

test('a room with two sources goes before a nearer one with one', () => {
  world({ WEST: single(20) });
  assert.equal(wish().room, 'FAR');
});

test('a room with one source is claimed, the nearest first, while another free neighbor keeps a source', () => {
  without();
  assert.equal(wish().room, 'EAST');
  rooms.WEST.controller.distance = 30;
  assert.equal(wish().room, 'WEST');
  const none = {
    'the other has none': () => (rooms.WEST.sources = {}),
    'the other is not seen': () => (rooms.WEST = { scouts: 3 }),
    'the other is taken': () => (rooms.WEST.taken = true),
    'the other is closed': () => (rooms.WEST.hostile = 990),
    'the other is ours': () => { owned('WEST'); Game.gcl.level = 3; },
    'the other is behind a neighbor': () => (rooms.WEST.via = 'EAST'),
    'nobody can reach its source': () => delete Object.values(rooms.WEST.sources)[0].distance,
  };
  for (const [name, spoil] of Object.entries(none)) {
    without();
    rooms.EAST.controller.distance = 30;
    spoil();
    assert.notEqual(wish()?.room, 'EAST', name); // the nearest, but nothing would stay
  }
});

test('no room with one source is claimed while one with two is only out of reach for now', () => {
  const waits = {
    'invaders in it': () => (rooms.FAR.hostile = 990),
    'invaders in the neighbor on the way': () => (rooms.EAST.hostile = 990),
    'its way not searched yet': () => (rooms.FAR.controller = { x: 25, y: 25 }),
    'an invader core in it, and nobody\'s reservation': () => (rooms.FAR.core = { x: 1, y: 1, hits: 100000 }),
    'an invader core in it, reserved by the invaders': () => Object.assign(rooms.FAR, { taken: true, claimed: false, invaded: true, core: { x: 1, y: 1, hits: 100000 } }),
    'reserved by the invaders, the core dead': () => Object.assign(rooms.FAR, { taken: true, claimed: false, invaded: true }),
  };
  const goes = {
    'taken': () => (rooms.FAR.taken = true),
    'a stronghold, with its core': () => Object.assign(rooms.FAR, { taken: true, claimed: true, core: { x: 1, y: 1, hits: 100000 } }),
    'without a way': () => delete rooms.FAR.controller.distance,
    'without a controller': () => delete rooms.FAR.controller,
    'given up': () => Object.assign(rooms.FAR, { claimers: 3, claimerAt: Game.time }),
    'behind another player': () => Object.assign(rooms.NORTH, { taken: true, claimed: true }),
  };
  for (const [cases, claims] of [[waits, false], [goes, true]]) {
    for (const [name, spoil] of Object.entries(cases)) {
      // NORTH is the way to FAR, so that EAST and WEST stay as they are.
      singles({ NORTH: seen({ sources: {}, controller: undefined }), FAR: seen({ via: 'NORTH' }) });
      if (name === 'invaders in the neighbor on the way') rooms.NORTH.hostile = 990;
      else spoil();
      assert.equal(wish()?.room, claims ? 'EAST' : undefined, name);
    }
  }
});

test('a neighbor on the way that the invaders reserved lets the claimer through, one with hostiles does not', () => {
  const reserved = { taken: true, claimed: false, invaded: true };
  singles({ NORTH: seen({ sources: {}, controller: undefined, ...reserved }), FAR: seen({ via: 'NORTH' }) });
  assert.equal(wish().room, 'FAR');
  rooms.NORTH.hostile = 990;
  assert.equal(wish(), null);
});

const coreHeld = () => singles({ FAR: seen({ core: { x: 1, y: 1, hits: 100000 } }) });
// What is worked out about home is kept for a tick, so each look is a new one.
const at5000 = (time) => { Game.time = time; return wish(owned('HOME'))?.room; };

test('a room that a core holds is waited for, but not for more than 5,000 ticks in a row', () => {
  coreHeld();
  assert.equal(at5000(1000), undefined);
  assert.equal(at5000(5999), undefined);
  assert.equal(at5000(6000), 'EAST');
  // Free again, and taken by a core again: the count starts again.
  const { core } = rooms.FAR;
  delete rooms.FAR.core;
  assert.equal(at5000(6001), 'FAR');
  rooms.FAR.core = core;
  assert.equal(at5000(7000), undefined);
  assert.equal(at5000(11999), undefined);
  assert.equal(at5000(12000), 'EAST');
});

test('every room that is waited for is marked, and the next global level waits afresh', () => {
  coreHeld();
  rooms.NORTH = seen({ core: { x: 1, y: 1, hits: 100000 } });
  assert.equal(at5000(1000), undefined);
  assert.deepEqual([rooms.FAR.waitedFrom, rooms.NORTH.waitedFrom], [1000, 1000]);
  Game.gcl.level = 1;
  at5000(2000);
  assert.deepEqual([rooms.FAR.waitedFrom, rooms.NORTH.waitedFrom], [undefined, undefined]);
  Game.gcl.level = 2;
  assert.equal(at5000(9000), undefined);
});

test('after three lost claimers a room is left alone for 5,000 ticks', () => {
  world();
  for (let i = 0; i < 3; i++) {
    assert.equal(wish().room, 'FAR');
    settle.ordered('HOME', wish());
  }
  assert.equal(wish(), null);
  Game.time += 5000;
  assert.equal(wish().room, 'FAR');
});

// Two or three rooms of ours, global level 4, and the status the game gives every room.
const inArea = (status, ours = 3) => {
  world();
  owned('SECOND');
  if (ours === 3) owned('THIRD');
  Game.gcl.level = 4;
  Game.cpu.limit = 30;
  Game.map.getRoomStatus = typeof status === 'function' ? status : () => ({ status });
};

test('in a novice area no fourth room is claimed, elsewhere it is', () => {
  inArea('novice');
  assert.equal(wish(), null);
  for (const status of ['normal', 'respawn', undefined, () => { throw new Error('no data'); }]) {
    inArea(status);
    assert.equal(wish()?.room, 'FAR', String(status));
  }
  inArea('novice', 2); // the third is still claimed
  assert.equal(wish().room, 'FAR');
});

test('the claim goes ahead once the area opens', () => {
  inArea('novice');
  assert.equal(wish(), null);
  Game.map.getRoomStatus = () => ({ status: 'normal' });
  Game.time += 10;
  assert.equal(wish().room, 'FAR');
});

const walker = (role, room, at, over = {}, memory = {}) => {
  const did = [];
  const creep = add(role, {
    pos: new Pos(...at, room), room: Game.rooms[room] || { name: room }, fatigue: 0, store: { energy: 0 },
    move: (way) => did.push(['move', way]), moveTo: () => did.push(['moveTo']), suicide: () => did.push(['suicide']), claimController: () => did.push(['claim']), ...over,
  }, { home: 'HOME', room: 'FAR', ...memory });
  return { creep, did };
};

test('a refused claimer ends itself and its room rests, any other answer changes nothing', () => {
  const claim = (result) => {
    world();
    Game.rooms.FAR = { name: 'FAR', controller: { pos: new Pos(25, 25, 'FAR') } };
    const { creep, did } = walker('claimer', 'FAR', [24, 25], { claimController: () => result });
    claimer.run(creep);
    delete Game.creeps[Object.keys(Game.creeps)[0]];
    delete Game.rooms.FAR;
    return did;
  };
  for (const result of [ERR_FULL, ERR_GCL_NOT_ENOUGH]) {
    assert.deepEqual(claim(result), [['suicide']]);
    assert.deepEqual([rooms.FAR.claimers, rooms.FAR.claimerAt], [3, Game.time]);
    assert.equal(wish(), null);
    Game.time += 4999;
    assert.equal(wish(), null);
    Game.time += 1;
    assert.equal(wish().room, 'FAR');
  }
  for (const result of [OK, ERR_BUSY]) {
    assert.deepEqual(claim(result), []);
    assert.equal(rooms.FAR.claimers, undefined);
  }
});

test('a claimer follows the route, claims, and is gone once the room is ours or somebody else\'s', () => {
  world();
  const onWay = walker('claimer', 'HOME', [47, 10]);
  claimer.run(onWay.creep);
  assert.deepEqual(onWay.did, [['move', '48,10']]);
  const run = (controller) => {
    Game.rooms.FAR = { name: 'FAR', controller: { pos: new Pos(25, 25, 'FAR'), ...controller } };
    const { creep, did } = walker('claimer', 'FAR', [24, 25]);
    claimer.run(creep);
    return did;
  };
  assert.deepEqual(run({}), [['claim']]);
  assert.deepEqual(run({ my: true, owner: { username: 'me' } }), [['suicide']]);
  assert.deepEqual(run({ owner: { username: 'other' } }), [['suicide']]);
  rooms.FAR.hostile = 990;
  const back = walker('claimer', 'HOME', [48, 10]);
  claimer.run(back.creep);
  assert.deepEqual(back.did, [['move', '47,10']]);
});

test('a room that another player takes in the meantime is given up', () => {
  world();
  settle.ordered('HOME', wish());
  rooms.FAR.taken = true;
  assert.equal(wish(), null);
});

// FAR is ours and has no spawn yet.
function claimed(over) {
  world();
  settle.ordered('HOME', wish());
  rooms.FAR.taken = true;
  Memory.homes = { FAR: { yard: { x: 20, y: 20 } } };
  const at = (id, steps) => ({ id, pos: { findPathTo: () => new Array(steps) } });
  return owned('FAR', { level: 1, capacity: 0, spawn: false, found: { sources: [at('far', 30), at('near', 10)] }, ...over });
}

const parts = (body, type) => body.filter((p) => p === type).length;
const join = (next, over) => add('settler', { body: next.body.map((type) => ({ type, hits: 100 })), ...over }, { settles: 'FAR', as: next.as, ...(next.source && { source: next.source }) });

test('each source gets a miner, haulers for its distance and a builder, nearest to the site first', () => {
  claimed();
  const crew = [];
  for (let next = wish(); next && crew.length < 20; next = wish()) {
    assert.deepEqual([next.role, next.room, next.settles], ['settler', 'FAR', 'FAR']);
    crew.push(next);
    join(next);
  }
  assert.equal(wish(), null);
  assert.deepEqual([...new Set(crew.map((c) => c.source).filter(Boolean))], ['near', 'far']);
  for (const [id, steps] of [['near', 10], ['far', 30]]) {
    const of = (as) => crew.filter((c) => c.source === id && c.as === as);
    assert.equal(of('miner').length, 1);
    assert.equal(parts(of('miner')[0].body, 'work'), 5);
    const carry = of('hauler').reduce((n, c) => n + parts(c.body, 'carry'), 0);
    assert.ok(carry >= economy.carryNeeded(steps, 10), `${id}: ${carry} CARRY`);
  }
  const builders = crew.filter((c) => c.as === 'builder');
  assert.ok(builders.length >= 2);
  for (const { body } of crew) assert.ok(body.reduce((n, p) => n + BODYPART_COST[p], 0) <= 800);
  // Counted in whichever role they have by now, and replaced before they die.
  const [first] = Object.values(creeps);
  Object.assign(first.memory, { role: 'miner' });
  assert.equal(wish(), null);
  first.ticksToLive = 180;
  assert.equal(wish().as, 'miner');
  assert.equal(wish().source, 'near');
});

test('home\'s miners in the claimed room are counted, and what home can\'t pay for is not ordered', () => {
  claimed();
  add('remoteMiner', {}, { source: 'near' });
  assert.equal(wish().as, 'hauler');
  owned('HOME', { capacity: 600 });
  assert.equal(wish().as, 'hauler');
  delete creeps['remoteMiner-0'];
  assert.equal(wish(), null);
});

test('a third room is claimed once every room of ours is at level 4 with a spawn, and at 20 CPU no fourth while the big crews are off', () => {
  for (const limit of [20, 30]) {
    world();
    Game.gcl.level = 5;
    Game.cpu.limit = limit;
    assert.equal(wish().role, 'claimer'); // the second room is claimed as before
    rooms.FAR.waitedFrom = 900;
    owned('SECOND', { level: 3 });
    assert.equal(wish(), null);
    assert.equal(rooms.FAR.waitedFrom, undefined);
    owned('SECOND', { spawn: false }); // it rebuilds first
    assert.equal(wish(), null);
    owned('SECOND');
    assert.equal(wish().role, 'claimer');
    owned('THIRD');
    assert.equal(wish()?.role, limit > 20 ? 'claimer' : undefined);
  }
  owned('THIRD', { level: 3 });
  assert.equal(wish(), null);
});

// Three grown homes at 20 CPU with the big crews on, and all their extensions.
function grownThree() {
  world();
  Game.gcl.level = 8;
  Game.cpu.limit = 20;
  owned('SECOND');
  owned('THIRD');
  Memory.cramped = { on: 1, done: { HOME: true, SECOND: true, THIRD: true } };
}

test('at 20 CPU a fourth room is claimed once the big crews are on and every home has its extensions for them', () => {
  const none = {
    'the big crews off': () => (Memory.cramped = { since: {} }),
    'nothing known of them': () => delete Memory.cramped,
    'a home still building': () => delete Memory.cramped.done.THIRD,
    'no home done': () => delete Memory.cramped.done,
    'a home below level 4': () => owned('THIRD', { level: 3 }),
    'a home without a spawn': () => owned('THIRD', { spawn: false }),
    'the global level': () => (Game.gcl.level = 3),
  };
  for (const [name, spoil] of Object.entries(none)) {
    grownThree();
    assert.equal(wish().room, 'FAR');
    spoil();
    assert.equal(wish(), null, name);
  }
  // A home whose level gives no more for them has nothing to build (level 7).
  grownThree();
  delete Memory.cramped.done.THIRD;
  owned('THIRD', { level: 7 });
  assert.equal(wish().room, 'FAR');
});

test('at 20 CPU the fourth room needs two sources, the third one and any with more CPU do not', () => {
  const only = (names, limit) => {
    singles();
    delete rooms.FAR;
    Object.assign(Game, { gcl: { level: 8 }, cpu: { bucket: 10000, limit } });
    for (const name of names) owned(name);
    Memory.cramped = { on: 1, done: { HOME: true, SECOND: true, THIRD: true } };
    return wish()?.room;
  };
  assert.equal(only(['SECOND'], 20), 'EAST');
  assert.equal(only(['SECOND', 'THIRD'], 20), undefined);
  assert.equal(only(['SECOND', 'THIRD'], 30), 'EAST');
});

test('at 20 CPU no fifth room is claimed, with more CPU it is', () => {
  grownThree();
  owned('FOURTH');
  Memory.cramped.done.FOURTH = true;
  assert.equal(wish(), null);
  Game.cpu.limit = 30;
  assert.equal(wish().room, 'FAR');
});

test('a claimed fourth room gets its settlers though no fourth would be claimed any more', () => {
  claimed();
  Game.gcl.level = 8;
  Game.cpu.limit = 20;
  owned('SECOND');
  owned('THIRD');
  assert.equal(remote.complete(), true);
  assert.equal(wish().role, 'settler');
  assert.equal(wish().room, 'FAR');
});

test('a third room that is ours already gets its settlers at 20 CPU', () => {
  claimed();
  owned('SECOND', { level: 2 });
  Game.cpu.limit = 20;
  assert.equal(wish().role, 'settler');
});

test('no settlers without bucket, past hostiles, or once the spawn stands', () => {
  claimed();
  Game.cpu.bucket = 4999;
  owned('HOME'); // its facts are kept for the tick
  assert.equal(wish(), null);
  Game.cpu.bucket = 10000;
  owned('HOME');
  assert.equal(wish().role, 'settler');
  rooms.EAST.hostile = 990;
  assert.equal(wish(), null);
  delete rooms.EAST.hostile;
  owned('FAR', { level: 1 });
  assert.equal(wish(), null);
});

test('a settler takes its role in the new room once it is off the exit', () => {
  claimed();
  const { creep, did } = walker('settler', 'FAR', [1, 10], {}, { settles: 'FAR', as: 'hauler', source: 'near' });
  settler.run(creep);
  assert.equal(creep.memory.role, 'settler');
  assert.deepEqual(did, [['move', '2,10']]);
  creep.pos = new Pos(2, 10, 'FAR');
  settler.run(creep);
  assert.deepEqual(creep.memory, { role: 'hauler', settles: 'FAR', source: 'near' });
});

test('a settler whose room is lost turns around: a builder works at home, the others are of no use there', () => {
  for (const as of ['builder', 'miner']) {
    world();
    const { creep, did } = walker('settler', 'EAST', [1, 10], {}, { settles: 'FAR', as });
    settler.run(creep);
    assert.deepEqual(did, [['move', '0,10']]);
    Object.assign(creep, { room: Game.rooms.HOME, pos: new Pos(40, 10, 'HOME') });
    settler.run(creep);
    if (as === 'builder') assert.deepEqual(creep.memory, { role: 'builder' });
    else assert.deepEqual(did[1], ['suicide']);
  }
});

test('a claimed room is no longer in home\'s remote orders, and the way through it stays open', () => {
  world();
  rooms.EAST.sources = {}; // only FAR has sources
  const home = Game.rooms.HOME;
  assert.equal(remote.nextCreep(remote.survey(home), 800).room, 'FAR');
  rooms.FAR.taken = true;
  owned('FAR', { level: 1, spawn: false });
  assert.deepEqual(remote.survey(home).sources, []);
  assert.deepEqual(remote.survey(home).reservations.filter((r) => r.room === 'FAR'), []);
  world();
  rooms.EAST.taken = true;
  assert.ok(remote.closed(rooms, rooms.FAR));
  owned('EAST', { level: 1, spawn: false });
  assert.ok(!remote.closed(rooms, rooms.FAR));
  rooms.EAST.hostile = 990;
  assert.ok(remote.closed(rooms, rooms.FAR));
});

test('home\'s miners and haulers in a claimed room become the new room\'s own', () => {
  claimed();
  for (const [role, becomes] of [['remoteMiner', 'miner'], ['remoteHauler', 'hauler']]) {
    const { creep } = walker(role, 'FAR', [2, 10], {}, { source: 's20' });
    assert.equal(remote.act(creep), true);
    assert.deepEqual(creep.memory, { role: becomes, source: 's20' });
  }
  // A loaded one brings its load home first.
  const { creep, did } = walker('remoteHauler', 'EAST', [1, 10], { store: { energy: 50 } }, { source: 's20', working: true });
  remote.act(creep);
  assert.equal(creep.memory.role, 'remoteHauler');
  assert.deepEqual(did, [['move', '0,10']]);
});

// The homes that mine FAR, over `mine` tiles from HOME and `theirs` from NEXT. With `behind`, HOME also mines BACK,
// another room behind its neighbor.
const staffing = () => ['HOME', 'NEXT'].filter((name) => remote.survey(Game.rooms[name]).sources.some((s) => s.room === 'FAR'));
const staffedBy = (mine, theirs, over, level = 4, behind = true) => {
  world({ EAST: seen({ sources: {}, controller: undefined }), FAR: seen({ sources: { s: route({ distance: mine }) } }) });
  if (behind) rooms.BACK = seen({ via: 'EAST' });
  owned('HOME', { level });
  owned('NEXT', { level: 2, capacity: 550, ...over });
  Memory.remote.NEXT = { FAR: seen({ sources: { s: route({ distance: theirs }) } }) };
  return staffing();
};

test('a room two grown or two young homes could mine is staffed by the one with the shorter route', () => {
  for (const [over, level] of [[{ level: 4, capacity: 800 }, 4], [{ level: 5, capacity: 800 }, 4], [{ level: 2 }, 3], [{ level: 3 }, 2]]) {
    assert.deepEqual(staffedBy(50, 60, over, level), ['HOME']);
    assert.deepEqual(staffedBy(60, 50, over, level), ['NEXT']);
    assert.deepEqual(staffedBy(50, 50, over, level), ['HOME']); // the lower name
  }
  // A route that is searched again later doesn't move the room.
  assert.deepEqual(staffedBy(50, 60, { level: 4 }), ['HOME']);
  rooms.FAR.sources.s.distance = 65;
  assert.deepEqual(staffing(), ['HOME']);
});

test('a grown home gives a young one the rooms over which that has a route up to 25 tiles longer', () => {
  assert.deepEqual(staffedBy(50, 74), ['NEXT']);
  assert.deepEqual(staffedBy(50, 75), ['HOME']); // as long: the lower name
  assert.deepEqual(staffedBy(50, 76), ['HOME']);
  // Until the young home knows its way and can mine abroad, the grown one keeps the room.
  assert.deepEqual(staffedBy(60, undefined), ['HOME']);
  assert.ok(staffedBy(60, 50, { spawn: false }).includes('HOME'));
  assert.ok(staffedBy(60, 50, { level: 1 }).includes('HOME'));
});

test('a grown home with no other room behind its neighbors gives none away', () => {
  assert.deepEqual(staffedBy(50, 60, {}, 4, false), ['HOME']);
  // A neighbor is not behind one, and neither is a room behind a closed neighbor.
  rooms.EAST.sources = sources(2);
  assert.deepEqual(staffing(), ['HOME']);
  rooms.BACK = seen({ via: 'EAST' });
  rooms.EAST.hostile = 990;
  assert.deepEqual(staffing(), ['HOME']);
  // With one it does, and the room stays given when that one is lost.
  delete rooms.EAST.hostile;
  assert.deepEqual(staffing(), ['NEXT']);
  delete rooms.BACK;
  assert.deepEqual(staffing(), ['NEXT']);
});

test('a room given to a young home comes back once, at level 4', () => {
  assert.deepEqual(staffedBy(50, 60), ['NEXT']);
  owned('NEXT', { level: 3, capacity: 800 });
  assert.deepEqual(staffing(), ['NEXT']);
  for (let i = 0; i < 20; i++) {
    Game.time++;
    owned('NEXT', { level: 4, capacity: 800 });
    assert.deepEqual(staffing(), ['HOME']);
  }
});

test('a young home that stops growing or loses its spawn gives the room back, and does not flap', () => {
  const at = (time, over) => {
    Game.time = time;
    owned('HOME', home);
    owned('NEXT', { level: 3, capacity: 550, ...over });
    return staffing();
  };
  const bare = { found: { structures: [] } }; // no tower: it fortifies
  let home = {};
  // Beside a grown home whose tower shoots, a fortifying one goes on growing (#252).
  assert.deepEqual(staffedBy(50, 60), ['NEXT']);
  assert.deepEqual(at(1001, bare), ['NEXT']);
  home = bare;
  assert.deepEqual(staffedBy(50, 60), ['NEXT']);
  assert.deepEqual(at(1001, bare), ['HOME']);
  // A tower that is ready only now and then keeps the posture.
  for (let time = 1002; time < 1040; time++) assert.deepEqual(at(time, time % 4 ? {} : bare), ['HOME']);
  assert.deepEqual(at(1050), ['NEXT']);
  assert.ok(at(1051, { spawn: false }).includes('HOME'));
});

test('a room given to a young home is defended and reserved by the other one until the young one can', () => {
  const work = (over) => {
    staffedBy(50, 60, over);
    return ['HOME', 'NEXT'].map((name) => {
      const { reservations, sources: mined } = remote.survey(Game.rooms[name]);
      return [mined.map((s) => s.room).filter((n) => n === 'FAR'), reservations.filter((r) => r.room === 'FAR').map((r) => [r.room, r.given])];
    });
  };
  assert.deepEqual(work({ capacity: 550 }), [[[], [['FAR', true]]], [['FAR'], []]]);
  assert.deepEqual(work({ level: 3, capacity: 650 }), [[[], []], [['FAR'], [['FAR', false]]]]);
  assert.deepEqual(work({ level: 4, capacity: 800 }), [[['FAR'], [['FAR', false]]], [[], []]]);
  // An invader in it.
  const fighting = (over) => {
    staffedBy(50, 60, over);
    for (const home of ['HOME', 'NEXT']) Object.assign(Memory.remote[home].FAR, { hostile: 990, threat: { hurt: true, melee: { hits: 100, damage: 30, heal: 0 } } });
    return ['HOME', 'NEXT'].filter((name) => remote.survey(Game.rooms[name]).fights.length > 0);
  };
  assert.deepEqual(fighting({ capacity: 550 }), ['HOME']);
  assert.deepEqual(fighting({ level: 3, capacity: 800 }), ['NEXT']);
});

test('a rival does not make two homes build a reserve in a room that is reserved', () => {
  const reservers = (miner, over) => {
    staffedBy(50, 60, over);
    creeps.miner = { memory: { role: 'remoteMiner', home: miner, room: 'FAR', source: 's' }, body: Array(5).fill({ type: 'work' }), ticksToLive: 1400, room: { name: miner }, getActiveBodyparts: () => 5 };
    creeps.hauler = { memory: { role: 'remoteHauler', home: miner, room: 'FAR', source: 's' }, body: Array(20).fill({ type: 'carry' }), ticksToLive: 1400, room: { name: miner }, getActiveBodyparts: () => 20 };
    for (const home of ['HOME', 'NEXT']) Object.assign(Memory.remote[home].FAR, { reserved: Game.time + 1000, rival: 900 });
    return ['HOME', 'NEXT'].filter((name) => {
      const next = remote.nextCreep(remote.survey(Game.rooms[name]), Game.rooms[name].energyCapacityAvailable);
      return next?.role === 'reserver' && next.room === 'FAR';
    });
  };
  // HOME mines and holds it until NEXT can afford a reserver.
  assert.deepEqual(reservers('HOME', { capacity: 550 }), ['HOME']);
  assert.deepEqual(reservers('NEXT', { level: 3, capacity: 650 }), ['NEXT']);
});

test('home starts the reservation of a room it gave away, and keeps the room while it is reserved', () => {
  assert.deepEqual(staffedBy(50, 60), ['NEXT']);
  delete rooms.BACK; // given stays given: HOME has nothing else to order for here
  const wants = () => remote.nextCreep(remote.survey(Game.rooms.HOME), 800);
  assert.deepEqual([wants()?.role, wants()?.room], ['reserver', 'FAR']);
  add('reserver', { body: [{ type: 'claim' }], ticksToLive: 600, room: { name: 'HOME' } }, { home: 'HOME', room: 'FAR' });
  assert.equal(wants(), null);
  creeps = Game.creeps = {};
  rooms.FAR.reserved = 4000;
  assert.deepEqual(staffing(), ['HOME']);
  assert.deepEqual([wants()?.role, wants()?.room], ['remoteMiner', 'FAR']);
  add('remoteMiner', { body: Array(5).fill({ type: 'work' }), room: { name: 'HOME' }, getActiveBodyparts: () => 5 }, { home: 'HOME', room: 'FAR', source: 's' });
  add('remoteHauler', { body: Array(25).fill({ type: 'carry' }), room: { name: 'HOME' }, getActiveBodyparts: () => 25 }, { home: 'HOME', room: 'FAR', source: 's' });
  assert.equal(wants(), null);
  rooms.FAR.reserved = 1100;
  assert.equal(wants()?.role, 'reserver');
  rooms.FAR.reserved = 900; // lapsed: the young home's again
  assert.deepEqual(staffing(), ['NEXT']);
});

test('a reserved room stays with the grown home until the young one can afford a reserver', () => {
  const both = ['HOME', 'NEXT'];
  for (const [mine, theirs] of [[50, 60], [60, 50]]) {
    for (const [capacity, level, home] of [[300, 2, 'HOME'], [550, 2, 'HOME'], [650, 3, 'NEXT'], [800, 3, 'NEXT']]) {
      staffedBy(mine, theirs, { capacity, level });
      for (const name of both) Memory.remote[name].FAR.reserved = Game.time + 1000;
      const keepers = both.filter((name) => remote.survey(Game.rooms[name]).reservations.some((r) => r.room === 'FAR'));
      assert.deepEqual([staffing(), keepers], [[home], [home]], `routes ${mine} and ${theirs}, capacity ${capacity}`);
    }
  }
});

test('a room of the other home is still scouted after hostiles, since the way to others may cross it', () => {
  world();
  delete rooms.FAR;
  owned('NEXT', { level: 2, capacity: 550 });
  Memory.remote.NEXT = { EAST: seen({ sources: sources(1, 20) }) };
  rooms.EAST.hostile = 700;
  const { scout, fights, sources: mined } = remote.survey(Game.rooms.HOME);
  assert.deepEqual([scout, fights, mined], [['EAST'], [], []]);
});

test('home orders its own creeps first, and its harvester with 200 energy and no creeps, while a room waits for settlers', () => {
  claimed();
  const original = survey.survey;
  const colony = (over) => ({
    sources: [{ id: 'h', distance: 20, miners: 1, maxMiners: 3, missingWork: 0, energyPerTick: 4, carry: 4, ...over }],
    harvesters: 0, builders: 0, upgraders: 1, upgraderWork: 2, places: 6, energy: 200, pile: 0, hasSites: false, towerSite: false,
  });
  const order = (over) => {
    survey.survey = () => colony(over);
    settle.run(Game.rooms.HOME);
    spawning.run(Game.rooms.HOME);
    return orders.pop();
  };
  try {
    assert.equal(order({ miners: 0, energyPerTick: 0, carry: 0 }).role, 'harvester');
    assert.equal(order({ carry: 2 }).role, 'hauler');
    assert.deepEqual(order({}), { body: order({}).body, role: 'settler', working: false, source: 'near', home: 'HOME', room: 'FAR', settles: 'FAR', as: 'miner' });
    // A wish from another tick, because settle.js failed in this one, orders nothing.
    Game.time++;
    survey.survey = () => colony({});
    spawning.run(Game.rooms.HOME);
    assert.notEqual((orders.pop() || {}).role, 'settler');
  } finally {
    survey.survey = original;
  }
});

const at = (id, steps) => ({ id, pos: { findPathTo: () => new Array(steps) } });
// FAR had its spawn and has lost it since.
function lost(level = 1, found = {}) {
  claimed();
  owned('FAR', { level });
  assert.equal(wish(), null);
  assert.equal(rooms.FAR.settling, undefined);
  return owned('FAR', { level, capacity: 0, spawn: false, found: { sources: [at('far', 30), at('near', 10)], ...found } });
}

test('a room of ours that lost its spawn is settled again, a young one at once, counting who is still there', () => {
  lost();
  assert.equal(wish().as, 'miner');
  assert.equal(rooms.FAR.settling, true);
  // Its own miner, haulers and a builder that lived through it, without \`settles\`, are not ordered again.
  const room = { name: 'FAR' };
  add('miner', { room }, { source: 'near' });
  add('hauler', { room, body: new Array(10).fill({ type: 'carry' }) }, { source: 'near' });
  add('builder', { room });
  owned('FAR', { level: 1, spawn: false, found: { sources: [at('far', 30), at('near', 10)], creeps: Object.values(creeps) } });
  assert.deepEqual([wish().as, wish().source], ['miner', 'far']);
});

test('a young room is settled again while some of its own creeps still live, but not without a known way', () => {
  claimed();
  owned('FAR', { level: 3 });
  assert.equal(wish(), null);
  const found = { creeps: [{ memory: { role: 'upgrader' } }], sources: [at('far', 30), at('near', 10)] };
  owned('FAR', { level: 3, capacity: 0, spawn: false, found });
  const { distance } = rooms.FAR.controller;
  delete rooms.FAR.controller.distance;
  assert.equal(wish(), null);
  assert.equal(rooms.FAR.settling, true);
  rooms.FAR.controller.distance = distance;
  assert.equal(wish().role, 'settler');
});

test('from level 4 on a room is settled again only when no creep of it is there or on the way', () => {
  const stays = {
    'one of its own in it': () => owned('FAR', { spawn: false, found: { creeps: [{ memory: {} }] } }),
    'one of its own abroad': () => add('remoteHauler', {}, { home: 'FAR' }),
    'a settler on the way': () => add('settler', {}, { home: 'HOME', settles: 'FAR' }),
  };
  for (const [name, stay] of Object.entries(stays)) {
    lost(4);
    stay();
    wish();
    assert.equal(rooms.FAR.settling, undefined, name);
  }
  // Another home's creep only passes through.
  lost(4, { creeps: [{ memory: { home: 'HOME' } }] });
  assert.equal(wish().role, 'settler');
  // Once set it stays until a spawn stands.
  add('settler', {}, { settles: 'FAR' });
  wish();
  assert.equal(rooms.FAR.settling, true);
});

test('a home that lost its spawn and still has creeps gets no settlers', () => {
  world();
  owned('FAR', { spawn: false, found: { creeps: [{ memory: {} }], sources: [at('far', 30)] } });
  rooms.FAR.taken = true;
  assert.equal(settle.run(Game.rooms.HOME), undefined);
  assert.equal(settle.nextCreep(Game.rooms.HOME), null);
});

test('no settlers for a room that is lost again while hostiles are in it or on the way', () => {
  for (const name of ['FAR', 'EAST']) {
    lost();
    rooms[name].hostile = 990;
    assert.equal(wish(), null, name);
  }
});

test('after three crews without a spawn a room is left alone until 5,000 ticks after the last began', () => {
  lost();
  const order = () => settle.ordered('HOME', wish());
  for (let crew = 1; crew <= 3; crew++) {
    order();
    Game.time += 1499;
    order(); // the same crew
    assert.equal(rooms.FAR.crews, crew);
    Game.time += 1;
    owned('HOME');
  }
  const last = rooms.FAR.crewAt;
  assert.equal(wish(), null);
  Game.time = last + 4999;
  owned('HOME');
  assert.equal(wish(), null);
  Game.time++;
  owned('HOME');
  order();
  assert.equal(rooms.FAR.crews, 1);
  // A spawn starts the count over.
  owned('FAR', { level: 1 });
  wish();
  assert.deepEqual([rooms.FAR.crews, rooms.FAR.crewAt, rooms.FAR.settling], [undefined, undefined, undefined]);
});

test('a room that rests does not hold up another one', () => {
  lost();
  Object.assign(rooms.FAR, { settling: true, crews: 3, crewAt: Game.time - 1500 });
  Game.gcl.level = 4;
  rooms.NEXT = seen({ taken: true });
  owned('NEXT', { level: 1, spawn: false, found: { sources: [at('n', 10)] } });
  Memory.homes.NEXT = { yard: { x: 20, y: 20 } };
  assert.equal(wish().room, 'NEXT');
});

test('the second room searches the way to the first one, which lost its spawn, and then sends settlers there', () => {
  world();
  Game.time = 1001;
  Game.map.describeExits = (name) => (name === 'FAR' ? { 7: 'HOME' } : { 3: 'FAR' });
  let searches = 0;
  globalThis.PathFinder = {
    CostMatrix: class { set() {} },
    search: (from, { pos }) => (searches++, { path: [new Pos(1, 1, from.roomName), new Pos(2, 2, pos.roomName)], cost: 2, incomplete: false }),
  };
  const second = owned('FAR');
  const spawn = { pos: new Pos(25, 25, 'FAR') };
  const find = second.find;
  second.find = (what, opts) => (what === 'spawns' ? [spawn] : find(what, opts));
  const home = (spawn) => {
    owned('HOME', { level: 1, capacity: 0, spawn, found: { sources: [at('h', 10)] } }).controller.pos = new Pos(30, 30, 'HOME');
  };
  Memory.homes = { HOME: { yard: { x: 20, y: 20 } } };
  Memory.remote = { FAR: {} };
  const record = () => Memory.remote.FAR.HOME;
  // Not while its spawn stands, nor while hostiles are there.
  home(true);
  remote.run(second);
  home(false);
  record().hostile = Game.time;
  remote.run(second);
  assert.equal(searches, 0);
  delete record().hostile;
  remote.run(second);
  assert.equal(searches, 1);
  assert.ok(record().controller.distance > 0 && record().controller.path);
  assert.equal(wish(second).room, 'HOME');
  // Known now: not searched again.
  Game.time += 1001;
  remote.run(second);
  assert.equal(searches, 1);
});

test('the home that keeps a given room also clears its cores and takes it back from the invaders', () => {
  const work = (capacity, over, what) => {
    staffedBy(50, 60, { capacity });
    for (const home of ['HOME', 'NEXT']) Object.assign(Memory.remote[home].FAR, over);
    return ['HOME', 'NEXT'].filter((name) => remote.survey(Game.rooms[name])[what].length > 0);
  };
  const cored = { core: { x: 5, y: 5, hits: 100000 } };
  assert.deepEqual(work(550, cored, 'cores'), ['HOME']);
  assert.deepEqual(work(800, cored, 'cores'), ['NEXT']);
  const invaders = { taken: true, claimed: false, invaded: true, until: 1010 };
  assert.deepEqual(work(550, invaders, 'retake'), ['HOME']);
});

test('of two young homes, one of them not growing, the shorter route decides', () => {
  assert.deepEqual(staffedBy(50, 60, { level: 2 }, 3), ['HOME']);
  owned('HOME', { level: 3, found: { structures: [] } }); // no tower: it fortifies
  Game.time = 2000;
  assert.deepEqual(staffing(), ['HOME']);
});

test('where no claim was allowed it is asked again after ten ticks, but a room to settle is found in every tick', (t) => {
  t.mock.method(require('economy'), 'dropSpot', () => ({ x: 25, y: 25 }));
  world();
  Game.gcl.level = 1;
  assert.equal(wish(), null);
  Game.gcl.level = 2;
  Game.time += 9;
  assert.equal(wish(), null);
  Game.time++;
  assert.equal(wish().role, 'claimer');

  Game.gcl.level = 1;
  Game.time++;
  assert.equal(wish(), null);
  Game.time++;
  rooms.FAR.settling = true;
  owned('FAR', { level: 1, capacity: 0, spawn: false, found: { sources: [at('far', 30), at('near', 10)] } });
  assert.equal(wish().role, 'settler');
});
