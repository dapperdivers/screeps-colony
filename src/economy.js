// The numbers behind static mining: how far each source is, where energy is dropped for the
// upgraders, and how big miners, haulers and upgraders should be.
const MINER_WORK = 5; // empties a source: 10 energy per tick
const HARVEST_PER_WORK = 2;
const CARRY_CAPACITY = 50;
const TRIP_OVERHEAD = 4; // ticks a round trip loses to loading, unloading and traffic

// Paths don't change without new walls, so keep them until the next global reset.
/** @type {Record<string, number>} */
const distances = {};
/** @type {Record<string, RoomPosition>} */
const spots = {};

function repeat(part, n) {
  return new Array(Math.max(0, n)).fill(part);
}

// As many WORK as fit, up to 5. One MOVE is enough for a creep that walks once.
/** @param {number} energy */
function minerBody(energy) {
  const work = Math.min(MINER_WORK, Math.floor((energy - 50) / 100));
  return work > 0 ? repeat(WORK, work).concat(MOVE) : [];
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

// The tile where haulers drop energy: 2 from the controller, so every tile around it is in upgrade range.
/** @param {Room} room */
function dropSpot(room) {
  // Haulers have to stand on it, so a cached spot that has been built on is picked again.
  if (spots[room.name] && !isBlocked(spots[room.name])) return spots[room.name];
  const terrain = room.getTerrain();
  const open = (x, y) => x > 0 && x < 49 && y > 0 && y < 49 && terrain.get(x, y) !== TERRAIN_MASK_WALL;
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

/** @param {Room} room */
function dropPile(room) {
  return dropSpot(room).lookFor(LOOK_RESOURCES).find((r) => r.resourceType === RESOURCE_ENERGY);
}

// Steps from a source to the farther of its two destinations.
/**
 * @param {Room} room
 * @param {StructureSpawn} spawn
 * @param {Source} source
 */
function sourceDistance(room, spawn, source) {
  if (distances[source.id]) return distances[source.id];
  const steps = (pos) => source.pos.findPathTo(pos, { ignoreCreeps: true }).length;
  distances[source.id] = Math.max(1, steps(spawn.pos), steps(dropSpot(room)));
  return distances[source.id];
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
  const miners = role('miner');
  const haulers = role('hauler');
  const upgraders = role('upgrader');
  const pile = dropPile(room);
  const sites = room.find(FIND_MY_CONSTRUCTION_SITES);
  const sources = room.find(FIND_SOURCES).map((source) => {
    const distance = sourceDistance(room, spawn, source);
    const mine = miners.filter((c) => c.memory.source === source.id);
    const lasting = mine.filter((c) => !(c.ticksToLive <= replaceAhead(distance, parts(c, WORK))));
    return {
      id: source.id,
      distance,
      miners: lasting.length,
      // Not the sum: a miner and its replacement overlap for a while.
      energyPerTick: HARVEST_PER_WORK * Math.max(0, ...mine.map((c) => parts(c, WORK))),
      carry: haulers.filter((c) => c.memory.source === source.id).reduce((n, c) => n + parts(c, CARRY), 0),
    };
  });
  return {
    sources: sources.sort((a, b) => a.distance - b.distance),
    harvesters: role('harvester').length,
    builders: role('builder').length,
    upgraders: upgraders.length,
    upgraderWork: upgraders.reduce((n, c) => n + parts(c, WORK), 0),
    pile: pile ? pile.amount : 0,
    hasSites: sites.length > 0,
    towerSite: sites.some((s) => s.structureType === STRUCTURE_TOWER),
  };
}

module.exports = { minerBody, haulerBody, upgraderBody, carryNeeded, replaceAhead, dropSpot, dropPile, survey };
