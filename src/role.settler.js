// The settler walks to a room we claimed and is a builder there: recovery.js has builders mine for a missing spawn and
// build it. `settles` in its memory says which room it was sent to, so home can still count it.
const remote = require('remote');
const { bodyFor, CARRYING_UNIT } = require('role.builder');

const SETTLERS = 4;

/** @param {Creep} creep */
function run(creep) {
  const { home, room } = creep.memory;
  const lost = !remote.owned(room);
  // On an exit tile the game would move it back to the room it came from.
  if (creep.room.name === (lost ? home : room) && !remote.nearExit(creep.pos)) {
    creep.memory.role = 'builder';
    for (const key of ['home', 'room', 'last', 'stuck', 'detour']) delete creep.memory[key];
    if (lost) delete creep.memory.settles;
    return;
  }
  remote.travel(creep, lost || remote.shutTo(home, room) ? -1 : 1);
}

/**
 * @param {string} room
 * @param {any} record
 * @param {Creep[]} creeps
 * @param {number} capacity
 */
function next(room, record, creeps, capacity) {
  const body = bodyFor(capacity, CARRYING_UNIT);
  // One that dies before the next one arrives doesn't count.
  const ahead = 3 * body.length + record.controller.distance;
  const alive = creeps.filter((c) => c.memory.settles === room && !(c.ticksToLive <= ahead));
  return alive.length < SETTLERS ? { role: 'settler', room, settles: room, body } : null;
}

module.exports = { run, next };
