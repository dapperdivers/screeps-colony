const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

// Screeps modules load each other by bare name.
process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();

Object.assign(globalThis, {
  WORK: 'work', CLAIM: 'claim', TOUGH: 'tough', ATTACK: 'attack', RANGED_ATTACK: 'ranged_attack', HEAL: 'heal', MOVE: 'move', CARRY: 'carry',
  OK: 0, RESOURCE_ENERGY: 'energy', CREEP_LIFE_TIME: 1500, FIND_MY_SPAWNS: 'spawns', LOOK_CREEPS: 'creep',
  STRUCTURE_SPAWN: 'spawn', CONTROLLER_STRUCTURES: { spawn: { 4: 1, 7: 2 } },
  BODYPART_COST: { carry: 50, move: 50 },
});
const economy = require('economy');
const remote = require('remote');
const renew = require('renew');

// The tiles around the spawn at 10,10. The creep starts on the first one.
const tile = (x, y) => ({ x, y, lookFor: () => [] });
let around = []; // the positions asked about
economy.openAround = (_room, pos) => (around.push(pos), [tile(11, 10), tile(11, 11), tile(9, 9)]);
economy.dropSpot = () => ({ x: 20, y: 20 });
economy.dropRing = () => ({ haulers: [] });
remote.growing = () => true;
remote.spread = () => false;

let spawn;
let room;
function world({ level = 4, spawns = true } = {}) {
  spawn = { pos: {}, room: null, spawning: null, renewed: [], store: { energy: 300, getFreeCapacity: () => 0 }, renewCreep: (c) => (spawn.renewed.push(c.name), 0) };
  room = { name: 'HOME', controller: { level, my: true }, energyCapacityAvailable: 1300, find: () => (spawns ? [spawn] : []) };
  spawn.room = room;
  globalThis.Game = { time: 1000, creeps: {}, cpu: { bucket: 10000 }, rooms: { HOME: room }, map: { describeExits: () => ({ 3: 'EAST' }) } };
  globalThis.Memory = { remote: { HOME: neighbors() } };
}
// A neighbor with `sources` sources and, behind it, a room the home mines: the spawn is the limit.
function neighbors(sources = 2) {
  const found = Object.fromEntries(Array.from({ length: sources }, (_, i) => [`s${i}`, {}]));
  return { EAST: { seen: true, sources: found }, FAR: { seen: true, via: 'EAST', reach: 80 } };
}
const hauler = (name = 'h', over = {}, pairs = 13) => {
  const creep = {
    name, room, ticksToLive: 300, hits: 2600, hitsMax: 2600, moves: [],
    body: [...new Array(pairs).fill({ type: 'carry' }), ...new Array(pairs).fill({ type: 'move' })],
    memory: { role: 'remoteHauler', home: 'HOME', room: 'EAST', source: 's', working: true },
    pos: { x: 11, y: 10, isNearTo: () => true, getRangeTo: (t) => Math.max(Math.abs(t.x - 11), Math.abs(t.y - 10)) },
    moveTo(t) { this.moves.push(t); },
    transfer(target) { this.paid = target; return 0; },
    ...over,
  };
  Game.creeps[name] = creep;
  return creep;
};
// What the crew of the source has, the creep's own CARRY included.
const abroad = (carry = 13, distance = 60) => ({ sources: [{ id: 's', distance, rate: 10, carry }] });

test('an old loaded remote hauler is renewed, one at a time', () => {
  world();
  const first = hauler('first');
  const second = hauler('second');
  assert.equal(renew.run(first), true);
  assert.equal(renew.run(second), false);
  assert.equal(renew.serve(spawn, abroad(26)), true);
  assert.deepEqual(spawn.renewed, ['first']);
});

test('nothing happens without a spawn, below level 4, to a young, small or hurt one', () => {
  world({ spawns: false });
  assert.equal(renew.run(hauler()), false);
  world({ level: 3 });
  assert.equal(renew.run(hauler()), false);
  world();
  assert.equal(renew.run(hauler('young', { ticksToLive: 351 })), false);
  assert.equal(renew.run(hauler('small', {}, 5)), false);
  assert.equal(renew.run(hauler('hurt', { hits: 2500 })), false);
  assert.equal(renew.serve(spawn, abroad()), false);
});

test('it gives up after the limit and does not ask again', () => {
  world();
  const creep = hauler();
  assert.equal(renew.run(creep), true);
  Game.time += 91;
  assert.equal(renew.run(creep), false);
  assert.equal(creep.memory.renew, undefined);
  assert.equal(renew.run(creep), false);
});

test('one smaller than the order of today, or one the crew does not need, is not renewed', () => {
  // 120 ticks away, 49 CARRY are needed, and 1300 capacity pays for 13 in one body: without this one of 8, a bigger one is due.
  world();
  const creep = hauler('h', {}, 8);
  renew.run(creep);
  assert.equal(renew.serve(spawn, abroad(8, 120)), false);
  assert.equal(creep.memory.noRenew, true);
  world();
  const spare = hauler();
  renew.run(spare);
  assert.equal(renew.serve(spawn, abroad(80)), false);
  assert.deepEqual(spawn.renewed, []);
});

test('it waits off the routes, and never takes the last free tile beside the spawn', () => {
  world();
  Memory.remote.HOME.EAST.sources.s0 = { path: [['HOME', '11101111']] };
  const creep = hauler();
  assert.equal(renew.run(creep), true);
  assert.deepEqual([creep.moves[0].x, creep.moves[0].y], [9, 9]);
  world();
  const full = economy.openAround;
  economy.openAround = () => [tile(11, 10)];
  assert.equal(renew.run(hauler()), false);
  economy.openAround = full;
});

test('it asks only with a full bucket, and goes on when the bucket falls', () => {
  world();
  Game.cpu.bucket = 9999;
  assert.equal(renew.run(hauler()), false);
  world();
  const creep = hauler();
  assert.equal(renew.run(creep), true);
  Game.cpu.bucket = 5000;
  assert.equal(renew.run(creep), true);
  assert.equal(renew.serve(spawn, abroad()), true);
});

test('it does not ask without a room behind the neighbors, or with poor neighbors', () => {
  world();
  delete Memory.remote.HOME.FAR;
  assert.equal(renew.run(hauler()), false);
  world();
  Memory.remote.HOME = neighbors(1);
  assert.equal(renew.run(hauler()), false);
});

// Two spawns at level 7. The main one is the one with the lower id.
function twoSpawns(order, { level = 7, active = true } = {}) {
  world({ level });
  const main = Object.assign(spawn, { id: 'a', pos: { x: 10, y: 10 }, isActive: () => active });
  const second = { id: 'b', pos: { x: 30, y: 30 }, room, spawning: null, store: main.store, isActive: () => true };
  room.find = () => (order === 'main first' ? [main, second] : [second, main]);
  return { main, second };
}

test('a home with two spawns that may order does not renew', () => {
  for (const order of ['main first', 'second first']) {
    twoSpawns(order);
    assert.equal(renew.run(hauler()), false);
  }
});

test('with the other spawn off it waits at the main one, whichever is listed first', () => {
  for (const order of ['main first', 'second first']) {
    // Level 4 allows one spawn: with two, the one that is not active is off.
    const { main, second } = twoSpawns(order, { level: 4 });
    second.isActive = () => false;
    main.store.getFreeCapacity = () => 100;
    around = [];
    const creep = hauler();
    assert.equal(renew.run(creep), true);
    assert.equal(creep.paid, main);
    assert.deepEqual(around, [main.pos]);
  }
});

test('no request at a main spawn that is off', () => {
  twoSpawns('main first', { level: 4, active: false });
  assert.equal(renew.run(hauler()), false);
});

test('a request ends when a second spawn starts to order', () => {
  world({ level: 7 });
  const creep = hauler();
  assert.equal(renew.run(creep), true);
  const { main } = twoSpawns('main first');
  Game.creeps.h = creep;
  creep.room = room;
  assert.equal(renew.serve(main, abroad()), false);
  assert.equal(renew.run(creep), false);
  assert.equal(creep.memory.renew, undefined);
});

test('on a road an old hauler with a MOVE for each CARRY is replaced, and one built for roads is renewed', () => {
  const road = (carry) => ({ sources: [{ id: 's', distance: 60, haul: 60, perMove: 2, rate: 10, carry }] });
  world();
  const old = hauler('old', {}, 18);
  renew.run(old);
  assert.equal(renew.serve(spawn, road(18)), false);
  assert.equal(old.memory.noRenew, true);
  world();
  const lean = [...new Array(16).fill({ type: 'carry' }), ...new Array(8).fill({ type: 'move' })];
  renew.run(hauler('lean', { body: lean }));
  assert.equal(renew.serve(spawn, road(16)), true);
  // Where the road is gone it would crawl.
  world();
  const slow = hauler('slow', { body: [...lean, ...lean] });
  renew.run(slow);
  assert.equal(renew.serve(spawn, abroad(32)), false);
});
