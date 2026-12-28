// The wipe scenarios: at a fixed tick the colony loses its spawn and extensions, or all its creeps. It starts like the
// raid's, at controller level 3 without safe mode.
const { prepare } = require('./raid.cjs');

const LOSS = 1000; // tick
const RECOVERY = { wipe: 3000, 'wipe-creeps': 1500 }; // ticks from the loss until the controller must gain energy again
const TICKS = 4000; // long enough that every creep from before the loss has died of age

/** Creates the loss. Call `tick` after every tick of the run and `result` at its end. */
function createWipe(world, room, scenario) {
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
    const goes = scenario === 'wipe'
      ? (o) => o.type === 'spawn' || o.type === 'extension' || (o.type === 'creep' && o.spawning)
      : (o) => o.type === 'creep';
    lost = objects.filter((o) => o.user === colony && goes(o));
    for (const { _id } of lost) await collection.removeWhere({ _id });
    if (scenario === 'wipe') return;
    for (const { _id, type } of objects.filter((o) => o.type === 'spawn' || o.type === 'extension')) {
      const spawn = type === 'spawn';
      await collection.update({ _id }, { $set: { store: { energy: spawn ? 200 : 0 }, ...(spawn && { spawning: null }) } });
    }
  }

  async function tick(i) {
    if (i < LOSS) return;
    const objects = await world.roomObjects(room);
    const controller = objects.find((o) => o.type === 'controller');
    if (i === LOSS) await strike(objects);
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
      ...(scenario === 'wipe' && { built, spawnAt }),
      recoveredAt,
      pass: creeps > 0 && recoveredAt !== null && recoveredAt - LOSS <= RECOVERY[scenario],
    };
  }

  return { tick, result };
}

module.exports = { LOSS, RECOVERY, TICKS, createWipe, prepare };
