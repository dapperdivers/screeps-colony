// The wipe scenarios: at a fixed tick the colony loses its spawn and extensions, or all its creeps. wipe and wipe-creeps
// start like the raid, at controller level 3 without safe mode; wipe-late loses a grown colony's spawn.
const { prepare } = require('./raid.cjs');

// `loss`: the tick it happens. `ticks`: the run, long enough in the first two that every creep from before the loss has
// died of age. `recovery`: ticks from the loss until the controller must gain energy again. `level`: the run starts
// there, after the warm-up (level.cjs) and with safe mode, instead of like the raid.
const SCENARIOS = {
  wipe: { loss: 1000, ticks: 4000, recovery: 3000 },
  'wipe-creeps': { loss: 1000, ticks: 4000, recovery: 1500 },
  // A grown colony, with remote mining, more extensions and older creeps.
  'wipe-late': { loss: 500, ticks: 2000, recovery: 1500, level: 4 },
};

/** Creates the loss. Call `tick` after every tick of the run and `result` at its end. */
function createWipe(world, room, scenario) {
  const { loss, recovery } = SCENARIOS[scenario];
  const takesSpawn = scenario !== 'wipe-creeps';
  let lost = null;
  let spawnAt = null;
  let built = 0; // energy in the site of the new spawn, of the 15,000 it takes
  let recoveredAt = null;
  let progress = 0;
  let creeps = 0;

  async function strike(objects) {
    const { db } = await world.load();
    const collection = db['rooms.objects'];
    const colony = objects.find((o) => o.type === 'controller').user;
    // A creep that is still in the spawn dies with it.
    const goes = takesSpawn
      ? (o) => o.type === 'spawn' || o.type === 'extension' || (o.type === 'creep' && o.spawning)
      : (o) => o.type === 'creep';
    lost = objects.filter((o) => o.user === colony && goes(o));
    for (const { _id } of lost) await collection.removeWhere({ _id });
    if (takesSpawn) return;
    for (const { _id, type } of objects.filter((o) => o.type === 'spawn' || o.type === 'extension')) {
      const spawn = type === 'spawn';
      await collection.update({ _id }, { $set: { store: { energy: spawn ? 200 : 0 }, ...(spawn && { spawning: null }) } });
    }
  }

  async function tick(i) {
    if (i < loss) return;
    const objects = await world.roomObjects(room);
    const controller = objects.find((o) => o.type === 'controller');
    if (i === loss) await strike(objects);
    else {
      if (spawnAt === null && objects.some((o) => o.type === 'spawn')) spawnAt = i;
      if (spawnAt !== null && spawnAt < i && recoveredAt === null && controller.progress > progress) recoveredAt = i;
      const site = objects.find((o) => o.type === 'constructionSite' && o.structureType === 'spawn');
      if (site) built = site.progress;
      creeps = objects.filter((o) => o.type === 'creep' && o.user === controller.user).length;
    }
    progress = controller.progress;
  }

  function result() {
    return {
      scenario,
      lost: lost ? lost.length : 0,
      ...(takesSpawn && { built, spawnAt }),
      recoveredAt,
      pass: creeps > 0 && recoveredAt !== null && recoveredAt - loss <= recovery,
    };
  }

  return { tick, result };
}

module.exports = { SCENARIOS, createWipe, prepare };
