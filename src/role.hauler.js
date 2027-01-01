// The hauler carries what is mined at its source. When to order one, and how big.
const economy = require('economy');
const boost = require('boost');
const remote = require('remote');
const { claim, take, pickUpNearest } = require('energy');
const { deliver, headToLoad, headToUnload, loadAt, awaitLoad, skipsSpawn, stock } = require('delivery');

const BACKLOG_CARRY = 1; // CARRY a source with a full container gets on top of what it needs
const SMALL_CARRY = 2; // CARRY of the smallest hauler ordered for a full container
const STRAY_SOURCE = 2; // a pile this close to a source belongs to its crew
const STRAY_CONTROLLER = 5; // and one this close to the controller is where haulers put energy down

// A hauler with room to spare takes the small stray pile beside it as it passes: each loses at least 1 per tick, and
// no creep walks for it. Only in rooms of ours, with several of them (#351). main.js calls this before the creep's role,
// whose own pickup replaces it.
/** @param {Creep} creep */
function scoop(creep) {
  const { memory, room, pos, store } = creep;
  if (memory.role !== 'hauler' && memory.role !== 'remoteHauler') return;
  if (creep.spawning || store.getFreeCapacity() === 0 || !room.controller?.my || !remote.spread()) return;
  const pile = room.find(FIND_DROPPED_RESOURCES).find((r) => r.resourceType === RESOURCE_ENERGY && pos.isNearTo(r));
  if (!pile || pile.pos.inRangeTo(room.controller, STRAY_CONTROLLER)) return;
  if (room.find(FIND_SOURCES).some((s) => pile.pos.inRangeTo(s, STRAY_SOURCE))) return;
  if (keepsEmpty(creep)) return;
  creep.pickup(pile);
}

// Whether a hauler that isn't delivering has to stay empty: with a crumb it counts as loaded, and would give up what an
// empty one does next. It turns round where nothing lies at its source, drops a trip to the terminal, or, as a remote
// hauler, isn't recycled when too old or carries the crumb to the controller although its room is closed (#338).
/** @param {Creep} creep */
function keepsEmpty(creep) {
  const { role, home, room, source, working, fetch } = creep.memory;
  // One that just unloaded everything is still `working`, until its role runs.
  if (working && creep.store[RESOURCE_ENERGY] > 0) return false;
  if (fetch) return true;
  if (role === 'hauler') {
    const mine = Game.getObjectById(/** @type {Id<Source>} */ (source));
    return Boolean(mine) && !loadAt(mine);
  }
  const record = Memory.remote?.[home]?.[room];
  if (!record) return false;
  return creep.ticksToLive < 2 * record.sources?.[source]?.distance || remote.closedTo(home, room);
}

// Fill up from what the miner left at this hauler's source.
/** @param {Creep} creep */
function collect(creep) {
  const source = Game.getObjectById(/** @type {Id<Source>} */ (creep.memory.source));
  if (!source) return pickUpNearest(creep);
  const from = loadAt(source);
  if (from) {
    if (waitsForLoad(creep, source, from)) return;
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

// Whether a hauler beside the source's container waits until that fills it, while CPU is short (remote.savesActions). Each withdraw costs the same CPU, however little
// it brings, and energy in there doesn't decay. A pile is taken at once, and so is all there is once the source is empty
// or nobody mines it.
/**
 * @param {Creep} creep
 * @param {Source} source
 * @param {Resource | StructureContainer} from
 */
function waitsForLoad(creep, source, from) {
  if (!('store' in from) || !creep.pos.isNearTo(from.pos) || !remote.savesActions(creep.room.name)) return false;
  if (from.store[RESOURCE_ENERGY] >= creep.store.getFreeCapacity() || source.energy === 0) return false;
  if (creep.ticksToLive < 50) return false;
  return source.pos.findInRange(FIND_MY_CREEPS, 1, { filter: (c) => c.memory.role === 'miner' }).length > 0;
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

// The spawn and extensions first. The rest goes to the upgraders.
/** @param {Creep} creep */
function haul(creep) {
  if (boost.feedFirst(creep)) return;
  const container = economy.controllerContainer(creep.room);
  if (!skipsSpawn(creep, container, 0) && deliver(creep)) return;
  if (boost.feed(creep)) return;
  stock(creep);
}

/**
 * A hauler, while the source's haulers can't move what is mined there. With several rooms one may come a CARRY short
 * (fit() in spawning.js), and that brings no second one. Once the container is full, the shortfall lies on the ground:
 * then the source gets what it lacks and one CARRY more for the backlog. That target doesn't grow, however long the
 * container stays full, so the orders end (#328).
 * @param {ReturnType<typeof import('survey').survey>['sources'][number]} s
 * @param {number} budget
 * @param {boolean} split whether the need is split evenly
 * @param {number} capacity
 * @param {boolean} [spare] whether one missing CARRY stays unserved beside a hauler that is there: with several rooms
 */
function next(s, budget, split, capacity, spare = false) {
  const biggest = Math.min(25, Math.floor(capacity / 100)); // CARRY in the biggest hauler
  const clearing = spare && s.full && s.carry > 0;
  const need = economy.carryNeeded(s.haul ?? s.distance, s.energyPerTick) + (clearing ? BACKLOG_CARRY : 0);
  const lacking = need - s.carry;
  if (lacking <= 0 || (spare && !clearing && s.carry > 0 && lacking <= 1)) return null;
  // Little is missing from a full source: a small hauler, not another share of the whole need.
  if (clearing && lacking <= SMALL_CARRY) return { role: 'hauler', source: s.id, body: economy.haulerBody(budget, SMALL_CARRY) };
  const size = split ? Math.ceil(need / Math.ceil(need / biggest)) : lacking;
  return { role: 'hauler', source: s.id, body: economy.haulerBody(budget, size) };
}

module.exports = { scoop, collect, haul, next };
