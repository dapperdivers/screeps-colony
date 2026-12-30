// The remote haulers of a home are one pool: none belongs to a source. One that has unloaded goes where the most energy
// waits for the way it takes, and they are ordered for the home's total, so nothing is rounded up per source. Only the
// arithmetic: remote.js knows the rooms.
const economy = require('economy');

// Share of the CARRY that the sources would need one by one. The pool evens out what a crew of its own waits for.
const LEAN = 0.85;
const LAST_TRIP = 20; // ticks a hauler must have left beyond the way there and back

/**
 * @typedef {{ id: string, room: string, distance: number, waiting: number, rate: number, coming: number }} Load
 *   a source: what lies there, what is mined per tick, and what the empty haulers on the way there can carry
 */

// What a source offers a hauler that sets out now: what lies there and is mined until it arrives, less what the empty
// haulers ahead of it take.
/** @param {Load} load */
const offer = (load) => load.waiting + load.rate * load.distance - load.coming;

// The nearest source with a whole load for a hauler that sets out now. If none has one, the source whose crew is furthest
// behind, measured in round trips: going by energy per tick, all of them waited at the nearest source.
/**
 * @param {Load[]} loads
 * @param {number} room energy the hauler can carry
 * @param {number} ticksToLive
 * @returns {Load | undefined} none when it is too old for all of them
 */
function choose(loads, room, ticksToLive) {
  const able = loads.filter((l) => ticksToLive >= 2 * l.distance + LAST_TRIP).sort((a, b) => a.distance - b.distance);
  const behind = (l) => offer(l) / Math.max(1, l.rate * 2 * l.distance);
  return able.find((l) => offer(l) >= room) || able.reduce((a, b) => (a && behind(a) >= behind(b) ? a : b), undefined);
}

// What each source still lacks, in their order, and no more in all than the pool lacks: one source's haulers serve the
// others too. A source that nobody mines needs none.
/**
 * @template {{ distance: number, rate: number, staffed: boolean, own: number }} T
 * @param {T[]} sources
 * @param {number} carry
 * @returns {(T & { carry: number })[]}
 */
function share(sources, carry) {
  const need = (s) => (s.staffed ? economy.carryNeeded(s.distance, s.rate) : 0);
  const lean = sources.filter((s) => s.staffed).length > 1 ? LEAN : 1;
  let missing = Math.max(0, Math.ceil(lean * sources.reduce((n, s) => n + need(s), 0)) - carry);
  return sources.map((source) => {
    const part = Math.min(missing, Math.max(0, need(source) - source.own));
    missing -= part;
    return { ...source, carry: need(source) - part };
  });
}

module.exports = { choose, share };
