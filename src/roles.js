// What each creep does. Miners and upgraders park; the others alternate: fill up, then spend.
const economy = require('economy');

/** @param {Creep} creep */
function run(creep) {
  if (creep.memory.role === 'miner') return harvest(creep);
  if (creep.memory.role === 'upgrader') return upgradeAtPile(creep);
  if (creep.memory.working && creep.store[RESOURCE_ENERGY] === 0) creep.memory.working = false;
  if (!creep.memory.working && creep.store.getFreeCapacity() === 0) creep.memory.working = true;

  if (creep.memory.role === 'hauler') return creep.memory.working ? haul(creep) : collect(creep);
  if (creep.memory.role === 'builder') {
    if (creep.room.find(FIND_MY_CONSTRUCTION_SITES).length === 0) return upgradeAtPile(creep);
    return creep.memory.working ? build(creep) : pickUpNearest(creep);
  }
  // The harvester restarts a colony that has no miner or no hauler, so it depends on no other creep.
  if (!creep.memory.working) return harvest(creep);
  if (!deliver(creep)) upgrade(creep);
}

// Fill up from what the miner dropped at this hauler's source.
/** @param {Creep} creep */
function collect(creep) {
  const source = Game.getObjectById(/** @type {Id<Source>} */ (creep.memory.source));
  if (!source) return pickUpNearest(creep);
  const piles = source.pos.findInRange(FIND_DROPPED_RESOURCES, 2, { filter: (r) => r.resourceType === RESOURCE_ENERGY });
  const pile = piles.sort((a, b) => b.amount - a.amount)[0];
  if (pile) return pickUp(creep, pile);
  if (creep.store[RESOURCE_ENERGY] > 0) creep.memory.working = true; // nothing left here: deliver what we have
  else if (!creep.pos.inRangeTo(source, 3)) creep.moveTo(source, { range: 3, reusePath: 10 });
}

// The spawn and extensions first. The rest is dropped beside the controller, for the upgraders.
/** @param {Creep} creep */
function haul(creep) {
  if (deliver(creep)) return;
  const spot = economy.dropSpot(creep.room);
  if (creep.pos.isEqualTo(spot)) creep.drop(RESOURCE_ENERGY);
  else creep.moveTo(spot, { reusePath: 10 });
}

/**
 * @param {Creep} creep
 * @param {Resource} pile
 */
function pickUp(creep, pile) {
  if (creep.pickup(pile) === ERR_NOT_IN_RANGE) creep.moveTo(pile, { reusePath: 10 });
}

/** @param {Creep} creep */
function pickUpNearest(creep) {
  const pile = creep.pos.findClosestByPath(FIND_DROPPED_RESOURCES, {
    filter: (r) => r.resourceType === RESOURCE_ENERGY && r.amount >= 50,
  });
  if (pile) pickUp(creep, pile);
}

// Stands beside the drop spot, never on it, and refills in the same tick as it upgrades.
/** @param {Creep} creep */
function upgradeAtPile(creep) {
  const spot = economy.dropSpot(creep.room);
  // moveTo does nothing when the target is the creep's own tile, so step off the spot towards the controller.
  if (creep.pos.isEqualTo(spot)) creep.moveTo(creep.room.controller, { range: 1 });
  else if (creep.pos.getRangeTo(spot) !== 1) creep.moveTo(spot, { range: 1, reusePath: 10 });
  if (creep.store[RESOURCE_ENERGY] > 0) creep.upgradeController(creep.room.controller);
  if (creep.store[RESOURCE_ENERGY] <= creep.getActiveBodyparts(WORK) && creep.pos.isNearTo(spot)) {
    const pile = economy.dropPile(creep.room);
    if (pile) creep.pickup(pile);
  }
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

// Who gets energy: a tower under attack comes first. In peace a tower that is half full waits for the spawn.
/** @param {Creep} creep */
function deliver(creep) {
  /** @type {(StructureSpawn | StructureExtension | StructureTower)[]} */
  const hungry = creep.room.find(FIND_MY_STRUCTURES, {
    filter: (s) =>
      (s.structureType === STRUCTURE_SPAWN ||
        s.structureType === STRUCTURE_EXTENSION ||
        s.structureType === STRUCTURE_TOWER) &&
      s.store.getFreeCapacity(RESOURCE_ENERGY) > 0,
  });
  const towers = hungry.filter((s) => s.structureType === STRUCTURE_TOWER);
  const urgent = hungry.filter(
    (s) => s.structureType !== STRUCTURE_TOWER || s.store[RESOURCE_ENERGY] < s.store.getCapacity(RESOURCE_ENERGY) / 2,
  );
  const attacked = towers.length > 0 && creep.room.find(FIND_HOSTILE_CREEPS).length > 0;
  const target =
    (attacked && creep.pos.findClosestByPath(towers)) ||
    creep.pos.findClosestByPath(urgent) ||
    creep.pos.findClosestByPath(towers);
  if (!target) return false;
  if (creep.transfer(target, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) creep.moveTo(target, { reusePath: 10 });
  return true;
}

/** @param {Creep} creep */
function build(creep) {
  // The tower protects everything else, so it is built first.
  const site =
    creep.pos.findClosestByPath(FIND_MY_CONSTRUCTION_SITES, { filter: (s) => s.structureType === STRUCTURE_TOWER }) ||
    creep.pos.findClosestByPath(FIND_MY_CONSTRUCTION_SITES);
  if (!site) return false;
  if (creep.build(site) === ERR_NOT_IN_RANGE) creep.moveTo(site, { range: 3, reusePath: 10 });
  return true;
}

function upgrade(creep) {
  const controller = creep.room.controller;
  if (creep.upgradeController(controller) === ERR_NOT_IN_RANGE) {
    creep.moveTo(controller, { range: 3, reusePath: 10 });
  }
}

module.exports = { run };
