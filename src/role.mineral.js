// Digs the room's mineral. A digger parks at the deposit and a hauler carries: on the ground it would decay as fast as it
// is dug, so it goes from hand to hand.
const economy = require('economy');
const market = require('market');
const totals = require('totals');

const MAX_WORK = 7; // of the digger, which parks: one CARRY and one MOVE beside them, 800 energy
const MAX_LOADS = 2; // of two CARRY and one MOVE in its hauler: 300 energy. Twice that sold less (#283)
const ENOUGH = 5000; // mineral in the terminal that is still to be sold: no use in digging more
const LAST_TRIP = 4; // ticks per tile a loaded creep keeps for its last way to the terminal

/** @param {Room} room */
const depositOf = (room) => room.find(FIND_MINERALS)[0];

// The partner of a mineral creep: the digger's hauler, or the hauler's digger.
/** @param {Creep} creep @param {string} role */
const partner = (creep, role) => creep.room.find(FIND_MY_CREEPS).find((c) => c.memory.role === role && !c.spawning);

/** @param {Creep} creep */
function run(creep) {
  const deposit = depositOf(creep.room);
  const terminal = market.terminalOf(creep.room);
  const load = deposit ? creep.store[deposit.mineralType] || 0 : 0;
  if (!deposit || !terminal || (!load && !deposit.mineralAmount)) return retire(creep);
  if (creep.memory.role === 'mineralHauler') fetch(creep, deposit, terminal, load);
  else dig(creep, deposit, load);
}

// Parks at the deposit and digs. What it can't hold any more goes from hand to hand; while the hauler is away it waits.
/** @param {Creep} creep @param {Mineral} deposit @param {number} load */
function dig(creep, deposit, load) {
  if (!creep.pos.isNearTo(deposit)) {
    creep.moveTo(deposit, { reusePath: 10 });
    return;
  }
  const full = creep.store.getFreeCapacity() < creep.getActiveBodyparts(WORK);
  if (load && (full || !deposit.mineralAmount || creep.ticksToLive <= 2)) {
    const hauler = partner(creep, 'mineralHauler');
    if (hauler && creep.pos.isNearTo(hauler)) creep.transfer(hauler, deposit.mineralType);
  }
  // Refused while the extractor cools down, or while it is full.
  if (!full) creep.harvest(deposit);
}

// Waits beside the digger until another handful doesn't fit, and brings it to the terminal.
/** @param {Creep} creep @param {Mineral} deposit @param {StructureTerminal} terminal @param {number} load */
function fetch(creep, deposit, terminal, load) {
  const dying = creep.ticksToLive <= LAST_TRIP * creep.pos.getRangeTo(terminal) + 10;
  const full = creep.store.getFreeCapacity() < CARRY_CAPACITY;
  const digger = partner(creep, 'mineral');
  if (load && (creep.memory.working || full || dying || !digger)) {
    creep.memory.working = true; // until it is empty
    if (creep.transfer(terminal, deposit.mineralType) === ERR_NOT_IN_RANGE) creep.moveTo(terminal, { reusePath: 10 });
    return;
  }
  creep.memory.working = false;
  if (digger && !creep.pos.isNearTo(digger)) creep.moveTo(digger, { reusePath: 10 });
}

// Nothing left to dig, or nowhere to bring it.
/** @param {Creep} creep */
function retire(creep) {
  const spawn = economy.workingSpawns(creep.room)[0]; // one that is off can't recycle
  if (spawn && totals.recycle(spawn, creep) === ERR_NOT_IN_RANGE) creep.moveTo(spawn, { reusePath: 10 });
}

// A digger and then its hauler, while the market says that our mineral pays, and there is some.
/**
 * @param {Room} room
 * @param {number} capacity
 */
function next(room, capacity) {
  if (!(market.record(room.name) || {}).mine) return null;
  const deposit = depositOf(room);
  const terminal = market.terminalOf(room);
  if (!deposit || !(deposit.mineralAmount > 0) || !terminal || terminal.store[deposit.mineralType] >= ENOUGH) return null;
  if (!room.find(FIND_MY_STRUCTURES).some((s) => s.structureType === STRUCTURE_EXTRACTOR)) return null;
  const has = (role) => room.find(FIND_MY_CREEPS).some((c) => c.memory.role === role);
  if (!has('mineral')) {
    const work = Math.min(MAX_WORK, Math.floor((capacity - BODYPART_COST[CARRY] - BODYPART_COST[MOVE]) / BODYPART_COST[WORK]));
    return { role: 'mineral', body: [...economy.repeat(WORK, work), CARRY, MOVE] };
  }
  if (has('mineralHauler')) return null;
  const loads = Math.min(MAX_LOADS, Math.floor(capacity / (2 * BODYPART_COST[CARRY] + BODYPART_COST[MOVE])));
  return { role: 'mineralHauler', body: [...economy.repeat(CARRY, 2 * loads), ...economy.repeat(MOVE, loads)] };
}

module.exports = { MAX_LOADS, run, next };
