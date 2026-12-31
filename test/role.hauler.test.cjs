const test = require('node:test');
const assert = require('node:assert/strict');
const { parked, box, atSource, hauling } = require('./fakes.cjs');

test('a hauler drops on the spot, and beside it only after waiting for it', () => {
  assert.deepEqual(parked('hauler', 12, 10, ['12,10']), [['drop']]);
  assert.deepEqual(parked('hauler', 13, 10, ['12,10'], 2), [['move', 12, 10]]);
  assert.deepEqual(parked('hauler', 13, 10, ['12,10'], 3), [['drop']]);
  assert.deepEqual(parked('hauler', 13, 10, [], 3), [['move', 12, 10]]);
  assert.deepEqual(parked('hauler', 14, 10, ['12,10'], 3), [['move', 12, 10]]);
});

test('a hauler fills the container from beside it, and drops only when it stays too full', () => {
  const haul = (x, waited, energy) => parked('hauler', x, 10, [], waited, box(energy));
  assert.deepEqual(haul(13, 0, 0), [['transfer', 'container']]);
  assert.deepEqual(haul(14, 0, 0), [['move', 12, 10]]);
  assert.deepEqual(haul(13, 2, 2000), [['transfer', 'container']]);
  assert.deepEqual(haul(13, 3, 2000), [['drop']]);
  assert.deepEqual(haul(13, 3, 1000), [['transfer', 'container']]);
});

test('a hauler empties real piles before the container, and works without one', () => {
  const pile = { id: 'pile', amount: 60 };
  assert.deepEqual(atSource('hauler', 8, { container: box(500), pile }), [['pickup', 'pile'], ['moveTo', 'container']]);
  assert.deepEqual(atSource('hauler', 8, { container: box(500), pile: { ...pile, amount: 5 } }), [['withdraw', 'container'], ['moveTo', 'container']]);
  assert.deepEqual(atSource('hauler', 8, { pile: { ...pile, amount: 5 } }), [['pickup', 'pile']]);
  assert.deepEqual(atSource('hauler', 8, { container: box(0) }), []);
});

test('a load that fills a hauler is followed by the move to where it unloads, and a smaller one is not', () => {
  const load = (pile) => hauling([[20, 50]], { working: false, held: 0, pile });
  assert.deepEqual(load(100), [['pickup'], ['move', 20]]);
  assert.deepEqual(load(99), [['pickup']]);
});

test('a withdraw that fills a hauler is followed by the move too', () => {
  const did = atSource('hauler', 8, { container: box(500) });
  assert.deepEqual(did.map(([name]) => name), ['withdraw', 'moveTo']);
});

test('what a pile or the container does not fill, the other one does in the same tick', () => {
  const names = (found) => atSource('hauler', 8, found).map(([name]) => name);
  const pile = { id: 'pile', resourceType: 'energy' };
  // 50 free: the pile's 50 need no container, and 5 from a pile leave the container's 20 short of a load.
  assert.deepEqual(names({ container: box(500), pile: { ...pile, amount: 50 } }), ['pickup', 'moveTo']);
  assert.deepEqual(names({ container: box(20), pile: { ...pile, amount: 5 } }), ['withdraw', 'pickup']);
});

test('a hauler stays at a container that cannot take its whole load', () => {
  assert.deepEqual(hauling([], { stored: 1950 }), [['transfer', 'box'], ['move', 29]]);
  assert.deepEqual(hauling([], { stored: 1951 }), [['transfer', 'box']]);
});

test('a hauler that drops its load on the spot heads for the next one', () => {
  assert.deepEqual(hauling([], { container: false, x: 12 }), [['drop'], ['move', 29]]);
});

test('two haulers at one container in one tick count on its space only once', () => {
  const at = (now) => hauling([], { stored: 1930, now });
  assert.deepEqual(at(-1), [['transfer', 'box'], ['move', 29]]);
  assert.deepEqual(at(-1), [['transfer', 'box']]);
  // The next tick the store shows what was put in, so nothing is booked any more.
  assert.deepEqual(at(-2), [['transfer', 'box'], ['move', 29]]);
});

test('the second hauler at one extension in one tick goes on to the next with its load', () => {
  const at = () => hauling([[14, 50], [20, 50]], { now: -3 });
  assert.deepEqual(at(), [['transfer', 'extension 14'], ['move', 29]]);
  assert.deepEqual(at(), [['transfer', 'extension 14'], ['move', 20]]);
});

test('two haulers at one pile in one tick do not both count on it', () => {
  const at = () => hauling([[20, 50]], { working: false, held: 0, pile: 150, now: -4 });
  assert.deepEqual(at(), [['pickup'], ['move', 20]]);
  assert.deepEqual(at(), [['pickup']]);
});

test('with several rooms a hauler beside the container waits for a full load while a miner adds to it', () => {
  const economy = require('economy');
  const roles = require('roles');
  const at = ({ stored = 20, left = 100, rooms = 2, near = true, miner = true, ticksToLive = 1000, bucket = 8999 } = {}) => {
    const did = [];
    const container = { id: 'container', ...box(stored), pos: { x: 9, y: 10 } };
    const mining = { memory: { role: 'miner' } };
    const source = { id: 'source', energy: left, pos: { findInRange: (what, range, { filter }) => (what === 'creeps' && miner ? [mining].filter(filter) : []) } };
    const owned = Array.from({ length: rooms }, (_, i) => [`W${i}N0`, { controller: { my: true, level: 5 } }]);
    globalThis.Game = { getObjectById: () => source, rooms: Object.fromEntries(owned), cpu: { bucket }, time: 1, map: { describeExits: () => ({}) } };
    const { sourceContainer } = economy;
    economy.sourceContainer = () => container;
    try {
      roles.run({
        memory: { role: 'hauler', source: 'source', working: false }, ticksToLive, room: { name: 'W0N0', find: () => [] },
        pos: { isNearTo: () => near }, store: { energy: 0, getFreeCapacity: () => 50 },
        withdraw: () => (did.push('withdraw'), near ? 0 : ERR_NOT_IN_RANGE), moveTo: () => did.push('moveTo'), pickup: () => did.push('pickup'),
      });
    } finally {
      economy.sourceContainer = sourceContainer;
    }
    return did;
  };
  assert.deepEqual(at(), []);
  for (const over of [{ bucket: 9000 }, { bucket: 10000 }, { left: 0 }, { rooms: 1 }, { miner: false }, { ticksToLive: 49 }]) assert.deepEqual(at(over), ['withdraw'], JSON.stringify(over));
  assert.deepEqual(at({ near: false }), ['withdraw', 'moveTo']);
});

// The hauler a source 10 tiles away with 10 energy per tick gets: it needs 5 CARRY.
const ordered = (carry, full, spare = true) => {
  const source = { id: 's', distance: 10, energyPerTick: 10, carry, full };
  const order = require('role.hauler').next(/** @type {any} */ (source), 800, false, 800, spare);
  return order && order.body.filter((part) => part === CARRY).length;
};

test('with several rooms a source whose container is full gets the CARRY it lacks and one more', (t) => {
  const economy = require('economy');
  t.mock.method(economy, 'carryNeeded', () => 5);
  t.mock.method(economy, 'haulerBody', (budget, size) => new Array(size).fill(CARRY));
  assert.equal(ordered(4, false), null);
  assert.equal(ordered(4, true), 2);
  assert.equal(ordered(5, true), 2);
  assert.equal(ordered(1, true), 5);
  // One room plays without, and a source without a hauler is ordered for as before.
  assert.equal(ordered(5, true, false), null);
  assert.equal(ordered(0, true), 5);
});

test('a container that stays full brings no hauler without end, one that is still spawning counted', (t) => {
  const economy = require('economy');
  t.mock.method(economy, 'carryNeeded', () => 5);
  t.mock.method(economy, 'haulerBody', (budget, size) => new Array(size).fill(CARRY));
  // Every order joins the source's CARRY at once, as the survey counts a creep in the spawn.
  let carry = 3;
  const sizes = [];
  for (let i = 0; i < 10 && ordered(carry, true) !== null; i++) {
    sizes.push(ordered(carry, true));
    carry += sizes[sizes.length - 1];
  }
  assert.deepEqual(sizes, [3]);
  assert.equal(carry, 6);
});

test('a hauler is sized for the loaded way, not for the steps', (t) => {
  const economy = require('economy');
  t.mock.method(economy, 'carryNeeded', (way) => way / 2);
  t.mock.method(economy, 'haulerBody', (budget, size) => new Array(size).fill(CARRY));
  const source = { id: 's', distance: 10, haul: 20, energyPerTick: 10, carry: 0, full: false };
  assert.equal(require('role.hauler').next(/** @type {any} */ (source), 2500, false, 2500).body.length, 10);
});
