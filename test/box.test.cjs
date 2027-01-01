const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

// Screeps modules load each other by bare name.
process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();

Object.assign(globalThis, {
  WORK: 'work', CARRY: 'carry', OK: 0, RESOURCE_ENERGY: 'energy', STRUCTURE_CONTAINER: 'container', BUILD_POWER: 5,
  FIND_STRUCTURES: 'structures', FIND_MY_CONSTRUCTION_SITES: 'sites', FIND_DROPPED_RESOURCES: 'dropped', LOOK_ENERGY: 'energy', LOOK_CREEPS: 'creep',
});
const economy = require('economy');
const box = require('box');

const position = (x, y, standing = []) => ({
  x, y,
  isNearTo(t) { const p = t.pos || t; return Math.max(Math.abs(p.x - this.x), Math.abs(p.y - this.y)) <= 1; },
  isEqualTo(p) { return p.x === this.x && p.y === this.y; },
  lookFor: (what) => (what === 'creep' ? standing : []),
});
// A source at 10,10 with what is beside it.
const source = ({ container, site, energy = 3000 } = {}) => ({
  energy,
  pos: { ...position(10, 10), findInRange: (what) => (what === 'structures' ? (container ? [container] : []) : site ? [site] : []) },
});
const container = ({ stored = 0, hits = 250000, standing } = {}) => ({ id: 'box', pos: position(9, 10, standing), hits, hitsMax: 250000, store: { energy: stored, getFreeCapacity: () => 2000 - stored } });
const site = { id: 'site', pos: position(9, 10) };
// A miner or hauler at (x, 10) that notes what it does.
function creep(x, { energy = 0, capacity = 150, work = 6, carry = 3 } = {}) {
  const did = [];
  const note = (name) => (target) => (did.push(name === 'move' ? `move ${target.pos.x}` : name), 0);
  return {
    did,
    pos: position(x, 10),
    room: { createConstructionSite: (cx, cy, type) => (did.push(`site ${cx},${cy} ${type}`), 0) },
    store: { energy, getFreeCapacity: () => capacity - energy, getCapacity: () => capacity },
    getActiveBodyparts: (part) => (part === 'work' ? work : carry),
    moveTo: note('move'),
    ...Object.fromEntries(['harvest', 'build', 'repair', 'withdraw', 'transfer', 'pickup'].map((name) => [name, note(name)])),
  };
}
const mine = (miner, from, wanted = true, placeable = true) => ({ took: box.mine(miner, from, wanted, placeable), did: miner.did });

test('a miner places the container on its own tile, but none on an exit tile or where none is wanted', () => {
  assert.deepEqual(mine(creep(9), source()), { took: false, did: ['site 9,10 container'] });
  assert.deepEqual(mine(creep(9), source(), true, false), { took: false, did: [] });
  assert.deepEqual(mine(creep(9), source(), false), { took: false, did: [] });
});

test('a miner keeps what it harvests until it can build, and then builds', () => {
  assert.deepEqual(mine(creep(9, { energy: 12 }), source({ site })).did, ['harvest']);
  assert.deepEqual(mine(creep(9, { energy: 30 }), source({ site })).did, ['build']);
  // Off the site it walks there and mines as without a container.
  assert.deepEqual(mine(creep(11), source({ site })), { took: false, did: ['move 9'] });
  // A site that stands is left alone once none is wanted.
  assert.deepEqual(mine(creep(9, { energy: 30 }), source({ site }), false), { took: false, did: [] });
});

test('a destroyed container is built again', () => {
  assert.deepEqual(mine(creep(9), source({ site: undefined })).did, ['site 9,10 container']);
});

test('a miner repairs its container, early only while the source is empty, also where none is built any more', () => {
  const worn = (hits) => container({ hits });
  assert.deepEqual(mine(creep(9, { energy: 30 }), source({ container: worn(100000) }), false).did, ['repair']);
  assert.deepEqual(mine(creep(9), source({ container: worn(100000) })).did, ['withdraw', 'harvest']);
  assert.deepEqual(mine(creep(9, { energy: 30 }), source({ container: worn(200000) })).did, ['harvest']);
  assert.deepEqual(mine(creep(9, { energy: 30 }), source({ container: worn(200000), energy: 0 })).did, ['repair']);
});

test('a relief miner hands its load to the container and takes its place once it is free', () => {
  const old = container({ standing: [{}] });
  assert.deepEqual(mine(creep(10, { energy: 40 }), source({ container: old })).did, ['harvest', 'transfer']);
  assert.deepEqual(mine(creep(10, { energy: 40 }), source({ container: container() })).did, ['move 9', 'harvest', 'transfer']);
});

test('a miner without CARRY only mines', () => {
  const bare = () => creep(9, { carry: 0, capacity: 0 });
  assert.deepEqual(mine(bare(), source()).did, []);
  assert.deepEqual(mine(bare(), source({ site })), { took: false, did: [] });
  assert.deepEqual(mine(bare(), source({ container: container({ hits: 1000 }) })).did, ['harvest']);
});

// A hauler with room for 800 beside the container, with perhaps a pile.
function load({ stored, pile = 0, worked = true, energy = 3000, x = 8 }) {
  const hauler = creep(x, { capacity: 800 });
  economy.pilesBeside = () => (pile ? [{ amount: pile }] : []);
  const from = source({ energy });
  return { got: box.load(hauler, from, container({ stored }), worked), did: hauler.did };
}

test('a hauler waits for a full load while a miner adds to it', () => {
  assert.deepEqual(load({ stored: 700 }), { got: 'waits', did: [] });
  assert.deepEqual(load({ stored: 800 }), { got: 'full', did: ['withdraw'] });
});

test('a hauler takes what is there when the source is empty or has no miner', () => {
  assert.deepEqual(load({ stored: 100, energy: 0 }), { got: 'waits', did: ['withdraw'] });
  assert.deepEqual(load({ stored: 100, worked: false }), { got: 'waits', did: ['withdraw'] });
});

test('pile and container count together and are taken in one tick', () => {
  assert.deepEqual(load({ stored: 750, pile: 60 }), { got: 'full', did: ['pickup', 'withdraw'] });
  assert.deepEqual(load({ stored: 700, pile: 60 }), { got: 'waits', did: [] });
  assert.deepEqual(load({ stored: 500, pile: 900 }), { got: 'full', did: ['pickup'] });
});

test('a hauler walks to a container with something in it, and looks elsewhere when there is nothing', () => {
  assert.deepEqual(load({ stored: 100, x: 12 }), { got: 'moves', did: ['move 9'] });
  assert.deepEqual(load({ stored: 0, x: 12 }), { got: null, did: [] });
  assert.deepEqual(load({ stored: 0 }), { got: null, did: [] });
});
