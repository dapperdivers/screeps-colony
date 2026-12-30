const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();
Object.assign(globalThis, { CARRY: 'carry', MOVE: 'move' });
const economy = require('economy');
const pool = require('pool');

const load = (id, distance, waiting, over = {}) => ({ id, room: 'EAST', distance, waiting, rate: 10, coming: 0, ...over });
const chosen = (loads, ticksToLive = 1500) => pool.choose(loads, 400, ticksToLive)?.id;

test('a hauler goes where the most energy waits for the way it takes', () => {
  assert.equal(chosen([load('near', 20, 400), load('far', 80, 400)]), 'near');
  assert.equal(chosen([load('near', 20, 0, { rate: 5 }), load('far', 40, 2000)]), 'far');
  // None has a whole load: the one that is furthest behind.
  assert.equal(chosen([load('near', 20, 50, { rate: 5 }), load('far', 39, 0, { rate: 5 })]), 'near');
});

test('two empty haulers do not chase one pile', () => {
  const loads = [load('near', 20, 400, { rate: 1 }), load('far', 40, 400, { rate: 1 })];
  assert.equal(chosen(loads), 'near');
  loads[0].coming = 400;
  assert.equal(chosen(loads), 'far');
});

test('an old hauler takes only a trip it can finish', () => {
  const loads = [load('near', 40, 0, { rate: 1 }), load('far', 80, 2000)];
  assert.equal(chosen(loads, 180), 'far');
  assert.equal(chosen(loads, 179), 'near');
  assert.equal(chosen(loads, 99), undefined);
});

test('the only source of a home is always the one, and a source without a miner only while something lies there', () => {
  assert.equal(chosen([load('only', 60, 0, { coming: 2000 })]), 'only');
  assert.equal(chosen([load('left', 60, 300, { rate: 0 }), load('mined', 80, 0, { rate: 1 })]), 'left');
});

test('the pool is ordered for all mined sources together, a little less than each would need alone', () => {
  const sources = [
    { id: 'a', distance: 23, rate: 5, staffed: true, own: 5 }, // needs 5
    { id: 'b', distance: 30, rate: 10, staffed: false, own: 0 },
    { id: 'c', distance: 48, rate: 10, staffed: true, own: 7 }, // needs 20
  ];
  const lacks = (list, carry) => pool.share(list, carry).map((s) => (s.staffed ? economy.carryNeeded(s.distance, s.rate) : 0) - s.carry);
  assert.deepEqual(lacks(sources, 12), [0, 0, 10]); // 22 of the 25
  assert.deepEqual(lacks(sources, 22), [0, 0, 0]);
  assert.deepEqual(lacks([sources[2]], 7), [13]); // one alone has nobody to share with
});
