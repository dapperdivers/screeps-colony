const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

// Screeps modules load each other by bare name.
process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();
Object.assign(globalThis, {
  WORK: 'work', RESOURCE_ENERGY: 'energy', ERR_NOT_IN_RANGE: -9,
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

// The spot is 2 from the controller, as economy.dropSpot picks it.
function upgraderAt(x, y) {
  const controller = { pos: position(10, 10) };
  economy.dropSpot = () => position(12, 10);
  const moves = [];
  const creep = {
    memory: { role: 'upgrader' },
    pos: position(x, y),
    room: { controller },
    store: { energy: 50 },
    moveTo: (target, opts) => moves.push({ target, range: opts.range }),
    upgradeController: () => 0,
    getActiveBodyparts: () => 2,
  };
  roles.run(creep);
  return { moves, controller };
}

test('an upgrader standing on the drop spot moves off it', () => {
  const { moves, controller } = upgraderAt(12, 10);
  assert.deepEqual(moves, [{ target: controller, range: 1 }]);
});

test('an upgrader beside the drop spot stays, and one farther away walks to it', () => {
  assert.equal(upgraderAt(11, 10).moves.length, 0);
  const { moves } = upgraderAt(20, 10);
  assert.equal(moves.length, 1);
  assert.equal(moves[0].target.x, 12);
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
