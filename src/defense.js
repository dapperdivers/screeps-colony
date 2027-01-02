// Towers fight first. Safe mode is limited, so it is the last resort.
const situation = require('situation');
const economy = require('economy');
const { THREAT_RANGE, armed } = situation;
const RAMPART_MIN = 10000; // hits a rampart gets before anything else is repaired: a new one has 1 and soon decays
// Hits ramparts are kept at. Raiders with 1,000 damage per tick need 100 ticks for that. A tower gives 80 per energy.
const RAMPART_HITS = 100000;
// Above RAMPART_MIN they rise by one repair in this many ticks. Faster starves the upgraders after a raid.
const RAMPART_EVERY = 25;
// A hostile with CLAIM this close to the controller. Safe mode has to be on before it stands beside it (#235).
const CLAIM_RANGE = 3;
// Creeps repair the containers for a fraction of the energy, so a tower only does below this share of their hits.
const CONTAINER_WORN = 0.5;

// Walls and ramparts can take millions of hits, so they would empty the tower for good.
/** @param {Structure} s */
function worn(s) {
  if (s.structureType === STRUCTURE_WALL || s.structureType === STRUCTURE_RAMPART) return false;
  return s.hits < s.hitsMax * (s.structureType === STRUCTURE_CONTAINER ? CONTAINER_WORN : 1);
}

/** @param {Room} room */
function run(room) {
  const hostiles = room.find(FIND_HOSTILE_CREEPS);
  /** @type {StructureTower[]} */
  const towers = room.find(FIND_MY_STRUCTURES, { filter: (s) => s.structureType === STRUCTURE_TOWER });
  const target = pickTarget(room, towers, hostiles);
  for (const tower of towers) runTower(room, tower, hostiles, target);
  if (needsSafeMode(room, hostiles, towers, target)) room.controller.activateSafeMode();
}

const range = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

// What a tower's shot does at this distance.
/** @param {number} distance */
function towerDamage(distance) {
  const far = Math.min(Math.max(distance, TOWER_OPTIMAL_RANGE), TOWER_FALLOFF_RANGE) - TOWER_OPTIMAL_RANGE;
  return Math.floor(TOWER_POWER_ATTACK * (1 - (TOWER_FALLOFF * far) / (TOWER_FALLOFF_RANGE - TOWER_OPTIMAL_RANGE)));
}

// The most hits all hostiles together can give this one back in a tick.
/**
 * @param {Creep} hostile
 * @param {Creep[]} hostiles
 */
function healing(hostile, hostiles) {
  let total = 0;
  for (const healer of hostiles) {
    const distance = range(healer.pos, hostile.pos);
    if (distance > 3 || healer.getActiveBodyparts(HEAL) === 0) continue;
    for (const { type, hits, boost } of healer.body) {
      if (type !== HEAL || hits === 0) continue;
      const power = boost ? BOOSTS[HEAL][boost].heal : 1;
      total += power * (distance <= 1 ? HEAL_POWER : RANGED_HEAL_POWER);
    }
  }
  return total;
}

/** @param {StructureTower[]} towers */
const loadedOnly = (towers) => towers.filter((t) => t.store[RESOURCE_ENERGY] >= TOWER_ENERGY_COST);

// What one tick of these towers' shots takes from a hostile, after everything its healers can give back.
/**
 * @param {StructureTower[]} loaded
 * @param {Creep} hostile
 * @param {Creep[]} hostiles
 */
function netDamage(loaded, hostile, hostiles) {
  return loaded.reduce((n, t) => n + towerDamage(range(t.pos, hostile.pos)), 0) - healing(hostile, hostiles);
}

// All towers shoot at one hostile: the one that is dead first, counting what its healers can give back. Healers don't
// always manage that, so with none to kill they shoot at the best one anyway. Away from the spawn that may not take
// the energy they need when it comes closer.
/**
 * @param {Room} room
 * @param {StructureTower[]} towers
 * @param {Creep[]} hostiles
 * @returns {Creep | null}
 */
function pickTarget(room, towers, hostiles) {
  const loaded = loadedOnly(towers);
  if (loaded.length === 0 || hostiles.length === 0) return null;
  const rated = hostiles.map((hostile) => ({ hostile, net: netDamage(loaded, hostile, hostiles) }));
  const killable = rated.filter(({ net }) => net > 0).sort((a, b) => a.hostile.hits / a.net - b.hostile.hits / b.net);
  if (killable.length > 0) return killable[0].hostile;
  const spawn = economy.mainSpawn(room);
  const close = rated.filter(({ hostile }) => spawn && spawn.pos.inRangeTo(hostile, THREAT_RANGE));
  const spare = loaded.every((t) => t.store[RESOURCE_ENERGY] > t.store.getCapacity(RESOURCE_ENERGY) / 2);
  const worth = close.length > 0 ? close : spare ? rated : [];
  return worth.length > 0 ? worth.sort((a, b) => b.net - a.net)[0].hostile : null;
}

/**
 * @param {Room} room
 * @param {StructureTower} tower
 * @param {Creep[]} hostiles
 * @param {Creep | null} target
 */
function runTower(room, tower, hostiles, target) {
  const energy = tower.store[RESOURCE_ENERGY];
  if (energy < TOWER_ENERGY_COST) return;
  if (target) return tower.attack(target);
  // Half the energy stays in reserve while a hostile is in the room, also from healing.
  if (hostiles.length > 0 && energy <= tower.store.getCapacity(RESOURCE_ENERGY) / 2) return;
  const wounded = tower.pos.findClosestByRange(FIND_MY_CREEPS, { filter: (c) => c.hits < c.hitsMax });
  if (wounded) return tower.heal(wounded);
  // Half the energy stays in reserve for the next raid, and during one nothing is repaired.
  if (hostiles.length > 0) return;
  if (energy - TOWER_ENERGY_COST < tower.store.getCapacity(RESOURCE_ENERGY) / 2) return;
  const weakest = room
    .find(FIND_MY_STRUCTURES, { filter: (s) => s.structureType === STRUCTURE_RAMPART && s.hits < RAMPART_HITS })
    .sort((a, b) => a.hits - b.hits)[0];
  if (weakest && weakest.hits < RAMPART_MIN) return tower.repair(weakest);
  const damaged = tower.pos.findClosestByRange(FIND_STRUCTURES, { filter: worn });
  if (damaged) tower.repair(damaged);
  else if (weakest && Game.time % RAMPART_EVERY === 0) tower.repair(weakest);
}

// Whether a creep with CLAIM is about to block safe mode: attackController() beside the controller keeps it off for
// 1,000 ticks. The towers only stop one if they shoot at it this tick and that kills it.
/**
 * @param {Room} room
 * @param {Creep[]} hostiles
 * @param {StructureTower[]} towers
 * @param {Creep | null} target
 */
function claimerClose(room, hostiles, towers, target) {
  return hostiles.some(
    (h) =>
      h.getActiveBodyparts(CLAIM) > 0 &&
      range(h.pos, room.controller.pos) <= CLAIM_RANGE &&
      !(h === target && netDamage(loadedOnly(towers), h, hostiles) >= h.hits),
  );
}

// Safe mode can only be on in one room of ours, so one whose spawn is under threat goes before a controller.
const SOON = false;
/** @param {Room} room */
function spawnThreatenedElsewhere(room) {
  return Object.values(Game.rooms || {}).some(
    (other) => other !== room && other.controller && other.controller.my && situation.danger(other).threat === 'spawn',
  );
}

// Whether the spawn is about to be lost: fighters or dismantlers are close, and the towers are empty or too weak to stop
// them. Or whether safe mode itself is about to be taken away by a claimer.
/**
 * @param {Room} room
 * @param {Creep[]} hostiles
 * @param {StructureTower[]} towers
 * @param {Creep | null} target
 */
function needsSafeMode(room, hostiles, towers, target) {
  // The facts of this tick, never the posture that is held.
  const { protection, threat, defense, handled, fallen } = situation.danger(room);
  if (!(protection.charges > 0) || protection.ticks || protection.cooldown) return false;
  // A young far home: sooner than the usual rule, as by the time they are at its spawn the crew is dead, but not when its
  // own fighter wins (#400).
  if (fallen && !handled && SOON) return true;
  if (threat === 'spawn' && !handled) {
    const spawn = economy.mainSpawn(room);
    if (defense !== 'ready' || spawn.hits < spawn.hitsMax / 2) return true;
  }
  return !room.controller.upgradeBlocked && claimerClose(room, hostiles, towers, target) && !spawnThreatenedElsewhere(room);
}

module.exports = { run, armed, pickTarget, towerDamage };
