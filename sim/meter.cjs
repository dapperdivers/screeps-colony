// Measures what a colony spends and what stops it: the actions it is charged for, its CPU, and invaders next door.

// Intents the engine doesn't charge for.
const FREE = ['say', 'pull'];

/**
 * The actions of one tick, counted like intentsCount in @screeps/driver/lib/runtime/make.js, which isn't exported. The
 * engine charges 0.2 CPU for each. A tick it skips, because the bucket is empty, has no list.
 * @param {Object<string, Object<string, any>>} [intentsList]
 */
function countActions(intentsList) {
  let count = 0;
  for (const intents of Object.values(intentsList || {})) {
    for (const [name, value] of Object.entries(intents)) {
      if (!FREE.includes(name)) count += Array.isArray(value) ? value.length : 1;
    }
  }
  return count;
}

/**
 * Follows `hostile` in Memory.remote[home][room], which the colony sets while a neighbor room is closed to it. Call
 * `read` with Memory after every tick. A raid is a room that closes. What is closed at the start is no new raid.
 */
function watchRemote(memory) {
  const closedIn = ({ remote } = {}) =>
    Object.entries(remote || {}).flatMap(([home, rooms]) =>
      Object.entries(rooms || {}).filter(([, record]) => record && record.hostile).map(([name]) => `${home}/${name}`));
  let before = closedIn(memory);
  const seen = { remoteRaids: 0, closedTicks: 0 };
  return {
    seen,
    read(now) {
      const closed = closedIn(now);
      seen.remoteRaids += closed.filter((name) => !before.includes(name)).length;
      seen.closedTicks += closed.length;
      before = closed;
    },
  };
}

/**
 * Splits the ticks watchRemote counts as closed by why: invaders (source keepers too), a player who hurt one of ours
 * or one who didn't. Call `read` with Memory, the armed creeps of others by room, as
 * `{ id, npc }`, and the game time. While nobody is there, the last reason goes on.
 */
function watchReasons() {
  const last = new Map();
  const seen = { invaders: 0, hurt: 0, unhurt: 0 };
  return {
    seen,
    read({ remote } = {}, armed = {}, time = 0) {
      for (const [home, rooms] of Object.entries(remote || {})) {
        for (const [name, record] of Object.entries(rooms || {})) {
          const key = `${home}/${name}`;
          if (!record || !record.hostile) {
            last.delete(key);
            continue;
          }
          const there = armed[name] || [];
          const hurtUs = (id) => (record.hurtBy || {})[id] > time;
          let reason = last.get(key) || 'unhurt';
          if (there.some((c) => c.npc)) reason = 'invaders';
          else if (there.length) reason = there.some((c) => hurtUs(c.id)) ? 'hurt' : 'unhurt';
          last.set(key, reason);
          seen[reason]++;
        }
      }
    },
  };
}

const LATE_MARGIN = 50; // ticks a miner gets on top of its walk: it spawns beside the drop spot, not on it

/** Ticks a body needs for a tile of plain: an empty `CARRY` weighs nothing, and a `MOVE` takes 2 of fatigue a tick. */
function pace(body) {
  const move = body.filter((p) => p.type === 'move').length;
  const weight = body.filter((p) => p.type !== 'move' && p.type !== 'carry').length;
  return Math.max(1, Math.ceil(weight / (move || 1)));
}

/**
 * Ticks a body needs for the way to a source. `distance` is the mean of the way out and back, and a `WORK` is slow in
 * swamp on the way out too, so this goes by the cost of the path: `2 * distance` less its tiles.
 */
function wayTicks({ distance, path }, body) {
  const tiles = (path || []).reduce((n, [, digits]) => n + digits.length / 4, 0);
  return (tiles ? 2 * distance - tiles : distance) * pace(body);
}

/**
 * The mined, open neighbor sources that wait for a miner that should be there: one has a living `remoteMiner`, none of
 * its miners is beside it, and one of them has had longer than its way takes. `creeps` are the world's. A miner of a
 * room that was closed went home, so its time starts when the room opens again: `seen` keeps that between calls.
 */
function lateSources(memory, creeps, time, seen = { shut: new Set(), opened: {} }) {
  const byName = new Map(creeps.map((c) => [c.name, c]));
  const miners = {};
  for (const [name, { role, home, room, source }] of Object.entries(memory.creeps || {})) {
    const creep = byName.get(name);
    // A creep that is still spawning has no age.
    if (role !== 'remoteMiner' || !creep || creep.spawning || !creep.ageTime) continue;
    (miners[`${home} ${room} ${source}`] ||= []).push(creep);
  }
  let late = 0;
  for (const [key, own] of Object.entries(miners)) {
    const [home, room, id] = key.split(' ');
    const rooms = (memory.remote || {})[home] || {};
    const record = rooms[room];
    const source = record?.sources?.[id];
    const via = record?.via && rooms[record.via];
    const name = `${home}/${room}`;
    if (!record || record.taken || record.hostile || via?.hostile || (via?.taken && via.claimed !== false)) {
      seen.shut.add(name);
      continue;
    }
    if (seen.shut.delete(name)) seen.opened[name] = time;
    if (!source?.distance) continue;
    if (own.some((c) => c.room === room && Math.max(Math.abs(c.x - source.x), Math.abs(c.y - source.y)) <= 1)) continue;
    const since = (c) => Math.max(c.ageTime - 1500, seen.opened[name] || 0);
    if (own.some((c) => time - since(c) > wayTicks(source, c.body) + LATE_MARGIN)) late++;
  }
  return late;
}

/**
 * Starts measuring. Call it after the server has started and after any warm-up, then `tick` after every tick with
 * Memory, and with `sample` for the ticks whose CPU goes into the mean.
 */
async function startMeter(bot, server) {
  // Loaded here, because the server sets it up.
  const { config } = require('@screeps/driver');
  const remote = watchRemote(JSON.parse((await bot.memory) || '{}'));
  const cpu = [];
  let actions = 0;
  let ticks = 0;
  let lateMinerTicks = 0;
  const miners = { shut: new Set(), opened: {} };
  let bucketMin = await bot.cpuAvailable;
  config.on('runnerLoopStage', (stage, result) => {
    if (stage === 'saveResultStart') actions += countActions(result && result.intentsList);
  });
  return {
    async tick(memory, sample) {
      ticks++;
      remote.read(memory);
      // Every 10th tick is enough, and counts for 10: reading all creeps on every tick would slow the benchmark.
      if (ticks % 10 === 0) {
        const creeps = await server.common.storage.db['rooms.objects'].find({ $and: [{ type: 'creep' }, { user: bot.id }] });
        lateMinerTicks += 10 * lateSources(memory, creeps, await server.world.gameTime, miners);
      }
      bucketMin = Math.min(bucketMin, await bot.cpuAvailable);
      if (sample && memory.stats) cpu.push(memory.stats.cpu);
    },
    result: () => ({
      actionsPerTick: Number((actions / ticks).toFixed(3)),
      cpuMean: Number((cpu.reduce((a, b) => a + b, 0) / (cpu.length || 1)).toFixed(2)),
      bucketMin: Math.floor(bucketMin),
      ...remote.seen,
      lateMinerTicks,
    }),
  };
}

module.exports = { countActions, lateSources, startMeter, watchReasons, watchRemote };
