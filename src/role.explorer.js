// The explorer walks from room to room and lets scouting.js write down what it sees: one MOVE, one at a time in the
// whole colony, and only while there is a room to look at. It walks a way of its own, as the game's may cross a room
// with towers. (The `scout` of remote.js goes to one room and ends there.)
const scouting = require('scouting');
const situation = require('situation');
const totals = require('totals');

const MIN_BUCKET = 5000; // the CPU is for the colony first
const PATIENCE = 50; // ticks without getting on before a room is given up for this time
const BLOCKED = 2; // ticks on one tile before it walks around what is there

// Ways of the living explorer. Only a cache: searched again after a global reset.
/** @type {Record<string, { target: string, tiles: RoomPosition[] }>} */
const ways = {};

/** @param {Room} room */
function next(room) {
  if (Game.gcl.level < scouting.MIN_GCL || Game.cpu.bucket < MIN_BUCKET) return null;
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
  // Getting on is coming into another room.
  if (memory.last !== roomName) Object.assign(memory, { last: roomName, since: Game.time });
  if (Game.time > memory.since + PATIENCE * 3) return void delete memory.target;
  let way = ways[creep.name];
  const on = way && way.target === memory.target;
  let i = on ? way.tiles.findIndex((p) => p.roomName === roomName && p.x === x && p.y === y) : -1;
  // A way starts beside the tile it was searched from.
  if (!on || (i < 0 && !creep.pos.isNearTo(way.tiles[0]))) way = undefined;
  if (!way) {
    const { path, incomplete } = PathFinder.search(creep.pos, { pos: new RoomPosition(25, 25, memory.target), range: 22 }, {
      maxOps: 20000,
      maxRooms: 16,
      roomCallback: scouting.roomsFor([roomName, memory.target]),
    });
    // No way there: it counts as a try, and the next room is taken on the next tick.
    if (incomplete || path.length === 0) return void delete memory.target;
    way = ways[creep.name] = { target: memory.target, tiles: path };
    i = -1;
  }
  const to = way.tiles[i + 1];
  if (!to) return void delete ways[creep.name];
  // On an exit tile the game itself takes it into the next room.
  if (to.roomName !== roomName) return;
  if (memory.stuck > BLOCKED) creep.moveTo(to, { maxRooms: 1, reusePath: 0 });
  else creep.move(creep.pos.getDirectionTo(to));
}

module.exports = { next, run, PATIENCE };
