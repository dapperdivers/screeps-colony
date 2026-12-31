// The explorer walks from room to room and lets scouting.js write down what it sees: one MOVE, one at a time in the
// whole colony, and only while there is a room to look at. It walks a way of its own, as the game's may cross a room
// with towers. (The `scout` of remote.js goes to one room and ends there.)
const scouting = require('scouting');
const situation = require('situation');
const totals = require('totals');

const MIN_BUCKET = 5000; // the CPU is for the colony first
const MIN_LEVEL = 4; // of the home that orders one
const STUCK = 50; // ticks without a step before it ends itself
const PATIENCE = 150; // ticks in one room before its target is given up for this time
const BLOCKED = 2; // ticks on one tile before it walks around what is there

// Ways of the living explorer. Only a cache: searched again after a global reset.
/** @type {Record<string, { target: string, tiles: RoomPosition[] }>} */
const ways = {};

/** @param {Room} room */
function next(room) {
  if (!scouting.started() || Game.cpu.bucket < MIN_BUCKET || room.controller.level < MIN_LEVEL) return null;
  if (Object.values(Game.creeps).some((c) => c.memory.role === 'explorer')) return null;
  if (situation.assess(room).name !== 'grow' || scouting.targets(room.name).length === 0) return null;
  return { role: 'explorer', body: /** @type {BodyPartConstant[]} */ ([MOVE]) };
}

/** @param {Creep} creep */
function run(creep) {
  if (creep.spawning) return;
  const { memory } = creep;
  // The first tick in a room is enough, and may be the last: it can have a tower.
  if (memory.room !== creep.room.name) {
    memory.room = creep.room.name;
    scouting.look(creep.room);
    // Owned, or otherwise no place to walk on through: the way it had is no good any more.
    if (scouting.closed((Memory.scouting || {})[creep.room.name])) {
      delete memory.target;
      delete ways[creep.name];
    }
  }
  if (memory.target === creep.room.name) delete memory.target;
  if (!memory.target) {
    const [target] = scouting.targets(creep.room.name);
    // Nothing left to see.
    if (!target) return void totals.suicide(creep);
    Object.assign(memory, { target, since: Game.time });
    delete memory.at;
    scouting.tried(target);
  }
  walk(creep);
}

/** @param {Creep} creep */
function walk(creep) {
  const { memory } = creep;
  const { x, y, roomName } = creep.pos;
  const here = `${roomName},${x},${y}`;
  memory.stuck = memory.at === here ? (memory.stuck || 0) + 1 : 0;
  memory.at = here;
  if (memory.stuck >= STUCK) return void totals.suicide(creep);
  // Getting on is coming into another room.
  if (memory.last !== roomName) Object.assign(memory, { last: roomName, since: Game.time });
  if (Game.time > memory.since + PATIENCE) return void delete memory.target;
  let way = ways[creep.name];
  const on = way && way.target === memory.target;
  let i = on ? way.tiles.findIndex((p) => p.roomName === roomName && p.x === x && p.y === y) : -1;
  // A way starts beside the tile it was searched from.
  if (!on || (i < 0 && !creep.pos.isNearTo(way.tiles[0]))) way = undefined;
  // Somebody stands on the next tile: the way is searched again, around the creeps of this room.
  const blocked = memory.stuck > BLOCKED;
  if ((!way || blocked) && scouting.maySearch()) {
    const { path, incomplete } = PathFinder.search(creep.pos, { pos: new RoomPosition(25, 25, memory.target), range: 22 }, {
      maxOps: 20000,
      maxRooms: 16,
      roomCallback: scouting.roomsFor([roomName, memory.target], blocked ? roomName : undefined),
    });
    if (!incomplete && path.length > 0) {
      way = ways[creep.name] = { target: memory.target, tiles: path };
      i = -1;
    }
    // No way there: it counts as a try, and the next room is taken on the next tick. One that only creeps close is waited for.
    else if (!blocked) return void delete memory.target;
  }
  if (!way) return;
  const to = way.tiles[i + 1];
  if (!to) return void delete ways[creep.name];
  // On an exit tile the game itself takes it into the next room.
  if (to.roomName !== roomName) return;
  creep.move(creep.pos.getDirectionTo(to));
}

module.exports = { next, run, STUCK };
