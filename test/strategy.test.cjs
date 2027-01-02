const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();
const strategy = require('strategy');

test('every level has a row, and a room reads the one of its own level', () => {
  const rows = [1, 2, 3, 4, 5, 6, 7, 8].map((level) => strategy.of(/** @type {any} */ ({ controller: { level } })));
  assert.deepEqual(rows.map((r) => r.extensions), [0, 5, 10, 10, 10, 10, 50, 60]);
  assert.deepEqual(rows.map((r) => r.poorExtensions), [0, 5, 7, 7, 7, 7, 50, 60]);
  // With several rooms: the same up to level 6.
  assert.deepEqual(rows.map((r) => r.sharedExtensions), [0, 5, 10, 10, 10, 10, 10, 26]);
  assert.deepEqual(rows.map((r) => r.sharedPoorExtensions), [0, 5, 7, 7, 7, 7, 7, 26]);
  // In a crowded colony: a home below level 4 keeps the usual number.
  assert.deepEqual(rows.map((r) => r.crowdedExtensions), [0, 5, 10, 26, 26, 26, 26, 26]);
  assert.deepEqual(rows.map((r) => r.crowdedPoorExtensions), [0, 5, 7, 26, 26, 26, 26, 26]);
  assert.deepEqual(rows.map((r) => r.minerWork), new Array(8).fill(5));
  assert.deepEqual(rows.map((r) => r.upgraderWork), new Array(8).fill(8));
  assert.deepEqual(rows.map((r) => r.fullLoads), new Array(8).fill(true));
  assert.deepEqual(strategy.of(/** @type {any} */ ({})), strategy.LEVELS[1]);
});
