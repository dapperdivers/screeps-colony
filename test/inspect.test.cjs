const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('@screeps/common/lib/constants');
const { BODY_COST, EVENT, createTracker, between, windowLine, WINDOW_HEADER, corpseEnergy, report } = require('../sim/inspect.cjs');

const spawn = (energy) => ({ _id: 'p', type: 'spawn', room: 'W0N1', x: 25, y: 25, store: { energy } });
const source = { _id: 's', type: 'source', room: 'W0N1', x: 10, y: 25, energy: 3000, energyCapacity: 3000 };
const creep = (energy, x = 11, name = 'harvester-1') => ({
  _id: name, type: 'creep', name, room: 'W0N1', x, y: 25, store: { energy }, body: [{ type: 'work' }, { type: 'carry' }, { type: 'move' }],
});
const pile = (energy) => ({ _id: 'e', type: 'energy', resourceType: 'energy', room: 'W0N1', x: 12, y: 25, energy });
const event = (type, objectId, data) => ({ event: type, objectId, data });

test('the constants match the engine', () => {
  assert.deepEqual(BODY_COST, C.BODYPART_COST);
  const names = { attack: 'ATTACK', destroyed: 'OBJECT_DESTROYED', attackController: 'ATTACK_CONTROLLER', build: 'BUILD', harvest: 'HARVEST',
    heal: 'HEAL', repair: 'REPAIR', reserve: 'RESERVE_CONTROLLER', upgrade: 'UPGRADE_CONTROLLER', exit: 'EXIT', power: 'POWER', transfer: 'TRANSFER' };
  for (const [key, name] of Object.entries(names)) assert.equal(EVENT[key], C[`EVENT_${name}`], key);
});

test('energy harvested equals where it went', () => {
  const tracker = createTracker([source, spawn(300)]);
  // A 200 energy creep is ordered; the spawn makes 1.
  tracker.tick([source, spawn(101), { ...creep(0, 25), spawning: true }], []);
  tracker.tick([source, spawn(102), creep(0)], []);
  // It harvests 10, and 3 lie on the ground, 1 of which decays.
  tracker.tick([source, spawn(103), creep(7), pile(2)], [event(EVENT.harvest, 'harvester-1', { targetId: 's', amount: 10 })]);
  // It puts 4 in the spawn, upgrades with 1 and builds with 1; the pile loses 1 more.
  tracker.tick([source, spawn(108), creep(1), pile(1)], [
    event(EVENT.transfer, 'harvester-1', { targetId: 'p', resourceType: 'energy', amount: 4 }),
    event(EVENT.upgrade, 'harvester-1', { energySpent: 1 }),
    event(EVENT.build, 'harvester-1', { amount: 1 }),
  ]);
  const result = tracker.summary();
  assert.equal(result.harvested, 10);
  assert.equal(result.free, 304);
  assert.deepEqual(result.used, { controller: 1, creeps: -104, buildings: 1, decayed: 2, stored: 110 });
  assert.equal(result.imbalance, 0);
});

test('a full spawn makes nothing', () => {
  const tracker = createTracker([spawn(300)]);
  tracker.tick([spawn(300)], []);
  assert.equal(tracker.summary().free, 300);
});

test('a colony that already runs counts only what it stores more than at the start', () => {
  const storage = (energy) => ({ _id: 'o', type: 'storage', room: 'W0N1', x: 20, y: 20, store: { energy } });
  const tracker = createTracker([source, spawn(300), creep(5), storage(1000)], true);
  tracker.tick([source, spawn(300), creep(9), storage(990)], [
    event(EVENT.harvest, 'harvester-1', { targetId: 's', amount: 10 }),
    event(EVENT.upgrade, 'harvester-1', { energySpent: 16 }),
  ]);
  const result = tracker.summary();
  assert.deepEqual(result.used, { controller: 16, creeps: 0, buildings: 0, decayed: 0, stored: -6 });
  assert.deepEqual([result.free, result.imbalance], [0, 0]);
  assert.match(report(result, '0'.repeat(2500)), /stored more +-6/);
});

test('the windows of a run add up to its totals', () => {
  const pool = (energy, spawning) => ({ ...spawn(energy), spawning, storeCapacityResource: { energy: 300 } });
  const extension = { _id: 'x', type: 'extension', room: 'W0N1', x: 24, y: 24, store: { energy: 20 }, storeCapacityResource: { energy: 50 } };
  const home = { _id: 'c', type: 'controller', room: 'W0N1', x: 5, y: 5, level: 3 };
  const site = { _id: 'b', type: 'constructionSite', room: 'W0N1', x: 6, y: 6 };
  const upgrader = creep(5, 13, 'upgrader-9');
  const harvest = event(EVENT.harvest, 'harvester-1', { targetId: 's', amount: 10 });
  const upgrade = event(EVENT.upgrade, 'upgrader-9', { energySpent: 3 });

  // From nothing, and from a colony that already runs (--level).
  for (const running of [false, true]) {
    const tracker = createTracker([source, home, pool(300), creep(5)], running);
    const snapshots = [];
    // Five ticks in windows of two, so the last one is shorter.
    const ticks = [
      [[pool(101, { name: 'upgrader-9' }), creep(9), { ...upgrader, spawning: true }], [harvest]],
      [[pool(102), creep(7), upgrader, pile(1200)], [harvest, upgrade]],
      [[pool(103), creep(1), upgrader, pile(1198)], [event(EVENT.build, 'harvester-1', { amount: 5 })]],
      [[pool(104), creep(11), upgrader, pile(1196)], [harvest, upgrade]],
      [[pool(105), creep(21), upgrader, extension, site], [harvest]],
    ];
    ticks.forEach(([objects, events], i) => {
      tracker.tick([source, home, ...objects], events);
      if (i % 2 === 1 || i === ticks.length - 1) snapshots.push(tracker.snapshot());
    });
    const windows = snapshots.map((now, i) => between(snapshots[i - 1], now));
    assert.deepEqual(windows.map((w) => [w.end, w.ticks]), [[2, 2], [4, 2], [5, 1]]);

    const { harvested, used } = tracker.summary();
    const sum = (key) => windows.reduce((total, w) => total + w[key], 0);
    assert.equal(sum('mined'), harvested);
    for (const key of Object.keys(used)) assert.equal(sum(key), used[key], `${key}, running ${running}`);

    // The spawn was busy in the first tick; the upgrader has one WORK once it is out.
    assert.deepEqual(windows.map((w) => [w.busy, w.upgradeWork]), [[0.5, 0.5], [0, 1], [0, 1]]);
    const last = windows[2];
    assert.deepEqual([last.level, last.capacity, last.extensions, last.sites], [3, 350, 1, 1]);
    assert.deepEqual(last.roles, { harvester: 1, upgrader: 1 });
    assert.match(windowLine(last), /^ +5 +3 +350 +10\.00 .* harvester 1, upgrader 1$/);
    assert.equal(windowLine(last).indexOf('  harvester'), WINDOW_HEADER.indexOf('  creeps'));
  }
});

test('decay is split by where the pile lay, and the parts sum to it', () => {
  const home = { _id: 'c', type: 'controller', room: 'W0N1', x: 30, y: 30, user: 'me' };
  const drop = (_id, x, y, energy, room = 'W0N1') => ({ _id, type: 'energy', resourceType: 'energy', room, x, y, energy });
  // At the drop spot (3 tiles), past it, and in another room at the controller's place.
  const piles = [drop('a', 27, 33, 2000), drop('b', 26, 30, 500), drop('d', 30, 30, 500, 'W0N2'), drop('g', 31, 31, 1)];
  const pool = { ...spawn(300), storeCapacityResource: { energy: 300 } };
  const tracker = createTracker([home, pool, ...piles], false, 'me');
  // The pile of 1 is gone: that was its last energy.
  tracker.tick([home, pool, ...piles.slice(0, 3)], []);
  const result = tracker.summary();
  assert.deepEqual(result.decay, { decaySpot: 4, decayOwned: 1, decayAbroad: 0, decayElsewhere: 1 });
  assert.equal(result.used.decayed, 6);
  assert.match(report(result, '0'.repeat(2500)), /= drop spots 4 \+ rest of our rooms 1 \+ sources abroad 0 \+ elsewhere 1/);
  const window = between(null, tracker.snapshot());
  assert.deepEqual([window.decaySpot, window.decayOwned, window.decayAbroad, window.decayElsewhere, window.decayed], [4, 1, 0, 1, 6]);
});

test('an upgrader near the controller without energy before and after that did not upgrade is counted', () => {
  const home = { _id: 'c', type: 'controller', room: 'W0N1', x: 14, y: 25 };
  const upgrader = (energy, x = 11) => creep(energy, x, 'upgrader-1');
  const tracker = createTracker([home, upgrader(0, 5)]);
  const upgrade = event(EVENT.upgrade, 'upgrader-1', { energySpent: 1 });
  // On the way (too far), arrives dry, waits dry, is fed and upgrades all of it, gets energy, holds it, runs out.
  const ticks = [[0, 10], [0, 11], [0, 11], [0, 11, [upgrade]], [5, 11], [5, 11], [0, 11]];
  for (const [energy, x, events = []] of ticks) tracker.tick([home, upgrader(energy, x)], events);
  const result = tracker.summary();
  assert.deepEqual(result.upgraders, { near: 6, dry: 2 });
  assert.match(report(result, '0'.repeat(2500)), /within 3 of the controller: 6 ticks, 33\.3% of them without energy/);
  assert.equal(between(null, tracker.snapshot()).dry, 2 / 6);
});

test('a creep is working, moving or neither, and the longest stop is kept', () => {
  const tracker = createTracker([source, creep(0)]);
  tracker.tick([source, creep(0, 12)], []);
  tracker.tick([source, creep(0, 12)], []);
  tracker.tick([source, creep(0, 12)], []);
  // Picking up has no event, only more energy.
  tracker.tick([source, creep(5, 12)], []);
  tracker.tick([source, creep(5, 12)], []);
  const { roles, stuck } = tracker.summary();
  assert.deepEqual(roles.harvester, { working: 1, moving: 1, neither: 3 });
  assert.deepEqual(stuck.map((c) => [c.name, c.longest]), [['harvester-1', { ticks: 2, to: 3, room: 'W0N1', x: 12, y: 25 }]]);
});

test('an old creep leaves nothing of its body, a killed young one does', () => {
  assert.equal(corpseEnergy({ creepBody: ['work', 'carry', 'move'], creepTicksToLive: 1 }), 0);
  assert.equal(corpseEnergy({ creepBody: ['work', 'carry', 'move'], creepTicksToLive: 1500 }), 40);
});

test('the report fits in 80 lines', () => {
  const names = ['harvester', 'upgrader', 'builder', 'miner', 'hauler', 'defender', 'claimer', 'scout'].map((role) => `${role}-1`);
  const creeps = names.map((name, i) => creep(0, 11 + i, name));
  const away = Array.from({ length: 8 }, (_, i) => ({ ...source, _id: `n${i}`, room: 'W0N2' }));
  const tracker = createTracker([source, { ...source, _id: 's2', x: 36 }, ...away, spawn(300), ...creeps]);
  const harvests = away.map((s) => event(EVENT.harvest, 'scout-1', { targetId: s._id, amount: 2 }));
  tracker.tick([source, ...away, spawn(300), ...creeps], harvests);
  const lines = report(tracker.summary(), '0'.repeat(2500), ['ERROR a\nstack']).split('\n');
  assert.ok(lines.length <= 80, `${lines.length} lines`);
  assert.ok(lines.includes('  8 in other rooms: 16 / 24000 (0.1%)'));
  assert.match(lines.at(-25), /^\.{10}Shubmhdcs\./);
});

// A dead invader drops minerals: the same type of object as an energy pile, with another field.
test('a drop that is not energy counts nowhere', () => {
  const mineral = { _id: 'm', type: 'energy', resourceType: 'H', room: 'W0N1', x: 13, y: 25, H: 40 };
  const tracker = createTracker([source, spawn(300)]);
  tracker.tick([source, spawn(300), mineral, pile(5)], []);
  tracker.tick([source, spawn(300), { ...mineral, H: 39 }, pile(4)], []);
  const { used } = tracker.summary();
  assert.deepEqual([used.decayed, used.stored], [2, 304]);
});

test('the growth of Memory.stats.totals stands beside what was measured', () => {
  const at = (n) => ({ harvested: { home: n, remote: 2 * n }, spawnEnergy: n, lost: 0, errors: 0, rooms: { W1N1: { spawnBusy: n } } });
  const { totalsLines } = require('../sim/inspect.cjs');
  const lines = totalsLines(at(10), at(15), { harvested: 16, spawnEnergy: 5, spawnBusy: 5 });
  assert.deepEqual(lines.slice(1), ['  harvested: 15 / 16', '  spawnEnergy: 5 / 5', '  spawnBusy: 5 / 5', '  lost: 0, errors: 0']);
  assert.deepEqual(totalsLines(undefined, undefined, {}), ['Memory.stats.totals: none']);
});
