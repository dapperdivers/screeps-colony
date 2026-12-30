// The lab that boosts the upgraders: who gets boosted, and how home haulers keep it filled from the terminal. Nothing
// waits for it: without a lab, or with an empty one, every creep works as ever.
const economy = require('economy');
const { claim } = require('energy');
const { hungryTarget } = require('delivery');
const market = require('market');

const PLENTY = 1000; // energy waiting at the controller from which the terminal gets all it wants
const REFILL = 1500; // compound in the lab, half of what it holds, below which a hauler fetches more
const URGENT = 300; // and below which the way there doesn't matter
const LAB_ENERGY = 600; // energy the lab is filled to: 20 for each WORK
const LAB_LOW = 200; // and below which it is filled again
const FIRST_LEVEL = 8; // from here on a nearly empty lab goes before the extensions: they are hardly ever all full
const FIRST_ENERGY = 3500; // energy for the spawn that must be there then: a miner and the biggest hauler, and some more

/** @param {Room} room */
function labOf(room) {
  return /** @type {StructureLab | undefined} */ (room.find(FIND_MY_STRUCTURES).find((s) => s.structureType === STRUCTURE_LAB));
}

// The first thing in a store that isn't energy.
const cargoOf = (store) => /** @type {ResourceConstant | undefined} */ (Object.keys(store).find((type) => type !== RESOURCE_ENERGY && store[type] > 0));

const factor = (compound) => ((BOOSTS[WORK] || {})[compound] || {}).upgradeController || 0;

// Energy a creep's WORK adds to the controller per tick with `boosted` parts boosted. The engine rounds it down.
function effect(work, boosted, times) {
  let extra = 0;
  for (let i = 0; i < boosted; i++) extra += times - 1;
  return Math.floor(work + extra);
}

// The fewest parts whose boost gives as much as boosting all of them.
/** @param {number} work @param {number} times */
function partsToBoost(work, times) {
  let parts = 0;
  while (parts < work && effect(work, parts, times) < effect(work, work, times)) parts++;
  return parts;
}

// Sends a new upgrader past the lab. True while that is all it does this tick.
/**
 * @param {Creep} creep
 * @param {RoomPosition[]} taken the tiles where upgraders work
 */
function visit(creep, taken) {
  if (creep.memory.role !== 'upgrader' || creep.memory.boosted || creep.spawning) return false;
  if (taken.some((p) => creep.pos.isEqualTo(p))) return false;
  const lab = labOf(creep.room);
  const compound = lab && cargoOf(lab.store);
  if (!compound || factor(compound) <= 1) return false;
  if (lab.store[compound] < LAB_BOOST_MINERAL || lab.store[RESOURCE_ENERGY] < LAB_BOOST_ENERGY) return false;
  if (creep.pos.isNearTo(lab)) {
    // Its second order in a tick would replace the first.
    if (claim(`boost ${lab.id}`, 1) > 0) return true;
    const work = creep.body.filter((p) => p.type === WORK);
    lab.boostCreep(creep, partsToBoost(work.length, factor(compound)));
    // Whatever came of it: from here on it goes to work, also when only half boosted.
    creep.memory.boosted = true;
    return false;
  }
  // Never back from the controller: a tile costs it up to 7 ticks.
  if (creep.pos.getRangeTo(lab) > creep.pos.getRangeTo(economy.dropSpot(creep.room))) return false;
  creep.moveTo(lab, { range: 1, reusePath: 10 });
  return true;
}

// Whether the lab may go before a hungry extension.
/** @param {Room} room */
const mayGoFirst = (room) => room.controller.level >= FIRST_LEVEL && room.energyAvailable >= FIRST_ENERGY && room.find(FIND_HOSTILE_CREEPS).length === 0;

// What the lab should be filled with: more of the same while the terminal has it, else what it has instead.
function compoundFor(room, lab, terminal) {
  const inside = cargoOf(lab.store);
  if (inside && terminal.store[inside] > 0) return inside;
  const known = market.record(room.name);
  if (known && known.compound && terminal.store[known.compound] > 0) return known.compound;
  return /** @type {ResourceConstant[]} */ (Object.keys(terminal.store)).filter((type) => terminal.store[type] > 0 && factor(type) > 1).sort((a, b) => factor(b) - factor(a))[0];
}

// An empty home hauler, or one that carries something other than energy. The code for haulers knows only energy, so such
// a load is handled before anything else, whatever has become of the lab. True when that is all for this tick.
/** @param {Creep} creep */
function carry(creep) {
  const cargo = cargoOf(creep.store);
  const lab = labOf(creep.room);
  const terminal = market.terminalOf(creep.room);
  if (cargo) return unload(creep, cargo, lab, terminal);
  const going = Boolean(creep.memory.fetch); // on its way to the terminal since an earlier tick
  delete creep.memory.fetch;
  if (!lab || !terminal || creep.store[RESOURCE_ENERGY] > 0) return false;
  const inside = cargoOf(lab.store);
  const amount = inside ? lab.store[inside] : 0;
  if (amount >= REFILL) return false;
  const compound = compoundFor(creep.room, lab, terminal);
  if (!compound) return false;
  const source = Game.getObjectById(/** @type {Id<Source>} */ (creep.memory.source));
  // One that is about to load at its source loads there, unless the lab is nearly empty.
  if (!going && amount >= URGENT && source && creep.pos.getRangeTo(source) < creep.pos.getRangeTo(terminal)) return false;
  if (creep.room.find(FIND_MY_CREEPS).some((c) => c.name !== creep.name && c.memory.fetch)) return false;
  if (!going && !(amount < URGENT && mayGoFirst(creep.room)) && hungryTarget(creep)) return false;
  creep.memory.fetch = compound;
  // Something else is still in the lab: that comes out first.
  const [from, type] = inside && inside !== compound ? [lab, inside] : [terminal, compound];
  if (creep.withdraw(from, type) === ERR_NOT_IN_RANGE) creep.moveTo(from, { reusePath: 10 });
  return true;
}

// To the lab if it takes this, else to the terminal, else onto the ground: nobody else could use the hauler.
/**
 * @param {Creep} creep
 * @param {ResourceConstant} cargo
 * @param {StructureLab | undefined} lab
 * @param {StructureTerminal | undefined} terminal
 */
function unload(creep, cargo, lab, terminal) {
  const inside = lab && cargoOf(lab.store);
  const wanted = creep.memory.fetch === cargo && factor(cargo) > 1;
  const fits = lab && wanted && (!inside || inside === cargo) && lab.store.getFreeCapacity(cargo) > 0;
  const to = fits ? lab : terminal;
  const result = to ? creep.transfer(to, cargo) : ERR_INVALID_TARGET;
  if (result === ERR_NOT_IN_RANGE) creep.moveTo(to, { reusePath: 10 });
  else if (result !== OK) creep.drop(cargo);
  return true;
}

/**
 * @param {Room} room
 * @param {StructureLab} lab
 * @param {StructureTerminal | undefined} terminal
 */
const needsEnergy = (room, lab, terminal) =>
  lab.store[RESOURCE_ENERGY] < LAB_LOW && Boolean(cargoOf(lab.store) || (terminal && compoundFor(room, lab, terminal)));

// A loaded home hauler that brings the lab energy though an extension is hungry. True when that is all for this tick.
/** @param {Creep} creep */
function feedFirst(creep) {
  if (creep.memory.role !== 'hauler' || !mayGoFirst(creep.room)) return false;
  const lab = labOf(creep.room);
  return Boolean(lab) && needsEnergy(creep.room, lab, market.terminalOf(creep.room)) && bring(creep, lab, LAB_ENERGY) > 0;
}

// A loaded hauler that no spawn, extension or tower needs: a home hauler brings the lab energy, and any of them the
// terminal what it needs for a deal. True when that is all for this tick.
/** @param {Creep} creep */
function feed(creep) {
  const terminal = market.terminalOf(creep.room);
  if (creep.memory.role === 'hauler') {
    const lab = labOf(creep.room);
    if (lab && needsEnergy(creep.room, lab, terminal)) return bring(creep, lab, LAB_ENERGY) > 0;
  } else if (!terminal || creep.pos.getRangeTo(terminal) > creep.pos.getRangeTo(economy.dropSpot(creep.room))) return false;
  return Boolean(terminal) && supply(creep, terminal);
}

// Energy for the terminal, one hauler at a time. Most of what the upgraders use comes from the neighbors, so remote
// haulers that pass by do this too: the home haulers alone brought a fifth of what the boosts cost (#181).
/**
 * @param {Creep} creep
 * @param {StructureTerminal} terminal
 */
function supply(creep, terminal) {
  const wanted = market.energyWanted(creep.room, terminal);
  if (wanted <= terminal.store[RESOURCE_ENERGY]) return false;
  if (!market.mayBring(creep.room) && economy.controllerPile(creep.room) < PLENTY) return false;
  if (creep.room.find(FIND_MY_CREEPS).some((c) => c.name !== creep.name && c.memory.feeds >= Game.time - 1)) return false;
  creep.memory.feeds = Game.time;
  const amount = bring(creep, terminal, wanted);
  if (amount > 0 && amount < Infinity) {
    market.brought(creep.room, amount);
    // With more than that waiting at the controller, the upgraders don't miss it.
    if (economy.controllerPile(creep.room) < PLENTY) market.missed(creep.room, amount);
  }
  return amount > 0;
}

// Fills up to `level`. Returns the energy this tick's transfer brings, Infinity on the way there, and 0 when the creep
// has to do something else.
/**
 * @param {Creep} creep
 * @param {StructureLab | StructureTerminal} to
 * @param {number} level
 */
function bring(creep, to, level) {
  if (!creep.pos.isNearTo(to)) {
    creep.moveTo(to, { reusePath: 10 });
    return Infinity;
  }
  const amount = Math.min(creep.store[RESOURCE_ENERGY], level - to.store[RESOURCE_ENERGY]);
  if (claim(to.id, amount) > 0) return 0;
  return creep.transfer(to, RESOURCE_ENERGY, amount) === OK ? amount : 0;
}

module.exports = { visit, carry, feed, feedFirst, partsToBoost, labOf };
