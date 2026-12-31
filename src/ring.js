// The third ring: rooms further out than those behind the neighbors, which a home mines only while CPU is spare
// (remote.nextRing). They come from what the explorer wrote down (scouting.js), as nobody of a home has been there.
// Their record in Memory.remote[home] has `ring`: the rooms on the way, home and the room itself included. What asks which
// rooms are near (settle.js, far.js, minesBehind) skips such a record, so a room of the ring is claimed as if nobody mined it.
const scouting = require('scouting');

const STEPS = 3; // from the nearest home at most

// Whether a room may join the ring of the home that its way starts at.
/** @param {string} home @param {string} name @param {any} seen its record of the scouting */
function joins(home, name, seen) {
  if (!seen.seen || !seen.controller || !(seen.sources > 0) || seen.reserved || scouting.closed(seen)) return false;
  return Array.isArray(seen.way) && seen.way[0] === home && seen.way.length > 3 && seen.way.length <= STEPS + 1 && seen.way[seen.way.length - 1] === name;
}

// Whether a home knows the room by itself, and so mines it without the ring.
/** @param {string} name */
const known = (name) => Object.values(Memory.remote).some((rooms) => rooms[name] && !rooms[name].ring);

// Adds the rooms of the ring to what the home knows, and drops those that are out of it. While creeps for a room live its record
// stays, also once the room is ours: they are handed over there (remote.act).
/**
 * @param {string} home
 * @param {Record<string, any>} rooms Memory.remote of the home
 * @param {boolean} open whether the home mines the ring now
 */
function list(home, rooms, open) {
  for (const name in rooms) {
    const { ring } = rooms[name];
    if (!ring) continue;
    const seen = Memory.scouting?.[name];
    const same = seen && (!seen.way || seen.way.join() === ring.join());
    if (open && same && !known(name)) continue;
    if (!Object.values(Game.creeps).some((c) => c.memory.home === home && c.memory.room === name)) delete rooms[name];
  }
  if (!open) return;
  for (const [name, seen] of Object.entries(Memory.scouting || {})) {
    if (rooms[name] || !joins(home, name, seen) || known(name) || !scouting.clear(rooms, seen.way)) continue;
    // Code from before the ring takes the record for one behind a neighbor, and throws if it doesn't know that one.
    const via = seen.way[seen.way.length - 2];
    if (!rooms[via]) continue;
    rooms[name] = { scouts: 0, via, ring: [...seen.way], controller: { x: seen.x, y: seen.y } };
  }
}

module.exports = { list };
