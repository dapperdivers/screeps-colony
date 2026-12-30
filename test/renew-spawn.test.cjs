const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

// Screeps modules load each other by bare name.
process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();

Object.assign(globalThis, {
  WORK: 'work', CLAIM: 'claim', TOUGH: 'tough', ATTACK: 'attack', RANGED_ATTACK: 'ranged_attack', HEAL: 'heal', MOVE: 'move', CARRY: 'carry', FIND_MY_SPAWNS: 'spawns', OK: 0, BODYPART_COST: { carry: 50, move: 50, work: 100, claim: 600 } });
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
  globalThis.Game = { time: 1, creeps: {} };
  const spawn = { spawnCreep: () => -6 };
  globalThis.Memory = {};
  let spawns = [spawn];
  remote.orderingSpawns = () => spawns;
  const run = () => spawning.run({ controller: { level: 6 }, find: () => spawns, energyCapacityAvailable: 1300 });
  const due = (role) => ({ role, room: 'EAST', body: ['move'] });
  for (const role of ['remoteMiner', 'reserver']) {
    away = due(role);
    run();
  }
  away = null;
  home = due('harvester');
  run();
  assert.equal(asked, 0);
  // Nor with two spawns.
  spawns = [spawn, { spawnCreep: () => -6 }];
  run();
  home = null;
  away = due('reserver');
  run();
  away = null;
  assert.equal(asked, 0);
  spawns = [spawn];
  home = null;
  run();
  away = due('remoteHauler');
  run();
  assert.equal(asked, 2);
});
