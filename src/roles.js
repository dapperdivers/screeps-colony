// What each creep does. Every role alternates: fill up, then spend.
function run(creep) {
  if (creep.memory.working && creep.store[RESOURCE_ENERGY] === 0) creep.memory.working = false;
  if (!creep.memory.working && creep.store.getFreeCapacity() === 0) creep.memory.working = true;
  if (!creep.memory.working) {
    if (creep.memory.role === 'builder' && pickUpNearest(creep)) return;
    return harvest(creep);
  }

  if (creep.memory.role === 'harvester' && deliver(creep)) return;
  if (creep.memory.role === 'builder' && build(creep)) return;
  upgrade(creep);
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

// Energy on the ground decays, so builders use it before they mine.
/** @param {Creep} creep */
function pickUpNearest(creep) {
  const pile = creep.pos.findClosestByPath(FIND_DROPPED_RESOURCES, {
    filter: (r) => r.resourceType === RESOURCE_ENERGY && r.amount >= 50,
  });
  if (!pile) return false;
  if (creep.pickup(pile) === ERR_NOT_IN_RANGE) creep.moveTo(pile, { reusePath: 10 });
  return true;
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
