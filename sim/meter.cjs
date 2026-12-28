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

const LATE_MARGIN = 50; // ticks a miner gets on top of its walk: it spawns beside the drop spot, not on it

/** Ticks a body needs for a tile of plain: an empty `CARRY` weighs nothing, and a `MOVE` takes 2 of fatigue a tick. */
function pace(body) {
  const move = body.filter((p) => p.type === 'move').length;
  const weight = body.filter((p) => p.type !== 'move' && p.type !== 'carry').length;
  return Math.max(1, Math.ceil(weight / (move || 1)));
}

/**
 * The mined, open neighbor sources that wait for a miner that should be there: one has a living `remoteMiner`, none of
 * its miners is beside it, and one of them has been alive for longer than its way takes. `creeps` are the world's.
 */
function lateSources(memory, creeps, time) {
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
    if (!source?.distance || record.taken || record.hostile || via?.hostile) continue;
    if (own.some((c) => c.room === room && Math.max(Math.abs(c.x - source.x), Math.abs(c.y - source.y)) <= 1)) continue;
    if (own.some((c) => 1500 - (c.ageTime - time) > source.distance * pace(c.body) + LATE_MARGIN)) late++;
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
        lateMinerTicks += 10 * lateSources(memory, creeps, await server.world.gameTime);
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

module.exports = { countActions, lateSources, startMeter, watchRemote };
