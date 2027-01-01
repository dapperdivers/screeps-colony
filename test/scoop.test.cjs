// Haulers take the small piles beside them in our rooms (#351).
const test = require('node:test');
const assert = require('node:assert/strict');
const { position } = require('./fakes.cjs');
Object.assign(globalThis, { FIND_SOURCES: 'sources' });
const economy = require('economy');
const remote = require('remote');
const hauler = require('role.hauler');

const near = (x, y) => ({ ...position(x, y), inRangeTo: (t, n) => position(x, y).getRangeTo(t) <= n });

// A hauler at 20,20 in a room of ours, a pile of 5 beside it, the controller at 40,40. Returns what it picked up.
function scoop({ role = 'hauler', rooms = 2, spawning = false, free = 50, held = 0, memory = {}, my = true, pile = {}, source = [5, 5], atSource = true, controller = [40, 40], left = 1500, distance = 40, closed = false } = {}) {
  const did = [];
  const found = { id: 'pile', resourceType: 'energy', amount: 5, ...pile, pos: near(...(pile.at || [21, 20])) };
  const mine = { pos: { ...position(2, 2), findInRange: (what) => (what === 'dropped' && atSource ? [{ amount: 60 }] : []) } };
  const owned = Object.fromEntries(Array.from({ length: rooms }, (_, i) => [`W${i}N0`, { controller: { my: true } }]));
  globalThis.Game = { rooms: owned, getObjectById: () => mine };
  globalThis.Memory = { remote: { W0N0: { W0N9: { sources: { far: { distance } } } } } };
  economy.sourceContainer = () => undefined;
  remote.closedTo = () => closed;
  hauler.scoop(/** @type {any} */ ({
    memory: { role, home: 'W0N0', room: 'W0N9', source: role === 'hauler' ? 'near' : 'far', working: false, ...memory },
    spawning,
    ticksToLive: left,
    pos: position(20, 20),
    room: {
      controller: { my, pos: position(...controller) },
      find: (what) => (what === 'dropped' ? [found] : what === 'sources' ? [{ pos: position(...source) }] : []),
    },
    store: { energy: held, getFreeCapacity: () => free },
    pickup: (target) => (did.push(target.id), 0),
  }));
  return did;
}

const TAKES = ['pile'];

test('a hauler of either kind takes a pile of 5 beside it, and no other role does', () => {
  assert.deepEqual(scoop(), TAKES);
  assert.deepEqual(scoop({ role: 'remoteHauler' }), TAKES);
  assert.deepEqual(scoop({ role: 'upgrader' }), []);
});

test('it leaves a pile at a source, at the drop spot, out of reach and one that is no energy', () => {
  assert.deepEqual(scoop({ source: [23, 20] }), []);
  assert.deepEqual(scoop({ source: [24, 20] }), TAKES);
  assert.deepEqual(scoop({ controller: [26, 20] }), []);
  assert.deepEqual(scoop({ controller: [27, 20] }), TAKES);
  assert.deepEqual(scoop({ pile: { at: [22, 20] } }), []);
  assert.deepEqual(scoop({ pile: { resourceType: 'H' } }), []);
});

test('nothing when full or spawning, in a room that is not ours, or with one room', () => {
  assert.deepEqual(scoop({ free: 0 }), []);
  assert.deepEqual(scoop({ spawning: true }), []);
  assert.deepEqual(scoop({ my: false }), []);
  assert.deepEqual(scoop({ rooms: 1 }), []);
});

test('an empty hauler stays empty where nothing lies at its source, and a loaded one takes the pile on its way', () => {
  assert.deepEqual(scoop({ atSource: false }), []);
  assert.deepEqual(scoop({ atSource: false, held: 20, memory: { working: true } }), TAKES);
  // It has just unloaded everything.
  assert.deepEqual(scoop({ atSource: false, memory: { working: true } }), []);
});

test('an empty hauler on its way to the terminal keeps its trip', () => {
  assert.deepEqual(scoop({ memory: { fetch: 'GH' } }), []);
});

test('an empty remote hauler too old for another trip, or with its room closed, stays empty', () => {
  assert.deepEqual(scoop({ role: 'remoteHauler', left: 79 }), []);
  assert.deepEqual(scoop({ role: 'remoteHauler', left: 80 }), TAKES);
  assert.deepEqual(scoop({ role: 'remoteHauler', closed: true }), []);
  assert.deepEqual(scoop({ role: 'remoteHauler', closed: true, held: 20, memory: { working: true } }), TAKES);
});

test('a throw in scoop leaves the creep its turn', () => {
  const turns = [];
  const stubs = { spawning: {}, roles: { run: (c) => turns.push(c.name) }, defense: {}, planner: {}, recovery: { act: () => false }, remote: {}, settle: {}, stats: { run() {} }, situation: {}, stay: { run: () => false }, totals: { begin() {}, end() {}, error() {} }, forget: { run() {} }, market: { look() {} }, scouting: { run() {} }, 'role.hauler': { scoop() { throw new Error('boom'); } } };
  for (const [id, exports] of Object.entries(stubs)) require.cache[require.resolve(id)] = /** @type {any} */ ({ exports });
  const { loop } = require('main');
  globalThis.Game = { time: 1, rooms: {}, creeps: { h: { name: 'h', memory: {} } } };
  globalThis.Memory = { creeps: {} };
  const log = console.log;
  const lines = [];
  console.log = (line) => lines.push(line);
  try {
    loop();
  } finally {
    console.log = log;
  }
  assert.deepEqual(turns, ['h']);
  assert.match(lines.join('\n'), /^ERROR h: Error: boom/);
});
