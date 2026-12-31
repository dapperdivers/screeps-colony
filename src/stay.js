// Home roles stay in their room. moveTo() may choose a path that leaves it over an exit tile, and a creep that got out
// does nothing but walk back. Forbidding such paths everywhere (maxRooms: 1) cost 2.4% of the controller energy (#139).
const remote = require('remote');

const HOME_ROLES = ['miner', 'hauler', 'upgrader', 'builder', 'harvester', 'mineral', 'mineralHauler'];

const onExit = ({ x, y }) => x === 0 || x === 49 || y === 0 || y === 49;

/** @param {Creep} creep */
function inOneRoom(creep) {
  const moveTo = creep.moveTo.bind(creep);
  creep.moveTo = /** @type {Creep['moveTo']} */ ((target, opts) => moveTo(target, { ...opts, maxRooms: 1 }));
}

// Runs before the creep's role. True when that is all for this tick.
/** @param {Creep} creep */
function run(creep) {
  const { memory, room } = creep;
  if (!HOME_ROLES.includes(memory.role)) return false;
  // Settlers and handed-over remote creeps get their home role on arrival, so theirs is the room they arrived in.
  if (memory.base && !remote.owned(memory.base)) {
    delete memory.base;
    delete memory.back;
  }
  if (!memory.base) {
    if (remote.owned(room.name)) memory.base = room.name;
    // Without a controller there is nothing a home role could do, and the upgraders' code would throw.
    return !room.controller;
  }
  if (room.name !== memory.base) {
    memory.back = true;
    creep.moveTo(new RoomPosition(25, 25, memory.base), { range: 20, reusePath: 10 });
    return true;
  }
  if (!memory.back) return false;
  // Back again. On an exit tile the game would move it out once more, unless it steps off now.
  if (onExit(creep.pos)) {
    creep.moveTo(new RoomPosition(25, 25, memory.base), { range: 20, reusePath: 0, maxRooms: 1 });
    return true;
  }
  // Until it is off the edge, its next path must not lead out again.
  if (remote.nearExit(creep.pos)) inOneRoom(creep);
  else delete memory.back;
  return false;
}

module.exports = { run };
