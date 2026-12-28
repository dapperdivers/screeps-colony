const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

// Screeps modules load each other by bare name.
process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();
const forget = require('forget');

// A room we see: owned by us or not. Only `controller.my` is read.
const room = (my) => ({ controller: { my } });

// Sets the game and the memory, runs forget.run(), and returns the memory left behind.
function run({ rooms = {}, creeps = {}, memory = {} } = {}) {
  globalThis.Game = { rooms, creeps };
  globalThis.Memory = memory;
  forget.run();
  return Memory;
}

test('forgets the records of a room the colony no longer owns, in all three keys', () => {
  const after = run({
    rooms: { W1N1: room(true), W2N1: room(false) },
    memory: {
      remote: { W2N1: { W2N2: { seen: 1 } }, W1N1: { W1N2: { seen: 1 } } },
      homes: { W2N1: { at: { x: 1, y: 1 } }, W1N1: { at: { x: 2, y: 2 } } },
      situation: { W2N1: { posture: 'grow' }, W1N1: { posture: 'grow' } },
    },
  });
  assert.deepEqual(after.remote, { W1N1: { W1N2: { seen: 1 } } });
  assert.deepEqual(after.homes, { W1N1: { at: { x: 2, y: 2 } } });
  assert.deepEqual(after.situation, { W1N1: { posture: 'grow' } });
});

test('an owned room keeps its records, also one without a spawn', () => {
  const memory = {
    remote: { W1N1: { W1N2: { seen: 1 } } },
    homes: { W1N1: { at: { x: 2, y: 2 }, site: { x: 3, y: 3 } } },
    situation: { W1N1: { posture: 'wipe' } },
  };
  const after = run({ rooms: { W1N1: room(true) }, memory: structuredClone(memory) });
  assert.deepEqual(after, memory);
});

test('keeps the Memory.remote record of a lost home while one of its creeps lives', () => {
  const after = run({
    rooms: { W1N1: room(true), W2N1: room(false) },
    creeps: { miner: { memory: { role: 'remoteMiner', home: 'W2N1' } } },
    memory: {
      remote: { W2N1: { W2N2: { seen: 1 } } },
      homes: { W2N1: { at: { x: 1, y: 1 } } },
      situation: { W2N1: { posture: 'grow' } },
    },
  });
  assert.deepEqual(after.remote, { W2N1: { W2N2: { seen: 1 } } });
  assert.deepEqual(after.homes, {});
  assert.deepEqual(after.situation, {});
});

test('a creep of another home does not keep a lost home', () => {
  const after = run({
    rooms: { W1N1: room(true) },
    creeps: { hauler: { memory: { role: 'remoteHauler', home: 'W1N1' } } },
    memory: { remote: { W2N1: { W2N2: { seen: 1 } } } },
  });
  assert.deepEqual(after.remote, {});
});

test('with no room owned, everything goes once the creeps of the lost homes are dead', () => {
  const after = run({
    rooms: { W2N1: room(false) },
    memory: {
      remote: { W2N1: { W2N2: { seen: 1 } } },
      homes: { W2N1: { at: { x: 1, y: 1 } } },
      situation: { W2N1: { posture: 'grow' } },
    },
  });
  assert.deepEqual(after, { remote: {}, homes: {}, situation: {} });
});

test('no error, and nothing created, when the keys are missing', () => {
  const after = run({ rooms: { W1N1: room(true) }, memory: { stats: { rooms: {} } } });
  assert.deepEqual(after, { stats: { rooms: {} } });
});
