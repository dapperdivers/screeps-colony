// The remote haulers of a home are one pool: none belongs to a source. One that has unloaded goes where the most energy
// waits for the way it takes, and they are ordered for the home's total, so nothing is rounded up per source. Only the
// arithmetic: remote.js knows the rooms.
const economy = require('economy');

const LAST_TRIP = 20; // ticks a hauler must have left beyond the way there and back

/**
 * @typedef {{ id: string, room: string, distance: number, waiting: number, rate: number, coming: number }} Load
 *   a source: what lies there, what is mined per tick, and what the empty haulers on the way there can carry
 */

// The source whose trip brings a hauler the most energy per tick, counting what is mined until it arrives, less what the
// haulers ahead of it take. None when it is too old for all of them.
/**
 * @param {Load[]} loads
 * @param {number} room energy the hauler can carry
 * @param {number} ticksToLive
 * @returns {Load | undefined}
 */
function choose(loads, room, ticksToLive) {
  let best;
  let most = -Infinity;
  for (const load of loads) {
    if (ticksToLive < 2 * load.distance + LAST_TRIP) continue;
    const energy = Math.min(room, load.waiting + load.rate * load.distance - load.coming);
    // What is still missing on arrival has to be waited for.
    const wait = load.rate > 0 ? (room - energy) / load.rate : 0;
    const gain = load.rate > 0 ? room / (2 * load.distance + wait) : energy / (2 * load.distance);
    if (gain > most || (gain === most && best && load.id < best.id)) {
      most = gain;
      best = load;
    }
  }
  return best;
}

// Shares the pool's CARRY out over the sources, in their order: each gets what it needs, so what is missing is missing at
// the last ones. A source that nobody mines needs none.
/**
 * @template {{ distance: number, rate: number, staffed: boolean }} T
 * @param {T[]} sources
 * @param {number} carry
 * @returns {(T & { carry: number })[]}
 */
function share(sources, carry) {
  return sources.map((source) => {
    const part = source.staffed ? Math.min(carry, economy.carryNeeded(source.distance, source.rate)) : 0;
    carry -= part;
    return { ...source, carry: part };
  });
}

module.exports = { choose, share };
