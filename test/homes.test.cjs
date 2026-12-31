// What a RESULT line says about every home and the rooms around them, and the rows of a run (#249).
const test = require('node:test');
const assert = require('node:assert/strict');
const { energyInto, roomsAround, rowLines, startMeter, watchHeld, watchHomes, watchRows } = require('../sim/meter.cjs');
const { meanHeld, merge, rowsNotice } = require('../sim/compare.cjs');
const { rowsTable, parseRows } = require('../tools/lab.cjs');
const { openMarket, parseMarket } = require('../sim/market.cjs');
const { annotation, notice } = require('../tools/notice.cjs');

const PLAIN = '0'.repeat(2500);
// A wall down the left edge.
const SHUT_WEST = Array.from({ length: 50 }, () => `1${'0'.repeat(49)}`).join('');

test('rooms are beside each other only with an exit between them, and behind goes one further', () => {
  const terrains = { W1N1: PLAIN, W0N1: PLAIN, E0N1: PLAIN, E1N1: PLAIN, E0N2: SHUT_WEST };
  assert.deepEqual(roomsAround(terrains, 'W1N1'), { beside: ['W0N1'], behind: ['E0N1'] });
  // W0N2 would touch E0N2, whose wall leaves no way through, so E0N2 is reached over E0N1 alone.
  const around = roomsAround({ W0N2: PLAIN, E0N2: SHUT_WEST }, 'W0N2');
  assert.deepEqual(around, { beside: [], behind: [] });
});

test('a room added to held counts from then on, and reservedAt has the first tick we reserved it', () => {
  const held = watchHeld(['B'], 'us');
  const reserved = (room, user) => ({ room, reservation: { user, endTime: 100 } });
  held.read([reserved('C', 'us')], 1, 10, 10);
  held.add('C');
  held.read([reserved('B', 'them'), reserved('C', 'us')], 2, 10, 20);
  held.read([reserved('C', 'us')], 3, 10, 30);
  assert.deepEqual(held.seen, { B: [0, 10, 0], C: [20, 0, 0] });
  assert.deepEqual(held.reservedAt, { C: 20 });
});

const stats = (rooms) => ({ creeps: {}, stats: { rooms } });
const room = (rcl, energy, capacity, progress = 0) => ({ rcl, energy, capacity, progress });

test('an entry of homes has the shares of the samples from a capacity of 650 on', () => {
  const homes = watchHomes([]);
  homes.add('H', energyInto(2));
  [room(2, 550, 550), room(3, 650, 650, 5), room(3, 600, 650, 5), room(3, 750, 800, 10), room(3, 700, 800, 10)].forEach((row, i) => {
    homes.update({ H: row });
    homes.sample(stats({ H: row }), [], { H: 1 }, (i + 1) * 10);
  });
  assert.deepEqual(homes.result(0).H, { level: 3, capacity: 800, energy: 45000 + 10, spawnBusy: 0, at650: 20, at800: 40, full: 0.25, less50: 0.5 });
});

test('a home at level 8 gets what the others did not, and two of them have no energy', () => {
  const homes = watchHomes([]);
  homes.add('A', energyInto(7));
  homes.add('B');
  homes.update({ A: room(8, 0, 300), B: room(2, 0, 300, 50) });
  assert.equal(homes.result(1000).A.energy, 1000 - 250);
  assert.equal(homes.result(1000).B.energy, 250);
  homes.update({ B: room(8, 0, 300) });
  assert.equal('energy' in homes.result(1000).A, false);
  assert.equal('full' in homes.result(1000).A, false);
});

// A meter over a world of three rooms in a line, H - N - R - F, whose controllers the test changes.
async function metered(run) {
  const { config } = require('@screeps/driver');
  const listeners = config.listeners('runnerLoopStage');
  const controllers = ['W3N1', 'W2N1', 'W1N1', 'W0N1'].map((name) => ({ type: 'controller', room: name, level: 0 }));
  const [home] = controllers;
  Object.assign(home, { user: 'us', level: 1 });
  const db = {
    'rooms.objects': { find: async ({ $and: [{ type }] }) => (type === 'controller' ? controllers : []) },
    'rooms.terrain': { find: async () => controllers.map((c) => ({ room: c.room, terrain: PLAIN })) },
  };
  const server = { common: { storage: { db } }, world: { gameTime: 1 } };
  const bot = { id: 'us', get memory() { return Promise.resolve('{}'); }, get cpuAvailable() { return Promise.resolve(10000); } };
  try {
    const meter = await startMeter(bot, server, 'W3N1', { neighbors: ['W2N1'], rows: true });
    await run(meter, controllers);
  } finally {
    for (const added of config.listeners('runnerLoopStage')) if (!listeners.includes(added)) config.removeListener('runnerLoopStage', added);
  }
}

test('rooms next to the second home count from the tick that home is ours, and a room we own is left out', async () => {
  await metered(async (meter, [, beside, second, far]) => {
    const tick = async (n) => {
      for (let i = 0; i < n; i++) await meter.tick({}, false);
    };
    const reserve = { user: 'us', endTime: 100 };
    Object.assign(beside, { reservation: reserve });
    Object.assign(far, { reservation: reserve });
    await tick(20);
    const one = meter.result(0);
    assert.deepEqual(one.held, { W2N1: [20, 0, 0] });
    assert.equal('homes' in one || 'reservedAt' in one, false);
    Object.assign(second, { user: 'us', level: 1 });
    await tick(20);
    const two = meter.result(0);
    // W2N1 is beside both, W0N1 beside the second home and behind nothing else. Ours are never listed.
    assert.deepEqual(two.held, { W0N1: [20, 0, 0], W2N1: [40, 0, 0] });
    assert.deepEqual(two.reservedAt, { W0N1: 30, W2N1: 10 });
    assert.deepEqual(Object.keys(two.homes), ['W3N1', 'W1N1']);
    Object.assign(beside, { user: 'us', level: 1 });
    await tick(10);
    assert.deepEqual(Object.keys(meter.result(0).held), ['W0N1']);
  });
});

// The rows of a run of `ticks` with two homes and every role.
function played(ticks) {
  const watch = watchRows({ E1N0: energyInto(5) });
  const roles = ['attacker', 'builder', 'claimer', 'fighter', 'hauler', 'miner', 'remoteHauler', 'remoteMiner', 'reserver', 'scout', 'settler', 'upgrader'];
  const creeps = Array.from({ length: 62 }, (_, i) => ({ name: `c${i}` }));
  const memory = { creeps: Object.fromEntries(creeps.map((c, i) => [c.name, { role: roles[i % roles.length] }])) };
  for (let tick = 1; tick <= ticks; tick++) {
    if (!watch.due(tick)) continue;
    memory.stats = { rooms: { E1N0: room(6, 2250, 2300, tick * 10), E1N1: room(4, 1250, 1300, tick * 5) } };
    watch.read(tick, memory, creeps);
  }
  return watch.rows;
}

const parsed = (text) => JSON.parse(text.slice(text.indexOf('::', 2) + 2));

test('the short form of the rows stays under 4,000 bytes, keeps the last row and adds up to the same energy', () => {
  for (const [ticks, count] of [[20000, 23], [60000, 69]]) {
    const rows = played(ticks);
    assert.equal(rows.length, count);
    const text = rowsNotice('1', 'variant', rows);
    assert.ok(Buffer.byteLength(text) <= 4000, String(Buffer.byteLength(text)));
    const short = parsed(text);
    assert.equal(short.left, count - short.rows.length);
    assert.equal(short.rows.at(-1)[0], rows.at(-1).tick);
    for (const [i, name] of short.homes.entries()) {
      const sum = (values) => values.reduce((a, b) => a + b, 0);
      assert.equal(sum(short.rows.map((r) => r[3][i][3])), sum(rows.map((r) => r.homes[name].controller)));
    }
  }
  assert.ok(parsed(rowsNotice('1', 'variant', played(60000))).left > 0);
  const table = rowsTable(parseRows([JSON.stringify(parsed(rowsNotice('1', 'main', played(2000))))]));
  assert.match(table, /^map 1, main\ntick +creeps +attacker .*E1N0 +E1N1\n860 +62 /);
});

test('no row is taken for a score line, or the benchmark would publish them', () => {
  const lines = rowLines(played(60000));
  assert.match(notice('Scores', lines.join('\n')), /No scores/);
  assert.match(lines[0], /^row 860: creeps 62 \(attacker 6, .*\) \| E1N0 L6 2250\/2300 \+/);
});

test('a RESULT line with two homes and their fields still fits into a notice', () => {
  const entry = { level: 8, capacity: 12900, energy: 10000000, spawnBusy: 0.99, at650: 59990, at800: 59990, full: 0.269, less50: 0.028 };
  const extra = JSON.stringify({ homes: { E1N0: entry, E1N1: entry }, reservedAt: { E2N1: 7600, E3N1: 8190 } });
  assert.ok(extra.length < 400, String(extra.length));
  // The longest line of the benchmark of 2445727 had 968 bytes.
  assert.ok(Buffer.byteLength(annotation('Scores', `RESULT ${'x'.repeat(968)}${extra}`)) <= 4000);
});

test('a room that one of the starts did not follow counts as 0 there', () => {
  assert.deepEqual(meanHeld([{ A: [10, 2, 0] }, { B: [4, 0, 2] }, undefined]), { A: [3.333, 0.667, 0], B: [1.333, 0, 0.667] });
});

test('a market on a poor map writes the smaller income', async () => {
  const written = [];
  const insert = async () => {};
  const env = { keys: { MEMORY: 'memory:' }, get: async () => '{}', set: async (key, value) => written.push(JSON.parse(value).market.H.income) };
  const db = { 'rooms.terrain': { find: async () => [{ terrain: PLAIN }] }, 'rooms.objects': { insert }, 'market.orders': { insert } };
  const server = { common: { storage: { db, env } }, world: { gameTime: 1, roomObjects: async () => [] } };
  const open = (level, poor) => openMarket(server, { id: 'us' }, { home: 'H', neighbors: ['W0N0'], level, offers: parseMarket('GH=9.15', level), own: false, poor });
  for (const level of [5, 6, 7, 8]) {
    await open(level, false);
    await open(level, true);
  }
  assert.deepEqual(written, [38.1, 26, 38.1, 26, 37.2, 23.8, 15, 14.9]);
});

test('the remote rooms of several starts are averaged, and one that a start did not mine counts as 0 there', () => {
  const run = (remote) => ({ ticks: 10, controllerEnergy: 5, pass: true, remote });
  assert.deepEqual(merge([run({ A: [1, 10, 0, 0, 0, 0, 2] }), run({ A: [1, 20, 0, 0, 0, 0, 0], B: [2, 4, 0, 0, 0, 0, 0] })]).remote, { A: [1, 15, 0, 0, 0, 0, 1], B: [1, 2, 0, 0, 0, 0, 0] });
});
