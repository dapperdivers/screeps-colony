const test = require('node:test');
const assert = require('node:assert/strict');

Object.assign(globalThis, {
  Memory: {},
  FIND_HOSTILE_CREEPS: 'hostiles', FIND_MY_STRUCTURES: 'mine', FIND_STRUCTURES: 'structures', FIND_MY_CREEPS: 'creeps',
  FIND_MY_SPAWNS: 'spawns', FIND_MY_CONSTRUCTION_SITES: 'sites', STRUCTURE_TOWER: 'tower', STRUCTURE_WALL: 'constructedWall', STRUCTURE_RAMPART: 'rampart', STRUCTURE_CONTAINER: 'container',
  RESOURCE_ENERGY: 'energy', TOWER_ENERGY_COST: 10, ATTACK: 'attack', RANGED_ATTACK: 'ranged_attack',
  WORK: 'work', CLAIM: 'claim', EVENT_ATTACK: 1, HEAL: 'heal', HEAL_POWER: 12, RANGED_HEAL_POWER: 4, BOOSTS: { heal: { LO: { heal: 2 } } },
  TOWER_POWER_ATTACK: 600, TOWER_OPTIMAL_RANGE: 5, TOWER_FALLOFF_RANGE: 20, TOWER_FALLOFF: 0.75,
});
globalThis.Game = { time: 0 };
process.env.NODE_PATH = require('node:path').join(__dirname, '..', 'src');
require('node:module').Module._initPaths();
const { run, towerDamage } = require('../src/defense.js');

const range = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

// A room with a spawn at 25,25. `done` lists what the towers and the controller did.
function setUp({ energy = [], hostiles = [], creeps = [], structures = [], ramparts = [], spawnHits = 5000, events = [], controller = {} }) {
  const done = [];
  const found = { hostiles, creeps: creeps.map((c) => ({ memory: {}, ...c })), structures, sites: [] };
  const position = (x, y) => ({
    x,
    y,
    isEqualTo: (o) => Boolean(o) && o.x === x && o.y === y,
    inRangeTo: (o, n) => range(o.pos, { x, y }) <= n,
    findClosestByRange: (what, opts = {}) => {
      const all = (Array.isArray(what) ? what : found[what]).filter(opts.filter || (() => true));
      return all.sort((a, b) => range(a.pos, { x, y }) - range(b.pos, { x, y }))[0] || null;
    },
  });
  const tower = (amount) => ({
    structureType: 'tower',
    pos: position(23, 23),
    store: { energy: amount, getCapacity: () => 1000 },
    ...Object.fromEntries(['attack', 'heal', 'repair'].map((act) => [act, (target) => done.push([act, target.id])])),
  });
  const spawn = { structureType: 'spawn', pos: position(25, 25), hits: spawnHits, hitsMax: 5000 };
  found.spawns = [spawn];
  found.mine = [spawn, ...energy.map(tower), ...ramparts.map((hits) => ({ id: `rampart ${hits}`, structureType: 'rampart', hits, pos: { x: 25, y: 25 } }))];
  run({
    getEventLog: () => events,
    controller: { pos: { x: 40, y: 10 }, safeModeAvailable: 1, activateSafeMode: () => done.push(['safeMode']), ...controller },
    find: (type, opts = {}) => found[type].filter(opts.filter || (() => true)),
  });
  return done;
}
const hostile = (id, x, y, part = 'attack', { parts = 1, hits = 1000, boost } = {}) => ({
  id, hits, pos: { x, y }, body: new Array(parts).fill({ type: part, hits: 100, boost }),
  getActiveBodyparts: (p) => (p === part ? parts : 0),
});
const wounded = { id: 'wounded', pos: { x: 24, y: 24 }, hits: 100, hitsMax: 300 };
const damaged = { id: 'damaged', structureType: 'extension', pos: { x: 24, y: 22 }, hits: 500, hitsMax: 1000 };

test('a tower attacks the nearest hostile before it heals or repairs', () => {
  const hostiles = [hostile('far', 45, 45), hostile('near', 35, 35)];
  assert.deepEqual(setUp({ energy: [1000], hostiles, creeps: [wounded], structures: [damaged] }), [['attack', 'near']]);
});

test('a tower loses damage with distance like in the engine', () => {
  assert.deepEqual([1, 5, 10, 20, 40].map(towerDamage), [600, 600, 450, 150, 150]);
});

test('all towers shoot at the hostile that dies first, counting what healers give back', () => {
  const strong = hostile('strong', 24, 23, 'attack', { hits: 5000 });
  assert.deepEqual(setUp({ energy: [1000, 1000], hostiles: [strong, hostile('weak', 26, 25)] }), [['attack', 'weak'], ['attack', 'weak']]);
  // 25 HEAL beside it give the fighter 300 per tick, so it takes 1,000 / 300 ticks. The bare one dies in 2.
  const healer = hostile('healer', 30, 26, 'heal', { parts: 25, hits: 5000 });
  const hostiles = [hostile('healed', 29, 25), healer, hostile('bare', 20, 20)];
  assert.deepEqual(setUp({ energy: [1000], hostiles }), [['attack', 'bare']]);
});

test('towers keep half their energy from what they cannot kill, until it threatens the spawn', () => {
  const pair = (x, boost) => [hostile('fighter', x, 25), hostile('healer', x + 1, 25, 'heal', { parts: 25, hits: 5000, boost })];
  assert.deepEqual(setUp({ energy: [500], hostiles: pair(45) }), []);
  assert.deepEqual(setUp({ energy: [510], hostiles: pair(45) }).length, 1); // healers may slip, so it uses what it can spare
  assert.deepEqual(setUp({ energy: [1000, 1000, 1000], hostiles: pair(45) }).length, 3);
  assert.deepEqual(setUp({ energy: [1000], hostiles: pair(27, 'LO') }).length, 1);
  assert.deepEqual(setUp({ energy: [10], hostiles: pair(27, 'LO') }).length, 1);
});

test('no energy goes into repairs while a hostile is in the room', () => {
  assert.deepEqual(setUp({ energy: [1000, 500], hostiles: [hostile('healer', 45, 45, 'heal', { parts: 25 })], structures: [damaged], ramparts: [1] }), []);
});

test('a nearly lost rampart is repaired first, and the others after everything else', () => {
  const repaired = (ramparts, structures) => setUp({ energy: [1000], ramparts, structures });
  assert.deepEqual(repaired([50000, 9999], [damaged]), [['repair', 'rampart 9999']]);
  assert.deepEqual(repaired([50000, 10000], [damaged]), [['repair', 'damaged']]);
  assert.deepEqual(repaired([50000, 10000], []), [['repair', 'rampart 10000']]);
  assert.deepEqual(repaired([100000], []), []);
});

test('without hostiles it heals before it repairs, and leaves healthy creeps alone', () => {
  const healthy = { ...wounded, id: 'healthy', hits: 300 };
  assert.deepEqual(setUp({ energy: [1000], creeps: [healthy, wounded], structures: [damaged] }), [['heal', 'wounded']]);
  assert.deepEqual(setUp({ energy: [1000], creeps: [healthy], structures: [damaged] }), [['repair', 'damaged']]);
});

test('a repair never takes a tower below half its energy', () => {
  assert.deepEqual(setUp({ energy: [510], structures: [damaged] }), [['repair', 'damaged']]);
  assert.deepEqual(setUp({ energy: [509], structures: [damaged] }), []);
});

test('walls, ramparts and undamaged structures are not repaired', () => {
  const structures = [
    { ...damaged, structureType: 'constructedWall' },
    { ...damaged, structureType: 'rampart' },
    { ...damaged, hits: 1000 },
  ];
  assert.deepEqual(setUp({ energy: [1000], structures }), []);
});

test('safe mode is used when fighters are near the spawn and no tower can shoot', () => {
  const hostiles = [hostile('raider', 30, 25)];
  assert.deepEqual(setUp({ hostiles }), [['safeMode']]);
  assert.deepEqual(setUp({ hostiles, energy: [9] }), [['safeMode']]);
  assert.deepEqual(setUp({ hostiles: [hostile('archer', 30, 25, 'ranged_attack')] }), [['safeMode']]);
});

test('safe mode is used when the spawn falls below half its hits despite a loaded tower', () => {
  const hostiles = [hostile('raider', 26, 25)];
  assert.deepEqual(setUp({ hostiles, energy: [1000], spawnHits: 2499 }), [['attack', 'raider'], ['safeMode']]);
  assert.deepEqual(setUp({ hostiles, energy: [1000], spawnHits: 2500 }), [['attack', 'raider']]);
});

test('safe mode is not spent on distant or unarmed hostiles, or when it is not available', () => {
  assert.deepEqual(setUp({ hostiles: [hostile('far', 34, 25)] }), []);
  assert.deepEqual(setUp({ hostiles: [hostile('scout', 26, 25, 'move')] }), []);
  const hostiles = [hostile('raider', 26, 25)];
  for (const controller of [{ safeModeAvailable: 0 }, { safeMode: 100 }, { safeModeCooldown: 100 }]) {
    assert.deepEqual(setUp({ hostiles, controller }), []);
  }
});

test('with empty towers, a creep that dismantles the spawn brings safe mode, one that passes does not', () => {
  const near = { hostiles: [hostile('dismantler', 26, 26, 'work')] };
  const far = { hostiles: [hostile('miner', 33, 25, 'work')] };
  assert.deepEqual(setUp(near), [['safeMode']]);
  assert.deepEqual(setUp({ ...far, ramparts: [5000] }), []);
  assert.deepEqual(setUp({ ...far, spawnHits: 4999 }), [['safeMode']]);
  const events = [{ event: 1, objectId: 'x', data: { targetId: 'rampart 5000' } }];
  assert.deepEqual(setUp({ ...far, ramparts: [5000], events }), [['safeMode']]);
  assert.deepEqual(setUp({ hostiles: [hostile('miner', 34, 25, 'work')], spawnHits: 4999 }), []);
  assert.deepEqual(setUp({ ...near, energy: [1000] }), [['attack', 'dismantler']]);
  assert.deepEqual(setUp({ ...near, energy: [1000], spawnHits: 2499 }), [['attack', 'dismantler'], ['safeMode']]);
  assert.deepEqual(setUp({ hostiles: [hostile('spent', 26, 26, 'work', { parts: 0 })] }), []);
});

test('above the minimum, ramparts are raised one repair in 25 ticks', () => {
  for (const [time, expected] of [[1, []], [25, [['repair', 'rampart 50000']]]]) {
    Game.time = time;
    assert.deepEqual(setUp({ energy: [1000], ramparts: [50000] }), expected);
  }
  Game.time = 1;
  assert.deepEqual(setUp({ energy: [1000], ramparts: [9999] }), [['repair', 'rampart 9999']]);
  Game.time = 0;
});

test('during a raid healing stops at half a tower\'s energy, and in peace it does not', () => {
  const hostiles = [hostile('healer', 45, 45, 'heal', { parts: 25, hits: 5000 })];
  assert.deepEqual(setUp({ energy: [500], hostiles, creeps: [wounded] }), []);
  assert.deepEqual(setUp({ energy: [510], hostiles: [hostile('far', 45, 45, 'move')], creeps: [wounded] }).length, 1);
  assert.deepEqual(setUp({ energy: [500], creeps: [wounded] }), [['heal', 'wounded']]);
});

test('a container is the creeps\' to repair until it is below half its hits', () => {
  const container = (hits) => ({ id: 'container', structureType: 'container', pos: { x: 24, y: 22 }, hits, hitsMax: 250000 });
  assert.deepEqual(setUp({ energy: [1000], structures: [container(125000)] }), []);
  assert.deepEqual(setUp({ energy: [1000], structures: [container(124999)] }), [['repair', 'container']]);
});

// The controller is at 40,10 and the towers at 23,23: 15 away from a claimer at 38,10, so each does 300.
const claimer = (x, y, hits = 600) => hostile('claimer', x, y, 'claim', { hits });
const shots = (done) => done.filter(([act]) => act === 'safeMode');

test('safe mode is used before a claimer can block it, unless the towers kill it in one shot', () => {
  const hostiles = [claimer(38, 10)];
  assert.deepEqual(setUp({ hostiles }), [['safeMode']]);
  assert.deepEqual(setUp({ hostiles: [claimer(37, 13)] }), [['safeMode']]);
  assert.deepEqual(shots(setUp({ hostiles, energy: [9, 9, 9, 9] })), [['safeMode']]);
  assert.equal(shots(setUp({ hostiles, energy: [1000] })).length, 1); // 300 against 600 hits
  assert.equal(shots(setUp({ hostiles, energy: [1000, 1000] })).length, 0); // 600
});

test('a claimer that is far, a creep without CLAIM, or safe mode that cannot be used brings none', () => {
  assert.deepEqual(setUp({ hostiles: [claimer(30, 10)] }), []);
  assert.deepEqual(setUp({ hostiles: [claimer(36, 10)] }), []);
  assert.deepEqual(setUp({ hostiles: [hostile('scout', 39, 10, 'move')] }), []);
  assert.deepEqual(setUp({ hostiles: [hostile('spent', 39, 10, 'claim', { parts: 0 })] }), []);
  for (const controller of [{ safeModeAvailable: 0 }, { safeMode: 100 }, { safeModeCooldown: 100 }, { upgradeBlocked: 100 }]) {
    assert.deepEqual(setUp({ hostiles: [claimer(38, 10)], controller: { pos: { x: 40, y: 10 }, ...controller } }), []);
  }
});

test('a claimer a healer keeps alive, or a second one while the towers take the first, brings safe mode', () => {
  const energy = [1000, 1000];
  const healer = hostile('healer', 39, 9, 'heal', { parts: 25, hits: 5000 });
  assert.equal(shots(setUp({ energy, hostiles: [claimer(38, 10), healer] })).length, 1);
  const second = hostile('second', 38, 11, 'claim', { hits: 600 });
  assert.equal(shots(setUp({ energy, hostiles: [claimer(38, 10), second] })).length, 1);
});

test('a claimer brings no safe mode while another room of ours has its spawn under threat', (t) => {
  t.after(() => delete Game.rooms);
  const other = (my, hostiles) => ({
    controller: { my, safeModeAvailable: 1 },
    find: (type) => ({ hostiles, mine: [], sites: [], spawns: [{ pos: { inRangeTo: () => true } }] })[type],
  });
  Game.rooms = { other: other(true, [hostile('raider', 1, 1)]) };
  assert.deepEqual(setUp({ hostiles: [claimer(38, 10)] }), []);
  Game.rooms = { theirs: other(false, [hostile('raider', 1, 1)]), quiet: other(true, []) };
  assert.deepEqual(setUp({ hostiles: [claimer(38, 10)] }), [['safeMode']]);
});
