// The invader scenario: one of the game's own small invaders enters the neighbor room the colony mines. It has to die,
// and mining has to go on. The colony starts like in the raid scenario, and its buildings are finished almost free, so
// that it mines abroad early in the run.
const { addCreeps, entrances } = require('./raid.cjs');
const { BODIES } = require('./siege.cjs');

const RESTART = 500; // ticks after the invader's death until remote mining must run again
const MINED = 100; // ticks of mining before the invader comes
const CAPACITY = 7; // extensions that must stand by then: with 650 energy a fighter can be paid for
const MIN_TICKS = 2000;
const INVADER = { _id: '2' }; // the user the server gives its invaders to

/**
 * Creates the scenario. Call `tick` after every tick of the run and `result` at its end. `rooms` are all rooms of the
 * world and `bot` is the colony's user id.
 */
function createLone(world, home, { rooms, bot, log = () => {} }) {
  let room = null;
  let mined = 0;
  let enteredAt = null;
  let killedAt = null;
  let restartedAt = null;

  async function build() {
    const { db } = await world.load();
    const objects = await world.roomObjects(home);
    for (const { _id, type, progress, progressTotal } of objects) {
      if (type !== 'constructionSite' || progress >= progressTotal - 1) continue;
      await db['rooms.objects'].update({ _id }, { $set: { progress: progressTotal - 1 } });
    }
    return objects.filter((o) => o.type === 'extension').length;
  }

  async function tick(i) {
    const extensions = await build();
    for (const name of rooms) {
      if (name === home || (room && name !== room)) continue;
      const creeps = (await world.roomObjects(name)).filter((o) => o.type === 'creep');
      const harvesting = creeps.some((c) => c.user === bot && c.actionLog && c.actionLog.harvest);
      if (enteredAt === null) {
        if (!harvesting) continue;
        room = name;
        if (++mined < MINED || extensions < CAPACITY) continue;
        const [gate] = entrances((await world.getTerrain(name)).serialize(), 1);
        await addCreeps(world, name, INVADER, gate, [{ name: 'invader', body: BODIES.smallMelee }]);
        enteredAt = i;
        log(`tick ${i}: an invader enters ${name}`);
      } else if (killedAt === null) {
        if (i > enteredAt && !creeps.some((c) => c.user === INVADER._id)) killedAt = i;
      } else if (restartedAt === null && harvesting) restartedAt = i;
    }
  }

  function result() {
    const pass = restartedAt !== null && restartedAt - killedAt <= RESTART;
    return { scenario: 'invader', room, enteredAt, killedAt, restartedAt, pass };
  }

  return { tick, result };
}

module.exports = { MIN_TICKS, createLone };
