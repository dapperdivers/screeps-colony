const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

// Screeps modules load each other by bare name.
process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();

Object.assign(globalThis, {
  FIND_DROPPED_RESOURCES: 'dropped', FIND_STRUCTURES: 'structures', FIND_HOSTILE_CREEPS: 'hostiles',
  RESOURCE_ENERGY: 'energy', STRUCTURE_CONTAINER: 'container', STRUCTURE_STORAGE: 'storage',
  FIND_MY_SPAWNS: 'spawns', EVENT_HARVEST: 5, OK: 0, BODYPART_COST: { work: 100, carry: 50, move: 50 },
});
const stats = require('stats');
const totals = require('totals');

// A room with its piles, structures and hostiles. `find` honours the filter option.
// `owner` and `reservation` are usernames; a room of ours is owned by "me".
function room(name, { my = false, owned = my, owner, reservation, piles = [], structures = [], hostiles = 0, level = 2, progress = 5, energy = 300, capacity = 300 } = {}) {
  const lists = { dropped: piles, structures, hostiles: Array.from({ length: hostiles }, () => ({})) };
  const holder = owner || (my ? 'me' : undefined);
  const hasController = owned || my || owner || reservation;
  return {
    name,
    energyAvailable: energy,
    energyCapacityAvailable: capacity,
    controller: hasController
      ? {
        my,
        level,
        progress,
        owner: holder ? { username: holder } : undefined,
        reservation: reservation ? { username: reservation, ticksToEnd: 300 } : undefined,
      }
      : undefined,
    find(type, opts) {
      const list = lists[type === FIND_DROPPED_RESOURCES ? 'dropped' : type === FIND_STRUCTURES ? 'structures' : 'hostiles'];
      return opts && opts.filter ? list.filter(opts.filter) : list;
    },
  };
}
const pile = (amount, resourceType = 'energy') => ({ amount, resourceType });
const box = (type, energy, my) => ({ structureType: type, store: { energy }, my });

// Sets the game and the memory of the previous tick, then runs the stats module.
function tick({ time = 1000, rooms = {}, exits = {}, previous } = {}) {
  globalThis.Game = {
    time,
    rooms,
    creeps: {},
    cpu: { getUsed: () => 1.5, bucket: 9000 },
    map: { describeExits: (name) => exits[name] || {} },
  };
  globalThis.Memory = previous ? { stats: previous } : {};
  stats.run();
  return Memory.stats;
}

test('counts energy per pile: decay is summed per pile, not from the total', () => {
  const home = room('W1N1', { my: true, piles: [pile(400), pile(400), pile(1500), pile(50, 'H')] });
  const out = tick({ rooms: { W1N1: home } });
  // 400 + 400 + 1500 energy; decay 1 + 1 + 2 = 4 (the sum 2300 would give 3).
  assert.equal(out.rooms.W1N1.ground, 2300);
  assert.equal(out.rooms.W1N1.decay, 4);
});

test('stored counts containers and our storage only', () => {
  const home = room('W1N1', {
    my: true,
    structures: [box('container', 700), box('storage', 1200, true), box('spawn', 300), box('tower', 900)],
  });
  const out = tick({ rooms: { W1N1: home } });
  assert.equal(out.rooms.W1N1.stored, 1900);
});

test('an empty room reports zeros, not undefined', () => {
  const out = tick({ rooms: { W1N1: room('W1N1', { my: true }) } });
  assert.deepEqual(
    [out.rooms.W1N1.ground, out.rooms.W1N1.decay, out.rooms.W1N1.stored],
    [0, 0, 0],
  );
});

test('neighbors: a visible unowned room counts, an owned one has its own row, an unseen one is skipped', () => {
  const home = room('W1N1', { my: true, piles: [pile(100)] });
  const unowned = room('W2N1', { piles: [pile(1200)], structures: [box('container', 500), box('storage', 9000, false)] });
  const ours = room('W0N1', { my: true, piles: [pile(3000)], structures: [box('container', 4000)] });
  const out = tick({
    rooms: { W1N1: home, W2N1: unowned, W0N1: ours },
    exits: { W1N1: { 1: 'W2N1', 3: 'W0N1', 5: 'W9N9' } },
  });
  // Home 100 + unowned 1200 = 1300 on the ground; decay 1 + 2 = 3; stored 500 (the other player's storage is out).
  assert.equal(out.rooms.W1N1.ground, 1300);
  assert.equal(out.rooms.W1N1.decay, 3);
  assert.equal(out.rooms.W1N1.stored, 500);
  // Our neighbor is counted on its own row only.
  assert.equal(out.rooms.W0N1.ground, 3000);
  assert.equal(out.rooms.W0N1.stored, 4000);
});

test('neighbors held by another player are left out: owned, or reserved by someone else (Invader too)', () => {
  const home = room('W1N1', { my: true, piles: [pile(100)] });
  const owned = room('W2N1', { owner: 'them', piles: [pile(1000)], structures: [box('container', 800)] });
  const reserved = room('W1N2', { reservation: 'them', piles: [pile(2000)], structures: [box('container', 600)] });
  const invaded = room('W0N1', { reservation: 'Invader', piles: [pile(4000)], structures: [box('container', 400)] });
  const out = tick({
    rooms: { W1N1: home, W2N1: owned, W1N2: reserved, W0N1: invaded },
    exits: { W1N1: { 1: 'W2N1', 3: 'W1N2', 5: 'W0N1' } },
  });
  assert.deepEqual([out.rooms.W1N1.ground, out.rooms.W1N1.decay, out.rooms.W1N1.stored], [100, 1, 0]);
});

test('a neighbor we reserve is counted, and so is one held by nobody', () => {
  const home = room('W1N1', { my: true, piles: [pile(100)] });
  const ours = room('W2N1', { reservation: 'me', piles: [pile(700)], structures: [box('container', 900)] });
  const empty = room('W1N2', { owned: true, piles: [pile(300)] });
  const out = tick({
    rooms: { W1N1: home, W2N1: ours, W1N2: empty },
    exits: { W1N1: { 1: 'W2N1', 3: 'W1N2' } },
  });
  assert.deepEqual([out.rooms.W1N1.ground, out.rooms.W1N1.decay, out.rooms.W1N1.stored], [1100, 3, 900]);
});

test('the numbers are kept between counts and refreshed on the tenth tick', () => {
  const previous = { rooms: { W1N1: { rcl: 2, progress: 1, energy: 300, capacity: 300, hostiles: 0, ground: 40, decay: 1, stored: 800 } } };
  const home = room('W1N1', { my: true, piles: [pile(900)] });

  // Tick 1005 is not a count: the numbers come from the previous row.
  const kept = tick({ time: 1005, rooms: { W1N1: home }, previous });
  assert.deepEqual([kept.rooms.W1N1.ground, kept.rooms.W1N1.decay, kept.rooms.W1N1.stored], [40, 1, 800]);

  // Tick 1010 counts again.
  const counted = tick({ time: 1010, rooms: { W1N1: home }, previous });
  assert.deepEqual([counted.rooms.W1N1.ground, counted.rooms.W1N1.decay, counted.rooms.W1N1.stored], [900, 1, 0]);
});

test('a room with no previous count is counted even off the tenth tick', () => {
  const home = room('W1N1', { my: true, piles: [pile(250)] });
  const out = tick({ time: 1003, rooms: { W1N1: home }, previous: { rooms: {} } });
  assert.equal(out.rooms.W1N1.ground, 250);
});

test('the old fields are the same on a tick without a count', () => {
  const previous = { rooms: { W1N1: { rcl: 2, progress: 1, energy: 300, capacity: 300, hostiles: 0, ground: 0, decay: 0, stored: 0 } } };
  const home = room('W1N1', { my: true, level: 3, progress: 77, energy: 180, capacity: 550, hostiles: 2 });
  const out = tick({ time: 1001, rooms: { W1N1: home }, previous });
  assert.deepEqual(out.rooms.W1N1, { rcl: 3, progress: 77, energy: 180, capacity: 550, hostiles: 2, ground: 0, decay: 0, stored: 0 });
  assert.equal(out.tick, 1001);
  assert.equal(out.creeps, 0);
});

test('lists only the rooms the colony owns now, not an old one from the last stats', () => {
  const home = room('W1N1', { my: true });
  const out = tick({ rooms: { W1N1: home }, previous: { time: 999, rooms: { W9N9: { rcl: 4, ground: 1, decay: 1, stored: 1 } } } });
  assert.deepEqual(Object.keys(out.rooms), ['W1N1']);
});

// Running totals (totals.js).

// A room for the totals: hostiles, spawns (true is busy) and the last tick's harvest events.
function field(name, { my = true, hostiles = 0, spawns = [], events = [] } = {}) {
  const base = room(name, { my, hostiles });
  return {
    ...base,
    find: (type, opts) => (type === FIND_MY_SPAWNS ? spawns.map((busy) => ({ spawning: busy ? {} : null })) : base.find(type, opts)),
    getEventLog: () => events,
  };
}
const creep = (name, ticksToLive, more = {}) => ({ name, id: name, my: true, ticksToLive, memory: {}, suicide: () => OK, ...more });
const harvest = (objectId, targetId, amount) => ({ event: EVENT_HARVEST, objectId, data: { targetId, amount } });

// One tick as main.js runs it. `creeps` live at its start; `act` is what happens during the tick.
function play(time, { rooms = {}, creeps = [], objects = {}, used = 1, act } = {}) {
  globalThis.Game = {
    time,
    rooms,
    creeps: Object.fromEntries(creeps.map((c) => [c.name, c])),
    getObjectById: (id) => objects[id] || creeps.find((c) => c.id === id) || null,
    cpu: { getUsed: () => used, bucket: 9000 },
    map: { describeExits: () => ({}) },
  };
  totals.begin();
  for (const name in Memory.creeps) if (!Game.creeps[name]) delete Memory.creeps[name];
  for (const c of creeps) Memory.creeps[c.name] = {};
  if (act) act();
  totals.end();
  stats.run();
  return Memory.stats.totals;
}
const fresh = (memory = {}) => {
  globalThis.Memory = { creeps: {}, ...memory };
};

test('totals grow over ticks and survive the replacement of Memory.stats', () => {
  fresh();
  const rooms = {
    W1N1: field('W1N1', { hostiles: 2, spawns: [true, true, false], events: [harvest('a', 'source', 4), harvest('stranger', 'source', 8), harvest('a', 'mineral', 1)] }),
    W2N1: field('W2N1', { my: false, events: [harvest('a', 'source', 6)] }),
  };
  const objects = { source: { energyCapacity: 3000 }, mineral: {}, stranger: { my: false } };
  const run = (time) => play(time, { rooms, creeps: [creep('a', 100)], objects, act: () => totals.spawned(['work', 'carry', 'move']) });
  run(1000);
  const first = Memory.stats;
  const out = run(1001);
  assert.notEqual(Memory.stats, first, 'stats.run() replaced it');
  assert.equal(out.since, 1000);
  assert.deepEqual(out.harvested, { home: 8, remote: 12 });
  assert.equal(out.spawnEnergy, 400);
  assert.deepEqual(out.rooms, { W1N1: { since: 1000, hostileTicks: 2, hostileAt: 1001, spawnBusy: 4 } });
  assert.equal(Memory.stats.tick, 1001);
  assert.equal(Memory.stats.rooms.W1N1.hostiles, 2);
});

test('missing, old-format and damaged totals start again without an error', () => {
  const old = { tick: 999, cpu: 3, bucket: 100, creeps: 4, rooms: {} };
  const whole = () => ({ since: 1, lost: 5, spawnEnergy: 0, errors: 0, harvested: { home: 0, remote: 0 }, cpu: { from: 0, max: 0, last: null }, rooms: {} });
  const damaged = [undefined, 'x', old, { totals: 7 }, { totals: { ...whole(), lost: null } }, { totals: { ...whole(), harvested: {} } }, { totals: { ...whole(), cpu: null } }, { totals: { ...whole(), rooms: null } }];
  for (const before of damaged) {
    fresh({ stats: before });
    const out = play(2000, { rooms: { W1N1: field('W1N1') } });
    assert.equal(out.since, 2000);
    assert.equal(out.lost, 0);
  }
  // Only a bad room row: that row starts again, the rest stays.
  fresh({ stats: { totals: { ...whole(), rooms: { W1N1: { since: 1, hostileTicks: 'many' } } } } });
  const out = play(2000, { rooms: { W1N1: field('W1N1') } });
  assert.equal(out.lost, 5);
  assert.deepEqual(out.rooms.W1N1, { since: 2000, hostileTicks: 0, hostileAt: null, spawnBusy: 0 });
});

test('a lost room loses its row, and one claimed again starts again, so the size stays bounded', () => {
  fresh();
  const both = { W1N1: field('W1N1'), W2N2: field('W2N2', { hostiles: 1 }) };
  play(1000, { rooms: both });
  assert.deepEqual(Object.keys(play(1001, { rooms: { W1N1: both.W1N1, W2N2: field('W2N2', { my: false }) } }).rooms), ['W1N1']);
  const out = play(1002, { rooms: both });
  assert.deepEqual(out.rooms.W2N2, { since: 1002, hostileTicks: 1, hostileAt: 1002, spawnBusy: 0 });
  assert.equal(out.rooms.W1N1.since, 1000);
});

test('a killed creep is lost once; one that died of old age, or that we removed, is not', () => {
  fresh();
  const spawn = { recycleCreep: () => OK };
  const out = [
    play(1000, {
      creeps: [creep('old', 1), creep('killed', 2), creep('quit', 500), creep('recycled', 500), creep('hatching', undefined), creep('ordered', undefined, { id: undefined })],
      act: () => {
        totals.suicide(Game.creeps.quit);
        totals.recycle(spawn, Game.creeps.recycled);
      },
    }),
    play(1001),
    play(1002),
  ];
  // `killed` and `hatching`, once each.
  assert.equal(out[2].lost, 2);
});

test('a suicide or recycling that did not happen leaves the creep on record', () => {
  fresh();
  play(1000, {
    creeps: [creep('a', 500, { suicide: () => -4 })],
    act: () => totals.suicide(Game.creeps.a),
  });
  assert.equal(play(1001).lost, 1);
});

test('the CPU peak is kept for the running window and the one before', () => {
  fresh();
  const at = (time, used) => ({ ...play(time, { used }).cpu });
  assert.deepEqual(at(1500, 7), { from: 1000, max: 7, last: null });
  assert.deepEqual(at(1999, 3), { from: 1000, max: 7, last: null });
  assert.deepEqual(at(2000, 2), { from: 2000, max: 2, last: 7 });
  // A whole window without a tick: no old peak.
  assert.deepEqual(at(4000, 5), { from: 4000, max: 5, last: null });
});

test('errors are counted, and counting one never throws', () => {
  fresh();
  play(1000);
  totals.error();
  assert.equal(play(1001).errors, 1);
  for (const stats of [undefined, null, { totals: 'x' }]) {
    globalThis.Memory = { stats };
    totals.error();
  }
});

test('a failure in main.js while counting stops neither the colony nor the numbers', () => {
  require('./fakes.cjs'); // the constants that the colony's modules read when they load
  fresh();
  const log = console.log;
  const lines = [];
  console.log = (line) => lines.push(line);
  try {
    globalThis.Game = { time: 1, rooms: {}, creeps: {}, cpu: { getUsed: () => 1, bucket: 1 } };
    const begin = totals.begin;
    totals.begin = () => {
      throw new Error('broken');
    };
    try {
      require('main').loop();
    } finally {
      totals.begin = begin;
    }
  } finally {
    console.log = log;
  }
  assert.equal(Memory.stats.tick, 1);
  assert.match(lines.join('\n'), /ERROR totals/);
});

test('only totals.js removes creeps itself, so that none of ours counts as lost', () => {
  const fs = require('node:fs');
  const src = path.join(__dirname, '..', 'src');
  const direct = fs.readdirSync(src).filter((f) => f !== 'totals.js' && /(?<!totals)\.(suicide|recycleCreep)\(/.test(fs.readFileSync(path.join(src, f), 'utf8')));
  assert.deepEqual(direct, []);
});

test('the market prices of our rooms are added, and the key is left out while there are none', () => {
  const rooms = { W1N1: room('W1N1', { my: true }), W2N1: room('W2N1', { my: true }) };
  const prices = { at: 5, mineral: 'O' };
  const run = (market) => {
    tick({ rooms });
    Memory.market = market;
    stats.run();
    return Memory.stats;
  };
  assert.equal('market' in run(undefined), false);
  assert.equal('market' in run({ W1N1: { next: 1 } }), false);
  // A room we lost is not listed, also before forget.js has dropped it.
  assert.deepEqual(run({ W1N1: { prices }, W2N1: { next: 1 }, W9N9: { prices } }).market, { W1N1: { ...prices, credits: 0, sold: 0, unlock: null, pixel: null } });
  Game.market = { credits: 70 };
  Memory.market.W1N1.sold = 5;
  Memory.unlock = { next: 9, price: 800 };
  Memory.pixel = { next: 9, price: 60 };
  stats.run();
  assert.deepEqual(Memory.stats.market, { W1N1: { ...prices, credits: 70, sold: 5, unlock: 800, pixel: 60 } });
});

// The rows of the remote rooms. A record as remote.js keeps it, with sources at 10,10 and on: open, seen and reserved.
const record = (more = {}, sources = 1) => ({ seen: 1, reserved: 5000, sources: Object.fromEntries(Array.from({ length: sources }, (_, i) => [`s${i}`, { x: 10 + 20 * i, y: 10 }])), ...more });
const miner = (name, at = {}, memory = {}, ticksToLive = 900) => ({ ...creep(name, ticksToLive), pos: { roomName: 'W2N1', x: 11, y: 10, ...at }, memory: { role: 'remoteMiner', home: 'W1N1', room: 'W2N1', source: 's0', ...memory } });
const away = { roomName: 'W1N1' };

// Plays ticks with these miners and records and returns the rows. `rooms` are the rooms we see.
function mine(time, creeps, remote, rooms = {}, objects = {}) {
  const all = Object.fromEntries(creeps.map((c) => [c.name, c.memory]));
  globalThis.Game = {
    time, rooms, creeps: Object.fromEntries(creeps.map((c) => [c.name, c])), getObjectById: (id) => objects[id] || Game.creeps[id] || null,
    cpu: { getUsed: () => 1, bucket: 9000 },
  };
  Memory.creeps = all;
  Memory.remote = remote;
  totals.begin();
  totals.end();
  return Memory.stats.totals.remote;
}
const NOTHING = { lapsed: 0, closed: 0, unreserved: 0, onWay: 0, none: 0 };
const why = ({ lapsed, closed, unreserved, onWay, none }) => ({ lapsed, closed, unreserved, onWay, none });

test('a source without a miner beside it is counted by the first reason that fits', () => {
  const cases = [
    ['a miner in place', {}, {}, {}, {}],
    ['hostiles', { hostile: 999 }, {}, {}, { closed: 1 }],
    ['taken by another player, also where nothing is reserved', { taken: true, reserved: 0 }, away, {}, { closed: 1, lapsed: 1 }],
    ['never seen', { seen: undefined }, away, {}, { closed: 1 }],
    ['not reserved', { reserved: 1000 }, away, {}, { unreserved: 1, lapsed: 1 }],
    ['not reserved, with a miner in place', { reserved: 1000 }, {}, {}, { lapsed: 1 }],
    ['the miner walks', {}, away, {}, { onWay: 1 }],
    ['the miner stands two tiles off', {}, { x: 12 }, {}, { onWay: 1 }],
    ['the miner of the other source walks', {}, away, { source: 's9' }, { none: 1 }],
  ];
  for (const [name, more, at, memory, expected] of cases) {
    fresh();
    const there = name === 'hostiles' ? away : at;
    assert.deepEqual(why(mine(1000, [miner('a', there, memory)], { W1N1: { W2N1: record(more) } }).W2N1), { ...NOTHING, ...expected }, name);
  }
});

test('the room on the way closes a room as in remote.js, and one of ours only by hostiles', () => {
  const ours = { W5N5: field('W5N5') };
  for (const [near, rooms, shut] of [
    [{}, {}, 0], [{ hostile: 9 }, {}, 1], [{ seen: undefined }, {}, 1], [{ taken: true, claimed: true }, {}, 1], [{ taken: true }, {}, 1],
    [{ taken: true, claimed: false }, {}, 0], [{ taken: true, claimed: true }, ours, 0], [{ taken: true, claimed: true, hostile: 9 }, ours, 1],
  ]) {
    fresh();
    const records = { W5N5: record(near), W2N1: record({ via: 'W5N5' }) };
    const row = mine(1000, [miner('a', away)], { W1N1: records }, rooms).W2N1;
    assert.deepEqual([row.closed, row.onWay], [shut, 1 - shut], JSON.stringify(near));
    // The same answer as the module that decides.
    require('./fakes.cjs');
    Object.assign(Game, { rooms });
    assert.equal(require('remote').closed(records, records.W2N1), Boolean(shut), JSON.stringify(near));
  }
});

test('a room with two sources can add two in a tick, and its row grows from the first miner on', () => {
  fresh();
  const remote = { W1N1: { W2N1: record({}, 2) } };
  assert.deepEqual(mine(1000, [], remote), {}, 'a room we never mined has no row');
  mine(1001, [miner('a', {}, {}, undefined)], remote);
  mine(1002, [miner('a', away)], remote);
  assert.deepEqual(mine(1003, [], remote).W2N1, { since: 1001, home: 'W1N1', sources: 2, mined: 0, ...NOTHING, onWay: 1, none: 4 });
});

test('a row has the energy our creeps mined in its room, and names the home of the last miner', () => {
  fresh();
  const remote = { W1N1: { W2N1: record() }, W3N1: { W2N1: record() } };
  const objects = { s0: { energyCapacity: 3000 } };
  const rooms = { W2N1: field('W2N1', { my: false, events: [harvest('a', 's0', 10)] }), W1N1: field('W1N1', { events: [harvest('a', 's0', 4)] }) };
  mine(1000, [miner('a')], remote, rooms, objects);
  const out = mine(1001, [miner('a', {}, {}, 50), miner('b', away, { home: 'W3N1' }, 1400)], remote, rooms, objects).W2N1;
  assert.deepEqual([out.mined, out.home], [10, 'W3N1']);
  assert.deepEqual(Memory.stats.totals.harvested, { home: 8, remote: 20 });
});

test('a row goes with the record of its home or when we claim the room, and stays while another player has it', () => {
  for (const [gone, remote, rooms] of [
    [true, {}, {}], [true, undefined, {}], [true, { W1N1: {} }, {}], [true, { W1N1: { W2N1: record() } }, { W2N1: field('W2N1') }],
    [false, { W1N1: { W2N1: record({ taken: true, claimed: true, reserved: 0 }) } }, {}],
  ]) {
    fresh();
    mine(1000, [miner('a')], { W1N1: { W2N1: record() } });
    assert.equal('W2N1' in mine(1001, [], remote, rooms), !gone);
  }
  assert.equal(Memory.stats.totals.remote.W2N1.closed, 1);
});

test('old totals without remote rows go on, and a damaged row starts again alone', () => {
  const whole = { since: 1, lost: 5, spawnEnergy: 0, errors: 0, harvested: { home: 7, remote: 0 }, cpu: { from: 0, max: 0, last: null }, rooms: {} };
  const remote = { W1N1: { W2N1: record(), W2N2: record() } };
  const good = { since: 3, home: 'W1N1', sources: 1, mined: 40, ...NOTHING };
  for (const old of [undefined, null, 'x', { W2N1: 7, W2N2: good }, { W2N1: { ...good, mined: null }, W2N2: good }]) {
    fresh({ stats: { totals: { ...structuredClone(whole), ...(old !== undefined && { remote: structuredClone(old) }) } } });
    const rows = mine(2000, [miner('a')], remote);
    assert.deepEqual([Memory.stats.totals.since, Memory.stats.totals.lost, Memory.stats.totals.harvested.home], [1, 5, 7]);
    assert.deepEqual(rows.W2N1, { since: 2000, home: 'W1N1', sources: 1, mined: 0, ...NOTHING });
    if (old?.W2N2) assert.deepEqual([rows.W2N2.since, rows.W2N2.mined, rows.W2N2.none], [3, 40, 1]);
  }
});
