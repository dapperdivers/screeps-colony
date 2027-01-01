// For a run with --raid-room (#372): from the --raiders tick on, what reaches each home's controller, and the longest
// stretch of ticks with nothing for it while energy waits at its sources.
const { EVENT, roomReader } = require('./spent.cjs');

const WAITING = 500; // energy in piles and containers within NEAR of a home's sources that counts as waiting
const NEAR = 2;

const beside = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) <= NEAR;

/** The energy that lies in piles and containers at the sources of `room`. @param {any[]} objects */
function atSources(objects, room) {
  const here = objects.filter((o) => o.room === room);
  const sources = here.filter((o) => o.type === 'source');
  return here.filter((o) => (o.type === 'energy' || o.type === 'container') && sources.some((s) => beside(s, o)))
    .reduce((sum, o) => sum + (o.type === 'energy' ? o.energy : o.store?.energy || 0), 0);
}

/** Keeps the counts of one home. `add` takes one tick: the energy into the controller and the energy waiting. */
function counter() {
  let ticks = 0;
  let energy = 0;
  let stalled = 0;
  let longest = 0;
  return {
    add(into, waiting) {
      ticks++;
      energy += into;
      stalled = into === 0 && waiting >= WAITING ? stalled + 1 : 0;
      longest = Math.max(longest, stalled);
    },
    result: () => ({ perTick: Number((ticks ? energy / ticks : 0).toFixed(2)), longestStall: longest }),
  };
}

/** Call `tick` after every tick of the run, and `result` at its end. @param {string[]} homes */
function createStall(server, homes, from) {
  const read = roomReader(server, homes);
  const counts = Object.fromEntries(homes.map((room) => [room, counter()]));
  async function tick(i) {
    const { objects, events } = await read();
    if (i < from) return;
    for (const room of homes) {
      const controller = objects.find((o) => o.type === 'controller' && o.room === room);
      // The log of all rooms is one list: the upgraders stand in the room of the controller they upgrade.
      const own = new Set(objects.filter((o) => o.type === 'creep' && o.room === room).map((o) => String(o._id)));
      const into = controller ? events.filter((e) => e.event === EVENT.upgrade && own.has(String(e.objectId))).reduce((sum, e) => sum + e.data.energySpent, 0) : 0;
      counts[room].add(into, atSources(objects, room));
    }
  }
  return { tick, result: () => Object.fromEntries(homes.map((room) => [room, counts[room].result()])) };
}

module.exports = { WAITING, atSources, counter, createStall };
