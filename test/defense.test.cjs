const test = require('node:test');
const assert = require('node:assert/strict');

Object.assign(globalThis, {
  FIND_HOSTILE_CREEPS: 'hostiles', FIND_MY_STRUCTURES: 'mine', FIND_STRUCTURES: 'structures', FIND_MY_CREEPS: 'creeps',
  FIND_MY_SPAWNS: 'spawns', STRUCTURE_TOWER: 'tower', STRUCTURE_WALL: 'constructedWall', STRUCTURE_RAMPART: 'rampart',
  RESOURCE_ENERGY: 'energy', TOWER_ENERGY_COST: 10, ATTACK: 'attack', RANGED_ATTACK: 'ranged_attack',
});
const { run } = require('../src/defense.js');

const range = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

// A room with a spawn at 25,25. `done` lists what the towers and the controller did.
function setUp({ energy = [], hostiles = [], creeps = [], structures = [], spawnHits = 5000, controller = {} }) {
  const done = [];
  const found = { hostiles, creeps, structures };
  const position = (x, y) => ({
    x,
    y,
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
  found.mine = [spawn, ...energy.map(tower)];
  run({
    controller: { safeModeAvailable: 1, activateSafeMode: () => done.push(['safeMode']), ...controller },
    find: (type, opts = {}) => found[type].filter(opts.filter || (() => true)),
  });
  return done;
}
const hostile = (id, x, y, part = 'attack') => ({ id, pos: { x, y }, getActiveBodyparts: (p) => (p === part ? 1 : 0) });
const wounded = { id: 'wounded', pos: { x: 24, y: 24 }, hits: 100, hitsMax: 300 };
const damaged = { id: 'damaged', structureType: 'extension', pos: { x: 24, y: 22 }, hits: 500, hitsMax: 1000 };

test('a tower attacks the nearest hostile before it heals or repairs', () => {
  const hostiles = [hostile('far', 45, 45), hostile('near', 35, 35)];
  assert.deepEqual(setUp({ energy: [1000], hostiles, creeps: [wounded], structures: [damaged] }), [['attack', 'near']]);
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
