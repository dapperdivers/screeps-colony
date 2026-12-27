const test = require('node:test');
const assert = require('node:assert/strict');

Object.assign(globalThis, {
  FIND_MY_STRUCTURES: 'structures', FIND_HOSTILE_CREEPS: 'hostiles', FIND_MY_CONSTRUCTION_SITES: 'sites',
  FIND_DROPPED_RESOURCES: 'dropped', RESOURCE_ENERGY: 'energy', ERR_NOT_IN_RANGE: -9,
  STRUCTURE_SPAWN: 'spawn', STRUCTURE_EXTENSION: 'extension', STRUCTURE_TOWER: 'tower',
});
const roles = require('../src/roles.js');

// Everything a creep can find is listed nearest first. Returns what the creep did, and to what.
function act(role, working, found) {
  const done = [];
  const record = (name) => (target) => (done.push([name, target.id]), 0);
  const find = (what, opts = {}) => (Array.isArray(what) ? what : found[what] || []).filter(opts.filter || (() => true));
  roles.run({
    memory: { role, working },
    store: { energy: working ? 50 : 0, getFreeCapacity: () => (working ? 0 : 50) },
    room: { find, controller: { id: 'controller' } },
    pos: { findClosestByPath: (what, opts) => find(what, opts)[0] || null },
    ...Object.fromEntries(['transfer', 'build', 'pickup', 'upgradeController'].map((name) => [name, record(name)])),
  });
  return done;
}
const store = (type, energy, capacity) => ({
  id: type,
  structureType: type,
  store: { energy, getFreeCapacity: () => capacity - energy, getCapacity: () => capacity },
});

test('a tower is filled first while hostiles are in the room', () => {
  const structures = [store('spawn', 0, 300), store('tower', 900, 1000)];
  assert.deepEqual(act('harvester', true, { structures, hostiles: [{}] }), [['transfer', 'tower']]);
  const full = [store('tower', 1000, 1000), store('spawn', 0, 300)];
  assert.deepEqual(act('harvester', true, { structures: full, hostiles: [{}] }), [['transfer', 'spawn']]);
});

test('in peace a tower with half its energy waits for the spawn, and an emptier one does not', () => {
  const structures = (energy) => [store('tower', energy, 1000), store('spawn', 0, 300)];
  assert.deepEqual(act('harvester', true, { structures: structures(500) }), [['transfer', 'spawn']]);
  assert.deepEqual(act('harvester', true, { structures: structures(499) }), [['transfer', 'tower']]);
  assert.deepEqual(act('harvester', true, { structures: [store('tower', 500, 1000)] }), [['transfer', 'tower']]);
});

test('builders build the tower before anything nearer', () => {
  const sites = [{ id: 'near', structureType: 'extension' }, { id: 'tower', structureType: 'tower' }];
  assert.deepEqual(act('builder', true, { sites }), [['build', 'tower']]);
  assert.deepEqual(act('builder', true, { sites: sites.slice(0, 1) }), [['build', 'near']]);
});

test('builders pick up energy from the ground', () => {
  const dropped = [{ id: 'crumb', resourceType: 'energy', amount: 10 }, { id: 'pile', resourceType: 'energy', amount: 500 }];
  assert.deepEqual(act('builder', false, { dropped }), [['pickup', 'pile']]);
});
