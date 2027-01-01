const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

// Screeps modules load each other by bare name.
process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();

Object.assign(globalThis, { FIND_HOSTILE_CREEPS: 'hostiles', FIND_MY_SPAWNS: 'spawns', EVENT_HARVEST: 5, OK: 0 });
const intruders = require('intruders');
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
test.beforeEach(() => {
  globalThis.Game = { time: 0, rooms: {}, creeps: {}, spawns: {}, cpu: { getUsed: () => 1 } };
  globalThis.Memory = {};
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
