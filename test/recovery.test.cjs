const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

// Screeps modules load each other by bare name.
process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();
const near = (a, b) => Math.max(Math.abs((a.pos || a).x - (b.pos || b).x), Math.abs((a.pos || a).y - (b.pos || b).y));
let world; // the fake room under test

Object.assign(globalThis, {
  CARRY: 'carry', MOVE: 'move', CLAIM: 'claim', ATTACK: 'attack', RANGED_ATTACK: 'ranged_attack', HEAL: 'heal', TOUGH: 'tough',
  Game: { map: { describeExits: () => ({}) } },
  WORK: 'work', RESOURCE_ENERGY: 'energy', OK: 0, ERR_NOT_IN_RANGE: -9, ERR_INVALID_TARGET: -7, BUILD_POWER: 5, HARVEST_POWER: 2, TERRAIN_MASK_WALL: 1,
  FIND_MY_SPAWNS: 'spawns', FIND_STRUCTURES: 'structures', FIND_MY_STRUCTURES: 'structures', FIND_CONSTRUCTION_SITES: 'sites',
  FIND_MY_CONSTRUCTION_SITES: 'sites', FIND_SOURCES: 'sources', FIND_SOURCES_ACTIVE: 'sources', FIND_MY_CREEPS: 'creeps',
  FIND_HOSTILE_CREEPS: 'hostiles', FIND_DROPPED_RESOURCES: 'dropped',
  FIND_HOSTILE_STRUCTURES: 'theirs', FIND_HOSTILE_CONSTRUCTION_SITES: 'theirSites',
  STRUCTURE_STORAGE: 'storage', STRUCTURE_TERMINAL: 'terminal', STRUCTURE_LAB: 'lab', STRUCTURE_EXTRACTOR: 'extractor', STRUCTURE_RAMPART: 'rampart',
  CONSTRUCTION_COST: { spawn: 1, extension: 1, tower: 1, road: 1, container: 1, storage: 1, terminal: 1, constructedWall: 1 },
  LOOK_STRUCTURES: 'structures', LOOK_CONSTRUCTION_SITES: 'sites', LOOK_CREEPS: 'creeps', LOOK_ENERGY: 'dropped',
  STRUCTURE_WALL: 'constructedWall', STRUCTURE_SPAWN: 'spawn', STRUCTURE_EXTENSION: 'extension', STRUCTURE_TOWER: 'tower', STRUCTURE_CONTAINER: 'container',
  OBSTACLE_OBJECT_TYPES: ['spawn', 'extension', 'tower', 'constructedWall'],
  RoomPosition: class {
    constructor(x, y) { Object.assign(this, { x, y }); }
    getRangeTo(t) { return near(this, t); }
    isEqualTo(t) { return near(this, t) === 0; }
    isNearTo(t) { return near(this, t) <= 1; }
    inRangeTo(t, n) { return near(this, t) <= n; }
    lookFor(what) { return world.find(what).filter((o) => near(this, o) === 0); }
    findInRange(what, n, { filter = () => true } = {}) { return world.find(what).filter((o) => near(this, o) <= n && filter(o)); }
    findClosestByRange(what) { return (Array.isArray(what) ? what : world.find(what)).toSorted((a, b) => near(this, a) - near(this, b))[0] || null; }
    findClosestByPath(what, { filter = () => true } = {}) { return this.findClosestByRange((Array.isArray(what) ? what : world.find(what)).filter(filter)); }
  },
});
const recovery = require('recovery');

const at = (x, y, extra = {}) => ({ pos: new RoomPosition(x, y), ...extra });
let rooms = 0;

// A level 3 room with walls only at its edge, which has lost its spawn at 25,25. The game refuses sites on obstacles.
function lose({ structures = [], walls = [], creeps = [], dropped = [], hostiles = [], ticksToDowngrade = 20000, remembered = true, refuse = [] } = {}) {
  const found = { spawns: [], sites: [], sources: [at(10, 25, { id: 'west' }), at(36, 12, { id: 'north' })], structures, creeps, dropped, hostiles };
  const isWall = (x, y) => x < 1 || y < 1 || x > 48 || y > 48 || walls.includes(`${x},${y}`);
  const name = `R${rooms++}`; // economy keeps drop spots per room name
  world = {
    name,
    tried: [],
    found,
    controller: at(35, 35, { level: 3, ticksToDowngrade }),
    getTerrain: () => ({ get: (x, y) => (isWall(x, y) ? 1 : 0) }),
    find: (what, { filter = () => true } = {}) => (found[what] || []).filter(filter),
    createConstructionSite(x, y, structureType) {
      world.tried.push(`${x},${y}`);
      const taken = [...found.structures, ...found.sites].some((o) => near(o, { x, y }) === 0);
      if (taken || isWall(x, y) || refuse.includes(`${x},${y}`)) return ERR_INVALID_TARGET;
      found.sites.push(at(x, y, { id: 'site', structureType }));
      return OK;
    },
  };
  for (const s of found.sources) s.room = world;
  for (const c of creeps) c.room = world;
  globalThis.Memory = { homes: remembered ? { [name]: { at: { x: 25, y: 25 } } } : undefined };
  globalThis.Game = {
    time: 1000,
    creeps: Object.fromEntries(creeps.map((c) => [c.name, c])),
    getObjectById: (id) => [...found.sources, ...found.sites].find((o) => o.id === id) || null,
  };
  return world;
}
const siteAt = () => world.found.sites.map((s) => `${s.structureType} ${s.pos.x},${s.pos.y}`);

function creep(role, x, y, { energy = 0, work = 1, capacity = 50, source } = {}) {
  const did = [];
  const act = (what) => (target) => {
    did.push([what, typeof target === 'object' && `${(target.pos || target).x},${(target.pos || target).y}`].filter(Boolean).join(' '));
    return ['moveTo', 'drop'].includes(what) || near(self, target) <= (['build', 'upgradeController'].includes(what) ? 3 : 1) ? OK : ERR_NOT_IN_RANGE;
  };
  const self = at(x, y, {
    name: `${role}-${x}-${y}`,
    memory: { role, source },
    did,
    store: { energy, getCapacity: () => capacity, getFreeCapacity: () => capacity - energy },
    getActiveBodyparts: () => work,
  });
  for (const what of ['moveTo', 'drop', 'build', 'upgradeController', 'harvest', 'pickup', 'withdraw', 'transfer']) self[what] = act(what);
  return self;
}

test('while the spawn stands, its place is kept in Memory and creeps do their usual work', () => {
  const builder = creep('builder', 24, 24);
  const room = lose({ creeps: [builder], remembered: false });
  room.found.spawns.push(at(20, 21));
  recovery.run(room);
  assert.deepEqual(Memory.homes[room.name], { at: { x: 20, y: 21 } });
  assert.deepEqual(siteAt(), []);
  assert.equal(recovery.act(builder), false);
});

test('the new spawn goes where the old one stood, in the first tick without it', () => {
  recovery.run(lose());
  assert.deepEqual(siteAt(), ['spawn 25,25']);
  recovery.run(world);
  assert.equal(world.tried.length, 1);
});

test('when the old place is blocked, the site goes beside it, clear of sources, controller and drop spot', () => {
  for (const block of [
    { structures: [at(25, 25, { structureType: 'constructedWall' })] },
    { walls: ['25,25'] },
    { refuse: ['25,25'] },
  ]) {
    recovery.run(lose(block));
    assert.equal(world.found.sites.length, 1);
    const [{ pos }] = world.found.sites;
    assert.equal(near(pos, { x: 25, y: 25 }), 2);
    assert.ok([world.controller, ...world.found.sources].every((o) => near(o, pos) >= 2));
  }
});

test('structures around the old place and a refused tile move the site further, never onto them', () => {
  const structures = [];
  for (let x = 23; x <= 27; x++) for (let y = 23; y <= 27; y++) if (near({ x, y }, { x: 25, y: 25 }) !== 1) structures.push(at(x, y, { structureType: x === 25 && y === 25 ? 'constructedWall' : 'container' }));
  recovery.run(lose({ structures }));
  assert.ok(near(world.found.sites[0], { x: 25, y: 25 }) > 2);
  recovery.run(lose({ walls: ['25,25'], refuse: ['23,23'] }));
  assert.equal(world.found.sites.length, 1);
});

test('without a remembered place the site goes near the controller', () => {
  recovery.run(lose({ remembered: false }));
  assert.equal(world.found.sites.length, 1);
  assert.ok(near(world.found.sites[0], world.controller) <= 6);
});

test('when no place is found, the search waits before it runs again', () => {
  const room = lose();
  room.createConstructionSite = () => { room.tried.push('x'); return ERR_INVALID_TARGET; };
  recovery.run(room);
  const tries = room.tried.length;
  Game.time++;
  recovery.run(room);
  assert.equal(room.tried.length, tries);
  Game.time += 10;
  recovery.run(room);
  assert.equal(room.tried.length, 2 * tries);
});

// Loses the spawn and lets the site be placed and found.
function rebuilding(options) {
  lose(options);
  recovery.run(world);
  recovery.run(world);
  return Memory.homes[world.name];
}

test('builders and upgraders build the spawn instead of upgrading, and refill from the yard', () => {
  for (const role of ['builder', 'upgrader', 'harvester']) {
    const worker = creep(role, 26, 27, { energy: 5 });
    const pile = at(26, 26, { id: 'pile', resourceType: 'energy', amount: 500 });
    const home = rebuilding({ creeps: [worker], dropped: [pile] });
    assert.deepEqual(home.yard, { x: 26, y: 26 });
    assert.equal(recovery.act(worker), true);
    assert.deepEqual(worker.did, ['build 25,25', 'pickup 26,26']);
  }
});

test('a loaded hauler drops at the yard, but fills a tower under attack first', () => {
  const pile = at(26, 26, { resourceType: 'energy', amount: 500 });
  const far = creep('hauler', 15, 25, { energy: 50 });
  const there = creep('hauler', 26, 26, { energy: 50 });
  const tower = at(28, 28, { structureType: 'tower', store: { getFreeCapacity: () => 500 } });
  rebuilding({ creeps: [far, there], dropped: [pile], structures: [tower] });
  assert.equal(recovery.act(far), true);
  assert.equal(recovery.act(there), true);
  assert.deepEqual([far.did, there.did], [['moveTo 26,26'], ['drop']]);
  world.found.hostiles.push(at(2, 2));
  assert.equal(recovery.act(far), false);
});

test('miners keep their usual work, and upgraders take over a source that has lost its miner', () => {
  const miner = creep('miner', 11, 25, { work: 5, source: 'west' });
  const upgraders = [30, 31, 32].map((x) => creep('upgrader', x, 33, { work: 4 }));
  const home = rebuilding({ creeps: [miner, ...upgraders] });
  assert.equal(recovery.act(miner), false);
  // The others stay to build. Smaller gaps are left to builders on a trip.
  assert.deepEqual(Object.values(home.mines), ['north']);
  const [name] = Object.keys(home.mines);
  assert.equal(recovery.act(Game.creeps[name]), true);
  assert.deepEqual(Game.creeps[name].did, ['harvest 36,12', 'moveTo 36,12']);
});

test('with nobody left to haul, a lone creep mines for itself', () => {
  const upgrader = creep('upgrader', 11, 25);
  rebuilding({ creeps: [upgrader] });
  assert.equal(recovery.act(upgrader), true);
  assert.deepEqual(upgrader.did, ['harvest 10,25']);
});

test('only when the controller is about to lose a level does the creep nearest to it upgrade', () => {
  const close = creep('upgrader', 33, 33, { energy: 50 });
  const other = creep('upgrader', 26, 27, { energy: 50 });
  rebuilding({ creeps: [close, other, ...['west', 'north'].map((source, i) => creep('miner', 9, 24 + i, { work: 5, source }))], ticksToDowngrade: 1500 });
  recovery.act(close);
  assert.ok(!close.did.some((d) => d.startsWith('upgrade')));
  world.controller.ticksToDowngrade = 900;
  recovery.run(world);
  for (const c of [close, other]) {
    c.did.length = 0;
    recovery.act(c);
  }
  assert.deepEqual(close.did, ['upgradeController 35,35']);
  assert.equal(other.did[0], 'build 25,25');
  // It goes on for a while, so the creep doesn't walk back and forth.
  world.controller.ticksToDowngrade = 1900;
  recovery.run(world);
  assert.equal(Memory.homes[world.name].saving, true);
  world.controller.ticksToDowngrade = 2100;
  recovery.run(world);
  assert.equal(Memory.homes[world.name].saving, undefined);
});

const drop = (x, y, amount) => at(x, y, { id: `${x},${y}`, resourceType: 'energy', amount });

test('haulers at a source take different piles, and wait there for more', () => {
  const miner = creep('miner', 9, 26, { work: 5, source: 'west' });
  const haulers = [creep('hauler', 11, 25, { work: 0, source: 'west' }), creep('hauler', 12, 25, { work: 0, source: 'west', energy: 20 })];
  rebuilding({ creeps: [miner, ...haulers], dropped: [drop(11, 24, 6), drop(11, 26, 4)] });
  for (const h of haulers) assert.equal(recovery.act(h), true);
  assert.deepEqual(haulers.map((h) => h.did), [['pickup 11,24'], ['pickup 11,26']]);
  Game.time++;
  world.found.dropped.length = 0;
  haulers[1].did.length = 0;
  recovery.act(haulers[1]);
  assert.deepEqual(haulers[1].did, []);
  // Without the miner nothing more will come.
  world.found.creeps.shift();
  recovery.act(haulers[1]);
  assert.match(haulers[1].did[0] || 'nothing', /^moveTo 2/);
});

test('a hauler fetches a full load from elsewhere when its source has none', () => {
  const hauler = creep('hauler', 20, 25, { source: 'west' });
  rebuilding({ creeps: [hauler], dropped: [drop(11, 24, 6), drop(33, 33, 400)] });
  recovery.act(hauler);
  assert.deepEqual(hauler.did, ['pickup 33,33', 'moveTo 33,33']);
});

test('a builder at an empty yard fetches stock, and comes back when energy waits at the yard', () => {
  const builder = creep('builder', 26, 27);
  const hauler = creep('hauler', 26, 28, { source: 'west' });
  const home = rebuilding({ creeps: [builder, hauler], dropped: [drop(33, 33, 400)] });
  recovery.act(builder);
  assert.deepEqual(builder.did, ['pickup 33,33', 'moveTo 33,33']);
  builder.did.length = 0;
  world.found.dropped.push(drop(home.yard.x, home.yard.y, 400));
  builder.pos = new RoomPosition(30, 30);
  recovery.act(builder);
  assert.equal(builder.did.length, 1);
  assert.ok(builder.did[0].startsWith('moveTo') && builder.did[0] !== 'moveTo 33,33');
});

test('a hauler hands its load to a builder with room, and only drops it on a pile or after waiting', () => {
  const builder = creep('builder', 26, 27);
  const hauler = creep('hauler', 26, 26, { energy: 50 });
  const home = rebuilding({ creeps: [builder, hauler], dropped: [drop(26, 26, 400)] });
  assert.deepEqual(home.yard, { x: 26, y: 26 });
  recovery.act(hauler);
  assert.deepEqual(hauler.did, ['transfer 26,27']);
  world.found.creeps.shift();
  world.found.dropped.length = 0;
  hauler.did.length = 0;
  let ticks = 0;
  while (!hauler.did.includes('drop') && ticks < 50) { recovery.act(hauler); ticks++; }
  assert.ok(ticks > 5 && ticks < 20);
});

test('the tower gives up its energy for the spawn, but not while a hostile is near', () => {
  const builder = creep('builder', 27, 28);
  const tower = at(28, 28, { id: 'tower', structureType: 'tower', store: { energy: 1000, getFreeCapacity: () => 0 } });
  rebuilding({ creeps: [builder], structures: [tower] });
  recovery.act(builder);
  assert.deepEqual(builder.did, ['withdraw 28,28']);
  world.found.hostiles.push(at(2, 2));
  builder.did.length = 0;
  recovery.act(builder);
  assert.ok(!builder.did.includes('withdraw 28,28'));
});

const withSpawnSite = (room) => Object.assign(world.found.sites[0], { progress: 0, progressTotal: 15000, ...room });
// Another ten ticks: the room is looked at again.
const look = () => { Game.time += 10; recovery.run(world); };
const remote = (x, y, extra = {}, options = {}) => {
  const c = creep('remoteHauler', x, y, { work: 0, ...options });
  Object.assign(c.memory, extra);
  return c;
};

test('a remote hauler with energy takes it to the yard, only in its home and only while that has a spawn site', () => {
  const loaded = remote(15, 25, {}, { energy: 50 });
  const empty = remote(16, 25);
  const passing = remote(17, 25, { home: 'elsewhere' }, { energy: 50 });
  const home = rebuilding({ creeps: [loaded, empty, passing] });
  for (const c of [loaded, empty]) c.memory.home = world.name;
  assert.equal(recovery.act(loaded), true);
  assert.deepEqual(loaded.did, [`moveTo ${home.yard.x},${home.yard.y}`]);
  assert.equal(recovery.act(empty), false);
  assert.equal(recovery.act(passing), false);
  world.found.sites.length = 0;
  assert.equal(recovery.act(loaded), false);
});

test('remote haulers at home replace missing home haulers, two to a source, and drop their remote fields', () => {
  const old = creep('hauler', 11, 25, { source: 'west' });
  const fields = { room: 'W1N2', source: 'far', last: 'W1N1 3 3', stuck: 1, detour: 9, target: 'spawn' };
  const remotes = [20, 21, 22, 23].map((x) => remote(x, 25, fields, { energy: x === 20 ? 50 : 0 }));
  const passing = remote(24, 25, { ...fields, home: 'elsewhere' });
  lose({ creeps: [old, passing, ...remotes] });
  for (const c of remotes) c.memory.home = world.name;
  recovery.run(world);
  look();
  const haulers = remotes.filter((c) => c.memory.role === 'hauler');
  assert.equal(haulers.length, 3);
  assert.deepEqual(haulers.map((c) => c.memory.source).sort(), ['north', 'north', 'west']);
  assert.deepEqual(haulers.map((c) => Object.keys(c.memory).sort()), Array(3).fill(['role', 'source', 'working']));
  assert.equal(haulers[0].memory.working, true);
  assert.equal(passing.memory.role, 'remoteHauler');
});

test('a room that never had a spawn keeps its remote haulers and miners', () => {
  const hauler = remote(20, 25);
  const miner = creep('miner', 11, 25, { work: 5, source: 'west' });
  lose({ creeps: [hauler, miner], remembered: false });
  hauler.memory.home = world.name;
  recovery.run(world);
  withSpawnSite();
  look();
  assert.deepEqual([hauler.memory.role, miner.memory.role], ['remoteHauler', 'miner']);
});

test('a miner builds only when nobody else can, the one with a CARRY and the longest life', () => {
  const miners = [[11, 100], [12, 900], [13, 500]].map(([x, ticksToLive]) => Object.assign(creep('miner', x, 25, { work: 5, source: 'west' }), { ticksToLive }));
  const builder = creep('builder', 26, 27);
  rebuilding({ creeps: [builder, ...miners] });
  withSpawnSite();
  look();
  assert.ok(miners.every((c) => c.memory.role === 'miner'));
  world.found.creeps.shift();
  look();
  assert.deepEqual(miners.map((c) => c.memory.role), ['miner', 'builder', 'miner']);
  // It can build, so the others stay.
  look();
  assert.deepEqual(miners.map((c) => c.memory.role), ['miner', 'builder', 'miner']);
});

test('the last miner builds only when what lies in the room finishes the spawn', () => {
  const miner = Object.assign(creep('miner', 11, 25, { work: 5, source: 'west' }), { ticksToLive: 900 });
  const pile = drop(30, 30, 999);
  rebuilding({ creeps: [miner], dropped: [pile] });
  withSpawnSite({ progress: 14000 });
  look();
  assert.equal(miner.memory.role, 'miner');
  pile.amount = 1000;
  look();
  assert.equal(miner.memory.role, 'builder');
});

test('a builder that mines at a source comes back when it is the only one left', () => {
  const builder = creep('builder', 26, 27);
  const miner = Object.assign(creep('miner', 11, 25, { work: 5, source: 'west' }), { ticksToLive: 900 });
  const home = rebuilding({ creeps: [builder, miner] });
  withSpawnSite();
  home.mines = { [builder.name]: 'north' };
  look();
  assert.deepEqual(home.mines, {});
  assert.equal(miner.memory.role, 'miner');
});

// A claimed room in which another player has left things. destroy() and remove() take effect when the tick ends, and the
// game refuses our spawn site while their spawn stands.
function claimed({ theirs = [], theirSites = [], ours = [], hostiles = [], owned = true, spawn = false } = {}) {
  const room = lose({ hostiles, remembered: false });
  room.controller.my = owned;
  const gone = [];
  const thing = (type, x, extra = {}) => {
    const o = at(x, 25, { structureType: type, ...extra });
    o.destroy = o.remove = () => (gone.push(o), OK);
    return o;
  };
  room.found.theirs = theirs.map(([type, x, extra]) => thing(type, x, extra));
  room.found.theirSites = theirSites.map(([type, x]) => thing(type, x));
  room.found.structures.push(...room.found.theirs, ...ours.map(([type, x, extra]) => thing(type, x, extra)));
  if (spawn) room.found.spawns.push(at(20, 20));
  const create = room.createConstructionSite;
  room.createConstructionSite = (...args) => {
    if (room.found.theirs.some((s) => s.structureType === 'spawn')) return room.tried.push('refused'), ERR_INVALID_TARGET;
    return create(...args);
  };
  const tick = () => {
    recovery.run(room);
    const left = gone.splice(0);
    for (const list of ['theirs', 'theirSites', 'structures']) room.found[list] = room.found[list].filter((o) => !left.includes(o));
    Game.time++;
    return left.map((o) => o.structureType);
  };
  return { room, tick };
}
const holding = (amount) => ({ store: { getUsedCapacity: () => amount } });

test('a foreign spawn is destroyed, and ours is placed in the next tick without waiting for a retry', (t) => {
  const logged = t.mock.method(console, 'log', () => {});
  const { room, tick } = claimed({ theirs: [['spawn', 20], ['tower', 22]] });
  Memory.homes = { [room.name]: { retry: Game.time + 10 } };
  assert.deepEqual(tick(), ['spawn', 'tower']);
  assert.deepEqual(room.tried, []);
  assert.deepEqual(tick(), []);
  assert.equal(room.found.sites.length, 1);
  assert.equal(logged.mock.callCount(), 1);
});

test('foreign sites are removed, even with a hostile creep in the room, and structures wait until it has gone', (t) => {
  t.mock.method(console, 'log', () => {});
  const { room, tick } = claimed({ theirs: [['extension', 20]], theirSites: [['tower', 22]], hostiles: [at(2, 2)] });
  assert.deepEqual(tick(), ['tower']);
  assert.deepEqual(tick(), []);
  room.found.hostiles.length = 0;
  assert.deepEqual(tick(), ['extension']);
});

test('with a spawn of ours standing, what is foreign goes too, and an empty storage with it', (t) => {
  t.mock.method(console, 'log', () => {});
  const { tick } = claimed({ theirs: [['tower', 20], ['extension', 21], ['storage', 22, holding(0)], ['terminal', 23, holding(0)]], spawn: true });
  assert.deepEqual(tick(), ['tower', 'extension', 'storage', 'terminal']);
});

test('nothing of ours, without an owner, holding something or without a building cost is destroyed', () => {
  const { room, tick } = claimed({
    // A storage with only a mineral holds something too.
    theirs: [['storage', 20, holding(5)], ['terminal', 21, holding(1)], ['invaderCore', 22]],
    ours: [['road', 23], ['container', 24], ['constructedWall', 26], ['extension', 27]],
  });
  assert.deepEqual(tick(), []);
  // And none of them keeps the spawn site away.
  assert.equal(room.found.sites.length, 1);
});

test('until our first spawn stands the walls go, nearest to the controller first and 25 per tick, but no border wall', (t) => {
  t.mock.method(console, 'log', () => {});
  const ours = [...Array.from({ length: 30 }, (_, i) => ['constructedWall', i + 2, { hits: 1000, n: i }]), ['constructedWall', 40, {}]];
  const { room, tick } = claimed({ ours, hostiles: [at(2, 2)] });
  assert.deepEqual(tick(), []); // a hostile creep is there
  room.found.hostiles.length = 0;
  room.found.sites.length = 0;
  assert.equal(tick().length, 25);
  assert.deepEqual(room.found.structures.map((s) => s.pos.x), [2, 3, 4, 5, 6, 40]);
  assert.equal(tick().length, 5);
  assert.deepEqual(tick(), []);
  assert.deepEqual(room.found.structures.map((s) => s.pos.x), [40]);
});

test('the walls in a home with a spawn stay', () => {
  const { tick } = claimed({ ours: [['constructedWall', 20, { hits: 1000 }]], spawn: true });
  assert.deepEqual(tick(), []);
});

test('nothing is touched in a room that is not ours', () => {
  const { tick } = claimed({ theirs: [['spawn', 20]], theirSites: [['tower', 22]], owned: false });
  assert.deepEqual(tick(), []);
});

test('once the foreign towers and extensions are gone, the planner places ours', (t) => {
  t.mock.method(console, 'log', () => {});
  const planner = require('planner');
  const { room, tick } = claimed({ theirs: [['tower', 20], ...Array.from({ length: 10 }, (_, i) => ['extension', 30 + i])], spawn: true });
  Object.assign(globalThis, { CONTROLLER_STRUCTURES: { spawn: { 3: 1 }, extension: { 3: 10 }, tower: { 3: 1 } } });
  Game.map = { describeExits: () => ({}) };
  Game.rooms = {};
  Game.cpu = { limit: 100 };
  const placed = () => {
    room.found.sites.length = 0;
    planner.run(room);
    return room.found.sites.map((s) => s.structureType);
  };
  const before = placed();
  tick();
  const after = placed();
  assert.ok(!before.includes('extension') && !before.includes('tower'), before.join());
  assert.ok(after.includes('extension') || after.includes('tower'), after.join());
});

test('when one of two spawns is lost, the other becomes the main one, without a yard or a site', () => {
  const room = lose({ creeps: [creep('builder', 24, 24)] });
  room.found.spawns.push(at(30, 30, { id: 'b' }));
  recovery.run(room);
  assert.deepEqual(Memory.homes[room.name], { at: { x: 30, y: 30 } });
  assert.deepEqual(siteAt(), []);
});

test('a second spawn does not move the main place, whichever find lists first', () => {
  const room = lose();
  room.found.spawns.push(at(30, 30, { id: 'a' }), at(25, 25, { id: 'b' }));
  recovery.run(room);
  assert.deepEqual(Memory.homes[room.name], { at: { x: 25, y: 25 } });
});
