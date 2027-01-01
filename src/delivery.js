// Where a loaded creep takes its energy, and where it goes next: haulers, remote haulers and the harvester.
const economy = require('economy');
const remote = require('remote');
const park = require('park');
const { claim, choose } = require('energy');

// Room a tower needs before it draws haulers in peace. It spends 10 at a time on repairs, and if that were enough,
// every loaded hauler would head for it and none for the upgraders.
const TOWER_ROOM = 100;

// Ticks a hauler waits for the drop spot before it drops beside it. Every extra pile decays and is out of some
// upgraders' reach, so it must not happen each time two haulers meet. Never doing it jams them for good.
const MAX_WAIT = 3;

// After a colony lost what supplies its spawn (spawning.js orders a harvester), the home haulers fill the extensions of a
// grown room for a long while before the controller gets anything. So until they were full once, or for one creep's life,
// an almost empty controller container comes first once spawn and extensions hold this much.
const SPAWN_FLOOR = 1500;
const UPGRADERS_WAIT = 200; // energy in the controller's container under which it counts as almost empty
const UNFED_TICKS = 1500;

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

// An empty remote hauler at home whose room is closed has nowhere to go: remote.act() leaves it where it unloaded, and on
// the tiles kept for haulers beside the controller's container it blocks every load (#338). So it walks towards the spawn
// until it is ASIDE from the drop spot. Where the way between them is narrow (park.narrow), that is not enough (#372):
// there, one that is near the drop spot or on a way parks on a tile out of it, or walks off as above if the room has none.
const ASIDE = 4;

// True when it is such a hauler: that is all for this tick. Not for a room of ours, where remote.act() hands it over.
/** @param {Creep} creep */
function standAside(creep) {
  const { role, home, room } = creep.memory;
  if (role !== 'remoteHauler') return false;
  const idle = creep.store[RESOURCE_ENERGY] === 0 && creep.room.name === home && !remote.owned(room) &&
    Boolean(Memory.remote?.[home]?.[room]) && remote.closedTo(home, room);
  const spawn = idle && economy.mainSpawn(creep.room);
  if (!spawn) {
    delete creep.memory.park; // its tile is free for others
    return false;
  }
  // On an exit tile the game would move it out of the room: remote.act() takes it further in.
  if (!creep.memory.park && remote.nearExit(creep.pos)) return false;
  // In open ground a few waiting creeps stop nobody: a few steps off the drop spot are enough there.
  if (!park.narrow(creep.room, spawn)) {
    delete creep.memory.park;
    if (remote.nearExit(creep.pos)) return false;
    if (creep.pos.getRangeTo(economy.dropSpot(creep.room)) < ASIDE) creep.moveTo(spawn, { reusePath: 10 });
    return true;
  }
  // One that is out of everybody's way where it stands stays: walking off and back costs it for nothing.
  const near = creep.pos.getRangeTo(economy.dropSpot(creep.room)) <= ASIDE;
  if (!creep.memory.park && !near && !park.inWay(creep, spawn)) return true;
  const at = park.tileFor(creep, spawn);
  if (at) {
    if (creep.pos.x !== at.x || creep.pos.y !== at.y) creep.moveTo(at.x, at.y, { reusePath: 10, maxRooms: 1 });
    return true;
  }
  // On an exit tile the game would move it out of the room: remote.act() takes it further in.
  if (remote.nearExit(creep.pos)) return false;
  if (creep.pos.getRangeTo(economy.dropSpot(creep.room)) < ASIDE) creep.moveTo(spawn, { reusePath: 10 });
  return true;
}

// Brings the upgraders of the creep's room its load: into the container on the drop spot, or onto the ground there while
// no container stands.
/** @param {Creep} creep */
function stock(creep) {
  const container = economy.controllerContainer(creep.room);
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

/** @param {Room} room */
function supplyLost(room) {
  Memory.homes = Memory.homes || {};
  const home = (Memory.homes[room.name] = Memory.homes[room.name] || {});
  home.unfed = Game.time + UNFED_TICKS;
}

// Forgets the loss once spawn and extensions are full, or a creep's life has passed.
/** @param {Room} room */
function fed(room) {
  // Asked every tick, so that a standstill of the energy is seen (economy.js).
  const capacity = economy.reachableCapacity(room);
  const home = Memory.homes && Memory.homes[room.name];
  if (!home || !home.unfed) return;
  if (room.energyAvailable >= capacity || Game.time >= home.unfed) delete home.unfed;
}

// Whether a home hauler goes to the controller although the spawn and extensions are hungry.
/**
 * @param {Room} room
 * @param {StructureContainer} container
 * @param {number} added energy on its way into them this tick
 */
function upgradersFirst(room, container, added) {
  const home = Memory.homes && Memory.homes[room.name];
  return (
    Boolean(home && home.unfed) &&
    container.store[RESOURCE_ENERGY] < UPGRADERS_WAIT &&
    room.energyAvailable + added >= SPAWN_FLOOR &&
    room.find(FIND_HOSTILE_CREEPS).length === 0
  );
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
// A home hauler only does while the upgraders wait after a loss.
/**
 * @param {Creep} creep
 * @param {StructureContainer | undefined} container
 * @param {number} added
 */
function skipsSpawn(creep, container, added) {
  if (!container) return false;
  if (creep.memory.role === 'hauler') return upgradersFirst(creep.room, container, added);
  return creep.memory.role === 'remoteHauler' && canSkipSpawn(creep.room, added);
}

module.exports = { hungryTarget, deliver, unloaded, headToLoad, headToUnload, standAside, loadAt, awaitLoad, canSkipSpawn, skipsSpawn, stock, supplyLost, fed };
