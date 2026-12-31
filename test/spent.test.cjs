const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const C = require('@screeps/common/lib/constants');
const spentOf = require('../sim/spent.cjs');
const { table } = require('../tools/lab.cjs');

const { EVENT, createSpending, spendingResult, keeperResult } = spentOf;
const spawn = (energy, room = 'W0N1', user = 'me') => ({ _id: `p${room}`, type: 'spawn', room, x: 25, y: 25, user, store: { energy } });
const creep = (name, parts, more = {}) => ({ _id: name, type: 'creep', name, room: 'W0N1', x: 11, y: 25, user: 'me', store: { energy: 0 }, body: parts.map((type) => ({ type })), ...more });
const event = (type, objectId, data) => ({ event: type, objectId, data });
const WORKER = ['work', 'carry', 'move']; // 200 energy

test('the constants of spent match the engine', () => {
  for (const name of ['SPAWN_RENEW_RATIO', 'CREEP_SPAWN_TIME', 'CREEP_LIFE_TIME', 'LINK_LOSS_RATIO', 'TOWER_ENERGY_COST']) {
    assert.equal(spentOf[name], C[name], name);
  }
});

test('spent has a creep ordered, one renewed, nothing from a full spawn and a repair', () => {
  const old = creep('hauler-1', WORKER, { ageTime: 1000 });
  const spending = createSpending([spawn(300), old], { running: true, user: 'me' });
  // A full spawn of 300 makes nothing.
  spending.tick([spawn(300), old], []);
  assert.equal(spending.totals.free, 0);
  // A creep of 200 is ordered, and the spawn makes 1.
  const ordered = creep('upgrader-2', WORKER, { spawning: true });
  spending.tick([spawn(101), old, ordered], []);
  assert.deepEqual([spending.totals.bodies, spending.totals.free], [200, 1]);
  // Renewed once: 600 / 3 parts more ticks, for ceil(1.2 * 200 / 3 / 3) = 27. A tower repairs for 10.
  spending.tick([spawn(75), { ...old, ageTime: 1200 }, ordered], [event(EVENT.repair, 'tower', { energySpent: 10, amount: 800 })]);
  assert.deepEqual(spending.roles, { upgrader: 200, hauler: 27 });
  assert.deepEqual(spending.used(), { controller: 0, creeps: 227 - 2, built: 0, repaired: 10, decayed: 0, stored: -225 });
  assert.deepEqual(spendingResult(spending, 3).roleCost, { upgrader: 66.67, hauler: 9 });
});

test('the free energy is counted per room, and only our creeps cost anything', () => {
  const invader = creep('invader-1', ['attack', 'move'], { user: '2' });
  const spending = createSpending([spawn(300), spawn(100, 'W0N2')], { running: true, user: 'me' });
  // Two rooms together hold more than 300, but the second is under it.
  spending.tick([spawn(300), spawn(101, 'W0N2'), invader, { _id: 't', type: 'tombstone', room: 'W0N1', user: '2', creepBody: ['work'], creepTicksToLive: 1500, store: {} }], [
    event(EVENT.upgrade, 'invader-1', { energySpent: 5 }),
  ]);
  assert.deepEqual([spending.totals.free, spending.totals.bodies, spending.totals.recovered, spending.totals.controller], [1, 0, 0, 0]);
});

test('upgraderUse counts a boosted upgrader by its energy, not its points, and no spawning one', () => {
  const upgrader = creep('upgrader-1', ['work', 'work', 'work', 'work', 'carry', 'move']);
  const spawning = creep('upgrader-2', ['work', 'work'], { spawning: true });
  const spending = createSpending([upgrader], { running: true, user: 'me' });
  spending.tick([upgrader, spawning], [event(EVENT.upgrade, 'upgrader-1', { amount: 6, energySpent: 3 })]);
  spending.tick([upgrader, spawning], []);
  assert.equal(spendingResult(spending, 2).upgraderUse, 0.375); // 3 of 2 ticks * 4 WORK
  assert.equal(spendingResult(createSpending([]), 1).upgraderUse, undefined);
});

test('the parts of decayed are by where the pile lay, each pile in the first that fits, and add up to it', () => {
  const controller = (room, user) => ({ _id: `c${room}`, type: 'controller', room, x: 30, y: 30, ...(user && { user }) });
  const source = (room) => ({ _id: `s${room}`, type: 'source', room, x: 10, y: 10 });
  const drop = (_id, room, x, y, energy) => ({ _id, type: 'energy', resourceType: 'energy', room, x, y, energy });
  // W0N1 and W0N2 are ours, W0N3 is only reserved by us, W0N4 is another player's.
  const rooms = [
    controller('W0N1', 'me'), controller('W0N2', 'me'), { ...controller('W0N3'), reservation: { user: 'me', endTime: 9 } }, controller('W0N4', 'them'),
    source('W0N1'), source('W0N3'), source('W0N4'),
  ];
  // Each pile loses a different power of two, so the sums say which went where.
  const piles = [
    drop('a', 'W0N1', 33, 27, 999), // 3 from the controller of a home
    drop('b', 'W0N2', 30, 33, 1998), // of the second home too
    drop('c', 'W0N1', 34, 30, 3996), // 4 away
    drop('d', 'W0N1', 11, 11, 7992), // at a source of ours, so ours
    drop('e', 'W0N3', 12, 8, 15984), // 2 from a source abroad
    drop('f', 'W0N4', 10, 12, 31968), // in another player's room
    drop('g', 'W0N3', 13, 10, 63936), // 3 from the source
    drop('h', 'W0N3', 30, 30, 127872), // at a controller that isn't ours
  ];
  const spending = createSpending([...rooms, ...piles], { running: true, user: 'me' });
  spending.tick([...rooms, ...piles], []);
  assert.deepEqual(spending.decayedAt, { spot: 1 + 2, owned: 4 + 8, abroad: 16 + 32, elsewhere: 64 + 128 });
  assert.equal(Object.values(spending.decayedAt).reduce((a, b) => a + b, 0), spending.used().decayed);
  assert.deepEqual(spendingResult(spending, 2).decayedAt, { spot: 1.5, owned: 6, abroad: 24, elsewhere: 96 });
  // The reservation lapses: the pile stays where it was. The room is claimed: now its piles are ours.
  const lapsed = rooms.map((o) => (o._id === 'cW0N3' ? controller('W0N3') : o));
  spending.tick([...lapsed, piles[4]], []);
  assert.equal(spending.decayedAt.abroad, 48 + 16);
  spending.tick([...lapsed.filter((o) => o._id !== 'cW0N3'), controller('W0N3', 'me'), piles[7]], []);
  assert.equal(spending.decayedAt.spot, 3 + 128);
});

test('the lab table has the energy that decayed abroad, and - for a main from before it', () => {
  const lab = { ticks: 1000, maps: [{ map: 1, main: 10, variant: 10, pass: true }], main: 10, average: 10, change: 0, healthy: true, better: false };
  const row = { name: 'new', state: 'done', lab, numbers: [{ map: '1', main: {}, variant: { decayAbroad: 3.25 } }] };
  const lines = table([row]).split('\n');
  assert.match(lines[0], /decayed abroad\/tick$/);
  assert.match(lines[1], /3\.25 \(-\)$/);
});

test('the lab table shows - for a result from before the creeps cost and upgraderUse', () => {
  const lab = { ticks: 1000, maps: [{ map: 1, main: 10, variant: 10, pass: true }], main: 10, average: 10, change: 0, healthy: true, better: false };
  const row = (name, more) => ({ name, state: 'done', lab, numbers: [{ map: '1', main: { ...more }, variant: { ...more } }] });
  const lines = table([row('new', { creepCost: 33.5, upgraderUse: 0.6 }), row('old', { actionsPerTick: 1 })]).split('\n');
  assert.match(lines[0], /creep cost\/tick +upgrader use$/);
  assert.match(lines[1], /^new .*33\.5 \(33\.5\) +0\.6 \(0\.6\)$/);
  assert.match(lines[2], /^old .* - +-$/);
});

test('inspect refuses what run refuses with --from', () => {
  const run = (script, args) => spawnSync(process.execPath, [path.join(__dirname, '..', 'sim', script), '10', ...args], { encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: '' } });
  for (const [args, why] of [
    [['--from', 'live'], '--from needs --map'],
    [['--from', 'live', '--map', '1', '--level', '4'], '--from cannot be combined with level'],
    [['--from', 'live', '--map', '1', '--gcl', '1'], '--gcl'],
    [['--from', 'grown', '--map', '1', '--beyond'], '--beyond cannot be combined with --from grown'],
    [['--from', 'nowhere', '--map', '1'], 'the start must be one of'],
    [['--beyond', '--map', '1'], '--beyond needs --from'],
  ]) {
    for (const script of ['run.cjs', 'inspect.cjs']) {
      const { status, stderr, stdout } = run(script, args);
      assert.equal(status, 2, `${script} ${args.join(' ')}: ${stderr}${stdout}`);
      assert.ok(`${stderr}${stdout}`.includes(why), `${script} ${args.join(' ')}: ${stderr}${stdout}`);
    }
  }
});

test('the keeper room costs the bodies and renewals of the creeps that work there, and what decays there', () => {
  const at = (name, parts, room, more) => creep(name, parts, { room, ...more });
  const old = at('crew-1', WORKER, 'W2N1', { ageTime: 1000 });
  const pile = (_id, room, energy) => ({ _id, type: 'energy', resourceType: 'energy', room, x: 5, y: 5, energy });
  const spending = createSpending([spawn(300), old], { running: true, user: 'me' });
  const memory = { 'crew-1': { room: 'W2N1' }, 'miner-2': { room: 'W2N1' }, 'hauler-3': { room: 'W2N1' }, 'miner-4': { room: 'W1N1' } };
  // A miner and a hauler ordered for the keeper room, and a miner for another.
  const ordered = [at('miner-2', WORKER, 'W0N1'), at('hauler-3', ['carry', 'move'], 'W0N1'), at('miner-4', WORKER, 'W0N1')];
  spending.tick([spawn(300), old, ...ordered, pile('a', 'W2N1', 1000), pile('b', 'W1N1', 1000)], []);
  spending.note(memory);
  // The crew is renewed, the hauler dies and its Memory goes with it.
  const renewed = { ...old, ageTime: 1000 + Math.floor(600 / 3) };
  spending.tick([spawn(300), renewed, ordered[0], ordered[2]], []);
  spending.note({ 'crew-1': memory['crew-1'], 'miner-2': memory['miner-2'], 'miner-4': memory['miner-4'] });
  const renewal = Math.ceil((spentOf.SPAWN_RENEW_RATIO * 200) / spentOf.CREEP_SPAWN_TIME / 3);
  assert.deepEqual(spending.inRoom('W2N1'), { cost: 200 + 100 + renewal, decayed: 2 });
  assert.deepEqual(keeperResult(spending, 'W2N1', 1000, 100), { mined: 10, cost: (300 + renewal) / 100, decayed: 0.02 });
  // The parts of decayed are as they were.
  assert.equal(Object.values(spending.decayedAt).reduce((a, b) => a + b), spending.totals.decayed);
});

test('the lab table has what the keeper room brings and costs, and - for a result from before', () => {
  const lab = { ticks: 1000, maps: [{ map: 1, main: 10, variant: 10, pass: true }], main: 10, average: 10, change: 0, healthy: true, better: false };
  const row = (name, more) => ({ name, state: 'done', lab, numbers: [{ map: '1', main: { ...more }, variant: { ...more } }] });
  const lines = table([row('new', { keeperMined: 15, keeperCost: 4.5, keeperDecay: 0.5 }), row('old', { actionsPerTick: 1 })]).split('\n');
  assert.match(lines[0], /keeper mined\/tick +keeper cost\/tick +keeper decay\/tick$/);
  assert.match(lines[1], /15 \(15\) +4\.5 \(4\.5\) +0\.5 \(0\.5\)$/);
  assert.match(lines[2], /- +- +-$/);
});
