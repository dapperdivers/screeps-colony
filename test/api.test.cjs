const test = require('node:test');
const assert = require('node:assert/strict');
const { constants, declarations } = require('../tools/api.cjs');

test('constants match on part of the name, in any case', () => {
  assert.deepEqual(constants('harvest', { HARVEST_POWER: 2, MOVE: 'move' }), ['HARVEST_POWER = 2']);
});

test('a member is found by its exact name, with its owner and comment', () => {
  const source = ['interface Creep {', '    /**', '     * Digs.', '     */', '    harvest(target: Source): number;', '    harvester: string;', '}'].join('\n');
  const hits = declarations('harvest', source);
  assert.equal(hits.length, 1);
  assert.match(hits[0], /^Creep\.harvest\n[^]*Digs\.[^]*harvest\(target: Source\)/);
});

test('an unknown name finds nothing', () => {
  assert.deepEqual(declarations('mine', 'interface Creep {\n    harvest(): number;\n}'), []);
});
