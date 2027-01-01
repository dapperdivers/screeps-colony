// Where a creep with nothing to do at home waits: a free tile out of everybody's way (#372). Only where the way from the
// spawn to the drop spot is narrow (#378): there, creeps standing on it stop all energy for the upgraders. In open ground
// they walk round each other, and the walk to a tile of their own gains nothing.
const economy = require('economy');

const APART = 3; // tiles from structures, sources and the controller
const EDGE = 6; // and from the edge of the room
const ROUND = 5; // more steps than this round a blocked spot, and the way there is narrow
const LIST_TICKS = 500; // a room is searched again after this long: terrain never changes, buildings seldom

/** @typedef {{ x: number, y: number }} Tile */
/** @typedef {{ tiles: Tile[], keys: Set<number>, ways: Set<number> }} List */
/**
 * What is kept of a room: where buildings stand, and what was asked about it since.
 * @typedef {{ tick: number, blocked: RoomPosition[], built: RoomPosition[], narrow?: boolean, list?: List }} Seen
 */
/** @type {Record<string, Seen>} */
const rooms = {};

const key = ({ x, y }) => x * 50 + y;

/** @param {Room} room */
function seenOf(room) {
  let seen = rooms[room.name];
  if (!seen || Game.time >= seen.tick + LIST_TICKS) {
    const structures = room.find(FIND_STRUCTURES);
    const sites = room.find(FIND_MY_CONSTRUCTION_SITES);
    const obstacles = /** @type {string[]} */ (OBSTACLE_OBJECT_TYPES);
    seen = rooms[room.name] = {
      tick: Game.time,
      blocked: [...structures, ...sites].filter((o) => obstacles.includes(o.structureType)).map((o) => o.pos),
      built: [...structures.filter((s) => s.structureType !== STRUCTURE_ROAD), ...sites].map((o) => o.pos),
    };
  }
  return seen;
}

// The tiles of `room` to wait on: plain, reached from the spawn, APART and EDGE away, and not on or beside a way between
// the spawn, the sources, the drop spot and the exits.
/** @param {Room} room @param {StructureSpawn} spawn @param {Seen} seen */
function search(room, spawn, { blocked, built }) {
  const sources = room.find(FIND_SOURCES);
  const roomCallback = () => {
    const matrix = new PathFinder.CostMatrix();
    for (const { x, y } of blocked) matrix.set(x, y, 255);
    return matrix;
  };
  const taken = new Set();
  /** @param {RoomPosition} from @param {RoomPosition} to */
  const way = (from, to) => {
    for (const p of PathFinder.search(from, { pos: to, range: 1 }, { maxRooms: 1, plainCost: 1, swampCost: 5, roomCallback }).path) {
      for (let x = p.x - 1; x <= p.x + 1; x++) for (let y = p.y - 1; y <= p.y + 1; y++) taken.add(key({ x, y }));
    }
  };
  const spot = economy.dropSpot(room);
  for (const source of sources) {
    way(source.pos, spawn.pos);
    way(source.pos, spot);
  }
  way(spawn.pos, spot);
  for (const side of [FIND_EXIT_TOP, FIND_EXIT_RIGHT, FIND_EXIT_BOTTOM, FIND_EXIT_LEFT]) {
    const exit = spawn.pos.findClosestByPath(side);
    if (!exit) continue;
    way(spawn.pos, exit);
    way(spot, exit);
  }
  const apart = [...built, ...sources.map((o) => o.pos)];
  const tiles = reached(room.getTerrain(), spawn.pos, new Set(blocked.map(key))).filter(
    (tile) =>
      tile.x >= EDGE && tile.x < 50 - EDGE && tile.y >= EDGE && tile.y < 50 - EDGE && !taken.has(key(tile)) &&
      room.getTerrain().get(tile.x, tile.y) === 0 &&
      apart.every((o) => Math.max(Math.abs(o.x - tile.x), Math.abs(o.y - tile.y)) >= APART),
  );
  return { tiles, keys: new Set(tiles.map(key)), ways: taken };
}

// Whether haulers standing on the way from `from` to `to` can close it: with a cross of five tiles on it taken, anywhere
// where a waiting hauler stops, the way round is long or there is none.
/** @param {RoomPosition} from @param {RoomPosition} to @param {RoomPosition[]} blocked */
function isNarrow(from, to, blocked) {
  /** @param {RoomPosition[]} extra */
  const search = (extra) =>
    PathFinder.search(from, { pos: to, range: 1 }, {
      maxRooms: 1,
      roomCallback: () => {
        const matrix = new PathFinder.CostMatrix();
        for (const { x, y } of [...blocked, ...extra]) matrix.set(x, y, 255);
        return matrix;
      },
    });
  const { path } = search([]);
  return path.some((p) => {
    const range = p.getRangeTo(to);
    if (range < 3 || range > 5 || p.getRangeTo(from) < 3) return false;
    const cross = [p, ...[[0, 1], [1, 0], [0, -1], [-1, 0]].map(([x, y]) => new RoomPosition(p.x + x, p.y + y, p.roomName))];
    const round = search(cross);
    return round.incomplete || round.path.length > path.length + ROUND;
  });
}

// Every tile a creep can walk to from `start`: one in a closed pocket of rock would leave it standing in the way for good.
/** @param {RoomTerrain} terrain @param {Tile} start @param {Set<number>} blocked */
function reached(terrain, start, blocked) {
  const seen = new Set([key(start)]);
  const tiles = [{ x: start.x, y: start.y }];
  for (let i = 0; i < tiles.length; i++) {
    for (let x = tiles[i].x - 1; x <= tiles[i].x + 1; x++) {
      for (let y = tiles[i].y - 1; y <= tiles[i].y + 1; y++) {
        const next = { x, y };
        if (x < 1 || x > 48 || y < 1 || y > 48 || seen.has(key(next)) || blocked.has(key(next))) continue;
        if (terrain.get(x, y) & TERRAIN_MASK_WALL) continue;
        seen.add(key(next));
        tiles.push(next);
      }
    }
  }
  return tiles.slice(1);
}

/** @param {Room} room @param {StructureSpawn} spawn */
function listOf(room, spawn) {
  const seen = seenOf(room);
  return (seen.list ||= search(room, spawn, seen));
}

// Whether the creep stands on or beside a way.
/** @param {Creep} creep @param {StructureSpawn} spawn */
const inWay = (creep, spawn) => listOf(creep.room, spawn).ways.has(key(creep.pos));

// Whether creeps that wait on the way from the spawn to the drop spot can close it. Asked of every room with an idle
// creep, so it searches neither the ways nor the tiles.
/** @param {Room} room @param {StructureSpawn} spawn */
function narrow(room, spawn) {
  const seen = seenOf(room);
  return (seen.narrow ??= isNarrow(spawn.pos, economy.dropSpot(room), seen.blocked));
}

// The tile the creep keeps while it waits, the nearest one nobody else has. Undefined where the room has none.
/** @param {Creep} creep @param {StructureSpawn} spawn @returns {Tile | undefined} */
function tileFor(creep, spawn) {
  const { room, memory } = creep;
  const list = listOf(room, spawn);
  if (memory.park && list.keys.has(key(memory.park))) return memory.park;
  const used = new Set();
  for (const other of Object.values(Game.creeps)) {
    if (other !== creep && other.room.name === room.name && other.memory.park) used.add(key(other.memory.park));
  }
  const away = (t) => Math.max(Math.abs(t.x - creep.pos.x), Math.abs(t.y - creep.pos.y));
  let best;
  for (const tile of list.tiles) if (!used.has(key(tile)) && (!best || away(tile) < away(best))) best = tile;
  if (best) memory.park = { x: best.x, y: best.y };
  else delete memory.park;
  return memory.park;
}

module.exports = { tileFor, inWay, narrow };
