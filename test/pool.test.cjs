const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();
Object.assign(globalThis, { CARRY: 'carry', MOVE: 'move' });
const pool = require('pool');

const load = (id, distance, waiting, over = {}) => ({ id, room: 'EAST', distance, waiting, rate: 10, coming: 0, ...over });
const chosen = (loads, ticksToLive = 1500) => pool.choose(loads, 400, ticksToLive)?.id;

test('a hauler goes where the most energy waits for the way it takes', () => {
  assert.equal(chosen([load('near', 20, 400), load('far', 80, 400)]), 'near');
  assert.equal(chosen([load('near', 20, 0, { rate: 5 }), load('far', 40, 2000)]), 'far');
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
  assert.equal(chosen([load('left', 60, 300, { rate: 0 }), load('mined', 200, 0)]), 'left');
});

test('what the pool lacks is missing at the last mined source', () => {
  const sources = [
    { id: 'a', distance: 23, rate: 5, staffed: true }, // needs 5
    { id: 'b', distance: 30, rate: 10, staffed: false },
    { id: 'c', distance: 48, rate: 10, staffed: true }, // needs 20
  ];
  assert.deepEqual(pool.share(sources, 12).map((s) => s.carry), [5, 0, 7]);
  assert.deepEqual(pool.share(sources, 60).map((s) => s.carry), [5, 0, 20]);
});
