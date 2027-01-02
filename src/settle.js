// Takes one more room when the game allows it: home sends a claimer, then settlers until a spawn stands there. From then
// on the new room is a home like any other. What is known about a room is its record in Memory.remote[home], as in
// remote.js. Of a claimed room it also keeps `settling`, so a home that lost its spawn isn't taken for a new one.
// A room with two sources whose controller is walled in comes after every open one like it, and before those with one: a
// dismantler (role.dismantler.js) opens the way first. Its tries are counted apart from the claimers'.
// Rooms further away come from the scouting (far.js, with records of their own): one with two sources goes before a room
// nearby with one, which we mine already, so that it would add only what lies around it (#295). Memory.settle also keeps
//   since      the first tick the claim in progress was allowed: it waits for the explorer from then on
//   again      set once only a poor choice is left: the explorer also looks again at good rooms that were closed at a look
//              from before `since` (scouting.js), and the claim waits for that too. Gone once a claimer is ordered
//   choice     what was last chosen, and from how much: room, at (the tick), sources, fresh (those we didn't mine), waited
//              (ticks), unseen (rooms the explorer could still get to) and seen (those it knew)
const economy = require('economy');
const far = require('far');
const remote = require('remote');
const fighter = require('fighter');
const scouting = require('scouting');
const situation = require('situation');
const claimer = require('role.claimer');
const dismantler = require('role.dismantler');
const settler = require('role.settler');

const MIN_LEVEL = 4; // of home's controller
const MIN_BUCKET = 5000; // two rooms share the CPU of one, so there must be some saved up
const MIN_SOURCES = 2; // a room with this many is claimed whatever else there is
const KEEP_SOURCES = 1; // what the other free neighbors must still offer before a room with one source is claimed
const RECHECK_TICKS = 5000;
const SCOUT_TICKS = 3000; // that a claim waits for rooms the explorer may still find
const MAX_CREWS = 3; // crews in a row that got no spawn up before a room is left alone for RECHECK_TICKS
const DISMANTLER_WORK = 6; // and TICKS_PER_TILE, to tell which walled room is opened and settled soonest
const TICKS_PER_TILE = 2;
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
  const help = aid(room, creeps, capacity);
  if (help) return help;
  const beyond = Object.entries(far.records()).find(([name, r]) => r.home === room.name && r.settling && remote.owned(name) && !resting(r));
  if (beyond) return far.open(beyond[1]) ? settler.next(beyond[0], beyond[1], creeps, capacity) : null;
  // Only what follows waits: rooms to settle are looked for in every tick.
  const since = Game.time - refused[room.name];
  if (since > 0 && since < LOOK_AGAIN) return null;
  if (creeps.some((c) => c.memory.role === 'claimer' || c.memory.role === 'dismantler')) return null;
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
  // The scouting begins within ten ticks after the global level allows a claim. What is behind walls is weighed with it.
  if (!Memory.scouting && Object.keys(rooms).some((name) => opens(rooms, name))) return null;
  const [name, record, walls] = Memory.scouting ? decide(room.name, rooms) : [nearby(rooms)];
  if (!name) return null;
  if (walls) return dismantler.next(name, capacity);
  const next = claimer.next(name, capacity);
  return next && Memory.scouting ? { ...next, choice: known(name, record) } : next;
}

// A fighter for a room of ours that this home settled from afar, while hostiles are in it and no tower there shoots.
function aid(room, creeps, capacity) {
  for (const [name, record] of Object.entries(far.records())) {
    if (record.home !== room.name || !remote.owned(name)) continue;
    const there = Game.rooms[name];
    const hostiles = there.find(FIND_HOSTILE_CREEPS);
    if (!hostiles.some((c) => fighter.threatens(c, record))) {
      for (const key of ['threat', 'hostile', 'fighters']) delete record[key];
      continue;
    }
    record.threat = fighter.assess(there, hostiles, record);
    record.hostile = Game.time;
    if (situation.danger(there).defense === 'ready' || !far.open(record)) continue;
    const body = fighter.wanted(record, capacity);
    if (body && !creeps.some((c) => c.memory.role === 'fighter' && c.memory.room === name && fighter.standsIn(c, record, body))) return { role: 'fighter', room: name, body };
  }
  return null;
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
// room orders. The third value is true where the way to the controller has to be opened first.
/**
 * @param {string} home
 * @param {Record<string, any>} rooms its Memory.remote
 * @returns {[string?, any?, boolean?]}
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
  // A good room's owner may have left since the last look, and the claim of a poor one is for good (#386).
  if (mayFind) /** @type {any} */ (Memory.settle).again = true;
  if (mayFind && (scouting.unseen().length > 0 || scouting.stale().length > 0)) return [];
  const shut = walledIn(homes);
  if (shut === null) return [];
  if (shut) return shut.home === home ? [shut.name, shut.record, true] : [];
  // Nothing better than what home knows by itself, and the owner can read that in `choice`.
  return [nearby(rooms) || undefined];
}

// The room with two sources, nearby or far, that is opened and settled soonest of those behind walls. Undefined without one,
// and null while the way to one is still to be searched: the claim of a poorer room is for good.
/** @param {string[]} homes @returns {{ name: string, home: string, record?: any } | null | undefined} */
function walledIn(homes) {
  const names = far.candidates(MIN_SOURCES, true).filter((name) => {
    const record = far.records()[name] || {};
    return !givenUp(record) && openable(record, Memory.scouting[name]);
  });
  if (names.map((name) => far.measure(name, homes, Memory.scouting[name])).includes(false)) return null;
  const ticks = ({ walls }, walk) => walk + walls.hits / (DISMANTLE_POWER * DISMANTLER_WORK);
  const found = names.filter(far.reachable).map((name) => {
    const record = far.records()[name];
    return { name, home: record.home, record, ticks: ticks(Memory.scouting[name], record.ticks) };
  });
  for (const home of homes) {
    const rooms = around(home);
    for (const name in rooms) {
      if (opens(rooms, name)) found.push({ name, home, record: undefined, ticks: ticks(rooms[name], TICKS_PER_TILE * rooms[name].controller.distance) });
    }
  }
  return found.sort((a, b) => a.ticks - b.ticks || a.name.localeCompare(b.name))[0];
}

// Whether a room nearby with two sources is behind walls, and a dismantler may be sent there now.
/** @param {Record<string, any>} rooms @param {string} name */
function opens(rooms, name) {
  const record = rooms[name];
  if (count(record) < MIN_SOURCES || !scouting.walled(record) || !openable(record, record) || givenUp(record)) return false;
  return !remote.owned(name) && !remote.closed(rooms, record) && !record.core && Boolean(record.controller?.distance);
}

// Whether dismantlers may open the way to a walled controller: with few enough hits in it, and not after too many of them in
// a row opened nothing.
/** @param {any} record that counts them @param {any} seen the one with `walls`, the same for a room nearby */
const openable = ({ dismantlers, dismantlerAt }, { walls }) =>
  walls.hits <= dismantler.MAX_HITS && !tired({ dismantlers, dismantlerAt });

/** @param {any} record */
const tired = ({ dismantlers, dismantlerAt }) => dismantlers >= dismantler.MAX_DISMANTLERS && Game.time < dismantlerAt + RECHECK_TICKS;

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

// No claim is allowed now: the next one waits afresh, and only the records of rooms of ours and of those given up, by claimers or
// dismantlers, are kept.
function reset() {
  if (!Memory.settle) return;
  delete Memory.settle.since;
  delete /** @type {any} */ (Memory.settle).again;
  const records = far.records();
  for (const name in records) if (!remote.owned(name) && !givenUp(records[name]) && !tired(records[name])) delete records[name];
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
  if (scouting.walled(record) && !openable(record, record)) return false;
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
  if (next.role === 'fighter') return void (record.fighters = (record.fighters || 0) + 1);
  if (next.role === 'dismantler') {
    // After a rest this is the first of a new round.
    record.dismantlers = record.dismantlers >= dismantler.MAX_DISMANTLERS ? 1 : (record.dismantlers || 0) + 1;
    record.dismantlerAt = Game.time;
    return;
  }
  if (next.role !== 'claimer') return;
  // No claim is waiting now, so no more looks. decide() sets it again if this one fails.
  delete Memory.settle?.again;
  delete record.dismantlers; // one is only sent where the way is open
  record.claimers = (record.claimers || 0) + 1;
  record.claimerAt = Game.time;
  record.settling = true;
}

module.exports = { run, nextCreep, ordered };
