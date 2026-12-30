// Takes one more room when the game allows it: home sends a claimer, then settlers until a spawn stands there. From then
// on the new room is a home like any other. What is known about a room is its record in Memory.remote[home], as in
// remote.js. Of a claimed room it also keeps `settling`, so a home that lost its spawn isn't taken for a new one.
const economy = require('economy');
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
const MAX_CREWS = 3; // crews in a row that got no spawn up before a room is left alone for RECHECK_TICKS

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
    const record = rooms[name];
    record.claimers = 0;
    if (Game.rooms[name].find(FIND_MY_SPAWNS).length > 0) {
      delete record.settling;
      delete record.crews;
      delete record.crewAt;
    } else if (!record.settling && deserted(name)) record.settling = true;
  }
  if (room.controller.level < MIN_LEVEL || room.find(FIND_MY_SPAWNS).length === 0) return null;
  if (situation.assess(room).name !== 'grow' || situation.read(room).bucket < MIN_BUCKET) return null;
  const creeps = Object.values(Game.creeps);
  const capacity = economy.reachableCapacity(room);
  // Without a way to its controller the settlers would stand still (remote.js searches it).
  const settling = Object.keys(rooms).find(
    (name) => rooms[name].settling && remote.owned(name) && rooms[name].controller?.distance && !resting(rooms[name]),
  );
  if (settling) return remote.passable(rooms, settling) ? settler.next(settling, rooms[settling], creeps, capacity) : null;
  if (creeps.some((c) => c.memory.role === 'claimer')) return null;
  const mine = Object.values(Game.rooms).filter((r) => r.controller && r.controller.my);
  // One new room at a time: the crews of two at once emptied the bucket (#219), and a grown one needs no help.
  const grown = mine.every((r) => r.controller.level >= MIN_LEVEL && r.find(FIND_MY_SPAWNS).length > 0);
  if (Game.gcl.level <= mine.length || !grown || remote.crowded()) {
    // The room after this one is waited for afresh.
    for (const record of Object.values(rooms)) delete record.waitedFrom;
    return null;
  }
  const held = holding(rooms);
  // A room nobody has seen yet may be nearer.
  if (Object.values(rooms).some((record) => remote.unseen(rooms, record))) return null;
  const [best] = Object.keys(rooms)
    .filter((name) => worth(rooms, name))
    .sort((a, b) => count(rooms[b]) - count(rooms[a]) || rooms[a].controller.distance - rooms[b].controller.distance);
  if (!best) return null;
  // The claim is for good, so a better room that is only out of reach for now is waited for.
  if (count(rooms[best]) < MIN_SOURCES && held) return null;
  return claimer.next(best, capacity);
}

// Whether a room of ours without a spawn needs settlers again. A young one at once: what is left of its creeps may be too
// few. From MIN_LEVEL on only when none is left there or on the way, as a home rebuilds by itself (recovery.js). Creeps of
// other homes that only pass through don't count.
/** @param {string} name */
function deserted(name) {
  const room = Game.rooms[name];
  if (room.controller.level < MIN_LEVEL) return true;
  if (room.find(FIND_MY_CREEPS).some((c) => !c.memory.home || c.memory.home === name)) return false;
  return !Object.values(Game.creeps).some((c) => c.memory.settles === name || c.memory.home === name);
}

// Creeps on the way overlap, so a crew is one creep lifetime of orders. Whether the last of MAX_CREWS has had its time
// and the room is left alone.
/** @param {any} record */
const resting = ({ crews, crewAt }) => crews >= MAX_CREWS && Game.time >= crewAt + CREEP_LIFE_TIME && Game.time < crewAt + RECHECK_TICKS;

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

// Whether some room that may be claimed later still holds up the claim: not for more than RECHECK_TICKS in a row, as a
// core may never be destroyed, or keep coming back. Marks every such room with the tick the wait for it began.
/** @param {Record<string, any>} rooms */
function holding(rooms) {
  let held = false;
  for (const name in rooms) {
    const record = rooms[name];
    if (!later(rooms, name)) {
      delete record.waitedFrom;
      continue;
    }
    record.waitedFrom = record.waitedFrom || Game.time;
    if (Game.time < record.waitedFrom + RECHECK_TICKS) held = true;
  }
  return held;
}

// Whether a room with two sources may still be claimed later: invaders hold it, by a core or its reservation, or are in it
// or in the neighbor on the way, or the way to its controller has not been searched yet. A stronghold's room is just taken.
/**
 * @param {Record<string, any>} rooms
 * @param {string} name
 */
function later(rooms, name) {
  const record = rooms[name];
  const { controller, via } = record;
  if (count(record) < MIN_SOURCES || !controller || (record.taken && !record.invaded) || remote.owned(name) || givenUp(record)) return false;
  // A neighbor that another player owns stays closed.
  if (via && rooms[via].taken && rooms[via].claimed !== false && !remote.owned(via)) return false;
  if (!controller.made) return true;
  return Boolean(controller.distance && (record.hostile || record.core || record.invaded || (via && rooms[via].hostile)));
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
  const record = Memory.remote[home][next.room];
  if (next.role === 'settler') {
    if (Game.time < record.crewAt + CREEP_LIFE_TIME) return;
    // Nothing is ordered while the room rests, so after MAX_CREWS this is the first of a new round.
    record.crews = record.crews >= MAX_CREWS ? 1 : (record.crews || 0) + 1;
    record.crewAt = Game.time;
    return;
  }
  if (next.role !== 'claimer') return;
  record.claimers = (record.claimers || 0) + 1;
  record.claimerAt = Game.time;
  record.settling = true;
}

module.exports = { run, nextCreep, ordered };
