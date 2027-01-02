const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { runScript } = require('./child.cjs');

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

test('forgets the records of a room the colony no longer owns, in every key', () => {
  const after = run({
    rooms: { W1N1: room(true), W2N1: room(false) },
    memory: {
      remote: { W2N1: { W2N2: { seen: 1 } }, W1N1: { W1N2: { seen: 1 } } },
      homes: { W2N1: { at: { x: 1, y: 1 } }, W1N1: { at: { x: 2, y: 2 } } },
      situation: { W2N1: { posture: 'grow' }, W1N1: { posture: 'grow' } },
      market: { W2N1: { next: 5, build: true }, W1N1: { next: 6 } },
    },
  });
  assert.deepEqual(after.market, { W1N1: { next: 6 } });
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

test('main.loop() drops the Memory.creeps entry of a dead creep and keeps a living one', () => {
  // The rest of the colony has no part in this.
  const stubs = { spawning: {}, roles: { run() {} }, defense: {}, planner: {}, recovery: { act: () => false }, remote: {}, settle: {}, stats: { run() {} }, situation: {}, outpost: { act: () => false } };
  for (const [id, exports] of Object.entries(stubs)) require.cache[require.resolve(id)] = /** @type {any} */ ({ exports });
  const { loop } = require('main');
  globalThis.Game = { time: 1, rooms: {}, creeps: { alive: { memory: {} } }, cpu: { getUsed: () => 0 } };
  globalThis.Memory = { creeps: { alive: { role: 'miner' }, dead: { role: 'miner' } } };
  const log = console.log;
  const lines = [];
  console.log = (line) => lines.push(line);
  try {
    loop();
  } finally {
    console.log = log;
  }
  assert.deepEqual(lines, []);
  assert.deepEqual(Object.keys(Memory.creeps), ['alive']);
});

// What a colony that had two homes leaves behind: one far away, and one beside the new home, with records of the rooms
// the new home will record. Its ways there are shorter than any the new home can find.
const LEFTOVERS = (() => {
  const source = { x: 10, y: 10, distance: 1, made: 1, path: '' };
  const mined = () => ({ scouts: 0, seen: 1, reach: 1, sources: { old: { ...source } } });
  const neighbors = { W0N2: mined(), W0N0: mined(), W1N1: mined(), W0N1: mined(), E1N1: { scouts: 0, seen: 1, taken: true, claimed: true } };
  const home = { at: { x: 20, y: 20 } };
  const held = { name: 'grow', why: 'old', last: 1 };
  const row = { rcl: 4, progress: 100, energy: 300, capacity: 800, hostiles: 0, ground: 5, decay: 1, stored: 9 };
  return {
    remote: { E0N1: neighbors, W9N9: { W9N8: mined() } },
    homes: { E0N1: home, W9N9: home },
    situation: { E0N1: held, W9N9: held },
    stats: { tick: 1, cpu: 1, bucket: 10000, creeps: 2, rooms: { E0N1: row, W9N9: row } },
    creeps: { oldMiner: { role: 'remoteMiner', home: 'E0N1', room: 'W0N1' }, oldHauler: { role: 'hauler' } },
  };
})();

// A colony on map 1, with that in its memory or with none. It has its own process, because a server keeps the one it is
// in alive.
const colony = (leftovers) => `
const path = require('path');
const { log } = console; // the server replaces it
const { ROOM, startColony } = require('./sim/world.cjs');
(async () => {
  let env, key;
  const { server, bot, errors } = await startColony({
    src: path.resolve('src'),
    seed: '1',
    prepare: async (world) => {
      const loaded = await world.load();
      env = loaded.env;
      key = env.keys.MEMORY + (await loaded.db.users.findOne({ username: 'colony' }))._id;
      if (${Boolean(leftovers)}) await env.set(key, ${JSON.stringify(JSON.stringify(leftovers || {}))});
    },
  });
  const before = JSON.parse((await env.get(key)) || '{}');
  await server.tick();
  const first = JSON.parse(await bot.memory);
  for (let i = 1; i < 1500; i++) await server.tick();
  const end = JSON.parse(await bot.memory);
  const { rcl, progress } = end.stats.rooms[ROOM];
  const result = JSON.stringify({ home: ROOM, before, first, end, result: { rcl, progress, creeps: end.stats.creeps, errors } });
  require('fs').writeFileSync(process.env.SIM_RESULT, result);
  log(result);
  process.exit(0);
})();`;

const simulate = async (leftovers) => {
  const options = { cwd: path.join(__dirname, '..'), maxBuffer: 64 * 1024 * 1024 };
  const { err, stdout, stderr } = await runScript(['-e', colony(leftovers)], options);
  if (err || stderr) throw err || new Error(stderr);
  return JSON.parse(stdout);
};

test('in the game, what two old homes left is gone after the first tick and costs the new colony nothing', async () => {
  const [fresh, respawned] = await Promise.all([simulate(null), simulate(LEFTOVERS)]);
  assert.deepEqual(fresh.before, {});
  assert.deepEqual(respawned.before, LEFTOVERS);
  // The check that fails without forget.js: the results below are the same without it.
  for (const run of [fresh, respawned]) {
    for (const memory of [run.first, run.end]) {
      for (const records of [memory.remote, memory.homes, memory.situation, memory.stats.rooms]) {
        assert.deepEqual(Object.keys(records || {}).filter((name) => name !== run.home), []);
      }
      for (const name of Object.keys(LEFTOVERS.creeps)) assert.equal((memory.creeps || {})[name], undefined, name);
    }
  }
  assert.deepEqual(respawned.result, fresh.result);
  assert.deepEqual(fresh.result.errors, []);
});

test('the rooms scouted are forgotten when no room is left, and kept while one is', () => {
  assert.deepEqual(run({ rooms: { W1N1: room(true) }, memory: { scouting: { W5N1: { seen: 1 } } } }).scouting, { W5N1: { seen: 1 } });
  assert.equal(run({ memory: { scouting: { W5N1: { seen: 1 } } } }).scouting, undefined);
});

test('the visits and the gaps are forgotten when no room is left', () => {
  const memory = { intruders: [{ room: 'W5N1' }], unmined: { W5N1: { s0: { at: 1, noted: 0 } } } };
  assert.deepEqual(run({ rooms: { W1N1: room(true) }, memory: structuredClone(memory) }), memory);
  assert.deepEqual(run({ memory }), {});
});
