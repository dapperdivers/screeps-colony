// Towers fight first. Safe mode is limited, so it is the last resort.
const THREAT_RANGE = 8; // how close to the spawn an armed hostile counts as a danger

/** @param {Room} room */
function run(room) {
  const hostiles = room.find(FIND_HOSTILE_CREEPS);
  /** @type {StructureTower[]} */
  const towers = room.find(FIND_MY_STRUCTURES, { filter: (s) => s.structureType === STRUCTURE_TOWER });
  for (const tower of towers) runTower(tower, hostiles);
  if (needsSafeMode(room, towers, hostiles)) room.controller.activateSafeMode();
}

/**
 * @param {StructureTower} tower
 * @param {Creep[]} hostiles
 */
function runTower(tower, hostiles) {
  const energy = tower.store[RESOURCE_ENERGY];
  if (energy < TOWER_ENERGY_COST) return;
  // A tower hits hardest up close, so the nearest one takes the most damage.
  const hostile = tower.pos.findClosestByRange(hostiles);
  if (hostile) return tower.attack(hostile);
  const wounded = tower.pos.findClosestByRange(FIND_MY_CREEPS, { filter: (c) => c.hits < c.hitsMax });
  if (wounded) return tower.heal(wounded);
  // Half the energy stays in reserve for the next raid.
  if (energy - TOWER_ENERGY_COST < tower.store.getCapacity(RESOURCE_ENERGY) / 2) return;
  // Walls and ramparts can take millions of hits, so they would empty the tower for good.
  const damaged = tower.pos.findClosestByRange(FIND_STRUCTURES, {
    filter: (s) =>
      s.hits < s.hitsMax && s.structureType !== STRUCTURE_WALL && s.structureType !== STRUCTURE_RAMPART,
  });
  if (damaged) tower.repair(damaged);
}

// Whether the spawn is about to be lost: fighters are close, and the towers are empty or too weak to stop them.
/**
 * @param {Room} room
 * @param {StructureTower[]} towers
 * @param {Creep[]} hostiles
 */
function needsSafeMode(room, towers, hostiles) {
  const c = room.controller;
  if (!(c.safeModeAvailable > 0) || c.safeMode || c.safeModeCooldown) return false;
  const spawn = room.find(FIND_MY_SPAWNS)[0];
  if (!spawn) return false;
  const armed = (h) => h.getActiveBodyparts(ATTACK) + h.getActiveBodyparts(RANGED_ATTACK) > 0;
  if (!hostiles.some((h) => spawn.pos.inRangeTo(h, THREAT_RANGE) && armed(h))) return false;
  const loaded = towers.some((t) => t.store[RESOURCE_ENERGY] >= TOWER_ENERGY_COST);
  return !loaded || spawn.hits < spawn.hitsMax / 2;
}

module.exports = { run };
