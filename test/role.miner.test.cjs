const test = require('node:test');
const assert = require('node:assert/strict');
const { position, box, atSource } = require('./fakes.cjs');
const { minerBody } = require('role.miner');

const count = (body, part) => body.filter((p) => p === part).length;

test('the first miner stands on the container', () => {
  assert.deepEqual(atSource('miner', 9, { container: box(0), taken: true }), [['harvest', 'source']]);
  assert.deepEqual(atSource('miner', 11, { container: box(0) }), [['harvest', 'source'], ['moveTo', 'container']]);
  assert.deepEqual(atSource('miner', 11), [['harvest', 'source']]);
});

test('another miner stands beside the container and puts its energy in, so it makes no pile', () => {
  const at = (x, over) => atSource('miner', x, { container: box(0), taken: true, ...over });
  assert.deepEqual(at(11, { free: [9] }), [['harvest', 'source'], ['moveTo', '9,9']]);
  assert.deepEqual(at(11), [['harvest', 'source'], ['moveTo', 'source']]);
  assert.deepEqual(at(10, { energy: 4 }), [['harvest', 'source'], ['transfer', 'container']]);
});

test('miners build their own container once the spawn is full, and harvest until then', () => {
  const site = { id: 'site', pos: position(9, 10) };
  const at = (x, over) => atSource('miner', x, { site, taken: true, ...over });
  assert.deepEqual(at(9, { energy: 20 }), [['build', 'site']]);
  assert.deepEqual(at(9, { energy: 8 }), [['harvest', 'source']]);
  assert.deepEqual(at(9, { energy: 20, hungry: true }), [['harvest', 'source']]);
  assert.deepEqual(at(10, { energy: 4 }), [['harvest', 'source'], ['transfer', 'holder']]);
});

test('without a spawn miners build no container, even when extensions are left and full', () => {
  const site = { id: 'site', pos: position(9, 10) };
  const at = (over) => atSource('miner', 9, { site, taken: true, energy: 20, ...over });
  assert.deepEqual(at({ spawnLost: true }), [['harvest', 'source']]);
  // A spawn-less room with full extensions: the energy counts say all is full.
  const full = atSource('miner', 9, { site, taken: true, energy: 20, spawnLost: 'extensions' });
  assert.deepEqual(full, [['harvest', 'source']]);
});

test('a miner hands its energy to a waiting hauler beside it, so it never lies on the ground', () => {
  const hauler = (working, role = 'hauler') => ({ id: role, memory: { role, working }, store: { getFreeCapacity: () => 50 } });
  const at = (beside, energy) => atSource('miner', 9, { container: box(0), taken: true, energy, beside });
  assert.deepEqual(at([hauler(false)], 4), [['transfer', 'hauler'], ['harvest', 'source']]);
  for (const nothing of [at([hauler(true)], 4), at([hauler(false, 'builder')], 4), at([hauler(false)], 0)]) {
    assert.deepEqual(nothing, [['harvest', 'source']]);
  }
});

test('a miner has as many WORK parts as fit, up to five', () => {
  assert.deepEqual([199, 200, 300, 450, 550, 5000].map((e) => count(minerBody(e), WORK)), [0, 1, 2, 3, 5, 5]);
  // One of several hands its energy over, so it needs a CARRY. One that empties the source alone drops it.
  assert.deepEqual([300, 500, 550].map((e) => count(minerBody(e), CARRY)), [1, 1, 0]);
});
