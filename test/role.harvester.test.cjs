const test = require('node:test');
const assert = require('node:assert/strict');
const { act, store } = require('./fakes.cjs');

test('with enough haulers the harvester starts level 2 instead of feeding the spawn, and only then', () => {
  const at = (level, haulers) => act('harvester', true, {
    level, structures: [store('spawn', 0, 300)], creeps: new Array(haulers).fill({ memory: { role: 'hauler' } }),
  });
  assert.deepEqual(at(1, 4), [['upgradeController', 'controller']]);
  assert.deepEqual(at(1, 3), [['transfer', 'spawn']]);
  assert.deepEqual(at(2, 4), [['transfer', 'spawn']]);
});
