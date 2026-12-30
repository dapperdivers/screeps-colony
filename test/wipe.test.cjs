const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { run: child } = require('./child.cjs');
const { HOME } = require('../sim/map.cjs');
const { annotation } = require('../tools/notice.cjs');
const { SCENARIOS, createWipe } = require('../sim/wipe.cjs');

const START = [
  { _id: 'c', type: 'controller', user: 'us', progress: 0 },
  { _id: 's', type: 'spawn', user: 'us', store: { energy: 300 }, spawning: { name: 'b' } },
  { _id: 'e', type: 'extension', user: 'us', store: { energy: 50 } },
  { _id: 't', type: 'tower', user: 'us', store: { energy: 500 } },
  { _id: 'a', type: 'creep', user: 'us', spawning: false },
  { _id: 'b', type: 'creep', user: 'us', spawning: true },
];

// Plays the loss against a scripted room: `after(tick, objects)` says what stands in it from then on.
async function play(scenario, after = (t, objects) => objects, { rooms, elsewhere = [] } = {}) {
  const { loss, ticks } = SCENARIOS[scenario];
  let now = 0;
  let objects = structuredClone(START);
  let away = structuredClone(elsewhere);
  const collection = {
    removeWhere: async ({ _id }) => {
      objects = objects.filter((o) => o._id !== _id);
      away = away.filter((o) => o._id !== _id);
    },
    update: async ({ _id }, { $set }) => { Object.assign(objects.find((o) => o._id === _id), $set); },
  };
  const world = { load: async () => ({ db: { 'rooms.objects': collection } }), roomObjects: async (name) => (name !== HOME ? away : now > loss ? after(now, objects) : objects) };
  const wipe = createWipe(world, HOME, scenario, rooms);
  for (now = 1; now <= ticks; now++) await wipe.tick(now);
  return { result: wipe.result(), objects, away };
}
const upgrading = (from) => (t, objects) => objects.map((o) => (o.type === 'controller' ? { ...o, progress: Math.max(0, t - from) } : o));

test('wipe takes the spawn, the creep in it and the extensions', async () => {
  const { result, objects } = await play('wipe', upgrading(1000));
  assert.deepEqual(objects.map((o) => o._id), ['c', 't', 'a']);
  // Creeps that go on upgrading without a spawn have not recovered.
  assert.deepEqual(result, { scenario: 'wipe', lost: 3, built: 0, spawnAt: null, recoveredAt: null, pass: false });
});

test('wipe passes when the controller gains progress after a new spawn stands, in time and with creeps left', async () => {
  const rebuilt = (spawnAt, from) => (t, objects) => [...upgrading(from)(t, objects), ...(t >= spawnAt ? [{ type: 'spawn', user: 'us' }] : [])];
  assert.deepEqual((await play('wipe', rebuilt(2500, 2600))).result, { scenario: 'wipe', lost: 3, built: 0, spawnAt: 2500, recoveredAt: 2601, pass: true });
  assert.equal((await play('wipe', rebuilt(2500, 9999))).result.pass, false);
  const dead = (t, objects) => rebuilt(2500, 2600)(t, objects).filter((o) => o.type !== 'creep');
  assert.equal((await play('wipe', dead)).result.pass, false);
});

test('wipe-creeps leaves 200 energy, all of it in the spawn', async () => {
  const back = (from) => (t, objects) => [...upgrading(from)(t, objects), { type: 'creep', user: 'us' }];
  const { result, objects } = await play('wipe-creeps', back(2400));
  assert.deepEqual(objects.map((o) => o._id), ['c', 's', 'e', 't']);
  assert.deepEqual(objects.filter((o) => ['s', 'e'].includes(o._id)).map((o) => o.store.energy), [200, 0]);
  assert.equal(objects.find((o) => o._id === 's').spawning, null);
  assert.deepEqual(result, { scenario: 'wipe-creeps', lost: 2, recoveredAt: 2401, pass: true });
  assert.equal((await play('wipe-creeps', back(2500))).result.pass, false);
});

test('wipe-late takes the same as wipe, at tick 500, and passes within 1,500 ticks of it', async () => {
  const rebuilt = (spawnAt, from) => (t, objects) => [...upgrading(from)(t, objects), ...(t >= spawnAt ? [{ type: 'spawn', user: 'us' }] : [])];
  const { result, objects } = await play('wipe-late', rebuilt(800, 900));
  assert.deepEqual(result, { scenario: 'wipe-late', lost: 3, built: 0, spawnAt: 800, recoveredAt: 901, pass: true });
  assert.deepEqual(objects.map((o) => o._id), ['c', 't', 'a']);
  assert.equal((await play('wipe-late', rebuilt(800, 1999))).result.pass, true);
  assert.equal((await play('wipe-late', upgrading(500))).result.pass, false);
});

test('wipe-creeps-late takes the creeps in all rooms and reports the energy left at home', async () => {
  const elsewhere = [{ _id: 'r', type: 'creep', user: 'us' }, { _id: 'o', type: 'creep', user: 'other' }];
  const lying = (t, objects) => [...upgrading(1000)(t, objects), { type: 'creep', user: 'us' }];
  const { result, objects, away } = await play('wipe-creeps-late', lying, { rooms: [HOME, 'W1N1'], elsewhere });
  assert.deepEqual(objects.map((o) => o._id), ['c', 's', 'e', 't']);
  assert.deepEqual(away.map((o) => o._id), ['o']);
  assert.deepEqual(result, { scenario: 'wipe-creeps-late', lost: 3, recoveredAt: 1001, energyLeft: 0, pass: true });
});

test('wipe-second takes the spawn, extensions and creeps of the second room 200 ticks after its spawn stood', async () => {
  const play = async (back) => {
    let now = 0;
    const world = {
      load: async () => ({ db: { 'rooms.objects': { removeWhere: async ({ _id }) => { second = second.filter((o) => o._id !== _id); } } } }),
      roomObjects: async (name) => {
        if (name === 'W0N1') return [{ type: 'controller', user: 'us' }, { type: 'spawn', user: 'us' }];
        if (name === 'W1N1') return [{ type: 'spawn', user: 'other' }];
        return [...(now >= 100 ? second : []), ...(back && now >= back ? [{ type: 'spawn', user: 'us' }] : [])];
      },
    };
    let second = ['spawn', 'extension', 'creep', 'tower'].map((type) => ({ _id: type, type, user: 'us' }));
    const wipe = createWipe(world, 'W0N1', 'wipe-second', ['W0N1', 'W1N1', 'E1N1']);
    for (now = 1; now <= SCENARIOS['wipe-second'].ticks; now++) await wipe.tick(now);
    return { result: wipe.result(), left: second.map((o) => o.type) };
  };
  const { result, left } = await play(2000);
  assert.deepEqual(result, { scenario: 'wipe-second', room: 'E1N1', lost: 3, lostAt: 300, spawnAt: 2000, pass: true });
  assert.deepEqual(left, ['tower']);
  assert.equal((await play(2300)).result.pass, true);
  assert.equal((await play(2301)).result.pass, false);
  assert.deepEqual((await play(null)).result.spawnAt, null);
  assert.equal((await play(null)).result.pass, false);
});

// The real thing: thousands of ticks on four maps. It runs in CI only, because it is far slower in a knight's sandbox.
const SKIP = process.env.CI ? false : 'runs in CI';
for (const scenario of ['wipe', 'wipe-creeps', 'wipe-late']) {
  // The default room has no neighbors, so no remote haulers: wipe-late only reports it.
  const late = scenario === 'wipe-late';
  test(`the colony recovers from --scenario ${scenario} on every ${late ? 'generated ' : ''}map`, { skip: SKIP }, async () => {
    const crashes = [];
    const run = async (map) => {
      const args = [path.join(__dirname, '..', 'sim', 'run.cjs'), String(SCENARIOS[scenario].ticks), '--scenario', scenario, ...(map ? ['--map', map] : [])];
      const name = map || 'default';
      try {
        const { err, stdout, stderr } = await child(args, { maxBuffer: 64 * 1024 * 1024 });
        const line = stdout.split('\n').find((l) => l.startsWith('RESULT '));
        return { map: name, pass: !err, line: line || `did not finish: ${stderr.slice(0, 500)}` };
      } catch (e) {
        // Died from a signal or hung, on any map: it may have printed a RESULT that passes before that.
        crashes.push(`map ${name}: ${e.message}`);
        return { map: name, pass: false, line: e.message };
      }
    };
    const results = await Promise.all([null, '1', '2', '3'].map(run));
    // A notice, because knights can't read job logs (tools/notice.cjs).
    console.log(`\n${annotation(scenario, results.map((r) => `${r.map}: ${r.line}`).join('\n'))}`);
    if (crashes.length) assert.fail(crashes.join('\n'));
    const required = results.filter((r) => !(late && r.map === 'default'));
    assert.deepEqual(required.filter((r) => !r.pass).map((r) => r.map), []);
    if (!late) return;
    // And the spawn stands soon enough after the loss.
    const slow = required.filter((r) => !(JSON.parse(r.line.slice(7)).spawnAt <= SCENARIOS[scenario].loss + 600));
    assert.deepEqual(slow.map((r) => r.map), []);
  });
}

// Maps 1 and 3 only: a level 6 warm-up takes long.
test('a level 6 colony recovers from --scenario wipe-creeps-late', { skip: SKIP }, async () => {
  const results = await Promise.all(['1', '3'].map(async (map) => {
    const args = [path.join(__dirname, '..', 'sim', 'run.cjs'), String(SCENARIOS['wipe-creeps-late'].ticks), '--scenario', 'wipe-creeps-late', '--map', map];
    const { err, stdout, stderr } = await child(args, { maxBuffer: 64 * 1024 * 1024 });
    const line = stdout.split('\n').find((l) => l.startsWith('RESULT '));
    return { map, pass: !err, line: line || `did not finish: ${stderr.slice(0, 500)}` };
  }));
  console.log(`\n${annotation('wipe-creeps-late', results.map((r) => `${r.map}: ${r.line}`).join('\n'))}`);
  assert.deepEqual(results.filter((r) => !r.pass).map((r) => r.map), []);
});

// On map 1 only: two rooms take long.
test('a second room is settled again on --scenario wipe-second', { skip: SKIP }, async () => {
  const args = [path.join(__dirname, '..', 'sim', 'run.cjs'), String(SCENARIOS['wipe-second'].ticks), '--scenario', 'wipe-second', '--map', '1'];
  const { err, stdout, stderr } = await child(args, { maxBuffer: 64 * 1024 * 1024 });
  const line = stdout.split('\n').find((l) => l.startsWith('RESULT '));
  console.log(`\n${annotation('wipe-second', line || `did not finish: ${stderr.slice(0, 500)}`)}`);
  assert.ok(!err, line);
  // With --gcl 2: the second room was claimed during the run, before it was lost. Level 4 is where the run starts.
  const { room, lostAt, roomsAt, levelAt = {} } = JSON.parse(line.slice('RESULT '.length));
  assert.ok(roomsAt[room] > 0 && roomsAt[room] < lostAt, line);
  assert.ok(Object.keys(levelAt).every((level) => level > 4), line);
});
