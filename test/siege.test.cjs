const test = require('node:test');
const assert = require('node:assert/strict');
const { HOME, generateMap } = require('../sim/map.cjs');
const { entrances } = require('../sim/raid.cjs');
const { BODIES, MIN_TICKS, WAVES, createSiege, describe } = require('../sim/siege.cjs');

const power = ({ home }) => home.reduce((n, kind) => n + BODIES[kind.replace('+', '')].length * (kind.endsWith('+') ? 2 : 1), 0);

test('six waves come 1,500 ticks apart, each stronger than the last, with healers from the second', () => {
  assert.deepEqual(WAVES.map((w) => w.tick), [1000, 2500, 4000, 5500, 7000, 8500]);
  assert.equal(MIN_TICKS, 10000);
  for (let i = 1; i < WAVES.length; i++) {
    assert.ok(power(WAVES[i]) > power(WAVES[i - 1]));
    assert.ok(WAVES[i].home.some((kind) => kind.includes('Healer')));
  }
});

test('every wave fits through the gates of the test maps and of a closed room', () => {
  const terrains = [...['1', '2', '3'].map((seed) => generateMap(seed).rooms[HOME].terrain), '1'.repeat(2500)];
  for (const terrain of terrains) for (const { home } of WAVES) {
    assert.ok(entrances(terrain, home.length).every((tiles) => tiles.length >= home.length));
  }
});

test('a raider is described with its body', () => {
  assert.equal(describe('smallHealer'), 'smallHealer (5 move, 5 heal)');
  assert.equal(describe('bigMelee+'), 'bigMelee+ (16 tough, 25 move, 3 ranged_attack, 4 work, 2 attack)');
});

// Plays the siege against a scripted world: `home(tick)` and `abroad(tick)` say what stands in the two rooms.
async function play({ home = () => ({}), abroad = () => ({}) }) {
  let now = 0;
  const added = [];
  const woken = [];
  const collection = { insert: async () => ({ _id: 'raider' }), update: async () => {} };
  const users = { ...collection, update: async (query, { $set }) => $set.active > 0 && woken.push(now) };
  const removed = [];
  const objects = { ...collection, removeWhere: async (query) => removed.push({ tick: now, ...query }) };
  const db = { users, 'users.code': collection, 'rooms.objects': objects };
  const raided = (t) => t >= 1000 && t < MIN_TICKS && (t - 1000) % 1500 < 100;
  const world = {
    load: async () => ({ db, env: { keys: { MEMORY: 'm' }, set: async () => {} } }),
    getTerrain: async () => ({ serialize: () => '1'.repeat(2500) }),
    addRoomObject: async (room, type, x, y, creep) => added.push({ room, tick: now, ...creep }),
    roomObjects: async (room) => {
      const { spawn = true, hostile = raided(now), progress = now, mining = false } = (room === HOME ? home : abroad)(now);
      const raiders = hostile ? [{ type: 'creep', user: 'raider' }] : [];
      if (room !== HOME) return [{ type: 'source' }, ...raiders, ...(mining ? [{ type: 'creep', user: 'us', actionLog: { harvest: {} } }] : [])];
      return [{ type: 'controller', progress }, ...(spawn ? [{ type: 'spawn', hits: 5000 }] : []), ...raiders];
    },
  };
  const siege = createSiege(world, HOME, { rooms: [HOME, 'W0N2'], bot: 'us' });
  for (now = 1; now <= MIN_TICKS; now++) await siege.tick(now);
  return { ...siege.result(), added, woken, removed };
}

test('a colony that clears every wave and upgrades after it passes', async () => {
  const { pass, waves, remotes, added } = await play({});
  assert.ok(pass);
  assert.deepEqual(waves.map((w) => [w.clearedAt, w.recoveredAt]), WAVES.map((w) => [w.tick + 100, w.tick + 101]));
  assert.deepEqual(remotes.map((r) => [r.tick, r.room, r.mined]), [[4000, 'W0N2', false], [7000, 'W0N2', false]]);
  assert.equal(added.filter((c) => c.room === HOME && c.tick === 8500).length, 5);
});

test('the raiders\' code runs again in every wave, though the engine stops it in between', async () => {
  const { woken } = await play({});
  assert.deepEqual([...new Set(woken)], WAVES.map((w) => w.tick));
});

test('losing the spawn, leaving a raider alive or not upgrading after any one wave fails', async () => {
  const failed = async (home) => {
    const { pass, waves } = await play({ home });
    assert.equal(pass, false);
    return waves.map((w) => w.pass);
  };
  assert.deepEqual(await failed((t) => ({ spawn: t < 8520 })), [true, true, true, true, true, false]);
  assert.deepEqual(await failed((t) => (t >= 2500 && t < 4000 ? { hostile: true } : {})), [true, false, true, true, true, true]);
  assert.deepEqual(await failed((t) => (t >= 5500 && t < 7000 ? { progress: 5500 } : {})), [true, true, true, false, true, true]);
});

test('remote mining has to restart within 500 ticks after its room is clear, where there was any', async () => {
  const mining = (restart) => (t) => ({ mining: t < 4000 || t >= 4100 + restart });
  assert.ok((await play({ abroad: mining(500) })).pass);
  assert.equal((await play({ abroad: mining(501) })).pass, false);
});

test('raiders in a neighbor room are gone after a creep\'s life, also where the engine never ages them', async () => {
  const { removed, remotes } = await play({ abroad: () => ({ hostile: true }) });
  assert.deepEqual(removed, [5500, 8500].map((tick) => ({ tick, room: 'W0N2', type: 'creep', user: 'raider' })));
  assert.deepEqual(remotes.map((r) => r.clearedAt), [5500, 8500]);
});
