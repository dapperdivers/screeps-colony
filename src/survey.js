// What the spawn decides on, read from the room.
const economy = require('economy');
const strategy = require('strategy');
const upgrader = require('role.upgrader');
const remote = require('remote');

const HARVEST_PER_WORK = 2;
const MAX_MINERS = 3; // per source
// Ticks an upgrader is ordered ahead at most. Without a limit a long swamp way takes longer than a creep lives, every
// new upgrader would count as dying, and the spawn would order them without end.
const MOST_AHEAD = 500;

// Paths don't change without new walls, so keep them until the next global reset.
/** @typedef {{ steps: number, swamp: number }} Way steps of a way, and how many of them are swamp */
/** @type {Record<string, { spawn: Way, spot: Way }>} */
const distances = {};
/** @type {Record<string, number>} */
const ways = {};

// The way of a new upgrader from the spawn to the drop spot, in plain tiles: a swamp tile takes five times as long.
/**
 * @param {Room} room
 * @param {StructureSpawn} spawn
 */
function upgraderWay(room, spawn) {
  const spot = economy.dropSpot(room);
  const key = `${room.name}:${spawn.pos.x},${spawn.pos.y}:${spot.x},${spot.y}`;
  if (ways[key] === undefined) {
    const terrain = room.getTerrain();
    ways[key] = spawn.pos
      .findPathTo(spot, { ignoreCreeps: true })
      .reduce((n, step) => n + (terrain.get(step.x, step.y) & TERRAIN_MASK_SWAMP ? 5 : 1), 0);
  }
  return ways[key];
}

// A miner has one MOVE, so it takes `work` ticks for a plain tile and five times that for a swamp tile. `swampWay` is the
// real way from the spawn: the lead is the larger of that and the plain one, which counts the farther of spawn and drop
// spot. No miner is due in the first half of its life, or a long way through swamp would order miners without end.
/**
 * @param {number} distance
 * @param {number} work
 * @param {Way} [swampWay]
 */
function replaceAhead(distance, work, swampWay) {
  const lead = (tiles) => 3 * (work + 1) + tiles * Math.max(1, work);
  if (!swampWay?.swamp) return lead(distance);
  return Math.min(CREEP_LIFE_TIME / 2, Math.max(lead(distance), lead(swampWay.steps + 4 * swampWay.swamp)));
}

// The ways from a source to the spawn and to the drop spot, searched once per source and global reset.
/**
 * @param {Room} room
 * @param {StructureSpawn} spawn
 * @param {Source} source
 */
function sourceWays(room, spawn, source) {
  if (!distances[source.id]) {
    const terrain = room.getTerrain();
    const way = (pos) => {
      const path = source.pos.findPathTo(pos, { ignoreCreeps: true });
      return { steps: path.length, swamp: path.filter((step) => terrain.get(step.x, step.y) & TERRAIN_MASK_SWAMP).length };
    };
    distances[source.id] = { spawn: way(spawn.pos), spot: way(economy.dropSpot(room)) };
  }
  return distances[source.id];
}

// Steps from a source to the spawn, or to the farther of the spawn and the drop spot once upgraders wait there.
/**
 * @param {{ spawn: Way, spot: Way }} ways
 * @param {boolean} upgrading
 */
function sourceDistance(ways, upgrading) {
  const toSpawn = Math.max(1, ways.spawn.steps);
  return upgrading ? Math.max(toSpawn, ways.spot.steps) : toSpawn;
}

// A hauler's way in plain tiles each way. Only a loaded one is slow in swamp: a round trip is 2 * steps + 4 * swamp.
// Without swamp it equals sourceDistance().
/**
 * @param {{ spawn: Way, spot: Way }} ways
 * @param {boolean} upgrading
 */
function haulDistance(ways, upgrading) {
  const loaded = (way) => way.steps + 2 * way.swamp;
  const toSpawn = Math.max(1, loaded(ways.spawn));
  return upgrading ? Math.max(toSpawn, loaded(ways.spot)) : toSpawn;
}

// What the sources of a young home need, nearest first, for the grown home that sends their crews (settle.js): the same way
// for the haulers as in survey(), so that both homes order by one number.
/** @param {Room} room */
function needs(room) {
  const spawn = economy.mainSpawn(room);
  const upgrading = room.find(FIND_MY_CREEPS).some((c) => c.memory.role === 'upgrader');
  return room
    .find(FIND_SOURCES)
    .map((source) => {
      const ways = sourceWays(room, spawn, source);
      const maxMiners = Math.min(MAX_MINERS, economy.openAround(room, source.pos).length);
      return { id: source.id, distance: sourceDistance(ways, upgrading), haul: haulDistance(ways, upgrading), maxMiners };
    })
    .sort((a, b) => a.distance - b.distance);
}

// Energy per tick that keeps a home's living creeps replaced: each body's cost over its lifetime.
/** @param {string} home */
function upkeep(home) {
  return Object.values(Game.creeps)
    .filter((c) => (c.memory.home || c.room.name) === home)
    .reduce((n, c) => {
      const lifetime = c.body.some((p) => p.type === CLAIM) ? CREEP_CLAIM_LIFE_TIME : CREEP_LIFE_TIME;
      return n + c.body.reduce((cost, p) => cost + BODYPART_COST[p.type], 0) / lifetime;
    }, 0);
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
  // A place at the controller stands empty until the next upgrader has been spawned and has walked there, so that one
  // is ordered ahead. A creep still in the spawn has no ticksToLive and stays.
  const way = upgraderWay(room, spawn);
  const due = (c) => c.ticksToLive <= Math.min(MOST_AHEAD, 3 * c.body.length + way * Math.ceil(parts(c, WORK) / parts(c, MOVE)));
  const staying = upgraders.filter((c) => !due(c));
  const { minerWork, upgraderWork: mostWork } = strategy.of(room);
  // With one room everything stays as it was (#333).
  const spread = remote.spread();
  const sources = room.find(FIND_SOURCES).map((source) => {
    const ways = sourceWays(room, spawn, source);
    const distance = sourceDistance(ways, upgraders.length > 0);
    const swampWay = spread ? ways.spawn : undefined;
    const mine = miners.filter((c) => c.memory.source === source.id);
    const lasting = mine.filter((c) => !(c.ticksToLive <= replaceAhead(distance, parts(c, WORK), swampWay)));
    const container = economy.sourceContainer(source);
    return {
      id: source.id,
      distance,
      haul: spread ? haulDistance(ways, upgraders.length > 0) : distance,
      full: Boolean(container && container.store.getFreeCapacity(RESOURCE_ENERGY) === 0),
      // Miners due for replacement don't count here, so a source with one open tile can still order the next one.
      miners: lasting.length,
      maxMiners: Math.min(MAX_MINERS, economy.openAround(room, source.pos).length),
      minerWork,
      missingWork: Math.max(0, economy.MINER_WORK - work(lasting)),
      // Capped, because a miner and its replacement overlap for a while.
      energyPerTick: HARVEST_PER_WORK * Math.min(economy.MINER_WORK, work(mine)),
      carry: haulers.filter((c) => c.memory.source === source.id).reduce((n, c) => n + parts(c, CARRY), 0),
    };
  });
  // Small miners build their own source's container, so it needs no builder unless none of them can carry. A full one
  // carries to repair, and builds too, but alone it is slow: it only does while the spawn is full.
  const own = room
    .find(FIND_SOURCES)
    .filter((source) => miners.some((c) => c.memory.source === source.id && parts(c, CARRY) > 0 && parts(c, WORK) < economy.MINER_WORK))
    .map(economy.sourceSite);
  const sites = room.find(FIND_MY_CONSTRUCTION_SITES).filter((s) => !own.some((o) => o && o.id === s.id));
  return {
    sources: sources.sort((a, b) => a.distance - b.distance),
    harvesters: role('harvester').length,
    builders: role('builder').length,
    upgraders: staying.length,
    upgraderWork: work(staying),
    mostWork,
    way,
    upkeep: upgrader.shares() ? upkeep(room.name) : undefined,
    level: room.controller.level,
    places: economy.dropRing(room).places.length,
    rear: upgrader.rearPlaces(room).length,
    pile: economy.controllerPile(room),
    energy: room.energyAvailable,
    hasSites: sites.length > 0,
    towerSite: sites.some((s) => s.structureType === STRUCTURE_TOWER),
  };
}

module.exports = { survey, needs, replaceAhead };
