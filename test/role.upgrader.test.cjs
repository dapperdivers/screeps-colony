const test = require('node:test');
const assert = require('node:assert/strict');
const { parked, box } = require('./fakes.cjs');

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

test('an upgrader takes a real pile first, then the container, then crumbs', () => {
  const refill = (energy, pile) => parked('upgrader', 11, 10, [], 0, box(energy), pile);
  assert.deepEqual(refill(500, { id: 'pile', amount: 50 }), [['pickup', 'pile']]);
  assert.deepEqual(refill(500, { id: 'pile', amount: 49 }), [['withdraw', 'container']]);
  assert.deepEqual(refill(500, null), [['withdraw', 'container']]);
  assert.deepEqual(refill(0, { id: 'pile', amount: 49 }), [['pickup', 'pile']]);
});

// An upgrader with 4 WORK on its place, and the container on the drop spot with `missing` hits.
const repairing = (missing, energy) =>
  parked('upgrader', 11, 10, [], 0, { ...box(500), hits: 250000 - missing, hitsMax: 250000 }, null, { energy, work: 4 });

test('an upgrader upgrades and repairs the container on the drop spot in one tick', () => {
  assert.deepEqual(repairing(2000, 50), [['upgrade'], ['repair', 'container']]);
});

test('an upgrader leaves a nearly whole container, and one it is too short of energy for', () => {
  assert.deepEqual(repairing(1999, 50), [['upgrade']]);
  assert.deepEqual(repairing(2000, 7), [['upgrade']]);
});

test('a repairing upgrader refills sooner, so it never misses an upgrade', () => {
  assert.deepEqual(repairing(2000, 8), [['upgrade'], ['repair', 'container'], ['withdraw', 'container']]);
  assert.deepEqual(repairing(1999, 8), [['upgrade']]);
});
