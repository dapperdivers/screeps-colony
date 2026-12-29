const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

// Screeps modules load each other by bare name.
process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();

Object.assign(globalThis, {
  FIND_DROPPED_RESOURCES: 'dropped', FIND_STRUCTURES: 'structures', FIND_HOSTILE_CREEPS: 'hostiles',
  RESOURCE_ENERGY: 'energy', STRUCTURE_CONTAINER: 'container', STRUCTURE_ROAD: 'road', STRUCTURE_STORAGE: 'storage',
});
const stats = require('stats');

// A room with its piles, structures and hostiles. `find` honours the filter option.
// `owner` and `reservation` are usernames; a room of ours is owned by "me".
function room(name, { my = false, owned = my, owner, reservation, piles = [], structures = [], hostiles = 0, level = 2, progress = 5, energy = 300, capacity = 300 } = {}) {
  const lists = { dropped: piles, structures, hostiles: Array.from({ length: hostiles }, () => ({})) };
  const holder = owner || (my ? 'me' : undefined);
  const hasController = owned || my || owner || reservation;
  return {
    name,
    energyAvailable: energy,
    energyCapacityAvailable: capacity,
    controller: hasController
      ? {
        my,
        level,
        progress,
        owner: holder ? { username: holder } : undefined,
        reservation: reservation ? { username: reservation, ticksToEnd: 300 } : undefined,
      }
      : undefined,
    find(type, opts) {
      const list = lists[type === FIND_DROPPED_RESOURCES ? 'dropped' : type === FIND_STRUCTURES ? 'structures' : 'hostiles'];
      return opts && opts.filter ? list.filter(opts.filter) : list;
    },
  };
}
const pile = (amount, resourceType = 'energy') => ({ amount, resourceType });
const box = (type, energy, my) => ({ structureType: type, store: { energy }, my });

// Sets the game and the memory of the previous tick, then runs the stats module.
function tick({ time = 1000, rooms = {}, exits = {}, previous } = {}) {
  globalThis.Game = {
    time,
    rooms,
    creeps: {},
    cpu: { getUsed: () => 1.5, bucket: 9000 },
    map: { describeExits: (name) => exits[name] || {} },
  };
  globalThis.Memory = previous ? { stats: previous } : {};
  stats.run();
  return Memory.stats;
}

test('counts energy per pile: decay is summed per pile, not from the total', () => {
  const home = room('W1N1', { my: true, piles: [pile(400), pile(400), pile(1500), pile(50, 'H')] });
  const out = tick({ rooms: { W1N1: home } });
  // 400 + 400 + 1500 energy; decay 1 + 1 + 2 = 4 (the sum 2300 would give 3).
  assert.equal(out.rooms.W1N1.ground, 2300);
  assert.equal(out.rooms.W1N1.decay, 4);
});

test('stored counts containers and our storage only', () => {
  const home = room('W1N1', {
    my: true,
    structures: [box('container', 700), box('storage', 1200, true), box('spawn', 300), box('tower', 900)],
  });
  const out = tick({ rooms: { W1N1: home } });
  assert.equal(out.rooms.W1N1.stored, 1900);
});

test('an empty room reports zeros, not undefined', () => {
  const out = tick({ rooms: { W1N1: room('W1N1', { my: true }) } });
  assert.deepEqual(
    [out.rooms.W1N1.ground, out.rooms.W1N1.decay, out.rooms.W1N1.stored],
    [0, 0, 0],
  );
});

test('neighbors: a visible unowned room counts, an owned one has its own row, an unseen one is skipped', () => {
  const home = room('W1N1', { my: true, piles: [pile(100)] });
  const unowned = room('W2N1', { piles: [pile(1200)], structures: [box('container', 500), box('storage', 9000, false)] });
  const ours = room('W0N1', { my: true, piles: [pile(3000)], structures: [box('container', 4000)] });
  const out = tick({
    rooms: { W1N1: home, W2N1: unowned, W0N1: ours },
    exits: { W1N1: { 1: 'W2N1', 3: 'W0N1', 5: 'W9N9' } },
  });
  // Home 100 + unowned 1200 = 1300 on the ground; decay 1 + 2 = 3; stored 500 (the other player's storage is out).
  assert.equal(out.rooms.W1N1.ground, 1300);
  assert.equal(out.rooms.W1N1.decay, 3);
  assert.equal(out.rooms.W1N1.stored, 500);
  // Our neighbor is counted on its own row only.
  assert.equal(out.rooms.W0N1.ground, 3000);
  assert.equal(out.rooms.W0N1.stored, 4000);
});

test('neighbors held by another player are left out: owned, or reserved by someone else (Invader too)', () => {
  const home = room('W1N1', { my: true, piles: [pile(100)] });
  const owned = room('W2N1', { owner: 'them', piles: [pile(1000)], structures: [box('container', 800)] });
  const reserved = room('W1N2', { reservation: 'them', piles: [pile(2000)], structures: [box('container', 600)] });
  const invaded = room('W0N1', { reservation: 'Invader', piles: [pile(4000)], structures: [box('container', 400)] });
  const out = tick({
    rooms: { W1N1: home, W2N1: owned, W1N2: reserved, W0N1: invaded },
    exits: { W1N1: { 1: 'W2N1', 3: 'W1N2', 5: 'W0N1' } },
  });
  assert.deepEqual([out.rooms.W1N1.ground, out.rooms.W1N1.decay, out.rooms.W1N1.stored], [100, 1, 0]);
});

test('a neighbor we reserve is counted, and so is one held by nobody', () => {
  const home = room('W1N1', { my: true, piles: [pile(100)] });
  const ours = room('W2N1', { reservation: 'me', piles: [pile(700)], structures: [box('container', 900)] });
  const empty = room('W1N2', { owned: true, piles: [pile(300)] });
  const out = tick({
    rooms: { W1N1: home, W2N1: ours, W1N2: empty },
    exits: { W1N1: { 1: 'W2N1', 3: 'W1N2' } },
  });
  assert.deepEqual([out.rooms.W1N1.ground, out.rooms.W1N1.decay, out.rooms.W1N1.stored], [1100, 3, 900]);
});

test('the numbers are kept between counts and refreshed on the tenth tick', () => {
  const previous = { rooms: { W1N1: { rcl: 2, progress: 1, energy: 300, capacity: 300, hostiles: 0, ground: 40, decay: 1, stored: 800 } } };
  const home = room('W1N1', { my: true, piles: [pile(900)] });

  // Tick 1005 is not a count: the numbers come from the previous row.
  const kept = tick({ time: 1005, rooms: { W1N1: home }, previous });
  assert.deepEqual([kept.rooms.W1N1.ground, kept.rooms.W1N1.decay, kept.rooms.W1N1.stored], [40, 1, 800]);

  // Tick 1010 counts again.
  const counted = tick({ time: 1010, rooms: { W1N1: home }, previous });
  assert.deepEqual([counted.rooms.W1N1.ground, counted.rooms.W1N1.decay, counted.rooms.W1N1.stored], [900, 1, 0]);
});

test('a room with no previous count is counted even off the tenth tick', () => {
  const home = room('W1N1', { my: true, piles: [pile(250)] });
  const out = tick({ time: 1003, rooms: { W1N1: home }, previous: { rooms: {} } });
  assert.equal(out.rooms.W1N1.ground, 250);
});

test('the old fields are the same on a tick without a count', () => {
  const previous = { rooms: { W1N1: { rcl: 2, progress: 1, energy: 300, capacity: 300, hostiles: 0, ground: 0, decay: 0, stored: 0 } } };
  const home = room('W1N1', { my: true, level: 3, progress: 77, energy: 180, capacity: 550, hostiles: 2 });
  const out = tick({ time: 1001, rooms: { W1N1: home }, previous });
  assert.deepEqual(out.rooms.W1N1, { rcl: 3, progress: 77, energy: 180, capacity: 550, hostiles: 2, ground: 0, decay: 0, stored: 0 });
  assert.equal(out.tick, 1001);
  assert.equal(out.creeps, 0);
});

test('lists only the rooms the colony owns now, not an old one from the last stats', () => {
  const home = room('W1N1', { my: true });
  const out = tick({ rooms: { W1N1: home }, previous: { time: 999, rooms: { W9N9: { rcl: 4, ground: 1, decay: 1, stored: 1 } } } });
  assert.deepEqual(Object.keys(out.rooms), ['W1N1']);
});
