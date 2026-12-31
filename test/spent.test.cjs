const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const C = require('@screeps/common/lib/constants');
const spentOf = require('../sim/spent.cjs');
const { table } = require('../tools/lab.cjs');

const { EVENT, createSpending, spendingResult } = spentOf;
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
