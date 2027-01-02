// Protects the crew of a far room of ours (far.js) that has no spawn yet. Nothing fights for it there, and the crew can't:
// one small pair of invaders killed all of it (#398). An invader in an owned room ends itself once it finds no creep and no
// spawn there. So the crew steps out by the way it came, the settlers on their way wait outside, and all go on once the room
// is clear. Two guards that go along with the crew cost 2% of the controller energy when nobody comes, so there are none.
// In the room's record (Memory.settle.rooms) this keeps
//   danger     the first tick of armed hostiles there, without a break of BREAK ticks
//   hostile    the last one
//   hurtBy     the players' creeps that have hurt one of ours (fighter.js)
//   raids      crews during which armed hostiles were there, raidAt the crew of the last one (settle.js)
const far = require('far');
const fighter = require('fighter');
const remote = require('remote');
const situation = require('situation');
const walk = require('walk');

const LATELY = 3; // ticks without hostiles until the crew goes back
const BREAK = 50; // ticks without hostiles after which the next ones are a new danger
const EDGE = 5; // tiles from the exit to the room at which those on their way wait
const INSIDE = 20; // tiles from the middle of the room outside, at least 4 from its exits, where those that stepped out go

// Once per tick for a room of ours: who is in it. Only where a crew is at work, as a home defends itself.
/** @param {Room} room */
function run(room) {
  const record = far.records()[room.name];
  if (!record) return;
  const hostiles = room.find(FIND_HOSTILE_CREEPS).filter((c) => fighter.threatens(c, record));
  fighter.remember(room, hostiles, record);
  if (hostiles.length === 0 || situation.danger(room).defense === 'ready') {
    if (Game.time > record.hostile + BREAK) for (const key of ['danger', 'hostile']) delete record[key];
    return;
  }
  record.danger = record.danger || Game.time;
  record.hostile = Game.time;
  if (record.settling && record.raidAt !== record.crewAt) {
    record.raids = (record.raids || 0) + 1;
    record.raidAt = record.crewAt;
  }
}

// A fighter from the young home's own spawn: it stands there within 30 ticks, one from a grown home after 450.
/** @param {Room} room @param {number} capacity */
function defender(room, capacity) {
  const record = far.records()[room.name];
  if (!record || record.settling || situation.danger(room).defense === 'ready') return null;
  const hostiles = room.find(FIND_HOSTILE_CREEPS);
  if (!hostiles.some((c) => fighter.threatens(c, record))) {
    for (const key of ['threat', 'fighters']) delete record[key];
    return null;
  }
  record.threat = fighter.assess(room, hostiles, record);
  const body = fighter.wanted(record, capacity);
  if (!body || Object.values(Game.creeps).some((c) => c.memory.guards === room.name && fighter.standsIn(c, record, body))) return null;
  return { role: 'fighter', body, guards: room.name };
}

/** @param {Creep} creep */
function guard(creep) {
  const record = far.records()[creep.memory.guards] || {};
  const enemy = creep.pos.findClosestByRange(FIND_HOSTILE_CREEPS, { filter: (c) => fighter.foe(c, record) && fighter.threatens(c, record) });
  if (!enemy) return true;
  if (creep.attack(enemy) === ERR_NOT_IN_RANGE) creep.moveTo(enemy, { reusePath: 0, maxRooms: 1 });
  else if (creep.pos.isNearTo(enemy)) creep.move(creep.pos.getDirectionTo(enemy));
  return true;
}

// Whether the room is left to the hostiles for now. Not for longer than a creep lives: one that stays, or a player who sends
// the next in time, must not keep the room unsettled for good.
/** @param {any} record */
const shut = (record) => Game.time <= record.hostile + LATELY && Game.time < record.danger + CREEP_LIFE_TIME;

// Steps out of the room, or waits outside. Runs before the creep's role; true when that is all for this tick.
/** @param {Creep} creep */
function act(creep) {
  if (creep.spawning) return false;
  const { memory, room } = creep;
  if (memory.guards) return guard(creep);
  // One that has arrived keeps only `settles`.
  // One born there, or settled for good, has it as its base (stay.js).
  const name = memory.settles || memory.base;
  const record = name && far.records()[name];
  if (!record) return false;
  const outside = record.way?.[record.way.length - 2];
  if (!outside || !remote.owned(name) || !shut(record)) return back(creep);
  if (room.name !== name && room.name !== outside) return false;
  // On the exit the game would carry it back in. Farther inside it makes room for the next one.
  if (room.name === name || (memory.out && edge(creep.pos, name) < EDGE - 1)) {
    memory.out = true;
    walk.stuck(creep); // only counts, so that it walks around what stands in its way
    walk.step(creep, outside, { pos: new RoomPosition(25, 25, outside), range: INSIDE }, record.way);
    return true;
  }
  return memory.out || (!remote.nearExit(creep.pos) && edge(creep.pos, name) <= EDGE);
}

// It goes on as its role does: stay.js brings back who had arrived.
/** @param {Creep} creep */
function back({ name, memory }) {
  if (!memory.out) return false;
  walk.forget(name);
  for (const key of ['out', 'at', 'stuck']) delete memory[key];
  return false;
}

// Tiles to the side of a creep's room that leads to the room `to`.
/** @param {RoomPosition} pos @param {string} to */
function edge({ x, y, roomName }, to) {
  const exits = Game.map.describeExits(roomName) || {};
  const side = Object.keys(exits).find((key) => exits[key] === to);
  return { 1: y, 3: 49 - x, 5: 49 - y, 7: x }[side] ?? Infinity;
}

module.exports = { run, act, shut, defender };
