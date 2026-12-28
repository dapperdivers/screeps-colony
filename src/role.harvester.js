// The harvester restarts a colony: it harvests and delivers by itself. When to order one, and how big.
const { deliver } = require('delivery');

const ENOUGH_HAULERS = 4; // from here on the spawn can do without the harvester
const UNIT = [WORK, CARRY, MOVE]; // 200 energy

/** @param {Creep} creep */
function run(creep) {
  // The harvester restarts a colony that has no miner or no hauler, so it depends on no other creep.
  if (!creep.memory.working) return harvest(creep);
  if (startsLevel2(creep.room) || !deliver(creep)) upgrade(creep);
}

// Whether the harvester's energy should go to the controller. Level 1 needs only 200 energy, but the haulers bring none
// there while the spawn is hungry, and it stays hungry until all sources are filled.
/** @param {Room} room */
function startsLevel2(room) {
  if (room.controller.level > 1) return false;
  return room.find(FIND_MY_CREEPS, { filter: (c) => c.memory.role === 'hauler' }).length >= ENOUGH_HAULERS;
}

function harvest(creep) {
  let source = Game.getObjectById(creep.memory.source);
  if (!source) {
    source = leastUsedSource(creep.room);
    if (!source) return;
    creep.memory.source = source.id;
  }
  if (creep.harvest(source) === ERR_NOT_IN_RANGE) creep.moveTo(source, { reusePath: 10 });
}

function leastUsedSource(room) {
  const used = {};
  for (const c of room.find(FIND_MY_CREEPS)) used[c.memory.source] = (used[c.memory.source] || 0) + 1;
  return room.find(FIND_SOURCES).sort((a, b) => (used[a.id] || 0) - (used[b.id] || 0))[0];
}

function upgrade(creep) {
  const controller = creep.room.controller;
  if (creep.upgradeController(controller) === ERR_NOT_IN_RANGE) {
    creep.moveTo(controller, { range: 3, reusePath: 10 });
  }
}

// No energy arrives unless one source has both a miner and a hauler. The harvester does both jobs for 200 energy,
// which the spawn regenerates by itself, so the colony restarts from nothing.
/**
 * @param {ReturnType<typeof import('survey').survey>} colony
 * @param {boolean} supplied
 */
function restart(colony, supplied) {
  return !supplied && colony.harvesters === 0 ? { role: 'harvester', body: UNIT } : null;
}

module.exports = { run, harvest, restart, UNIT };
