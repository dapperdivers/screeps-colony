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
 * Starts measuring. Call it after the server has started and after any warm-up, then `tick` after every tick with
 * Memory, and with `sample` for the ticks whose CPU goes into the mean.
 */
async function startMeter(bot) {
  // Loaded here, because the server sets it up.
  const { config } = require('@screeps/driver');
  const remote = watchRemote(JSON.parse((await bot.memory) || '{}'));
  const cpu = [];
  let actions = 0;
  let ticks = 0;
  let bucketMin = await bot.cpuAvailable;
  config.on('runnerLoopStage', (stage, result) => {
    if (stage === 'saveResultStart') actions += countActions(result && result.intentsList);
  });
  return {
    async tick(memory, sample) {
      ticks++;
      remote.read(memory);
      bucketMin = Math.min(bucketMin, await bot.cpuAvailable);
      if (sample && memory.stats) cpu.push(memory.stats.cpu);
    },
    result: () => ({
      actionsPerTick: Number((actions / ticks).toFixed(3)),
      cpuMean: Number((cpu.reduce((a, b) => a + b, 0) / (cpu.length || 1)).toFixed(2)),
      bucketMin: Math.floor(bucketMin),
      ...remote.seen,
    }),
  };
}

module.exports = { countActions, startMeter, watchRemote };
