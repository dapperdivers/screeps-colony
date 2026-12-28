const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { HOME } = require('../sim/map.cjs');
const { MIN_TICKS, createLone } = require('../sim/lone.cjs');

// Plays the scenario against a scripted world: the invader dies at `killedAt`, and mining goes on from `restartAt`.
async function play({ extensions = 7, killedAt = Infinity, restartAt = Infinity }) {
  const added = [];
  let now = 0;
  const miner = { type: 'creep', user: 'us', actionLog: { harvest: { x: 1, y: 1 } } };
  const world = {
    load: async () => ({ db: { 'rooms.objects': { update: async () => {} } } }),
    getTerrain: async () => ({ serialize: () => '0'.repeat(2500) }),
    addRoomObject: async (room, type, x, y, attributes) => added.push({ type, room, ...attributes }),
    roomObjects: async (room) => {
      if (room === HOME) return new Array(extensions).fill({ type: 'extension' });
      if (room !== 'W0N2') return [];
      return [...(now < killedAt ? added : []), ...(added.length === 0 || now >= restartAt ? [miner] : [])];
    },
  };
  const lone = createLone(world, HOME, { rooms: [HOME, 'W1N1', 'W0N2'], bot: 'us' });
  for (now = 1; now <= MIN_TICKS; now++) await lone.tick(now);
  return { added, ...lone.result() };
}

test('one invader enters the mined room after 100 ticks, once a fighter can be paid for', async () => {
  const { added, room, enteredAt, pass } = await play({});
  assert.deepEqual([added.length, added[0].user, added[0].room, room, enteredAt, pass], [1, '2', 'W0N2', 'W0N2', 100, false]);
  assert.equal((await play({ extensions: 6 })).enteredAt, null);
});

test('it passes when the invader dies and mining runs again within 500 ticks', async () => {
  assert.equal((await play({ killedAt: 300 })).pass, false);
  assert.equal((await play({ killedAt: 300, restartAt: 800 })).pass, true);
  assert.equal((await play({ killedAt: 300, restartAt: 801 })).pass, false);
});

// The real thing runs in CI only, like the wipe scenarios.
test('the colony passes --scenario invader on maps 1, 2 and 3', { skip: process.env.CI ? false : 'runs in CI' }, async () => {
  const run = (map) => new Promise((resolve) => {
    const args = [path.join(__dirname, '..', 'sim', 'run.cjs'), String(MIN_TICKS), '--scenario', 'invader', '--map', map];
    execFile(process.execPath, args, { maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      const line = stdout.split('\n').find((l) => l.startsWith('RESULT '));
      resolve({ map, pass: !err, line: line || `did not finish: ${stderr.slice(0, 500)}` });
    });
  });
  const results = await Promise.all(['1', '2', '3'].map(run));
  console.log(`\n::notice title=invader::${results.map((r) => `${r.map}: ${r.line}`).join('%0A')}`);
  assert.deepEqual(results.filter((r) => !r.pass).map((r) => r.map), []);
});
