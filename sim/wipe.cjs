// The wipe scenarios: at a fixed tick the colony loses its spawn and extensions, or all its creeps. wipe and wipe-creeps
// start like the raid, at controller level 3 without safe mode; wipe-late loses a grown colony's spawn. wipe-second loses
// the spawn, extensions and creeps of a second room, some time after its first spawn stood.
const { prepare } = require('./raid.cjs');

// `loss`: the tick it happens. `ticks`: the run, long enough in the first two that every creep from before the loss has
// died of age. `recovery`: ticks from the loss until the controller must gain energy again. `level`: the run starts
// there, after the warm-up (level.cjs) and with safe mode, instead of like the raid. wipe-second has no fixed `loss`: it
// comes `after` ticks after the second spawn first stood, and `recovery` is the time until one stands there again. It also
// sets `gcl` and `wide` itself, and needs a map.
const SCENARIOS = {
  wipe: { loss: 1000, ticks: 4000, recovery: 3000 },
  'wipe-creeps': { loss: 1000, ticks: 4000, recovery: 1500 },
  // A grown colony, with remote mining, more extensions and older creeps.
  'wipe-late': { loss: 500, ticks: 2000, recovery: 1500, level: 4 },
  // A colony with all of level 6 and its remote crews loses every creep, in all rooms, early on.
  'wipe-creeps-late': { loss: 60, ticks: 1560, recovery: 1500, level: 6 },
  // The first spawn of the second room stands at about tick 1,460 on map 1.
  'wipe-second': { ticks: 3800, after: 200, recovery: 2000, level: 4, gcl: 2, wide: true },
};

/** Removes the objects from the world. */
async function remove(world, objects) {
  const { db } = await world.load();
  for (const { _id } of objects) await db['rooms.objects'].removeWhere({ _id });
}

/** The loss of the second room. `rooms` are all rooms of the world, `room` is home. */
function createSecondWipe(world, room, scenario, rooms) {
  const { after, recovery } = SCENARIOS[scenario];
  let second = null;
  let lostAt = null;
  let lost = 0;
  let spawnAt = null;

  async function tick(i) {
    const colony = (await world.roomObjects(room)).find((o) => o.type === 'controller').user;
    const spawnIn = async (name) => (await world.roomObjects(name)).some((o) => o.type === 'spawn' && o.user === colony);
    if (second === null) {
      for (const name of rooms) {
        if (name === room || !(await spawnIn(name))) continue;
        second = name;
        lostAt = i + after;
        return;
      }
    } else if (i === lostAt) {
      const goes = (o) => o.user === colony && (o.type === 'spawn' || o.type === 'extension' || o.type === 'creep');
      const objects = (await world.roomObjects(second)).filter(goes);
      lost = objects.length;
      await remove(world, objects);
    } else if (i > lostAt && spawnAt === null && (await spawnIn(second))) spawnAt = i;
  }

  function result() {
    return { scenario, room: second, lost, lostAt, spawnAt, pass: spawnAt !== null && spawnAt - lostAt <= recovery };
  }

  return { tick, result };
}

/** Creates the loss. Call `tick` after every tick of the run and `result` at its end. */
function createWipe(world, room, scenario, rooms) {
  if (SCENARIOS[scenario].after) return createSecondWipe(world, room, scenario, rooms);
  const { loss, recovery } = SCENARIOS[scenario];
  const takesSpawn = !scenario.startsWith('wipe-creeps');
  const everywhere = scenario === 'wipe-creeps-late';
  let energyLeft = null; // in containers and on the ground at home at the loss, only for wipe-creeps-late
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
    if (everywhere) {
      for (const name of rooms.filter((r) => r !== room)) {
        lost.push(...(await world.roomObjects(name)).filter((o) => o.user === colony && goes(o)));
      }
      energyLeft = objects.reduce((n, o) => {
        if (o.type === 'container') return n + ((o.store && o.store.energy) || 0);
        return o.type === 'energy' ? n + (o.energy || 0) : n;
      }, 0);
    }
    await remove(world, lost);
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
      ...(everywhere && { energyLeft }),
      pass: creeps > 0 && recoveredAt !== null && recoveredAt - loss <= recovery,
    };
  }

  return { tick, result };
}

module.exports = { SCENARIOS, createWipe, prepare };
