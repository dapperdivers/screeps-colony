const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

// Screeps modules load each other by bare name.
process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();

Object.assign(globalThis, {
  WORK: 'work', CLAIM: 'claim', TOUGH: 'tough', ATTACK: 'attack', RANGED_ATTACK: 'ranged_attack', HEAL: 'heal', MOVE: 'move', CARRY: 'carry',
  OK: 0, RESOURCE_ENERGY: 'energy', CREEP_LIFE_TIME: 1500, FIND_MY_SPAWNS: 'spawns', LOOK_CREEPS: 'creep',
  BODYPART_COST: { carry: 50, move: 50 },
});
const economy = require('economy');
const remote = require('remote');
const renew = require('renew');

// The tiles around the spawn at 10,10. The creep starts on the first one.
const tile = (x, y) => ({ x, y, lookFor: () => [] });
economy.openAround = () => [tile(11, 10), tile(11, 11), tile(9, 9)];
economy.dropSpot = () => ({ x: 20, y: 20 });
economy.dropRing = () => ({ haulers: [] });
remote.growing = () => true;
remote.spread = () => false;

let spawn;
let room;
function world({ level = 4, spawns = true } = {}) {
  spawn = { pos: {}, room: null, spawning: null, renewed: [], store: { energy: 300, getFreeCapacity: () => 0 }, renewCreep: (c) => (spawn.renewed.push(c.name), 0) };
  room = { name: 'HOME', controller: { level }, energyCapacityAvailable: 1300, find: () => (spawns ? [spawn] : []) };
  spawn.room = room;
  globalThis.Game = { time: 1000, creeps: {} };
  globalThis.Memory = { remote: {} };
}
const hauler = (name = 'h', over = {}, pairs = 13) => {
  const creep = {
    name, room, ticksToLive: 300, hits: 2600, hitsMax: 2600, moves: [],
    body: [...new Array(pairs).fill({ type: 'carry' }), ...new Array(pairs).fill({ type: 'move' })],
    memory: { role: 'remoteHauler', home: 'HOME', room: 'EAST', source: 's', working: true },
    pos: { x: 11, y: 10, isNearTo: () => true, getRangeTo: (t) => Math.max(Math.abs(t.x - 11), Math.abs(t.y - 10)) },
    moveTo(t) { this.moves.push(t); },
    transfer: () => 0,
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
  Memory.remote = { HOME: { EAST: { sources: { s: { path: [['HOME', '11101111']] } } } } };
  const creep = hauler();
  assert.equal(renew.run(creep), true);
  assert.deepEqual([creep.moves[0].x, creep.moves[0].y], [9, 9]);
  world();
  const full = economy.openAround;
  economy.openAround = () => [tile(11, 10)];
  assert.equal(renew.run(hauler()), false);
  economy.openAround = full;
});
