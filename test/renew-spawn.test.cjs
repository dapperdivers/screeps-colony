const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

// Screeps modules load each other by bare name.
process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();

Object.assign(globalThis, {
  WORK: 'work', CLAIM: 'claim', TOUGH: 'tough', ATTACK: 'attack', RANGED_ATTACK: 'ranged_attack', HEAL: 'heal', MOVE: 'move', CARRY: 'carry', FIND_MY_SPAWNS: 'spawns', OK: 0 });
const remote = require('remote');
const renew = require('renew');
const settle = require('settle');
const survey = require('survey');
const miner = require('role.miner');
const upgrader = require('role.upgrader');
const spawning = require('spawning');

test('no renewing while a miner, a reserver or a home creep is due', () => {
  let asked = 0;
  renew.serve = () => (asked++, true);
  let away = null;
  let home = null;
  remote.survey = () => ({ sources: [] });
  remote.nextCreep = () => away;
  remote.help = () => null;
  settle.nextCreep = () => null;
  survey.survey = () => ({ sources: [], pile: 0 });
  require('role.harvester').restart = () => home;
  upgrader.first = () => null;
  require('role.builder').more = () => null;
  upgrader.more = () => null;
  require('role.mineral').next = () => null;
  miner.first = () => null;
  globalThis.Game = { time: 1 };
  globalThis.Memory = {};
  const spawn = { spawnCreep: () => -6 };
  const run = () => spawning.run({ find: () => [spawn], energyCapacityAvailable: 1300 });
  const due = (role) => ({ role, room: 'EAST', body: ['move'] });
  for (const role of ['remoteMiner', 'reserver']) {
    away = due(role);
    run();
  }
  away = null;
  home = due('harvester');
  run();
  assert.equal(asked, 0);
  home = null;
  run();
  away = due('remoteHauler');
  run();
  assert.equal(asked, 2);
});

// run() of a home with two spawns, of which the main one, 'a', renews if `renews`. Returns who ordered and who renewed.
function two(t, next, { renews = true, on = ['a', 'b'], busy = [] } = {}) {
  const ordered = [];
  const asked = [];
  const spawns = ['b', 'a'].map((id) => ({
    id, spawning: busy.includes(id) ? {} : null, spawnCreep: (_body, name) => (ordered.push([id, name.split('-')[0]]), 0),
  }));
  t.mock.method(remote, 'survey', () => ({ sources: [] }));
  t.mock.method(remote, 'nextCreep', () => (next && next.role !== 'harvester' ? next : null));
  t.mock.method(remote, 'ordered', () => {});
  t.mock.method(remote, 'help', () => null);
  // The main spawn comes first, as economy.workingSpawns gives them.
  t.mock.method(remote, 'orderingSpawns', () => spawns.filter((s) => on.includes(s.id)).sort((a, b) => a.id.localeCompare(b.id)));
  t.mock.method(renew, 'serve', (spawn) => (asked.push(spawn.id), renews));
  t.mock.method(settle, 'nextCreep', () => null);
  t.mock.method(survey, 'survey', () => ({ sources: [], pile: 0 }));
  t.mock.method(require('role.harvester'), 'restart', () => (next?.role === 'harvester' ? next : null));
  t.mock.method(upgrader, 'first', () => null);
  t.mock.method(require('role.builder'), 'more', () => null);
  t.mock.method(upgrader, 'more', () => null);
  t.mock.method(require('role.mineral'), 'next', () => null);
  t.mock.method(miner, 'first', () => null);
  globalThis.Game = { time: 1 };
  globalThis.Memory = {};
  spawning.run({ name: 'HOME', find: () => spawns, energyCapacityAvailable: 1300 });
  return { ordered, asked };
}
const due = (role) => ({ role, room: 'EAST', body: ['move'] });

test('while the main spawn renews, the second one orders the hauler that is due', (t) => {
  assert.deepEqual(two(t, due('remoteHauler')), { ordered: [['b', 'remoteHauler']], asked: ['a'] });
});

test('the renewing spawn gets no order, also with no other spawn free or nothing due', (t) => {
  assert.deepEqual(two(t, due('remoteHauler'), { busy: ['b'] }), { ordered: [], asked: ['a'] });
  assert.deepEqual(two(t, null), { ordered: [], asked: ['a'] });
});

test('the main spawn orders the hauler when it does not renew', (t) => {
  assert.deepEqual(two(t, due('remoteHauler'), { renews: false }), { ordered: [['a', 'remoteHauler']], asked: ['a'] });
});

test('no renewal at a main spawn that is off or busy', (t) => {
  assert.deepEqual(two(t, due('remoteHauler'), { on: ['b'] }), { ordered: [['b', 'remoteHauler']], asked: [] });
  assert.deepEqual(two(t, due('remoteHauler'), { busy: ['a'] }), { ordered: [['b', 'remoteHauler']], asked: [] });
});

test('a missing miner, reserver or home creep is ordered before any renewal, also with two spawns', (t) => {
  for (const role of ['remoteMiner', 'reserver', 'harvester']) {
    assert.deepEqual(two(t, due(role)), { ordered: [['a', role]], asked: [] });
    t.mock.restoreAll();
  }
});
