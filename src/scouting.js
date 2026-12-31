// What the rooms up to RANGE steps from our homes are like, in Memory.scouting by room name: somewhere to claim, or to
// mine one day (#114). Rooms we can see are written down for nothing, the others by the explorer (role.explorer.js).
// Nothing is mined from this record: Memory.remote is remote.js's.
//   seen       Game.time of the last look
//   sources    how many; controller whether there is one, at x, y (without one x, y is a source)
//   owner      the player who owns it, level their controller level; reserved: the other player who reserves it
//   mineral    its type ('O' and so on); keeper true where keeper lairs stand
//   way        the rooms from the nearest home to it, both included, and distance the tiles from that home's spawn
//              to the controller; made: when they were searched, without `way` if there is none
//   tries      explorers sent since the last look, the last at triedAt
// No way goes on through a room another player owns or one with source keepers.
const RANGE = 4; // steps from a home
const MIN_GCL = 2; // the rooms should be known before one may be claimed
const REFRESH = 10000; // ticks after which a room is looked at again: players move in
const MAX_TRIES = 3; // explorers in a row that didn't get there before a room is left alone for REFRESH
const EVERY = 10; // ticks between two looks at the rooms we can see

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

// Whether a way may go on through a room.
/** @param {string} name */
function passable(name) {
  if (ours(Game.rooms[name])) return true;
  const record = (Memory.scouting || {})[name];
  return !keeperName(name) && !(record && (record.owner || record.keeper));
}

// Every room within range with its steps from the nearest home. One that can't be passed is in it, but leads nowhere.
/** @returns {Map<string, number>} */
function inRange() {
  if (known.tick === Game.time && known.map === Game.map) return known.depth;
  const depth = new Map(homes().map((name) => [name, 0]));
  for (const [name, steps] of depth) {
    if (steps >= RANGE || (steps > 0 && !passable(name))) continue;
    for (const next of Object.values(Game.map.describeExits(name) || {})) {
      if (!depth.has(next) && !keeperName(next)) depth.set(next, steps + 1);
    }
  }
  known = { tick: Game.time, map: Game.map, depth };
  return depth;
}

// A PathFinder roomCallback: only rooms within range that can be passed, and the two ends of the way.
/**
 * @param {string[]} ends
 */
function roomsFor(ends) {
  const depth = inRange();
  return (name) => {
    if (!ends.includes(name) && !(depth.has(name) && passable(name))) return false;
    const matrix = new PathFinder.CostMatrix();
    const room = Game.rooms[name];
    const obstacles = /** @type {string[]} */ (OBSTACLE_OBJECT_TYPES);
    for (const { pos, structureType } of room ? room.find(FIND_STRUCTURES) : []) {
      if (obstacles.includes(structureType)) matrix.set(pos.x, pos.y, 255);
    }
    return matrix;
  };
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
  const record = { seen: Game.time, sources: sources.length, controller: Boolean(controller), x: at.x, y: at.y };
  const owner = controller && controller.owner && controller.owner.username;
  const reserved = controller && controller.reservation && controller.reservation.username;
  if (owner) Object.assign(record, { owner, level: controller.level });
  if (reserved && reserved !== me()) Object.assign(record, { reserved });
  if (mineral) Object.assign(record, { mineral: mineral.mineralType });
  const keeper = room.find(FIND_STRUCTURES).some((s) => s.structureType === STRUCTURE_KEEPER_LAIR);
  if (keeper) Object.assign(record, { keeper });
  // The way is kept, and searched again once it is as old as a look may get.
  if (old.made !== undefined && Game.time < old.made + REFRESH) {
    Object.assign(record, { made: old.made }, old.way && { way: old.way, distance: old.distance });
  }
  Memory.scouting[room.name] = record;
  // A room that turns out to be closed: the ways through it are searched again.
  if ((owner || keeper) && !(old.owner || old.keeper)) {
    for (const [name, other] of Object.entries(Memory.scouting)) {
      if (name === room.name || !other.way || !other.way.includes(room.name)) continue;
      delete other.made;
      delete other.way;
      delete other.distance;
    }
    known.tick = -1;
  }
}

// The way to one room that lacks it, from whichever home is nearest.
/** @param {string[]} from the homes */
function measure(from) {
  const entry = Object.entries(Memory.scouting || {}).find(([, record]) => record.seen && record.made === undefined);
  if (!entry) return;
  const [name, record] = entry;
  record.made = Game.time;
  const goals = from.map((home) => ({ pos: Game.rooms[home].find(FIND_MY_SPAWNS)[0].pos, range: 1 }));
  const { path, incomplete } = PathFinder.search(new RoomPosition(record.x, record.y, name), goals, {
    plainCost: 1,
    swampCost: 5,
    maxOps: 20000,
    maxRooms: 16,
    roomCallback: roomsFor([name]),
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
  return !record.seen || Game.time >= record.seen + REFRESH;
}

// The rooms to look at: those never seen first, each group nearest to `from` first, in steps between rooms.
/** @param {string} [from] a room, or the homes */
function targets(from) {
  if (!started()) return [];
  const depth = inRange();
  const seen = (name) => Number(Boolean(Memory.scouting?.[name]?.seen));
  const away = (name) => (from ? Game.map.getRoomLinearDistance(from, name) : 0);
  return [...depth.keys()]
    .filter((name) => depth.get(name) > 0 && wanted(name))
    .sort((a, b) => seen(a) - seen(b) || away(a) - away(b) || depth.get(a) - depth.get(b) || a.localeCompare(b));
}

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
    for (const name in Memory.scouting || {}) {
      if (!depth.has(name) || ours(Game.rooms[name])) delete Memory.scouting[name];
    }
  }
  measure(from);
}

module.exports = { run, look, started, targets, tried, roomsFor };
