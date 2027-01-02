const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

// Screeps modules load each other by bare name.
process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();

Object.assign(globalThis, { FIND_HOSTILE_CREEPS: 'hostiles', FIND_MY_SPAWNS: 'spawns', EVENT_HARVEST: 5, OK: 0 });
let intruders = require('intruders');
const totals = require('totals');

const creep = (username, parts, { id = username, ttl = 900, boost } = {}) => ({
  id,
  owner: { username },
  ticksToLive: ttl,
  body: parts.map((type) => ({ type, hits: 100, boost })),
  getActiveBodyparts: (type) => parts.filter((p) => p === type).length,
});
const rooms = (lists, mine = []) => Object.fromEntries(Object.entries(lists).map(([name, hostiles]) => [
  name,
  { name, controller: { my: mine.includes(name) }, find: (what) => (what === 'hostiles' ? hostiles : []), getEventLog: () => [] },
]));
function tick(time, lists, mine) {
  Object.assign(globalThis.Game, { time, rooms: rooms(lists, mine) });
  intruders.run();
  return Memory.intruders;
}
function reload() {
  delete require.cache[require.resolve('intruders')];
  intruders = require('intruders');
}
test.beforeEach(() => {
  globalThis.Game = { time: 0, rooms: {}, creeps: {}, spawns: {}, cpu: { getUsed: () => 1 } };
  globalThis.Memory = {};
  // Afresh, as after a global reset: it keeps the tick of its last run.
  reload();
  totals.begin();
});

test('writes nothing while nobody comes, and leaves out keepers and those who pass through', () => {
  assert.equal(tick(1, { A: [] }), undefined);
  assert.equal(tick(2, { A: [creep('Source Keeper', ['attack']), creep('bob', ['move', 'work'])] }), undefined);
});

test('in a room of ours everybody counts', () => {
  assert.equal(tick(1, { A: [creep('bob', ['move'])] }, ['A'])[0].player, 1);
});

test('tells invaders from players, and keeps the most seen at once', () => {
  tick(1, { A: [creep('Invader', ['attack', 'attack'])] });
  const [visit] = tick(2, { A: [creep('Invader', ['attack']), creep('bob', ['ranged_attack', 'heal'], { boost: 'KO', ttl: 1200 })] });
  assert.deepEqual(visit, {
    room: 'A', from: 1, to: 2, npc: 1, player: 1, owners: ['bob'], attack: 2, ranged: 1, heal: 1, claim: 0, ttl: 1200, boosted: true,
  });
});

test('a short gap is the same visit, a long one a new one', () => {
  const list = { A: [creep('bob', ['attack'])] };
  tick(1, list);
  assert.equal(tick(101, list).length, 1);
  assert.equal(tick(202, list).length, 2);
});

test('says when a player has hurt us', () => {
  const list = { A: [creep('bob', ['attack'], { id: 'x' })] };
  assert.equal(tick(1, list)[0].hurt, undefined);
  Memory.remote = { H: { A: { hurtBy: { x: 500 } } } };
  assert.equal(tick(2, list)[0].hurt, true);
});

test('counts the creeps we lost by role, also where nobody was seen', () => {
  Game.creeps = { r: { id: 'r', ticksToLive: 800, room: { name: 'A' } } };
  Memory.creeps = { r: { role: 'reserver' } };
  totals.end();
  Game.creeps = {};
  Game.time = 1;
  totals.begin();
  const [visit] = tick(1, {});
  assert.equal(visit.room, 'A');
  assert.equal(visit.npc + visit.player, 0);
  assert.deepEqual(visit.lost, { reserver: 1 });
});

test('stays small', () => {
  const crowd = Array.from({ length: 9 }, (_, i) => creep(`p${i}`, ['attack']));
  for (let i = 0; i < 30; i++) tick(1 + i * 200, { A: crowd });
  assert.equal(Memory.intruders.length, 20);
  assert.equal(Memory.intruders[19].from, 1 + 29 * 200);
  assert.equal(Memory.intruders[19].owners.length, 5);
});

test('starts again when Memory holds something else', () => {
  Memory.intruders = /** @type {any} */ ('broken');
  assert.equal(tick(1, { A: [creep('bob', ['attack'])] }).length, 1);
});

// Sources at 10,10 and on, as remote.js keeps them; the room is open, seen and reserved.
const record = (more = {}, sources = 1) => ({ seen: 1, reserved: 99999, sources: Object.fromEntries(Array.from({ length: sources }, (_, i) => [`s${i}`, { x: 10 + 20 * i, y: 10 }])), ...more });
const row = (more = {}) => ({ since: 1, home: 'H', sources: 1, mined: 10, lapsed: 0, closed: 0, unreserved: 0, onWay: 0, none: 0, ...more });
const mining = (rows) => { Memory.stats.totals.remote = rows; };
const lost = () => (Memory.intruders || []).map((v) => [v.room, v.from, v.to, v.lost]);

test('a harvester beside a source of a room we mine counts, one passing through does not', () => {
  const at = (x, parts = ['move', 'work'], name = 'bob') => ({ ...creep(name, parts), pos: { x, y: 10 } });
  Memory.remote = { H: { A: record() } };
  assert.equal(tick(1, { A: [at(11)] }), undefined, 'no row: we do not mine it');
  mining({ A: row() });
  assert.equal(tick(2, { A: [at(12), at(11, ['move']), at(11, ['work'], 'Source Keeper'), at(11, ['work'], 'Invader')] }), undefined);
  const [visit] = tick(3, { A: [at(11), at(30)] });
  assert.deepEqual([visit.player, visit.owners, visit.attack], [1, ['bob'], 0]);
});

test('a lapse is written once, also with two homes, and not when the room is ours', () => {
  Memory.remote = { H: { A: record({ reserved: 10 }) }, I: { A: record({ reserved: 8 }) } };
  mining({ A: row() });
  for (let time = 7; time <= 14; time++) tick(time, {});
  assert.deepEqual(lost(), [['A', 10, 10, { reservation: 1 }]]);
  // Seen to be gone: remote.js sets `reserved` to this tick.
  Memory.remote.H.A.reserved = 500;
  tick(15, {});
  Memory.remote.H.A.reserved = 16;
  tick(16, {});
  assert.deepEqual(lost(), [['A', 10, 16, { reservation: 2 }]]);
  Memory.remote = { H: { B: record({ reserved: 20 }) } };
  mining({ B: row() });
  for (let time = 17; time <= 22; time++) tick(time, { B: [] }, ['B']);
  assert.equal(lost().length, 1);
});

test('a skipped tick does not hide a lapse, and a reservation held at one tick writes nothing', () => {
  Memory.remote = { H: { A: record() } };
  mining({ A: row() });
  for (let time = 1; time <= 50; time++) {
    Memory.remote.H.A.reserved = time + 1;
    tick(time, {});
  }
  assert.equal(Memory.intruders, undefined);
  tick(55, {});
  assert.deepEqual(lost(), [['A', 55, 55, { reservation: 1 }]]);
});

// Ticks of totals.js and this module, with a remote miner for W2N1 beside its source or away.
function play(time, { beside = false, mined = 10 } = {}) {
  const pos = beside ? { roomName: 'W2N1', x: 11, y: 10 } : { roomName: 'H', x: 11, y: 10 };
  Object.assign(Game, { time, rooms: {}, creeps: { m: { name: 'm', id: 'm', pos, ticksToLive: 900 } } });
  Memory.creeps = { m: { role: 'remoteMiner', home: 'H', room: 'W2N1', source: 's0' } };
  if (!Memory.stats.totals.remote.W2N1) mining({ W2N1: row({ mined }) });
  totals.begin();
  intruders.run();
}
const span = (from, to, more) => { for (let time = from; time <= to; time++) play(time, more); };

test('a gap of 99 ticks writes nothing, one of 100 does and goes on', () => {
  Memory.remote = { H: { W2N1: record() } };
  play(1000, { beside: true });
  span(1001, 1099);
  play(1100, { beside: true });
  assert.equal(Memory.intruders, undefined);
  span(1101, 1199);
  assert.equal(Memory.intruders, undefined);
  play(1200);
  assert.deepEqual(lost(), [['W2N1', 1101, 1200, { minerTicks: 100 }]]);
  // Also over a global reset and a skipped tick.
  reload();
  play(1202);
  assert.deepEqual(lost(), [['W2N1', 1101, 1202, { minerTicks: 102 }]]);
});

test('a room closed by hostiles or taken by somebody else gives no minerTicks, and closing ends a gap', () => {
  for (const shut of [{ hostile: 99999 }, { taken: true }]) {
    Memory.remote = { H: { W2N1: record(shut) } };
    span(1, 300);
    assert.equal(Memory.intruders, undefined, JSON.stringify(shut));
  }
  Memory.remote = { H: { W2N1: record() } };
  span(301, 450);
  assert.deepEqual(lost(), [['W2N1', 301, 450, { minerTicks: 150 }]]);
  Memory.remote.H.W2N1.hostile = 99999;
  play(451);
  delete Memory.remote.H.W2N1.hostile;
  span(452, 550);
  assert.equal(Memory.intruders[0].lost.minerTicks, 150);
});

test('nothing counts before the first miner of a room has arrived, and a room without a row is dropped', () => {
  Memory.remote = { H: { W2N1: record() } };
  span(1, 200, { mined: 0 });
  assert.equal(Memory.intruders, undefined);
  assert.equal(Memory.unmined, undefined);
  mining({ W2N1: row() });
  play(201);
  assert.ok(Memory.unmined.W2N1);
  Memory.remote = {};
  play(202);
  assert.equal(Memory.unmined, undefined);
});

test('a Memory.intruders of before goes on, with and without `lost`', () => {
  const old = { room: 'A', from: 1, to: 1, npc: 0, player: 1, owners: ['bob'], attack: 0, ranged: 0, heal: 0, claim: 0, ttl: 5 };
  for (const more of [{}, { lost: { reserver: 1 } }]) {
    reload();
    Memory.intruders = [{ ...old, ...more }];
    Memory.remote = { H: { A: record({ reserved: 50 }) } };
    mining({ A: row() });
    tick(50, {});
    assert.deepEqual(lost(), [['A', 1, 50, { ...more.lost, reservation: 1 }]]);
  }
});
