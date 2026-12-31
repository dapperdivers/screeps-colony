const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

// Screeps modules load each other by bare name.
process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();

Object.assign(globalThis, {
  FIND_HOSTILE_CREEPS: 'hostiles', FIND_MY_STRUCTURES: 'mine', FIND_MY_CREEPS: 'creeps', FIND_MY_SPAWNS: 'spawns',
  FIND_MY_CONSTRUCTION_SITES: 'sites', FIND_DROPPED_RESOURCES: 'dropped', STRUCTURE_TOWER: 'tower', FIND_STRUCTURES: 'structures',
  STRUCTURE_RAMPART: 'rampart', STRUCTURE_CONTAINER: 'container', RESOURCE_ENERGY: 'energy', TOWER_ENERGY_COST: 10,
  ATTACK: 'attack', RANGED_ATTACK: 'ranged_attack', WORK: 'work', EVENT_ATTACK: 1,
  TOUGH: 'tough', MOVE: 'move', CARRY: 'carry', CLAIM: 'claim', OK: 0,
});
const economy = require('economy');
const survey = require('survey');
const situation = require('situation');
const { posture, read, assess, current } = situation;

const facts = (over = {}) => ({
  level: 3, protection: { ticks: 0, charges: 1, cooldown: 0 }, defense: 'ready', threat: 'none', economy: 'balanced', bucket: 10000, ...over,
});
const safe = { ticks: 1000, charges: 1, cooldown: 0 };
const name = (over) => posture(facts(over)).name;

test('rebuild: the spawn is lost, whatever else is true', () => {
  assert.equal(name({ economy: 'lost' }), 'rebuild');
  assert.equal(name({ economy: 'lost', threat: 'spawn', defense: 'none' }), 'rebuild');
  assert.equal(name({ economy: 'lost', protection: safe }), 'rebuild');
});

test('defend: armed hostiles without safe mode, before fortify', () => {
  for (const threat of ['armed', 'spawn']) {
    assert.equal(name({ threat, defense: 'none' }), 'defend');
    assert.equal(name({ threat, defense: 'empty', level: 1 }), 'defend');
  }
  assert.equal(name({ threat: 'spawn' }), 'defend');
  assert.equal(name({ threat: 'unarmed' }), 'grow');
});

test('defend: at the spawn whatever the tower does, away from it only without a ready one', () => {
  for (const defense of ['ready', 'empty', 'building', 'none']) {
    const otherwise = defense === 'ready' ? 'grow' : 'fortify';
    assert.equal(name({ defense, threat: 'spawn' }), 'defend', defense);
    assert.equal(name({ defense, threat: 'armed' }), defense === 'ready' ? 'grow' : 'defend', defense);
    assert.equal(name({ defense, threat: 'unarmed' }), otherwise, defense);
    assert.equal(name({ defense, threat: 'none' }), otherwise, defense);
    for (const threat of ['spawn', 'armed', 'unarmed', 'none']) assert.equal(name({ defense, threat, protection: safe }), 'grow');
  }
});

test('fortify: no safe mode and no ready tower from level 3 on', () => {
  for (const defense of ['none', 'building', 'empty']) {
    assert.equal(name({ defense }), 'fortify');
    assert.equal(name({ defense, level: 8 }), 'fortify');
    assert.equal(name({ defense, level: 2 }), 'grow');
  }
});

test('grow: everything else, and a safe mode charge is not protection', () => {
  assert.equal(name({}), 'grow');
  for (const economyFact of ['starting', 'short', 'surplus']) assert.equal(name({ economy: economyFact }), 'grow');
  assert.equal(name({ defense: 'none', protection: { ticks: 0, charges: 3, cooldown: 0 } }), 'fortify');
});

test('the same colony chooses differently with and without safe mode', () => {
  for (const over of [{ threat: 'armed', defense: 'empty' }, { threat: 'spawn' }, { defense: 'none' }]) {
    assert.notEqual(name(over), 'grow');
    assert.equal(name({ ...over, protection: safe }), 'grow');
  }
});

// A colony with a spawn at 25,25 and whatever else is listed.
function room({ level = 3, controller = {}, spawns, towers = [], sites = [], hostiles = [], creeps = [] } = {}) {
  const spawn = { pos: { inRangeTo: (h, n) => h.distance <= n }, hits: 5000, hitsMax: 5000 };
  const found = { spawns: spawns || [spawn], mine: towers, sites, hostiles, creeps };
  return {
    name: 'HOME', controller: { level, ...controller }, getEventLog: () => [],
    find: (what, opts = {}) => (found[what] || []).filter(opts.filter || (() => true)),
  };
}
const tower = (energy) => ({ structureType: 'tower', store: { energy } });
const hostile = (distance, part = 'attack') => ({ distance, getActiveBodyparts: (p) => (p === part ? 1 : 0) });
const worker = (role) => ({ memory: { role, source: 's' } });
const world = (time = 1000) => {
  globalThis.Game = { time, cpu: { bucket: 9000 } };
  globalThis.Memory = {};
};

test('read() gives the defense, the threat and the protection', () => {
  world();
  const of = (over) => read(room(over));
  assert.equal(of({}).defense, 'none');
  assert.equal(of({ sites: [{ structureType: 'tower' }] }).defense, 'building');
  assert.equal(of({ towers: [tower(9)] }).defense, 'empty');
  assert.equal(of({ towers: [tower(9), tower(10)] }).defense, 'ready');
  assert.equal(of({}).threat, 'none');
  assert.equal(of({ hostiles: [hostile(3, 'move')] }).threat, 'unarmed');
  assert.equal(of({ hostiles: [hostile(9)] }).threat, 'armed');
  assert.equal(of({ hostiles: [hostile(8)] }).threat, 'spawn');
  assert.deepEqual(of({ controller: { safeMode: 5, safeModeAvailable: 2, safeModeCooldown: 7 } }).protection, { ticks: 5, charges: 2, cooldown: 7 });
  assert.deepEqual(of({}).protection, { ticks: 0, charges: 0, cooldown: 0 });
  assert.equal(of({}).bucket, 9000);
});

test('read() gives the economy from the spawn, the crew and what waits at the controller', () => {
  world();
  const { dropSpot, pilesBeside, controllerContainer } = economy;
  try {
    let waiting = [0, 0];
    Object.assign(economy, {
      dropSpot: () => ({}),
      pilesBeside: () => [{ amount: waiting[0] }],
      controllerContainer: () => ({ store: { energy: waiting[1] } }),
    });
    const creeps = [worker('miner'), worker('hauler')];
    assert.equal(read(room({ spawns: [] })).economy, 'lost');
    assert.equal(read(room({ creeps: [worker('miner')] })).economy, 'starting');
    for (const [pile, stored, expected] of [[199, 0, 'short'], [100, 100, 'balanced'], [999, 0, 'balanced'], [500, 500, 'surplus']]) {
      waiting = [pile, stored];
      assert.equal(read(room({ creeps })).economy, expected, `${pile} + ${stored}`);
    }
  } finally {
    Object.assign(economy, { dropSpot, pilesBeside, controllerContainer });
  }
});

test('the facts are worked out once per room and tick', () => {
  world();
  const home = room();
  const first = read(home);
  assert.equal(read(home), first);
  assert.notEqual(read(room()), first);
  Game.time++;
  assert.notEqual(read(home), first);
});

test('a safer posture counts at once, a less safe one after 5 ticks without a reason for the held one', () => {
  world();
  const calm = { towers: [tower(1000)] };
  const at = (time, over) => {
    Game.time = time;
    return assess(room(over)).name;
  };
  assert.equal(at(1000, calm), 'grow');
  assert.equal(at(1001, { ...calm, hostiles: [hostile(5)] }), 'defend');
  assert.equal(at(1003, calm), 'defend');
  assert.equal(at(1004, { ...calm, hostiles: [hostile(5)] }), 'defend'); // the wait starts over
  assert.equal(at(1008, calm), 'defend');
  assert.equal(at(1009, calm), 'grow');
  assert.equal(at(1010, {}), 'fortify');
  assert.equal(at(1011, { spawns: [] }), 'rebuild');
  // What is asked for in the meantime is less safe, so it doesn't keep the held one.
  assert.equal(at(1015, {}), 'rebuild');
  assert.equal(at(1016, {}), 'fortify');
  assert.deepEqual(Memory.situation.HOME, { name: 'fortify', why: 'no safe mode and no ready tower', last: 1016 });
});

test('safe mode fires when the economy fact throws', () => {
  world();
  const { controllerContainer } = economy;
  const done = [];
  const home = room({ towers: [tower(0)], hostiles: [hostile(3)], creeps: [worker('miner'), worker('hauler')] });
  Object.assign(home.controller, { safeModeAvailable: 1, activateSafeMode: () => done.push('safeMode') });
  try {
    economy.controllerContainer = () => {
      throw new Error('broken');
    };
    assert.throws(() => read(home), /broken/);
    require('defense').run(home);
    assert.deepEqual(done, ['safeMode']);
  } finally {
    Object.assign(economy, { controllerContainer });
  }
});

test('what is held in Memory survives a new upload', () => {
  world();
  Memory.situation = { HOME: { name: 'defend', why: 'armed hostiles and no safe mode', last: 996 } };
  const home = room({ towers: [tower(1000)] });
  assert.equal(current(home), undefined);
  assert.equal(assess(home).name, 'defend');
  assert.equal(current(home).name, 'defend');
});

test('when read() fails, towers still shoot and home creeps are ordered, but no remote ones', () => {
  const done = [];
  const spawn = { pos: { inRangeTo: () => false }, hits: 5000, hitsMax: 5000, spawnCreep: (body, id, opts) => (done.push(opts.memory.role), 0) };
  const gun = { ...tower(1000), pos: { x: 1, y: 1 }, attack: () => done.push('shot') };
  const home = room({ spawns: [spawn], towers: [gun], hostiles: [{ ...hostile(20), pos: { x: 2, y: 2 }, body: [], hits: 100 }] });
  Object.assign(home, { energyCapacityAvailable: 550, energyAvailable: 550, controller: { my: true, level: 3 } });
  Object.assign(globalThis, {
    TOWER_POWER_ATTACK: 600, TOWER_OPTIMAL_RANGE: 5, TOWER_FALLOFF_RANGE: 20, TOWER_FALLOFF: 0.75, HEAL: 'heal', WORK: 'work',
    TOUGH: 'tough', CARRY: 'carry', MOVE: 'move', CLAIM: 'claim', OK: 0, BODYPART_COST: { work: 100, carry: 50, move: 50 },
  });
  const remote = require('remote');
  // The rest of the colony has no part in this and would need far more of the game.
  for (const [id, exports] of [['planner', { run() {} }], ['roles', { run() {} }], ['recovery', { run() {}, act: () => false }]]) {
    require.cache[require.resolve(id)] = /** @type {any} */ ({ exports });
  }
  const { loop } = require('main');
  const originals = { read: situation.read, survey: survey.survey, nextCreep: remote.nextCreep, log: console.log };
  const errors = [];
  const remoteOrders = [];
  try {
    globalThis.Game = { time: 1001, rooms: { HOME: home }, creeps: {}, spawns: {}, map: { describeExits: () => ({}) }, cpu: { getUsed: () => 0, bucket: 10000 } };
    globalThis.Memory = {};
    console.log = (line) => errors.push(line.split('\n')[0]);
    situation.read = () => {
      throw new Error('broken');
    };
    survey.survey = () => ({ sources: [], harvesters: 0, builders: 0, upgraders: 0, energy: 550, pile: 0 });
    remote.nextCreep = (colony, capacity) => (remoteOrders.push(colony.open), originals.nextCreep(colony, capacity));
    loop();
    assert.ok(done.includes('shot'));
    assert.ok(done.includes('harvester'));
    assert.ok(errors.some((line) => line.startsWith('ERROR situation: Error: broken')), errors.join('\n'));
    assert.equal(remote.survey(home).open, false);
    assert.equal(Memory.stats.rooms.HOME.posture, undefined);
    assert.ok(!remoteOrders.includes(true));
  } finally {
    Object.assign(situation, { read: originals.read });
    Object.assign(survey, { survey: originals.survey });
    Object.assign(remote, { nextCreep: originals.nextCreep });
    console.log = originals.log;
  }
});

// `creeps` living ones and a bucket, at a tick. Memory stays from call to call.
const spends = (time, bucket, creeps, limit = 20) => {
  globalThis.Game = { ...globalThis.Game, time, cpu: { bucket, limit }, creeps: Object.fromEntries(Array(creeps).fill(0).map((_, i) => [i, {}])) };
  return situation.spends();
};

test('CPU is spent from a full bucket on, for a while, and again only when it is full', () => {
  globalThis.Memory = {};
  assert.equal(spends(1000, 9999, 40), false);
  assert.equal(spends(1001, 10000, 40), true);
  assert.equal(spends(2500, 5000, 40), true); // stays open, also after a new upload: it is in Memory
  assert.equal(spends(2501, 9999, 40), false); // the time is over and the bucket not full
  assert.equal(spends(2502, 10000, 40), true);
  assert.equal(spends(2503, 4999, 40), false); // at once
  assert.equal(spends(2504, 9999, 40), false);
});

test('it opens only while the forecast for the living creeps fits into the CPU, and creeps ordered since do not close it', () => {
  globalThis.Memory = {};
  assert.equal(spends(1000, 10000, 72), false); // 20.2 of 20
  assert.equal(spends(1001, 10000, 71), true);
  assert.equal(spends(1002, 9000, 80), true);
  assert.equal(spends(2501, 10000, 80), false);
  assert.equal(spends(2502, 10000, 80, 30), true); // more CPU
});
