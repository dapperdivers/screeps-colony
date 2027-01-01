const test = require('node:test');
const assert = require('node:assert/strict');
const { act, store, loaded, hauling, position } = require('./fakes.cjs');
const remote = require('remote');

test('a tower is filled first while hostiles are in the room', () => {
  const structures = [store('spawn', 0, 300), store('tower', 900, 1000)];
  for (const role of ['hauler', 'harvester']) {
    assert.deepEqual(act(role, true, { structures, hostiles: [{}] }), [['transfer', 'tower']]);
  }
  const full = [store('tower', 1000, 1000), store('spawn', 0, 300)];
  assert.deepEqual(act('harvester', true, { structures: full, hostiles: [{}] }), [['transfer', 'spawn']]);
});

test('in peace a tower with half its energy waits for the spawn, and an emptier one does not', () => {
  const structures = (energy) => [store('tower', energy, 1000), store('spawn', 0, 300)];
  assert.deepEqual(act('harvester', true, { structures: structures(500) }), [['transfer', 'spawn']]);
  assert.deepEqual(act('harvester', true, { structures: structures(499) }), [['transfer', 'tower']]);
  assert.deepEqual(act('harvester', true, { structures: [store('tower', 500, 1000)] }), [['transfer', 'tower']]);
});

test('a loaded remote hauler skips the spawn for its container once the spawn is at least half full, in peace', () => {
  assert.deepEqual(loaded('remoteHauler', 13, { energy: 150 }), [['transfer', 'container']]);
  assert.deepEqual(loaded('remoteHauler', 13, { energy: 300 }), [['transfer', 'container']]);
  assert.deepEqual(loaded('remoteHauler', 13, { energy: 149 }), [['transfer', 'extension']]);
  assert.deepEqual(loaded('remoteHauler', 13, { energy: 150, hostiles: 1 }), [['transfer', 'extension']]);
  assert.deepEqual(loaded('remoteHauler', 13, { energy: 150, container: false }), [['transfer', 'extension']]);
  assert.deepEqual(loaded('remoteHauler', 13, { energy: 0, capacity: 0 }), [['transfer', 'extension']]);
  assert.deepEqual(loaded('hauler', 13, { energy: 300 }), [['transfer', 'extension']]);
});

test('in peace a tower short of less than a load draws no hauler, and under attack it does', () => {
  const structures = [store('tower', 990, 1000)];
  assert.deepEqual(act('harvester', true, { structures }), [['upgradeController', 'controller']]);
  assert.deepEqual(act('harvester', true, { structures, hostiles: [{}] }), [['transfer', 'tower']]);
});

test('a hauler that empties itself heads for its next load in the same tick', () => {
  assert.deepEqual(hauling([[14, 50]]), [['transfer', 'extension 14'], ['move', 29]]);
  assert.deepEqual(hauling([], {}), [['transfer', 'box'], ['move', 29]]);
});

test('with energy left a hauler heads for the next hungry structure, unless that is in reach', () => {
  assert.deepEqual(hauling([[14, 20], [20, 50]]), [['transfer', 'extension 14'], ['move', 20]]);
  assert.deepEqual(hauling([[14, 20], [12, 50]]), [['transfer', 'extension 14']]);
  // Nothing else is hungry: on to the controller container, which is in reach at 13, or the drop spot without one.
  assert.deepEqual(hauling([[14, 20]]), [['transfer', 'extension 14']]);
  assert.deepEqual(hauling([[14, 20]], { container: false }), [['transfer', 'extension 14'], ['move', 12]]);
});

test('a harvester that delivers does not get the extra move', () => {
  assert.deepEqual(hauling([[14, 50]], { role: 'harvester' }), [['transfer', 'extension 14']]);
});

test('a remote hauler that unloads at home sets out in the same tick', (t) => {
  const setOut = t.mock.method(remote, 'setOut', () => {});
  loaded('remoteHauler', 13, { energy: 300 });
  assert.equal(setOut.mock.callCount(), 1);
});

test('energy just delivered counts when a remote hauler decides whether to skip the spawn', () => {
  const at = (energy) => hauling([[15, 50], [20, 50]], { role: 'remoteHauler', held: 100, x: 14, energy });
  assert.deepEqual(at(100), [['transfer', 'extension 15'], ['move', 12]]);
  assert.deepEqual(at(99), [['transfer', 'extension 15'], ['move', 20]]);
});

test('after a lost supply the home haulers leave a hungry spawn for an almost empty controller container', () => {
  const { supplyLost, fed, skipsSpawn } = require('delivery');
  const before = { Game: globalThis.Game, Memory: globalThis.Memory };
  globalThis.Game = { time: 100 };
  globalThis.Memory = {};
  const room = (energy, capacity = 5300, hostiles = 0) => ({
    name: 'W0N1',
    energyAvailable: energy,
    energyCapacityAvailable: capacity,
    find: () => new Array(hostiles).fill({}),
  });
  const box = (energy) => ({ store: { energy } });
  const skips = (r, stored = 0, container = box(stored)) => skipsSpawn({ memory: { role: 'hauler' }, room: r }, container, 0);

  assert.equal(skips(room(2000)), false); // never lost its supply
  supplyLost(room(200));
  assert.equal(skips(room(1500)), true);
  assert.equal(skips(room(1499)), false);
  assert.equal(skips(room(1500), 200), false);
  assert.equal(skips(room(1500, 5300, 1)), false);
  assert.equal(skips(room(1500), 0, null), false); // no container: as ever
  assert.equal(skips(room(800, 800)), false); // too small a room to ever reach the floor

  // It goes once spawn and extensions are full, or after a creep's life.
  fed(room(5299));
  assert.equal(skips(room(2000)), true);
  fed(room(5300));
  assert.equal(skips(room(2000)), false);
  supplyLost(room(200));
  Game.time = 1599;
  fed(room(2000));
  assert.equal(skips(room(2000)), true);
  Game.time = 1600;
  fed(room(2000));
  assert.equal(skips(room(2000)), false);
  Object.assign(globalThis, before);
});

// An empty remote hauler of W0N1 at (x, 10), the drop spot at 12,10 and the spawn at 30,10, its room closed to it. Returns
// what it did through roles.run().
function parkedRemote(t, x, { energy = 0, closed = true, spawn = true, rooms = 2, role = 'remoteHauler', at = 'W0N1', record = true, tile = undefined, memory = {}, inWay = true, narrow = true } = {}) {
  const economy = require('economy');
  const before = { Game: globalThis.Game, Memory: globalThis.Memory };
  t.after(() => Object.assign(globalThis, before));
  const ours = Object.fromEntries(Array.from({ length: rooms }, (_, i) => [`W${i}N1`, { controller: { my: true } }]));
  globalThis.Game = { time: 1, rooms: ours };
  globalThis.Memory = { remote: { W0N1: record ? { E0N1: {} } : {} } };
  t.mock.method(remote, 'closedTo', () => closed);
  t.mock.method(economy, 'dropSpot', () => position(12, 10));
  t.mock.method(economy, 'mainSpawn', () => (spawn ? { pos: position(30, 10) } : undefined));
  const did = [];
  t.mock.method(require('park'), 'tileFor', () => tile);
  t.mock.method(require('park'), 'inWay', () => inWay);
  t.mock.method(require('park'), 'narrow', () => narrow);
  t.mock.method(remote, 'act', () => (did.push('act'), true));
  t.mock.method(require('renew'), 'run', () => false);
  t.mock.method(require('boost'), 'carry', () => false);
  t.mock.method(require('role.hauler'), 'collect', () => did.push('act'));
  require('roles').run({
    memory: Object.assign(memory, { role, home: 'W0N1', room: 'E0N1', working: energy > 0 }),
    room: { name: at },
    pos: position(x, 10),
    store: { energy, getFreeCapacity: () => 100 - energy },
    moveTo: (target, y) => did.push(typeof target === 'number' ? `move ${target},${y}` : `move ${target.pos.x}`),
  });
  return did;
}

test('an empty remote hauler at home whose room is closed leaves the tiles beside the drop spot', (t) => {
  assert.deepEqual(parkedRemote(t, 13), ['move 30']);
  assert.deepEqual(parkedRemote(t, 15), ['move 30']);
});

test('it waits where it is once it is out of the way', (t) => {
  assert.deepEqual(parkedRemote(t, 16), []);
});

test('a loaded one, or one with its room open, is left to remote.act()', (t) => {
  assert.deepEqual(parkedRemote(t, 13, { energy: 100 }), ['act']);
  assert.deepEqual(parkedRemote(t, 13, { closed: false }), ['act']);
});

test('without a main spawn nothing changes', (t) => {
  assert.deepEqual(parkedRemote(t, 13, { spawn: false }), ['act']);
});

test('with one room of ours it makes way too', (t) => {
  assert.deepEqual(parkedRemote(t, 13, { rooms: 1 }), ['move 30']);
});

test('only a remote hauler, standing in its home room, whose room Memory.remote knows', (t) => {
  assert.deepEqual(parkedRemote(t, 13, { role: 'hauler' }), ['act']);
  assert.deepEqual(parkedRemote(t, 13, { at: 'E0N1' }), ['act']);
  assert.deepEqual(parkedRemote(t, 13, { record: false }), ['act']);
});

test('near an exit, or with its room claimed, it is left to remote.act()', (t) => {
  assert.deepEqual(parkedRemote(t, 48), ['act']);
  t.mock.method(remote, 'owned', () => true);
  assert.deepEqual(parkedRemote(t, 13), ['act']);
});

test('with a tile to wait on it walks there, from beside an exit only once remote.act() has taken it in, and stays', (t) => {
  assert.deepEqual(parkedRemote(t, 13, { tile: { x: 20, y: 25 } }), ['move 20,25']);
  assert.deepEqual(parkedRemote(t, 48, { tile: { x: 20, y: 25 } }), ['act']);
  assert.deepEqual(parkedRemote(t, 20, { tile: { x: 20, y: 10 } }), []);
});

test('when its room opens again it goes back to work and gives up its tile', (t) => {
  const memory = { park: { x: 20, y: 25 } };
  assert.deepEqual(parkedRemote(t, 20, { closed: false, memory }), ['act']);
  assert.equal(memory.park, undefined);
});

test('one far from the drop spot and off every way stays where it is, until it has a tile', (t) => {
  const tile = { x: 20, y: 25 };
  assert.deepEqual(parkedRemote(t, 20, { tile, inWay: false }), []);
  assert.deepEqual(parkedRemote(t, 20, { tile, inWay: true }), ['move 20,25']);
  assert.deepEqual(parkedRemote(t, 13, { tile, inWay: false }), ['move 20,25']);
  assert.deepEqual(parkedRemote(t, 20, { tile, inWay: false, memory: { park: tile } }), ['move 20,25']);
});

test('on an exit tile, off every way and without a tile of its own, it is left to remote.act()', (t) => {
  const tile = { x: 20, y: 25 };
  assert.deepEqual(parkedRemote(t, 48, { tile, inWay: false }), ['act']);
  assert.deepEqual(parkedRemote(t, 48, { tile, inWay: false, memory: { park: tile } }), ['move 20,25']);
});

test('where the way is open it waits 4 tiles off the drop spot and takes no tile', (t) => {
  const tile = { x: 20, y: 25 };
  for (const [x, did] of [[13, ['move 30']], [15, ['move 30']], [16, []], [20, []]]) {
    const memory = {};
    assert.deepEqual(parkedRemote(t, x, { narrow: false, tile, memory }), did);
    assert.equal(memory.park, undefined);
  }
});

test('one that parked in a room whose way is no longer narrow gives up its tile', (t) => {
  const memory = { park: { x: 20, y: 25 } };
  assert.deepEqual(parkedRemote(t, 20, { narrow: false, tile: memory.park, memory }), []);
  assert.equal(memory.park, undefined);
});

test('on an exit tile an empty hauler is left to remote.act(), whether the way is narrow or open', (t) => {
  for (const narrow of [true, false]) {
    assert.deepEqual(parkedRemote(t, 48, { narrow, inWay: false }), ['act']);
    // One that still has a tile from when the way was narrow.
    if (!narrow) assert.deepEqual(parkedRemote(t, 48, { narrow, memory: { park: { x: 20, y: 25 } } }), ['act']);
  }
});
