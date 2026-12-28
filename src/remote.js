// Mines the sources of neighbor rooms. A scout finds them once; then each gets one miner and enough haulers for its
// distance, nearest source first. Everything known about these rooms is in Memory.remote[home], because a room without
// a creep in it can't be seen.
const economy = require('economy');

const MIN_CAPACITY = 550; // energy capacity at which the home room can afford remote creeps
const ENERGY_PER_TICK = 5; // a source holds 1,500 per 300 ticks in a room nobody owns or reserved
/** @type {BodyPartConstant[]} */
const MINER_BODY = [WORK, WORK, WORK, MOVE, MOVE];
const MINER_TICKS_PER_TILE = 2; // with 3 WORK on 2 MOVE
// How long a room is left alone after a hostile was seen there, before a scout looks again. Remote mining has to run
// again within 500 ticks after the room is clear, and the scout, the miner and its way there need the rest.
const AVOID_TICKS = 200;
const RECHECK_TICKS = 5000; // when a room somebody else held is looked at again
const MAX_SCOUTS = 3; // scouts in a row that never arrived before a room is given up
const ROUTE_AGE = 500; // new buildings can block a route, so it is searched again after this many ticks
const MAX_STUCK = 2; // ticks without a step before a creep walks around what is in its way
const DETOUR = 5; // ticks it then stays off the route

const ROLES = ['scout', 'remoteMiner', 'remoteHauler'];

// Routes from Memory, unpacked. Only a cache: they are rebuilt after a global reset.
/** @type {Record<string, { made: number, tiles: RoomPosition[], index: Record<string, number> }>} */
const routes = {};
let lastSearch = -1;

const key = (pos) => `${pos.roomName},${pos.x},${pos.y}`;

/** @param {string} home */
function roomsOf(home) {
  Memory.remote = Memory.remote || {};
  Memory.remote[home] = Memory.remote[home] || {};
  return Memory.remote[home];
}

/** @param {any} record */
const mineable = (record) => Boolean(record.seen) && !record.taken && !record.hostile;

/** @param {any} record */
function needsScout(record) {
  if (record.scouts >= MAX_SCOUTS) return false;
  if (record.hostile) return Game.time > record.hostile + AVOID_TICKS;
  return !record.seen || (record.taken && Game.time > record.seen + RECHECK_TICKS);
}

// Keeps the records of the neighbor rooms up to date. Searches at most one route per tick, in all rooms together.
/** @param {Room} room */
function run(room) {
  if (room.energyCapacityAvailable < MIN_CAPACITY) return;
  const rooms = roomsOf(room.name);
  for (const name of Object.values(Game.map.describeExits(room.name) || {})) {
    rooms[name] = rooms[name] || { scouts: 0 };
    if (Game.rooms[name]) look(Game.rooms[name], rooms[name]);
  }
  // The planner has its own heavy tick.
  if (lastSearch === Game.time || Game.time % 50 === 0) return;
  for (const name in rooms) {
    if (!mineable(rooms[name])) continue;
    for (const source of Object.values(rooms[name].sources)) {
      if (source.made && Game.time < source.made + ROUTE_AGE) continue;
      lastSearch = Game.time;
      return search(room, name, source);
    }
  }
}

// Writes down what can be seen in a neighbor room.
/**
 * @param {Room} room
 * @param {any} record
 */
function look(room, record) {
  const { controller } = room;
  record.seen = Game.time;
  record.scouts = 0;
  record.taken = Boolean(controller && (controller.owner || (controller.reservation && !isMe(controller.reservation.username))));
  if (room.find(FIND_HOSTILE_CREEPS).length > 0) record.hostile = Game.time;
  else if (Game.time > record.hostile + AVOID_TICKS) delete record.hostile;
  if (record.sources) return;
  record.sources = {};
  for (const { id, pos } of room.find(FIND_SOURCES)) record.sources[id] = { x: pos.x, y: pos.y };
}

const isMe = (username) => Object.values(Game.spawns).some((s) => s.owner.username === username);

// The way from the drop spot to a source, in Memory as one string of 4 digits per tile for each room it crosses.
/**
 * @param {Room} room
 * @param {string} target
 * @param {any} source
 */
function search(room, target, source) {
  source.made = Game.time;
  const goal = { pos: new RoomPosition(source.x, source.y, target), range: 1 };
  const { path, cost, incomplete } = PathFinder.search(economy.dropSpot(room), goal, {
    plainCost: 1,
    swampCost: 5,
    maxOps: 6000,
    roomCallback: (name) => (name === room.name || name === target ? costs(room, name) : false),
  });
  if (incomplete || path.length === 0) return;
  // Empty CARRY parts weigh nothing: only the way back is slower in swamps, and there the cost is the time it takes.
  source.distance = Math.ceil((path.length + cost) / 2);
  source.path = [];
  for (const { roomName, x, y } of path) {
    let part = source.path[source.path.length - 1];
    if (!part || part[0] !== roomName) source.path.push((part = [roomName, '']));
    part[1] += String(x).padStart(2, '0') + String(y).padStart(2, '0');
  }
}

// Keeps routes off buildings and away from the tiles where miners and upgraders stand.
/**
 * @param {Room} home
 * @param {string} name
 */
function costs(home, name) {
  const matrix = new PathFinder.CostMatrix();
  const room = Game.rooms[name];
  if (!room) return matrix;
  const obstacles = /** @type {string[]} */ (OBSTACLE_OBJECT_TYPES);
  for (const { pos, structureType } of [...room.find(FIND_STRUCTURES), ...room.find(FIND_CONSTRUCTION_SITES)]) {
    if (obstacles.includes(structureType) || structureType === STRUCTURE_CONTAINER) matrix.set(pos.x, pos.y, 255);
  }
  if (room === home) for (const { x, y } of economy.dropRing(room).places) matrix.set(x, y, 255);
  return matrix;
}

// The remote work that is planned, and the creeps it has. Creeps abroad are not in room.find, so Game.creeps it is.
/** @param {Room} room */
function survey(room) {
  const rooms = roomsOf(room.name);
  const creeps = Object.values(Game.creeps).filter((c) => c.memory.home === room.name);
  const parts = (c, type) => c.body.filter((p) => p.type === type).length;
  /** @type {{ id: Id<Source>, room: string, distance: number, miners: number, carry: number, income: number }[]} */
  const sources = [];
  /** @type {string[]} */
  const scout = [];
  for (const name in rooms) {
    if (needsScout(rooms[name]) && !creeps.some((c) => c.memory.role === 'scout' && c.memory.room === name)) scout.push(name);
    if (!mineable(rooms[name])) continue;
    for (const [id, { distance }] of Object.entries(rooms[name].sources)) {
      if (!distance) continue;
      const mine = creeps.filter((c) => c.memory.source === id);
      const miners = mine.filter((c) => c.memory.role === 'remoteMiner');
      const carry = mine.filter((c) => c.memory.role === 'remoteHauler').reduce((n, c) => n + parts(c, CARRY), 0);
      sources.push({
        id: /** @type {Id<Source>} */ (id),
        room: name,
        distance,
        // As at home, a miner due for replacement doesn't count.
        miners: miners.filter((c) => !(c.ticksToLive <= replaceAhead(distance))).length,
        carry,
        income: miners.length > 0 ? Math.min(ENERGY_PER_TICK, carry / economy.carryNeeded(distance, 1)) : 0,
      });
    }
  }
  return { scout, sources: sources.sort((a, b) => a.distance - b.distance) };
}

// Ticks before a remote miner dies at which the next one is ordered, so it arrives in time.
/** @param {number} distance */
const replaceAhead = (distance) => 3 * MINER_BODY.length + MINER_TICKS_PER_TILE * distance;

// What to order when the home room wants nothing.
/**
 * @param {ReturnType<typeof survey>} remote
 * @param {number} capacity
 * @returns {{ role: string, body: BodyPartConstant[], room: string, source?: Id<Source> } | null}
 */
function nextCreep(remote, capacity) {
  if (capacity < MIN_CAPACITY) return null;
  if (remote.scout.length > 0) return { role: 'scout', room: remote.scout[0], body: [MOVE] };
  for (const { id, room, distance, miners, carry } of remote.sources) {
    if (miners === 0) return { role: 'remoteMiner', room, source: id, body: MINER_BODY };
    const missing = economy.carryNeeded(distance, ENERGY_PER_TICK) - carry;
    if (missing > 0) return { role: 'remoteHauler', room, source: id, body: economy.haulerBody(capacity, missing) };
  }
  return null;
}

// Called when a creep has been ordered.
/**
 * @param {string} home
 * @param {{ role: string, room: string }} next
 */
function ordered(home, next) {
  if (next.role === 'scout') roomsOf(home)[next.room].scouts++;
}

// Moves a remote creep. True when that is all for this tick; false for a loaded hauler at home, which unloads like
// the home haulers.
/** @param {Creep} creep */
function act(creep) {
  const { role, home, room, source } = creep.memory;
  const record = roomsOf(home)[room];
  if (!record) return true;
  if (role === 'scout') {
    // The room is on record from the first tick in it.
    if (creep.room.name === room) creep.suicide();
    else creep.moveTo(new RoomPosition(25, 25, room), { range: 20, reusePath: 50 });
    return true;
  }
  const plan = record.sources[source];
  const route = plan && plan.path && routeOf(source, plan);
  if (!route) return true;
  const atHome = creep.room.name === home;
  if (!mineable(record)) {
    if (atHome && creep.store[RESOURCE_ENERGY] > 0) return false;
    if (!atHome || nearExit(creep.pos)) follow(creep, route, -1);
    return true;
  }
  if (role === 'remoteMiner') {
    const target = Game.getObjectById(/** @type {Id<Source>} */ (source));
    if (target && creep.pos.isNearTo(target)) creep.harvest(target);
    else follow(creep, route, 1);
    return true;
  }
  if (creep.memory.working) {
    if (atHome && !nearExit(creep.pos)) return false;
    follow(creep, route, -1);
    return true;
  }
  collect(creep, route, plan, atHome);
  return true;
}

/**
 * @param {Creep} creep
 * @param {ReturnType<typeof routeOf>} route
 * @param {any} plan
 * @param {boolean} atHome
 */
function collect(creep, route, plan, atHome) {
  // Too old for another trip. Without it the next one is ordered.
  if (atHome && creep.ticksToLive < 2 * plan.distance && creep.store[RESOURCE_ENERGY] === 0) return creep.suicide();
  if (atHome) return follow(creep, route, 1);
  if (creep.store[RESOURCE_ENERGY] > 0 && creep.ticksToLive < plan.distance + 20) {
    creep.memory.working = true;
    return follow(creep, route, -1);
  }
  const [pile] = economy.pilesBeside(creep.pos);
  if (pile) {
    creep.pickup(pile);
    if (pile.amount < creep.store.getFreeCapacity()) return;
    creep.memory.working = true;
    return follow(creep, route, -1);
  }
  const target = new RoomPosition(plan.x, plan.y, creep.memory.room);
  if (creep.pos.roomName !== target.roomName || !creep.pos.inRangeTo(target, 3)) return follow(creep, route, 1);
  // Usually the pile is at the end of the route. A second miner may have dropped it on another side.
  const [far] = target
    .findInRange(FIND_DROPPED_RESOURCES, 1, { filter: (r) => r.resourceType === RESOURCE_ENERGY })
    .sort((a, b) => b.amount - a.amount);
  if (far) creep.moveTo(far, { range: 1, reusePath: 3, maxRooms: 1 });
}

const nearExit = ({ x, y }) => x < 2 || x > 47 || y < 2 || y > 47;

/**
 * @param {string} id
 * @param {any} plan
 */
function routeOf(id, plan) {
  if (routes[id] && routes[id].made === plan.made) return routes[id];
  const tiles = [];
  for (const [room, digits] of plan.path) {
    for (let i = 0; i < digits.length; i += 4) {
      tiles.push(new RoomPosition(Number(digits.slice(i, i + 2)), Number(digits.slice(i + 2, i + 4)), room));
    }
  }
  /** @type {Record<string, number>} */
  const index = {};
  tiles.forEach((tile, i) => (index[key(tile)] = i));
  routes[id] = { made: plan.made, tiles, index };
  return routes[id];
}

// One step along the route: `way` 1 goes to the source, -1 goes home. No path search, except to get on the route or
// around a creep that doesn't move. Two creeps that meet swap tiles.
/**
 * @param {Creep} creep
 * @param {{ tiles: RoomPosition[], index: Record<string, number> }} route
 * @param {1 | -1} way
 */
function follow(creep, { tiles, index }, way) {
  if (creep.fatigue > 0) return;
  const { memory } = creep;
  const here = key(creep.pos);
  memory.stuck = memory.last === here ? (memory.stuck || 0) + 1 : 0;
  memory.last = here;
  if (memory.stuck > MAX_STUCK) {
    memory.detour = Game.time + DETOUR;
    memory.stuck = 0;
  }
  const i = index[here];
  if (i !== undefined && !(memory.detour > Game.time)) {
    const next = tiles[i + way];
    // On an exit tile the game itself moves the creep to the next room.
    if (next && next.roomName === creep.pos.roomName) creep.move(creep.pos.getDirectionTo(next));
    return;
  }
  // The last tile of the route in this room. Coming closer to it, the creep gets back on the route by itself.
  const inRoom = tiles.filter((t) => t.roomName === creep.pos.roomName);
  const target = way > 0 ? inRoom[inRoom.length - 1] : inRoom[0];
  if (target) creep.moveTo(target, { reusePath: DETOUR, maxRooms: 1 });
  else creep.moveTo(new RoomPosition(25, 25, memory.home), { range: 20, reusePath: 20 });
}

module.exports = { ROLES, run, survey, nextCreep, ordered, act, replaceAhead };
