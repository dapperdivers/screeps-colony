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
