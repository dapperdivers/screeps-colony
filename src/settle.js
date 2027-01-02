// Takes one more room when the game allows it: home sends a claimer, then settlers until a spawn stands there. From then
// on the new room is a home like any other. What is known about a room is its record in Memory.remote[home], as in
// remote.js. Of a claimed room it also keeps `settling`, so a home that lost its spawn isn't taken for a new one.
// Rooms further away come from the scouting (far.js, with records of their own): one with two sources goes before a room
// nearby with one, which we mine already, so that it would add only what lies around it (#295). Memory.settle also keeps
//   since      the first tick the claim in progress was allowed: it waits for the explorer from then on
//   choice     what was last chosen, and from how much: room, at (the tick), sources, fresh (those we didn't mine), waited
//              (ticks), unseen (rooms the explorer could still get to) and seen (those it knew)
const economy = require('economy');
const far = require('far');
const remote = require('remote');
const scouting = require('scouting');
const situation = require('situation');
const claimer = require('role.claimer');
const settler = require('role.settler');

const MIN_LEVEL = 4; // of home's controller
const MIN_BUCKET = 5000; // two rooms share the CPU of one, so there must be some saved up
const MIN_SOURCES = 2; // a room with this many is claimed whatever else there is
const KEEP_SOURCES = 1; // what the other free neighbors must still offer before a room with one source is claimed
const RECHECK_TICKS = 5000;
const SCOUT_TICKS = 3000; // that a claim waits for rooms the explorer may still find
const MAX_CREWS = 3; // crews in a row that got no spawn up before a room is left alone for RECHECK_TICKS
const LOOK_AGAIN = 10; // ticks after finding no claim allowed until that is asked again
/** @type {Record<string, number>} the tick each home last found no claim allowed */
const refused = {};

// What each home wants, only for the tick it was worked out in.
/** @type {Record<string, { tick: number, next: ReturnType<typeof choose> }>} */
const wishes = {};

/** @param {Room} room */
function run(room) {
  tendFar(room);
  wishes[room.name] = { tick: Game.time, next: choose(room) };
}

// The same for a far room of ours without a spawn, whichever home knows it. One whose home is gone, or whose way was
// closed, gets a new one from the nearest home.
/** @param {Room} room */
function tendFar({ name, controller }) {
  const record = far.records()[name];
  if (!record) return;
  tend(name, record);
  if (!record.settling) return;
  const homes = Object.keys(Game.rooms).filter((h) => remote.owned(h) && Game.rooms[h].controller.level >= MIN_LEVEL && economy.mainSpawn(Game.rooms[h]));
  far.measure(name, homes, controller.pos);
}

/** @param {Room} room */
function choose(room) {
  const rooms = around(room.name);
  for (const name in rooms) if (remote.owned(name)) tend(name, rooms[name]);
  if (room.controller.level < MIN_LEVEL || room.find(FIND_MY_SPAWNS).length === 0) return null;
  if (situation.assess(room).name !== 'grow' || situation.read(room).bucket < MIN_BUCKET) return null;
  const creeps = Object.values(Game.creeps);
  const capacity = economy.reachableCapacity(room);
  // Without a way to its controller the settlers would stand still (remote.js searches it).
  const settling = Object.keys(rooms).find(
    (name) => rooms[name].settling && remote.owned(name) && rooms[name].controller?.distance && !resting(rooms[name]),
  );
  if (settling) return remote.passable(rooms, settling) ? settler.next(settling, rooms[settling], creeps, capacity) : null;
  const beyond = Object.entries(far.records()).find(([name, r]) => r.home === room.name && r.settling && remote.owned(name) && !resting(r));
  if (beyond) return far.open(beyond[1]) ? settler.next(beyond[0], beyond[1], creeps, capacity) : null;
  // Only what follows waits: rooms to settle are looked for in every tick.
  const since = Game.time - refused[room.name];
  if (since > 0 && since < LOOK_AGAIN) return null;
  if (creeps.some((c) => c.memory.role === 'claimer')) return null;
  const mine = Object.values(Game.rooms).filter((r) => r.controller && r.controller.my);
  // One new room at a time: the crews of two at once emptied the bucket (#219), and a grown one needs no help.
  const grown = mine.every((r) => r.controller.level >= MIN_LEVEL && r.find(FIND_MY_SPAWNS).length > 0);
  if (Game.gcl.level <= mine.length || !grown || remote.complete() || remote.barred()) {
    // The room after this one is waited for afresh.
    for (const record of Object.values(rooms)) delete record.waitedFrom;
    reset();
    refused[room.name] = Game.time;
    return null;
  }
  const [name, record] = Memory.scouting ? decide(room.name, rooms) : [nearby(rooms)];
  if (!name) return null;
  const next = claimer.next(name, capacity);
  return next && Memory.scouting ? { ...next, choice: known(name, record) } : next;
}

// The best room among those home knows by itself, or none while a better one may still turn up there.
/** @param {Record<string, any>} rooms Memory.remote of the home */
function nearby(rooms) {
  const held = holding(rooms);
  // A room nobody has seen yet may be nearer.
  if (Object.values(rooms).some((record) => remote.unseen(rooms, record))) return null;
  const [best] = Object.keys(rooms)
    .filter((name) => worth(rooms, name))
    .sort((a, b) => count(rooms[b]) - count(rooms[a]) || rooms[a].controller.distance - rooms[b].controller.distance);
  if (!best) return null;
  // The claim is for good, so a better room that is only out of reach for now is waited for.
  if (count(rooms[best]) < MIN_SOURCES && held) return null;
  return best;
}

// The room this home claims now, with its record if it is far. All homes decide alike, and the one that is nearest to the
// room orders.
/**
 * @param {string} home
 * @param {Record<string, any>} rooms its Memory.remote
 * @returns {[string?, any?]}
 */
function decide(home, rooms) {
  Memory.settle = Memory.settle || {};
  Memory.settle.since = Memory.settle.since || Game.time;
  // One that is under attack orders nothing (choose), so it must not hold up the others.
  const homes = Object.keys(Game.rooms).filter((name) => remote.owned(name) && economy.mainSpawn(Game.rooms[name]) && situation.assess(Game.rooms[name]).name === 'grow');
  const best = homes.map((name) => [name, nearby(around(name))]).find(([name, to]) => to && count(Memory.remote[name][to]) >= MIN_SOURCES);
  // The shorter way, and nothing to wait for. Also one we mine already, as before.
  if (best) return best[0] === home ? [best[1]] : [];
  const mayFind = Game.time < Memory.settle.since + SCOUT_TICKS;
  // A room next door that no scout has reached yet may be as good.
  if (mayFind && homes.some((name) => Object.values(around(name)).some((r) => remote.unseen(around(name), r)))) return [];
  const names = far.candidates(MIN_SOURCES).filter((name) => !givenUp(far.records()[name] || {}));
  const measured = names.map((name) => far.measure(name, homes, Memory.scouting[name]));
  if (measured.includes(false) && mayFind) return [];
  const minerals = (name) => Memory.scouting[name].mineral || '';
  const [name] = names
    .filter(far.reachable)
    .sort((a, b) => far.records()[a].ticks - far.records()[b].ticks || minerals(a).localeCompare(minerals(b)));
  if (name) return far.records()[name].home === home ? [name, far.records()[name]] : [];
  if (mayFind && scouting.unseen().length > 0) return [];
  // Nothing better than what home knows by itself, and the owner can read that in `choice`.
  return [nearby(rooms) || undefined];
}

// The rooms a home knows by itself. Not those of the third ring (ring.js), which are mined only while CPU is spare: they are
// claimed from afar (far.js), as if nobody mined them.
/** @param {string} home @returns {Record<string, any>} */
const around = (home) => Object.fromEntries(Object.entries(Memory.remote?.[home] || {}).filter(([, record]) => !record.ring));

// Sources of a room nearby that no miner of ours works at.
/** @param {string} name @param {string} home */
function fresh(name, home) {
  const mined = new Set(Object.values(Game.creeps).filter((c) => c.memory.role === 'remoteMiner').map((c) => c.memory.source));
  return Object.keys(Memory.remote[home][name].sources || {}).filter((id) => !mined.has(/** @type {any} */ (id))).length;
}

/** @param {string} name @param {any} record of a far room */
function known(name, record) {
  const home = record ? record.home : Object.keys(Memory.remote).find((h) => around(h)[name]);
  const sources = record ? Memory.scouting[name].sources : count(Memory.remote[home][name]);
  return {
    room: name,
    at: Game.time,
    sources,
    fresh: record ? sources : fresh(name, home),
    waited: Game.time - Memory.settle.since,
    unseen: scouting.unseen().length,
    seen: Object.values(Memory.scouting).filter((r) => r.seen).length,
  };
}

// No claim is allowed now: the next one waits afresh, and only the records of rooms of ours and of those given up are kept.
function reset() {
  if (!Memory.settle) return;
  delete Memory.settle.since;
  const records = far.records();
  for (const name in records) if (!remote.owned(name) && !givenUp(records[name])) delete records[name];
}

// Once per tick for a room of ours that this home knows: whether it needs settlers.
/** @param {string} name @param {any} record */
function tend(name, record) {
  record.claimers = 0;
  if (Game.rooms[name].find(FIND_MY_SPAWNS).length > 0) {
    delete record.settling;
    delete record.crews;
    delete record.crewAt;
  } else if (!record.settling && deserted(name)) record.settling = true;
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

// Whether too many claimers in a row never arrived, or the game refused one (role.claimer.js), only for a while.
/** @param {any} record */
const givenUp = ({ claimers, claimerAt }) => claimers >= claimer.MAX_CLAIMERS && Game.time < claimerAt + RECHECK_TICKS;

/**
 * @param {Record<string, any>} rooms Memory.remote of the home
 * @param {string} name
 */
function worth(rooms, name) {
  const record = rooms[name];
  // No claimer gets to a controller behind walls.
  if (scouting.walled(record)) return false;
  // A room the invaders have reserved is closed. Their core may stand in one that is still ours.
  if (remote.closed(rooms, record) || record.core || !record.controller || !record.controller.distance || givenUp(record)) return false;
  if (count(record) >= MIN_SOURCES) return true;
  // With one source the fourth home at 20 CPU cost more than it saved (#376), so that claim waits for a better room.
  return !remote.crowded() && count(record) > 0 && staying(rooms, name) >= KEEP_SOURCES;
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
  if (scouting.walled(record)) return false;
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
 * @param {{ role: string, room: string, choice?: any }} next
 */
function ordered(home, next) {
  const record = far.of(home, next.room) || Memory.remote[home][next.room];
  if (next.choice) Memory.settle.choice = next.choice;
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
