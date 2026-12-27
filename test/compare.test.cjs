const test = require('node:test');
const assert = require('node:assert/strict');
const { controllerEnergy, verdict } = require('../sim/compare.cjs');

const result = (rcl, progress, extra = {}) => ({ rcl, progress, pass: true, creeps: 4, cpuMax: 5, ...extra });

test('energy is the progress plus the cost of every level already reached', () => {
  assert.equal(controllerEnergy(result(0, 0)), 0);
  assert.equal(controllerEnergy(result(1, 50)), 50);
  assert.equal(controllerEnergy(result(2, 100)), 200 + 100);
  assert.equal(controllerEnergy(result(3, 0)), 200 + 45000);
});

test('raw progress resets at a level change, but the energy keeps growing', () => {
  const justBefore = controllerEnergy(result(2, 44000));
  const justAfter = controllerEnergy(result(3, 0));
  assert.ok(justAfter > justBefore);
});

test('comparing a result with itself shows no difference and passes', () => {
  const r = result(3, 1000);
  const v = verdict(r, { ...r });
  assert.equal(v.ok, true);
  assert.equal(v.drop, 0);
  assert.deepEqual(v.reasons, []);
});

test('a higher level with less progress is an improvement, not a drop', () => {
  const v = verdict(result(2, 100), result(3, 0));
  assert.equal(v.ok, true);
  assert.ok(v.drop < 0);
});

test('a level change that loses energy is a regression across the level boundary', () => {
  // base: level 3 with no progress = 45200; head: level 2 with 40000 progress = 40200, an 11% drop
  const v = verdict(result(3, 0), result(2, 40000));
  assert.equal(v.ok, false);
  assert.match(v.reasons.join(), /11\.1% lower/);
});

test('a drop of 5% or less passes', () => {
  const v = verdict(result(2, 10000), result(2, 9600)); // 10200 vs 9800 is about 3.9%
  assert.equal(v.ok, true);
});

test('a drop of more than 5% fails', () => {
  const v = verdict(result(2, 10000), result(2, 9000)); // 10200 vs 9200 is about 9.8%
  assert.equal(v.ok, false);
});

test('a head that fails the simulator fails the comparison', () => {
  const v = verdict(result(2, 100), result(2, 200, { pass: false }));
  assert.equal(v.ok, false);
  assert.deepEqual(v.reasons, ['the new code fails the simulator']);
});
