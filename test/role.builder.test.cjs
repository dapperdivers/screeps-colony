const test = require('node:test');
const assert = require('node:assert/strict');
const { position, act, box } = require('./fakes.cjs');
const economy = require('economy');
const roles = require('roles');
const { bodyFor } = require('role.builder');

test('builders build the tower before anything nearer', () => {
  const sites = [{ id: 'near', structureType: 'extension' }, { id: 'tower', structureType: 'tower' }];
  assert.deepEqual(act('builder', true, { sites }), [['build', 'tower']]);
  assert.deepEqual(act('builder', true, { sites: sites.slice(0, 1) }), [['build', 'near']]);
});

test('builders put up ramparts, which cost one energy, before containers', () => {
  const sites = [{ id: 'box', structureType: 'container' }, { id: 'rampart', structureType: 'rampart' }];
  assert.deepEqual(act('builder', true, { sites }), [['build', 'rampart']]);
});

test('builders finish the site that is furthest along before they start another', () => {
  const sites = [{ id: 'near', structureType: 'extension', progress: 0 }, { id: 'begun', structureType: 'extension', progress: 50 }];
  assert.deepEqual(act('builder', true, { sites }), [['build', 'begun']]);
});

test('builders draw from containers as well as piles', () => {
  const sites = [{ id: 'site', structureType: 'extension' }];
  const fetch = (found) => act('builder', false, { sites, ...found });
  assert.deepEqual(fetch({ allStructures: [box(500)] }), [['withdraw', 'container']]);
  assert.deepEqual(fetch({ allStructures: [box(49)] }), []);
  assert.deepEqual(fetch({ allStructures: [box(49)], dropped: [{ id: 'pile', resourceType: 'energy', amount: 80 }] }), [['pickup', 'pile']]);
});

test('builders put a lost container before extensions that are already begun, but after the tower', () => {
  const sites = [{ id: 'begun', structureType: 'extension', progress: 50 }, { id: 'box', structureType: 'container', progress: 0 }];
  assert.deepEqual(act('builder', true, { sites }), [['build', 'box']]);
  assert.deepEqual(act('builder', true, { sites: [...sites, { id: 'tower', structureType: 'tower' }] }), [['build', 'tower']]);
});

test('a builder without a site upgrades for 100 ticks, then walks to the spawn and is recycled', () => {
  economy.dropRing = () => ({ places: [{ x: 0, y: 0 }] });
  const spawn = { id: 'spawn', pos: position(30, 10), recycleCreep: () => -9 };
  const moves = [];
  const builder = (memory) => ({
    memory,
    pos: { ...position(0, 0), isEqualTo: () => true },
    store: { energy: 0, getFreeCapacity: () => 50 },
    room: { controller: {}, find: (what) => (what === 'spawns' ? [spawn] : []) },
    moveTo: (target) => moves.push(target.id),
    getActiveBodyparts: () => 0,
  });
  economy.pilesBeside = () => [];
  economy.controllerContainer = () => undefined;
  const memory = { role: 'builder' };
  for (let i = 0; i < 100; i++) roles.run(builder(memory));
  assert.deepEqual(moves, []);
  roles.run(builder(memory));
  assert.deepEqual(moves, ['spawn']);
  const recycled = [];
  spawn.recycleCreep = (creep) => (recycled.push(creep.memory), 0);
  roles.run(builder(memory));
  assert.deepEqual(recycled, [memory]);
  assert.deepEqual(moves, ['spawn']);
});

test('a builder that gets a site again starts its wait anew', () => {
  const memory = { role: 'builder', working: true, idle: 90 };
  roles.run({ memory, store: { energy: 50, getFreeCapacity: () => 0 }, pos: { findClosestByPath: () => ({ id: 's' }) },
    room: { find: () => [{ id: 's' }] }, build: () => 0 });
  assert.equal(memory.idle, 0);
});

test('builder bodies fit the budget and stop growing at three units', () => {
  const unit = ['work', 'carry', 'carry', 'move', 'move'];
  assert.equal(bodyFor(299, unit).length, 0);
  assert.deepEqual(bodyFor(300, unit), unit);
  assert.equal(bodyFor(5000, unit).length, 15);
});
