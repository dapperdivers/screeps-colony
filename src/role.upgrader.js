// The upgrader parks beside the energy at the controller. When to order one, and how big.
const economy = require('economy');
const { choose, take } = require('energy');

const SPARE_PILE = 200; // energy waiting at the controller that justifies one more upgrader
const SITE_UPGRADERS = 4; // upgraders at most while a site is open
const TOWER_UPGRADERS = 2; // and while that is a tower, which has to stand before the first raid
const REPAIR_MISSING = 2000; // hits the container at the controller lacks before the upgraders repair it
// Way from the spawn in plain tiles (swamp counts 5) above which a second MOVE pays: a body with 800 capacity does
// 7 x (1,500 - 7 x way) of work in its life with one MOVE and 6 x (1,500 - 3 x way) with two.
const LONG_WAY = 48;

// Stands on one of the upgraders' places and refills in the same tick as it upgrades.
/** @param {Creep} creep */
function upgradeAtPile(creep) {
  const { places } = economy.dropRing(creep.room);
  if (!places.some((p) => creep.pos.isEqualTo(p))) {
    const free = places.find((p) => p.lookFor(LOOK_CREEPS).length === 0);
    if (free) creep.moveTo(free, { reusePath: 10 });
    else waitForPlace(creep);
  }
  if (creep.store[RESOURCE_ENERGY] > 0) creep.upgradeController(creep.room.controller);
  const work = creep.getActiveBodyparts(WORK);
  // A repairing tick uses twice the energy, so the refill comes that much sooner.
  if (creep.store[RESOURCE_ENERGY] <= (mend(creep, work) ? 2 * work : work)) {
    const [pile] = economy.pilesBeside(creep.pos);
    const from = choose(pile, economy.controllerContainer(creep.room));
    if (from) take(creep, from);
  }
}

// Repairs the container on the drop spot. That fits into the same tick as upgrading, and 100 hits cost a creep 1 energy
// but a far tower up to 5. Only with enough for both, so upgrading never waits. True when it did.
/**
 * @param {Creep} creep
 * @param {number} work
 */
function mend(creep, work) {
  const container = economy.controllerContainer(creep.room);
  if (!container || !(container.hits <= container.hitsMax - REPAIR_MISSING)) return false;
  return creep.store[RESOURCE_ENERGY] >= 2 * work && creep.repair(container) === OK;
}

// Stays 3 or 4 tiles from the drop spot, out of the haulers' way.
/** @param {Creep} creep */
function waitForPlace(creep) {
  const spot = economy.dropSpot(creep.room);
  const distance = creep.pos.getRangeTo(spot);
  const spawn = creep.room.find(FIND_MY_SPAWNS)[0];
  if (distance > 4) creep.moveTo(spot, { range: 4, reusePath: 10 });
  else if (distance < 3 && spawn) creep.moveTo(spawn, { reusePath: 0 });
}

/**
 * @param {ReturnType<typeof import('survey').survey>} colony
 * @param {number} capacity
 */
function first(colony, capacity) {
  return colony.upgraders === 0 ? { role: 'upgrader', body: upgraderBody(capacity, colony.way) } : null;
}

/**
 * @param {ReturnType<typeof import('survey').survey> & { remoteIncome?: number }} colony
 * @param {number} capacity
 * @param {number} mined energy per tick at home
 * @param {boolean} plenty more than the colony spends waits at the controller
 */
function more(colony, capacity, mined, plenty) {
  // While something is being built, the builders get the energy that more upgraders would take. Remote mining can bring
  // more than they use, and what doesn't fit into the container decays. A tower site keeps its limit even then.
  const siteMost = colony.hasSites && !plenty ? SITE_UPGRADERS : colony.places;
  const most = Math.min(colony.towerSite ? TOWER_UPGRADERS : siteMost, colony.places);
  const income = mined + (colony.remoteIncome || 0);
  if (colony.pile >= SPARE_PILE && colony.upgraderWork < income && colony.upgraders < most) {
    return { role: 'upgrader', body: upgraderBody(capacity, colony.way) };
  }
  return null;
}

// An upgrader parks beside the energy pile, so it needs little CARRY, and it walks there only once: one MOVE, and WORK
// for the rest (#129: +2.3% at 20,000 ticks). On a long way it gets a MOVE for every 4 WORK.
/**
 * @param {number} energy
 * @param {number} [way] plain tiles from the spawn to the drop spot, swamp 5
 */
function upgraderBody(energy, way = 0) {
  const moves = (work) => (way > LONG_WAY ? Math.ceil(work / 4) : 1);
  let work = 0;
  while (work < 8 && (work + 1) * 100 + 50 + 50 * moves(work + 1) <= energy) work++;
  return work > 0 ? economy.repeat(WORK, work).concat(CARRY, economy.repeat(MOVE, moves(work))) : [];
}

module.exports = { run: upgradeAtPile, first, more, upgraderBody };
