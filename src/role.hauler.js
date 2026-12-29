// The hauler carries what is mined at its source. When to order one, and how big.
const economy = require('economy');
const boost = require('boost');
const { claim, take, pickUpNearest } = require('energy');
const { deliver, headToLoad, headToUnload, loadAt, awaitLoad, skipsSpawn } = require('delivery');

// Ticks a hauler waits for the drop spot before it drops beside it. Every extra pile decays and is out of some
// upgraders' reach, so it must not happen each time two haulers meet. Never doing it jams them for good.
const MAX_WAIT = 3;

// Fill up from what the miner left at this hauler's source.
/** @param {Creep} creep */
function collect(creep) {
  const source = Game.getObjectById(/** @type {Id<Source>} */ (creep.memory.source));
  if (!source) return pickUpNearest(creep);
  const from = loadAt(source);
  if (from) {
    if (take(creep, from) !== OK) return;
    // A load that fills it: off to where it goes, in the same tick.
    let held = 'store' in from ? from.store[RESOURCE_ENERGY] : from.amount;
    held = Math.max(0, held - claim(from.id, Math.min(held, creep.store.getFreeCapacity())));
    held += topUp(creep, source, from, held);
    if (held >= creep.store.getFreeCapacity()) headToUnload(creep);
    return;
  }
  if (creep.store[RESOURCE_ENERGY] > 0) creep.memory.working = true; // nothing left here: deliver what we have
  else awaitLoad(creep, source);
}

// What one of pile and container doesn't fill, the other one does in the same tick.
/**
 * @param {Creep} creep
 * @param {Source} source
 * @param {Resource | StructureContainer} from
 * @param {number} held what `from` brings
 */
function topUp(creep, source, from, held) {
  const room = creep.store.getFreeCapacity() - held;
  if (room <= 0) return 0;
  if ('store' in from) {
    const [pile] = source.pos.findInRange(FIND_DROPPED_RESOURCES, 2, { filter: (r) => r.resourceType === RESOURCE_ENERGY });
    return pile && creep.pickup(pile) === OK ? Math.min(room, pile.amount) : 0;
  }
  const container = economy.sourceContainer(source);
  if (!container || !creep.pos.isNearTo(container.pos)) return 0;
  const amount = Math.min(room, container.store[RESOURCE_ENERGY]);
  return amount > 0 && creep.withdraw(container, RESOURCE_ENERGY, amount) === OK ? amount : 0;
}

// The spawn and extensions first. The rest goes to the upgraders: into the container on
// the drop spot, or on the ground there while no container stands.
/** @param {Creep} creep */
function haul(creep) {
  const container = economy.controllerContainer(creep.room);
  if (!skipsSpawn(creep, container, 0) && deliver(creep)) return;
  if (creep.memory.role === 'hauler' && boost.feed(creep)) return;
  if (container) return fill(creep, container);
  const spot = economy.dropSpot(creep.room);
  const onSpot = creep.pos.isEqualTo(spot);
  const blocked = !onSpot && creep.pos.isNearTo(spot) && spot.lookFor(LOOK_CREEPS).length > 0;
  creep.memory.waited = blocked ? (creep.memory.waited || 0) + 1 : 0;
  if (onSpot || creep.memory.waited > MAX_WAIT) {
    if (creep.drop(RESOURCE_ENERGY) === OK) headToLoad(creep);
  } else creep.moveTo(spot, { reusePath: 10 });
}

// Unloads from beside the container. When it stays too full for the load, the rest is dropped, so haulers don't jam.
/**
 * @param {Creep} creep
 * @param {StructureContainer} container
 */
function fill(creep, container) {
  const near = creep.pos.isNearTo(container.pos);
  const full = near && container.store.getFreeCapacity(RESOURCE_ENERGY) < creep.store[RESOURCE_ENERGY];
  creep.memory.waited = full ? (creep.memory.waited || 0) + 1 : 0;
  if (creep.memory.waited > MAX_WAIT) {
    if (creep.drop(RESOURCE_ENERGY) === OK) headToLoad(creep);
  } else if (near) {
    if (creep.transfer(container, RESOURCE_ENERGY) !== OK) return;
    const before = claim(container.id, creep.store[RESOURCE_ENERGY]);
    if (creep.store[RESOURCE_ENERGY] + before <= container.store.getFreeCapacity(RESOURCE_ENERGY)) headToLoad(creep);
  } else creep.moveTo(container, { range: 1, reusePath: 10 });
}

/**
 * A hauler, while the source's haulers can't move what is mined there.
 * @param {ReturnType<typeof import('survey').survey>['sources'][number]} s
 * @param {number} budget
 * @param {boolean} split whether the need is split evenly
 * @param {number} capacity
 */
function next(s, budget, split, capacity) {
  const biggest = Math.min(25, Math.floor(capacity / 100)); // CARRY in the biggest hauler
  const need = economy.carryNeeded(s.distance, s.energyPerTick);
  if (need <= s.carry) return null;
  const size = split ? Math.ceil(need / Math.ceil(need / biggest)) : need - s.carry;
  return { role: 'hauler', source: s.id, body: economy.haulerBody(budget, size) };
}

module.exports = { collect, haul, next };
