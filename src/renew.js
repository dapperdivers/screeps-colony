// The spawn renews an old remote hauler that has just brought a load, instead of building a new one that walks out
// empty (#206). The hauler asks (run), stands beside the spawn and pays with its load; the spawn decides (serve).
const economy = require('economy');
const remote = require('remote');

const RENEW_AT = 350; // ticks to live from which a hauler asks
const TOO_OLD = 40; // and below which it is not worth it
const MIN_LEVEL = 4;
const MIN_PARTS = 12;
const PATIENCE = 90; // ticks from the request after which it gives up
// Renewing keeps more creeps alive, and two rooms share the CPU of one: only while the bucket is full.
const FULL_BUCKET = 10000;
const SOON = 10; // ticks a spawn may still have on a creep when one asks

/** @param {Creep} creep */
const asks = (creep) => creep.memory.role === 'remoteHauler' && creep.memory.home === creep.room.name;

/** @param {Creep} _creep */
const startAt = (_creep) => RENEW_AT;

/** @param {Room} room */
const waiting = (room) => Object.values(Game.creeps).find((c) => c.memory.renew && c.room.name === room.name);

// The spawn that renews: the main one, while it is the only one that may order. With two, renewing gained nothing clear
// at level 7 (#212).
/** @param {Room} room */
function renewer(room) {
  const spawns = remote.orderingSpawns(room);
  const main = economy.mainSpawn(room);
  return spawns.length === 1 && spawns[0] === main ? main : undefined;
}

/** @param {Creep} creep @param {boolean} [never] whether it has asked for the last time */
function drop(creep, never) {
  delete creep.memory.renew;
  delete creep.memory.fits;
  if (never) creep.memory.noRenew = true;
}

/** @param {Creep} creep @param {StructureSpawn | undefined} spawn */
function mayAsk(creep, spawn) {
  const { room } = creep;
  return (
    Boolean(spawn) &&
    creep.ticksToLive <= startAt(creep) &&
    creep.ticksToLive >= TOO_OLD &&
    room.controller.level >= MIN_LEVEL &&
    creep.body.length >= MIN_PARTS &&
    // Renewing doesn't heal destroyed parts.
    creep.hits === creep.hitsMax &&
    !(spawn.spawning && spawn.spawning.remainingTime > SOON) &&
    Game.cpu.bucket >= FULL_BUCKET &&
    // Only where the spawn is the limit. On the poor maps renewing cost energy.
    remote.shortOfTime(room) &&
    !remote.poorNeighbors(room.name) &&
    remote.growing(room) &&
    !waiting(room)
  );
}

// The tiles on the ways to the remote rooms, in the home room. Memory has them as 4 digits each.
/** @param {string} home */
function routeTiles(home) {
  const tiles = new Set();
  for (const record of Object.values(Memory.remote?.[home] || {})) {
    for (const plan of [...Object.values(record.sources || {}), record.controller, record.way]) {
      for (const [room, digits] of plan?.path || []) {
        if (room !== home) continue;
        for (let i = 0; i < digits.length; i += 4) tiles.add(digits.slice(i, i + 4));
      }
    }
  }
  return tiles;
}

const digits = ({ x, y }) => String(x).padStart(2, '0') + String(y).padStart(2, '0');

// Where the creep can wait: beside the spawn, out of the haulers' way, and never on the last free tile there.
/** @param {Creep} creep @param {StructureSpawn} spawn */
function place(creep, spawn) {
  const { room } = creep;
  const free = economy.openAround(room, spawn.pos).filter((t) => t.lookFor(LOOK_CREEPS).every((c) => c.name === creep.name));
  if (free.length < 2) return undefined;
  const routes = routeTiles(room.name);
  const spot = economy.dropSpot(room);
  const ring = economy.dropRing(room).haulers;
  const busy = (t) => routes.has(digits(t)) || [spot, ...ring].some((o) => o.x === t.x && o.y === t.y);
  const good = free.filter((t) => !busy(t));
  return good.find((t) => t.x === creep.pos.x && t.y === creep.pos.y) || good.sort((a, b) => creep.pos.getRangeTo(a) - creep.pos.getRangeTo(b))[0];
}

// Whether the creep is busy being renewed this tick. Else its role goes on as usual.
/** @param {Creep} creep */
function run(creep) {
  const { memory, room } = creep;
  if (memory.noRenew || !asks(creep)) return false;
  if (!memory.working) {
    // The load is gone.
    if (memory.renew) drop(creep, creep.ticksToLive <= startAt(creep));
    return false;
  }
  if (!memory.renew && !mayAsk(creep, renewer(room))) return false;
  memory.renew = memory.renew || Game.time;
  const spawn = renewer(room);
  const full = creep.ticksToLive + Math.floor(600 / creep.body.length) > CREEP_LIFE_TIME;
  if (full || !spawn || !remote.growing(room) || creep.hits < creep.hitsMax) return drop(creep), false;
  // Near its end it unloads as usual, or the load would be left beside the spawn.
  if (Game.time > memory.renew + PATIENCE || creep.ticksToLive < TOO_OLD / 2) return drop(creep, true), false;
  const tile = place(creep, spawn);
  if (!tile) return drop(creep, true), false;
  if (tile.x !== creep.pos.x || tile.y !== creep.pos.y) creep.moveTo(tile, { reusePath: 5 });
  else if (spawn.store.getFreeCapacity(RESOURCE_ENERGY) > 0) creep.transfer(spawn, RESOURCE_ENERGY);
  return true;
}

// Whether the crew of its source would still order a body of this kind, no longer than this one's, were it gone.
/** @param {Creep} creep @param {ReturnType<typeof remote.survey>} abroad */
function fits(creep, abroad) {
  const source = abroad.sources.find((s) => s.id === creep.memory.source);
  if (!source) return false;
  const carry = source.carry - creep.body.filter((p) => p.type === CARRY).length;
  const body = remote.haulerFor(creep.room.energyCapacityAvailable, { ...source, carry }, remote.spread());
  if (!body || body.length > creep.body.length) return false;
  // One with a MOVE for each CARRY is a waste on a road, and one with half of them crawls where the road is gone.
  const forRoads = (list) => list.filter((p) => p === CARRY).length > list.filter((p) => p === MOVE).length;
  return forRoads(body) === forRoads(creep.body.map((p) => p.type));
}

// Whether the spawn renews this tick. Call it only when nothing else is due but a remote hauler. `abroad` comes from
// remote.survey().
/** @param {StructureSpawn} spawn @param {ReturnType<typeof remote.survey>} abroad */
function serve(spawn, abroad) {
  const creep = waiting(spawn.room);
  if (!creep || renewer(spawn.room) !== spawn || !remote.growing(spawn.room)) return false;
  if (asks(creep) && creep.memory.fits === undefined) {
    creep.memory.fits = fits(creep, abroad);
    if (!creep.memory.fits) return drop(creep, true), false;
  }
  if (!creep.pos.isNearTo(spawn)) return false;
  const size = creep.body.length;
  const cost = Math.ceil(creep.body.reduce((n, p) => n + BODYPART_COST[p.type], 0) / 2.5 / size);
  if (spawn.store[RESOURCE_ENERGY] < cost) return false;
  return spawn.renewCreep(creep) === OK;
}

module.exports = { run, serve };
