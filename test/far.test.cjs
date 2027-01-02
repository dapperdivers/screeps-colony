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
  findClosestByRange() { return new Pos(0, this.y, this.roomName); } // the exit to the west
}
Object.assign(globalThis, {
  WORK: 'work', CARRY: 'carry', MOVE: 'move', CLAIM: 'claim', OK: 0, RESOURCE_ENERGY: 'energy', ATTACK: 'attack', RANGED_ATTACK: 'ranged_attack', HEAL: 'heal', TOUGH: 'tough',
  FIND_HOSTILE_CREEPS: 'hostiles', FIND_SOURCES: 'sources', FIND_MINERALS: 'minerals', FIND_STRUCTURES: 'allStructures', FIND_CREEPS: 'all', FIND_MY_SPAWNS: 'spawns',
  FIND_HOSTILE_STRUCTURES: 'hostileStructures', STRUCTURE_KEEPER_LAIR: 'keeperLair', STRUCTURE_INVADER_CORE: 'invaderCore', FIND_DROPPED_RESOURCES: 'dropped', FIND_MY_CREEPS: 'creeps',
  FIND_MY_CONSTRUCTION_SITES: 'sites', FIND_CONSTRUCTION_SITES: 'allSites', FIND_MY_STRUCTURES: 'structures', STRUCTURE_TOWER: 'tower', TOWER_ENERGY_COST: 10, OBSTACLE_OBJECT_TYPES: ['constructedWall'],
  HARVEST_POWER: 2, ATTACK_POWER: 30, HEAL_POWER: 12, MAX_CREEP_SIZE: 50, CREEP_LIFE_TIME: 1500, CREEP_CLAIM_LIFE_TIME: 600, TERRAIN_MASK_SWAMP: 2,
  BODYPART_COST: { work: 100, carry: 50, move: 50, claim: 600, attack: 80, ranged_attack: 150, heal: 250, tough: 10 },
  GCL_NOVICE: 3, ERR_FULL: -8, ERR_GCL_NOT_ENOUGH: -15, RoomPosition: Pos,
});

const HOME = 'E1N1';
const r = (n) => `E${1 + n}N1`;
const SRC = path.join(__dirname, '..', 'src');
let settle;
let claimer;
let settler;
let scouting;
// What a global reset does: every module starts anew.
function reset() {
  for (const file of Object.keys(require.cache)) if (file.startsWith(SRC)) delete require.cache[file];
  [settle, claimer, settler, scouting] = ['settle', 'role.claimer', 'role.settler', 'scouting'].map((name) => require(name));
}

function owned(name, { level = 4, capacity = 800, spawn = true, towers = true } = {}) {
  const spawns = spawn ? [{ pos: new Pos(25, 25, name), isActive: () => true }] : [];
  const lists = { spawns, structures: towers ? [{ structureType: 'tower', store: { energy: 1000 } }] : [], sources: [{ id: `${name}a`, pos: { findPathTo: () => new Array(10) } }] };
  return (Game.rooms[name] = {
    name, energyCapacityAvailable: capacity, energyAvailable: capacity, controller: { level, my: true, owner: { username: 'me' }, pos: new Pos(25, 25, name) },
    find: (what, opts = {}) => (lists[what] || []).filter(opts.filter || (() => true)),
  });
}
const foreign = (name, controller = {}, lists = {}) => ({ name, controller: { pos: new Pos(25, 25, name), ...controller }, find: (what) => lists[what] || [] });
const route = (distance) => ({ x: 25, y: 25, distance, made: 990, path: [] });
const nearby = (id, over) => ({ seen: 990, scouts: 0, taken: false, sources: { [id]: route(40) }, controller: route(40), ...over });
const scouted = (over) => ({ seen: 990, steps: 3, sources: 2, controller: true, x: 25, y: 25, made: 990, way: ['old'], distance: 80, ...over });

// Rooms in a row, HOME in the middle: r(1), r(2) and r(-1) are known to home, the others only to the scouting.
// Each room on a way is 50 tiles of plains. r(`last`) is the end of the row, and `wide` another number of tiles.
let searches;
function world(over = {}, { capacity = 800, last = 4, wide = 50 } = {}) {
  reset();
  searches = 0;
  const row = ['W4N1', 'W3N1', 'W2N1', 'W1N1', 'E0N1', HOME, ...[1, 2, 3, 4, 5, 6, 7].slice(0, last).map(r)];
  const exits = (name) => Object.assign({}, ...[-1, 1].map((d) => row[row.indexOf(name) + d]).filter(Boolean).map((n, k) => ({ [k]: n })));
  globalThis.Game = {
    time: 1001, creeps: {}, rooms: {}, gcl: { level: 2 }, spawns: { a: { owner: { username: 'me' } } }, cpu: { bucket: 10000, limit: 20 }, getObjectById: () => null,
    map: { describeExits: exits, getRoomLinearDistance: (a, b) => Math.abs(row.indexOf(a) - row.indexOf(b)), getRoomTerrain: () => ({ get: () => 0 }) },
  };
  globalThis.Memory = {
    homes: { [r(3)]: { yard: { x: 20, y: 20 } } },
    remote: { [HOME]: { [r(1)]: nearby('one'), E0N1: nearby('two', { controller: route(50) }) } },
    scouting: Object.assign({ [r(1)]: scouted({ sources: 1 }), [r(2)]: scouted({ sources: 0 }), [r(3)]: scouted(), E0N1: scouted({ sources: 1 }), W1N1: { seen: 990, owner: 'other', sources: 1, controller: true, made: 990 } }, over),
  };
  globalThis.PathFinder = {
    CostMatrix: class { set() {} },
    search(from, goals, opts) {
      searches++;
      const all = [].concat(goals).map((goal) => {
        const [a, b] = [row.indexOf(from.roomName), row.indexOf(goal.pos.roomName)];
        const tiles = [];
        for (let i = a; ; i += Math.sign(b - a)) {
          if (opts.roomCallback(row[i]) === false) return { path: tiles, incomplete: true };
          for (let x = 0; x < wide; x++) tiles.push(new Pos(x, 25, row[i]));
          if (i === b) return { path: tiles, incomplete: false };
        }
      });
      return all.filter((w) => !w.incomplete).sort((a, b) => a.path.length - b.path.length)[0] || all[0];
    },
  };
  // Both rooms nearby have their miners.
  for (const source of ['one', 'two']) add('remoteMiner', { home: HOME, source });
  return owned(HOME, { capacity });
}
const add = (role, memory = {}, over = {}) => {
  const did = [];
  const name = `${role}-${Object.keys(Game.creeps).length}`;
  const act = (what) => (arg) => did.push(arg === undefined ? what : `${what} ${typeof arg === 'string' ? arg : ''}`.trim());
  Game.creeps[name] = { name, memory: { role, ...memory }, ticksToLive: 1400, body: [], fatigue: 0, store: {}, move: act('move'), moveTo: act('moveTo'), suicide: act('suicide'), claimController: act('claim'), did, ...over };
  return Game.creeps[name];
};
const at = (name, x = 25, y = 25) => ({ pos: new Pos(x, y, name), room: Game.rooms[name] || foreign(name) });
const wish = (home = HOME) => (settle.run(Game.rooms[home]), settle.nextCreep(Game.rooms[home]));
const next = (ticks = 1) => { Game.time += ticks; for (const name in Game.rooms) if (Game.rooms[name].controller.my) owned(name, { level: Game.rooms[name].controller.level, spawn: Game.rooms[name].find('spawns').length > 0 }); };
const order = () => { const it = wish(); settle.ordered(HOME, it); return it; };

test('a far room with two sources goes before a room nearby with one', () => {
  world();
  const first = wish();
  assert.deepEqual([first.role, first.room, first.body], ['claimer', r(3), ['claim', 'move']]);
  settle.ordered(HOME, first);
  const record = Memory.settle.rooms[r(3)];
  assert.deepEqual(record.way, [HOME, r(1), r(2), r(3)]);
  assert.deepEqual([record.home, record.claimers, record.ticks], [HOME, 1, 400]);
  assert.deepEqual(Memory.settle.choice, { room: r(3), at: 1001, sources: 2, fresh: 2, waited: 0, unseen: 1, seen: 5 });
  assert.equal(Memory.remote[HOME][r(3)], undefined); // or remote.js would mine it
});

test('a room nearby with two sources is claimed at once and before a far one, mined or not', () => {
  world();
  Memory.remote[HOME][r(1)] = nearby('one', { sources: { a: route(40), b: route(40) } });
  assert.equal(wish().room, r(1));
  add('remoteMiner', { source: 'a' });
  add('remoteMiner', { source: 'b' });
  delete Memory.scouting[r(3)]; // nor does it wait for the explorer
  assert.equal(wish().room, r(1));
});

test('without a record of the scouting the choice is the one of before, and nothing is kept', () => {
  world();
  delete Memory.scouting;
  assert.deepEqual(wish(), { role: 'claimer', room: r(1), body: ['claim', 'move'] });
  assert.equal(Memory.settle, undefined);
});

test('a room of another player, reserved, closed or behind another player is not chosen', () => {
  const spoil = {
    'owned': () => (Memory.scouting[r(3)].owner = 'other'),
    'reserved': () => (Memory.scouting[r(3)].reserved = 'other'),
    'keepers': () => (Memory.scouting[r(3)].keeper = true),
    'a core': () => (Memory.scouting[r(3)].core = true),
    'armed': () => (Memory.scouting[r(3)].armed = true),
    'one source': () => (Memory.scouting[r(3)].sources = 1),
    'no controller': () => (Memory.scouting[r(3)].controller = false),
    'no way': () => delete Memory.scouting[r(3)].way,
    'an owner on the way': () => (Memory.scouting[r(2)].owner = 'other'),
    'keepers on the way': () => (Memory.scouting[r(2)].keeper = true),
  };
  for (const [name, change] of Object.entries(spoil)) {
    world({ [r(4)]: { seen: 990, sources: 0, controller: true, made: 990 } });
    change();
    Memory.scouting[r(3)].seen = Game.time; // a fresh look: nothing to wait for
    assert.equal(wish()?.room, r(1), name);
  }
});

// The way to r(3) is 200 tiles: the settlers' miner takes 2 ticks for each and 7 more for each of swamp.
test('a far room is taken while the slowest settler walks 800 ticks at most, so the claimer keeps one MOVE', () => {
  for (const [tiles, walk, room] of [[7, 799, r(3)], [8, 806, r(1)]]) {
    world({ [r(4)]: { seen: 990, sources: 0, controller: true, made: 990 } });
    Game.map.getRoomTerrain = (name) => ({ get: (x) => (name === r(1) || (name === r(2) && x < tiles) ? 2 : 0) });
    const next = wish();
    assert.equal(Memory.settle.rooms[r(3)].ticks, walk);
    assert.deepEqual([next.room, next.body], [room, ['claim', 'move']]);
  }
});

test('a claimer that dies on the way counts, and after three the next best room is tried', () => {
  world({ [r(4)]: scouted({ steps: 4 }) });
  assert.equal(wish(), null); // one way is searched per tick
  next();
  for (let i = 0; i < 3; i++) {
    assert.equal(order().room, r(3));
    next();
  }
  assert.equal(Memory.settle.rooms[r(3)].claimers, 3);
  assert.equal(order().room, r(4));
  next(5000);
  assert.equal(wish().room, r(3));
});

test('while one claimer lives no other is sent, and one sees a new owner or reservation and leaves the room', () => {
  for (const change of [{ owner: { username: 'other' } }, { reservation: { username: 'other' } }]) {
    world({ [r(4)]: { seen: 990, sources: 0, controller: true, made: 990 } });
    order();
    const creep = add('claimer', { home: HOME, room: r(3) }, at(r(3)));
    assert.equal(wish(), null);
    creep.room = foreign(r(3), change);
    claimer.run(creep);
    assert.deepEqual(creep.did, ['suicide']);
    delete Game.creeps[creep.name];
    next();
    scouting.look(creep.room);
    assert.equal(wish().room, r(1));
  }
});

test('the claimer walks a way of its own and claims', () => {
  world();
  order();
  next();
  const creep = add('claimer', { home: HOME, room: r(3) }, at(HOME, 0, 25));
  claimer.run(creep);
  assert.equal(creep.did.length, 1);
  assert.match(creep.did[0], /^move /);
  Object.assign(creep, at(r(3), 24, 25), { did: [] });
  creep.claimController = () => creep.did.push('claim');
  claimer.run(creep);
  assert.deepEqual(creep.did, ['claim']);
});

test('a far room whose claim the game refuses rests, and the next best is tried', () => {
  world({ [r(4)]: scouted({ steps: 4 }) });
  wish();
  next();
  order();
  next();
  const creep = add('claimer', { home: HOME, room: r(3) }, at(r(3), 24, 25));
  creep.claimController = () => ERR_FULL;
  claimer.run(creep);
  assert.deepEqual(creep.did, ['suicide']);
  assert.deepEqual([Memory.settle.rooms[r(3)].claimers, Memory.settle.rooms[r(3)].claimerAt], [3, Game.time]);
  delete Game.creeps[creep.name];
  delete Game.rooms[r(3)];
  next();
  assert.equal(wish().room, r(4));
});

test('the settlers find their way after the scouting record of the room is gone, and after a global reset', () => {
  world();
  order();
  delete Memory.scouting[r(3)]; // as scouting.run() does once the room is ours
  owned(r(3), { level: 1, spawn: false });
  next();
  settle.run(Game.rooms[r(3)]);
  assert.equal(Memory.settle.rooms[r(3)].claimers, 0);
  const crew = wish();
  assert.deepEqual([crew.role, crew.room, crew.as], ['settler', r(3), 'miner']);
  settle.ordered(HOME, crew);
  assert.equal(Memory.settle.rooms[r(3)].crews, 1);
  reset();
  next();
  const creep = add('settler', { home: HOME, room: r(3), settles: r(3), as: 'miner' }, at(HOME, 0, 25));
  settler.run(creep);
  assert.match(creep.did[0], /^move /);
  Object.assign(creep, at(r(3)));
  settler.run(creep);
  assert.equal(creep.memory.role, 'miner');
});

test('no settlers past hostiles, or once the spawn stands, and the record stays while the room is ours', () => {
  world();
  order();
  owned(r(3), { level: 1, spawn: false });
  next();
  Memory.scouting[r(2)].armed = true;
  assert.equal(wish(), null);
  next(1500);
  assert.equal(wish()?.role, 'settler');
  owned(r(3), { level: 1 });
  next();
  settle.run(Game.rooms[r(3)]);
  assert.equal(wish(), null);
  assert.ok(Memory.settle.rooms[r(3)]);
  assert.equal(Memory.settle.rooms[r(3)].settling, undefined);
  // It is settled again when it loses the spawn.
  owned(r(3), { level: 1, spawn: false });
  next();
  settle.run(Game.rooms[r(3)]);
  assert.equal(wish()?.role, 'settler');
});

test('a way that is closed for a while is not forgotten when the search finds no other', () => {
  world();
  order();
  owned(r(3), { level: 1, spawn: false });
  Memory.scouting[r(2)].armed = true;
  next(500);
  settle.run(Game.rooms[r(3)]);
  assert.equal(searches, 2);
  assert.equal(wish(), null);
  assert.deepEqual(Memory.settle.rooms[r(3)].way, [HOME, r(1), r(2), r(3)]);
  next(1500);
  assert.equal(wish()?.role, 'settler');
});

test('a settler that is still in the spawn does not count as standing still, and one that is stuck ends itself', () => {
  world();
  order();
  owned(r(3), { level: 1, spawn: false });
  const creep = add('settler', { home: HOME, room: r(3), as: 'hauler' }, { ...at(HOME, 0, 25), spawning: true });
  for (let i = 0; i < 80; i++) { Game.time++; settler.run(creep); }
  assert.deepEqual([creep.did, creep.memory.stuck], [[], undefined]);
  creep.spawning = false;
  creep.fatigue = 2;
  for (let i = 0; i < 80; i++) { Game.time++; settler.run(creep); }
  assert.deepEqual([creep.did, creep.memory.stuck], [[], undefined]);
  creep.fatigue = 0;
  for (let i = 0; i < 51; i++) { Game.time++; settler.run(creep); }
  assert.ok(creep.did.includes('suicide'));
});

test('a home that does not grow holds up no other home', () => {
  world();
  Game.gcl.level = 3;
  owned(r(1));
  Memory.remote[r(1)] = { [r(2)]: nearby('x', { sources: { x: route(40), y: route(40) } }) };
  owned(HOME, { towers: false });
  Memory.remote[HOME].E0N1.sources = { a: route(40), b: route(40) };
  assert.equal(wish(), null);
  assert.equal(wish(r(1)).room, r(2));
});

test('three crews without a spawn and the far room rests', () => {
  world();
  order();
  owned(r(3), { level: 1, spawn: false });
  next();
  Object.assign(Memory.settle.rooms[r(3)], { crews: 3, crewAt: Game.time - 1500 });
  assert.equal(wish(), null);
});

test('settlers of a far room that is lost end themselves, without a record too', () => {
  world();
  order();
  delete Memory.settle;
  for (const [role, module] of [['settler', settler], ['claimer', claimer]]) {
    const creep = add(role, { home: HOME, room: r(3), as: 'builder' }, at(r(1)));
    module.run(creep);
    assert.deepEqual(creep.did, ['suicide'], role);
  }
});

test('a room nobody has seen holds up the claim for 3,000 ticks at most', () => {
  world();
  delete Memory.scouting[r(3)];
  assert.equal(wish(), null); // r(3) and W1N1 stay
  assert.equal(Memory.settle.since, 1001);
  Game.time = 4000;
  owned(HOME);
  assert.equal(wish(), null);
  Game.time = 4001;
  owned(HOME);
  assert.equal(order().room, r(1));
  assert.deepEqual([Memory.settle.choice.fresh, Memory.settle.choice.sources, Memory.settle.choice.waited, Memory.settle.choice.unseen], [0, 1, 3000, 1]);
});

test('with nothing left to see the claim does not wait', () => {
  world({ [r(3)]: { seen: 990, sources: 0, controller: true, made: 990 }, [r(4)]: { seen: 990, sources: 0, controller: true, made: 990 } });
  assert.equal(wish().room, r(1));
});

test('when no claim is allowed, the wait starts afresh and the records of rooms never claimed go', () => {
  world();
  wish();
  Game.gcl.level = 1;
  next();
  assert.equal(wish(), null);
  assert.deepEqual(Memory.settle, { rooms: {} });
});

test('the home nearest to the far room orders, and only that one', () => {
  world();
  Game.gcl.level = 3;
  owned(r(1));
  Memory.remote[r(1)] = {};
  assert.equal(wish(), null);
  assert.equal(wish(r(1)).room, r(3));
  assert.equal(searches, 1);
});

test('a room that the third ring mines is still picked, from afar', () => {
  world();
  Memory.remote[HOME][r(3)] = nearby('a', { via: r(2), ring: [HOME, r(1), r(2), r(3)], sources: { a: route(40), b: route(40) } });
  assert.equal(order().room, r(3));
  assert.deepEqual(Memory.settle.rooms[r(3)].way, [HOME, r(1), r(2), r(3)]);
  assert.equal(Memory.settle.rooms[r(3)].claimers, 1);
  assert.equal(Memory.settle.choice.fresh, 2);
});

const none = { seen: 990, sources: 0, controller: true, made: 990 };
test('a free room six steps away is claimed, one seven steps away is never looked at', () => {
  world({ [r(3)]: none, [r(4)]: none, [r(5)]: none, [r(6)]: scouted({ steps: 6 }) }, { last: 7, wide: 40 });
  assert.equal(order().room, r(6));
  const { way, ticks } = Memory.settle.rooms[r(6)];
  assert.deepEqual([way.length, ticks], [7, 560]);
  world({ [r(3)]: none, [r(4)]: none, [r(5)]: none, [r(6)]: none }, { last: 7 });
  assert.equal(scouting.unseen().length, 0);
  assert.equal(wish().room, r(1)); // and nothing waits for r(7)
});

test('a nearer free room with two sources goes before one six steps away', () => {
  world({ [r(4)]: none, [r(5)]: none, [r(6)]: scouted({ steps: 6 }) }, { last: 7, wide: 40 });
  assert.equal(wish(), null); // one way is searched per tick
  next();
  assert.equal(wish().room, r(3));
});

test('nothing is claimed in the tick the explorer comes into a room that is not written down yet', () => {
  world({ [r(3)]: none }, { last: 5 });
  Game.rooms[r(4)] = foreign(r(4));
  assert.deepEqual(scouting.targets(), []);
  assert.equal(wish(), null);
  scouting.look(Game.rooms[r(4)]);
  next();
  assert.equal(wish(), null); // r(5) is next
  Memory.scouting[r(5)] = none;
  next();
  assert.equal(wish().room, r(1));
});

// r(3), with two sources, was closed at the last look, before the wait began. r(1) with one source is the poor choice.
const old = (over) => world({ [r(3)]: scouted({ owner: 'other', ...over }), [r(4)]: none });

test('a poor room is claimed only after the explorer has looked again at a good one that had an owner, and finds it free', () => {
  old();
  assert.deepEqual(scouting.targets(), []); // no look before a claim is about to be made
  assert.equal(wish(), null);
  assert.equal(Memory.settle.again, true);
  assert.deepEqual(scouting.targets(), [r(3)]);
  assert.deepEqual(scouting.stale(), [r(3)]);
  assert.deepEqual(scouting.unseen(), []);
  next(300);
  assert.equal(wish(), null);
  Game.rooms[r(3)] = foreign(r(3)); // in the tick the explorer comes in, the old record still stands
  assert.equal(wish(), null);
  delete Game.rooms[r(3)];
  Memory.scouting[r(3)] = scouted({ seen: Game.time });
  next();
  assert.equal(order().room, r(3));
  assert.equal(Memory.settle.choice.waited, 301);
  assert.equal(Memory.settle.again, undefined); // no claim is waiting, so no more looks
});

test('an owner who is still there, or a reservation by another player, is looked at once, then the poor room is claimed', () => {
  for (const over of [{ owner: 'other' }, { owner: undefined, reserved: 'other' }, { owner: undefined, armed: true }, { owner: undefined, core: true }]) {
    old(over);
    assert.equal(wish(), null, JSON.stringify(over));
    next(300);
    Memory.scouting[r(3)] = scouted({ ...over, seen: Game.time });
    assert.equal(wish()?.room, r(1), JSON.stringify(over));
    assert.deepEqual(scouting.targets(), []);
  }
});

test('a keeper room, one with one source and one the explorer cannot get to are not waited for', () => {
  for (const over of [{ keeper: true }, { sources: 1 }, { controller: false }]) {
    old(over);
    assert.equal(wish()?.room, r(1), JSON.stringify(over));
    assert.deepEqual(scouting.targets(), []);
  }
  old();
  Memory.scouting[r(2)].owner = 'other';
  assert.equal(wish()?.room, r(1));
});

test('an explorer on its last try to the last such room is waited for, and one that died three times is not', () => {
  old({ tries: 3, triedAt: 1000 });
  add('explorer', { target: r(3) });
  assert.deepEqual(scouting.targets(), []);
  assert.equal(wish(), null);
  Game.creeps = {};
  add('remoteMiner', { home: HOME, source: 'one' });
  next(10);
  assert.equal(wish()?.room, r(1));
});

test('the wait to look again ends with the 3,000 ticks of the claim', () => {
  old();
  assert.equal(wish(), null);
  next(2999);
  assert.equal(wish(), null);
  next();
  assert.equal(wish()?.room, r(1));
});

test('a good room that is free is claimed at once, and another that had an owner is not looked at', () => {
  world({ [r(4)]: scouted({ owner: 'other' }) });
  assert.equal(wish()?.room, r(3));
  assert.equal(Memory.settle.again, undefined);
  assert.deepEqual(scouting.targets(), []);
});

test('the explorer\'s visit refreshes the record of a neighbor that had an owner, which is then claimed', () => {
  world({ [r(3)]: none, [r(4)]: none, E0N1: scouted({ owner: 'other' }) });
  Object.assign(Memory.remote[HOME].E0N1, { taken: true, claimed: true, sources: { a: route(40), b: route(40) } });
  // No scout is waited for behind the neighbors.
  Object.assign(Memory.remote[HOME], { W1N1: { scouts: 3, via: 'E0N1' }, [r(2)]: { scouts: 3, via: r(1) } });
  assert.equal(wish(), null);
  assert.deepEqual(scouting.targets(), ['E0N1']);
  next(299); // a tick in which remote.js searches no way
  Game.rooms.E0N1 = foreign('E0N1', {}, { sources: ['a', 'b'].map((id) => ({ id, pos: new Pos(10, 10, 'E0N1') })) });
  require('remote').run(Game.rooms[HOME]); // main.js runs it before settle
  assert.equal(Memory.remote[HOME].E0N1.taken, false);
  scouting.look(Game.rooms.E0N1);
  next();
  assert.equal(wish()?.room, 'E0N1');
});

// A claimed far room without a spawn, and who is in it. `armed` are hostiles with these parts.
const camp = ({ owner = 'Invader', parts = ['attack', 'move'], events = [], crew = [] } = {}) => {
  world();
  const exits = Game.map.describeExits;
  Game.map.describeExits = (name) => { const [west, east] = [0, 1].map((k) => exits(name)[k]); return { ...(west && { 7: west }), ...(east && { 3: east }) }; };
  settle.ordered(HOME, wish());
  const room = owned(r(3), { level: 1, spawn: false, towers: false });
  Object.assign(Memory.settle.rooms[r(3)], { crews: 1, crewAt: Game.time });
  const enemy = { id: 'enemy', owner: { username: owner }, body: parts.map((type) => ({ type, hits: 100 })), pos: new Pos(40, 40, r(3)), getActiveBodyparts: (type) => parts.filter((p) => p === type).length };
  const find = room.find;
  const there = { hostiles: [enemy], creeps: crew };
  room.find = (what, opts = {}) => (there[what] ? there[what].filter(opts.filter || (() => true)) : find(what, opts));
  room.getEventLog = () => events;
  const outpost = require('outpost');
  return { room, enemy, there, outpost, record: Memory.settle.rooms[r(3)], look: () => outpost.run(Game.rooms[r(3)]) };
};
Object.assign(globalThis, { EVENT_ATTACK: 1, FIND_TOMBSTONES: 'tombstones', RANGED_ATTACK_POWER: 10 });

test('the crew steps out of a raided far room, those on the way wait outside, and all go back once it is clear', () => {
  const { record, there, outpost, look } = camp();
  const inside = add('miner', { settles: r(3) }, at(r(3), 2, 25));
  const near = add('settler', { settles: r(3), home: HOME, room: r(3), as: 'hauler' }, at(r(2), 46, 25));
  const way = add('settler', { settles: r(3), home: HOME, room: r(3), as: 'hauler' }, at(r(2), 25, 25));
  const other = add('hauler', {}, at(r(3)));
  assert.equal(outpost.act(inside), false); // nobody is there yet
  Game.time++; // one search for a way per tick, and the claim had it
  look();
  assert.deepEqual([record.danger, record.hostile], [1002, 1002]);
  assert.equal(outpost.act(inside), true);
  assert.equal(inside.did.length, 1); // a step
  assert.equal(outpost.act(near), true);
  assert.deepEqual(near.did, []);
  assert.equal(outpost.act(way), false); // it walks on until it is near the exit
  assert.equal(outpost.act(other), false);
  // On the exit tile the game would carry it back in.
  Object.assign(inside, at(r(2), 47, 25));
  Game.time++;
  assert.equal(outpost.act(inside), true);
  assert.equal(inside.did.length, 2);
  Object.assign(inside, at(r(2), 40, 25));
  assert.equal(outpost.act(inside), true);
  assert.equal(inside.did.length, 2);
  there.hostiles = [];
  Game.time += 5;
  look();
  for (const creep of [inside, near]) assert.equal(outpost.act(creep), false);
  assert.deepEqual(inside.memory, { role: 'miner', settles: r(3) });
});

test('no settler is ordered while hostiles are in a far room, but not for longer than a creep lives', () => {
  const { record, there, outpost, look } = camp();
  look();
  assert.equal(wish(), null);
  const began = Game.time;
  for (; Game.time < began + 1500; Game.time += 2) { look(); assert.equal(outpost.shut(record), true); }
  look();
  assert.equal(outpost.shut(record), false); // it is still there
  assert.equal(add('miner', { settles: r(3) }, at(r(3))) && outpost.act(Object.values(Game.creeps).at(-1)), false);
  // A short gap is no new danger, a long one is.
  Game.time += 20;
  const gone = there.hostiles;
  there.hostiles = [];
  look();
  assert.equal(record.danger, began);
  Game.time += 60;
  look();
  assert.deepEqual([record.danger, record.hostile], [undefined, undefined]);
  there.hostiles = gone;
  look();
  assert.equal(outpost.shut(record), true);
});

test('unarmed hostiles, a spawn or a tower that shoots leave the crew at work', () => {
  for (const over of [{ parts: ['work', 'move'] }, { spawn: true }, { tower: true }]) {
    const { room, record, outpost, look, there } = camp(over);
    if (over.spawn) { delete record.settling; there.spawns = [{ pos: new Pos(25, 25, r(3)) }]; }
    if (over.tower) there.structures = [{ structureType: 'tower', store: { energy: 1000 } }];
    look();
    assert.equal(outpost.act(add('miner', { settles: r(3) }, { ...at(r(3)), room })), false, JSON.stringify(over));
  }
});

test('crews that hostiles met do not count for the rest, up to three', () => {
  const { record, look } = camp();
  for (let crew = 1; crew <= 6; crew++) {
    look();
    assert.deepEqual([record.crews, record.raids], [crew, Math.min(crew, 6)]);
    Game.time += 1500;
    if (crew === 6) break;
    settle.ordered(HOME, { role: 'settler', room: r(3) });
  }
  // The danger is over: 6 crews less 3, so the room rests, and after that it is counted afresh.
  delete record.hostile;
  assert.equal(wish(), null);
  settle.ordered(HOME, { role: 'settler', room: r(3) });
  assert.deepEqual([record.crews, record.raids, record.raidAt], [1, undefined, undefined]);
});

test('a player\'s creep that has hurt nobody is not written down as a foe, and one that has is', () => {
  const { room, enemy, record, look } = camp({ owner: 'other', crew: [{ id: 'ours' }] });
  look();
  assert.equal(record.hurtBy, undefined);
  room.getEventLog = () => [{ event: 1, objectId: enemy.id, data: { targetId: 'ours' } }];
  look();
  assert.deepEqual(Object.keys(record.hurtBy), [enemy.id]);
});

// The same room once its spawn stands: `energy` is in it, and `kinds` are the roles of its crew. A look is one tick of it,
// in the order of main.js; `near` puts the enemy beside the spawn.
const young = ({ energy = 550, kinds = ['miner', 'hauler'], ...over } = {}) => {
  const found = camp({ parts: ['tough', 'move', 'move', 'attack'], ...over });
  const { room, record, there, enemy } = found;
  delete record.settling;
  const made = [];
  const spawn = {
    pos: new Pos(25, 25, r(3)), hits: 5000, hitsMax: 5000, isActive: () => true, spawning: null,
    spawnCreep: (body, name, { memory }) => {
      made.push({ body, memory });
      add(memory.role, memory, { ...at(r(3)), room, body: body.map((type) => ({ type, hits: 100 })) });
      return 0;
    },
    recycleCreep: () => (made.push('recycled'), 0),
  };
  there.spawns = [spawn];
  there.tombstones = [];
  Object.assign(room, { energyAvailable: energy, energyCapacityAvailable: 550 });
  Object.assign(room.controller, { level: 2, safeModeAvailable: 1, activateSafeMode: () => made.push('safeMode') });
  const crew = kinds.map((role) => add(role, { base: r(3) }, { ...at(r(3)), room }));
  // Every tick has a new room object, as what situation.js knows goes by it.
  const look = () => {
    Game.time++;
    Game.rooms[r(3)] = { ...room };
    require('defense').run(Game.rooms[r(3)]);
    found.outpost.run(Game.rooms[r(3)]);
  };
  // Without an order spawning.js goes on with the usual ones, which this room can't answer.
  const spawned = () => (look(), found.outpost.order(Game.rooms[r(3)]) && require('spawning').run(Game.rooms[r(3)]));
  const near = () => (enemy.pos = new Pos(28, 25, r(3)));
  const guards = () => made.filter((m) => m.memory?.guards === r(3));
  return { ...found, spawn, made, crew, look, spawned, near, guards };
};
// The game's small melee invader with all its boosts.
const BOOST = { tough: 'GO', ranged_attack: 'KO', attack: 'UH' };
const boosted = (enemy) =>
  (enemy.body = ['tough', 'tough', 'move', 'move', 'move', 'move', 'ranged_attack', 'work', 'attack', 'move'].map((type) => ({ type, hits: 100, boost: BOOST[type] })));
Object.assign(globalThis, { ERR_NOT_IN_RANGE: -9, BOOSTS: { attack: { UH: { attack: 2 } }, ranged_attack: { KO: { rangedAttack: 2 } }, tough: { GO: { damage: 0.7 } } } });

test('a raided young home builds a fighter that wins, at most two per raid, and recycles it after', () => {
  const { made, outpost, room, there, look, spawned, guards } = young();
  spawned();
  assert.deepEqual(guards()[0].body, [...new Array(3).fill('move'), ...new Array(4).fill('attack'), 'move']);
  spawned();
  assert.equal(guards().length, 1); // it stands in for another
  const first = Object.values(Game.creeps).find((c) => c.memory.guards);
  for (let i = 0; i < 3; i++) {
    for (const [name, c] of Object.entries(Game.creeps)) if (c.memory.guards) delete Game.creeps[name];
    spawned();
  }
  assert.equal(guards().length, 2);
  there.hostiles = [];
  for (let i = 0; i < 60; i++) look();
  assert.equal(outpost.act(Object.assign(first, { room })), true);
  assert.equal(made.at(-1), 'recycled');
});

test('against a boosted invader it saves up for the body with TOUGH', () => {
  const { enemy, spawned, guards, made, near, look } = young({ energy: 100 });
  boosted(enemy);
  look(); // it comes in by an exit: the order is there before it is near the spawn
  near();
  spawned();
  assert.deepEqual(guards()[0].body, [...new Array(5).fill('tough'), 'move', ...new Array(5).fill('attack'), 'move']);
  assert.equal(made.includes('safeMode'), false);
});

test('no fighter without a living miner and hauler, or against a player who hurt nobody', () => {
  for (const over of [{ kinds: [] }, { kinds: ['miner'] }, { kinds: ['hauler'] }, { owner: 'other' }]) {
    const { spawned, outpost, guards } = young(over);
    spawned();
    assert.equal(outpost.order(Game.rooms[r(3)]), null, JSON.stringify(over));
    assert.equal(guards().length, 0, JSON.stringify(over));
  }
});

test('a fighter on order holds safe mode back, but not for a raid that lasts without it being built', () => {
  const { made, look, near, record } = young({ energy: 100 });
  look();
  near();
  for (let i = 0; i < 299; i++) look(); // the spawn never gets to build it
  assert.equal(made.includes('safeMode'), false);
  assert.ok(record.handled >= Game.time - 1);
  look();
  look();
  assert.equal(made.includes('safeMode'), true);
});

test('a fighter on order does not hold safe mode back with half the spawn gone, or against a player', () => {
  const half = young({ energy: 100 });
  half.look();
  half.near();
  half.look();
  half.spawn.hits = 2500;
  half.look();
  assert.equal(half.made.includes('safeMode'), false);
  half.spawn.hits = 2499;
  half.look();
  assert.equal(half.made.includes('safeMode'), true);

  // A player who has hurt one of ours is fought too, but the usual rule goes on.
  const events = [{ event: 1, objectId: 'enemy', data: { targetId: 'hurt' } }];
  const player = young({ owner: 'other', events, energy: 100 });
  player.there.tombstones = [{ creep: { id: 'hurt', my: true } }];
  player.look();
  assert.ok(player.outpost.order(Game.rooms[r(3)]));
  player.near();
  player.look();
  assert.equal(player.made.includes('safeMode'), true);
});

test('a player creep that has hurt nobody is left alone by a fighter of the young home', () => {
  const { outpost, room, record, look } = young({ owner: 'other' });
  look();
  const attacked = [];
  const guard = add('fighter', { guards: r(3) }, { ...at(r(3)), room, attack: (c) => attacked.push(c.id), body: [{ type: 'attack', hits: 100 }], getActiveBodyparts: () => 0 });
  guard.pos.findClosestByRange = (what, { filter }) => room.find(what, { filter })[0];
  assert.ok(record.hostile);
  assert.equal(outpost.act(guard), true);
  assert.deepEqual(attacked, []);
});

test('in a home with a spawn the crew stays at work, also a settler that arrived', () => {
  const { outpost, room, look } = young();
  look();
  assert.equal(outpost.act(add('miner', { settles: r(3) }, { ...at(r(3)), room })), false);
});

test('a room that is no far home has no fighter of its own and the usual safe mode rule', () => {
  const { made, near, spawned, guards, outpost } = young({ energy: 100 });
  delete Memory.settle.rooms[r(3)];
  near();
  spawned();
  assert.equal(outpost.order(Game.rooms[r(3)]), null);
  assert.equal(guards().length, 0);
  assert.equal(made.includes('safeMode'), true);
});
