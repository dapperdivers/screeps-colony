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
  assert.deepEqual(at(10, { energy: 43 }), [['harvest', 'source'], ['transfer', 'container']]);
});

// The fake miner has 2 WORK, so it mines 8 energy in two ticks, and holds 50.
test('a miner beside the container keeps its energy while two more ticks of it fit', () => {
  const at = (energy, left) => atSource('miner', 10, { container: box(0), taken: true, energy, left });
  assert.deepEqual(at(42), [['harvest', 'source']]);
  assert.deepEqual(at(43), [['harvest', 'source'], ['transfer', 'container']]);
  assert.deepEqual(at(4, 0), [['harvest', 'source'], ['transfer', 'container']]);
});

test('with one room a miner beside the container puts its energy in at once', () => {
  const did = atSource('miner', 10, { container: box(0), taken: true, energy: 4, rooms: 1 });
  assert.deepEqual(did, [['harvest', 'source'], ['transfer', 'container']]);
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
  const at = (beside, energy, rooms = 1, bucket) => atSource('miner', 9, { container: box(0), taken: true, energy, beside, rooms, bucket });
  assert.deepEqual(at([hauler(false)], 4), [['transfer', 'hauler'], ['harvest', 'source']]);
  // With several rooms it all goes through the container, from which the hauler takes a full load.
  assert.deepEqual(at([hauler(false)], 4, 2), [['harvest', 'source']]);
  // With a bucket at the limit it hands over as with one room.
  assert.deepEqual(at([hauler(false)], 4, 2, 9500), [['transfer', 'hauler'], ['harvest', 'source']]);
  // Without a container it hands over what two more ticks of mining would not leave room for.
  const bare = (energy) => atSource('miner', 11, { energy, beside: [hauler(false)] });
  assert.deepEqual(bare(42), [['harvest', 'source']]);
  assert.deepEqual(bare(43), [['transfer', 'hauler'], ['harvest', 'source']]);
  for (const nothing of [at([hauler(true)], 4), at([hauler(false, 'builder')], 4), at([hauler(false)], 0)]) {
    assert.deepEqual(nothing, [['harvest', 'source']]);
  }
});

test('a miner has as many WORK parts as fit, up to five', () => {
  assert.deepEqual([199, 200, 300, 450, 550, 5000].map((e) => count(minerBody(e), WORK)), [0, 1, 2, 3, 5, 5]);
  // One of several hands its energy over, so it needs a CARRY. One that empties the source alone drops it.
  assert.deepEqual([300, 500, 550].map((e) => count(minerBody(e), CARRY)), [1, 1, 0]);
  // From 600 it has one again, to repair its container.
  assert.deepEqual([600, 5000].map((e) => [count(minerBody(e), WORK), count(minerBody(e), CARRY)]), [[5, 1], [5, 1]]);
});

// A miner with 2 WORK on its source's container, which has `share` of its hits.
const onContainer = (share, over) =>
  atSource('miner', 9, { container: { ...box(0), hits: 250000 * share, hitsMax: 250000 }, taken: true, energy: 20, ...over });

test('a miner repairs its container while the source is empty, and harvests otherwise', () => {
  assert.deepEqual(onContainer(0.9, { left: 0 }), [['repair', 'container']]);
  assert.deepEqual(onContainer(0.9), [['harvest', 'source']]);
  assert.deepEqual(onContainer(1, { left: 0 }), [['harvest', 'source']]);
});

test('a miner repairs at once when its container is below the limit', () => {
  assert.deepEqual(onContainer(0.59), [['repair', 'container']]);
});

test('a miner short of energy takes it from the container and goes on harvesting', () => {
  assert.deepEqual(onContainer(0.5, { energy: 1 }), [['withdraw', 'container'], ['harvest', 'source']]);
});

test('a miner without CARRY, or in a room without a spawn, does not repair', () => {
  assert.deepEqual(onContainer(0.5, { energy: 0, parts: { [CARRY]: 0 } }), [['harvest', 'source']]);
  assert.deepEqual(onContainer(0.5, { spawnLost: true }), [['harvest', 'source']]);
});
