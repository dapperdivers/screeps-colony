const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

// Screeps modules load each other by bare name.
process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();
Object.assign(globalThis, {
  WORK: 'work', RESOURCE_ENERGY: 'energy', ERR_NOT_IN_RANGE: -9,
  FIND_MY_SPAWNS: 'spawns', LOOK_CREEPS: 'creeps',
  FIND_MY_STRUCTURES: 'structures', FIND_HOSTILE_CREEPS: 'hostiles', FIND_MY_CONSTRUCTION_SITES: 'sites',
  STRUCTURE_SPAWN: 'spawn', STRUCTURE_EXTENSION: 'extension', STRUCTURE_TOWER: 'tower',
});
const economy = require('economy');
const roles = require('roles');

const position = (x, y) => ({
  x,
  y,
  getRangeTo: (t) => Math.max(Math.abs((t.pos || t).x - x), Math.abs((t.pos || t).y - y)),
  isEqualTo: (t) => t.x === x && t.y === y,
  isNearTo: (t) => Math.max(Math.abs(t.x - x), Math.abs(t.y - y)) <= 1,
});

// The spot is 2 from the controller, as economy.dropSpot picks it. `taken` lists the tiles other creeps stand on.
function parked(role, x, y, taken = [], waited = 0) {
  const tile = (tx, ty) => ({ ...position(tx, ty), lookFor: () => (taken.includes(`${tx},${ty}`) ? [{}] : []) });
  economy.dropSpot = () => tile(12, 10);
  economy.dropRing = () => ({ haulers: [tile(13, 9), tile(13, 10)], places: [tile(11, 9), tile(11, 10)] });
  economy.pilesBeside = () => [{ id: 'pile' }];
  const did = [];
  roles.run({
    memory: { role, working: true, waited },
    pos: { ...position(x, y), findClosestByPath: () => null },
    room: { controller: { pos: position(10, 10) }, find: (what) => (what === 'spawns' ? [{ pos: position(30, 10) }] : []) },
    store: { energy: 50, getFreeCapacity: () => 0 },
    moveTo: (target) => did.push(['move', (target.pos || target).x, (target.pos || target).y]),
    drop: () => did.push(['drop']),
    pickup: (pile) => did.push(['pickup', pile.id]),
    upgradeController: () => 0,
    getActiveBodyparts: () => 50,
  });
  return did;
}

test('an upgrader on its place stays and refills from a pile beside it', () => {
  assert.deepEqual(parked('upgrader', 11, 10), [['pickup', 'pile']]);
});

test('an upgrader on the drop spot or a hauler tile walks to the first free place', () => {
  assert.deepEqual(parked('upgrader', 12, 10)[0], ['move', 11, 9]);
  assert.deepEqual(parked('upgrader', 13, 10, ['11,9'])[0], ['move', 11, 10]);
});

test('without a free place upgraders and idle builders wait away from the drop spot', () => {
  const full = ['11,9', '11,10'];
  for (const role of ['upgrader', 'builder']) {
    assert.deepEqual(parked(role, 13, 10, full)[0], ['move', 30, 10]);
    assert.deepEqual(parked(role, 20, 10, full)[0], ['move', 12, 10]);
    assert.deepEqual(parked(role, 15, 10, full), [['pickup', 'pile']]);
  }
});

test('a hauler drops on the spot, and beside it only after waiting for it', () => {
  assert.deepEqual(parked('hauler', 12, 10, ['12,10']), [['drop']]);
  assert.deepEqual(parked('hauler', 13, 10, ['12,10'], 2), [['move', 12, 10]]);
  assert.deepEqual(parked('hauler', 13, 10, ['12,10'], 3), [['drop']]);
  assert.deepEqual(parked('hauler', 13, 10, [], 3), [['move', 12, 10]]);
  assert.deepEqual(parked('hauler', 14, 10, ['12,10'], 3), [['move', 12, 10]]);
});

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
  for (const role of ['hauler', 'harvester']) {
    assert.deepEqual(act(role, true, { structures, hostiles: [{}] }), [['transfer', 'tower']]);
  }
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

test('builders finish the site that is furthest along before they start another', () => {
  const sites = [{ id: 'near', structureType: 'extension', progress: 0 }, { id: 'begun', structureType: 'extension', progress: 50 }];
  assert.deepEqual(act('builder', true, { sites }), [['build', 'begun']]);
});
