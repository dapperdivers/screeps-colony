// Walks a creep over rooms that have no route in Memory.remote: the explorer (role.explorer.js), and the claimer and the
// settlers of a room far from home (far.js). The way goes only through rooms scouting.js lets a way go through, as the
// game's own moveTo may cross a room with towers.
const scouting = require('scouting');

const STUCK = 50; // ticks without a step before a creep ends itself
const BLOCKED = 2; // ticks on one tile before it walks around what is there

// Ways of the living creeps. Only a cache: searched again after a global reset.
/** @type {Record<string, { target: string, tiles: RoomPosition[] }>} */
const ways = {};

/** Call first, once per tick: whether the creep stands still for too long. A tired one doesn't count as standing.
 * @param {Creep} creep */
function stuck({ pos: { x, y, roomName }, memory, fatigue }) {
  if (fatigue > 0) return false;
  const here = `${roomName},${x},${y}`;
  memory.stuck = memory.at === here ? (memory.stuck || 0) + 1 : 0;
  memory.at = here;
  return memory.stuck >= STUCK;
}

/** The way is no good any more: the next step searches a new one.
 * @param {string} name of the creep */
function forget(name) {
  delete ways[name];
}

// One step to a room, or to a goal in it. False when there is no way there.
/**
 * @param {Creep} creep
 * @param {string} target the room
 * @param {{ pos: RoomPosition, range: number }} [goal] its inside if left out
 * @param {string[]} [rooms] these may be crossed too, whatever was seen there
 */
function step(creep, target, goal = { pos: new RoomPosition(25, 25, target), range: 22 }, rooms = []) {
  if (creep.fatigue > 0) return true;
  const { memory } = creep;
  const { x, y, roomName } = creep.pos;
  for (const name in ways) if (!Game.creeps[name]) delete ways[name];
  let way = ways[creep.name];
  const on = way && way.target === target;
  let i = on ? way.tiles.findIndex((p) => p.roomName === roomName && p.x === x && p.y === y) : -1;
  // A way starts beside the tile it was searched from.
  if (!on || (i < 0 && !creep.pos.isNearTo(way.tiles[0]))) way = undefined;
  // Somebody stands on the next tile: the way is searched again, around the creeps of this room.
  const blocked = memory.stuck > BLOCKED;
  if ((!way || blocked) && scouting.maySearch()) {
    const { path, incomplete } = PathFinder.search(creep.pos, goal, {
      maxOps: 20000,
      maxRooms: 16,
      roomCallback: scouting.roomsFor([roomName, target, ...rooms], blocked ? roomName : undefined),
    });
    if (!incomplete && path.length > 0) {
      way = ways[creep.name] = { target, tiles: path };
      i = -1;
    }
    // One that only creeps close is waited for.
    else if (!blocked) return false;
  }
  if (!way) return true;
  const to = way.tiles[i + 1];
  if (!to) delete ways[creep.name];
  // On an exit tile the game itself takes it into the next room.
  else if (to.roomName === roomName) creep.move(creep.pos.getDirectionTo(to));
  return true;
}

module.exports = { STUCK, stuck, forget, step };
