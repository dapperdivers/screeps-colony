const test = require('node:test');
const assert = require('node:assert/strict');
const { position } = require('./fakes.cjs');
const stay = require('stay');

globalThis.RoomPosition = class {
  constructor(x, y, roomName) {
    Object.assign(this, { x, y, roomName });
  }
};
const mine = { name: 'W1N1', controller: { my: true } };
const second = { name: 'W2N1', controller: { my: true } };
const highway = { name: 'W0N1' };

function creep(memory, room, x = 25, y = 25) {
  const moves = [];
  const fake = { memory, room, pos: position(x, y), moves, moveTo: (target, opts) => (moves.push([target.roomName, opts]), 0) };
  return fake;
}

// One tick: what the creep did, and whether its role still runs.
function step(c, rooms = [mine, second]) {
  globalThis.Game = { rooms: Object.fromEntries(rooms.map((r) => [r.name, r])) };
  return stay.run(c);
}

test('a home creep remembers the room we own that it first acts in', () => {
  const c = creep({ role: 'builder' }, second);
  assert.equal(step(c), false);
  assert.equal(c.memory.base, 'W2N1');
});

test('a creep of another role is left alone', () => {
  for (const role of ['settler', 'claimer', 'scout', 'remoteMiner', 'remoteHauler', 'reserver', 'fighter']) {
    const c = creep({ role }, highway);
    assert.equal(step(c), false);
    assert.deepEqual(c.memory, { role });
  }
});

test('outside its room a home creep does nothing but walk back, also in another room of ours', () => {
  for (const role of ['miner', 'hauler', 'upgrader', 'builder', 'harvester']) {
    for (const room of [highway, second]) {
      const c = creep({ role, base: 'W1N1' }, room, 0, 28);
      assert.equal(step(c), true);
      assert.deepEqual(c.moves, [['W1N1', { range: 20, reusePath: 10 }]]);
    }
  }
});

test('a creep that comes back steps off the exit, and its paths stay in the room until it is off the edge', () => {
  const c = creep({ role: 'builder', base: 'W1N1' }, highway, 0, 28);
  step(c);
  Object.assign(c, { room: mine, pos: position(49, 28) });
  assert.equal(step(c), true);
  assert.deepEqual(c.moves.at(-1), ['W1N1', { range: 20, reusePath: 0, maxRooms: 1 }]);

  c.pos = position(48, 28);
  assert.equal(step(c), false);
  c.moveTo({ roomName: 'site' }, { range: 3 });
  assert.deepEqual(c.moves.at(-1), ['site', { range: 3, maxRooms: 1 }]);

  const later = creep(c.memory, mine, 40, 28);
  assert.equal(step(later), false);
  assert.equal(later.memory.back, undefined);
  later.moveTo({ roomName: 'site' }, { range: 3 });
  assert.deepEqual(later.moves.at(-1), ['site', { range: 3 }]);
});

test('a room that is no longer ours is forgotten, and the creep takes the one it is in', () => {
  const c = creep({ role: 'hauler', base: 'W3N3', back: true }, mine);
  assert.equal(step(c), false);
  assert.deepEqual(c.memory, { role: 'hauler', base: 'W1N1' });
});

test('without a room of its own, a creep in a room without a controller does nothing', () => {
  for (const memory of [{ role: 'builder' }, { role: 'builder', base: 'W3N3' }]) {
    const c = creep(memory, highway);
    assert.equal(step(c), true);
    assert.deepEqual(c.moves, []);
    assert.equal(c.memory.base, undefined);
  }
});

// The whole loop: before the rule, the builder upgraded a controller that isn't there and threw.
test('a builder that walked into a room without a controller throws nothing', (t) => {
  const c = creep({ role: 'builder', base: 'W1N1' }, { ...highway, find: () => [] }, 0, 28);
  c.store = { energy: 0, getFreeCapacity: () => 50 };
  globalThis.Game = { rooms: {}, creeps: { builder: c }, time: 1, cpu: { getUsed: () => 0, bucket: 10000 }, gcl: { level: 1 } };
  Game.rooms.W1N1 = mine;
  globalThis.Memory = { creeps: { builder: c.memory } };
  mine.find = () => [];
  const logged = [];
  t.mock.method(console, 'log', (line) => logged.push(line));
  require('main').loop();
  assert.deepEqual(logged.filter((line) => line.startsWith('ERROR builder')), []);
  assert.deepEqual(c.moves, [['W1N1', { range: 20, reusePath: 10 }]]);
});
