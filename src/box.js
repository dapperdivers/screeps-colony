// A container at a neighbor's source (#363). Its miner builds it on its own tile, stands on it and repairs it, and what
// it mines waits there for a full load instead of rotting in a pile. remote.js says when one is built. One that stands is
// used as long as it stands, as what the miner harvests on it goes into it.
const economy = require('economy');

// The share of its hits below which the miner repairs it, and that while the source is empty and it has nothing else to do.
const MEND_BUSY = 0.5;
const MEND_IDLE = 0.98;

const container = { filter: (s) => s.structureType === STRUCTURE_CONTAINER };

/** @param {Source} source @returns {StructureContainer | undefined} */
const at = (source) => /** @type {StructureContainer[]} */ (source.pos.findInRange(FIND_STRUCTURES, 1, container))[0];

// The miner's tick beside its source, with a container or its site. False when there is neither: it mines as without.
/**
 * @param {Creep} creep
 * @param {Source} source
 * @param {boolean} wanted whether one is built
 * @param {boolean} placeable whether its tile may get the site
 */
function mine(creep, source, wanted, placeable) {
  const box = at(source);
  const [site] = box || !wanted ? [] : source.pos.findInRange(FIND_MY_CONSTRUCTION_SITES, 1, container);
  const middle = box || site;
  const carries = creep.getActiveBodyparts(CARRY) > 0;
  if (!middle) {
    if (wanted && carries && placeable) creep.room.createConstructionSite(creep.pos.x, creep.pos.y, STRUCTURE_CONTAINER);
    return false;
  }
  const on = creep.pos.isEqualTo(middle.pos);
  if (!on && middle.pos.lookFor(LOOK_CREEPS).length === 0) creep.moveTo(middle, { reusePath: 3, maxRooms: 1 });
  if (box) return keep(creep, source, box, on, carries);
  if (!on || !carries) return false;
  // What it mines stays with it until there is enough to build with.
  const [pile] = creep.pos.lookFor(LOOK_ENERGY);
  if (pile && creep.store.getFreeCapacity(RESOURCE_ENERGY) > 0) creep.pickup(pile);
  const enough = Math.min(creep.store.getCapacity(RESOURCE_ENERGY), BUILD_POWER * creep.getActiveBodyparts(WORK));
  if (creep.store[RESOURCE_ENERGY] < enough || creep.build(site) !== OK) creep.harvest(source);
  return true;
}

/**
 * @param {Creep} creep
 * @param {Source} source
 * @param {StructureContainer} box
 * @param {boolean} on whether it stands on it
 * @param {boolean} carries
 */
function keep(creep, source, box, on, carries) {
  if (on && carries && box.hits < box.hitsMax * (source.energy === 0 ? MEND_IDLE : MEND_BUSY)) {
    if (creep.store[RESOURCE_ENERGY] < creep.getActiveBodyparts(WORK)) creep.withdraw(box, RESOURCE_ENERGY);
    else if (creep.repair(box) === OK) return true;
  }
  creep.harvest(source);
  // A relief beside the one on it puts its load into the container, not on the ground.
  if (!on && creep.store[RESOURCE_ENERGY] > 0 && creep.pos.isNearTo(box)) creep.transfer(box, RESOURCE_ENERGY);
  return true;
}

// A hauler's load from the container and the pile beside it. It rots no faster in the container, so it waits there for a
// full one while a miner adds to it. Returns 'full' when it has its load, 'waits' while it stays, 'moves' on the way
// there, and nothing when both are empty.
/**
 * @param {Creep} creep
 * @param {Source} source
 * @param {StructureContainer} box
 * @param {boolean} worked whether a miner is at the source
 */
function load(creep, source, box, worked) {
  const stored = box.store[RESOURCE_ENERGY];
  if (!creep.pos.isNearTo(box)) {
    if (stored === 0) return null;
    creep.moveTo(box, { range: 1, reusePath: 3, maxRooms: 1 });
    return 'moves';
  }
  const [pile] = economy.pilesBeside(creep.pos);
  const lying = stored + (pile ? pile.amount : 0);
  if (lying === 0) return null;
  const free = creep.store.getFreeCapacity(RESOURCE_ENERGY);
  if (lying < free && worked && source.energy > 0) return 'waits';
  if (pile) creep.pickup(pile);
  if (stored > 0 && (!pile || pile.amount < free)) creep.withdraw(box, RESOURCE_ENERGY);
  return lying < free ? 'waits' : 'full';
}

module.exports = { at, mine, load };
