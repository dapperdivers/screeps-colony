// Picking up energy, shared by the roles, and the book of what was moved this tick.
const hub = require('hub');

// What haulers put into or took from something this tick. Its store doesn't show that before the next one.
/** @type {{ tick: number, amounts: Record<string, number> }} */
const claims = { tick: -1, amounts: {} };

// Books an amount, and returns what others booked there before.
/**
 * @param {string} id
 * @param {number} amount
 */
function claim(id, amount) {
  if (claims.tick !== Game.time) Object.assign(claims, { tick: Game.time, amounts: {} });
  const before = claims.amounts[id] || 0;
  claims.amounts[id] = before + amount;
  return before;
}

const WORTH_A_TRIP = 50; // energy a pile or container must hold before a creep prefers it or walks across the room for it

// Loose energy decays, so a pile worth the trouble goes first. Then the container, then whatever is left.
/**
 * @param {Resource | undefined} pile
 * @param {StructureContainer | undefined} container
 */
function choose(pile, container) {
  if (pile && pile.amount >= WORTH_A_TRIP) return pile;
  return container && container.store[RESOURCE_ENERGY] > 0 ? container : pile;
}

/**
 * @param {Creep} creep
 * @param {Resource | StructureContainer | StructureStorage | StructureLink} from
 */
function take(creep, from) {
  const result = 'store' in from ? creep.withdraw(from, RESOURCE_ENERGY) : creep.pickup(from);
  if (result === ERR_NOT_IN_RANGE) creep.moveTo(from, { reusePath: 10 });
  return result;
}

/** @param {Creep} creep */
function pickUpNearest(creep) {
  /** @type {Resource[]} */
  const piles = creep.room.find(FIND_DROPPED_RESOURCES, {
    filter: (r) => r.resourceType === RESOURCE_ENERGY && r.amount >= WORTH_A_TRIP,
  });
  /** @type {StructureContainer[]} */
  const containers = creep.room.find(FIND_STRUCTURES, {
    filter: (s) => s.structureType === STRUCTURE_CONTAINER && s.store[RESOURCE_ENERGY] >= WORTH_A_TRIP,
  });
  const { store } = hub.state(creep.room);
  const stored = store && hub.spare(creep.room) > 0 ? [store] : [];
  const nearest = creep.pos.findClosestByPath([...piles, ...containers.filter((c) => c !== store), ...stored]);
  if (nearest) take(creep, nearest);
}

module.exports = { claim, choose, take, pickUpNearest, WORTH_A_TRIP };
