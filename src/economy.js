// The numbers behind static mining: how far each source is, where energy is dropped for the
// upgraders, and how big miners, haulers and upgraders should be.
const MINER_WORK = 5; // empties a source: 10 energy per tick
const HARVEST_PER_WORK = 2;
const CARRY_CAPACITY = 50;
const MAX_MINERS = 3; // per source
const HAULER_TILES = 2; // tiles beside the drop spot that no upgrader may take: one in, one out
const TRIP_OVERHEAD = 4; // ticks a round trip loses to loading, unloading and traffic

// Paths don't change without new walls, so keep them until the next global reset.
/** @type {Record<string, { spawn: number, farther: number }>} */
const distances = {};
/** @type {Record<string, RoomPosition>} */
const spots = {};

function repeat(part, n) {
  return new Array(Math.max(0, n)).fill(part);
}

// A miner that empties the source alone as soon as one fits: every miner's pile decays by itself, so one beats
// three. Until then as many WORK as fit, up to what the source misses. One MOVE is enough for a creep that walks once.
/**
 * @param {number} energy
 * @param {number} missing
 */
function minerBody(energy, missing = MINER_WORK) {
  const fits = Math.floor((energy - 50) / 100);
  if (fits >= MINER_WORK) return repeat(WORK, MINER_WORK).concat(MOVE);
  // One of several needs a CARRY, to hand its energy to the one on the container.
  const work = Math.min(missing, Math.floor((energy - 100) / 100));
  return work > 0 ? repeat(WORK, work).concat(CARRY, MOVE) : [];
}

// One MOVE per CARRY keeps a full hauler at one tile per tick on plain ground, one for two CARRY on roads.
/**
 * @param {number} energy
 * @param {number} carryParts
 * @param {number} perMove CARRY for each MOVE
 */
function haulerBody(energy, carryParts, perMove = 1) {
  const units = Math.min(Math.ceil(carryParts / perMove), Math.floor(energy / (50 * perMove + 50)), Math.floor(50 / (perMove + 1)));
  return repeat(CARRY, units * perMove).concat(repeat(MOVE, units));
}

// An upgrader parks beside the energy pile, so it needs little CARRY or MOVE.
/** @param {number} energy */
function upgraderBody(energy) {
  let work = 0;
  while (work < 8 && (work + 1) * 100 + 50 + 50 * Math.ceil((work + 1) / 4) <= energy) work++;
  return work > 0 ? repeat(WORK, work).concat(CARRY, repeat(MOVE, Math.ceil(work / 4))) : [];
}

// CARRY parts that move everything mined during one round trip.
/**
 * @param {number} distance
 * @param {number} energyPerTick
 */
function carryNeeded(distance, energyPerTick) {
  return Math.ceil((energyPerTick * (2 * distance + TRIP_OVERHEAD)) / CARRY_CAPACITY);
}

// Ticks before a miner dies at which its replacement must be ordered to arrive in time.
/**
 * @param {number} distance
 * @param {number} work
 */
function replaceAhead(distance, work) {
  return 3 * (work + 1) + distance * Math.max(1, work);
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
  const spot = dropSpot(room);
  const spawn = room.find(FIND_MY_SPAWNS)[0];
  const far = (t) => (spawn ? (t.x - spawn.pos.x) ** 2 + (t.y - spawn.pos.y) ** 2 : 0);
  const ring = openAround(room, spot).sort((a, b) => far(b) - far(a));
  const places = ring.slice(0, -HAULER_TILES);
  // In a ring this small the upgrader takes the spot itself, and haulers drop beside it.
  return { haulers: ring.slice(-HAULER_TILES), places: places.length > 0 ? places : [spot] };
}

// The tile where haulers drop energy: 2 from the controller, so every tile around it is in upgrade range.
/** @param {Room} room */
function dropSpot(room) {
  // Haulers have to stand on it, so a cached spot that has been built on is picked again.
  if (spots[room.name] && !isBlocked(spots[room.name])) return spots[room.name];
  const terrain = room.getTerrain();
  const open = (x, y) => isOpen(terrain, x, y);
  const spawn = room.find(FIND_MY_SPAWNS)[0];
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

// Steps from a source to the spawn, or to the farther of the spawn and the drop spot once upgraders wait there.
/**
 * @param {Room} room
 * @param {StructureSpawn} spawn
 * @param {Source} source
 * @param {boolean} upgrading
 */
function sourceDistance(room, spawn, source, upgrading) {
  const known = distances[source.id];
  if (known) return upgrading ? known.farther : known.spawn;
  const steps = (pos) => source.pos.findPathTo(pos, { ignoreCreeps: true }).length;
  const toSpawn = Math.max(1, steps(spawn.pos));
  distances[source.id] = { spawn: toSpawn, farther: Math.max(toSpawn, steps(dropSpot(room))) };
  return sourceDistance(room, spawn, source, upgrading);
}

// What the spawn decides on: every source with the miner and haulers it has now, nearest first.
/**
 * @param {Room} room
 * @param {StructureSpawn} spawn
 */
function survey(room, spawn) {
  const creeps = room.find(FIND_MY_CREEPS);
  const role = (name) => creeps.filter((c) => c.memory.role === name);
  const parts = (c, type) => c.body.filter((p) => p.type === type).length;
  const work = (list) => list.reduce((n, c) => n + parts(c, WORK), 0);
  const miners = role('miner');
  const haulers = role('hauler');
  const upgraders = role('upgrader');
  const container = controllerContainer(room);
  const sources = room.find(FIND_SOURCES).map((source) => {
    const distance = sourceDistance(room, spawn, source, upgraders.length > 0);
    const mine = miners.filter((c) => c.memory.source === source.id);
    const lasting = mine.filter((c) => !(c.ticksToLive <= replaceAhead(distance, parts(c, WORK))));
    return {
      id: source.id,
      distance,
      // Miners due for replacement don't count here, so a source with one open tile can still order the next one.
      miners: lasting.length,
      maxMiners: Math.min(MAX_MINERS, openAround(room, source.pos).length),
      missingWork: Math.max(0, MINER_WORK - work(lasting)),
      // Capped, because a miner and its replacement overlap for a while.
      energyPerTick: HARVEST_PER_WORK * Math.min(MINER_WORK, work(mine)),
      carry: haulers.filter((c) => c.memory.source === source.id).reduce((n, c) => n + parts(c, CARRY), 0),
    };
  });
  // The miners build their own source's container, so it needs no builder unless none of them can carry.
  const own = room
    .find(FIND_SOURCES)
    .filter((source) => miners.some((c) => c.memory.source === source.id && parts(c, CARRY) > 0))
    .map(sourceSite);
  const sites = room.find(FIND_MY_CONSTRUCTION_SITES).filter(
    // Roads are built from the surplus by their own creeps (roads.js), so they change nothing here.
    (s) => s.structureType !== STRUCTURE_ROAD && !own.some((o) => o && o.id === s.id),
  );
  return {
    sources: sources.sort((a, b) => a.distance - b.distance),
    harvesters: role('harvester').length,
    builders: role('builder').length,
    upgraders: upgraders.length,
    upgraderWork: work(upgraders),
    places: dropRing(room).places.length,
    // What waits for the upgraders, on the ground and in their container.
    pile: pilesBeside(dropSpot(room)).reduce((n, r) => n + r.amount, container ? container.store[RESOURCE_ENERGY] : 0),
    energy: room.energyAvailable,
    hasSites: sites.length > 0,
    towerSite: sites.some((s) => s.structureType === STRUCTURE_TOWER),
  };
}

module.exports = {
  minerBody, haulerBody, upgraderBody, carryNeeded, replaceAhead, dropSpot, dropRing, controllerContainer, sourceContainer,
  sourceSite, openAround, pilesBeside, survey,
};
