const test = require('node:test');
const assert = require('node:assert/strict');
const { position } = require('./fakes.cjs');
Object.assign(globalThis, { CONTROLLER_MAX_UPGRADE_PER_TICK: 15, BODYPART_COST: { work: 100, carry: 50, move: 50 } });
const economy = require('economy');
const remote = require('remote');
const settle = require('settle');
const survey = require('survey');
const carrier = require('role.carrier');
const { run, nextCreep } = require('spawning');

globalThis.RoomPosition = class {
  constructor(x, y, roomName) { Object.assign(this, { x, y, roomName }); }
};
const tile = (x, y) => ({ ...position(x, y), lookFor: () => [] });
const route = (distance) => ({ x: 20, y: 20, distance, made: 1, path: [['HOME', '251026102710']] });

// HOME at level 8 with `pile` waiting at its controller, and EAST and WEST, 48 tiles away: a round trip of 100 ticks.
function world(t, { level = 8, pile = 5000, east = {}, west = null, capacity = 12900 } = {}) {
  const room = (name, lvl, over) => ({ name, energyCapacityAvailable: capacity, controller: { my: true, level: lvl }, find: () => [], ...over });
  const others = { EAST: east, WEST: west };
  globalThis.Memory = { remote: { HOME: {} } };
  globalThis.Game = { time: 7, cpu: { bucket: 10000, limit: 20 }, creeps: {}, rooms: { HOME: room('HOME', level) }, map: { describeExits: () => ({}) }, getObjectById: () => null };
  for (const [name, other] of Object.entries(others)) {
    if (!other) continue;
    Memory.remote.HOME[name] = { seen: 1, taken: true, sources: {}, controller: route(48), ...other.record };
    if (other.my !== false) Game.rooms[name] = room(name, other.level || 5);
  }
  const container = (r) => ({ id: `box ${r.name}`, pos: tile(10, 10), store: { energy: 2000, getFreeCapacity: () => 2000 } });
  t.mock.method(economy, 'controllerPile', () => pile);
  t.mock.method(economy, 'controllerContainer', container);
  t.mock.method(economy, 'pilesBeside', () => []);
  t.mock.method(economy, 'dropSpot', () => tile(10, 10));
  t.mock.method(remote, 'growing', () => true);
  return Game.rooms.HOME;
}
const body = (n) => new Array(n).fill({ type: 'carry' }).concat(new Array(n).fill({ type: 'move' }));

// A carrier of 25 CARRY for EAST at (x, 10). `did` lists what it does.
function creep({ x = 25, at = 'HOME', held = 0, working = held > 0, room = 'EAST', left = 1400 } = {}) {
  const did = [];
  const c = {
    memory: { role: 'carrier', home: 'HOME', room, working }, body: body(25), ticksToLive: left, fatigue: 0,
    room: Game.rooms[at] || { name: at, find: () => [] }, pos: { ...tile(x, 10), roomName: at, getDirectionTo: (p) => p.x },
    store: { energy: held, getFreeCapacity: () => 1250 - held },
    did,
  };
  for (const name of ['withdraw', 'transfer', 'pickup']) c[name] = (to) => (c.pos.isNearTo(to) ? (did.push([name, to.id]), 0) : -9);
  for (const name of ['drop', 'suicide']) c[name] = () => (did.push([name]), 0);
  c.move = (to) => did.push(['move', to]);
  c.moveTo = (to) => did.push(['moveTo', (to.pos || to).x]);
  Game.creeps[`c${Object.keys(Game.creeps).length}`] = c;
  return c;
}
const does = (c) => (carrier.run(c), c.did);

test('a level 8 home with energy to spare orders carriers, as many as 20 energy per tick need', (t) => {
  const home = world(t);
  // 20 per tick on a round trip of 100 ticks: 40 CARRY.
  assert.deepEqual([carrier.next(home).room, carrier.next(home).body.length], ['EAST', 50]);
  creep();
  assert.equal(carrier.next(home).body.length, 30);
  creep().body = body(15);
  assert.equal(carrier.next(home), null);
});

test('no carrier without a surplus, below level 8, or without another room of ours that can take it', (t) => {
  assert.equal(carrier.next(world(t, { pile: 2999 })), null);
  assert.equal(carrier.next(world(t, { level: 7 })), null);
  assert.equal(carrier.next(world(t, { east: null })), null);
  assert.equal(carrier.next(world(t, { east: { level: 8 } })), null);
  assert.equal(carrier.next(world(t, { east: { my: false } })), null);
  assert.equal(carrier.next(world(t, { east: { record: { hostile: 5 } } })), null);
  assert.equal(carrier.next(world(t, { east: { record: { controller: {} } } })), null);
  assert.equal(carrier.next(world(t, { east: { record: { via: 'WEST' } }, west: { my: false, record: { hostile: 5 } } })), null);
});

test('the room with fewer carriers comes first', (t) => {
  const home = world(t, { west: {} });
  creep();
  assert.equal(carrier.next(home).room, 'WEST');
});

test('the other room counts what the carriers bring it, the home nothing', (t) => {
  const home = world(t);
  assert.equal(carrier.income(Game.rooms.EAST), 0);
  creep();
  assert.equal(carrier.income(Game.rooms.EAST), 12.5);
  assert.equal(carrier.income(home), 0);
  delete Memory.remote.HOME;
  assert.equal(carrier.income(Game.rooms.EAST), 0);
});

test('a carrier loads at the drop spot only when a whole load is there beside what the upgraders need', (t) => {
  world(t);
  assert.deepEqual(does(creep()), [['moveTo', 10]]);
  assert.deepEqual(does(creep({ x: 11 })), [['withdraw', 'box HOME']]);
  world(t, { pile: 2700 });
  assert.deepEqual(does(creep()), []);
});

test('a full carrier leaves for the other room and unloads at its drop spot', (t) => {
  world(t);
  assert.deepEqual(does(creep({ held: 1250, working: false })), [['move', 26]]);
  assert.deepEqual(does(creep({ held: 1250, at: 'EAST' })), [['moveTo', 10]]);
  assert.deepEqual(does(creep({ held: 1250, at: 'EAST', x: 11 })), [['transfer', 'box EAST']]);
});

test('in a room without spawn and container it drops its load, and nothing throws', (t) => {
  world(t);
  t.mock.method(economy, 'controllerContainer', () => undefined);
  assert.deepEqual(does(creep({ held: 1250, at: 'EAST', x: 10 })), [['drop']]);
});

test('one too old for the way ends itself, and brings what it already holds', (t) => {
  world(t);
  assert.deepEqual(does(creep({ left: 60 })), [['suicide']]);
  const c = creep({ left: 60, held: 100, working: false });
  carrier.run(c);
  assert.equal(c.memory.working, true);
});

test('a carrier whose room is lost, or has reached level 8, takes another one', (t) => {
  for (const east of [{ my: false }, { level: 8 }]) {
    world(t, { east, west: {} });
    const c = creep({ held: 1250 });
    carrier.run(c);
    assert.equal(c.memory.room, 'WEST');
    assert.deepEqual(c.did, [['move', 26]]);
  }
});

test('without another room it unloads at home and ends itself, wherever it is', (t) => {
  world(t, { east: { my: false } });
  assert.deepEqual(does(creep()), [['suicide']]);
  assert.deepEqual(does(creep({ held: 1250, x: 11 })), [['transfer', 'box HOME']]);
  assert.deepEqual(does(creep({ held: 1250 })), [['moveTo', 10]]);
  assert.equal(does(creep({ held: 1250, at: 'EAST' })).length, 1);
  delete Memory.remote.HOME.EAST;
  assert.deepEqual(does(creep({ held: 1250, at: 'EAST' })), [['moveTo', 25]]);
  delete Game.rooms.HOME;
  assert.deepEqual(does(creep({ held: 1250, at: 'EAST' })), [['suicide']]);
});

test('while hostiles are in the other room it waits at home', (t) => {
  world(t, { east: { record: { hostile: 5 } } });
  assert.deepEqual(does(creep({ held: 1250 })), []);
  assert.deepEqual(does(creep()), []);
});

test('the spawn orders one only once home lacks no miner, hauler or upgrader, and no missing remote crew', (t) => {
  const home = world(t);
  const orders = [];
  const spawn = { spawnCreep: (parts, name, { memory }) => (orders.push(memory), 0) };
  t.mock.method(remote, 'orderingSpawns', () => [spawn]);
  t.mock.method(remote, 'survey', () => ({ sources: [], open: false }));
  let crew = null;
  t.mock.method(remote, 'nextCreep', () => crew);
  t.mock.method(settle, 'nextCreep', () => null);
  t.mock.method(remote, 'ordered', () => {});
  const source = { id: 's', distance: 20, miners: 1, maxMiners: 3, missingWork: 0, energyPerTick: 10, carry: 9 };
  const colony = { sources: [source], harvesters: 0, builders: 0, upgraders: 2, upgraderWork: 15, level: 8, places: 6, rear: 0, way: 10, energy: 12900, pile: 5000 };
  const ordered = (over) => {
    t.mock.method(survey, 'survey', () => ({ ...colony, ...over }));
    run(home);
    return orders.pop();
  };
  assert.deepEqual(ordered({}), { role: 'carrier', working: false, home: 'HOME', room: 'EAST' });
  assert.equal(ordered({ sources: [source, { ...source, miners: 0 }] }).role, 'miner');
  assert.equal(ordered({ sources: [source, { ...source, carry: 0 }] }).role, 'hauler');
  assert.equal(ordered({ upgraders: 0, upgraderWork: 0 }).role, 'upgrader');
  crew = { role: 'remoteMiner', room: 'NORTH', source: 'n', body: ['work'] };
  assert.equal(ordered({}).role, 'remoteMiner');
});

test('at level 8 the upgraders get no more than 15 WORK, at level 7 what they got before', () => {
  const source = { id: 's', distance: 20, miners: 1, maxMiners: 3, missingWork: 0, energyPerTick: 10, carry: 9 };
  const work = (over) => {
    const next = nextCreep({ sources: [source], harvesters: 0, builders: 0, upgraders: 1, upgraderWork: 8, places: 6, rear: 0, way: 10, energy: 12900, pile: 9000, remoteIncome: 60, hasSites: false, towerSite: false, ...over }, 12900);
    return next && [next.role, next.body.filter((p) => p === 'work').length];
  };
  assert.deepEqual(work({ level: 8 }), ['upgrader', 7]);
  assert.equal(work({ level: 8, upgraders: 2, upgraderWork: 15 }), null);
  assert.deepEqual(work({ level: 8, upgraders: 0, upgraderWork: 0 }), ['upgrader', 8]);
  assert.deepEqual(work({ level: 7 }), ['upgrader', 8]);
  assert.deepEqual(work({ level: 7, upgraders: 2, upgraderWork: 15 }), ['upgrader', 8]);
});
