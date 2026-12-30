// The upgrader parks beside the energy at the controller. When to order one, and how big.
const economy = require('economy');
const boost = require('boost');
const hub = require('hub');
const { choose, claim, take } = require('energy');
const remote = require('remote');
const strategy = require('strategy');

const SPARE_PILE = 200; // energy waiting at the controller that justifies one more upgrader
// The same where the creeps' cost comes off the income (shares(), #241).
const SHARED_SPARE_PILE = 500;
// And one more behind them, once the first row is full: the container (2,000) is too. With 200 to 1,000 the second row
// came before the energy did and stood idle (#148).
const REAR_PILE = 1800;
const SITE_UPGRADERS = 4; // upgraders at most while a site is open
const TOWER_UPGRADERS = 2; // and while that is a tower, which has to stand before the first raid
// Upgrades an upgrader in front keeps energy for when it hands some back: this tick's and the next one's, in which it
// refills. While it repairs, it keeps one more.
const KEPT_UPGRADES = 2;
const ASK_UPGRADES = 3; // upgrades one behind has left when it asks: the one in front may have nothing to spare for a tick
const PASS_ON_BELOW = 500; // energy in the container at the controller up to which it is filled from the link
const REPAIR_MISSING = 2000; // hits the container at the controller lacks before the upgraders repair it
// Way from the spawn in plain tiles (swamp counts 5) above which a second MOVE pays: a body with 800 capacity does
// 7 x (1,500 - 7 x way) of work in its life with one MOVE and 6 x (1,500 - 3 x way) with two.
const LONG_WAY = 48;
// From this level on the controller takes CONTROLLER_MAX_UPGRADE_PER_TICK energy and no more, whoever brings it.
const CAPPED_LEVEL = 8;

// Stands on one of the upgraders' places and refills in the same tick as it upgrades.
/** @param {Creep} creep */
function upgradeAtPile(creep) {
  const { places } = economy.dropRing(creep.room);
  if (boost.visit(creep, places)) return;
  if (!places.some((p) => creep.pos.isEqualTo(p)) && standBehind(creep, places)) {
    if (creep.store[RESOURCE_ENERGY] > 0) creep.upgradeController(creep.room.controller);
    return askInFront(creep, places);
  }
  if (creep.store[RESOURCE_ENERGY] > 0) creep.upgradeController(creep.room.controller);
  const work = creep.getActiveBodyparts(WORK);
  // A repairing tick uses twice the energy, so the refill comes that much sooner.
  const mended = mend(creep, work);
  if (passOn(creep, work)) return;
  if (creep.store[RESOURCE_ENERGY] <= (mended ? 2 * work : work)) {
    const [pile] = economy.pilesBeside(creep.pos);
    const from = choose(pile, economy.controllerContainer(creep.room));
    if (from) take(creep, from);
  }
}

// One beside the link (or the store) takes its energy from there, and hands on what the others need by filling the
// container. True when that was its move for this tick.
/** @param {Creep} creep @param {number} work */
function passOn(creep, work) {
  const from = hub.feeder(creep.room);
  if (!from || !creep.pos.isNearTo(from) || !(from.store[RESOURCE_ENERGY] > 0)) return false;
  const container = economy.controllerContainer(creep.room);
  const held = creep.store[RESOURCE_ENERGY];
  const short = container && container.store[RESOURCE_ENERGY] < PASS_ON_BELOW;
  if (short && held > 3 * work) return creep.transfer(container, RESOURCE_ENERGY, held - 2 * work) === OK;
  if (held > 2 * work && !short) return false;
  return take(creep, from) === OK;
}

// The second row's tiles. None where the neighbors offer little: it gains nothing there (#159).
/** @param {Room} room */
function rearPlaces(room) {
  return remote.poorNeighbors(room.name) ? [] : economy.rearPlaces(room);
}

// Finds a creep without a place at the drop spot one, or a tile in the second row. True once it stands in that row.
/**
 * @param {Creep} creep
 * @param {RoomPosition[]} places
 */
function standBehind(creep, places) {
  const isFree = (p) => p.lookFor(LOOK_CREEPS).length === 0;
  const rear = creep.memory.role === 'upgrader' ? rearPlaces(creep.room) : [];
  const behind = rear.some((p) => creep.pos.isEqualTo(p));
  // From the second row it only moves up to a place beside it. A new upgrader takes any other.
  const free = places.find((p) => isFree(p) && (!behind || creep.pos.isNearTo(p))) || (!behind && rear.find(isFree));
  if (free) creep.moveTo(free, { reusePath: 10 });
  else if (!behind) waitForPlace(creep);
  return behind;
}

// Has the fullest upgrader in front hand its energy over. A creep can hand over once per tick, so each is asked once.
/**
 * @param {Creep} creep
 * @param {RoomPosition[]} places
 */
function askInFront(creep, places) {
  if (creep.store[RESOURCE_ENERGY] > ASK_UPGRADES * creep.getActiveBodyparts(WORK)) return;
  const kept = KEPT_UPGRADES + (worn(creep.room) ? 1 : 0);
  const spare = (c) => c.store[RESOURCE_ENERGY] - kept * c.getActiveBodyparts(WORK);
  const [front] = places
    .filter((p) => creep.pos.isNearTo(p))
    .flatMap((p) => p.lookFor(LOOK_CREEPS))
    .filter((c) => c.my && c.memory.role === 'upgrader' && spare(c) > 0)
    .sort((a, b) => spare(b) - spare(a));
  if (!front || claim(front.id, 1) > 0) return;
  front.transfer(creep, RESOURCE_ENERGY, Math.min(spare(front), creep.store.getFreeCapacity(RESOURCE_ENERGY)));
}

// The container on the drop spot, when it needs repair.
/** @param {Room} room */
function worn(room) {
  const container = economy.controllerContainer(room);
  return container && container.hits <= container.hitsMax - REPAIR_MISSING ? container : null;
}

// Repairs the container on the drop spot. That fits into the same tick as upgrading, and 100 hits cost a creep 1 energy
// but a far tower up to 5. Only with enough for both, so upgrading never waits. True when it did.
/**
 * @param {Creep} creep
 * @param {number} work
 */
function mend(creep, work) {
  const container = worn(creep.room);
  if (!container) return false;
  return creep.store[RESOURCE_ENERGY] >= 2 * work && creep.repair(container) === OK;
}

// Stays 3 or 4 tiles from the drop spot, out of the haulers' way.
/** @param {Creep} creep */
function waitForPlace(creep) {
  const spot = economy.dropSpot(creep.room);
  const distance = creep.pos.getRangeTo(spot);
  const spawn = economy.mainSpawn(creep.room);
  if (distance > 4) creep.moveTo(spot, { range: 4, reusePath: 10 });
  else if (distance < 3 && spawn) creep.moveTo(spawn, { reusePath: 0 });
}

/**
 * @param {ReturnType<typeof import('survey').survey>} colony
 * @param {number} capacity
 */
function first(colony, capacity) {
  return colony.upgraders === 0 ? { role: 'upgrader', body: upgraderBody(capacity, colony.way, undefined, colony.mostWork, colony.upgraderCarry) } : null;
}

// Whether the homes order upgraders only for what their creeps leave. Only with several rooms of ours, of which one has
// poor neighbors: with one room it did not pay, and on wide maps it drained the CPU bucket further (#241).
function shares() {
  const ours = Object.keys(Game.rooms).filter(remote.owned);
  return ours.length > 1 && ours.some(remote.poorNeighbors);
}

/**
 * @param {ReturnType<typeof import('survey').survey> & { remoteIncome?: number, carried?: number, level?: number }} colony
 *   carried: the part of remoteIncome that carriers bring, paid for already. upkeep: set where shares() is true
 * @param {number} capacity
 * @param {number} mined energy per tick at home
 * @param {boolean} plenty more than the colony spends waits at the controller
 */
function more(colony, capacity, mined, plenty) {
  // While something is being built, the builders get the energy that more upgraders would take. Remote mining can bring
  // more than they use, and what doesn't fit into the container decays. A tower site keeps its limit even then.
  // The second row only fills behind a full first one.
  const room = colony.places + (colony.rear || 0);
  const siteMost = colony.hasSites && !plenty ? SITE_UPGRADERS : room;
  const most = Math.min(colony.towerSite ? TOWER_UPGRADERS : siteMost, room);
  const takes = colony.level >= CAPPED_LEVEL ? CONTROLLER_MAX_UPGRADE_PER_TICK : Infinity;
  const brought = mined + (colony.remoteIncome || 0);
  // The cap comes last: it is what the controller takes, not what was mined.
  const spent = Math.min(brought - (colony.carried || 0), colony.upkeep || 0);
  const income = Math.min(takes, brought - spent);
  const spare = colony.upkeep === undefined ? SPARE_PILE : SHARED_SPARE_PILE;
  const waits = colony.pile >= (colony.upgraders < colony.places ? spare : REAR_PILE);
  if (waits && colony.upgraderWork < income && colony.upgraders < most) {
    const order = { role: 'upgrader', body: upgraderBody(capacity, colony.way, takes - colony.upgraderWork, colony.mostWork, colony.upgraderCarry) };
    if (colony.upgraders < colony.places) return order;
    // One for the second row only when the income feeds all of it, all that is mined: the reduction gained nothing here
    // (#241). Marked, because it waits for the other rooms (spawning.js).
    const work = order.body.filter((part) => part === WORK).length;
    return colony.upgraderWork + work <= brought ? { ...order, rear: true } : null;
  }
  return null;
}

// An upgrader parks beside the energy pile, so it needs little CARRY, and it walks there only once: one MOVE, and WORK
// for the rest (#129: +2.3% at 20,000 ticks). On a long way it gets a MOVE for every 4 WORK.
/**
 * @param {number} energy
 * @param {number} [way] plain tiles from the spawn to the drop spot, swamp 5
 * @param {number} [missing] WORK that the controller still takes
 * @param {number} [most] WORK in one at most (strategy.js)
 * @param {number} [carry]
 */
function upgraderBody(energy, way = 0, missing = Infinity, most = strategy.at().upgraderWork, carry = 1) {
  const moves = (work) => (way > LONG_WAY ? Math.ceil(work / 4) : 1);
  let work = 0;
  while (work < Math.min(most, missing) && (work + 1) * 100 + 50 * carry + 50 * moves(work + 1) <= energy) work++;
  return work > 0 ? economy.repeat(WORK, work).concat(economy.repeat(CARRY, carry), economy.repeat(MOVE, moves(work))) : [];
}

module.exports = { run: upgradeAtPile, first, more, shares, rearPlaces, upgraderBody };
