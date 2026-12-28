// What each creep does. Miners and upgraders park; the others alternate: fill up, then spend.
const economy = require('economy');
const remote = require('remote');

// Ticks a hauler waits for the drop spot before it drops beside it. Every extra pile decays and is out of some
// upgraders' reach, so it must not happen each time two haulers meet. Never doing it jams them for good.
const MAX_WAIT = 3;
// Ticks a builder stays without a site before it is recycled. More than the 50 between two planner runs.
const MAX_IDLE = 100;
const ENOUGH_HAULERS = 4; // from here on the spawn can do without the harvester
// Room a tower needs before it draws haulers in peace. It spends 10 at a time on repairs, and if that were enough,
// every loaded hauler would head for it and none for the upgraders.
const TOWER_ROOM = 100;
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

/** @param {Creep} creep */
function run(creep) {
  if (creep.memory.role === 'miner') return mine(creep);
  if (creep.memory.role === 'upgrader') return upgradeAtPile(creep);
  if (creep.memory.working && creep.store[RESOURCE_ENERGY] === 0) creep.memory.working = false;
  if (!creep.memory.working && creep.store.getFreeCapacity() === 0) creep.memory.working = true;

  if (remote.ROLES.includes(creep.memory.role)) return remote.act(creep) || haul(creep);
  if (creep.memory.role === 'hauler') return creep.memory.working ? haul(creep) : collect(creep);
  if (creep.memory.role === 'builder') {
    if (creep.room.find(FIND_MY_CONSTRUCTION_SITES).length === 0) return idle(creep);
    creep.memory.idle = 0;
    return creep.memory.working ? build(creep) : pickUpNearest(creep);
  }
  // The harvester restarts a colony that has no miner or no hauler, so it depends on no other creep.
  if (!creep.memory.working) return harvest(creep);
  if (startsLevel2(creep.room) || !deliver(creep)) upgrade(creep);
}

// Whether the harvester's energy should go to the controller. Level 1 needs only 200 energy, but the haulers bring none
// there while the spawn is hungry, and it stays hungry until all sources are filled.
/** @param {Room} room */
function startsLevel2(room) {
  if (room.controller.level > 1) return false;
  return room.find(FIND_MY_CREEPS, { filter: (c) => c.memory.role === 'hauler' }).length >= ENOUGH_HAULERS;
}

// A builder without work upgrades for a while. Then it is recycled: it has one WORK and takes an upgrader's place.
/** @param {Creep} creep */
function idle(creep) {
  creep.memory.idle = (creep.memory.idle || 0) + 1;
  const spawn = creep.room.find(FIND_MY_SPAWNS)[0];
  if (creep.memory.idle <= MAX_IDLE || !spawn) return upgradeAtPile(creep);
  if (spawn.recycleCreep(creep) === ERR_NOT_IN_RANGE) creep.moveTo(spawn, { reusePath: 10 });
}

// The first miner at a source stands on its container, so what it harvests falls in. The others stand beside it and hand
// their energy over, because every extra pile decays. While the container is being built, the first one builds it.
/** @param {Creep} creep */
function mine(creep) {
  const source = Game.getObjectById(/** @type {Id<Source>} */ (creep.memory.source));
  if (!source) return harvest(creep);
  if (handOver(creep)) return void creep.harvest(source);
  const container = economy.sourceContainer(source);
  const site = container ? undefined : economy.sourceSite(source);
  const middle = container || site;
  if (!middle) return harvest(creep);
  if (creep.pos.isEqualTo(middle.pos)) {
    if (!site || !buildUnderneath(creep, site)) harvest(creep);
    return;
  }
  creep.harvest(source);
  const [holder] = middle.pos.lookFor(LOOK_CREEPS);
  if (!holder) creep.moveTo(middle, { reusePath: 10 });
  else if (!creep.pos.isNearTo(middle) || !creep.pos.isNearTo(source)) moveBeside(creep, source, middle.pos);
  else if (creep.store[RESOURCE_ENERGY] > 0) creep.transfer(container || holder, RESOURCE_ENERGY);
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
  if (creep.room.energyAvailable < creep.room.energyCapacityAvailable) return false;
  const [pile] = creep.pos.lookFor(LOOK_ENERGY);
  if (pile && creep.store.getFreeCapacity() > 0) creep.pickup(pile);
  return creep.store[RESOURCE_ENERGY] >= BUILD_POWER * creep.getActiveBodyparts(WORK) && creep.build(site) === OK;
}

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

// The pile or container a hauler takes from next at its source.
/** @param {Source} source */
function loadAt(source) {
  const piles = source.pos.findInRange(FIND_DROPPED_RESOURCES, 2, { filter: (r) => r.resourceType === RESOURCE_ENERGY });
  const pile = piles.sort((a, b) => b.amount - a.amount)[0];
  return choose(pile, economy.sourceContainer(source));
}

// Nothing lies at the source yet: walk to a miner that holds some, or wait near by.
/**
 * @param {Creep} creep
 * @param {Source} source
 */
function awaitLoad(creep, source) {
  const [miner] = source.pos.findInRange(FIND_MY_CREEPS, 1, {
    filter: (c) => c.memory.role === 'miner' && c.store[RESOURCE_ENERGY] > 0,
  });
  if (miner) creep.moveTo(miner, { reusePath: 10 });
  else if (!creep.pos.inRangeTo(source, 3)) creep.moveTo(source, { range: 3, reusePath: 10 });
}

// The creep's actions happen from the tile it starts the tick on, so it can act and already leave. Its store still
// reads as before, so these only move, and pick where the next tick will.

// A hauler that just emptied itself sets out for its next load.
/** @param {Creep} creep */
function headToLoad(creep) {
  if (creep.memory.role === 'remoteHauler') return remote.setOut(creep);
  if (creep.memory.role !== 'hauler') return;
  const source = Game.getObjectById(/** @type {Id<Source>} */ (creep.memory.source));
  if (!source) return;
  const from = loadAt(source);
  if (!from) awaitLoad(creep, source);
  else if (!creep.pos.isNearTo(from)) creep.moveTo(from, { reusePath: 10 });
}

// A hauler with energy goes on to where it unloads next, unless that is in reach already.
/**
 * @param {Creep} creep
 * @param {Structure} [full] a structure this tick's transfer fills
 * @param {number} [added] energy this tick's transfer brings the spawn and extensions
 */
function headToUnload(creep, full, added = 0) {
  const container = economy.controllerContainer(creep.room);
  const target = !skipsSpawn(creep, container, added) && hungryTarget(creep, full);
  if (target) {
    if (creep.memory.role === 'remoteHauler') creep.memory.target = target.id;
    if (!creep.pos.isNearTo(target)) creep.moveTo(target, { reusePath: 10 });
  } else if (container) {
    if (!creep.pos.isNearTo(container.pos)) creep.moveTo(container, { range: 1, reusePath: 10 });
  } else {
    const spot = economy.dropSpot(creep.room);
    if (!creep.pos.isEqualTo(spot)) creep.moveTo(spot, { reusePath: 10 });
  }
}

// Whether a remote hauler may skip the spawn and extensions: they hold at least half their capacity (exactly half counts),
// and no hostile is in the home room, where the towers come first. Without a spawn there is nothing to skip.
/**
 * @param {Room} room
 * @param {number} added energy on its way into them this tick
 */
function canSkipSpawn(room, added) {
  return (
    room.energyCapacityAvailable > 0 &&
    (room.energyAvailable + added) * 2 >= room.energyCapacityAvailable &&
    room.find(FIND_HOSTILE_CREEPS).length === 0
  );
}

// A remote hauler's trip to the spawn is long, so once the spawn and extensions are half full it goes to the container.
/**
 * @param {Creep} creep
 * @param {StructureContainer | undefined} container
 * @param {number} added
 */
function skipsSpawn(creep, container, added) {
  return Boolean(container) && creep.memory.role === 'remoteHauler' && canSkipSpawn(creep.room, added);
}

// The spawn and extensions first. The rest goes to the upgraders: into the container on
// the drop spot, or on the ground there while no container stands.
/** @param {Creep} creep */
function haul(creep) {
  const container = economy.controllerContainer(creep.room);
  if (!skipsSpawn(creep, container, 0) && deliver(creep)) return;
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
 * @param {Resource | StructureContainer} from
 */
function take(creep, from) {
  const result = 'store' in from ? creep.withdraw(from, RESOURCE_ENERGY) : creep.pickup(from);
  if (result === ERR_NOT_IN_RANGE) creep.moveTo(from, { reusePath: 10 });
  return result;
}

/** @param {Creep} creep */
function pickUpNearest(creep) {
  /** @type {(Resource | StructureContainer)[]} */
  const piles = creep.room.find(FIND_DROPPED_RESOURCES, {
    filter: (r) => r.resourceType === RESOURCE_ENERGY && r.amount >= WORTH_A_TRIP,
  });
  /** @type {StructureContainer[]} */
  const containers = creep.room.find(FIND_STRUCTURES, {
    filter: (s) => s.structureType === STRUCTURE_CONTAINER && s.store[RESOURCE_ENERGY] >= WORTH_A_TRIP,
  });
  const nearest = creep.pos.findClosestByPath([...piles, ...containers]);
  if (nearest) take(creep, nearest);
}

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
  if (creep.store[RESOURCE_ENERGY] <= creep.getActiveBodyparts(WORK)) {
    const [pile] = economy.pilesBeside(creep.pos);
    const from = choose(pile, economy.controllerContainer(creep.room));
    if (from) take(creep, from);
  }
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

function harvest(creep) {
  let source = Game.getObjectById(creep.memory.source);
  if (!source) {
    source = leastUsedSource(creep.room);
    if (!source) return;
    creep.memory.source = source.id;
  }
  if (creep.harvest(source) === ERR_NOT_IN_RANGE) creep.moveTo(source, { reusePath: 10 });
}

function leastUsedSource(room) {
  const used = {};
  for (const c of room.find(FIND_MY_CREEPS)) used[c.memory.source] = (used[c.memory.source] || 0) + 1;
  return room.find(FIND_SOURCES).sort((a, b) => (used[a.id] || 0) - (used[b.id] || 0))[0];
}

// Who gets energy: a tower under attack comes first. In peace a tower that is half full waits for the spawn.
/**
 * @param {Creep} creep
 * @param {Structure} [full] left out: a transfer is about to fill it
 */
function hungryTarget(creep, full) {
  /** @type {(StructureSpawn | StructureExtension | StructureTower)[]} */
  const hungry = creep.room.find(FIND_MY_STRUCTURES, {
    filter: (s) =>
      s !== full &&
      (s.structureType === STRUCTURE_SPAWN ||
        s.structureType === STRUCTURE_EXTENSION ||
        s.structureType === STRUCTURE_TOWER) &&
      s.store.getFreeCapacity(RESOURCE_ENERGY) > 0,
  });
  const attacked = creep.room.find(FIND_HOSTILE_CREEPS).length > 0;
  const towers = hungry.filter(
    (s) => s.structureType === STRUCTURE_TOWER && (attacked || s.store.getFreeCapacity(RESOURCE_ENERGY) >= TOWER_ROOM),
  );
  const urgent = hungry.filter(
    (s) => s.structureType !== STRUCTURE_TOWER || s.store[RESOURCE_ENERGY] < s.store.getCapacity(RESOURCE_ENERGY) / 2,
  );
  // A remote hauler keeps its target while that is hungry: there are many, and each search for the closest is costly.
  const kept = !attacked && creep.memory.role === 'remoteHauler' && urgent.find((s) => s.id === creep.memory.target);
  return (
    kept ||
    (attacked && creep.pos.findClosestByPath(towers)) ||
    creep.pos.findClosestByPath(urgent) ||
    creep.pos.findClosestByPath(towers)
  );
}

/** @param {Creep} creep */
function deliver(creep) {
  const target = hungryTarget(creep);
  if (!target) return false;
  if (creep.memory.role === 'remoteHauler') creep.memory.target = target.id;
  const result = creep.transfer(target, RESOURCE_ENERGY);
  if (result === ERR_NOT_IN_RANGE) creep.moveTo(target, { reusePath: 10 });
  else if (result === OK) unloaded(creep, target);
  return true;
}

// Leaves in the tick it unloads: for the next load when empty, else for the next one that is hungry.
/**
 * @param {Creep} creep
 * @param {StructureSpawn | StructureExtension | StructureTower} target
 */
function unloaded(creep, target) {
  if (creep.memory.role !== 'hauler' && creep.memory.role !== 'remoteHauler') return;
  const room = target.store.getFreeCapacity(RESOURCE_ENERGY);
  const free = Math.max(0, room - claim(target.id, Math.min(room, creep.store[RESOURCE_ENERGY])));
  if (creep.store[RESOURCE_ENERGY] <= free) headToLoad(creep);
  else headToUnload(creep, target, target.structureType === STRUCTURE_TOWER ? 0 : free);
}

/** @param {Creep} creep */
function build(creep) {
  // The tower protects everything else, so it is built first. A rampart takes one energy. Then containers, also when
  // one has to be replaced while extensions are waiting. Of the rest the site that is furthest along: only a finished
  // one is of use.
  const first = (type) => creep.pos.findClosestByPath(FIND_MY_CONSTRUCTION_SITES, { filter: (s) => s.structureType === type });
  const site =
    first(STRUCTURE_TOWER) ||
    first(STRUCTURE_RAMPART) ||
    first(STRUCTURE_CONTAINER) ||
    creep.room.find(FIND_MY_CONSTRUCTION_SITES).sort((a, b) => b.progress - a.progress)[0];
  if (!site) return false;
  if (creep.build(site) === ERR_NOT_IN_RANGE) creep.moveTo(site, { range: 3, reusePath: 10 });
  return true;
}

function upgrade(creep) {
  const controller = creep.room.controller;
  if (creep.upgradeController(controller) === ERR_NOT_IN_RANGE) {
    creep.moveTo(controller, { range: 3, reusePath: 10 });
  }
}

module.exports = { run };
