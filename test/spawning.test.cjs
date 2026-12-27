const test = require('node:test');
const assert = require('node:assert/strict');

Object.assign(globalThis, { WORK: 'work', CARRY: 'carry', MOVE: 'move' });
const { nextRole, bodyFor } = require('../src/spawning.js');

test('the first creeps are harvesters', () => {
  assert.equal(nextRole({ harvester: 0, upgrader: 0, builder: 0 }, true), 'harvester');
});

test('an upgrader comes before the third harvester, so the controller never decays', () => {
  assert.equal(nextRole({ harvester: 2, upgrader: 0, builder: 0 }, true), 'upgrader');
});

test('builders are only made when there is something to build', () => {
  assert.equal(nextRole({ harvester: 4, upgrader: 1, builder: 0 }, false), 'upgrader');
  assert.equal(nextRole({ harvester: 4, upgrader: 1, builder: 0 }, true), 'builder');
});

test('builders for a tower come before the third harvester, but not before the first upgrader', () => {
  assert.equal(nextRole({ harvester: 1, upgrader: 0, builder: 0 }, true, true), 'harvester');
  assert.equal(nextRole({ harvester: 2, upgrader: 0, builder: 0 }, true, true), 'upgrader');
  assert.equal(nextRole({ harvester: 2, upgrader: 1, builder: 2 }, true, true), 'builder');
  assert.equal(nextRole({ harvester: 2, upgrader: 1, builder: 3 }, true, true), 'harvester');
});

test('nothing is built when every role is full', () => {
  assert.equal(nextRole({ harvester: 4, upgrader: 3, builder: 2 }, true), null);
});

test('bodies fit the budget and stop growing at four units', () => {
  assert.equal(bodyFor(199).length, 0);
  assert.equal(bodyFor(300).length, 3);
  assert.equal(bodyFor(5000).length, 12);
});
