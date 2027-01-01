const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

// Screeps modules load each other by bare name.
process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();
Object.assign(globalThis, { OK: 0, FIND_MY_SPAWNS: 'spawns', Game: { time: 1, map: { describeExits: () => ({}) } }, Memory: {}, WORK: 'work', CARRY: 'carry', MOVE: 'move', CLAIM: 'claim', TOUGH: 'tough', RANGED_ATTACK: 'ranged_attack' });
const economy = require('../src/economy.js');
const remote = require('../src/remote.js');
const settle = require('../src/settle.js');
const survey = require('../src/survey.js');
const spawning = require('../src/spawning.js');

let rooms = 0;
// A room of 800 capacity at `energy`, with a creep of `role` alive. `at(t)` asks at tick t.
function standing({ energy = 750, role = 'hauler', spawns = [{ spawning: null }] } = {}) {
  const name = `R${++rooms}`;
  globalThis.Game = { time: 0, cpu: { bucket: 10000, limit: 20 }, rooms: {}, creeps: role ? { a: { memory: { role }, room: { name } } } : {} };
  const room = { name, energyAvailable: energy, energyCapacityAvailable: 800, find: () => spawns };
  const at = (time, now = room.energyAvailable) => {
    Game.time = time;
    room.energyAvailable = now;
    return economy.reachableCapacity(room);
  };
  return { room, at };
}

test('energy that stands still short of full for 150 ticks is all a room gets, until it holds more', () => {
  const { at } = standing();
  assert.equal(at(100), 800);
  assert.equal(at(249), 800);
  assert.equal(at(250), 750);
  assert.equal(at(251, 100), 750); // an order was paid
  assert.equal(at(260, 750), 750);
  assert.equal(at(270, 800), 800);
});

test('a room that is still filling up orders for a full one', () => {
  const { at } = standing();
  for (let t = 1; t <= 20; t++) assert.equal(at(t * 40, 300 + t * 20), 800);
});

test('a room judged too low forgets it, and holds its full capacity again', () => {
  const { at } = standing();
  at(0);
  assert.equal(at(150), 750);
  assert.equal(at(1649), 750);
  assert.equal(at(1650), 800);
  assert.equal(at(1669), 800);
  assert.equal(at(1670), 750); // and learns it again soon if it is still so
});

test('what it forgot is learned again in 20 ticks, another value takes 150', () => {
  const { at } = standing({ energy: 700 });
  at(0);
  at(150);
  assert.equal(at(1650), 800);
  assert.equal(at(1660, 750), 800);
  assert.equal(at(1809), 800);
  assert.equal(at(1810), 750);
});

test('a room that has held more forgets the value: it takes 150 ticks again', () => {
  const { at } = standing();
  at(0);
  at(150);
  assert.equal(at(160, 800), 800);
  assert.equal(at(170, 750), 800);
  assert.equal(at(319), 800);
  assert.equal(at(320), 750);
});

test('a room whose capacity rises forgets the limit at once', () => {
  const { room, at } = standing();
  at(0);
  assert.equal(at(150), 750);
  room.energyCapacityAvailable = 1300;
  assert.equal(at(200), 1300);
  assert.equal(at(219), 1300);
  assert.equal(at(220), 750); // it still stands there
});

test('without a creep that delivers there, nothing is learned before 300 ticks', () => {
  for (const role of [null, 'upgrader']) {
    const { at } = standing({ role });
    at(0);
    assert.equal(at(150), 800);
    assert.equal(at(299), 800);
    assert.equal(at(300), 750);
  }
});

test('never below 300, and nothing while every spawn is busy', () => {
  const low = standing({ energy: 250 });
  low.at(0);
  assert.equal(low.at(1000), 800);
  const busy = standing({ spawns: [{ spawning: {} }] });
  for (let t = 0; t <= 400; t += 10) assert.equal(busy.at(t), 800);
});

test('a colony without creeps still gets its harvester', () => {
  const { at } = standing({ energy: 300, role: null });
  at(0);
  const capacity = at(300);
  assert.equal(capacity, 300);
  const source = { id: 's', distance: 10, miners: 0, maxMiners: 3, missingWork: 5, energyPerTick: 0, carry: 0 };
  const next = spawning.nextCreep({ sources: [source], harvesters: 0, builders: 0, upgraders: 0, upgraderWork: 0, places: 3, energy: 300, pile: 0 }, capacity);
  assert.equal(next.role, 'harvester');
});

test('orders are sized by what the room gets', (t) => {
  const { room, at } = standing();
  at(0);
  at(150);
  room.controller = { level: 4, safeMode: 1000 };
  t.mock.method(remote, 'orderingSpawns', () => [{ spawning: null, spawnCreep: () => 0 }]);
  t.mock.method(remote, 'survey', () => ({ sources: [] }));
  t.mock.method(survey, 'survey', () => ({ sources: [{ id: 's', distance: 10, miners: 1, maxMiners: 1, missingWork: 0, energyPerTick: 10, carry: 100 }], harvesters: 0, builders: 0, upgraders: 1, upgraderWork: 20, places: 1, energy: 750, pile: 0 }));
  t.mock.method(settle, 'nextCreep', () => null);
  t.mock.method(remote, 'help', () => null);
  const asked = t.mock.method(remote, 'nextCreep', () => ({ role: 'scout', room: 'X', body: ['move'] }));
  t.mock.method(remote, 'ordered', () => {});
  spawning.run(room);
  assert.equal(asked.mock.calls[0].arguments[1], 750);
});
