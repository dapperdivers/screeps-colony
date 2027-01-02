// The dismantler opens the way to a controller that a former owner walled in, so that the claimer can follow. When to send
// one is in settle.js. It walks as the claimer does, and in the room takes down what stands in the cheapest way.
const far = require('far');
const remote = require('remote');
const scouting = require('scouting');
const totals = require('totals');
const walk = require('walk');

// Each WORK takes down 50 hits per tick. On plains both bodies step every second tick, like the settlers' miner.
/** @type {BodyPartConstant[]} */
const BODY = [WORK, WORK, WORK, WORK, WORK, WORK, MOVE, MOVE, MOVE, MOVE]; // 800 energy
/** @type {BodyPartConstant[]} */
const SMALL_BODY = [WORK, WORK, WORK, WORK, WORK, MOVE, MOVE, MOVE]; // 650, what a claimer costs too
// Hits in the way from which a room is left alone: two of them take it down, with 650 ticks of walking left to each.
const MAX_HITS = 500000;
const MAX_DISMANTLERS = 3; // in a row that opened nothing, before settle.js leaves the room's walls alone for a while
const BLOCKED = 2; // ticks without a step before a way around what stands there is searched

// The way of each living creep to the controller. Only a cache.
/** @type {Record<string, RoomPosition[]>} */
const ways = {};

/** @param {Creep} creep */
function run(creep) {
  if (creep.spawning) return;
  const { home, room } = creep.memory;
  if (creep.room.name === room) return open(creep);
  if (remote.owned(room)) return void totals.suicide(creep);
  const record = far.of(home, room);
  if (record) return far.travel(creep, record, 1);
  if (!Memory.remote?.[home]?.[room]) return void totals.suicide(creep);
  remote.travel(creep, remote.closedTo(home, room) ? -1 : 1);
}

/** @param {Creep} creep in the room it was sent to */
function open(creep) {
  const { controller } = creep.room;
  const { home, room } = creep.memory;
  const held = controller?.reservation && controller.reservation.username !== creep.owner?.username;
  // Somebody's room again, or somebody is about to take it: their walls are left alone.
  if (!controller || controller.owner || held) return leave(creep);
  const record = far.of(home, room) || Memory.remote?.[home]?.[room];
  const way = wayOf(creep, controller);
  if (!way) return leave(creep);
  const wall = way.map((pos) => blocking(creep.room, pos)).find(Boolean);
  if (!wall) {
    leave(creep);
    // Only if a claimer comes in by the same side: else this was a try like any other.
    if (record && !scouting.walled(far.of(home, room) ? Memory.scouting?.[room] : record)) delete record.dismantlers;
    return;
  }
  if (creep.pos.isNearTo(wall)) {
    // It stands still because it works.
    delete creep.memory.stuck;
    creep.dismantle(wall);
    return;
  }
  if (walk.stuck(creep)) return leave(creep);
  const at = way.findIndex(({ x, y }) => x === creep.pos.x && y === creep.pos.y);
  if (creep.fatigue === 0 && way[at + 1]) creep.move(creep.pos.getDirectionTo(way[at + 1]));
}

// It is of no more use. What it saw last is written down, as nobody may be there to see it: remote.js has looked already.
/** @param {Creep} creep */
function leave(creep) {
  scouting.look(creep.room);
  totals.suicide(creep);
}

// What is to be taken down on a tile. A rampart there takes the damage first, whatever else is hit.
/** @param {Room} room @param {RoomPosition} pos */
const blocking = (room, { x, y }) => room.find(FIND_STRUCTURES).find((s) => s.pos.x === x && s.pos.y === y && s.hits > 0 && scouting.blocks(s));

// Its way to the controller, the tile it stood on when it was searched left out. Searched again when it is off it, or when
// another creep stands on it.
/** @param {Creep} creep @param {StructureController} controller */
function wayOf(creep, controller) {
  for (const name in ways) if (!Game.creeps[name]) delete ways[name];
  const { pos, memory } = creep;
  const old = ways[creep.name];
  const on = old?.length > 0 && (pos.isNearTo(old[0]) || old.some(({ x, y }) => x === pos.x && y === pos.y));
  if (on && !(memory.stuck > BLOCKED)) return old;
  const found = scouting.breach(creep.room, pos, [{ pos: controller.pos, range: 1 }], on);
  if (found) ways[creep.name] = found.path;
  // What only creeps close is waited for.
  return found ? found.path : on ? old : undefined;
}

/** @param {string} room @param {number} capacity */
function next(room, capacity) {
  const body = [BODY, SMALL_BODY].find((parts) => parts.reduce((n, part) => n + BODYPART_COST[part], 0) <= capacity);
  return body ? { role: 'dismantler', room, body } : null;
}

module.exports = { run, next, MAX_HITS, MAX_DISMANTLERS };
