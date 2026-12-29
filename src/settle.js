// Takes one more room when the game allows it: home sends a claimer, then settlers until a spawn stands there. From then
// on the new room is a home like any other. What is known about a room is its record in Memory.remote[home], as in
// remote.js. Of a claimed room it also keeps `settling`, so a home that lost its spawn isn't taken for a new one.
const remote = require('remote');
const situation = require('situation');
const claimer = require('role.claimer');
const settler = require('role.settler');

const MIN_LEVEL = 4; // of home's controller
const MIN_BUCKET = 5000; // two rooms share the CPU of one, so there must be some saved up
const MIN_SOURCES = 2; // a room with this many is claimed whatever else there is
const KEEP_SOURCES = 1; // what the other free neighbors must still offer before a room with one source is claimed
const MAX_CLAIMERS = 3; // claimers in a row that never arrived before a room is left alone for RECHECK_TICKS
const RECHECK_TICKS = 5000;

// What each home wants, only for the tick it was worked out in.
/** @type {Record<string, { tick: number, next: ReturnType<typeof choose> }>} */
const wishes = {};

/** @param {Room} room */
function run(room) {
  wishes[room.name] = { tick: Game.time, next: choose(room) };
}

/** @param {Room} room */
function choose(room) {
  const rooms = (Memory.remote && Memory.remote[room.name]) || {};
  for (const name in rooms) {
    if (!remote.owned(name)) continue;
    rooms[name].claimers = 0;
    if (Game.rooms[name].find(FIND_MY_SPAWNS).length > 0) delete rooms[name].settling;
  }
  if (room.controller.level < MIN_LEVEL || room.find(FIND_MY_SPAWNS).length === 0) return null;
  if (situation.assess(room).name !== 'grow' || situation.read(room).bucket < MIN_BUCKET) return null;
  const creeps = Object.values(Game.creeps);
  const capacity = room.energyCapacityAvailable;
  const settling = Object.keys(rooms).find((name) => rooms[name].settling && remote.owned(name));
  if (settling) return remote.passable(rooms, settling) ? settler.next(settling, rooms[settling], creeps, capacity) : null;
  if (creeps.some((c) => c.memory.role === 'claimer')) return null;
  const mine = Object.values(Game.rooms).filter((r) => r.controller && r.controller.my).length;
  if (Game.gcl.level <= mine) return null;
  // A room nobody has seen yet may be nearer.
  if (Object.values(rooms).some((record) => remote.unseen(rooms, record))) return null;
  const [best] = Object.keys(rooms)
    .filter((name) => worth(rooms, name))
    .sort((a, b) => count(rooms[b]) - count(rooms[a]) || rooms[a].controller.distance - rooms[b].controller.distance);
  if (!best) return null;
  // The claim is for good, so a better room that is only out of reach for now is waited for.
  if (count(rooms[best]) < MIN_SOURCES && Object.keys(rooms).some((name) => later(rooms, name))) return null;
  return claimer.next(best, capacity);
}

/** @param {any} record */
const count = (record) => Object.keys(record.sources || {}).length;

// Whether too many claimers in a row never arrived, only for a while.
/** @param {any} record */
const givenUp = ({ claimers, claimerAt }) => claimers >= MAX_CLAIMERS && Game.time < claimerAt + RECHECK_TICKS;

/**
 * @param {Record<string, any>} rooms Memory.remote of the home
 * @param {string} name
 */
function worth(rooms, name) {
  const record = rooms[name];
  // A room the invaders have reserved is closed. Their core may stand in one that is still ours.
  if (remote.closed(rooms, record) || record.core || !record.controller || !record.controller.distance || givenUp(record)) return false;
  return count(record) >= MIN_SOURCES || (count(record) > 0 && staying(rooms, name) >= KEEP_SOURCES);
}

// The sources home can still mine once it has given this room away: of its free neighbors, those with a known way.
/**
 * @param {Record<string, any>} rooms
 * @param {string} claimed
 */
function staying(rooms, claimed) {
  return Object.keys(rooms)
    .filter((name) => name !== claimed && !rooms[name].via && !remote.owned(name) && !remote.closed(rooms, rooms[name]))
    .flatMap((name) => Object.values(rooms[name].sources || {}))
    .filter((source) => source.distance).length;
}

// Whether a room with two sources may still be claimed later: invaders are in it or in the neighbor on the way, or the way
// to its controller has not been searched yet.
/**
 * @param {Record<string, any>} rooms
 * @param {string} name
 */
function later(rooms, name) {
  const record = rooms[name];
  const { controller, via } = record;
  if (count(record) < MIN_SOURCES || !controller || record.taken || remote.owned(name) || givenUp(record)) return false;
  // A neighbor that another player owns stays closed.
  if (via && rooms[via].taken && rooms[via].claimed !== false && !remote.owned(via)) return false;
  if (!controller.made) return true;
  return Boolean(controller.distance && (record.hostile || (via && rooms[via].hostile)));
}

// What to order for the new room, when home itself wants nothing.
/** @param {Room} room */
function nextCreep(room) {
  const wish = wishes[room.name];
  return wish && wish.tick === Game.time ? wish.next : null;
}

// Called when a creep has been ordered.
/**
 * @param {string} home
 * @param {{ role: string, room: string }} next
 */
function ordered(home, next) {
  if (next.role !== 'claimer') return;
  const record = Memory.remote[home][next.room];
  record.claimers = (record.claimers || 0) + 1;
  record.claimerAt = Game.time;
  record.settling = true;
}

module.exports = { run, nextCreep, ordered };
