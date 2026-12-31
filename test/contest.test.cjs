// The rival of a contest on a map that isn't poor, the reservers it costs, and what the run says of the rooms.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { run, runScript } = require('./child.cjs');
const { merge } = require('../sim/compare.cjs');
const { report } = require('../sim/duel.cjs');
const { topRaiders, watchFighters, watchHeld, watchOrders, watchRemote, whyNone } = require('../sim/meter.cjs');
const { notice } = require('../tools/notice.cjs');
const { ROOM, addRival, contestRooms } = require('../sim/world.cjs');
const { generateMap, neighborsOf } = require('../sim/map.cjs');

// A server with a controller per room and creeps of ours. `tick(n)` runs n ticks.
function world(rooms, { creeps = [], memory = {} } = {}) {
  let time = 1000;
  const controllers = Object.fromEntries(Object.entries(rooms).map(([room, extra]) => [room, { room, type: 'controller', ...extra }]));
  const db = {
    find: async (query) => {
      const [first] = query.$and;
      return first.room ? [controllers[first.room]].filter(Boolean) : creeps.filter((c) => !c.dead);
    },
    update: async (query, { $set }) => Object.assign(query._id ? creeps.find((c) => c._id === query._id) : controllers[query.$and[0].room], $set),
  };
  const server = { common: { storage: { db: { 'rooms.objects': db } } }, world: { get gameTime() { return Promise.resolve(time); } } };
  const bot = { id: 'us', get memory() { return Promise.resolve(JSON.stringify({ creeps: memory })); } };
  return {
    server, bot, controllers, creeps,
    get time() { return time; },
    async tick(n = 1) {
      for (let i = 0; i < n; i++, time++) await server.afterTick();
    },
  };
}

const left = (w, room) => {
  const r = w.controllers[room].reservation;
  return r ? r.endTime - w.time + 1 : 0; // as of the last tick
};

test('the rival takes a free room from its tick on, builds it up to 5,000, lets it go, stays away and comes back', async () => {
  const w = world({ A: {} });
  const rival = addRival(w.server, w.bot, ['A'], 10);
  await w.tick(9);
  assert.equal(w.controllers.A.reservation, undefined);
  await w.tick();
  assert.equal(rival.rivalFrom, 10);
  assert.deepEqual([w.controllers.A.reservation.user, left(w, 'A')], ['rival', 5]);
  await w.tick(100);
  assert.equal(left(w, 'A'), 405); // 4 ticks a tick
  await w.tick(1399); // tick 1509: the last of its 1,500
  assert.equal(left(w, 'A'), 5000);
  const { endTime } = w.controllers.A.reservation;
  await w.tick(100);
  assert.equal(w.controllers.A.reservation.endTime, endTime); // no longer renewed
  await w.tick(endTime - w.time); // runs out
  await w.tick(1000); // away
  assert.equal(w.controllers.A.reservation.endTime, endTime);
  await w.tick();
  assert.deepEqual([w.controllers.A.reservation.user, w.controllers.A.reservation.endTime > endTime], ['rival', true]);
  assert.equal(rival.rivalFrom, 10);
});

test('the rival leaves a room we or the invaders hold, an owned one and one without a controller', async () => {
  const ours = { user: 'us', endTime: 1e6 };
  const invaders = { user: '2', endTime: 1005 };
  const w = world({ OURS: { reservation: { ...ours } }, CORE: { reservation: { ...invaders } }, OWNED: { user: 'other', level: 3 } });
  addRival(w.server, w.bot, ['OURS', 'CORE', 'OWNED', 'NONE'], 1);
  await w.tick(5);
  assert.deepEqual(w.controllers.OURS.reservation, ours);
  assert.deepEqual(w.controllers.CORE.reservation, invaders);
  assert.equal(w.controllers.OWNED.reservation, undefined);
  await w.tick(); // the invaders' ran out
  assert.equal(w.controllers.CORE.reservation.user, 'rival');
});

test('a reserver dies at the tick and every 1,500 after it, the rooms we hold taking turns', async () => {
  const ours = () => ({ reservation: { user: 'us', endTime: 1e6 } });
  const creep = (name, ageTime, extra) => ({ _id: name, name, user: 'us', ageTime, ...extra });
  const creeps = [
    creep('a1', 9000), creep('a2', 9500), creep('a3', 9999, { spawning: true }), creep('claimer', 9999),
    creep('b1', 9000), creep('c1', 9000), creep('c2', 9000),
  ];
  const memory = Object.fromEntries(creeps.map((c) => [c.name, { role: c.name === 'claimer' ? 'claimer' : 'reserver', room: c.name === 'claimer' ? 'A' : c.name[0].toUpperCase() }]));
  const w = world({ A: ours(), B: { reservation: { user: '2', endTime: 1e6 } }, C: ours() }, { creeps, memory });
  const rival = addRival(w.server, w.bot, ['C', 'B', 'A'], 3);
  const dead = () => creeps.filter((c) => c.ageTime < 9000).map((c) => c.name);
  await w.tick(2);
  assert.deepEqual(dead(), []);
  await w.tick();
  assert.deepEqual(dead(), ['a2']); // the most life left, not the spawning one or the claimer
  assert.equal(creeps[1].ageTime, 1002);
  creeps[1].dead = true;
  await w.tick(1500); // B's turn, but it isn't ours: C, by name
  assert.deepEqual(dead(), ['a2', 'c1']);
  creeps[5].dead = true;
  for (const c of creeps) if (c.name !== 'b1') c.dead = true;
  await w.tick(1500); // no room of ours has a reserver
  assert.equal(rival.reserversKilled, 2);
});

test('held counts the ticks of each side, and a room is lost when it goes from us to another, with or without a gap', () => {
  const held = watchHeld(['B', 'A'], 'us');
  const read = (user, endTime = 100, now = 10, ticks = 1) => held.read([{ room: 'A', reservation: user && { user, endTime } }], now, ticks);
  read('them'); // never ours: no loss
  read('us');
  read(undefined);
  read('us'); // ours again after a gap
  read('them', 5); // ran out: nobody's
  read('them'); // lost, after the gap
  read('2'); // theirs to theirs
  read('us', 100, 10, 10);
  held.read([{ room: 'A', user: 'us', level: 2 }], 10); // claimed: still ours
  held.read([{ room: 'A', user: 'them', level: 2 }, { room: 'ELSEWHERE', user: 'us' }], 10);
  assert.deepEqual(held.seen, { A: [13, 4, 2], B: [0, 0, 0] });
});

test('the starts of a side are merged room by room', () => {
  const run = (held) => ({ controllerEnergy: 1, pass: true, held });
  assert.deepEqual(merge([run({ A: [10, 0, 0] }), run({ A: [20, 5, 1] })]).held, { A: [15, 2.5, 0.5] });
});

test('each closed tick has a fighter in the room, one elsewhere, or none, and they add up', () => {
  const fighters = watchFighters();
  const remote = watchRemote({});
  const memory = { remote: { H: { A: { hostile: 1 }, B: {} } }, creeps: { f: { role: 'fighter', home: 'H' }, g: { role: 'fighter', home: 'OTHER' } } };
  for (const creeps of [[{ name: 'f', room: 'A' }, { name: 'g', room: 'A' }], [{ name: 'f', room: 'H' }], [{ name: 'f', room: 'A', spawning: true }], [{ name: 'g', room: 'A' }]]) {
    fighters.read(memory, creeps);
    remote.read(memory);
  }
  assert.deepEqual(fighters.seen, { there: 1, coming: 2, none: 1 });
  assert.equal(remote.seen.closedTicks, 4);
});

test('each closed tick without a fighter has one reason, and they add up to the ticks without one', () => {
  const open = { sources: { s: { distance: 9 } }, hostile: 1000 };
  const threat = (over = {}) => ({ id: 'e', hurt: true, ...over });
  const rooms = {
    A: { ...open, threat: threat({ hurt: false }) },
    B: { ...open, threat: threat(), taken: true },
    C: { ...open, threat: threat(), sources: {} },
    D: { ...open, threat: null },
    E: { ...open, threat: threat(), fighters: 2 },
    F: { ...open }, // the enemy left
    G: { ...open, threat: threat() },
    H: { ...open, threat: threat({ strong: true, shooter: { hits: 9, damage: 8, heal: 7 } }) },
    I: { ...open, threat: threat(), fighters: 2, foughtAt: 600 },
    J: { ...open, threat: threat({ hurt: false }), taken: true }, // never hurt us comes before taken
    K: { ...open, threat: threat(), via: 'V' }, // the neighbor on the way is another player's
    L: { ...open, threat: threat(), via: 'W' }, // and this one is open
    V: { seen: 1, taken: true },
    W: { seen: 1, taken: false },
  };
  const src = { game: {}, fighter: { wanted: ({ threat }) => (threat.strong ? null : ['attack']) } };
  const orders = watchOrders(src);
  orders.read({ remote: { H: rooms } }, [], () => 800, 1100);
  assert.deepEqual(orders.why, { unhurt: 2, taken: 1, noWay: 2, crowd: 1, noBody: 1, usedUp: 1, notSeen: 1, notOrdered: 3 });
  assert.equal(Object.values(orders.why).reduce((a, b) => a + b), Object.values(rooms).filter((r) => r.hostile).length);
  orders.read({ remote: { H: { G: { ...open, threat: threat() } } } }, [], () => 800, 1201);
  assert.equal(orders.why.notSeen, 2);
});

test('a crowd is told apart from raiders that no body beats, and those are counted by their numbers', () => {
  const open = { sources: { s: { distance: 9 } }, hostile: 1000 };
  const shooter = (hits) => ({ id: 'e', hurt: true, shooter: { hits, damage: 30, heal: 24 } });
  // Beats 600 hits, more with a higher capacity, and only one that hurt us then.
  const wanted = ({ threat, hurtBy, fighters }, capacity) =>
    fighters === 0 && !threat.melee && (threat.shooter.hits <= 600 || (capacity >= 1300 && hurtBy?.[threat.id])) ? ['ranged_attack'] : null;
  const src = { game: {}, fighter: { wanted } };
  const why = (record, capacity) => whyNone({}, { ...open, ...record }, src, capacity, 1100);
  assert.equal(why({ threat: null }, 1300), 'crowd');
  assert.equal(why({ threat: shooter(900), hurtBy: { e: 2000 } }, 800), 'noBody');
  assert.equal(why({ threat: shooter(900) }, 1300), 'noBody');
  assert.equal(why({ threat: shooter(900), hurtBy: { e: 2000 } }, 1300), 'notOrdered');
  const orders = watchOrders(src);
  const pair = { ...shooter(500), melee: { hits: 700, damage: 60, heal: 0 } };
  const rooms = { A: { ...open, threat: shooter(900) }, B: { ...open, threat: null }, C: { ...open, threat: pair } };
  orders.read({ remote: { H: rooms } }, [], () => 800, 1100);
  orders.read({ remote: { H: { A: rooms.A } } }, [], () => 800, 1101);
  assert.equal(orders.why.crowd, 1);
  assert.deepEqual(orders.raiders(), [['shooter 900/30/24', 2], ['melee 700/60/0', 1]]);
  assert.deepEqual(topRaiders([['a', 1], ['b', 2]], [['a', 4], ['c', 3], ['d', 1]]), [['a', 5], ['c', 3], ['b', 2]]);
});

test('of two raiders the one that a fighter loses to alone is named, the second one too', () => {
  const open = { sources: { s: { distance: 9 } }, hostile: 1000 };
  const wanted = ({ threat }) => (threat.shooter ? null : ['attack']);
  const orders = watchOrders({ game: {}, fighter: { wanted } });
  const threat = { id: 'e', hurt: true, melee: { hits: 700, damage: 60, heal: 0 }, shooter: { hits: 500, damage: 30, heal: 0 } };
  orders.read({ remote: { H: { A: { ...open, threat } } } }, [], () => 800, 1100);
  assert.deepEqual(orders.raiders(), [['shooter 500/30/0', 1]]);
});

test('a room of ours counts as taken only while it is not defending itself', () => {
  const record = { sources: { s: { distance: 9 } }, hostile: 1000, taken: true, claimed: true, threat: { id: 'e', hurt: true } };
  const why = (name, posture) => {
    const orders = watchOrders({ game: {}, fighter: { wanted: () => ['attack'] } });
    orders.read({ remote: { H: { [name]: record }, O: {} }, stats: { rooms: { O: { posture }, X: { posture } } } }, [], () => 800, 1100);
    return Object.keys(orders.why).find((key) => orders.why[key]);
  };
  assert.equal(why('O', 'defend'), 'notOrdered');
  assert.equal(why('O', 'grow'), 'taken');
  assert.equal(why('X', 'defend'), 'taken'); // not one of our homes
});

test('a home with a living fighter has no reasons, so they add up to the ticks without a fighter', () => {
  const room = { sources: { s: { distance: 9 } }, hostile: 1000, threat: { id: 'e', hurt: true } };
  const memory = { remote: { H: { A: room, B: room } }, creeps: { f: { role: 'fighter', home: 'H' }, m: { role: 'remoteMiner', home: 'H' } } };
  const fighters = watchFighters();
  const orders = watchOrders({ game: {}, fighter: { wanted: () => ['attack'] } });
  // A fighter in the room, one that spawns, none but a miner, none at all.
  for (const creeps of [[{ name: 'f', room: 'A' }], [{ name: 'f', room: 'H', spawning: true }], [{ name: 'm', room: 'A' }], []]) {
    fighters.read(memory, creeps);
    orders.read(memory, creeps, () => 800, 1100);
  }
  assert.equal(fighters.seen.none, 4);
  assert.equal(Object.values(orders.why).reduce((a, b) => a + b), fighters.seen.none);
});

test('the fighters ordered are counted once each, pairs apart by whom they go against', () => {
  const orders = watchOrders({});
  const creeps = {
    a: { role: 'fighter', home: 'H', room: 'A' },
    b: { role: 'fighter', home: 'H', room: 'A', pair: 5 },
    c: { role: 'fighter', home: 'H', room: 'A', pair: 5, second: true },
    d: { role: 'fighter', home: 'H', room: 'B', pair: 7 },
  };
  const remote = { H: { A: { threat: { id: 'e' }, hurtBy: { e: 99 } }, B: { threat: { id: 'npc' } } } };
  orders.read({ remote, creeps });
  orders.read({ remote, creeps });
  assert.deepEqual(orders.orders, { single: 1, pairsPlayer: 1, pairsInvader: 1 });
});

test('the duel report says how the rooms were held and where the fighters were, and the notice keeps it', () => {
  const side = { energy: 1, rooms: 1, rcl: 1, spawns: 1, spawnLostAt: null, creeps: 1, lost: 0, damage: 0, cpuMax: 1, errors: 0, errorKinds: [] };
  const closedWhy = { unhurt: 11, taken: 12, noWay: 13, crowd: 14, noBody: 15, usedUp: 16, notSeen: 17, notOrdered: 18 };
  const fighterOrders = { single: 21, pairsPlayer: 22, pairsInvader: 23 };
  const lines = report('hivemind', { ticks: 5, seed: '1', safe: 0, closedFighters: { there: 1, coming: 2, none: 98 }, closedWhy, closedRaiders: [['shooter 900/30/24', 1500]], fighterOrders, held: { W1N1: [1200, 30, 1] }, sides: [side, side] }).join('\n');
  const kept = notice('Duel', lines);
  assert.match(kept, /room W1N1 reserved by our colony for 1,200 ticks, by others for 30, lost 1 times/);
  assert.match(kept, /neighbor ticks closed, no body wins: shooter 900\/30\/24 \(hits\/damage\/heal\) for 1,500/);
  assert.match(kept, /neighbor ticks closed, no fighter/);
  for (const [i, why] of ['never hurt us', 'taken', 'no way', 'too many', 'no body wins', 'count used up', 'not seen', 'wanted, not ordered'].entries()) {
    assert.match(kept, new RegExp(`neighbor ticks closed, no fighter: ${why} +- +${11 + i}(%0A|$)`, 'm'));
  }
  assert.match(kept, /fighters ordered alone: 21, pairs against a player: 22, pairs against invaders: 23/);
});

test('a room we win back while the rival still holds it stays ours, and is free for it again once ours runs out', async () => {
  const w = world({ A: {} });
  addRival(w.server, w.bot, ['A'], 1);
  await w.tick(10);
  const ours = { user: 'us', endTime: w.time + 5 };
  w.controllers.A.reservation = { ...ours };
  await w.tick(5);
  assert.deepEqual(w.controllers.A.reservation, ours);
  await w.tick();
  assert.equal(w.controllers.A.reservation.user, 'rival');
});

test('with --gcl the rival comes for every room but the first home, without it for the neighbors alone', () => {
  const names = Object.keys(generateMap('1').rooms);
  assert.deepEqual(contestRooms(names, null), neighborsOf(names));
  assert.deepEqual(contestRooms(names, 2), names.filter((name) => name !== ROOM));
  assert.ok(contestRooms(names, 2).length > neighborsOf(names).length);
});

const root = path.join(__dirname, '..');

test('without --poor the run has the new rival, with it the old one, which kills no reserver', async () => {
  const results = await Promise.all([[], ['--poor']].map(async (extra) => {
    const { stdout } = await run([path.join('sim', 'run.cjs'), '20', '--map', '1', '--contest', '5', ...extra], { cwd: root });
    return JSON.parse(stdout.split('\n').find((l) => l.startsWith('RESULT ')).slice(7));
  }));
  assert.deepEqual(results.map((r) => [r.contest, r.rivalFrom, r.reserversKilled]), [[5, 5, 0], [5, 5, undefined]]);
  assert.deepEqual(results[0].held.W1N1, [0, 16, 0]);
});

// Without the user the colony has no name to read for the reservation. A server keeps its process alive.
test('the rival is a user of the world on a map that is not poor', async () => {
  const { stdout, stderr } = await runScript(['-e', `
const { log } = console; // the server replaces it
const { startColony, stopColony } = require('./sim/world.cjs');
startColony({ src: 'src', seed: '1', contest: 5 }).then(async ({ server }) => {
  const user = await server.common.storage.db.users.findOne({ _id: 'rival' });
  const result = JSON.stringify(user && user.username);
  require('fs').writeFileSync(process.env.SIM_RESULT, result || 'null');
  stopColony(server);
  log(result);
  process.exit(0);
});`], { cwd: root });
  assert.equal(stderr, '');
  assert.equal(JSON.parse(stdout), 'Rival');
});
