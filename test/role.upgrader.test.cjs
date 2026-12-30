const test = require('node:test');
const assert = require('node:assert/strict');
const { parked, box } = require('./fakes.cjs');
const economy = require('economy');
const remote = require('remote');
const upgrader = require('role.upgrader');

test('an upgrader on its place stays and refills from a pile beside it', () => {
  assert.deepEqual(parked('upgrader', 11, 10), [['pickup', 'pile']]);
});

test('an upgrader on the drop spot or a hauler tile walks to the first free place', () => {
  assert.deepEqual(parked('upgrader', 12, 10)[0], ['move', 11, 9]);
  assert.deepEqual(parked('upgrader', 13, 10, ['11,9'])[0], ['move', 11, 10]);
});

test('without a free place upgraders and idle builders wait away from the drop spot', () => {
  const full = ['11,9', '11,10'];
  for (const role of ['upgrader', 'builder']) {
    assert.deepEqual(parked(role, 13, 10, full)[0], ['move', 30, 10]);
    assert.deepEqual(parked(role, 20, 10, full)[0], ['move', 12, 10]);
    assert.deepEqual(parked(role, 15, 10, full), [['pickup', 'pile']]);
  }
});

test('an upgrader takes a real pile first, then the container, then crumbs', () => {
  const refill = (energy, pile) => parked('upgrader', 11, 10, [], 0, box(energy), pile);
  assert.deepEqual(refill(500, { id: 'pile', amount: 50 }), [['pickup', 'pile']]);
  assert.deepEqual(refill(500, { id: 'pile', amount: 49 }), [['withdraw', 'container']]);
  assert.deepEqual(refill(500, null), [['withdraw', 'container']]);
  assert.deepEqual(refill(0, { id: 'pile', amount: 49 }), [['pickup', 'pile']]);
});

// An upgrader with 4 WORK on its place, and the container on the drop spot with `missing` hits.
const repairing = (missing, energy) =>
  parked('upgrader', 11, 10, [], 0, { ...box(500), hits: 250000 - missing, hitsMax: 250000 }, null, { energy, work: 4 });

test('an upgrader upgrades and repairs the container on the drop spot in one tick', () => {
  assert.deepEqual(repairing(2000, 50), [['upgrade'], ['repair', 'container']]);
});

test('an upgrader leaves a nearly whole container, and one it is too short of energy for', () => {
  assert.deepEqual(repairing(1999, 50), [['upgrade']]);
  assert.deepEqual(repairing(2000, 7), [['upgrade']]);
});

test('a repairing upgrader refills sooner, so it never misses an upgrade', () => {
  assert.deepEqual(repairing(2000, 8), [['upgrade'], ['repair', 'container'], ['withdraw', 'container']]);
  assert.deepEqual(repairing(1999, 8), [['upgrade']]);
});

test('an upgrader has one MOVE and as much WORK as the capacity pays for, and more MOVE on a long way', () => {
  const { upgraderBody } = require('role.upgrader');
  const cost = { work: 100, carry: 50, move: 50 };
  const parts = (capacity, way) => {
    const body = upgraderBody(capacity, way);
    assert.ok(body.reduce((n, p) => n + cost[p], 0) <= capacity);
    assert.equal(body.filter((p) => p === CARRY).length, 1);
    return [body.filter((p) => p === WORK).length, body.filter((p) => p === MOVE).length];
  };
  const capacities = [300, 550, 600, 700, 800, 1300];
  assert.deepEqual(capacities.map((c) => parts(c, 48)), [[2, 1], [4, 1], [5, 1], [6, 1], [7, 1], [8, 1]]);
  assert.deepEqual(capacities.map((c) => parts(c, 49)), [[2, 1], [4, 1], [4, 1], [5, 2], [6, 2], [8, 2]]);
});

// The second row stands at 10,9 and 10,11. Of the places, 11,9 and 11,10, the first tile touches both and the second 11,10 only.
const REAR = [[10, 9], [10, 11]];
const inFront = (energy, gave = [], { work = 7, role = 'upgrader', id = {} } = {}) => ({
  id, my: true, memory: { role }, store: { energy }, getActiveBodyparts: () => work,
  transfer: (_, type, amount) => (gave.push([type, amount]), 0),
});
const behind = (x, y, front, over = {}, container) => parked('upgrader', x, y, [], 0, container, null, { energy: 21, work: 7, rear: REAR, front, ...over });

test('a new upgrader goes to the second row only when every place at the drop spot is taken', () => {
  const walk = (front, role = 'upgrader') => parked(role, 20, 10, [], 0, undefined, null, { energy: 0, rear: REAR, front })[0];
  assert.deepEqual(walk({ '11,9': {} }), ['move', 11, 10]);
  assert.deepEqual(walk({ '11,9': {}, '11,10': {} }), ['move', 10, 9]);
  assert.deepEqual(walk({ '11,9': {}, '11,10': {}, '10,9': {} }), ['move', 10, 11]);
  // Both rows are full, or it is an idle builder: it waits away from the spot.
  assert.deepEqual(walk({ '11,9': {}, '11,10': {}, '10,9': {}, '10,11': {} }), ['move', 12, 10]);
  assert.deepEqual(walk({ '11,9': {}, '11,10': {} }, 'builder'), ['move', 12, 10]);
});

test('an upgrader behind moves up when a place beside it gets free, and upgrades on the way', () => {
  assert.deepEqual(behind(10, 9, { '11,9': {}, '10,9': {} }), [['move', 11, 10], ['upgrade']]);
  // 11,9 is not beside 10,11: a new upgrader takes that one.
  const front = inFront(50);
  assert.deepEqual(behind(10, 11, { '11,10': front, '10,11': {} }, { energy: 50 }), [['upgrade']]);
});

test('an upgrader behind is fed by the fullest one in front, which keeps enough for its own next upgrade', () => {
  const [near, full] = [[], []];
  behind(10, 9, { '11,9': inFront(29, near), '11,10': inFront(43, full) });
  assert.deepEqual([near, full], [[], [['energy', 29]]]);
  const given = (energy, over, container) => {
    const gave = [];
    behind(10, 9, { '11,9': inFront(energy, gave), '11,10': {} , ...over }, {}, container);
    return gave.map(([, amount]) => amount);
  };
  assert.deepEqual(given(15), [1]);
  assert.deepEqual(given(14), []);
  // While it repairs the container a tick costs it twice as much.
  const worn = { ...box(500), hits: 100000, hitsMax: 250000 };
  assert.deepEqual([given(22, {}, worn), given(21, {}, worn)], [[1], []]);
});

test('an upgrader behind asks for energy only when it runs low, and never an idle builder or another player', () => {
  const asked = (energy, front) => {
    const gave = [];
    behind(10, 9, { '11,9': { ...inFront(50, gave), ...front }, '11,10': {} }, { energy });
    return gave.length;
  };
  assert.deepEqual([asked(22), asked(21), asked(0)], [0, 1, 1]);
  assert.equal(asked(0, { memory: { role: 'builder' } }), 0);
  assert.equal(asked(0, { my: false, memory: undefined }), 0);
});

test('one in front is asked by one behind it per tick, because its second order would replace the first', () => {
  const { claim } = require('energy');
  const gave = [];
  behind(10, 9, { '11,9': inFront(50, gave, { id: 'asked' }), '11,10': {} });
  assert.equal(gave.length, 1);
  assert.equal(claim('asked', 0), 1);
});

// An upgrader of the second row, over many ticks: each move goes one tile toward its target, round the upgraders in front.
function walkFrom(start, ticks) {
  const front = { '11,9': {}, '11,10': {} };
  const trail = [start];
  for (let tick = 0; tick < ticks; tick++) {
    const [x, y] = trail[trail.length - 1];
    const move = parked('upgrader', x, y, [], 0, undefined, null, { energy: 0, rear: REAR, front }).find(([what]) => what === 'move');
    if (!move) {
      trail.push([x, y]);
      continue;
    }
    const steps = [-1, 0, 1].flatMap((dx) => [-1, 0, 1].map((dy) => [x + dx, y + dy]))
      .filter(([sx, sy]) => !front[`${sx},${sy}`] && !(sx === 12 && sy === 10));
    const left = ([sx, sy]) => (sx - move[1]) ** 2 + (sy - move[2]) ** 2;
    trail.push(steps.sort((a, b) => left(a) - left(b))[0]);
  }
  return trail;
}

test('when the neighbors turn poor, one in the second row leaves and settles away from the spot, and comes back', (t) => {
  const poor = t.mock.method(remote, 'poorNeighbors', () => true);
  const trail = walkFrom([10, 9], 20);
  const last = trail[trail.length - 1];
  const distance = Math.max(Math.abs(last[0] - 12), Math.abs(last[1] - 10));
  assert.ok(distance === 3 || distance === 4, `${last}`);
  // It stands there: no walking back and forth.
  assert.deepEqual(trail.slice(-10), Array(10).fill(last));
  poor.mock.mockImplementation(() => false);
  const back = walkFrom(last, 20);
  assert.ok(REAR.some(([x, y]) => `${back[back.length - 1]}` === `${x},${y}`), `${back[back.length - 1]}`);
});

test('there is no second row where the neighbors offer little', (t) => {
  economy.rearPlaces = () => [{}, {}];
  const poor = t.mock.method(remote, 'poorNeighbors', () => true);
  assert.deepEqual(upgrader.rearPlaces({ name: 'HOME' }), []);
  poor.mock.mockImplementation(() => false);
  assert.equal(upgrader.rearPlaces({ name: 'HOME' }).length, 2);
});

// Whether a home with that much upgrader WORK orders another, with `rooms` rooms of ours (#241).
function another(upgraderWork, rooms, { mined = 20, ...over } = {}) {
  const before = Game.rooms;
  Game.rooms = Object.fromEntries(Array.from({ length: rooms }, (_, i) => [`W${i}N0`, { controller: { my: true } }]));
  const colony = { places: 6, upgraders: 1, upgraderWork, pile: 500, level: 5, way: 10, ...over };
  const order = upgrader.more(/** @type {any} */ (colony), 800, mined, false);
  Game.rooms = before;
  return order !== null;
}

test('one room orders up to all that is mined, several only up to what the creeps leave', () => {
  assert.deepEqual([another(19, 1), another(20, 1)], [true, false]);
  assert.deepEqual([another(14, 2), another(15, 2), another(14, 3)], [true, false, true]);
  assert.equal(another(15, 3), false);
});

test('what carriers bring is paid for, so it counts in full', () => {
  const over = { remoteIncome: 30, carried: 20 }; // 20 at home and 10 abroad are mined, 20 are brought
  assert.deepEqual([another(42, 2, over), another(43, 2, over)], [true, false]);
  assert.deepEqual([another(49, 1, over), another(50, 1, over)], [true, false]);
});

test('a level 8 home still reaches the 15 WORK its controller takes, also with several rooms', () => {
  Object.assign(globalThis, { CONTROLLER_MAX_UPGRADE_PER_TICK: 15 });
  const over = { level: 8, mined: 20 };
  assert.deepEqual([another(14, 2, over), another(15, 2, over)], [true, false]);
});

test('a home without upgraders orders its first one, however many rooms there are', () => {
  assert.equal(upgrader.first(/** @type {any} */ ({ upgraders: 0, way: 10 }), 800).role, 'upgrader');
});
