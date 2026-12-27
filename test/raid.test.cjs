const test = require('node:test');
const assert = require('node:assert/strict');
const { HOME, generateMap } = require('../sim/map.cjs');
const { RAIDERS, WAVES, createRaid, entrances } = require('../sim/raid.cjs');

test('raiders enter just inside the exits, and in a corner of a closed room', () => {
  for (const seed of ['1', '2', '3']) {
    const { terrain } = generateMap(seed).rooms[HOME];
    const gates = entrances(terrain);
    assert.ok(gates.length >= 2);
    for (const tiles of gates) {
      assert.ok(tiles.length >= RAIDERS);
      for (const { x, y } of tiles) {
        assert.notEqual(terrain[y * 50 + x], '1');
        assert.ok([x, y].some((n) => n === 1 || n === 48) && [x, y].every((n) => n > 0 && n < 49));
      }
    }
  }
  assert.deepEqual(entrances('1'.repeat(2500)), [[{ x: 2, y: 2 }, { x: 3, y: 2 }]]);
});

// Plays a raid against a scripted room: `at(tick)` says what stands in it.
async function play(at, last = 2000) {
  let now = 0;
  const collection = { insert: async () => ({ _id: 'raider' }) };
  const world = {
    load: async () => ({ db: { users: collection, 'users.code': collection }, env: { keys: { MEMORY: 'm' }, set: async () => {} } }),
    getTerrain: async () => ({ serialize: () => '1'.repeat(2500) }),
    addRoomObject: async () => {},
    roomObjects: async () => {
      const { spawn = true, hostiles = 0, progress = 0 } = at(now);
      const raiders = Array.from({ length: hostiles }, () => ({ type: 'creep', user: 'raider' }));
      return [{ type: 'controller', progress }, ...(spawn ? [{ type: 'spawn' }] : []), ...raiders];
    },
  };
  const raid = createRaid(world, HOME);
  for (now = 1; now <= last; now++) await raid.tick(now);
  return raid.result();
}
const during = (t) => t >= WAVES[0] && t < 1100;

test('a colony that clears the raid and upgrades again passes', async () => {
  const result = await play((t) => ({ hostiles: during(t) ? 2 : 0, progress: t < 1300 ? 50 : t }));
  assert.deepEqual(result, { scenario: 'raid', spawnAlive: true, hostiles: 0, clearedAt: 1100, recoveredAt: 1300, pass: true });
});

test('losing the spawn, leaving a raider alive or never upgrading again fails', async () => {
  assert.equal((await play((t) => ({ spawn: t < 1050, hostiles: during(t) ? 2 : 0, progress: t }))).pass, false);
  assert.equal((await play((t) => ({ hostiles: t >= 1000 ? 1 : 0, progress: t }))).pass, false);
  assert.equal((await play((t) => ({ hostiles: during(t) ? 2 : 0, progress: Math.min(t, 1050) }))).pass, false);
  assert.equal((await play((t) => ({ hostiles: during(t) ? 2 : 0, progress: t < 2100 ? 0 : t }), 2200)).pass, false);
});
