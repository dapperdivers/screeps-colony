// Digs the room's mineral and carries it to the terminal itself: on the ground it would decay as fast as it is dug.
const economy = require('economy');
const market = require('market');
const totals = require('totals');

const MAX_UNITS = 4; // of WORK, CARRY and MOVE: 800 energy
const ENOUGH = 5000; // mineral in the terminal that is still to be sold: no use in digging more
const LAST_TRIP = 4; // ticks per tile a loaded creep keeps for its last way to the terminal

/** @param {Room} room */
const depositOf = (room) => room.find(FIND_MINERALS)[0];

/** @param {Creep} creep */
function run(creep) {
  const deposit = depositOf(creep.room);
  const terminal = market.terminalOf(creep.room);
  const load = deposit ? creep.store[deposit.mineralType] || 0 : 0;
  if (!deposit || !terminal || (!load && !deposit.mineralAmount)) return retire(creep);
  const dying = creep.ticksToLive <= LAST_TRIP * creep.pos.getRangeTo(terminal) + 10;
  const full = creep.store.getFreeCapacity() < creep.getActiveBodyparts(WORK);
  if (load && (creep.memory.working || full || dying || !deposit.mineralAmount)) {
    creep.memory.working = true; // until it is empty
    const result = creep.transfer(terminal, deposit.mineralType);
    if (result === ERR_NOT_IN_RANGE) creep.moveTo(terminal, { reusePath: 10 });
    return;
  }
  creep.memory.working = false;
  if (!creep.pos.isNearTo(deposit)) creep.moveTo(deposit, { reusePath: 10 });
  else creep.harvest(deposit); // refused while the extractor cools down
}

// Nothing left to dig, or nowhere to bring it.
/** @param {Creep} creep */
function retire(creep) {
  const spawn = economy.workingSpawns(creep.room)[0]; // one that is off can't recycle
  if (spawn && totals.recycle(spawn, creep) === ERR_NOT_IN_RANGE) creep.moveTo(spawn, { reusePath: 10 });
}

// One creep, while the market says that our mineral pays, and there is some.
/**
 * @param {Room} room
 * @param {number} capacity
 */
function next(room, capacity) {
  const known = market.record(room.name);
  if (!known || !known.mine) return null;
  const deposit = depositOf(room);
  const terminal = market.terminalOf(room);
  if (!deposit || !(deposit.mineralAmount > 0) || !terminal || terminal.store[deposit.mineralType] >= ENOUGH) return null;
  if (!room.find(FIND_MY_STRUCTURES).some((s) => s.structureType === STRUCTURE_EXTRACTOR)) return null;
  if (room.find(FIND_MY_CREEPS).some((c) => c.memory.role === 'mineral')) return null;
  const units = Math.min(MAX_UNITS, Math.floor(capacity / 200));
  return { role: 'mineral', body: [WORK, CARRY, MOVE].flatMap((part) => economy.repeat(part, units)) };
}

module.exports = { run, next };
