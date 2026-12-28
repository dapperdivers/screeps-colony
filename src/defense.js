// Towers fight first. Safe mode is limited, so it is the last resort.
const THREAT_RANGE = 8; // how close to the spawn an armed hostile counts as a danger
const RAMPART_MIN = 10000; // hits a rampart gets before anything else is repaired: a new one has 1 and soon decays
// Hits ramparts are kept at. Raiders with 1,000 damage per tick need 100 ticks for that. A tower gives 80 per energy.
const RAMPART_HITS = 100000;
// Above RAMPART_MIN they rise by one repair in this many ticks. Faster starves the upgraders after a raid.
const RAMPART_EVERY = 25;
const ROAD_REPAIR = 0.6; // share of its hits under which a tower repairs a road, before a road worker is sent for it

/** @param {Room} room */
function run(room) {
  const hostiles = room.find(FIND_HOSTILE_CREEPS);
  /** @type {StructureTower[]} */
  const towers = room.find(FIND_MY_STRUCTURES, { filter: (s) => s.structureType === STRUCTURE_TOWER });
  const target = pickTarget(room, towers, hostiles);
  for (const tower of towers) runTower(room, tower, hostiles, target);
  if (needsSafeMode(room, towers, hostiles)) room.controller.activateSafeMode();
}

const range = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

// Whether this creep can hurt others now. Scouts, miners and haulers can't.
/** @param {Creep} creep */
const armed = (creep) => creep.getActiveBodyparts(ATTACK) + creep.getActiveBodyparts(RANGED_ATTACK) > 0;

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
  const loaded = towers.filter((t) => t.store[RESOURCE_ENERGY] >= TOWER_ENERGY_COST);
  if (loaded.length === 0 || hostiles.length === 0) return null;
  const rated = hostiles.map((hostile) => {
    const damage = loaded.reduce((n, t) => n + towerDamage(range(t.pos, hostile.pos)), 0);
    return { hostile, net: damage - healing(hostile, hostiles) };
  });
  const killable = rated.filter(({ net }) => net > 0).sort((a, b) => a.hostile.hits / a.net - b.hostile.hits / b.net);
  if (killable.length > 0) return killable[0].hostile;
  const spawn = room.find(FIND_MY_SPAWNS)[0];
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
  // Walls and ramparts can take millions of hits, so they would empty the tower for good.
  // A road loses 100 hits at a time and a shot gives back up to 800, so it waits until the shot isn't wasted.
  const damaged = tower.pos.findClosestByRange(FIND_STRUCTURES, {
    filter: (s) =>
      s.hits < (s.structureType === STRUCTURE_ROAD ? s.hitsMax * ROAD_REPAIR : s.hitsMax) &&
      s.structureType !== STRUCTURE_WALL && s.structureType !== STRUCTURE_RAMPART,
  });
  if (damaged) tower.repair(damaged);
  else if (weakest && Game.time % RAMPART_EVERY === 0) tower.repair(weakest);
}

// Whether creeps that can dismantle are at the spawn. Any miner has WORK too, so one that is only near it counts once
// the spawn has lost hits or its rampart is under attack. Ramparts are rarely at full hits, so those say nothing.
/**
 * @param {Room} room
 * @param {StructureSpawn} spawn
 * @param {Creep[]} close
 */
function dismantled(room, spawn, close) {
  const workers = close.filter((h) => h.getActiveBodyparts(WORK) > 0);
  if (workers.length === 0) return false;
  if (spawn.hits < spawn.hitsMax || workers.some((h) => spawn.pos.inRangeTo(h, 1))) return true;
  const ramparts = room.find(FIND_MY_STRUCTURES, {
    filter: (s) => s.structureType === STRUCTURE_RAMPART && spawn.pos.isEqualTo(s.pos),
  });
  return ramparts.some(({ id }) => room.getEventLog().some((e) => e.event === EVENT_ATTACK && e.data.targetId === id));
}

// Whether the spawn is about to be lost: fighters or dismantlers are close, and the towers are empty or too weak to stop them.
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
  const close = hostiles.filter((h) => spawn.pos.inRangeTo(h, THREAT_RANGE));
  if (!close.some(armed) && !dismantled(room, spawn, close)) return false;
  const loaded = towers.some((t) => t.store[RESOURCE_ENERGY] >= TOWER_ENERGY_COST);
  return !loaded || spawn.hits < spawn.hitsMax / 2;
}

module.exports = { run, armed, pickTarget, towerDamage };
