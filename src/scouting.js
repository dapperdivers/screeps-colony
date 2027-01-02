// What the rooms up to RANGE steps from our homes are like, in Memory.scouting by room name: somewhere to claim, or to
// mine one day (#114). Rooms we can see are written down for nothing, the others by the explorer (role.explorer.js).
// Nothing is mined from this record: Memory.remote is remote.js's.
//   seen       Game.time of the last look; steps: rooms from the nearest home
//   sources    how many; controller whether there is one, at x, y (without one x, y is a source)
//   owner      the player who owns it, level their controller level; reserved: the other player who reserves it
//   mineral    its type ('O' and so on); keeper true where there are keeper lairs, or sources without a controller
//   armed      true where armed creeps of others stood; core true where an invader core stands
//   way        the rooms from the nearest home to it, both included, and distance the tiles from that home's spawn
//              to the controller; made: when they were searched, without `way` if there is none
//   walls      only where walls or ramparts of others stand and nobody owns the room, in Memory.remote too: count, all that
//              blocks creeps there, and made, when the way to the controller was searched, from the exit to the room
//              `from`, or any without it. open: true if a creep can walk it. If not, hits is what stands in the cheapest
//              way, left out where there is none at all
//   tries      explorers sent since the last look, the last at triedAt
// A way goes only through rooms we have seen that nobody else owns and where nothing armed, no core and no keeper stood.
// An unseen room may be its end, so the record grows ring by ring. Rooms with another status than home's can't be entered.
const RANGE = 6; // steps from a home: live's free rooms may be reached only round by the highway (#354)
const MIN_GCL = 2; // the rooms should be known before one may be claimed
const REFRESH = 10000; // ticks after which a room is looked at again: players move in
const MAX_TRIES = 3; // explorers in a row that didn't get there before a room is left alone for REFRESH
const EVERY = 10; // ticks between two looks at the rooms we can see

const WALL_SCALE = 5000; // hits of a wall that cost a way as much as a tile: 1.2 million are the most a matrix can tell apart
const WALL_OPS = 5000; // more than a room has tiles

// The rooms within range, only for the tick they were worked out in.
/** @type {{ tick: number, map?: any, depth: Map<string, number> }} */
let known = { tick: -1, depth: new Map() };

/** Whether the colony may know the rooms around it yet. */
const started = () => Game.gcl?.level >= MIN_GCL;

/** @param {Room | undefined} room */
const ours = (room) => Boolean(room && room.controller && room.controller.my);

/** Our rooms that have a spawn. */
const homes = () => Object.keys(Game.rooms).filter((name) => ours(Game.rooms[name]) && Game.rooms[name].find(FIND_MY_SPAWNS).length > 0);

// The sector's middle, known by its name, holds the keeper rooms: they are never entered. Its center has no keepers,
// but only they lead to it.
/** @param {string} name */
function keeperName(name) {
  const at = /^[WE](\d+)[NS](\d+)$/.exec(name);
  return Boolean(at) && [at[1], at[2]].every((n) => Number(n) % 10 >= 4 && Number(n) % 10 <= 6);
}

// The rooms beside one that may be entered, by its name. Exits never change, so they are kept until the next global reset:
// asked anew for the 85 rooms and more that may lie in range, they took most of the time of a look at the range.
/** @type {Record<string, string[]>} */
const exits = {};
/** @param {string} name */
function beside(name) {
  const found = exits[name] ? null : Game.map.describeExits(name);
  if (found) exits[name] = Object.values(found).filter((next) => !keeperName(next));
  return exits[name] || [];
}

// What closes a room to a way.
/** @param {any} record */
const closed = (record) => Boolean(record && (record.owner || record.keeper || record.armed || record.core));

// Whether a way may go on through a room.
/** @param {string} name */
function passable(name) {
  if (ours(Game.rooms[name])) return true;
  const record = (Memory.scouting || {})[name];
  return Boolean(record && record.seen) && !closed(record) && !keeperName(name);
}

// Whether the way of a room of the third ring (ring.js) is open: nobody else owns or reserves a room between its ends, and
// nothing armed was seen there a short while ago. What the home knows of a room counts, else the last look.
/**
 * @param {Record<string, any>} rooms Memory.remote of the home
 * @param {string[]} way both ends included
 */
function clear(rooms, way) {
  return way.slice(1, -1).every((name) => {
    const near = rooms[name];
    if (ours(Game.rooms[name])) return !near?.hostile;
    if (near?.seen) return !near.taken && !near.hostile;
    const seen = Memory.scouting?.[name];
    if (!seen?.seen || seen.owner || seen.reserved || seen.keeper || seen.core) return false;
    return !seen.armed || Game.time > seen.seen + CREEP_LIFE_TIME;
  });
}

// 'normal', 'novice', 'respawn' or 'closed'. Without the data for it the engine throws: then the room counts as open.
/** @param {string} name */
function status(name) {
  try {
    return Game.map.getRoomStatus(name).status;
  } catch {
    return undefined;
  }
}

// Every room to keep a record of, with its steps from the nearest home. One that is owned or has keepers is in it, but
// leads nowhere. What only passes, like a raid, leaves the range as it is.
/** @returns {Map<string, number>} */
function inRange() {
  if (known.tick === Game.time && known.map === Game.map) return known.depth;
  const from = homes();
  const ourStatus = from.length > 0 ? status(from[0]) : undefined;
  const depth = new Map(from.map((name) => [name, 0]));
  for (const [name, steps] of depth) {
    const record = (Memory.scouting || {})[name];
    if (steps >= RANGE || (steps > 0 && record && (record.owner || record.keeper))) continue;
    for (const next of beside(name)) {
      if (depth.has(next)) continue;
      const theirs = status(next);
      if (ourStatus && theirs && theirs !== ourStatus) continue;
      depth.set(next, steps + 1);
    }
  }
  known = { tick: Game.time, map: Game.map, depth };
  return depth;
}

// The rooms an explorer can get to now: within range, over rooms a way may go through.
/** @returns {Map<string, number>} with the steps of that way */
function reachable() {
  const range = inRange();
  const steps = new Map(homes().map((name) => [name, 0]));
  for (const [name, n] of steps) {
    if (n >= RANGE || (n > 0 && !passable(name))) continue;
    for (const next of beside(name)) {
      if (!steps.has(next) && range.has(next)) steps.set(next, n + 1);
    }
  }
  return steps;
}

// Whether a structure stands in a creep's way. OBSTACLE_OBJECT_TYPES doesn't list ramparts: those of others close a tile too.
/** @param {any} structure */
const blocks = ({ structureType, my, isPublic }) =>
  structureType === STRUCTURE_RAMPART ? !my && !isPublic : /** @type {string[]} */ (OBSTACLE_OBJECT_TYPES).includes(structureType);

// The hits that have to go before a creep can enter each tile, as [x, y, hits]. Infinity where that can't be done: the
// border walls of a start area have no hits, and they are gone once it ends.
/** @param {Room} room */
function blockedTiles(room) {
  /** @type {Map<string, [number, number, number]>} */
  const tiles = new Map();
  for (const structure of room.find(FIND_STRUCTURES)) {
    if (!blocks(structure) || structure.structureType === STRUCTURE_CONTROLLER) continue;
    const { x, y } = structure.pos;
    const own = structure.hits > 0 && structure.structureType in CONSTRUCTION_COST ? structure.hits : Infinity;
    tiles.set(`${x},${y}`, [x, y, own + (tiles.get(`${x},${y}`)?.[2] || 0)]);
  }
  return [...tiles.values()];
}

// Makes tiles cost what has to be taken down there first.
/** @param {CostMatrix} matrix @param {Room} room */
function weigh(matrix, room) {
  for (const [x, y, hits] of blockedTiles(room)) matrix.set(x, y, hits === Infinity ? 255 : Math.min(254, 1 + Math.ceil(hits / WALL_SCALE)));
  return matrix;
}

// The cheapest way inside a room, through what may be taken down: its tiles and their hits, or null if there is none.
/**
 * @param {Room} room
 * @param {RoomPosition} from
 * @param {{ pos: RoomPosition, range: number }[]} goals
 * @param {boolean} [crowded] whether creeps are in the way too
 */
function breach(room, from, goals, crowded) {
  const matrix = weigh(new PathFinder.CostMatrix(), room);
  if (crowded) for (const { pos } of room.find(FIND_CREEPS)) matrix.set(pos.x, pos.y, 255);
  const { path, incomplete } = PathFinder.search(from, goals, { plainCost: 1, swampCost: 5, maxRooms: 1, maxOps: WALL_OPS, roomCallback: () => matrix });
  if (incomplete) return null;
  const hits = new Map(blockedTiles(room).map(([x, y, n]) => [`${x},${y}`, n]));
  return { path, hits: path.reduce((sum, { x, y }) => sum + (hits.get(`${x},${y}`) || 0), 0) };
}

// Notes in the record of a room we can see whether a creep can walk to its controller, and if not, what stands in its way.
// Called at every look: the search runs again only when something was built or taken down, or after REFRESH.
/**
 * @param {Room} room
 * @param {any} record in Memory.scouting or Memory.remote
 * @param {string} [from] the room a claimer comes from, if that is known
 */
function mark(room, record, from) {
  const { controller } = room;
  const standing = controller && !controller.owner ? room.find(FIND_STRUCTURES).filter(blocks) : [];
  if (!standing.some((s) => s.structureType === STRUCTURE_WALL || s.structureType === STRUCTURE_RAMPART)) return void delete record.walls;
  const old = record.walls;
  if (old && old.count === standing.length && old.from === from && Game.time < old.made + REFRESH) return;
  const side = Object.entries(Game.map.describeExits(room.name) || {}).find(([, name]) => name === from);
  const exits = room.find(/** @type {FIND_EXIT} */ (side ? Number(side[0]) : FIND_EXIT));
  const goals = exits.map((pos) => ({ pos, range: 0 }));
  const shut = new PathFinder.CostMatrix();
  for (const [x, y] of blockedTiles(room)) shut.set(x, y, 255);
  const { incomplete } = PathFinder.search(controller.pos, goals, { plainCost: 1, swampCost: 5, maxRooms: 1, maxOps: WALL_OPS, roomCallback: () => shut });
  const way = incomplete ? breach(room, controller.pos, goals) : null;
  record.walls = { count: standing.length, made: Game.time, ...(from && { from }), ...(!incomplete ? { open: true } : way && { hits: way.hits }) };
}

// Whether no creep can walk to the controller of a room, by what was seen there last.
/** @param {any} record */
const walled = (record) => Boolean(record?.walls && !record.walls.open);

// A PathFinder roomCallback: only rooms within range that a way may go through, and the two ends of the way. In the room
// `around` the creeps are in the way too. In the room `through` walls cost what it takes to open them, so that a room whose
// controller is walled in has a way while we see it, as it has when we don't.
/**
 * @param {string[]} ends
 * @param {string} [around]
 * @param {string} [through]
 */
function roomsFor(ends, around, through) {
  const depth = inRange();
  return (name) => {
    if (!ends.includes(name) && !(depth.has(name) && passable(name))) return false;
    const matrix = new PathFinder.CostMatrix();
    const room = Game.rooms[name];
    if (room && name === through && walled(Memory.scouting?.[name])) weigh(matrix, room);
    else if (room) for (const structure of room.find(FIND_STRUCTURES)) if (blocks(structure)) matrix.set(structure.pos.x, structure.pos.y, 255);
    if (room && name === around) for (const { pos } of room.find(FIND_CREEPS)) matrix.set(pos.x, pos.y, 255);
    return matrix;
  };
}

// One path search per tick for all of the scouting, and none on the planner's tick.
/** @type {{ tick: number, map?: any }} */
let searched = { tick: -1 };
function maySearch() {
  if (Game.time % 50 === 0 || (searched.tick === Game.time && searched.map === Game.map)) return false;
  searched = { tick: Game.time, map: Game.map };
  return true;
}

const me = () => {
  const mine = Object.values(Game.spawns)[0] || Object.values(Game.creeps)[0];
  return mine && mine.owner.username;
};

// Writes down a room we can see. Nothing for our own, or one out of range.
/** @param {Room} room */
function look(room) {
  if (!started() || ours(room) || !inRange().has(room.name)) return;
  Memory.scouting = Memory.scouting || {};
  const old = Memory.scouting[room.name] || {};
  const { controller } = room;
  const sources = room.find(FIND_SOURCES);
  const [mineral] = room.find(FIND_MINERALS);
  const at = (controller || sources[0] || { pos: { x: 25, y: 25 } }).pos;
  const record = { seen: Game.time, steps: inRange().get(room.name), sources: sources.length, controller: Boolean(controller), x: at.x, y: at.y };
  const owner = controller && controller.owner && controller.owner.username;
  const reserved = controller && controller.reservation && controller.reservation.username;
  if (owner) Object.assign(record, { owner, level: controller.level });
  if (reserved && reserved !== me()) Object.assign(record, { reserved });
  if (mineral) Object.assign(record, { mineral: mineral.mineralType });
  const structures = room.find(FIND_STRUCTURES);
  const keeper = structures.some((s) => s.structureType === STRUCTURE_KEEPER_LAIR) || (!controller && sources.length > 0);
  if (keeper) Object.assign(record, { keeper });
  if (structures.some((s) => s.structureType === STRUCTURE_INVADER_CORE)) Object.assign(record, { core: true });
  const armed = room.find(FIND_HOSTILE_CREEPS).some((c) => c.getActiveBodyparts(ATTACK) + c.getActiveBodyparts(RANGED_ATTACK) > 0);
  if (armed) Object.assign(record, { armed });
  // The way is kept, and searched again once it is as old as a look may get.
  if (old.made !== undefined && Game.time < old.made + REFRESH) {
    Object.assign(record, { made: old.made }, old.way && { way: old.way, distance: old.distance });
  }
  Memory.scouting[room.name] = record;
  if (old.walls) Object.assign(record, { walls: old.walls });
  mark(room, record, old.way?.[old.way.length - 2]);
  const shut = closed(record);
  // A room that turns out to be closed: the ways through it are searched again.
  if (shut && !closed(old)) {
    for (const [name, other] of Object.entries(Memory.scouting)) {
      if (name !== room.name && other.way && other.way.includes(room.name)) forget(other);
    }
    known.tick = -1;
  }
  // One that newly lets a way through: rooms that had none are searched again.
  if (!shut && (!old.seen || closed(old))) {
    for (const other of Object.values(Memory.scouting)) if (!other.way) delete other.made;
  }
}

/** @param {any} record */
function forget(record) {
  delete record.made;
  delete record.way;
  delete record.distance;
}

// The way to one room that lacks it, from whichever home is nearest.
/** @param {string[]} from the homes */
function measure(from) {
  const entry = Object.entries(Memory.scouting || {}).find(([, record]) => record.seen && record.made === undefined);
  if (!entry || !maySearch()) return;
  const [name, record] = entry;
  record.made = Game.time;
  const goals = from.map((home) => ({ pos: Game.rooms[home].find(FIND_MY_SPAWNS)[0].pos, range: 1 }));
  const { path, incomplete } = PathFinder.search(new RoomPosition(record.x, record.y, name), goals, {
    plainCost: 1,
    swampCost: 5,
    maxOps: 20000,
    maxRooms: 16,
    roomCallback: roomsFor([name], undefined, name),
  });
  if (incomplete || path.length === 0) return;
  record.way = [name, ...path.map((p) => p.roomName)].filter((room, i, all) => room !== all[i - 1]).reverse();
  record.distance = path.length;
}

// Whether an explorer should go and look at a room.
/** @param {string} name */
function wanted(name) {
  if (Game.rooms[name]) return false;
  const record = (Memory.scouting || {})[name];
  if (!record) return true;
  if (record.tries >= MAX_TRIES && Game.time < record.triedAt + REFRESH) return false;
  return !record.seen || Game.time >= record.seen + REFRESH || outdated(record);
}

// Whether the last look at a room may hide one to claim (#386): settle.js is about to take a poor one (`again`), and this
// one had an owner, a reservation or whatever else closes it, at a look from before the wait began (`since`). Never a
// keeper room.
/** @param {any} record */
function outdated(record) {
  const { since, again } = /** @type {any} */ (Memory.settle || {});
  if (!again || !(record.seen < since) || !record.controller || record.keeper || !(record.sources >= 2)) return false;
  return closed(record) || Boolean(record.reserved);
}

// The rooms to look at: those never seen first, each group nearest to `from` first, in steps between rooms.
/** @param {string} [from] a room, or the homes */
function targets(from) {
  if (!started()) return [];
  const depth = reachable();
  const seen = (name) => Number(Boolean(Memory.scouting?.[name]?.seen));
  const away = (name) => (from ? Game.map.getRoomLinearDistance(from, name) : 0);
  return [...depth.keys()]
    .filter((name) => depth.get(name) > 0 && wanted(name))
    .sort((a, b) => seen(a) - seen(b) || away(a) - away(b) || depth.get(a) - depth.get(b) || a.localeCompare(b));
}

// The rooms in range that the explorer is still to write down. Two aren't among its targets: the one it came into this very
// tick, which is visible but not written down yet, and the one it is walking to on its last try.
function pending() {
  const depth = inRange();
  const bound = Object.values(Game.creeps).filter((c) => c.memory.role === 'explorer').map((c) => c.memory.target);
  const entered = Object.keys(Game.rooms).filter((name) => !ours(Game.rooms[name]));
  const names = new Set([...targets(), ...[...bound, ...entered].filter((name) => depth.has(name))]);
  return [...names];
}

// Those nobody has ever seen.
const unseen = () => pending().filter((name) => !Memory.scouting?.[name]?.seen);

// Those to look at again before a poor claim.
const stale = () => pending().filter((name) => Memory.scouting?.[name]?.seen && outdated(Memory.scouting[name]));

// An explorer sets out for a room.
/** @param {string} name */
function tried(name) {
  Memory.scouting = Memory.scouting || {};
  const record = (Memory.scouting[name] = Memory.scouting[name] || {});
  // A round of tries that is over starts again.
  record.tries = record.tries >= MAX_TRIES ? 1 : (record.tries || 0) + 1;
  record.triedAt = Game.time;
}

// Once per tick.
function run() {
  if (!started()) return;
  const from = homes();
  // Without a home the range is empty: the record stays until there is one again.
  if (from.length === 0) return;
  if (Game.time % EVERY === 0) {
    for (const name in Game.rooms) look(Game.rooms[name]);
    const depth = inRange();
    for (const [name, record] of Object.entries(Memory.scouting || {})) {
      if (!depth.has(name) || ours(Game.rooms[name])) delete Memory.scouting[name];
      // A way from a room that is no home any more.
      else if (record.way && !from.includes(record.way[0])) forget(record);
    }
  }
  measure(from);
}

module.exports = { run, look, started, targets, unseen, stale, tried, roomsFor, maySearch, closed, clear, status, blocks, mark, walled, weigh, breach };
