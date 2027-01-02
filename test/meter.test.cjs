const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { run } = require('./child.cjs');
const { carryOf, watchKeepers, watchMined, addBucket, bucketOk, countActions, lastPerTick, lateSources, nextBucket, onCurve, startMeter, watchActions, watchGrowth, watchYoung, watchLosses, watchReasons, watchRemote, watchSpawn, watchTotals } = require('../sim/meter.cjs');

const root = path.join(__dirname, '..');
const NO_CONTROLLERS = { common: { storage: { db: { 'rooms.objects': { find: async () => [] } } } } };

test('every intent counts once, each entry of a list counts, and say and pull are free', () => {
  const intents = {
    creep1: { move: { direction: 1 }, harvest: { id: 'a' }, say: { message: 'hi' }, pull: { id: 'b' } },
    room: { createConstructionSite: [{ x: 1 }, { x: 2 }, { x: 3 }] },
  };
  assert.equal(countActions(intents), 5);
  assert.equal(countActions(intents, 'move'), 1);
  assert.equal(countActions({ a: { move: {} }, b: { move: {}, harvest: {} } }, 'move'), 2);
  assert.equal(countActions(undefined, 'move'), 0);
  // A tick that the engine skipped, because the bucket was empty.
  assert.equal(countActions(undefined), 0);
});

test('the bucket gets the limit and pays for actions and creeps, rounded up, between 0 and 10,000', () => {
  assert.equal(nextBucket(5000, 20, 0, 0), 5020);
  assert.equal(nextBucket(5000, 20, 100, 50), 4995); // 20 + 5 CPU
  assert.equal(nextBucket(5000, 20, 1, 1), 5019); // 0.3 is rounded up
  assert.equal(nextBucket(5000, 20, 3, 4), 5019); // 0.2 * 3 + 0.1 * 4 is 1, not a hair more
  assert.equal(nextBucket(10000, 20, 10, 10), 10000);
  assert.equal(nextBucket(5, 20, 1000, 0), 0);
  // 120 actions and 40 creeps cost 28 a tick, so the bucket falls by 8 of them.
  let bucket = 10000;
  for (let i = 0; i < 100; i++) bucket = nextBucket(bucket, 20, 120, 40);
  assert.equal(bucket, 9200);
});

test('the hook sets the bucket from what the bot did, and keeps the driver\'s value for a tick the engine cut', async () => {
  const { config } = require('@screeps/driver');
  const user = { _id: 'u', cpu: 20, cpuAvailable: 10000 };
  const db = {
    users: { findOne: async () => ({ ...user }), update: async (query, { $set }) => Object.assign(user, $set) },
    'rooms.objects': { count: async () => 40 },
  };
  let others = 0;
  const server = { common: { storage: { db } }, afterTick: async () => others++ };
  const bot = { id: 'u', username: 'colony', get cpuAvailable() { return Promise.resolve(user.cpuAvailable); } };
  const listeners = config.listeners('runnerLoopStage');
  await addBucket(server, bot);
  const run = (username, actions, error) => config.emit('runnerLoopStage', 'saveResultStart',
    { username, error, intentsList: { a: { build: new Array(actions).fill({}) } } });
  const tick = async (driverValue, ...runs) => {
    for (const args of runs) run(...args);
    user.cpuAvailable = driverValue; // what the driver charged, by the clock
    await server.afterTick();
    return user.cpuAvailable;
  };
  try {
    // A raider's actions are not the bot's.
    assert.equal(await tick(123, ['colony', 120], ['raider', 500]), 9992);
    assert.equal(await tick(9999, ['colony', 120]), 9984);
    assert.equal(await tick(9500, ['colony', 0, 'Script execution timed out: CPU time limit reached']), 9500);
    assert.equal(await tick(-30, ['colony', 0, 'Script execution timed out.']), 0);
    assert.equal(await tick(7, ['colony', 0, 'TypeError: x']), 16);
    assert.equal(others, 5);
  } finally {
    for (const added of config.listeners('runnerLoopStage')) if (!listeners.includes(added)) config.removeListener('runnerLoopStage', added);
  }
});

test('lowBucketTicks counts the ticks after which the bucket is below 5,000', async () => {
  const { config } = require('@screeps/driver');
  const listeners = config.listeners('runnerLoopStage');
  let bucket = 10000;
  const bot = { get memory() { return Promise.resolve('{}'); }, get cpuAvailable() { return Promise.resolve(bucket); } };
  try {
    const meter = await startMeter(bot, NO_CONTROLLERS);
    // Under 10 ticks, so that the meter never reads the creeps.
    for (bucket of [9000, 5000, 4999, 0, 6000, 100]) await meter.tick({}, false);
    const { lowBucketTicks, bucketMin } = meter.result();
    assert.deepEqual([lowBucketTicks, bucketMin], [3, 0]);
  } finally {
    for (const added of config.listeners('runnerLoopStage')) if (!listeners.includes(added)) config.removeListener('runnerLoopStage', added);
  }
});

test('a raid is a room that closes, and every closed room counts in every tick', () => {
  const memory = (a, b) => ({ remote: { W0N1: { W0N2: { hostile: a }, E0N1: { hostile: b }, W1N1: null } } });
  const watch = watchRemote(memory(5, undefined)); // closed before the run, so no new raid
  for (const [a, b] of [[6, undefined], [undefined, undefined], [undefined, 8], [9, 9], [9, 10], [undefined, undefined], [12, undefined]]) watch.read(memory(a, b));
  assert.deepEqual(watch.seen, { remoteRaids: 3, closedTicks: 7 });
});

test('a colony without Memory.remote has no raids', () => {
  const watch = watchRemote({});
  watch.read({ stats: {} });
  assert.deepEqual(watch.seen, { remoteRaids: 0, closedTicks: 0 });
});

test('a source waits for a late miner: one older than its way, with none beside it', () => {
  const memory = (extra = {}) => ({
    creeps: { a: { role: 'remoteMiner', home: 'H', room: 'E', source: 's' }, b: { role: 'remoteMiner', home: 'H', room: 'E', source: 's' } },
    remote: { H: { E: { sources: { s: { x: 10, y: 10, distance: 60 } }, ...extra } } },
  });
  const body = (work, move, carry = 0) => [['work', work], ['move', move], ['carry', carry]].flatMap(([type, n]) => new Array(n).fill({ type }));
  // Alive for `age` ticks at tick 5000.
  const miner = (name, x, room, age, parts = body(3, 2, 8)) => ({ name, x, y: 10, room, ageTime: 5000 + 1500 - age, body: parts });
  const late = (creeps, extra) => lateSources(memory(extra), creeps, 5000);
  // 2 ticks a tile for 3 WORK on 2 MOVE, and 50 to spare.
  assert.equal(late([miner('a', 0, 'E', 170)]), 0);
  assert.equal(late([miner('a', 0, 'E', 171)]), 1);
  assert.equal(late([miner('a', 9, 'H', 171)]), 1, 'at the same place in another room');
  assert.equal(late([miner('a', 9, 'E', 900)]), 0, 'beside it');
  assert.equal(late([miner('a', 9, 'E', 900), miner('b', 0, 'E', 900)]), 0, 'a relief miner waits');
  assert.equal(late([miner('a', 0, 'E', 300, body(5, 1))]), 0, 'few MOVE is slow, not late');
  assert.equal(late([miner('a', 0, 'E', 900)], { hostile: 1 }), 0, 'closed');
  assert.equal(late([miner('a', 0, 'E', 900)], { taken: true }), 0, 'closed');
  assert.equal(late([{ ...miner('a', 0, 'E', 900), spawning: true }]), 0);
  assert.equal(late([]), 0, 'nobody lives');
});

const waiting = (record) => ({
  creeps: { a: { role: 'remoteMiner', home: 'H', room: 'E', source: 's' } },
  remote: { H: { E: { sources: { s: { x: 10, y: 10, distance: 60, ...record.source } }, ...record.room } } },
});
// Born at tick 4000, with 3 WORK on 2 MOVE, far from its source.
const slow = [{ name: 'a', x: 0, y: 10, room: 'E', ageTime: 5500, body: ['work', 'work', 'work', 'move', 'move'].map((type) => ({ type })) }];

test('the way of a miner goes by the cost of the path, not by the mean of the way out and back', () => {
  // 40 tiles at a distance of 60 cost 80: swamp. 2 ticks each, and 50 to spare.
  const memory = waiting({ source: { path: [['H', '0000'.repeat(10)], ['E', '0000'.repeat(30)]] } });
  assert.equal(lateSources(memory, slow, 4210), 0);
  assert.equal(lateSources(memory, slow, 4211), 1);
});

test('a miner of a room that was closed has its whole way again from the tick the room opens', () => {
  const seen = { shut: new Set(), opened: {} };
  assert.equal(lateSources(waiting({ room: { hostile: 4500 } }), slow, 4500, seen), 0);
  const open = waiting({});
  assert.equal(lateSources(open, slow, 5000, seen), 0);
  assert.equal(lateSources(open, slow, 5170, seen), 0);
  assert.equal(lateSources(open, slow, 5171, seen), 1);
});

// Runs a simulator that must refuse its arguments. run() rejects when it crashes, so that the signal is named.
async function refuses(script, args, message) {
  const { err, stderr } = await run([path.join(root, 'sim', script), '100', ...args], { cwd: root });
  assert.equal(err && err.code, 2, script);
  assert.match(stderr, message, script);
}

test('--wide without a map exits 2', async () => {
  for (const script of ['run.cjs', 'inspect.cjs']) {
    await refuses(script, ['--wide'], /--wide needs --map/);
  }
});

test('--poor without a map, or with --wide or a scenario, exits 2', async () => {
  for (const [script, args, message] of [
    ['run.cjs', ['--poor'], /--poor needs --map/],
    ['run.cjs', ['--map', '1', '--poor', '--wide'], /--poor cannot be combined with --wide/],
    ['run.cjs', ['--map', '1', '--poor', '--scenario', 'raid'], /--poor cannot be combined with --scenario/],
    ['run.cjs', ['--map', '1', '--reserved'], /--reserved needs --poor/],
    ['inspect.cjs', ['--map', '1', '--reserved'], /--reserved needs --poor/],
    ['inspect.cjs', ['--poor'], /--poor needs --map/],
    ['run.cjs', ['--map', '1', '--split'], /--split needs --poor/],
    ['inspect.cjs', ['--map', '1', '--split'], /--split needs --poor/],
    ['run.cjs', ['--map', '1', '--lapse'], /--lapse needs --poor/],
    ['run.cjs', ['--map', '1', '--poor', '--reserved', '--lapse'], /--lapse cannot be combined with --reserved/],
    ['inspect.cjs', ['--map', '1', '--lapse'], /--lapse needs --poor/],
    ['inspect.cjs', ['--map', '1', '--poor', '--reserved', '--lapse'], /--lapse cannot be combined with --reserved/],
    ['run.cjs', ['--contest', '6700'], /--contest needs --map/],
    ['inspect.cjs', ['--contest', '6700'], /--contest needs --map/],
    ['run.cjs', ['--map', '1', '--contest', '5', '--scenario', 'raid'], /--contest cannot be combined with --scenario/],
    ['run.cjs', ['--map', '1', '--poor', '--contest', 'x'], /--contest needs a tick/],
    ['inspect.cjs', ['--map', '1', '--poor', '--lapse', '--contest', '5'], /--contest cannot be combined/],
    ['inspect.cjs', ['--map', '1', '--poor', '--wide'], /--poor cannot be combined with --wide/],
  ]) {
    await refuses(script, args, message);
  }
});

test('closed ticks are split by why, add up, and the reason goes on while nobody is there', () => {
  const closed = (record) => ({ remote: { HOME: { EAST: { hostile: 1, ...record } } } });
  const reasons = watchReasons();
  const remote = watchRemote({});
  const read = (memory, armed, time = 10) => {
    reasons.read(memory, { EAST: armed }, time);
    remote.read(memory);
  };
  read(closed(), [{ id: 'i', npc: true }, { id: 'p' }]);
  read(closed(), []);
  read(closed({ hurtBy: { p: 100 } }), [{ id: 'p' }]);
  read(closed(), []);
  read(closed({ hurtBy: { p: 5 } }), [{ id: 'p' }]);
  read({ remote: { HOME: { EAST: {} } } }, [{ id: 'p' }]);
  read(closed(), []);
  assert.deepEqual(reasons.seen, { invaders: 2, hurt: 2, unhurt: 2 });
  assert.equal(remote.seen.closedTicks, 6);
});

test('the spawn is busy while home makes a creep, and each new creep of home counts its parts once', () => {
  const spawn = watchSpawn('H', ['old']);
  const creep = (name, room, parts, spawning) => ({ name, room, spawning, body: new Array(parts).fill({ type: 'move' }) });
  const memory = { creeps: { old: { role: 'miner' }, a: { role: 'remoteHauler', home: 'H' }, scout: { role: 'scout', home: 'H' }, b: { role: 'miner' }, far: { role: 'miner', home: 'R' } } };
  spawn.read(memory, [creep('old', 'H', 5), creep('a', 'H', 6, true), creep('far', 'R', 9, true)]);
  spawn.read(memory, [creep('a', 'E', 6), creep('scout', 'E', 1), creep('b', 'H', 3)]);
  spawn.read(memory, []);
  assert.deepEqual(spawn.result(2000), { spawnBusy: 0.33, renewTicks: 0, spawnParts: { remoteHauler: 3, scout: 1, miner: 2 } });
  // Roles that round to nothing are left out.
  assert.deepEqual(spawn.result(100000).spawnParts, {});
});

test('a spawn that works half the time gives 0.5, and the spawn of a second room does not count', () => {
  const spawn = watchSpawn('H', []);
  const creep = (name, room, spawning) => ({ name, room, spawning, body: [{ type: 'move' }] });
  const memory = { creeps: { a: { role: 'miner', home: 'H' }, far: { role: 'miner', home: 'R' } } };
  spawn.read(memory, [creep('a', 'H', true), creep('far', 'R', true)]);
  spawn.read(memory, [creep('a', 'H', false), creep('far', 'R', true)]);
  assert.deepEqual(spawn.result(1000), { spawnBusy: 0.5, renewTicks: 0, spawnParts: { miner: 1 } });
});

test('a renewal counts for a creep of this home only, wherever it stands', () => {
  const spawn = watchSpawn('H', ['ours', 'theirs']);
  const creep = (name, ageTime) => ({ name, room: 'H', ageTime, body: new Array(6).fill({ type: 'move' }) });
  const memory = { creeps: { ours: { role: 'remoteHauler', home: 'H' }, theirs: { role: 'remoteHauler', home: 'R' } } };
  // A renewal of 6 parts adds 100 ticks to a life.
  spawn.read(memory, [creep('ours', 1500), creep('theirs', 1500)]);
  spawn.read(memory, [creep('ours', 1500), creep('theirs', 1700)]);
  assert.equal(spawn.result(1000).renewTicks, 0);
  spawn.read(memory, [creep('ours', 1800), creep('theirs', 1700)]);
  assert.equal(spawn.result(1000).renewTicks, 3);
});

// A creep of each of six roles, one without a role, and a tower.
const CHARGED = {
  h1: { move: {}, harvest: {}, say: {}, pull: {} },
  h2: { move: {} },
  t1: { attack: [{}, {}] },
  room: { createConstructionSite: [{}] },
  a: { move: {}, harvest: {}, transfer: {}, drop: {}, pickup: {}, repair: {} },
  b: { move: {}, harvest: {}, transfer: {}, drop: {}, pickup: {} },
  c: { move: {}, harvest: {}, transfer: {}, drop: {} },
  d: { move: {}, harvest: {}, transfer: {} },
  e: { move: {}, harvest: {} },
  f: { move: {} },
  g: { say: {} },
};
const CHARGED_CREEPS = ['h1', 'h2', 'a', 'b', 'c', 'd', 'e', 'f', 'g'].map((_id) => ({ _id, name: `n${_id}` }));
const CHARGED_MEMORY = { creeps: Object.fromEntries(Object.entries({ h1: 'hauler', h2: 'hauler', a: 'miner', b: 'upgrader', c: 'builder', d: 'scout', e: 'fighter', g: 'scout' }).map(([id, role]) => [`n${id}`, { role }])) };

test('actions are charged to the role of the creep, and add up to all that countActions counts', () => {
  const charged = watchActions();
  charged.count(CHARGED);
  charged.count(undefined);
  // The roles may come after the actions, and a creep that died, with its memory gone, keeps its role.
  charged.creeps(CHARGED_CREEPS, CHARGED_MEMORY);
  charged.creeps(CHARGED_CREEPS.slice(0, 1), {});
  // `other` (the tower and the room, 3 actions) is not listed, and only five roles are.
  assert.deepEqual(Object.entries(charged.top(2)), [['miner', 3], ['upgrader', 2.5], ['builder', 2], ['hauler', 1.5], ['scout', 1.5]]);
  const lines = charged.lines(1);
  assert.equal(lines[0], 'Actions per tick by role');
  assert.ok(lines.includes('  hauler             3.000  move 2.000, harvest 1.000'), lines.join('\n'));
  assert.ok(lines.includes('  other              3.000  attack 2.000, createConstructionSite 1.000'), lines.join('\n'));
  assert.ok(lines.some((l) => /^  unknown +1\.000  move 1\.000$/.test(l)), lines.join('\n'));
  const sum = lines.slice(1, -1).reduce((total, line) => total + Number(line.trim().split(/ +/)[1]), 0);
  assert.equal(sum, countActions(CHARGED));
  assert.equal(lines.at(-1), `  actions per tick${countActions(CHARGED).toFixed(3).padStart(8)}`);
});

test('the meter has actionsByRole only when asked, with the roles of the creeps of the warm-up', async () => {
  const { config } = require('@screeps/driver');
  const listeners = config.listeners('runnerLoopStage');
  let creeps = CHARGED_CREEPS;
  const server = { common: { storage: { db: { 'rooms.objects': { find: async (query) => (query.$and[0].type === 'creep' ? creeps : []) } } } } };
  const bot = { get memory() { return Promise.resolve(JSON.stringify(CHARGED_MEMORY)); }, get cpuAvailable() { return Promise.resolve(10000); } };
  try {
    const asked = await startMeter(bot, server, 'H', { byRole: true });
    const unasked = await startMeter(bot, server, 'H');
    creeps = []; // all die before the first sample
    config.emit('runnerLoopStage', 'saveResultStart', { intentsList: CHARGED });
    await asked.tick({}, false);
    await unasked.tick({}, false);
    assert.deepEqual(Object.keys(asked.result().actionsByRole), ['miner', 'upgrader', 'builder', 'hauler', 'scout']);
    assert.equal('actionsByRole' in unasked.result(), false);
  } finally {
    for (const added of config.listeners('runnerLoopStage')) if (!listeners.includes(added)) config.removeListener('runnerLoopStage', added);
  }
});

test('a lowest bucket of 999 fails, and 1,000 passes', () => {
  assert.equal(bucketOk(999), false);
  assert.equal(bucketOk(1000), true);
});

test('movesPerTick counts the move intents on the ticks of actionsPerTick', async () => {
  const { config } = require('@screeps/driver');
  const listeners = config.listeners('runnerLoopStage');
  const bot = { get memory() { return Promise.resolve('{}'); }, get cpuAvailable() { return Promise.resolve(10000); } };
  try {
    const meter = await startMeter(bot, NO_CONTROLLERS);
    const tick = async (intentsList) => {
      config.emit('runnerLoopStage', 'saveResultStart', { intentsList });
      await meter.tick({}, false);
    };
    await tick({ a: { move: {}, harvest: {} }, b: { move: {} } });
    await tick({ a: { build: {} } });
    await tick(undefined);
    const { actionsPerTick, movesPerTick } = meter.result();
    assert.deepEqual([actionsPerTick, movesPerTick], [1.333, 0.667]);
  } finally {
    for (const added of config.listeners('runnerLoopStage')) if (!listeners.includes(added)) config.removeListener('runnerLoopStage', added);
  }
});

test('the growth of a colony is the first tick of each level and each further room, without what it starts with', () => {
  const at = (room, level) => ({ room, level });
  const growth = watchGrowth('H', [at('H', 1)]);
  growth.read([at('H', 1)], 10);
  assert.deepEqual(growth.result(), {});
  growth.read([at('H', 2)], 640);
  growth.read([at('H', 4), at('R', 1)], 2310); // two levels between two reads
  growth.read([at('H', 3)], 3000); // a lost level and room keep their first tick
  growth.read([at('H', 4), at('R', 2), at('S', 1)], 4000);
  assert.deepEqual(growth.result(), { levelAt: { 2: 640, 3: 2310, 4: 2310 }, roomsAt: { R: 2310, S: 4000 } });
  growth.read([at('H', 4), at('R', 2), at('S', 1)], 5000, { H: 1, R: 1 });
  growth.read([at('H', 4), at('R', 2), at('S', 1)], 6000, { H: 1, R: 2, X: 1 });
  assert.deepEqual(growth.result().spawnsAt, { R: 5000 }); // the first spawn of each, home's left out

  const two = watchGrowth('H', [at('H', 4), at('R', 1)]);
  two.read([at('H', 4), at('R', 3)], 10);
  assert.deepEqual(two.result(), {});
  two.read([at('H', 5)], 20);
  assert.deepEqual(two.result(), { levelAt: { 5: 20 } });
});

test('a run longer than 20,000 ticks has its energy every 10,000 ticks', () => {
  const points = (ticks) => Array.from({ length: ticks }, (_, i) => i + 1).filter((tick) => onCurve(tick, ticks));
  assert.deepEqual(points(20000), []);
  assert.deepEqual(points(25000), [10000, 20000]);
  assert.deepEqual(points(60000), [10000, 20000, 30000, 40000, 50000, 60000]);
});

test('a later ageTime counts as renew ticks of the spawn, by the size of the creep', () => {
  const spawn = watchSpawn('H', []);
  const creep = (ageTime) => ({ name: 'a', room: 'H', ageTime, body: new Array(20).fill({ type: 'move' }) });
  for (const ageTime of [2000, 2000, 2300, 2300]) spawn.read({}, [creep(ageTime)]);
  assert.equal(spawn.result(1000).renewTicks, 10);
});

test('with two spawns, spawnBusy is the share of their time', () => {
  const spawn = watchSpawn('H', []);
  const creep = (name, spawning, room = 'H') => ({ name, room, spawning, body: [{ type: 'move' }] });
  spawn.read({}, [creep('a', true), creep('b', true)], 2);
  spawn.read({}, [creep('c', true), creep('far', true, 'R')], 2);
  spawn.read({}, [creep('d', false)], 2);
  spawn.read({}, [], 0); // both lost
  assert.equal(spawn.result(1000).spawnBusy, 0.38);
});

test('mined energy is what the sources lose, not what a lapsed reservation takes from them', () => {
  const mined = watchMined();
  const source = (_id, room, energy, energyCapacity) => ({ _id, room, energy, energyCapacity });
  mined.read([source('a', 'W0N1', 3000, 3000), source('b', 'W0N2', 3000, 3000)]);
  mined.read([source('a', 'W0N1', 2990, 3000), source('b', 'W0N2', 1500, 1500)]);
  mined.read([source('a', 'W0N1', 3000, 3000), source('b', 'W0N2', 1494, 1500)]);
  assert.deepEqual([mined.mined, mined.total()], [{ W0N1: 10, W0N2: 6 }, 16]);
});

test('the CARRY parts count of every role that hauls', () => {
  const creep = (name, ...types) => ({ name, body: types.map((type) => ({ type })) });
  const creeps = [creep('a', 'carry', 'carry', 'move'), creep('b', 'carry', 'work'), creep('c', 'carry')];
  assert.equal(carryOf(creeps, { creeps: { a: { role: 'remoteHauler' }, b: { role: 'builder' }, c: { role: 'hauler' } } }), 3);
});

test('a keeper that is gone was killed, one its lair replaced was not, and ours are lost only beside one', () => {
  const watch = watchKeepers('me');
  const keeper = (_id, name, ageTime = 1500) => ({ _id, name, user: '3', x: 10, y: 10, ageTime });
  const mine = (_id, x, ageTime = 1500) => ({ _id, name: _id, user: 'me', x, y: 10, ageTime });
  watch.read([keeper('1', 'KeeperA'), keeper('2', 'KeeperB'), keeper('4', 'KeeperC', 101), mine('a', 12), mine('b', 30), mine('c', 12, 101)], [mine('a'), mine('b'), mine('c')], 100);
  watch.read([keeper('3', 'KeeperA')], [], 101);
  // KeeperC died of old age.
  assert.deepEqual(watch.seen, { keepersKilled: 1, keeperLosses: 1 });
});

test('the rows of the remote rooms count from the start of the run, also when one begins, starts again or goes', () => {
  const row = (since, mined, none = 0) => ({ since, home: 'A', sources: 2, mined, lapsed: 0, closed: 0, unreserved: 0, onWay: 1, none });
  const memory = (home, remote, rows, since = 1) => ({ stats: { totals: { since, harvested: { home, remote }, remote: rows } } });
  const totals = watchTotals(memory(100, 1000, { B: row(5, 700, 3) }));
  totals.read(memory(110, 1020, { B: row(5, 720, 3), C: row(50, 0) }));
  totals.read(memory(120, 1050, { B: row(5, 730, 4), C: row(50, 20) }));
  totals.read(memory(120, 1060, { C: row(90, 5) })); // B was claimed, C's row was damaged
  assert.deepEqual(totals.result(10), { minedHome: 2, minedAway: 6, remote: { B: [2, 30, 0, 0, 0, 0, 1], C: [2, 25, 0, 0, 0, 2, 0] } });
  // All of the totals started again.
  totals.read(memory(5, 10, {}, 200));
  assert.deepEqual([totals.result(10).minedHome, totals.result(10).minedAway], [2.5, 7]);
  // A colony from before the rows, and another bot.
  const old = watchTotals({ stats: { totals: { since: 1, harvested: { home: 1, remote: 2 } } } });
  assert.deepEqual(old.result(10), { minedHome: 0, minedAway: 0 });
  assert.deepEqual(watchTotals({}).result(10), {});
});

test('lastPerTick is the energy per tick of the last 5,000 ticks of a curve, and a shorter curve has none', () => {
  // 1 per tick for 3,000 ticks, then 3 per tick.
  const energy = [1000, 2000, 3000, 6000, 9000, 12000, 15000, 18000];
  assert.deepEqual(lastPerTick({ step: 1000, energy }), { lastPerTick: 3 });
  assert.deepEqual(lastPerTick({ step: 1000, energy: energy.slice(0, 5) }), { lastPerTick: 1.8 });
  assert.deepEqual(lastPerTick({ step: 1000, energy: energy.slice(0, 4) }), {});
});

test('a home source that nobody harvests counts as mending where its miner repaired, else as unmined', () => {
  const losses = watchLosses();
  const homes = new Map([['H', {}]]);
  const miners = new Map([['old', 's1']]);
  const read = (intents, energy = 100, room = 'H') => losses.read(intents, [{ _id: 's1', room, energy }], homes, miners);
  const harvest = { harvest: { id: 's1' } };
  const repair = { repair: { id: 'box' } };
  read({ new: harvest });
  // The old miner mends while its successor harvests: nothing is lost.
  read({ old: repair, new: harvest });
  assert.deepEqual(losses.of('H'), { unmined: 0, mending: 0 });
  read({ old: repair });
  // A builder's repair is not the miner's.
  read({ builder: repair });
  read({});
  read(undefined);
  // An empty source and another player's room lose nothing.
  read({ old: repair }, 0);
  read({}, 0);
  read({}, 100, 'other');
  assert.deepEqual(losses.of('H'), { unmined: 3, mending: 1 });
  assert.deepEqual(losses.of('other'), { unmined: 0, mending: 0 });
});

test('a raid on a home won during the run counts until a tower there can shoot, with the creeps that died early', () => {
  const young = watchYoung('me');
  const body = [{ type: 'attack', hits: 100 }];
  const mine = (id, over = {}) => ({ _id: id, name: id, type: 'creep', user: 'me', room: 'R', ageTime: 1500, ...over });
  const invader = { _id: 'i', type: 'creep', user: '2', room: 'R', body };
  const tower = (energy) => ({ type: 'tower', user: 'me', store: { energy } });
  const controller = (safeMode) => ({ type: 'controller', safeMode });
  const memory = { out: { base: 'R' }, other: { base: 'H' } };
  const read = (time, objects, ours) => young.read('R', objects, ours, memory, time, time - 100);
  read(110, [controller(null)], []);
  assert.deepEqual(young.result(), {});
  const crew = [mine('a'), mine('old', { ageTime: 113 }), mine('out', { room: 'X' }), mine('other', { room: 'H' })];
  assert.equal(young.raided('R', [invader]), true);
  read(111, [invader, tower(9)], crew);
  read(112, [invader], crew.slice(1)); // a was killed
  read(113, [invader, controller(20100)], [crew[2]]); // old died of age, other is of another home
  read(114, [invader, tower(10)], []); // the one outside was killed too, and the tower shoots
  assert.equal(young.raided('R', [invader, tower(10)]), false);
  read(115, [invader, tower(10)], []);
  assert.deepEqual(young.result(), { youngRaids: { R: { ticks: 3, died: 2, at: 11, safeModeAt: 13 } } });
});
