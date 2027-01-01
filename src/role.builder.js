// The builder builds, and upgrades for a while without a site. When to order one, and how big.
const { pickUpNearest } = require('energy');
const economy = require('economy');
const upgrader = require('role.upgrader');
const { UNIT } = require('role.harvester');
const remote = require('remote');
const totals = require('totals');

// Ticks a builder stays without a site before it is recycled. More than the 50 between two planner runs.
const MAX_IDLE = 100;
const MAX_BUILDERS = 4;
const PLENTY_BUILDERS = 8; // while PLENTY waits at the controller: 4 can't spend what remote mining brings
const TOWER_BUILDERS = 3; // while a tower is unbuilt
const EARLY_BUILDERS = 2; // of those, ordered ahead of more haulers while nothing protects the room
// 300 energy. Builders spend their time walking, so they carry two loads for each WORK.
const CARRYING_UNIT = [WORK, CARRY, CARRY, MOVE, MOVE];
const MAX_UNITS = 3;

/** @param {Creep} creep */
function run(creep) {
  if (creep.room.find(FIND_MY_CONSTRUCTION_SITES).length === 0) return idle(creep);
  creep.memory.idle = 0;
  return creep.memory.working ? build(creep) : pickUpNearest(creep);
}

// A builder without work upgrades for a while. Then it is recycled: it has one WORK and takes an upgrader's place.
/** @param {Creep} creep */
function idle(creep) {
  creep.memory.idle = (creep.memory.idle || 0) + 1;
  const spawn = economy.workingSpawns(creep.room)[0]; // one that is off can't recycle
  if (creep.memory.idle <= MAX_IDLE || !spawn) return upgrader.run(creep);
  if (totals.recycle(spawn, creep) === ERR_NOT_IN_RANGE) creep.moveTo(spawn, { reusePath: 10 });
}

/** @param {Creep} creep */
function build(creep) {
  // The tower protects everything else, so it is built first. A rampart takes one energy. Then containers, also when
  // one has to be replaced while extensions are waiting. Then a second spawn: it is worth more than the extensions,
  // and with 40 of their sites it would come last. Of the rest the site that is furthest along: only a finished
  // one is of use.
  // At level 2 beside good neighbors, and while there is a neighbor to race for, extensions come before all of these (remote.racing).
  const first = (type) => creep.pos.findClosestByPath(FIND_MY_CONSTRUCTION_SITES, { filter: (s) => s.structureType === type });
  const furthest = (sites) => sites.sort((a, b) => b.progress - a.progress)[0];
  const extension =
    remote.racing(creep.room) &&
    furthest(creep.room.find(FIND_MY_CONSTRUCTION_SITES, { filter: (s) => s.structureType === STRUCTURE_EXTENSION }));
  const site =
    extension ||
    first(STRUCTURE_TOWER) ||
    first(STRUCTURE_RAMPART) ||
    first(STRUCTURE_CONTAINER) ||
    first(STRUCTURE_SPAWN) ||
    furthest(creep.room.find(FIND_MY_CONSTRUCTION_SITES));
  if (!site) return false;
  if (creep.build(site) === ERR_NOT_IN_RANGE) creep.moveTo(site, { range: 3, reusePath: 10 });
  return true;
}

// Without its tower the colony has no defense, so these don't wait for the second source. The cheap body gets
// them started sooner: with the other one the raid scenario arrives before the tower is up.
/**
 * @param {ReturnType<typeof import('survey').survey>} colony
 * @param {number} capacity
 */
function forTower(colony, capacity) {
  if (!(colony.towerSite && colony.builders < TOWER_BUILDERS)) return null;
  return { role: 'builder', body: bodyFor(capacity, UNIT) };
}

// Without safe mode the first tower can't wait for all of a source's miners and haulers: a raid comes before it is up
// (#235). Only once one miner and hauler work, or nothing feeds the colony. A later tower can wait.
/**
 * @param {ReturnType<typeof import('survey').survey> & { unprotected?: boolean }} colony
 * @param {number} capacity
 * @param {boolean} supplied
 */
function firstTower(colony, capacity, supplied) {
  if (!(supplied && colony.unprotected && colony.builders < EARLY_BUILDERS)) return null;
  return forTower(colony, capacity);
}

/**
 * @param {ReturnType<typeof import('survey').survey>} colony
 * @param {number} capacity
 * @param {boolean} plenty more than the colony spends waits at the controller
 */
function more(colony, capacity, plenty) {
  // A young home's builders are small, and in a crowded colony each costs CPU that the neighbors' crews need (#365).
  const small = colony.level < 4 && remote.crowded();
  if (!(colony.hasSites && colony.builders < (plenty && !small ? PLENTY_BUILDERS : MAX_BUILDERS))) return null;
  return { role: 'builder', body: bodyFor(capacity, CARRYING_UNIT) };
}

/**
 * @param {number} energy
 * @param {BodyPartConstant[]} unit
 */
function bodyFor(energy, unit) {
  const cost = unit.reduce((n, part) => n + (part === WORK ? 100 : 50), 0);
  const units = Math.min(Math.floor(energy / cost), MAX_UNITS);
  let body = [];
  for (let i = 0; i < units; i++) body = body.concat(unit);
  return body;
}

module.exports = { run, forTower, firstTower, more, bodyFor };
