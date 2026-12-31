// The explorer walks from room to room and lets scouting.js write down what it sees: one MOVE, one at a time in the
// whole colony, and only while there is a room to look at. It walks a way of its own, as the game's may cross a room
// with towers. (The `scout` of remote.js goes to one room and ends there.)
const scouting = require('scouting');
const situation = require('situation');
const totals = require('totals');
const walking = require('walk');

const MIN_BUCKET = 5000; // the CPU is for the colony first
const MIN_LEVEL = 4; // of the home that orders one
const PATIENCE = 150; // ticks in one room before its target is given up for this time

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
      walking.forget(creep.name);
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
  const { roomName } = creep.pos;
  if (walking.stuck(creep)) return void totals.suicide(creep);
  // Getting on is coming into another room.
  if (memory.last !== roomName) Object.assign(memory, { last: roomName, since: Game.time });
  if (Game.time > memory.since + PATIENCE) return void delete memory.target;
  // No way there: it counts as a try, and the next room is taken on the next tick.
  if (!walking.step(creep, memory.target)) delete memory.target;
}

module.exports = { next, run, STUCK: walking.STUCK };
