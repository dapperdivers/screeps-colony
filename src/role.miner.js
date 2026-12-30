// The miner parks at its source. When to order one, and how big.
const economy = require('economy');
const hub = require('hub');
const remote = require('remote');
const { harvest } = require('role.harvester');

// Shares of its container's hits below which the miner repairs it: with the source empty that costs no harvest.
const MEND_EMPTY = 0.99;
const MEND_ALWAYS = 0.6; // above the tower's limit (defense.js), so the miner is first

// The first miner at a source stands on its container, so what it harvests falls in. The others stand beside it and hand
// their energy over, because every extra pile decays. While the container is being built, the first one builds it.
/** @param {Creep} creep */
function mine(creep) {
  const source = Game.getObjectById(/** @type {Id<Source>} */ (creep.memory.source));
  if (!source) return harvest(creep);
  if (mend(creep, source)) return;
  if (handOver(creep)) return void creep.harvest(source);
  const container = economy.sourceContainer(source);
  const site = container ? undefined : economy.sourceSite(source);
  const middle = container || site;
  if (!middle) return harvest(creep);
  if (creep.pos.isEqualTo(middle.pos)) {
    if (container) sendOn(creep, source, container);
    if (!site || !buildUnderneath(creep, site)) harvest(creep);
    return;
  }
  creep.harvest(source);
  const [holder] = middle.pos.lookFor(LOOK_CREEPS);
  if (!holder) creep.moveTo(middle, { reusePath: 10 });
  else if (!creep.pos.isNearTo(middle) || !creep.pos.isNearTo(source)) moveBeside(creep, source, middle.pos);
  else if (creep.store[RESOURCE_ENERGY] > 0 && !(container && holdsMore(creep, source))) {
    creep.transfer(container || holder, RESOURCE_ENERGY);
  }
}

// Puts what it holds into the source's link, if there is one, and what fell into the container once the source is empty.
/** @param {Creep} creep @param {Source} source @param {StructureContainer} container */
function sendOn(creep, source, container) {
  const link = hub.linkOf(source);
  if (!link) return;
  const next = HARVEST_POWER * creep.getActiveBodyparts(WORK);
  if (creep.store[RESOURCE_ENERGY] > 0 && (source.energy === 0 || creep.store.getFreeCapacity(RESOURCE_ENERGY) < next)) creep.transfer(link, RESOURCE_ENERGY);
  else if (source.energy === 0 && container.store[RESOURCE_ENERGY] > 0) creep.withdraw(container, RESOURCE_ENERGY);
}

// Whether it keeps its energy. Handing over costs CPU however little it is, so it waits until its store can't take two
// more ticks of mining (what doesn't fit falls on the ground) or the source is empty. Only with several rooms, where CPU
// runs short: on the normal maps from level 1 waiting cost 0.3% (#211).
/**
 * @param {Creep} creep
 * @param {Source} source
 */
function holdsMore(creep, source) {
  const next = 2 * HARVEST_POWER * creep.getActiveBodyparts(WORK);
  if (source.energy === 0 || creep.store.getFreeCapacity(RESOURCE_ENERGY) < next) return false;
  return Object.keys(Game.rooms).filter(remote.owned).length > 1;
}

// Walks to a free tile that touches both the source and its container. Without one, any tile at the source will do.
/**
 * @param {Creep} creep
 * @param {Source} source
 * @param {RoomPosition} middle
 */
function moveBeside(creep, source, middle) {
  const place = economy
    .openAround(creep.room, source.pos)
    .find((p) => p.isNearTo(middle) && p.lookFor(LOOK_CREEPS).length === 0);
  if (place) creep.moveTo(place, { reusePath: 10 });
  else creep.moveTo(source, { range: 1, reusePath: 10 });
}

// The miner on its source's container repairs it, if it has a CARRY. Harvesting and repairing don't fit into one tick.
// True when it repaired; otherwise it goes on as ever.
/**
 * @param {Creep} creep
 * @param {Source} source
 */
function mend(creep, source) {
  if (!creep.getActiveBodyparts(CARRY)) return false;
  const container = economy.sourceContainer(source);
  if (!container || !creep.pos.isEqualTo(container.pos)) return false;
  if (!(container.hits < container.hitsMax * (source.energy === 0 ? MEND_EMPTY : MEND_ALWAYS))) return false;
  // Without a spawn all energy is for the new one (recovery.js).
  if (creep.room.find(FIND_MY_SPAWNS).length === 0) return false;
  if (creep.store[RESOURCE_ENERGY] < creep.getActiveBodyparts(WORK)) {
    creep.withdraw(container, RESOURCE_ENERGY);
    return false;
  }
  return creep.repair(container) === OK;
}

// Gives what this miner holds to a hauler beside it. Energy that never touches the ground doesn't decay.
/** @param {Creep} creep */
function handOver(creep) {
  if (!creep.store[RESOURCE_ENERGY]) return false;
  const [hauler] = creep.pos.findInRange(FIND_MY_CREEPS, 1, {
    filter: (c) => c.memory.role === 'hauler' && !c.memory.working && c.store.getFreeCapacity() > 0,
  });
  return Boolean(hauler) && creep.transfer(hauler, RESOURCE_ENERGY) === OK;
}

// Returns false when the miner should harvest: the spawn comes first, and a build tick needs energy for every WORK.
/**
 * @param {Creep} creep
 * @param {ConstructionSite} site
 */
function buildUnderneath(creep, site) {
  // Without a spawn all energy is for the new one (recovery.js). The extensions don't say: none may be left.
  if (creep.room.find(FIND_MY_SPAWNS).length === 0) return false;
  if (creep.room.energyAvailable < economy.reachableCapacity(creep.room)) return false;
  const [pile] = creep.pos.lookFor(LOOK_ENERGY);
  if (pile && creep.store.getFreeCapacity() > 0) creep.pickup(pile);
  return creep.store[RESOURCE_ENERGY] >= BUILD_POWER * creep.getActiveBodyparts(WORK) && creep.build(site) === OK;
}

/**
 * The source's first miner.
 * @param {ReturnType<typeof import('survey').survey>['sources'][number]} s
 * @param {boolean} supplied
 * @param {number} capacity
 * @param {number} budget
 */
function first(s, supplied, capacity, budget) {
  if (s.miners > 0) return null;
  const energy = supplied ? capacity : Math.max(200, budget); // the first one can be small too
  return { role: 'miner', source: s.id, body: minerBody(energy, undefined, s.minerWork) };
}

/**
 * Further miners, while the source misses WORK and has room.
 * @param {ReturnType<typeof import('survey').survey>['sources'][number]} s
 * @param {number} capacity
 */
function more(s, capacity) {
  if (!(s.missingWork > 0 && s.miners < s.maxMiners)) return null;
  return { role: 'miner', source: s.id, body: minerBody(capacity, s.missingWork, s.minerWork) };
}

// A miner that empties the source alone as soon as one fits: every miner's pile decays by itself, so one beats
// three. Until then as many WORK as fit, up to what the source misses. One MOVE is enough for a creep that walks once.
/**
 * @param {number} energy
 * @param {number} [missing]
 * @param {number} [most] WORK in one that empties the source alone (strategy.js)
 */
function minerBody(energy, missing = economy.MINER_WORK, most = economy.MINER_WORK) {
  const fits = Math.floor((energy - 50) / 100);
  // With energy to spare it gets a CARRY, to repair its container.
  if (energy >= 600) return economy.repeat(WORK, Math.min(most, Math.floor((energy - 100) / 100))).concat(CARRY, MOVE);
  if (fits >= economy.MINER_WORK) return economy.repeat(WORK, economy.MINER_WORK).concat(MOVE);
  // One of several needs a CARRY, to hand its energy to the one on the container.
  const work = Math.min(missing, Math.floor((energy - 100) / 100));
  return work > 0 ? economy.repeat(WORK, work).concat(CARRY, MOVE) : [];
}

module.exports = { run: mine, first, more, minerBody };
