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
  assert.deepEqual(rows.map((r) => r.minerWork), new Array(8).fill(5));
  assert.deepEqual(rows.map((r) => r.upgraderWork), new Array(8).fill(8));
  assert.deepEqual(rows.map((r) => r.fullLoads), new Array(8).fill(true));
  assert.deepEqual(strategy.of(/** @type {any} */ ({})), strategy.LEVELS[1]);
});

test('a crowded colony reads the crowded columns, and below level 4 they are the usual ones', () => {
  const at = (level, crowded) => strategy.of(/** @type {any} */ ({ controller: { level } }), crowded);
  const numbers = ({ extensions, poorExtensions, minerWork, upgraderWork }) => [extensions, poorExtensions, minerWork, upgraderWork];
  for (const level of [1, 2, 3, 7, 8]) assert.deepEqual(numbers(at(level, true)), numbers(at(level, false)));
  for (const level of [4, 5, 6]) {
    const row = strategy.LEVELS[level];
    assert.deepEqual(numbers(at(level, false)), [10, 7, 5, 8]);
    assert.deepEqual(numbers(at(level, true)), [row.crowdedExtensions, row.crowdedPoorExtensions, row.crowdedMinerWork, row.crowdedUpgraderWork]);
  }
});
