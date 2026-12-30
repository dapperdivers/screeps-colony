// What the spawn decides on, read from the room.
const economy = require('economy');
const filler = require('role.filler');
const hub = require('hub');
const strategy = require('strategy');
const upgrader = require('role.upgrader');

const HARVEST_PER_WORK = 2;
const MAX_MINERS = 3; // per source
// Ticks an upgrader is ordered ahead at most. Without a limit a long swamp way takes longer than a creep lives, every
// new upgrader would count as dying, and the spawn would order them without end.
const MOST_AHEAD = 500;

// Paths don't change without new walls, so keep them until the next global reset.
/** @type {Record<string, { spawn: number, farther: number }>} */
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

// Ticks before a miner dies at which its replacement must be ordered to arrive in time.
/**
 * @param {number} distance
 * @param {number} work
 */
function replaceAhead(distance, work) {
  return 3 * (work + 1) + distance * Math.max(1, work);
}

// Steps from a source to the spawn, or to the farther of the spawn and the drop spot once upgraders wait there.
/**
 * @param {Room} room
 * @param {StructureSpawn} spawn
 * @param {Source} source
 * @param {boolean} upgrading
 */
function sourceDistance(room, spawn, source, upgrading) {
  const end = hub.income(room);
  const key = `${source.id}:${end.x},${end.y}`;
  const known = distances[key];
  if (known) return upgrading ? known.farther : known.spawn;
  const steps = (pos) => source.pos.findPathTo(pos, { ignoreCreeps: true }).length;
  const toSpawn = Math.max(1, steps(spawn.pos));
  distances[key] = { spawn: toSpawn, farther: Math.max(toSpawn, steps(end)) };
  return sourceDistance(room, spawn, source, upgrading);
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
  const { plan } = hub.state(room);
  const { filler: fills, builderUnits, minerWork, upgraderWork: mostWork, upgraderCarry } = strategy.of(room);
  const sources = room.find(FIND_SOURCES).map((source) => {
    const distance = sourceDistance(room, spawn, source, upgraders.length > 0);
    const mine = miners.filter((c) => c.memory.source === source.id);
    const lasting = mine.filter((c) => !(c.ticksToLive <= replaceAhead(distance, parts(c, WORK))));
    return {
      id: source.id,
      distance,
      // Miners due for replacement don't count here, so a source with one open tile can still order the next one.
      miners: lasting.length,
      maxMiners: Math.min(MAX_MINERS, economy.openAround(room, source.pos).length),
      minerWork,
      linked: Boolean(hub.linkOf(source)),
      paved: Boolean(plan.paved && plan.trunk.source === source.id),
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
    upgraderCarry,
    builderUnits,
    way,
    upkeep: upgrader.shares() ? upkeep(room.name) : undefined,
    level: room.controller.level,
    places: economy.dropRing(room).places.length,
    rear: upgrader.rearPlaces(room).length,
    pile: economy.controllerPile(room) + hub.waiting(room),
    served: hub.served(room),
    filler: { wanted: filler.wanted(room, fills) },
    energy: room.energyAvailable,
    hasSites: sites.length > 0,
    towerSite: sites.some((s) => s.structureType === STRUCTURE_TOWER),
  };
}

module.exports = { survey, replaceAhead };
