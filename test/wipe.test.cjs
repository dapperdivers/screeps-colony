const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { HOME } = require('../sim/map.cjs');
const { LOSS, TICKS, createWipe } = require('../sim/wipe.cjs');

const START = [
  { _id: 'c', type: 'controller', user: 'us', progress: 0 },
  { _id: 's', type: 'spawn', user: 'us', store: { energy: 300 }, spawning: { name: 'b' } },
  { _id: 'e', type: 'extension', user: 'us', store: { energy: 50 } },
  { _id: 't', type: 'tower', user: 'us', store: { energy: 500 } },
  { _id: 'a', type: 'creep', user: 'us', spawning: false },
  { _id: 'b', type: 'creep', user: 'us', spawning: true },
];

// Plays the loss against a scripted room: `after(tick, objects)` says what stands in it from then on.
async function play(scenario, after = (t, objects) => objects) {
  let now = 0;
  let objects = structuredClone(START);
  const collection = {
    removeWhere: async ({ _id }) => { objects = objects.filter((o) => o._id !== _id); },
    update: async ({ _id }, { $set }) => { Object.assign(objects.find((o) => o._id === _id), $set); },
  };
  const world = { load: async () => ({ db: { 'rooms.objects': collection } }), roomObjects: async () => (now > LOSS ? after(now, objects) : objects) };
  const wipe = createWipe(world, HOME, scenario);
  for (now = 1; now <= TICKS; now++) await wipe.tick(now);
  return { result: wipe.result(), objects };
}
const upgrading = (from) => (t, objects) => objects.map((o) => (o.type === 'controller' ? { ...o, progress: Math.max(0, t - from) } : o));

test('wipe takes the spawn, the creep in it and the extensions', async () => {
  const { result, objects } = await play('wipe', upgrading(LOSS));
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

// The real thing: 4,000 ticks on four maps. It runs in CI only, because it is far slower in a knight's sandbox.
const SKIP = process.env.CI ? false : 'runs in CI';
for (const scenario of ['wipe', 'wipe-creeps']) {
  test(`the colony recovers from --scenario ${scenario} on every map`, { skip: SKIP }, async () => {
    const run = (map) => new Promise((resolve) => {
      const args = [path.join(__dirname, '..', 'sim', 'run.cjs'), String(TICKS), '--scenario', scenario, ...(map ? ['--map', map] : [])];
      execFile(process.execPath, args, { maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
        const line = stdout.split('\n').find((l) => l.startsWith('RESULT '));
        resolve({ map: map || 'default', pass: !err, line: line || `did not finish: ${stderr.slice(0, 500)}` });
      });
    });
    const results = await Promise.all([null, '1', '2', '3'].map(run));
    // A notice, because knights can't read job logs (tools/notice.cjs).
    console.log(`\n::notice title=${scenario}::${results.map((r) => `${r.map}: ${r.line}`).join('%0A')}`);
    assert.deepEqual(results.filter((r) => !r.pass).map((r) => r.map), []);
  });
}
