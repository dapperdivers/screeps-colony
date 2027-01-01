const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

// Screeps modules load each other by bare name.
process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();
Object.assign(globalThis, { OK: 0, FIND_MY_SPAWNS: 'spawns', Game: { time: 1, rooms: {}, map: { describeExits: () => ({}) } }, Memory: {}, WORK: 'work', CARRY: 'carry', MOVE: 'move', CLAIM: 'claim', TOUGH: 'tough', RANGED_ATTACK: 'ranged_attack', BODYPART_COST: { work: 100, carry: 50, move: 50, claim: 600, attack: 80, ranged_attack: 150, heal: 250, tough: 10 } });
const carrier = require('role.carrier');
const economy = require('../src/economy.js');
const remote = require('../src/remote.js');
const settle = require('../src/settle.js');
const situation = require('../src/situation.js');
const survey = require('../src/survey.js');
const { run, nextCreep, fit, braked } = require('../src/spawning.js');

const COST = { work: 100, carry: 50, move: 50 };
const cost = (body) => body.reduce((n, p) => n + COST[p], 0);
const count = (body, part) => body.filter((p) => p === part).length;
const source = (over) => ({ id: 'near', distance: 20, miners: 1, maxMiners: 3, missingWork: 0, energyPerTick: 4, carry: 4, ...over });
// A colony with nothing missing: 4 energy per tick over 20 tiles needs 4 CARRY per source.
const colony = (over) => ({
  sources: [source(), source({ id: 'far' })],
  harvesters: 0, builders: 0, upgraders: 1, upgraderWork: 2, places: 6, energy: 300, pile: 0, hasSites: false, towerSite: false,
  ...over,
});
const dead = (over) => colony({
  sources: [source({ miners: 0, energyPerTick: 0, carry: 0 }), source({ id: 'far', miners: 0, energyPerTick: 0, carry: 0 })],
  upgraders: 0, upgraderWork: 0,
  ...over,
});

test('with no miners and haulers left, a harvester of at most 200 energy restarts the colony', () => {
  for (const capacity of [300, 550, 5600]) {
    const next = nextCreep(dead(), capacity);
    assert.equal(next.role, 'harvester');
    assert.ok(cost(next.body) <= 200);
    for (const part of [WORK, CARRY, MOVE]) assert.ok(next.body.includes(part));
  }
});

test('losing only the miners or only the haulers also brings the harvester back', () => {
  const only = (over) => colony({ sources: [source(over), source({ id: 'far', ...over })] });
  assert.equal(nextCreep(only({ miners: 0, energyPerTick: 0 }), 550).role, 'harvester');
  assert.equal(nextCreep(only({ carry: 0 }), 550).role, 'harvester');
});

test('a miner and a hauler at different sources do not count as income', () => {
  const s = colony({ sources: [source({ carry: 0 }), source({ id: 'far', miners: 0, energyPerTick: 0 })] });
  assert.equal(nextCreep(s, 550).role, 'harvester');
});

test('a miner due for replacement still counts as income', () => {
  const s = colony({ sources: [source({ miners: 0 })] });
  assert.equal(nextCreep(s, 550).role, 'miner');
});

test('upgraders and builders left alive do not hide that income stopped', () => {
  assert.equal(nextCreep(dead({ upgraders: 4, upgraderWork: 8, builders: 2, pile: 900, hasSites: true }), 300).role, 'harvester');
});

test('the harvester is not replaced once a miner and a hauler are alive', () => {
  assert.equal(nextCreep(colony({ harvesters: 0 }), 300), null);
});

test('a restart goes harvester, miner, haulers and more miners, then the next source, then the first upgrader', () => {
  const s = dead({ harvesters: 1 });
  const [near, far] = s.sources;
  near.missingWork = 5;
  const next = () => nextCreep(s, 300);
  assert.deepEqual(next(), { role: 'miner', source: 'near', body: ['work', 'work', 'carry', 'move'] });
  Object.assign(near, { miners: 1, energyPerTick: 4, missingWork: 3 });
  assert.deepEqual([next().role, next().source], ['hauler', 'near']);
  near.carry = 4;
  assert.deepEqual([next().role, next().source], ['miner', 'near']);
  Object.assign(near, { miners: 3, energyPerTick: 10, missingWork: 0, carry: 10 });
  assert.deepEqual([next().role, next().source], ['miner', 'far']);
  Object.assign(far, { miners: 1, energyPerTick: 4, carry: 4 });
  assert.equal(next().role, 'upgrader');
});

test('while little is mined, the first miner and the haulers are as big as the spawn can pay for now', () => {
  const s = (energy, over) => nextCreep(colony({ energy, harvesters: 1, sources: [source(over)] }), 300);
  const first = { miners: 0, energyPerTick: 0, carry: 0 };
  assert.deepEqual([0, 200, 300].map((e) => count(s(e, first).body, WORK)), [1, 1, 2]);
  assert.deepEqual([0, 100, 250, 300].map((e) => count(s(e, { carry: 0 }).body, CARRY)), [1, 1, 2, 3]);
  // With a real income a full spawn is never far away, and few big haulers need less room than many small ones.
  assert.equal(count(s(100, { energyPerTick: 10, carry: 0 }).body, CARRY), 3);
});

test('every body the spawn is asked for fits its capacity', () => {
  const states = [dead(), dead({ harvesters: 1 }), colony({ sources: [source({ carry: 0 })] }), colony({ upgraders: 0 }), colony({ hasSites: true }), colony({ pile: 900 })];
  for (const capacity of [300, 350, 550, 800, 5600]) {
    for (const s of states) {
      const { role, body } = nextCreep(s, capacity);
      assert.ok(body.length > 0 && body.length <= 50 && cost(body) <= capacity, `${role} at ${capacity}`);
    }
  }
});

test('hauling follows the distance and the energy mined', () => {
  assert.equal(economy.carryNeeded(23, 4), 4);
  assert.equal(economy.carryNeeded(23, 10), 10);
  assert.equal(economy.carryNeeded(48, 4), 8);
  const short = colony({ sources: [source({ carry: 3 })] });
  assert.deepEqual(nextCreep(short, 300), { role: 'hauler', source: 'near', body: ['carry', 'move'] });
});

test('upgraders are added only while energy piles up, and never past what is mined', () => {
  assert.equal(nextCreep(colony({ pile: 0 }), 300), null);
  assert.equal(nextCreep(colony({ pile: 500 }), 300).role, 'upgrader');
  assert.equal(nextCreep(colony({ pile: 500, upgraderWork: 8 }), 300), null);
});

test('builders are only made when there is something to build', () => {
  assert.equal(nextCreep(colony({ hasSites: true }), 300).role, 'builder');
  assert.equal(nextCreep(colony({ hasSites: true, builders: 3 }), 300).role, 'builder');
  assert.equal(nextCreep(colony({ hasSites: true, builders: 4 }), 300), null);
});

test('builders for a tower come before the second source, but not before the first one is supplied', () => {
  const s = (over) => colony({ sources: [source(), source({ id: 'far', miners: 0 })], hasSites: true, towerSite: true, ...over });
  assert.equal(nextCreep(s({ builders: 2 }), 300).role, 'builder');
  assert.equal(nextCreep(s({ builders: 3 }), 300).role, 'miner');
  assert.equal(nextCreep(s({ upgraders: 0 }), 300).role, 'builder');
  assert.equal(nextCreep(s({ sources: [source({ carry: 0 }), source()], harvesters: 1 }), 300).role, 'hauler');
  assert.equal(nextCreep(dead({ hasSites: true, towerSite: true }), 300).role, 'harvester');
});

test('while nothing protects the room, two tower builders come before more haulers', () => {
  const s = (over) => colony({ sources: [source({ carry: 2 }), source()], hasSites: true, towerSite: true, unprotected: true, ...over });
  assert.equal(nextCreep(s(), 300).role, 'builder');
  assert.equal(nextCreep(s({ builders: 1 }), 300).role, 'builder');
  assert.equal(nextCreep(s({ builders: 2 }), 300).role, 'hauler');
  // With safe mode, or once a tower stands, the order is the usual one.
  assert.equal(nextCreep(s({ unprotected: false }), 300).role, 'hauler');
  assert.equal(nextCreep(s({ unprotected: undefined }), 300).role, 'hauler');
  assert.equal(nextCreep(s({ towerSite: false }), 300).role, 'hauler');
  // Without a miner and a hauler there is no income yet.
  assert.equal(nextCreep(s({ sources: [source({ miners: 0 }), source({ carry: 0 })] }), 300).role, 'miner');
  assert.equal(nextCreep(s({ sources: [source({ carry: 0 }), source({ miners: 0, energyPerTick: 0 })], harvesters: 1 }), 300).role, 'hauler');
  assert.equal(nextCreep(dead({ hasSites: true, towerSite: true, unprotected: true }), 300).role, 'harvester');
});

test('a source is filled to five WORK by several miners, each sized to what is missing', () => {
  const s = colony({ sources: [source({ missingWork: 3 })] });
  assert.deepEqual(nextCreep(s, 300), { role: 'miner', source: 'near', body: ['work', 'work', 'carry', 'move'] });
  s.sources = [source({ miners: 2, missingWork: 1, energyPerTick: 8, carry: 8 })];
  assert.deepEqual(nextCreep(s, 300), { role: 'miner', source: 'near', body: ['work', 'carry', 'move'] });
  s.sources = [source({ miners: 3, missingWork: 0, energyPerTick: 10, carry: 9 })];
  assert.equal(nextCreep(s, 300), null);
});

test('a source gets no more miners than it has open tiles, and never more than its hauling can keep up with', () => {
  assert.equal(nextCreep(colony({ sources: [source({ missingWork: 3, maxMiners: 1 })] }), 300), null);
  assert.equal(nextCreep(colony({ sources: [source({ missingWork: 3, carry: 3 })] }), 300).role, 'hauler');
  // With one open tile a miner due for replacement still gets its successor.
  assert.equal(nextCreep(colony({ sources: [source({ miners: 0, missingWork: 5, maxMiners: 1 })] }), 300).role, 'miner');
});

test('upgraders never outnumber the places, idle builders not counted, but one upgrader is always made', () => {
  const s = (over) => nextCreep(colony({ pile: 500, places: 3, upgraderWork: 0, ...over }), 300);
  assert.equal(s({ upgraders: 2 }).role, 'upgrader');
  assert.equal(s({ upgraders: 3 }), null);
  assert.equal(s({ upgraders: 2, builders: 4 }).role, 'upgrader');
  assert.equal(s({ upgraders: 0, builders: 3 }).role, 'upgrader');
});

test('the second row is ordered only behind a full first one, and only while enough energy waits', () => {
  const s = (over) => nextCreep(colony({ places: 3, rear: 2, upgraderWork: 0, pile: 2000, remoteIncome: 50, ...over }), 800);
  assert.equal(s({ upgraders: 2, pile: 200 }).role, 'upgrader');
  assert.equal(s({ upgraders: 3 }).role, 'upgrader');
  assert.equal(s({ upgraders: 4 }).role, 'upgrader');
  assert.equal(s({ upgraders: 5 }), null);
  assert.equal(s({ upgraders: 3, pile: 1799 }), null);
  assert.equal(s({ upgraders: 3, upgraderWork: 58 }), null); // no more income than their WORK
  // The income, 8 from home and 50 from the neighbors, has to feed all 7 WORK of it.
  assert.equal(s({ upgraders: 3, upgraderWork: 51 }).role, 'upgrader');
  assert.equal(s({ upgraders: 3, upgraderWork: 52 }), null);
  assert.equal(s({ upgraders: 2, towerSite: true, builders: 3 }), null);
  // With no second row, or no energy waiting, the orders are what they were.
  for (const upgraders of [1, 2, 3, 4]) {
    assert.deepEqual(s({ upgraders, pile: 1700 }), s({ upgraders, pile: 1700, rear: 0 }));
    assert.equal(s({ upgraders, pile: 0 }), null);
  }
});

test('where the neighbors offer little nothing is ordered for a second row, also while a creep still waits there', () => {
  // The survey then counts no second row; one or two upgraders more than places are left over from before.
  for (const upgraders of [3, 4, 5]) {
    assert.equal(nextCreep(colony({ places: 3, rear: 0, upgraders, upgraderWork: 0, pile: 2000, remoteIncome: 50 }), 800), null);
  }
});

test('only an order for the second row is marked as one', () => {
  const s = (upgraders) => nextCreep(colony({ places: 3, rear: 2, upgraders, upgraderWork: 0, pile: 2000, remoteIncome: 50 }), 800);
  assert.deepEqual([s(2).rear, s(3).rear], [undefined, true]);
});

test('nothing for the second row comes before the first miner, hauler and upgrader', () => {
  const s = (over) => nextCreep(colony({ rear: 2, pile: 2000, ...over }), 800).role;
  assert.equal(nextCreep(dead({ rear: 2, pile: 2000, upgraders: 6 }), 800).role, 'harvester');
  assert.equal(s({ upgraders: 6, sources: [source({ miners: 0 })] }), 'miner');
  assert.equal(s({ upgraders: 6, sources: [source({ carry: 3 })] }), 'hauler');
});

test('once a miner that empties the source alone fits, a missing part brings that one', () => {
  const s = colony({ sources: [source({ miners: 2, missingWork: 1 })], energy: 550 });
  assert.equal(count(nextCreep(s, 500).body, WORK), 1);
  assert.equal(count(nextCreep(s, 550).body, WORK), 5);
});

// One small miner and a hauler at the first source, nothing at the second.
const recovering = (over, near = {}) =>
  colony({ sources: [source({ miners: 1, missingWork: 3, carry: 4, ...near }), source({ id: 'far', miners: 0, energyPerTick: 0, carry: 0 })], ...over });

test('while less than 10 per tick is mined, a miner costs no more than what is there or what the spawn reaches by itself', () => {
  for (const [energy, most] of [[0, 300], [200, 300], [300, 300], [500, 500], [5000, 800]]) {
    const next = nextCreep(recovering({ energy }), 800);
    assert.equal(next.role, 'miner');
    assert.ok(cost(next.body) <= most, `${energy}: ${cost(next.body)}`);
    // The source's first miner too.
    const first = nextCreep(recovering({ energy }, { missingWork: 0 }), 800);
    assert.equal(first.role, 'miner');
    assert.ok(cost(first.body) <= most);
  }
});

test('with 10 or more mined per tick, and at a source with one open tile, miners are sized for a full spawn', () => {
  const mined = recovering({ energy: 0 }, { energyPerTick: 10, missingWork: 0, carry: 100 });
  assert.equal(cost(nextCreep(mined, 800).body), 600);
  const tile = colony({ sources: [source(), source({ id: 'far', miners: 0, maxMiners: 1, energyPerTick: 0 })], energy: 300 });
  assert.equal(cost(nextCreep(tile, 800).body), 600);
});

test('sources are filled before builders are ordered', () => {
  const s = (over) => nextCreep(colony({ hasSites: true, ...over }), 300);
  assert.equal(s({ sources: [source({ missingWork: 3 })] }).role, 'miner');
  assert.equal(s({}).role, 'builder');
});

test('builders for a tower are the cheap kind, and others carry more', () => {
  const s = (over) => nextCreep(colony({ hasSites: true, ...over }), 300);
  assert.deepEqual(s({ towerSite: true }).body, ['work', 'carry', 'move']);
  assert.deepEqual(s({}).body, ['work', 'carry', 'carry', 'move', 'move']);
});

test('while a site is open there are at most 4 upgraders, so the builders get the energy', () => {
  const s = (over) => nextCreep(colony({ pile: 500, upgraderWork: 0, hasSites: true, builders: 4, ...over }), 300);
  assert.equal(s({ upgraders: 3 }).role, 'upgrader');
  assert.equal(s({ upgraders: 4 }), null);
  assert.equal(s({ upgraders: 4, hasSites: false }).role, 'upgrader');
});

test('while the tower is a site there are at most 2 upgraders, so it stands before a raid', () => {
  const s = (over) => nextCreep(colony({ pile: 500, upgraderWork: 0, hasSites: true, towerSite: true, builders: 4, ...over }), 300);
  assert.equal(s({ upgraders: 1 }).role, 'upgrader');
  assert.equal(s({ upgraders: 2 }), null);
});

test('while a site is open, remote energy that piles up brings more upgraders than 4', () => {
  const s = (over) => nextCreep(colony({ upgraders: 4, upgraderWork: 4, hasSites: true, builders: 8, ...over }), 300);
  assert.equal(s({ pile: 1000 }), null);
  assert.equal(s({ pile: 999, remoteIncome: 5 }), null);
  assert.equal(s({ pile: 1000, remoteIncome: 5 }).role, 'upgrader');
  assert.equal(s({ pile: 1000, remoteIncome: 5, upgraders: 6 }), null);
});

test('a tower site still limits upgraders to 2 when remote energy piles up', () => {
  const s = (over) => nextCreep(colony({ pile: 1000, remoteIncome: 5, upgraderWork: 4, hasSites: true, towerSite: true, builders: 8, ...over }), 300);
  assert.equal(s({ upgraders: 1 }).role, 'upgrader');
  assert.equal(s({ upgraders: 2 }), null);
});

// Two filled sources. A source 20 tiles away needs 9 CARRY, 23 tiles away 10, 18 tiles away 8 and 40 tiles away 17.
const short = (over, carry = 8, distance = 20) =>
  colony({ sources: [source({ distance, energyPerTick: 10, carry }), source({ id: 'far', energyPerTick: 10, carry: 9 })], ...over });
const ordered = (next) => [next.role, next.source, count(next.body, CARRY), count(next.body, MOVE)];

test('once the income runs and capacity is big enough, the need is split evenly over as few haulers as can be paid for', () => {
  assert.deepEqual(ordered(nextCreep(short({}, 0, 23), 800)), ['hauler', 'near', 5, 5]);
  assert.deepEqual(ordered(nextCreep(short({}, 0, 18), 800)), ['hauler', 'near', 8, 8]);
  assert.deepEqual(ordered(nextCreep(short({}, 0, 40), 800)), ['hauler', 'near', 6, 6]);
  assert.deepEqual(ordered(nextCreep(short({}, 0, 23), 1300)), ['hauler', 'near', 10, 10]);
});

test('a small shortage orders a hauler of the full even size', () => {
  assert.deepEqual(ordered(nextCreep(short(), 800)), ['hauler', 'near', 5, 5]);
  assert.deepEqual(ordered(nextCreep(short({}, 9, 23), 800)), ['hauler', 'near', 5, 5]);
});

test('the need is split evenly from 650 capacity on: just below it, a hauler has only the missing CARRY', () => {
  // 9 CARRY are needed and 8 are there; a full spawn of 649 or 650 pays for 6.
  assert.equal(count(nextCreep(short(), 649).body, CARRY), 1);
  assert.equal(count(nextCreep(short(), 650).body, CARRY), 5);
  assert.equal(count(nextCreep(short(), 800).body, CARRY), 5);
});

test('during the opening a hauler has only the missing CARRY', () => {
  const opening = colony({ energy: 800, sources: [source({ carry: 3 })] });
  assert.equal(count(nextCreep(opening, 800).body, CARRY), 1);
});

test('no hauler is ordered once the need is covered', () => {
  assert.equal(nextCreep(short({}, 9), 800), null);
});

test('a source whose only hauler died gets a new one, fed by the other source', () => {
  assert.deepEqual(ordered(nextCreep(short({}, 0), 800)), ['hauler', 'near', 5, 5]);
  // With no other hauler left to fill the spawn, the harvester comes first.
  assert.equal(nextCreep(colony({ sources: [source({ energyPerTick: 10, carry: 0 })] }), 800).role, 'harvester');
});

test('with remote income and 1000 waiting at the controller, up to 8 builders are ordered', () => {
  const s = (over) => nextCreep(colony({ hasSites: true, builders: 4, upgraders: 6, pile: 1000, remoteIncome: 5, ...over }), 300);
  assert.equal(s({}).role, 'builder');
  assert.equal(s({ builders: 7 }).role, 'builder');
  assert.equal(s({ builders: 8 }), null);
  assert.equal(s({ pile: 999 }), null);
  assert.equal(s({ remoteIncome: 0 }), null);
  assert.equal(s({ hasSites: false }), null);
  // Also when the site is the tower.
  assert.equal(s({ towerSite: true }).role, 'builder');
  assert.equal(s({ towerSite: true, pile: 999 }), null);
});

test('plenty of waiting energy and remote income do not stop a restart from zero creeps', () => {
  const next = nextCreep(dead({ energy: 200, pile: 1000, remoteIncome: 5, hasSites: true }), 300);
  assert.deepEqual(next, { role: 'harvester', body: [WORK, CARRY, MOVE] });
});


// run() with a spawn of 800 capacity, and what the second room and the neighbors want. `colony` is what survey() sees.
function spawned(t, seen, { away = null, settling = null, affordable = true, safeMode = 20000, find = null } = {}) {
  globalThis.Game = { time: 1, rooms: {}, creeps: {}, cpu: { bucket: 10000, limit: 20 } };
  const calls = [];
  const spawn = {
    spawning: null,
    spawnCreep: (body, name, { memory }) => (calls.push(memory), affordable ? 0 : -6),
  };
  t.mock.method(survey, 'survey', () => seen);
  t.mock.method(remote, 'survey', () => ({ sources: [{ income: 50 }] }));
  t.mock.method(remote, 'ordered', () => {});
  t.mock.method(settle, 'ordered', () => {});
  const asked = t.mock.method(remote, 'nextCreep', () => away);
  t.mock.method(settle, 'nextCreep', () => settling);
  run({ name: 'HOME', controller: { level: 4, safeMode }, energyCapacityAvailable: 800, find: find || (() => [spawn]) });
  assert.ok(asked.mock.callCount() <= 1, 'the neighbors are asked at most once');
  return calls;
}

const rear = () => colony({ places: 3, rear: 2, upgraders: 3, upgraderWork: 0, pile: 2000 });
const reserver = { role: 'reserver', body: ['claim', 'move'], room: 'EAST' };
const crew = { role: 'miner', body: ['work', 'carry', 'move'], room: 'NORTH', settles: 'NORTH', as: 'miner' };

test('an upgrader for the second row waits for the neighbors and the second room', (t) => {
  assert.deepEqual(spawned(t, rear(), { away: reserver }).map((m) => [m.role, m.room]), [['reserver', 'EAST']]);
  t.mock.restoreAll();
  assert.deepEqual(spawned(t, rear(), { settling: crew }).map((m) => [m.role, m.settles]), [['miner', 'NORTH']]);
  t.mock.restoreAll();
  assert.deepEqual(spawned(t, rear()), [{ role: 'upgrader', working: false }]);
});

test('a creep for the neighbors the spawn cannot pay for yet holds up the second row, not the first', (t) => {
  const tried = spawned(t, rear(), { away: reserver, affordable: false });
  assert.deepEqual(tried.map((m) => m.role), ['reserver']);
  t.mock.restoreAll();
  const first = colony({ places: 3, rear: 2, upgraders: 2, upgraderWork: 0, pile: 2000 });
  assert.deepEqual(spawned(t, first, { away: reserver, settling: crew }).map((m) => m.role), ['upgrader']);
});

test('with no creeps, or no miner or hauler, home comes first whatever the other rooms want', (t) => {
  const wanted = { away: reserver, settling: crew };
  for (const [seen, role] of [
    [dead({ rear: 2, pile: 2000 }), 'harvester'],
    [colony({ rear: 2, pile: 2000, upgraders: 6, sources: [source({ miners: 0 })] }), 'miner'],
    [colony({ rear: 2, pile: 2000, upgraders: 6, sources: [source({ carry: 3 })] }), 'hauler'],
  ]) {
    assert.deepEqual(spawned(t, seen, wanted).map((m) => [m.role, m.room]), [[role, undefined]]);
    t.mock.restoreAll();
  }
});

test('of two free spawns one gets the order of the tick, and the survey measures from the main one', (t) => {
  const orders = [];
  const spawn = (id, x, spawning) => ({ id, pos: { x, y: 1 }, spawning, spawnCreep: (body, name) => (orders.push([id, name]), 0) });
  globalThis.CONTROLLER_STRUCTURES = { spawn: { 7: 2 } };
  globalThis.STRUCTURE_SPAWN = 'spawn';
  const spawns = [spawn('b', 2, null), spawn('a', 1, null)];
  const room = { name: 'R', controller: { level: 7 }, energyCapacityAvailable: 550, find: () => spawns };
  Memory.homes = { R: { at: { x: 1, y: 1 } } };
  t.mock.method(remote, 'orderingSpawns', () => [spawns[1], spawns[0]]); // the main one first
  const measured = [];
  t.mock.method(survey, 'survey', (r, from) => (measured.push(from.id), dead()));
  t.mock.method(remote, 'survey', () => ({ sources: [] }));
  run(room);
  assert.deepEqual(orders.map(([id]) => id), ['a']);
  spawns[1].spawning = {};
  run(room);
  assert.deepEqual(orders.map(([id]) => id), ['a', 'b']);
  assert.deepEqual(measured, ['a', 'a']);
});

const hauler = { role: 'remoteHauler', body: ['carry', 'move'], room: 'EAST', source: 's', home: 'OTHER' };

test('a spawn with nothing to order builds a hauler for another home, which the creep belongs to', (t) => {
  const asked = t.mock.method(remote, 'help', () => hauler);
  const idle = colony({ places: 1, upgraders: 1, upgraderWork: 10 });
  assert.deepEqual(spawned(t, idle), [{ role: 'remoteHauler', working: false, source: 's', home: 'OTHER', room: 'EAST' }]);
  assert.equal(asked.mock.callCount(), 1);
});

test('nothing is built for another home while the spawn wants something, also what it cannot pay for yet', (t) => {
  const asked = t.mock.method(remote, 'help', () => hauler);
  const idle = colony({ places: 1, upgraders: 1, upgraderWork: 10 });
  assert.deepEqual(spawned(t, idle, { away: reserver, affordable: false }).map((m) => m.role), ['reserver']);
  t.mock.restoreAll();
  t.mock.method(remote, 'help', () => hauler);
  assert.deepEqual(spawned(t, colony({ upgraders: 0 }), { affordable: false }).map((m) => m.role), ['upgrader']);
  assert.equal(asked.mock.callCount(), 0);
});

test('no order when the spawns that may order are busy, also with a free one beside them', (t) => {
  const spawnCreep = () => assert.fail('ordered');
  t.mock.method(remote, 'orderingSpawns', () => [{ spawning: {}, spawnCreep }]);
  t.mock.method(remote, 'survey', () => assert.fail('surveyed'));
  run({ name: 'R', controller: { level: 7 }, find: () => [] });
});

test('ordering a harvester above level 1 marks the room as unfed, and nothing else does', (t) => {
  t.mock.method(remote, 'orderingSpawns', () => [{ spawning: null, spawnCreep: () => 0 }]);
  t.mock.method(remote, 'survey', () => ({ sources: [] }));
  t.mock.method(remote, 'nextCreep', () => null);
  t.mock.method(settle, 'nextCreep', () => null);
  t.mock.method(economy, 'mainSpawn', () => null);
  let found = dead();
  t.mock.method(survey, 'survey', () => found);
  const order = (level) => {
    Memory.homes = {};
    run({ name: 'R', controller: { level }, energyAvailable: 300, energyCapacityAvailable: 800, find: () => [] });
    return Boolean(Memory.homes.R && Memory.homes.R.unfed);
  };
  assert.equal(order(2), true);
  assert.equal(order(1), false);
  found = colony({ upgraders: 0 });
  assert.equal(order(6), false);
});

test('run() orders the early builders only without safe mode and while no tower stands', (t) => {
  const seen = () => colony({ sources: [source({ carry: 2 }), source()], hasSites: true, towerSite: true });
  const roles = (options) => {
    t.mock.method(situation, 'danger', () => ({ defense: options.defense }));
    const calls = spawned(t, seen(), options);
    t.mock.restoreAll();
    return calls.map((m) => m.role);
  };
  assert.deepEqual(roles({ safeMode: 0, defense: 'building' }), ['builder']);
  assert.deepEqual(roles({ safeMode: 100, defense: 'building' }), ['hauler']);
  for (const defense of ['ready', 'empty', 'none']) assert.deepEqual(roles({ safeMode: 0, defense }), ['hauler']);
});

test('run() keeps the usual order when the situation cannot be read', (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(situation, 'danger', () => {
    throw new Error('no facts');
  });
  const seen = colony({ sources: [source({ carry: 2 }), source()], hasSites: true, towerSite: true });
  assert.deepEqual(spawned(t, seen, { safeMode: 0 }).map((m) => m.role), ['hauler']);
});

// Whether run() orders an upgrader for a home that mines 8, has 50 from the neighbors and 20 from carriers (#241).
function ordersUpgrader(t, upgraderWork, upkeep) {
  t.mock.method(carrier, 'income', () => 20);
  const seen = colony({ places: 6, upgraders: 1, upgraderWork, pile: 1000, upkeep, level: 5 });
  const roles = spawned(t, seen).map((m) => m.role);
  t.mock.restoreAll();
  return roles.includes('upgrader');
}

test('run() counts what carriers bring as income, and as paid for', (t) => {
  // 78 come in, the creeps cost 30.
  assert.deepEqual([ordersUpgrader(t, 47, 30), ordersUpgrader(t, 48, 30)], [true, false]);
  // Creeps that cost more than is mined still leave the 20 that are brought.
  assert.deepEqual([ordersUpgrader(t, 19, 1000), ordersUpgrader(t, 20, 1000)], [true, false]);
});

// A miner as ordered for a reserved source at 800 capacity.
const spare = () => ['work', 'work', 'work', 'work', 'work', 'carry', 'carry', 'carry', 'carry', 'carry', 'move', 'move'];
const fitted = (role, body, energy) => {
  return fit({ role, body }, energy);
};

test('an order short of a little comes smaller, only as much as it can be paid at once', () => {
  const miner = spare();
  assert.equal(cost(miner), 850);
  const next = fit({ role: 'remoteMiner', body: miner, source: 's', room: 'W1N1', rear: true }, 800);
  assert.equal(cost(next.body), 800);
  assert.equal(count(next.body, 'work'), 5);
  assert.deepEqual([next.source, next.room, next.rear, count(next.body, 'carry')], ['s', 'W1N1', true, 4]);
  assert.deepEqual(miner, spare()); // the order's body is not written to
  assert.equal(count(fitted('upgrader', ['work', 'work', 'work', 'carry', 'move'], 320).body, 'work'), 2);
  const hauler = fitted('remoteHauler', ['carry', 'carry', 'carry', 'move', 'move', 'move'], 250).body;
  assert.deepEqual([count(hauler, 'carry'), count(hauler, 'move')], [2, 2]);
});

test('an order that can be paid, is short of more than the limit or cannot be cut enough comes back as it is', () => {
  for (const [role, body, energy] of [
    ['remoteMiner', spare(), 850],
    ['remoteMiner', spare(), 749], // more than 100 short
    ['remoteMiner', ['work', 'carry', 'move'], 150], // never below one part of a kind
    ['remoteMiner', ['work', 'work', 'carry', 'carry', 'move'], 250], // one CARRY is not enough: not half cut
    ['remoteHauler', ['carry', 'move'], 50],
  ]) {
    const order = { role, body };
    assert.equal(fit(order, energy), order, `${role} at ${energy}`);
    assert.equal(order.body, body);
  }
});

test('the miner of 6 WORK comes with 5 when the home is a little short, never with fewer', () => {
  const big = (carry) => [...Array(6).fill('work'), ...Array(carry).fill('carry'), ...Array(3).fill('move')];
  for (const energy of [790, 750, 700]) {
    const { body } = fitted('remoteMiner', big(1), energy);
    assert.ok(cost(body) <= energy, `at ${energy}`);
    assert.deepEqual([count(body, 'work'), count(body, 'carry')], [5, 1], `at ${energy}`);
  }
  // Spare CARRY goes first.
  const spareFirst = fitted('remoteMiner', big(3), 850).body;
  assert.deepEqual([count(spareFirst, 'work'), count(spareFirst, 'carry')], [6, 2]);
  const both = fitted('remoteMiner', big(2), 750).body;
  assert.deepEqual([count(both, 'work'), count(both, 'carry')], [5, 1]);
  assert.equal(count(fitted('remoteMiner', big(0), 700).body, 'work'), 5);
  const order = { role: 'remoteMiner', body: big(0) };
  assert.equal(fit(order, 649), order); // 4 WORK would be needed
});

test('the miner of 5 WORK and 3 CARRY gives up a CARRY where the home has 750 of 800', () => {
  const body = [...Array(5).fill('work'), ...Array(3).fill('carry'), ...Array(3).fill('move')];
  const next = fitted('remoteMiner', body, 750).body;
  assert.deepEqual([count(next, 'work'), count(next, 'carry'), count(next, 'move')], [5, 2, 3]);
});

// The last hauler of a source died, and its successor for a full spawn waited 170 ticks at 750 of 800 with every remote
// order behind it (#292).
test('a home hauler, also the first of its source, is cut by a pair, and the CARRY it lacks brings no second one', () => {
  const pairs = (n) => [...Array(n).fill('carry'), ...Array(n).fill('move')];
  assert.deepEqual(fitted('hauler', pairs(8), 750).body, pairs(7));
  const seen = (carry) => colony({ sources: [source({ carry, energyPerTick: 10 })] });
  const need = economy.carryNeeded(source({}).distance, 10);
  assert.equal(nextCreep({ ...seen(need - 1), several: true }, 800)?.role === 'hauler', false);
  assert.equal(nextCreep(seen(need - 1), 800).role, 'hauler'); // with one room it does
  assert.equal(nextCreep({ ...seen(need - 2), several: true }, 800).role, 'hauler');
});

test('a source that no hauler serves gets one with several rooms too, also if it needs a single CARRY', () => {
  const unserved = source({ distance: 1, carry: 0, energyPerTick: 2 });
  assert.equal(economy.carryNeeded(unserved.distance, unserved.energyPerTick), 1);
  // Another source brings energy in, so that no harvester is ordered instead.
  const seen = colony({ sources: [unserved, source({ id: 'far', energyPerTick: 10, carry: 25 })] });
  const next = nextCreep({ ...seen, several: true }, 800);
  assert.deepEqual([next?.role, next?.source], ['hauler', 'near']);
});

test('the first miner and the harvester are never cut, and neither is a reserver', () => {
  for (const role of ['miner', 'harvester', 'builder', 'reserver', 'fighter']) {
    const order = { role, body: ['work', 'work', 'carry', 'carry', 'move', 'move'] };
    assert.equal(fitted(role, order.body, 350).body, order.body, role);
  }
});

test('run() orders the smaller creep at once with several rooms of ours, and waits with one', (t) => {
  const bodies = [];
  const spawn = { spawning: null, spawnCreep: (body) => (bodies.push(body), OK) };
  t.mock.method(remote, 'orderingSpawns', () => [spawn]);
  t.mock.method(remote, 'survey', () => ({ sources: [] }));
  t.mock.method(remote, 'ordered', () => {});
  t.mock.method(remote, 'nextCreep', () => ({ role: 'remoteMiner', body: spare(), source: 's', room: 'W1N1' }));
  t.mock.method(settle, 'nextCreep', () => null);
  t.mock.method(survey, 'survey', () => colony({ pile: 0 }));
  t.mock.method(economy, 'mainSpawn', () => spawn);
  const room = { name: 'R', controller: { level: 4, safeMode: 100, my: true }, energyAvailable: 800, energyCapacityAvailable: 800, find: () => [spawn] };
  const rooms = Game.rooms;
  t.after(() => (Game.rooms = rooms));
  Game.rooms = { R: room };
  run(room);
  assert.deepEqual(bodies.map(cost), [850]); // the order as it is, which the spawn refuses in the game
  Game.rooms = { R: room, S: { name: 'S', controller: { my: true } } };
  run(room);
  assert.deepEqual(bodies.map(cost), [850, 800]);
});

test('run() leaves a missing CARRY of a home hauler unserved only with several rooms of ours', (t) => {
  const need = economy.carryNeeded(source({}).distance, 10);
  const seen = colony({ sources: [source({ carry: need - 1, energyPerTick: 10 })] });
  const roles = [];
  const spawn = { spawning: null, spawnCreep: (body, name, { memory }) => (roles.push(memory.role), OK) };
  t.mock.method(remote, 'orderingSpawns', () => [spawn]);
  t.mock.method(remote, 'survey', () => ({ sources: [] }));
  t.mock.method(remote, 'nextCreep', () => null);
  t.mock.method(remote, 'help', () => null);
  t.mock.method(settle, 'nextCreep', () => null);
  t.mock.method(survey, 'survey', () => seen);
  t.mock.method(economy, 'mainSpawn', () => spawn);
  const room = { name: 'R', controller: { level: 4, safeMode: 100, my: true }, energyAvailable: 800, energyCapacityAvailable: 800, find: () => [spawn] };
  const rooms = Game.rooms;
  t.after(() => (Game.rooms = rooms));
  Game.rooms = { R: room };
  run(room);
  assert.deepEqual(roles, ['hauler']);
  Game.rooms = { R: room, S: { name: 'S', controller: { my: true } } };
  run(room);
  assert.deepEqual(roles, ['hauler']); // nothing more
});

test('the explorer comes after the second room and before the neighbors, never before home', (t) => {
  const explorer = require('role.explorer');
  const order = { role: 'explorer', body: ['move'] };
  const ask = (seen, opts) => {
    t.mock.restoreAll();
    t.mock.method(explorer, 'next', () => order);
    return spawned(t, seen, opts).map((m) => m.role);
  };
  assert.deepEqual(ask(rear(), { away: reserver }), ['explorer']);
  assert.deepEqual(ask(rear(), { settling: crew }), ['miner']);
  // No creeps and 200 energy.
  assert.deepEqual(ask(dead({ energy: 200 })), ['harvester']);
});

// What the neighbors are asked for by a home of a colony with as many rooms as its CPU can feed, or with fewer.
function wanted(t, { crowded = true, spends = false, bucket = 10000, creeps = 60 } = {}) {
  globalThis.Game = { time: 1, rooms: {}, creeps: Object.fromEntries(Array.from({ length: creeps }, (_, i) => [i, {}])), cpu: { bucket, limit: 20 } };
  t.mock.method(remote, 'crowded', () => crowded);
  t.mock.method(situation, 'spends', () => spends);
  const sources = [
    { id: 'new', room: 'N', miners: 0, due: false, carry: 0 },
    { id: 'kept', room: 'K', miners: 1, due: false, carry: 0 },
    { id: 'due', room: 'D', miners: 0, due: true, carry: 8 },
  ];
  const reservations = [{ room: 'N' }, { room: 'K' }, { room: 'D' }, { room: 'G', given: true }];
  const left = braked({ sources, reservations, fights: ['f'] });
  t.mock.restoreAll();
  assert.deepEqual(left.fights, ['f']);
  return [left.sources.map((s) => s.id), left.reservations.map((r) => r.room)];
}

test('with as many rooms as the CPU can feed, a new crew for a neighbor waits for CPU to spare, and what is at work is kept up', (t) => {
  const all = [['new', 'kept', 'due'], ['N', 'K', 'D', 'G']];
  assert.deepEqual(wanted(t, { crowded: false, bucket: 100 }), all);
  assert.deepEqual(wanted(t, { spends: true }), all);
  assert.deepEqual(wanted(t), [['kept', 'due'], ['K', 'D', 'G']]);
});

test('below a bucket of 7,000, or with more creeps than the CPU feeds, no miner of a neighbor is replaced, nor its haulers and reserver', (t) => {
  const kept = [['kept'], ['K', 'G']];
  assert.deepEqual(wanted(t, { bucket: 6999 }), kept);
  assert.deepEqual(wanted(t, { creeps: 72 }), kept); // at 0.28 CPU each, 71 fit into 20
  assert.deepEqual(wanted(t, { bucket: 7000, creeps: 71 }), [['kept', 'due'], ['K', 'D', 'G']]);
});

test('the brake on the neighbors holds up no creep of the home itself and no settler', (t) => {
  t.mock.method(remote, 'crowded', () => true);
  t.mock.method(situation, 'spends', () => false);
  assert.deepEqual(spawned(t, dead()).map((m) => m.role), ['harvester']);
  assert.deepEqual(spawned(t, colony({ sources: [source({ miners: 0 })] })).map((m) => m.role), ['miner']);
  assert.deepEqual(spawned(t, colony({ sources: [source({ carry: 3 })] })).map((m) => m.role), ['hauler']);
  assert.deepEqual(spawned(t, colony({ upgraders: 0 })).map((m) => m.role), ['upgrader']);
  assert.deepEqual(spawned(t, rear(), { settling: crew }).map((m) => m.settles), ['NORTH']);
});

test('run() asks the neighbors through the brake: crowded and short of CPU, a source without a crew is not ordered', (t) => {
  globalThis.Game = { time: 1, rooms: {}, creeps: {}, cpu: { bucket: 10000, limit: 20 } };
  const calls = [];
  const spawn = { spawning: null, spawnCreep: (body, name, { memory }) => (calls.push(memory), 0) };
  t.mock.method(remote, 'crowded', () => true);
  t.mock.method(situation, 'spends', () => false);
  t.mock.method(survey, 'survey', () => colony({ upgraders: 3, upgraderWork: 15 }));
  t.mock.method(remote, 'survey', () => ({ sources: [{ id: 'new', room: 'N', miners: 0, due: false, income: 50 }], reservations: [] }));
  t.mock.method(remote, 'ordered', () => {});
  t.mock.method(settle, 'nextCreep', () => null);
  t.mock.method(remote, 'nextCreep', (abroad) => (abroad.sources.length ? { role: 'remoteMiner', body: ['work', 'move'], room: 'N' } : null));
  run({ name: 'HOME', controller: { level: 4, safeMode: 20000 }, energyAvailable: 800, energyCapacityAvailable: 800, find: () => [spawn] });
  assert.deepEqual(calls.filter((m) => m.room === 'N'), []);
});

test('with 26 extensions standing, no creeps and 200 energy, the first order costs 200 at most', () => {
  const next = nextCreep(dead({ energy: 200 }), 1600);
  assert.equal(next.role, 'harvester');
  assert.ok(cost(next.body) <= 200);
});

test('what the brake alone holds back is reported, without what nextCreep() skips anyway', (t) => {
  globalThis.Game = { time: 1, rooms: {}, creeps: {}, cpu: { bucket: 10000, limit: 20 } };
  const reports = [];
  const spawn = { spawning: null, spawnCreep: () => OK };
  const idle = { id: 'new', room: 'N', miners: 0, due: false, income: 50, rate: 10 };
  const ask = (order, { sources = [idle], spends = false, ...abroadMore } = {}) => {
    t.mock.restoreAll();
    reports.length = 0;
    t.mock.method(remote, 'crowded', () => true);
    t.mock.method(remote, 'cramped', () => false);
    t.mock.method(remote, 'rests', (home, energy) => reports.push([home, energy]));
    t.mock.method(situation, 'spends', () => spends);
    t.mock.method(survey, 'survey', () => colony({ upgraders: 3, upgraderWork: 15 }));
    t.mock.method(remote, 'survey', () => ({ sources, reservations: [], ...abroadMore }));
    t.mock.method(remote, 'ordered', () => {});
    t.mock.method(remote, 'help', () => null);
    t.mock.method(remote, 'nextRing', () => null);
    t.mock.method(settle, 'nextCreep', () => null);
    t.mock.method(remote, 'nextCreep', (abroad) => (abroad.sources.includes(idle) ? order : null));
    run({ name: 'HOME', controller: { level: 4, safeMode: 20000 }, energyAvailable: 800, energyCapacityAvailable: 800, find: () => [spawn] });
    return reports;
  };
  const miner = { role: 'remoteMiner', body: ['work', 'move'], room: 'N', source: 'new' };
  assert.deepEqual(ask(miner), [['HOME', 10]]);
  const second = { ...idle, id: 'second', rate: 5 };
  const behind = { ...idle, id: 'behind', room: 'F' };
  const far = new Set(['F']);
  assert.deepEqual(ask(miner, { sources: [idle, second, behind], far, further: false }), [['HOME', 15]]);
  assert.deepEqual(ask(miner, { sources: [idle, second, behind], far, further: true }), [['HOME', 25]]);
  assert.deepEqual(ask(null), [['HOME', 0]]); // behind the neighbors, where nothing is ordered now
  assert.deepEqual(ask(miner, { spends: true }), [['HOME', 0]]);
  assert.deepEqual(ask(miner, { sources: [{ ...idle, id: 'kept', miners: 1 }] }), [['HOME', 0]]);
  assert.deepEqual(ask({ role: 'remoteHauler', body: ['carry', 'move'], room: 'K', source: 'kept' }), []); // can't tell
});
