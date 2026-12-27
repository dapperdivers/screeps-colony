const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

// Screeps modules load each other by bare name.
process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();
Object.assign(globalThis, { WORK: 'work', RESOURCE_ENERGY: 'energy' });
const economy = require('economy');
const roles = require('roles');

const position = (x, y) => ({
  x,
  y,
  getRangeTo: (t) => Math.max(Math.abs((t.pos || t).x - x), Math.abs((t.pos || t).y - y)),
  isEqualTo: (t) => t.x === x && t.y === y,
  isNearTo: (t) => Math.max(Math.abs(t.x - x), Math.abs(t.y - y)) <= 1,
});

// The spot is 2 from the controller, as economy.dropSpot picks it.
function upgraderAt(x, y) {
  const controller = { pos: position(10, 10) };
  economy.dropSpot = () => position(12, 10);
  const moves = [];
  const creep = {
    memory: { role: 'upgrader' },
    pos: position(x, y),
    room: { controller },
    store: { energy: 50 },
    moveTo: (target, opts) => moves.push({ target, range: opts.range }),
    upgradeController: () => 0,
    getActiveBodyparts: () => 2,
  };
  roles.run(creep);
  return { moves, controller };
}

test('an upgrader standing on the drop spot moves off it', () => {
  const { moves, controller } = upgraderAt(12, 10);
  assert.deepEqual(moves, [{ target: controller, range: 1 }]);
});

test('an upgrader beside the drop spot stays, and one farther away walks to it', () => {
  assert.equal(upgraderAt(11, 10).moves.length, 0);
  const { moves } = upgraderAt(20, 10);
  assert.equal(moves.length, 1);
  assert.equal(moves[0].target.x, 12);
});
