// The numbers behind static mining: how far each source is, where energy is dropped for the
// upgraders, and how big haulers should be.
const MINER_WORK = 5; // empties a source: 10 energy per tick
const CARRY_CAPACITY = 50;
const HAULER_TILES = 2; // tiles beside the drop spot that no upgrader may take: one in, one out
const UPGRADE_RANGE = 3; // tiles from which a creep can upgrade the controller
const REAR_PLACES = 4; // upgraders at most in the second row
const TRIP_OVERHEAD = 4; // ticks a round trip loses to loading, unloading and traffic

/** @type {Record<string, RoomPosition>} */
const spots = {};

// The drop spot, the ring around it and the second row are asked for dozens of times a tick, so each is worked out once
// per room and tick. By Room object, so that tests with several rooms at one tick don't share an answer. Callers must not
// change what they get.
/** @typedef {{ tick: number, spot?: RoomPosition, ring?: { haulers: RoomPosition[], places: RoomPosition[] }, rear?: RoomPosition[] }} Seen */
/** @type {WeakMap<Room, Seen>} */
const worked = new WeakMap();
/** @param {Room} room */
function thisTick(room) {
  let seen = worked.get(room);
  if (!seen || seen.tick !== Game.time) worked.set(room, (seen = { tick: Game.time }));
  return seen;
}

// When the energy of spawn and extensions stands still short of full, some of them can't be reached, and an order for a
// full spawn would wait for good: one dead extension stopped a room's orders for the rooms around it (#247).
// Ticks, while a creep that delivers there is alive. At 50 and 100 healthy rooms were judged low, up to 2% of the score.
const STANDSTILL = 150;
const AGAIN = 20; // at the value it forgot, which was seen to stand before
const ALONE_STANDSTILL = 300; // without one: a room whose haulers are all gone may only be poor
// A room judged too low orders at exactly that and never holds more, so it forgets. Learning again costs STANDSTILL.
const FORGET = 1500;
const LEAST = 300; // the spawn fills to that by itself
const DELIVERS = ['hauler', 'remoteHauler', 'harvester'];
/** @type {Record<string, { tick: number, energy: number, since: number, capacity: number, most?: number, learned?: number, last?: number }>} */
const fills = {};

// The energy to size orders by: the room's capacity, or what its spawn and extensions reach in the end. Worked out once
// per room and tick, so that every home gets the same answer about another one.
/** @param {Room} room */
function reachableCapacity(room) {
  const { name, energyAvailable: energy, energyCapacityAvailable: capacity } = room;
  let seen = fills[name];
  // A clock that went back is another world: only tests have that.
  if (!seen || Game.time < seen.tick) seen = fills[name] = { tick: -1, energy, capacity, since: Game.time };
  if (seen.tick !== Game.time) {
    seen.tick = Game.time;
    if (energy !== seen.energy) {
      seen.energy = energy;
      seen.since = Game.time;
    }
    // It holds more after all: what was known is wrong.
    if (energy > (seen.most ?? seen.last)) {
      delete seen.most;
      delete seen.last;
    }
    // The time is up, or there is more to fill now, which a room that orders at the limit would never show.
    if (seen.most !== undefined && (capacity > seen.capacity || Game.time >= seen.learned + FORGET)) {
      seen.last = seen.most;
      delete seen.most;
      seen.since = Game.time;
    }
    seen.capacity = capacity;
    if (energy >= LEAST && energy < capacity) learn(room, seen);
  }
  return Math.min(capacity, seen.most ?? capacity);
}

/**
 * @param {Room} room
 * @param {typeof fills[string]} seen
 */
function learn(room, seen) {
  // While every spawn is busy no order waits.
  if (room.find(FIND_MY_SPAWNS).every((s) => s.spawning)) {
    seen.since = Game.time;
    return;
  }
  const still = Game.time - seen.since;
  if (seen.most !== undefined || still < (seen.energy === seen.last ? AGAIN : STANDSTILL)) return;
  const delivers = (c) => DELIVERS.includes(c.memory.role) && (c.memory.home || c.room.name) === room.name;
  if (still < ALONE_STANDSTILL && !Object.values(Game.creeps || {}).some(delivers)) return;
  seen.most = seen.energy;
  seen.learned = Game.time;
}

function repeat(part, n) {
  return new Array(Math.max(0, n)).fill(part);
}

// The spawn that the room's geometry and dangers are measured from: the one on the place kept in Memory.homes
// (recovery.js), else the one with the lowest id. Not just the first that is found: with two that could change.
/**
 * @param {Room} room
 * @returns {StructureSpawn | undefined}
 */
function mainSpawn(room) {
  const spawns = room.find(FIND_MY_SPAWNS);
  const at = Memory.homes && Memory.homes[room.name] && Memory.homes[room.name].at;
  const kept = at && spawns.find((s) => s.pos.x === at.x && s.pos.y === at.y);
  return kept || spawns.reduce((low, s) => (!low || s.id < low.id ? s : low), undefined);
}

// The spawns that are on, the main one first. With more than the level allows, the game keeps only those nearest to
// the controller on, so the main one can be off. isActive() goes through all objects of the room: only asked then.
/** @param {Room} room */
function workingSpawns(room) {
  const spawns = room.find(FIND_MY_SPAWNS);
  if (spawns.length < 2) return spawns;
  const over = spawns.length > CONTROLLER_STRUCTURES[STRUCTURE_SPAWN][room.controller.level];
  const main = mainSpawn(room);
  const on = over ? spawns.filter((s) => s.isActive()) : spawns;
  return [...on].sort((a, b) => Number(b === main) - Number(a === main));
}

// One MOVE per CARRY keeps a full hauler at one tile per tick without roads.
/**
 * @param {number} energy
 * @param {number} carryParts
 */
function haulerBody(energy, carryParts) {
  const pairs = Math.min(carryParts, Math.floor(energy / 100), 25);
  return repeat(CARRY, pairs).concat(repeat(MOVE, pairs));
}

// CARRY parts that move everything mined during one round trip.
/**
 * @param {number} distance
 * @param {number} energyPerTick
 */
function carryNeeded(distance, energyPerTick) {
  return Math.ceil((energyPerTick * (2 * distance + TRIP_OVERHEAD)) / CARRY_CAPACITY);
}

// Whether a structure or construction site on this tile keeps creeps off it.
/** @param {RoomPosition} pos */
function isBlocked(pos) {
  const obstacles = /** @type {string[]} */ (OBSTACLE_OBJECT_TYPES);
  return [...pos.lookFor(LOOK_STRUCTURES), ...pos.lookFor(LOOK_CONSTRUCTION_SITES)].some((o) =>
    obstacles.includes(o.structureType),
  );
}

const isOpen = (terrain, x, y) => x > 0 && x < 49 && y > 0 && y < 49 && terrain.get(x, y) !== TERRAIN_MASK_WALL;

// The tiles around a position that creeps can stand on.
/**
 * @param {Room} room
 * @param {RoomPosition} pos
 */
function openAround(room, pos) {
  const terrain = room.getTerrain();
  const tiles = [];
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      if ((!dx && !dy) || !isOpen(terrain, pos.x + dx, pos.y + dy)) continue;
      const tile = new RoomPosition(pos.x + dx, pos.y + dy, room.name);
      if (!isBlocked(tile)) tiles.push(tile);
    }
  }
  return tiles;
}

// Who stands where around the drop spot. Haulers get the tiles nearest to the spawn. The upgraders' places come
// farthest first, so filling them in order never shuts off a free one.
/** @param {Room} room */
function dropRing(room) {
  const seen = thisTick(room);
  return (seen.ring ??= findRing(room));
}

/** @param {Room} room */
function findRing(room) {
  const spot = dropSpot(room);
  const spawn = mainSpawn(room);
  const far = (t) => (spawn ? (t.x - spawn.pos.x) ** 2 + (t.y - spawn.pos.y) ** 2 : 0);
  const ring = openAround(room, spot).sort((a, b) => far(b) - far(a));
  const places = ring.slice(0, -HAULER_TILES);
  // In a ring this small the upgrader takes the spot itself, and haulers drop beside it.
  return { haulers: ring.slice(-HAULER_TILES), places: places.length > 0 ? places : [spot] };
}

// Tiles for a second row of upgraders: in upgrade range, not beside the drop spot, but beside an upgrader's place, whose
// upgrader hands them energy. None is beside a hauler tile, so the haulers' way in stays open. Farthest from the spawn
// first, as the places.
/** @param {Room} room */
function rearPlaces(room) {
  const seen = thisTick(room);
  return (seen.rear ??= findRear(room));
}

/** @param {Room} room */
function findRear(room) {
  const spot = dropSpot(room);
  const { haulers, places } = dropRing(room);
  const spawn = mainSpawn(room);
  const far = (t) => (spawn ? (t.x - spawn.pos.x) ** 2 + (t.y - spawn.pos.y) ** 2 : 0);
  const terrain = room.getTerrain();
  const tiles = [];
  for (let x = spot.x - 2; x <= spot.x + 2; x++) {
    for (let y = spot.y - 2; y <= spot.y + 2; y++) {
      if (!isOpen(terrain, x, y)) continue;
      const tile = new RoomPosition(x, y, room.name);
      if (tile.getRangeTo(spot) !== 2 || tile.getRangeTo(room.controller.pos) > UPGRADE_RANGE) continue;
      if (haulers.some((h) => tile.getRangeTo(h) <= 1) || !places.some((p) => tile.getRangeTo(p) === 1)) continue;
      if (!isBlocked(tile)) tiles.push(tile);
    }
  }
  const walkable = spawn ? tiles.filter((t) => canReach(room, spawn.pos, t, places)) : tiles;
  return walkable.sort((a, b) => far(b) - far(a)).slice(0, REAR_PLACES);
}

// Whether an upgrader gets from the spawn to a tile while every place at the drop spot is taken. One that can't would
// stand in the haulers' way. Searched once per tile and global reset: buildings rarely change it.
/** @type {Record<string, boolean>} */
const reached = {};
/**
 * @param {Room} room
 * @param {RoomPosition} from
 * @param {RoomPosition} tile
 * @param {RoomPosition[]} places
 */
function canReach(room, from, tile, places) {
  const key = `${room.name}:${from.x},${from.y}:${tile.x},${tile.y}`;
  if (reached[key] === undefined) {
    const roomCallback = () => {
      const matrix = new PathFinder.CostMatrix();
      for (const { x, y } of places) matrix.set(x, y, 255);
      const obstacles = /** @type {string[]} */ (OBSTACLE_OBJECT_TYPES);
      for (const o of [...room.find(FIND_STRUCTURES), ...room.find(FIND_CONSTRUCTION_SITES)]) {
        if (obstacles.includes(o.structureType)) matrix.set(o.pos.x, o.pos.y, 255);
      }
      return matrix;
    };
    reached[key] = !PathFinder.search(from, { pos: tile, range: 0 }, { maxRooms: 1, roomCallback }).incomplete;
  }
  return reached[key];
}

// The tile where haulers drop energy: 2 from the controller, so every tile around it is in upgrade range.
/** @param {Room} room */
function dropSpot(room) {
  const seen = thisTick(room);
  return (seen.spot ??= findSpot(room));
}

/** @param {Room} room */
function findSpot(room) {
  // Haulers have to stand on it, so a cached spot that has been built on is picked again.
  if (spots[room.name] && !isBlocked(spots[room.name])) return spots[room.name];
  const terrain = room.getTerrain();
  const open = (x, y) => isOpen(terrain, x, y);
  const spawn = mainSpawn(room);
  const center = room.controller.pos;
  let best = null;
  for (let dx = -2; dx <= 2; dx++) {
    for (let dy = -2; dy <= 2; dy++) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) !== 2 || !open(center.x + dx, center.y + dy)) continue;
      const pos = new RoomPosition(center.x + dx, center.y + dy, room.name);
      if (isBlocked(pos)) continue;
      let score = 0;
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) if (open(pos.x + i, pos.y + j)) score++;
      if (spawn) score -= pos.getRangeTo(spawn) / 100;
      if (!best || score > best.score) best = { score, pos };
    }
  }
  spots[room.name] = best ? best.pos : center;
  return spots[room.name];
}

// Finished containers only: energy dropped on a site still lies on the ground.
/**
 * @param {Structure[]} structures
 * @returns {StructureContainer | undefined}
 */
function firstContainer(structures) {
  return /** @type {StructureContainer | undefined} */ (structures.find((s) => s.structureType === STRUCTURE_CONTAINER));
}

// The container the upgraders draw from, once it stands on the drop spot.
/** @param {Room} room */
function controllerContainer(room) {
  return firstContainer(dropSpot(room).lookFor(LOOK_STRUCTURES));
}

// The container a source's miner fills, once it stands.
/** @param {Source} source */
function sourceContainer(source) {
  const spot = dropSpot(source.room);
  return firstContainer(source.pos.findInRange(FIND_STRUCTURES, 1).filter((s) => !s.pos.isEqualTo(spot)));
}

// Where a source's container stands or is being built. Its first miner stands there and the others around it.
/** @param {Source} source */
function sourceSite(source) {
  const spot = dropSpot(source.room);
  return source.pos
    .findInRange(FIND_MY_CONSTRUCTION_SITES, 1)
    .find((s) => s.structureType === STRUCTURE_CONTAINER && !s.pos.isEqualTo(spot));
}

// The energy piles a creep on this tile can pick up, biggest first.
/** @param {RoomPosition} pos */
function pilesBeside(pos) {
  return pos
    .findInRange(FIND_DROPPED_RESOURCES, 1, { filter: (r) => r.resourceType === RESOURCE_ENERGY })
    .sort((a, b) => b.amount - a.amount);
}

// What waits for the upgraders, on the ground and in their container.
/** @param {Room} room */
function controllerPile(room) {
  const container = controllerContainer(room);
  return pilesBeside(dropSpot(room)).reduce((n, r) => n + r.amount, container ? container.store[RESOURCE_ENERGY] : 0);
}

module.exports = {
  MINER_WORK, repeat, haulerBody, carryNeeded, dropSpot, dropRing, rearPlaces, controllerContainer, sourceContainer, sourceSite,
  openAround, pilesBeside, controllerPile, mainSpawn, workingSpawns, reachableCapacity,
};
