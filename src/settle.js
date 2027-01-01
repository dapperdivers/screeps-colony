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
const survey = require('survey');

const MIN_LEVEL = 4; // of home's controller
const MIN_BUCKET = 5000; // two rooms share the CPU of one, so there must be some saved up
const MIN_SOURCES = 2; // a room with this many is claimed whatever else there is
const KEEP_SOURCES = 1; // what the other free neighbors must still offer before a room with one source is claimed
const MAX_CLAIMERS = 3; // claimers in a row that never arrived before a room is left alone for RECHECK_TICKS
const RECHECK_TICKS = 5000;
const SCOUT_TICKS = 3000; // that a claim waits for rooms the explorer may still find
const MAX_CREWS = 3; // crews in a row that got no spawn up before a room is left alone for RECHECK_TICKS

const HELP_UNTIL = 4; // controller level from which a young home orders all its creeps itself
const HELP_LATE = 300; // ticks a young home waits for the same missing creep before it orders that itself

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
  if (!record.settling && !young(Game.rooms[name])) return;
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
  const helped = remote.crowded() && capacity >= settler.MINER_COST ? needy(room.name, rooms) : null;
  if (helped) {
    const [name, record] = helped;
    record.help = { ...record.help, at: Game.time };
    return settler.support(name, record, survey.needs(Game.rooms[name]), creeps, capacity);
  }
  if (creeps.some((c) => c.memory.role === 'claimer')) return null;
  const mine = Object.values(Game.rooms).filter((r) => r.controller && r.controller.my);
  // One new room at a time: the crews of two at once emptied the bucket (#219), and a grown one needs no help.
  const grown = mine.every((r) => r.controller.level >= MIN_LEVEL && r.find(FIND_MY_SPAWNS).length > 0);
  if (Game.gcl.level <= mine.length || !grown || remote.crowded()) {
    // The room after this one is waited for afresh.
    for (const record of Object.values(rooms)) delete record.waitedFrom;
    reset();
    return null;
  }
  const [name, record] = Memory.scouting ? decide(room.name, rooms) : [nearby(rooms)];
  if (!name) return null;
  const next = claimer.next(name, capacity);
  return next && Memory.scouting ? { ...next, choice: known(name, record) } : next;
}

// Whether a room is a home whose crews a grown one still sends: in a crowded colony its own creeps, as small as its spawn can
// pay for, take the CPU from the neighbors' crews (#365).
/** @param {Room} room */
const young = (room) => remote.crowded() && room.controller.level < HELP_UNTIL && room.find(FIND_MY_SPAWNS).length > 0;

// The young home this one sends crews to, with its record, if the way is open.
/**
 * @param {string} home
 * @param {Record<string, any>} rooms as around() gives them
 * @returns {[string, any] | undefined}
 */
function needy(home, rooms) {
  const helps = (name) => remote.owned(name) && young(Game.rooms[name]);
  const near = Object.keys(rooms).find((name) => helps(name) && rooms[name].controller?.distance && remote.passable(rooms, name));
  if (near) return [near, rooms[near]];
  return Object.entries(far.records()).find(([name, r]) => r.home === home && helps(name) && far.open(r));
}

// What a young home's spawn goes by: its sources as survey.js saw them, with the creeps a grown home sent and, while one
// helps, without what that will send. A source without a miner or a hauler in the room gets one of its own at once, and so
// does what was missing for HELP_LATE ticks: the home never waits for creeps that don't come. Creeps on the way don't
// count there, so nothing takes them for a supply (nextCreep in spawning.js).
/**
 * @param {Room} room
 * @param {ReturnType<typeof survey.survey>['sources']} sources
 */
function relieve(room, sources) {
  if (!remote.crowded()) return sources;
  const records = [far.records()[room.name], ...Object.keys(Memory.remote || {}).map((home) => around(home)[room.name])];
  const help = records.map((record) => record?.help).find((h) => h && Game.time - h.at <= 1);
  const late = help ? (help.late = help.late || {}) : {};
  const coming = Object.values(Game.creeps).filter((c) => c.memory.role === 'settler' && c.memory.settles === room.name);
  if (!help && coming.length === 0) return sources;
  const here = room.find(FIND_MY_CREEPS);
  return sources.map((s) => {
    const sent = (as) => coming.filter((c) => c.memory.source === s.id && c.memory.as === as);
    const parts = (list, type) => list.reduce((n, c) => n + c.body.filter((p) => p.type === type).length, 0);
    const present = (role) => here.some((c) => c.memory.source === s.id && (c.memory.role === role || (c.memory.role === 'settler' && c.memory.as === role)));
    const next = { ...s };
    if (present('miner')) {
      next.miners += sent('miner').length;
      next.missingWork = Math.max(0, s.missingWork - parts(sent('miner'), WORK));
    }
    if (present('hauler')) next.carry += parts(sent('hauler'), CARRY);
    if (!help) return next;
    // Each of the two by itself: a miner that is late must not bring small haulers too.
    const waits = (role, missing) => {
      const key = `${role}:${s.id}`;
      if (!missing || !present(role)) delete late[key];
      else late[key] = late[key] || Game.time;
      return present(role) && !(Game.time >= late[key] + HELP_LATE);
    };
    if (waits('miner', next.miners === 0 || (next.missingWork > 0 && next.miners < s.maxMiners))) Object.assign(next, { miners: Math.max(1, next.miners), missingWork: 0 });
    if (waits('hauler', next.carry < settler.crewCarry(s.haul))) next.carry = Infinity;
    return next;
  });
}

// Whether a young home leaves its builders to a grown one, for HELP_LATE ticks at most while some are missing.
/** @param {Room} room */
function builds(room) {
  if (!remote.crowded()) return false;
  const records = [far.records()[room.name], ...Object.keys(Memory.remote || {}).map((home) => around(home)[room.name])];
  const help = records.map((record) => record?.help).find((h) => h && Game.time - h.at <= 1);
  if (!help) return false;
  const late = (help.late = help.late || {});
  const work = settler.builders(room.name, Object.values(Game.creeps)).reduce((n, c) => n + c.body.filter((p) => p.type === WORK).length, 0);
  if (work >= settler.BUILDER_WORK || room.find(FIND_MY_CONSTRUCTION_SITES).length === 0) delete late.builder;
  else late.builder = late.builder || Game.time;
  return !(Game.time >= late.builder + HELP_LATE);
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
    if (!young(Game.rooms[name])) delete record.help;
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
 * @param {{ role: string, room: string, choice?: any, help?: boolean }} next
 */
function ordered(home, next) {
  // Crews are counted only until the spawn stands.
  if (next.help) return;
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

module.exports = { run, nextCreep, ordered, relieve, builds };
