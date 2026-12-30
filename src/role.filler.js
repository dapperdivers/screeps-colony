// The filler takes energy from the store beside the spawn and keeps spawn, extensions and towers full, so that no hauler
// has to. With nothing to fill it loads the link to the upgraders, or empties the one from the source.
const economy = require('economy');
const hub = require('hub');
const { hungryTarget } = require('delivery');

const MOST_UNITS = 4; // of two CARRY and a MOVE
const UNIT_COST = 150;
const LEAST_ENERGY = 300; // the spawn fills to that by itself
const AHEAD = 15; // ticks its successor gets on top of being spawned

/** @param {Creep} creep */
function run(creep) {
  const { store } = hub.state(creep.room);
  const held = creep.store[RESOURCE_ENERGY];
  const { room } = creep;
  // A spawn that is half full can wait for the few ticks that a load for the link takes.
  const upgraders = hub.starving(room) && 2 * room.energyAvailable >= room.energyCapacityAvailable && room.find(FIND_HOSTILE_CREEPS).length === 0;
  const target = upgraders ? null : hungryTarget(creep);
  if (!target) return held > 0 || store ? serveLinks(creep) : undefined;
  if (held === 0) return store ? load(creep, store) : undefined;
  const result = creep.transfer(target, RESOURCE_ENERGY);
  if (result === ERR_NOT_IN_RANGE) return void creep.moveTo(target, { reusePath: 5 });
  if (result !== OK) return;
  // On to the next one in the same tick, or back for more.
  const next = held > target.store.getFreeCapacity(RESOURCE_ENERGY) ? hungryTarget(creep, target) : store;
  if (next && !creep.pos.isNearTo(next)) creep.moveTo(next, { reusePath: 5 });
}

/** @param {Creep} creep @param {Structure} from */
function load(creep, from) {
  if (creep.withdraw(from, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) creep.moveTo(from, { reusePath: 5 });
}

// Works from the tile that touches the store and the link.
/** @param {Creep} creep */
function serveLinks(creep) {
  const { room } = creep;
  const { plan, store, link, spot, source } = hub.state(room);
  const { x, y } = plan.stand;
  if (creep.pos.x !== x || creep.pos.y !== y) return void creep.moveTo(new RoomPosition(x, y, room.name), { reusePath: 5 });
  const held = creep.store[RESOURCE_ENERGY];
  if (!store) return;
  if (!link) return void (held === 0 && creep.withdraw(store, RESOURCE_ENERGY));
  // With a source that sends too, the hub's link has to have room for it, so it is only loaded when the upgraders ask.
  const asked = spot && hub.spare(room) > 0 && (!source || spot.store.getFreeCapacity(RESOURCE_ENERGY) >= hub.SEND);
  if (asked && link.store.getFreeCapacity(RESOURCE_ENERGY) > 0) creep[held > 0 ? 'transfer' : 'withdraw'](held > 0 ? link : store, RESOURCE_ENERGY);
  else if ((!spot || source) && !asked && link.store[RESOURCE_ENERGY] > 0) {
    if (creep.store.getFreeCapacity(RESOURCE_ENERGY) > 0) creep.withdraw(link, RESOURCE_ENERGY);
    else creep.transfer(store, RESOURCE_ENERGY);
  } else if (held === 0) creep.withdraw(store, RESOURCE_ENERGY);
}

// One, while the store has something to give. It never waits for a full spawn: 300 comes by itself.
/** @param {{ filler?: { wanted: boolean }, energy?: number }} colony */
function next(colony) {
  if (!colony.filler || !colony.filler.wanted) return null;
  return { role: /** @type {'filler'} */ ('filler'), body: fillerBody(Math.max(LEAST_ENERGY, colony.energy)) };
}

/** @param {number} energy */
function fillerBody(energy) {
  const units = Math.min(MOST_UNITS, Math.floor(energy / UNIT_COST));
  return economy.repeat(CARRY, 2 * units).concat(economy.repeat(MOVE, units));
}

// Whether the home has to order one: none lives long enough for a successor to be there in time.
/** @param {Room} room @param {boolean} on whether this level has one (strategy.js) */
function wanted(room, on) {
  const { store } = hub.state(room);
  if (!on || !store || store.store[RESOURCE_ENERGY] < hub.LEAST) return false;
  return !room.find(FIND_MY_CREEPS).some((c) => c.memory.role === 'filler' && !(c.ticksToLive <= 3 * c.body.length + AHEAD));
}

module.exports = { run, next, wanted, fillerBody };
