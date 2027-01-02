// Mines the sources of neighbor rooms. A scout finds them once; then each gets one miner and enough haulers for its
// distance, nearest source first. Everything known about these rooms is in Memory.remote[home], because a room without
// a creep in it can't be seen.
// From level 4 on, 3 where the neighbors offer little and 2 where they offer nothing, the rooms behind them are mined too. Such a record keeps `via`,
// the neighbor on the way, and is shut while that one is closed: owned by another player or with armed hostiles, but not merely reserved.
// A room we claimed is a home of its own (settle.js): nothing is mined there from here, but the way through it is open.
// A room that two homes could mine belongs to the one with the shorter route. A young home gets a lead over a grown one that
// mines rooms behind its neighbors, and so has something else to do.
// Once a neighbor's sources are staffed, a reserver goes there, if it is worth it: a reserved source holds twice the energy.
// The rooms behind the neighbors are reserved last, once every source is staffed. Crews go there only while there is CPU for
// them (affords()).
// While even more CPU is spare, a grown home also mines a room of the third ring (ring.js). Its record has `ring`, the rooms on
// the way there, home and itself included; `via` is the last one before it.
const economy = require('economy');
const defense = require('defense');
const fighter = require('fighter');
const attacker = require('role.attacker');
const box = require('box');
const situation = require('situation');
const ring = require('ring');
const scouting = require('scouting');
const strategy = require('strategy');
const totals = require('totals');

const MIN_CAPACITY = 300; // energy capacity at which the home room can afford remote creeps
const MIN_LEVEL = 2; // controller level: before it, the first upgrades are worth more
const FAR_LEVEL = 4; // from here on the rooms behind the neighbors are mined too
const POOR_FAR_LEVEL = 3; // and from here on where the neighbors have few sources to offer
const NONE_FAR_LEVEL = 2; // and from here on where they have none: before level 3 there is nothing else to mine
const YOUNG_FAR_LEVEL = 2; // and from here on in a young home beside a grown one of ours whose spawn has time
const FEW_SOURCES = 2; // fewer free neighbor sources than this are few
const GROWN_LEVEL = 4; // before it a home is young: it has little to do for its spawn
const YOUNG_LEAD = 25; // tiles by which a young home's routes count as shorter than a grown one's
const FAR_BUCKET = 5000; // with less CPU saved up nothing is ordered for them: they add many creeps
const RING_BUCKET = 9000; // below it even the crews of the third ring that are there get no successors (nextRing)
const RING_LEAST = 4; // energy per tick a source there has to leave after its crew is paid
const CLAIM_TICKS = 5000; // that the third ring waits for a claim that is allowed (Memory.settle.since)
const SMALL_LIMIT = 20; // CPU per tick up to which a colony of SMALL_ROOMS is crowded (#222)
const SMALL_ROOMS = 3;
const MOST_ROOMS = 4; // and the most it claims there, the last only once the homes before it have their big crews (#376)
// A helper's hauler walks for 1,500 ticks, so the bucket shows late what it costs: only a full one will do.
const HELP_BUCKET = 10000;
// Below this bucket haulers and miners wait for full loads (savesActions). Waiting leaves piles to decay, so it costs
// energy, and with CPU to spare that buys nothing.
const SAVE_BUCKET = 9000;
const HELP_CAPACITY = 300; // energy capacity from which a young home builds haulers for another one
const LEFTOVER = 2; // CARRY parts missing at most that are not worth a creep beside a hauler
// Tiles a way that a colony of several rooms sizes its remote crews for on top of the distance, as traffic and swamp take
// longer than carryNeeded() allows (#348). In the lab 4 and 12 gained less.
const HAUL_SLACK = 8;
const ENERGY_PER_TICK = 5; // a source holds 1,500 per 300 ticks in a room nobody owns or reserved
const RESERVED_PER_TICK = 10; // and 3,000 in one we reserved
/** @type {BodyPartConstant[]} */
const MINER_BODY = [WORK, WORK, WORK, MOVE, MOVE];
/** @type {BodyPartConstant[]} */
const RESERVED_MINER_BODY = [WORK, WORK, WORK, WORK, WORK, MOVE, MOVE, MOVE];
// With several rooms, from BIG_MINER_CAPACITY on: it takes 12 per tick, so it makes up for what a late miner left in a
// reserved source. Below it RESERVED_MINER_BODY with spare CARRY is worth more: what a creep holds doesn't decay (#329).
/** @type {BodyPartConstant[]} */
const BIG_MINER_BODY = [WORK, ...RESERVED_MINER_BODY];
const BIG_MINER_CAPACITY = 950;
// With several rooms the next miner is ordered this many ticks sooner (replaceAhead): the order waits for a spawn and
// for energy, and the walk for traffic.
const SLACK = 40;
const MAX_SLACK = 60;
// Below 400 capacity: 4 of the 5 energy per tick of an unreserved source.
/** @type {BodyPartConstant[]} */
const SMALL_MINER_BODY = [WORK, WORK, MOVE];
// CARRY parts at most with which a miner keeps energy off the ground until a hauler comes. Where the spawn is the limit, in
// a grown home that orders for sources in the rooms behind its neighbors: none with one room, and with several only
// BUSY_HOLD, for a reserved source (#329).
const HOLD = 8;
const BUSY_HOLD = 3;
const MINER_TICKS_PER_TILE = 2; // with 2 WORK on 1 MOVE, 3 on 2, or 5 on 3
const MIN_HAULER = 5; // CARRY parts at least in a hauler for a reserved source: each creep costs CPU, however small
// One CLAIM holds a reservation level. Two build up a reserve, so one creep is enough for twice its life.
/** @type {BodyPartConstant[]} */
const RESERVER_BODY = [CLAIM, MOVE];
/** @type {BodyPartConstant[]} */
const BIG_RESERVER_BODY = [CLAIM, CLAIM, MOVE, MOVE];
const RESERVE_CAPACITY = 650; // what a reserver costs, and the bigger miner for a reserved source
const BIG_RESERVER_CAPACITY = 1300;
const RESERVE_MARGIN = 100; // ticks a reservation should have left when the next reserver arrives
// With several rooms of ours a reservation is built up to this wherever the spawn has time for it, so that one reserver that
// dies or comes late doesn't cost the room (#304).
const EARLY_MARGIN = 400;
// Once a rival was seen, every reservation is built up to this: one that runs out is theirs.
const RIVAL_MARGIN = 1100;
// With several rooms no more reservers live than tiles are free beside the controller (#343): with one tile the level
// can't rise, and the second one only stands and waits. The next one is ordered so that it arrives this many ticks before
// the present one dies.
const EARLY_TICKS = 20;
const RIVAL_WAITING = 2; // reservers on their way at most: the third one lost gives the room up (MAX_RESERVERS)
const LAPSED_TICKS = 1500; // how long after its end a reservation of ours still comes back before anything new
const RESERVE_GRACE = 50; // ticks a lapsed reservation still counts while a reserver is alive to renew it
const RACE_SAFE = 2000; // ticks of safe mode that must be left for the tower to wait
const MIN_GAIN = 1; // energy per tick a reservation must bring beyond what its creeps cost
const MAX_RESERVERS = 3; // reservers in a row that never arrived before a room is left unreserved for RECHECK_TICKS
// How long a room is left alone after an armed hostile was seen there, before a scout looks again. Remote mining has to run
// again within 500 ticks after the room is clear, and the scout, the miner and its way there need the rest.
const AVOID_TICKS = 200;
const FIGHT_TICKS = 200; // how long after an armed hostile was last seen a fighter is still ordered
const RECHECK_TICKS = 5000; // when a room another player owns is looked at again
// And one somebody only reserved: that lasts 5,000 ticks at most, and often ends much sooner.
const RESERVED_RECHECK_TICKS = 300;
const MAX_SCOUTS = 3; // scouts in a row that never arrived before a room is left alone for RECHECK_TICKS
const BOX_TURN = 2500; // ticks after which one more home builds its containers (turn)
const CRAMPED_TICKS = 1500; // ticks the brake keeps a source without a miner before the crowded numbers count (cramped)
const BIG_LEVEL = 7; // a crowded colony with a home at this level doesn't wait for that (rests)
const SCOUT_STUCK = 50; // ticks a scout may get no further along its route
const ROUTE_AGE = 500; // new buildings can block a route, so it is searched again after this many ticks
const RING_ROUTE_AGE = 1500; // over three or more rooms a search costs much more
const MAX_STUCK = 2; // ticks without a step before a creep walks around what is in its way
const DETOUR = 5; // ticks it then stays off the route

const ROLES = ['scout', 'remoteMiner', 'remoteHauler', 'reserver', 'fighter', 'attacker'];
const INVADER = 'Invader'; // the name of the game's own player, whose cores take reservations

// Routes from Memory, unpacked. Only a cache: they are rebuilt after a global reset.
/** @type {Record<string, { made: number, tiles: RoomPosition[], index: Record<string, number>, twice: boolean }>} */
const routes = {};
let lastSearch = -1;
let raceTick = -1;
/** @type {Record<string, boolean>} */
let races = {}; // racing() of each room, for this tick

const key = (pos) => `${pos.roomName},${pos.x},${pos.y}`;

// The tiles beside each controller that are no wall, as "x,y". Only a cache: terrain never changes.
/** @type {Record<string, string[]>} */
const around = {};

/**
 * @param {string} name
 * @param {{ x: number, y: number }} controller
 */
function tilesAround(name, { x, y }) {
  if (around[name]) return around[name];
  const terrain = Game.map.getRoomTerrain(name);
  const tiles = [];
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      if ((dx || dy) && !(terrain.get(x + dx, y + dy) & TERRAIN_MASK_WALL)) tiles.push(`${x + dx},${y + dy}`);
    }
  }
  return (around[name] = tiles);
}

// How many creeps can stand beside a controller. Never fewer than one, or the room would get no reserver.
/**
 * @param {string} name
 * @param {any} record
 */
const places = (name, record) =>
  Math.max(1, tilesAround(name, record.controller).filter((tile) => !record.blocked?.includes(tile)).length);

// What stands beside a controller and can't be walked through: a wall of a player, or a rampart that isn't ours.
/**
 * @param {Room} room
 * @param {any} record
 */
function lookAround(room, record) {
  const { pos } = /** @type {StructureController} */ (room.controller);
  const blocked = room
    .find(FIND_STRUCTURES)
    .filter((s) => s.structureType !== STRUCTURE_CONTROLLER && Math.max(Math.abs(s.pos.x - pos.x), Math.abs(s.pos.y - pos.y)) === 1 && scouting.blocks(s))
    .map((s) => `${s.pos.x},${s.pos.y}`);
  if (blocked.length > 0) record.blocked = blocked;
  else delete record.blocked;
}

/** @param {string} home */
function roomsOf(home) {
  Memory.remote = Memory.remote || {};
  Memory.remote[home] = Memory.remote[home] || {};
  return Memory.remote[home];
}

/** @param {any} record */
const mineable = (record) => Boolean(record.seen) && !record.taken && !record.hostile;

/** @param {string} name */
const owned = (name) => Boolean(Game.rooms[name] && Game.rooms[name].controller && Game.rooms[name].controller.my);

// Whether the invaders hold a room's reservation, which a lone core of theirs took. A stronghold's room is just taken.
/** @param {any} record */
const invaded = (record) => Boolean(record.taken && record.invaded);

// Whether a creep can walk through a neighbor: somebody else's reservation stops nobody, an owner has towers. A record
// from before `claimed` says neither, so it is closed until a scout has looked again.
/** @param {any} record */
const walkable = (record) => Boolean(record.seen) && !record.hostile && (!record.taken || record.claimed === false);

// Whether a neighbor stays closed until somebody gives it up, which a raid doesn't.
/**
 * @param {string} name
 * @param {any} record
 */
const lost = (name, record) => Boolean(record.taken) && record.claimed !== false && !owned(name);

// Whether the way to a room behind a neighbor is closed. Worked out when asked, so it can't go stale. A neighbor that is
// ours counts as taken, but only hostiles close it.
/**
 * @param {Record<string, any>} rooms Memory.remote of the home
 * @param {any} record
 */
const shut = (rooms, record) =>
  record.ring
    ? !scouting.clear(rooms, record.ring)
    : Boolean(record.via) && !walkable(rooms[record.via]) && !(owned(record.via) && !rooms[record.via].hostile);

/**
 * @param {Record<string, any>} rooms
 * @param {any} record
 */
const closed = (rooms, record) => !mineable(record) || shut(rooms, record);

// Whether a creep of the home can get to a room of ours and work there.
/**
 * @param {Record<string, any>} rooms
 * @param {string} name
 */
const passable = (rooms, name) => !rooms[name].hostile && !shut(rooms, rooms[name]);

// Whether too many scouts in a row never arrived. Only for a while: the way may have been closed for a reason that
// passes. After that, one more is sent every RECHECK_TICKS. A record from before `scoutAt` gets its try at once.
/** @param {any} record */
const givenUp = (record) => record.scouts >= MAX_SCOUTS && Game.time < record.scoutAt + RECHECK_TICKS;

// Whether the last search found no way through any neighbor to a room behind one.
/** @param {any} record */
const noWay = (record) => Boolean(record.way) && record.way.via === record.via && !record.way.path;

// A room that no scout has reached yet, and one still may. None is sent past a neighbor that is closed, or without a
// way, and the later tries for a room that was given up are not waited for.
/**
 * @param {Record<string, any>} rooms Memory.remote of the home
 * @param {any} record
 */
const unseen = (rooms, record) => !record.ring && !record.seen && !(record.scouts >= MAX_SCOUTS) && !shut(rooms, record) && !noWay(record);

// Steps to the nearest source of a room, once the way to each has been searched. Kept as it was then: new buildings
// change a route a little, and the room must not go back and forth between two homes.
/** @param {any} record */
function reach(record) {
  if (record.reach === undefined && record.sources) {
    const plans = Object.values(record.sources);
    const found = plans.filter((plan) => plan.distance).map((plan) => plan.distance);
    if (found.length > 0 && plans.every((plan) => plan.made)) record.reach = Math.min(...found);
  }
  return record.reach;
}

// Which home of ours mines this room: the one with the shorter route, or the lower name if both are as long. A home that
// doesn't know its way yet, or can't mine abroad, takes nothing. Where a grown home could mine it too, the routes of a
// young one that grows count as `lead` tiles shorter: its spawn is idle. Only while the grown one has rooms behind its
// neighbors to mine instead, or its own spawn would stand idle. A room once given stays until the young home is grown or
// stops growing. A room that is reserved stays with a home that can pay for a reserver, until the other can too (#233).
/**
 * @param {string} home the one that asks, which counts even if it can't mine now
 * @param {string} name
 * @param {number} lead
 * @returns {string | undefined}
 */
function minerOf(home, name, lead) {
  const homes = Object.keys(Memory.remote).filter((other) => {
    const record = Memory.remote[other][name];
    if (!record || reach(record) === undefined) return false;
    return other === home || (owned(other) && open(Game.rooms[other]) && Game.rooms[other].find(FIND_MY_SPAWNS).length > 0);
  });
  // One of the third ring belongs to any home that knows it by itself.
  if (homes.some((other) => !Memory.remote[other][name].ring)) {
    homes.splice(0, homes.length, ...homes.filter((other) => !Memory.remote[other][name].ring));
  }
  if (homes.length < 2) return homes[0];
  // A room we hold stays with a home that can go on reserving it.
  const able = homes.filter(reserves);
  if (able.length > 0 && able.length < homes.length && homes.some((other) => Memory.remote[other][name].reserved > Game.time)) {
    homes.splice(0, homes.length, ...able);
    if (homes.length < 2) return homes[0];
  }
  const grown = (other) => Game.rooms[other].controller.level >= GROWN_LEVEL;
  const led = lead > 0 && homes.some(grown);
  const leads = (other) => {
    if (!led || grown(other) || !growing(Game.rooms[other])) {
      if (lead > 0) delete Memory.remote[other][name].given;
      return false;
    }
    return Boolean(Memory.remote[other][name].given) || homes.some((o) => grown(o) && minesBehind(o, name));
  };
  const young = new Set(homes.filter(leads));
  const steps = (other) => reach(Memory.remote[other][name]) - (young.has(other) ? lead : 0);
  const best = homes.reduce((a, b) => (steps(b) < steps(a) || (steps(b) === steps(a) && b < a) ? b : a));
  if (young.has(best)) Memory.remote[best][name].given = true;
  return best;
}

// Whether a home mines a room behind its neighbors, other than that one. The third ring doesn't count: it is only for spare
// time and CPU.
/**
 * @param {string} home
 * @param {string} name
 */
function minesBehind(home, name) {
  const rooms = (Memory.remote || {})[home] || {};
  return Object.entries(rooms).some(
    ([other, record]) =>
      other !== name && record.via && !record.ring && mineable(record) && !shut(rooms, record) && reach(record) !== undefined && minerOf(home, other, 0) === home,
  );
}

// Whether a home's spawn can pay for a reserver.
/** @param {string} name */
const reserves = (name) => Boolean(Game.rooms[name]) && economy.reachableCapacity(Game.rooms[name]) >= RESERVE_CAPACITY;

// Whether time is short for a home's spawn: it mines a room behind its neighbors, as beside wide maps, where one spawn is
// busy nearly all the time (#195). Only then is a second spawn built (planner.js) and does another than the first order.
// Without such rooms it would cost 15,000 and creeps that bring less than they cost.
/** @param {Room} room */
const shortOfTime = (room) => minesBehind(room.name, '');

// The spawns that may order now: all that are on while time is short, else only the first.
/** @param {Room} room */
function orderingSpawns(room) {
  const spawns = economy.workingSpawns(room);
  return spawns.length < 2 || shortOfTime(room) ? spawns : spawns.slice(0, 1);
}

// Whether another home of ours mines this room.
/**
 * @param {string} home
 * @param {string} name
 */
const ceded = (home, name) => (minerOf(home, name, YOUNG_LEAD) ?? home) !== home;

// Whether this home fights for a room and reserves it. That is the one that mines there, but a young one can afford
// neither at first: until then the home with the shorter route still does it.
/**
 * @param {string} home
 * @param {string} name
 */
function keeps(home, name) {
  const miner = minerOf(home, name, YOUNG_LEAD) ?? home;
  return (reserves(miner) ? miner : minerOf(home, name, 0) ?? home) === home;
}

/** @param {any} record */
function needsScout(record) {
  if (givenUp(record)) return false;
  if (record.hostile) return Game.time > record.hostile + AVOID_TICKS;
  if (!record.seen) return true;
  if (!record.taken) return false;
  if (record.claimed === undefined) return true;
  if (record.claimed) return Game.time > record.seen + RECHECK_TICKS;
  // Nothing renews what a core has left behind, so it ends when it said it would.
  if (invaded(record) && !record.core) return Game.time > record.until;
  // A reservation can't end before the time it had left when it was last seen.
  return Game.time > Math.max(record.seen + RESERVED_RECHECK_TICKS, record.until || 0);
}

/** @param {Room} room */
const open = (room) => room.controller.level >= MIN_LEVEL && room.energyCapacityAvailable >= MIN_CAPACITY;

// The defense of a room of ours, or nothing when it can't be told: then survey() must go on.
/** @param {Room} room */
function defenseOf(room) {
  try {
    return situation.danger(room).defense;
  } catch (error) {
    console.log(`remote: ${error.stack || error}`);
    return undefined;
  }
}

// Whether a room of ours wants a fighter from outside: no tower that shoots, and no fighter of any home is for it yet.
// The record's `taken` and keeps() don't count here: the room is ours, and two grown homes send one between them.
/**
 * @param {string} name
 * @param {any} record the room's, in Memory.remote of a home
 */
function unguarded(name, record) {
  const sent = (c) => c.memory.role === 'fighter' && c.memory.room === name && record.threat && fighter.suits(c, record.threat);
  if (Object.values(Game.creeps).some(sent)) return false;
  const defense = defenseOf(Game.rooms[name]);
  return defense !== undefined && defense !== 'ready';
}

// Whether a fighter may still be ordered for a room: an armed hostile was seen there a short while ago, and we have a way
// to one of its sources.
/** @param {any} record */
const fightable = (record) => Game.time <= record.hostile + FIGHT_TICKS && Object.values(record.sources || {}).some((s) => s.distance);

// Whether anything is ordered behind a home's neighbors: only while there is CPU for it, as those crews walk furthest.
/** @param {boolean} ordering whether the home orders remote creeps at all */
const orderingFar = (ordering) => ordering && affords(FAR_BUCKET);

// The fighter that a young home can't pay for comes from a grown one (#264), for a room only the young one mines. The
// creep belongs to the young home, so it is counted there (`fighters`, suits()) and one grown home sends it, not two.
/**
 * @param {Room} room the grown home
 * @param {Record<string, any>} rooms its Memory.remote
 * @param {{ room: string, body: BodyPartConstant[], ours?: boolean, home?: string }[]} fights added to
 */
function lend(room, rooms, fights) {
  for (const home in Memory.remote) {
    if (home === room.name || !owned(home) || Game.rooms[home].controller.level >= GROWN_LEVEL) continue;
    // What is wrong with the young home's record must not stop the orders of this one.
    try {
      reinforce(room, rooms, Game.rooms[home], fights);
    } catch (error) {
      console.log(`remote: ${error.stack || error}`);
    }
  }
}

/**
 * @param {Room} room
 * @param {Record<string, any>} rooms
 * @param {Room} young
 * @param {{ room: string, body: BodyPartConstant[], home?: string }[]} fights
 */
function reinforce(room, rooms, young, fights) {
  const theirs = roomsOf(young.name);
  for (const name in theirs) {
    const record = theirs[name];
    // First of all, as this costs next to nothing while no raider is about.
    if (!fightable(record)) continue;
    if (record.taken || owned(name) || !keeps(young.name, name)) continue;
    // The fighter walks the settlers' way to the young room (arriving()).
    if (!rooms[young.name]?.controller?.path || !passable(rooms, young.name)) return;
    if (record.via) {
      const from = farStart(young, theirs, Object.values(Game.map.describeExits(young.name) || {}));
      if (!farOpen(young, from, record) || shut(theirs, record) || !orderingFar(open(young) && growing(young))) continue;
    }
    if (fighter.wanted(record, economy.reachableCapacity(young))) continue;
    const body = fighter.wanted(record, economy.reachableCapacity(room));
    const sent = (c) => c.memory.role === 'fighter' && c.memory.home === young.name && c.memory.room === name && fighter.standsIn(c, record, body);
    if (body && !Object.values(Game.creeps).some(sent)) fights.push({ room: name, body, home: young.name });
  }
}

// Remote creeps are ordered only while the colony grows: they would take the energy that rebuilding, defending or the
// first tower needs. But a young room beside a grown one with a tower that shoots keeps ordering while its first tower
// is built: that one protects the crews, and they bring the energy for it (#252). So it keeps its given rooms (minerOf)
// and helps (help) then too. If the situation can't be told, none are ordered, but home creeps still are.
/** @param {Room} room */
function growing(room) {
  try {
    const { name } = situation.assess(room);
    if (name !== 'fortify' || room.controller.level >= GROWN_LEVEL) return name === 'grow';
    return Object.values(Game.rooms).some(
      (r) => r !== room && r.controller?.my && r.controller.level >= GROWN_LEVEL && defenseOf(r) === 'ready',
    );
  } catch {
    return false; // main.js has logged it
  }
}

// The controller level from which the rooms behind the neighbors are mined. Invaders don't count: a room they close for a
// while is still free, and so is one whose reservation their core took, or the answer would change with every raid. Until
// every neighbor has been seen, it is the usual one.
/**
 * @param {Record<string, any>} rooms Memory.remote of the home
 * @param {string[]} near the neighbors of the home
 */
function farLevel(rooms, near) {
  if (!near.every((name) => rooms[name]?.seen)) return FAR_LEVEL;
  const free = freeSources(rooms, near);
  if (free === 0) return NONE_FAR_LEVEL;
  return free < FEW_SOURCES ? POOR_FAR_LEVEL : FAR_LEVEL;
}

// The sources of the neighbors that nobody else holds.
/**
 * @param {Record<string, any>} rooms Memory.remote of the home
 * @param {string[]} near
 */
function freeSources(rooms, near) {
  const offering = near.filter((name) => rooms[name] && (!rooms[name].taken || invaded(rooms[name])));
  return offering.reduce((n, name) => n + Object.keys(rooms[name].sources || {}).length, 0);
}

// The level from which a home mines them now. A young home beside a grown one of ours starts sooner, as that one pays for
// it, but not while the grown one is short of time: then the CPU is short too (#236). Nor in a crowded colony, where the
// bucket fell far with it (#222).
/**
 * @param {Room} room the home
 * @param {Record<string, any>} rooms Memory.remote of the home
 * @param {string[]} near
 */
function farStart(room, rooms, near) {
  const from = farLevel(rooms, near);
  if (room.controller.level >= GROWN_LEVEL || from <= YOUNG_FAR_LEVEL || crowded()) return from;
  const helped = Object.values(Game.rooms).some(
    (r) => r.controller?.my && r.controller.level >= GROWN_LEVEL && r.find(FIND_MY_SPAWNS).length > 0 && !shortOfTime(r),
  );
  return helped ? YOUNG_FAR_LEVEL : from;
}

// Whether a room behind a neighbor is mined, `from` being what farStart() gives. One with a known source stays so: a
// reservation next door that lapses raises that level again, and would leave the room and its creeps behind.
/**
 * @param {Room} room the home
 * @param {number} from
 * @param {any} record
 */
function farOpen(room, from, record) {
  return room.controller.level >= from || Object.keys(record.sources || {}).length > 0;
}

// Whether the neighbors are known to offer little. A room without exits has none to judge by.
/** @param {string} home */
function poorNeighbors(home) {
  const near = Object.values(Game.map.describeExits(home) || {});
  return near.length > 0 && farLevel(roomsOf(home), near) < FAR_LEVEL;
}

// Whether the extensions should come first, only while safe mode lasts. At level 2 they do once the neighbors are known
// to offer FEW_SOURCES or more: that income makes a bigger spawn pay more than containers. With less they lost 3% on the
// poor maps (#134). From level 3 on the tower waits only for the extensions a reserver needs, while a neighbor we mine is
// free to be reserved by anybody: whoever does it first keeps it. The way to a controller is not searched below
// RESERVE_CAPACITY, so a known way to a source tells that the room is mined.
/** @param {Room} room */
function racing(room) {
  if (raceTick !== Game.time) {
    raceTick = Game.time;
    races = {};
  }
  return races[room.name] ?? (races[room.name] = race(room));
}

/** @param {Room} room */
function race(room) {
  const { controller } = room;
  if (!controller || controller.level < 2 || economy.reachableCapacity(room) >= RESERVE_CAPACITY) return false;
  if (!(controller.safeMode > RACE_SAFE)) return false;
  if (controller.level === 2) {
    const near = Object.values(roomsOf(room.name)).filter((record) => !record.via && mineable(record));
    return near.flatMap((record) => Object.values(record.sources || {})).filter((source) => source.distance).length >= FEW_SOURCES;
  }
  return Object.entries(roomsOf(room.name)).some(
    ([name, record]) =>
      !record.via &&
      mineable(record) &&
      !(record.reserved > Game.time) &&
      Boolean(record.controller) &&
      Object.values(record.sources || {}).some((source) => source.distance) &&
      !ceded(room.name, name),
  );
}

// Keeps the records of the remote rooms up to date. Searches at most one route per tick, in all rooms together.
/** @param {Room} room */
function run(room) {
  if (!open(room)) return;
  const rooms = roomsOf(room.name);
  const near = Object.values(Game.map.describeExits(room.name) || {});
  for (const name of near) rooms[name] = rooms[name] || { scouts: 0 };
  const listFrom = farStart(room, rooms, near);
  for (const via of near) {
    if (!rooms[via].seen) continue;
    for (const name of Object.values(Game.map.describeExits(via) || {})) {
      if (name === room.name || near.includes(name)) continue;
      if (!rooms[name] && room.controller.level < listFrom) continue;
      if (rooms[name]?.ring) continue; // until its creeps are gone
      const record = (rooms[name] = rooms[name] || { scouts: 0, via });
      if (!farOpen(room, listFrom, record)) continue;
      // Another neighbor borders it too: the way goes there once an owner has closed the one it had.
      if (record.via && record.via !== via && lost(record.via, rooms[record.via]) && !lost(via, rooms[via])) reroute(record, via);
    }
  }
  ring.list(room.name, rooms, rings());
  const losses = totals.losses();
  for (const name in rooms) {
    if (Game.rooms[name]) {
      look(Game.rooms[name], rooms[name]);
      scouting.mark(Game.rooms[name], rooms[name], wayOf(rooms[name]).pop() || room.name);
    } else if (losses.some((loss) => loss.stood === name)) vanished(rooms[name]);
  }
  // A reserver that died on its way, in a room that is closed for it, is no try of the room it was for.
  for (const { stood, home, room: target, role } of losses) {
    if (role !== 'reserver' || home !== room.name || target === stood || !rooms[stood]?.hostile) continue;
    if (rooms[target]?.reservers > 0) rooms[target].reservers--;
  }
  // The planner has its own heavy tick.
  if (lastSearch === Game.time || Game.time % 50 === 0) return;
  // The ways of the scouts come first: none is ordered without one.
  if (room.find(FIND_MY_SPAWNS).length > 0) {
    const from = farStart(room, rooms, near); // what was just looked at may have changed it
    for (const name in rooms) {
      if (!farOpen(room, from, rooms[name]) || !wantsWay(room.name, rooms, name)) continue;
      lastSearch = Game.time;
      return findWay(room, rooms, name);
    }
  }
  for (const name in rooms) {
    const old = (plan) => !plan.made || Game.time >= plan.made + (rooms[name].ring ? RING_ROUTE_AGE : ROUTE_AGE);
    // The scout of a room of the third ring walks the way to its controller.
    const unknown = rooms[name].ring && !rooms[name].seen && !shut(rooms, rooms[name]);
    if ((unknown || stranded(rooms, name)) && old(rooms[name].controller)) {
      const spawn = economy.mainSpawn(room);
      if (!spawn) continue;
      lastSearch = Game.time;
      return search(room, name, rooms[name].controller, spawn.pos, wayOf(rooms[name]));
    }
    if (closed(rooms, rooms[name])) continue;
    const { sources, controller } = rooms[name];
    const way = wayOf(rooms[name]);
    const source = Object.values(sources).find(old);
    if (source) {
      lastSearch = Game.time;
      return search(room, name, source, economy.dropSpot(room), way);
    }
    const spawn = economy.reachableCapacity(room) >= RESERVE_CAPACITY && controller && old(controller) && economy.mainSpawn(room);
    if (spawn) {
      lastSearch = Game.time;
      return search(room, name, controller, spawn.pos, way, 1, scouting.walled(rooms[name]));
    }
  }
}

// The rooms between home and a room.
/** @param {any} record @returns {string[]} */
const wayOf = (record) => (record.ring ? record.ring.slice(1, -1) : record.via ? [record.via] : []);

// A room of ours that lost its spawn, and no way to its controller is known here: it was the home that claimed this one,
// so none was ever searched. Its settlers need one (settle.js).
/**
 * @param {Record<string, any>} rooms
 * @param {string} name
 */
function stranded(rooms, name) {
  const { controller } = rooms[name];
  if (!controller || controller.distance || !owned(name) || !passable(rooms, name)) return false;
  return Game.rooms[name].find(FIND_MY_SPAWNS).length === 0;
}

// Whether to search the way of a scout: for a room behind a neighbor that needs one. An old way is searched again, but
// not while a scout walks it, and no way at all only after RECHECK_TICKS.
/**
 * @param {string} home
 * @param {Record<string, any>} rooms
 * @param {string} name
 */
function wantsWay(home, rooms, name) {
  const record = rooms[name];
  if (!record.via || record.ring || shut(rooms, record) || !needsScout(record)) return false;
  const { way } = record;
  if (!way || way.via !== record.via) return true;
  if (Game.time < way.made + (way.path ? ROUTE_AGE : RECHECK_TICKS)) return false;
  const walked = (c) => c.memory.role === 'scout' && c.memory.home === home && c.memory.room === name;
  return !way.path || !Object.values(Game.creeps).some(walked);
}

// The way from the spawn into a room behind a neighbor, for its scout. The game knows the terrain of rooms we can't see.
// If there is none through that neighbor, the next search tries another one that borders the room.
/**
 * @param {Room} home
 * @param {Record<string, any>} rooms
 * @param {string} name
 */
function findWay(home, rooms, name) {
  const record = rooms[name];
  // Nothing was found the last time, a while ago: every neighbor gets a new try.
  if (noWay(record)) delete record.failed;
  record.way = { x: 25, y: 25, via: record.via };
  search(home, name, record.way, economy.mainSpawn(home).pos, [record.via], 24);
  if (record.way.path) {
    delete record.failed;
    return;
  }
  // Remembered, or two neighbors without a way would take turns, with a search on every tick.
  record.failed = [...(record.failed || []), record.via];
  const exits = (room) => Object.values(Game.map.describeExits(room) || {});
  const other = exits(home.name).find(
    (via) => !record.failed.includes(via) && rooms[via]?.seen && !lost(via, rooms[via]) && exits(via).includes(name),
  );
  if (!other) return;
  // The lost scouts still count, or two neighbors that players walled off would take turns for good: a way is found
  // through the one nobody is in, and none of the scouts arrives.
  const { scouts } = record;
  reroute(record, other);
  record.scouts = scouts;
}

// The old routes cross the old neighbor, so they are searched again.
/**
 * @param {any} record
 * @param {string} via
 */
function reroute(record, via) {
  record.via = via;
  record.scouts = 0;
  delete record.reach;
  for (const plan of [...Object.values(record.sources || {}), record.controller || {}]) {
    delete plan.made;
    delete plan.path;
    delete plan.distance;
  }
}

// A player's raider may kill our only creep in a room with one blow: then the room is dark before the hit can be seen.
// So a creep gone there closes a room that was open with such a creep in it (#281). A lone one is marked as having hurt
// us. Of two nobody can tell which it was, so neither is, and any armed one closes the room for a creep's life.
/** @param {any} record of a room we can't see, where a creep of ours was just lost */
function vanished(record) {
  const { threat } = record;
  if (!threat || record.hostile || record.seen !== Game.time - 1) return;
  record.hostile = Game.time;
  if (record.armed !== 1) record.wary = Game.time + CREEP_LIFE_TIME;
  else {
    threat.hurt = true;
    record.hurtBy = { ...record.hurtBy, [threat.id]: Game.time + CREEP_LIFE_TIME };
  }
}

// Writes down what can be seen in a remote room.
/**
 * @param {Room} room
 * @param {any} record
 */
function look(room, record) {
  const { controller } = room;
  record.seen = Game.time;
  record.scouts = 0;
  // Behind a neighbor a room without a controller is a highway or has source keepers, who are armed and never leave:
  // nothing is mined, fought or scouted there again.
  if (record.via && !controller) {
    record.sources = {};
    return;
  }
  const safe = attacker.look(room, record);
  // The engine leaves a reservation that has run out in place until it processes the room again. A core renews its own.
  const held = controller && controller.reservation;
  const foreign = held && (record.core || !(held.ticksToEnd <= 1)) && !isMe(held.username) ? held : null;
  record.taken = Boolean(controller && (controller.owner || foreign));
  if (foreign) record.until = Game.time + foreign.ticksToEnd;
  else delete record.until;
  record.claimed = Boolean(controller && controller.owner);
  if (safe && foreign && foreign.username === INVADER) record.invaded = true;
  else delete record.invaded;
  // Unarmed creeps of other players pass through all the time and hurt nobody. But one with CLAIM is after the room.
  const hostiles = room.find(FIND_HOSTILE_CREEPS);
  const claims = (c) => c.owner.username !== INVADER && c.getActiveBodyparts(CLAIM);
  if ((foreign && !controller.owner && foreign.username !== INVADER) || hostiles.some(claims)) record.rival = Game.time;
  const threats = hostiles.filter((c) => fighter.threatens(c, record));
  if (record.wary <= Game.time) delete record.wary;
  if (threats.length > 0) {
    const before = record.threat;
    record.threat = fighter.assess(room, hostiles, record);
    record.armed = threats.length; // `threat` doesn't say how many there are
    // A player's creeps that have hurt nobody don't close a neighbor: our creeps work on, and the first hit brings a
    // fighter (#262). Not a room of ours, nor one behind a neighbor, a crowd, or an invader beside them.
    const quiet = !record.via && !controller?.my && !record.wary && record.threat && !threats.some((c) => fighter.foe(c, record));
    if (quiet) delete record.hostile;
    else record.hostile = Game.time;
    // The first of a pair is dead. The other one takes another kind of fighter. A pair of the game's small invaders has
    // one count for both (#373).
    if (before && before.melee && record.threat && !record.threat.melee && !record.threat.shooter?.pair) delete record.fighters;
  } else if (record.hostile || record.threat !== undefined) {
    delete record.threat;
    delete record.armed;
    delete record.fighters;
    record.reservers = 0; // those lost to what is gone now are no reason to wait (#281)
    // With a fighter there the room is safe at once.
    const guarded = record.hostile && room.find(FIND_MY_CREEPS).some((c) => c.memory.role === 'fighter');
    if (guarded || Game.time > record.hostile + AVOID_TICKS) delete record.hostile;
  }
  // The last tick of our reservation. Nobody may be there to see it end.
  const reservation = controller && controller.reservation;
  if (reservation && isMe(reservation.username)) {
    record.reserved = Game.time + reservation.ticksToEnd;
    record.reservers = 0;
  } else if (record.reserved > Game.time) record.reserved = Game.time;
  if (controller && !record.controller) record.controller = { x: controller.pos.x, y: controller.pos.y };
  if (controller) lookAround(room, record);
  if (record.sources) return;
  record.sources = {};
  for (const { id, pos } of room.find(FIND_SOURCES)) record.sources[id] = { x: pos.x, y: pos.y };
}

// Without a spawn a creep tells who we are, or our own reserved rooms would count as taken after the spawn is lost.
const isMe = (username) => {
  const mine = Object.values(Game.spawns)[0] || Object.values(Game.creeps)[0];
  return Boolean(mine) && mine.owner.username === username;
};

// The way from the drop spot to a source, or from the spawn to a controller. In Memory it is one string of 4 digits per
// tile for each room it crosses.
/**
 * @param {Room} room
 * @param {string} target
 * @param {any} plan
 * @param {RoomPosition} from
 * @param {string[]} [via] the rooms the way may cross
 * @param {number} [range] how close to the target it has to end
 * @param {boolean} [through] whether the way may go through walls in the target's room
 */
function search(room, target, plan, from, via = [], range = 1, through = false) {
  plan.made = Game.time;
  const goal = { pos: new RoomPosition(plan.x, plan.y, target), range };
  const { path, cost, incomplete } = PathFinder.search(from, goal, {
    plainCost: 1,
    swampCost: 5,
    maxOps: 6000 * (1 + via.length),
    roomCallback: (name) =>
      name === room.name || name === target || via.includes(name) ? costs(room, name, name === target ? goal.pos : undefined, through && name === target) : false,
  });
  if (incomplete || path.length === 0) return;
  // Empty CARRY parts weigh nothing: only the way back is slower in swamps, and there the cost is the time it takes.
  plan.distance = Math.ceil((path.length + cost) / 2);
  plan.path = [];
  for (const { roomName, x, y } of path) {
    let part = plan.path[plan.path.length - 1];
    if (!part || part[0] !== roomName) plan.path.push((part = [roomName, '']));
    part[1] += String(x).padStart(2, '0') + String(y).padStart(2, '0');
  }
}

// Keeps routes off buildings and away from the tiles where miners and upgraders stand. The container at the source a route
// leads to is open in a room that isn't ours: its miner stands on it. Those of other sources stay blocked.
/**
 * @param {Room} home
 * @param {string} name
 * @param {RoomPosition} [goal] where the route ends, if in this room
 * @param {boolean} [through] whether walls cost what it takes to open them
 */
function costs(home, name, goal, through) {
  const matrix = new PathFinder.CostMatrix();
  const room = Game.rooms[name];
  if (!room) return matrix;
  if (through) return scouting.weigh(matrix, room);
  const beside = (pos) => Math.max(Math.abs(pos.x - goal.x), Math.abs(pos.y - goal.y)) <= 1;
  let source;
  const own = (pos) => {
    if (!goal || owned(name) || !beside(pos)) return false;
    source = source ?? room.find(FIND_SOURCES).some((s) => s.pos.x === goal.x && s.pos.y === goal.y);
    return source;
  };
  const close = ({ pos, structureType }, shut) => {
    if (shut || (structureType === STRUCTURE_CONTAINER && !own(pos))) matrix.set(pos.x, pos.y, 255);
  };
  for (const structure of room.find(FIND_STRUCTURES)) close(structure, scouting.blocks(structure));
  // The site of a rampart closes nothing.
  for (const site of room.find(FIND_CONSTRUCTION_SITES)) close(site, site.structureType !== STRUCTURE_RAMPART && scouting.blocks(site));
  if (room === home) for (const { x, y } of economy.dropRing(room).places) matrix.set(x, y, 255);
  return matrix;
}

/**
 * @param {Creep} creep
 * @param {BodyPartConstant} type
 */
const parts = (creep, type) => creep.body.filter((p) => p.type === type).length;

// Whether a creep can't do its work any more: damage destroys parts from the front of the body, and they stay destroyed
// until something heals the creep. Without a working `MOVE` it only matters away from its work. At home the tower heals.
/**
 * @param {Creep} creep
 * @param {any} record Memory.remote of its room
 */
function useless(creep, record) {
  const { role, home, room, source } = creep.memory;
  if (role !== 'remoteMiner' && role !== 'remoteHauler' && role !== 'reserver') return false;
  if (creep.spawning || creep.room.name === home) return false;
  if (role === 'remoteMiner' && !creep.getActiveBodyparts(WORK)) return true;
  if (role === 'reserver' && !creep.getActiveBodyparts(CLAIM)) return true;
  if (creep.getActiveBodyparts(MOVE)) return false;
  const at = role === 'reserver' ? record.controller : role === 'remoteMiner' && record.sources[source];
  return !at || !creep.pos.isNearTo(new RoomPosition(at.x, at.y, room));
}

// The remote work that is planned, and the creeps it has. Creeps abroad are not in room.find, so Game.creeps it is.
/** @param {Room} room */
function survey(room) {
  const rooms = roomsOf(room.name);
  const creeps = Object.values(Game.creeps).filter((c) => c.memory.home === room.name);
  const farFrom = farStart(room, rooms, Object.values(Game.map.describeExits(room.name) || {}));
  /** @type {{ id: Id<Source>, room: string, distance: number, rate: number, miners: number, carry: number, income: number, due: boolean, boxed?: boolean }[]} */
  const sources = [];
  /** @type {string[]} */
  const scout = [];
  /** @type {{ room: string, distance: number, lapsesIn: number, active: boolean, given: boolean, held: boolean, starting: boolean, waiting: number, allowed: boolean, lapsed: boolean }[]} */
  const reservations = [];
  /** @type {{ room: string, body: BodyPartConstant[], ours?: boolean, home?: string }[]} */
  const fights = [];
  /** @type {{ room: string, body: BodyPartConstant[] }[]} */
  const cores = [];
  /** @type {string[]} */
  const retake = [];
  /** @type {Set<string>} */
  const far = new Set();
  /** @type {Set<string>} */
  const third = new Set();
  for (const name in rooms) {
    const record = rooms[name];
    if (record.ring) {
      if (shut(rooms, record)) continue;
      third.add(name);
    } else if (record.via) {
      if (!farOpen(room, farFrom, record) || shut(rooms, record)) continue;
      far.add(name);
    }
    // The other home's room is only looked at again after hostiles, as the way to others may cross it.
    const theirs = ceded(room.name, name);
    const kept = keeps(room.name, name);
    // Only what was seen a short while ago, in a room we have a way to, and one fighter at a time in all rooms. A grown
    // home also sends one into a room of ours without a tower that shoots (#252).
    const ours = owned(name);
    if (
      (ours ? room.controller.level >= GROWN_LEVEL : kept && !record.taken) &&
      fightable(record) &&
      (!ours || unguarded(name, record))
    ) {
      const body = fighter.wanted(record, economy.reachableCapacity(room));
      const sent = body && creeps.some((c) => c.memory.role === 'fighter' && fighter.standsIn(c, record, body));
      if (body && !sent) fights.push({ room: name, body, ...(ours && { ours }) });
    }
    if (kept && !record.ring && Object.values(record.sources || {}).some((s) => s.distance)) {
      const body = attacker.wanted(rooms, name, creeps, economy.reachableCapacity(room));
      if (body) cores.push({ room: name, body });
      if (retakes(room, name, record, creeps)) retake.push(name);
    }
    const way = record.ring ? Boolean(record.controller.path) : !record.via || Boolean(record.way?.via === record.via && record.way.path);
    if (way && needsScout(record) && !creeps.some((c) => c.memory.role === 'scout' && c.memory.room === name)) scout.push(name);
    if ((theirs && !kept) || !mineable(record)) continue;
    // One that is about to end itself is as good as gone: its successor is ordered at once.
    const able = creeps.filter((c) => c.memory.room === name && !useless(c, record));
    const reservers = able.filter((c) => c.memory.role === 'reserver');
    const active =
      economy.reachableCapacity(room) >= RESERVE_CAPACITY &&
      record.reserved + (reservers.length > 0 ? RESERVE_GRACE : 0) > Game.time;
    const rate = active ? RESERVED_PER_TICK : ENERGY_PER_TICK;
    for (const [id, { distance }] of theirs ? [] : Object.entries(record.sources)) {
      if (!distance) continue;
      const mine = able.filter((c) => c.memory.source === id);
      const miners = mine.filter((c) => c.memory.role === 'remoteMiner');
      const carry = mine.filter((c) => c.memory.role === 'remoteHauler').reduce((n, c) => n + parts(c, CARRY), 0);
      const mined = Math.min(rate, HARVEST_POWER * miners.reduce((n, c) => n + parts(c, WORK), 0));
      // As at home, a miner due for replacement doesn't count. Nor does one too small for the source. 1 energy per
      // tick short is not too small: that is the small miner at an unreserved source.
      const staffed = miners.filter(
        (c) => !(c.ticksToLive <= replaceAhead(distance, c.body.length, slack())) && HARVEST_POWER * parts(c, WORK) >= rate - 1,
      ).length;
      sources.push({
        id: /** @type {Id<Source>} */ (id),
        room: name,
        distance,
        rate,
        miners: staffed,
        // Its crew is at work and lacks a miner: one is due, or has just died. A source that never had a crew is not.
        due: staffed === 0 && (miners.length > 0 || carry > 0),
        carry,
        income: Math.min(mined, (rate * carry) / economy.carryNeeded(distance, rate)),
        // Only a room we see: without a creep there, the miner is ordered first anyway.
        ...(boxed(name, /** @type {Id<Source>} */ (id)) && { boxed: true }),
      });
    }
    const { controller } = record;
    if (!kept || !controller || !controller.distance) continue;
    reservations.push({
      room: name,
      distance: controller.distance,
      // Every CLAIM adds a tick per tick, and one passes. So this holds whether a reserver is there or still walking.
      lapsesIn:
        Math.max(0, (record.reserved || 0) - Game.time) +
        reservers.reduce((n, c) => n + parts(c, CLAIM) * (c.ticksToLive || CREEP_CLAIM_LIFE_TIME), 0),
      active,
      given: theirs,
      held: full(room, name, record, reservers),
      starting: reservers.length > 0 && !active,
      // Alive, or ordered since the reservation was last seen.
      waiting: Math.max(reservers.length, record.reservers || 0),
      // Beside a core one CLAIM can't even hold the level.
      allowed: !record.core && reservable(record),
      // Ended a short while ago, with no reserver alive and miners still there: another home's, where the room is given.
      lapsed:
        !active &&
        reservers.length === 0 &&
        record.reserved + LAPSED_TICKS > Game.time &&
        Object.values(Game.creeps).some((c) => c.memory.role === 'remoteMiner' && c.memory.room === name),
    });
  }
  const ordering = open(room) && growing(room);
  // After its own fights, so those come first.
  if (ordering && room.controller.level >= GROWN_LEVEL) lend(room, rooms, fights);
  return {
    // For good, and for the whole home: a rival in one neighbor walks to the next.
    rival: Object.values(rooms).some((r) => r.rival),
    open: ordering,
    grown: room.controller.level >= GROWN_LEVEL,
    // Whether to order for the rooms behind the neighbors. Creeps that are there already work on until they die.
    further: far.size > 0 && orderingFar(ordering),
    scout,
    fights,
    cores,
    retake,
    sources: sources.sort((a, b) => a.distance - b.distance),
    reservations,
    far,
    third,
    // Whether to order for the third ring at all, once nothing else is wanted (nextRing).
    rings: ordering && rings(),
  };
}

// Whether to send a reserver into a room at all: not to a controller behind walls, not after too many that never arrived,
// and not if it doesn't pay.
/** @param {any} record */
const reservable = (record) =>
  !scouting.walled(record) &&
  !(record.reservers >= MAX_RESERVERS && Game.time < record.reserverAt + RECHECK_TICKS) &&
  gain(Object.values(record.sources), record.controller.distance) >= MIN_GAIN;

// Whether to order the reserver that takes down what is left of the invaders' reservation, and then holds the room for us.
// It should arrive when the core falls.
/**
 * @param {Room} room the home
 * @param {string} name
 * @param {any} record
 * @param {Creep[]} creeps those of the home
 */
function retakes(room, name, record, creeps) {
  if (!invaded(record) || record.hostile || economy.reachableCapacity(room) < RESERVE_CAPACITY || !record.controller?.distance) return false;
  if (creeps.some((c) => c.memory.role === 'reserver' && c.memory.room === name) || !reservable(record)) return false;
  return attacker.ticksLeft(name, record, creeps) <= 3 * RESERVER_BODY.length + record.controller.distance;
}

// Whether as many reservers as there are places will still live when one ordered now would arrive. One room plays
// without: it stays as it was.
/**
 * @param {Room} room the home
 * @param {string} name
 * @param {any} record
 * @param {Creep[]} reservers
 */
function full(room, name, record, reservers) {
  if (!spread() || reservers.length === 0) return false;
  const body = economy.reachableCapacity(room) >= BIG_RESERVER_CAPACITY ? BIG_RESERVER_BODY : RESERVER_BODY;
  const arrives = 3 * body.length + record.controller.distance + EARLY_TICKS;
  const staying = reservers.filter((c) => (c.ticksToLive || CREEP_CLAIM_LIFE_TIME) > arrives).length;
  return staying >= places(name, record);
}

// What reserving a room brings per tick, after paying for the reserver, the bigger miners and the additional haulers.
/**
 * @param {{ distance?: number }[]} sources
 * @param {number} toController
 */
function gain(sources, toController) {
  let total = -cost(RESERVER_BODY) / Math.max(1, CREEP_CLAIM_LIFE_TIME - toController);
  for (const { distance } of sources) {
    if (distance) total += left(distance, RESERVED_PER_TICK) - left(distance, ENERGY_PER_TICK);
  }
  return total;
}

/** @param {BodyPartConstant[]} body */
const cost = (body) => body.reduce((n, part) => n + BODYPART_COST[part], 0);

// What a source leaves of its energy per tick after paying for its miner and its haulers.
/** @param {number} distance @param {number} rate */
function left(distance, rate) {
  const haulers = economy.carryNeeded(distance, rate) * cost([CARRY, MOVE]);
  const miner = cost(rate > ENERGY_PER_TICK ? RESERVED_MINER_BODY : MINER_BODY);
  return rate - haulers / CREEP_LIFE_TIME - miner / Math.max(1, CREEP_LIFE_TIME - MINER_TICKS_PER_TILE * distance);
}

// Ticks before a remote miner dies at which the next one is ordered, so it arrives in time.
/**
 * @param {number} distance
 * @param {number} size
 * @param {number} [slack] ticks sooner, for traffic and a busy spawn
 */
// `slack` is at most MAX_SLACK, and never so much that a miner counts as due in the first half of its life: one that is
// due is missing, and would be ordered without end.
const replaceAhead = (distance, size = MINER_BODY.length, slack = 0) => {
  const ahead = 3 * size + MINER_TICKS_PER_TILE * distance;
  return ahead + Math.max(0, Math.min(slack, MAX_SLACK, CREEP_LIFE_TIME / 2 - ahead));
};

// One room plays without.
const slack = () => (spread() ? SLACK : 0);

// Whether a reservation of ours that somebody uses would have fewer than `margin` ticks left when a reserver ordered now
// arrives.
/**
 * @param {ReturnType<typeof survey>} remote
 * @param {ReturnType<typeof survey>['reservations'][number]} reservation
 * @param {BodyPartConstant[]} body the reserver's
 * @param {number} margin
 */
function runsOut(remote, { room, distance, lapsesIn, active, allowed, given, held }, body, margin) {
  if (held || !active || !allowed || lapsesIn > 3 * body.length + distance + margin) return false;
  const mined = (s) => s.income > 0 || (spread() && s.miners > 0); // with one room a new miner's hauler goes first
  return given || remote.sources.some((s) => s.room === room && mined(s));
}

// The reserver for a reservation that is about to run out. That costs more than a late miner, so it comes first, if anyone
// mines there, also while CPU is short. With several rooms one that lapsed counts as well. A room given to a young home is held for it until it can do that itself. With several rooms of ours the
// home's upgraders and builders wait for it too (spawning.js).
/**
 * @param {ReturnType<typeof survey>} remote
 * @param {number} capacity
 * @returns {{ role: string, body: BodyPartConstant[], room: string } | null}
 */
function renewal(remote, capacity) {
  if (!remote.open) return null;
  const body = capacity >= BIG_RESERVER_CAPACITY ? BIG_RESERVER_BODY : RESERVER_BODY;
  const due = remote.reservations.find((r) => runsOut(remote, r, body, RESERVE_MARGIN));
  // Then a room that has lapsed: as a new one it would wait for the crews of its sources and for every other room that is
  // starting. Not for a home that can't pay for a reserver: its upgraders would wait for ever (#304).
  const lapsed = (r) => r.lapsed && r.allowed && !remote.third?.has(r.room) && (remote.further || !remote.far.has(r.room));
  const next = due || (spread() && capacity >= RESERVE_CAPACITY && remote.reservations.find(lapsed));
  return next ? { role: 'reserver', room: next.room, body } : null;
}

// What to order when the home room wants nothing. The rooms behind the neighbors take their turn by distance, like any
// other. A neighbor's first reserver comes as soon as its own sources are staffed: waiting until every source was, a busy
// spawn never sent one (#196).
/**
 * @param {ReturnType<typeof survey>} remote
 * @param {number} capacity
 * @returns {{ role: string, body: BodyPartConstant[], room: string, source?: Id<Source>, home?: string } | null}
 */
function nextCreep(remote, capacity) {
  if (!remote.open) return null;
  const wanted = ({ room }) => !remote.third?.has(room) && (remote.further || !remote.far.has(room));
  const scout = remote.scout.filter((room) => wanted({ room }));
  // A room of ours is fought for also behind a neighbor while nothing else is ordered that far.
  const fights = remote.fights.filter((f) => f.ours || f.home || wanted(f));
  const sources = remote.sources.filter(wanted);
  const reservations = remote.reservations.filter(wanted);
  if (scout.length > 0) return { role: 'scout', room: scout[0], body: [MOVE] };
  if (fights.length > 0) return { role: 'fighter', ...fights[0] };
  const cores = remote.cores.filter(wanted);
  if (cores.length > 0) return { role: 'attacker', ...cores[0] };
  const reserver = capacity >= BIG_RESERVER_CAPACITY ? BIG_RESERVER_BODY : RESERVER_BODY;
  const retake = remote.retake.find((room) => wanted({ room }));
  if (retake) return { role: 'reserver', room: retake, body: reserver };
  const renewed = renewal(remote, capacity);
  if (renewed) return renewed;
  // With a rival about, the reservation that runs out first is built up, also before a missing miner: that lost less in
  // the lab than a room did.
  const thin =
    remote.rival &&
    capacity >= RESERVE_CAPACITY &&
    reservations
      .filter(
        (r) =>
          r.active &&
          !r.held &&
          r.allowed &&
          r.waiting < RIVAL_WAITING &&
          r.lapsesIn <= 3 * reserver.length + r.distance + RIVAL_MARGIN &&
          (r.given || sources.some((s) => s.room === r.room && s.income > 0)),
      )
      .sort((a, b) => a.lapsesIn - b.lapsesIn)[0];
  if (thin) return { role: 'reserver', room: thin.room, body: reserver };
  const spare = spread();
  // A grown home that mines behind its neighbors has a busy spawn: its miners get little or no spare CARRY.
  const limited = remote.grown && sources.some((s) => remote.far.has(s.room));
  // One more room at a time, because its bigger creeps have to be paid for before they pay back.
  const starts = capacity >= RESERVE_CAPACITY && !reservations.some((r) => r.starting);
  const startable = starts ? reservations.filter((r) => !r.active && r.allowed) : [];
  // Built up in the same place as a first reserver is ordered, so no crew of the room itself waits for it.
  const thinning = spare ? reservations.filter((r) => runsOut(remote, r, reserver, EARLY_MARGIN)) : [];
  const wanting = [...startable, ...thinning];
  const miner = ({ id, room, rate }) => {
    const small = capacity < 400 ? SMALL_MINER_BODY : MINER_BODY;
    const big = spare && capacity >= BIG_MINER_CAPACITY;
    const reserved = big ? BIG_MINER_BODY : RESERVED_MINER_BODY;
    const fast = rate > ENERGY_PER_TICK;
    const most = !limited ? HOLD : spare && fast ? BUSY_HOLD : 0;
    return { role: 'remoteMiner', room, source: id, body: holding(fast ? reserved : small, capacity, most) };
  };
  // With several rooms the first reserver of a neighbor we mine goes before every missing miner and hauler: a rival takes
  // the room while it waits (#322).
  const early = spare && startable.find((r) => !remote.far.has(r.room) && sources.some((s) => s.room === r.room && s.income > 0));
  if (early) return { role: 'reserver', room: early.room, body: reserver };
  // With several rooms a miner that is due goes before the haulers of nearer sources.
  const due = spare && sources.find((s) => s.due);
  if (due) return miner(due);
  for (const source of sources) {
    const { id, room, distance, rate, miners, carry, boxed } = source;
    if (miners === 0) return miner(source);
    const body = haulerFor(capacity, distance, rate, carry, spare, boxed);
    if (body) return { role: 'remoteHauler', room, source: id, body };
    // A neighbor is reserved once its own sources are staffed, before the crews further away: a reserver costs less spawn
    // time per energy than another source does.
    if (!remote.far.has(room) && sources.filter((s) => s.room === room).pop().id === id && wanting.some((r) => r.room === room)) {
      return { role: 'reserver', room, body: reserver };
    }
  }
  // Everything is staffed: the rooms behind the neighbors, where nobody races us, and then those of a young home.
  for (const { room } of sources) {
    if (wanting.some((r) => r.room === room)) return { role: 'reserver', room, body: reserver };
  }
  const given = wanting.find((r) => r.given);
  return given ? { role: 'reserver', room: given.room, body: reserver } : null;
}

// Whether the third ring is mined: only with several rooms of ours, all of them grown, and not more than the CPU can feed. With
// one room home still has better things to pay for, a young one has most of its crews yet to order, so the full bucket says
// nothing, and with three no CPU is left. Nor while one more room may be claimed: a crew ordered then would hardly have paid for
// itself when that room comes. If none has come after CLAIM_TICKS, there is probably none to claim. One that the area forbids
// (barred) is none.
function rings() {
  const ours = Object.values(Game.rooms).filter((room) => owned(room.name));
  const claims = Game.gcl?.level > ours.length && !barred() && !(Game.time >= Memory.settle?.since + CLAIM_TICKS);
  return ours.length > 1 && !crowded() && !claims && ours.every((room) => room.controller.level >= GROWN_LEVEL);
}

// What to order for the third ring: spawning.js asks last, so nothing else ever waits for it. The source that leaves most
// per creep comes first, and each gets its whole crew before the next one starts. Its room is reserved right after the
// first. A new crew starts only while CPU is spent on purpose, one that is there is kept as long as the bucket stays full.
/**
 * @param {ReturnType<typeof survey>} remote
 * @param {number} capacity
 * @returns {{ role: string, body: BodyPartConstant[], room: string, source?: Id<Source> } | null}
 */
function nextRing(remote, capacity) {
  if (!remote.rings || remote.third.size === 0) return null;
  const inside = ({ room }) => remote.third.has(room);
  const keeps = () => situation.sustains(RING_BUCKET) || situation.spends();
  const fight = remote.fights.find(inside);
  if (fight) return keeps() ? { role: 'fighter', ...fight } : null;
  const scout = remote.scout.find((room) => inside({ room }));
  if (scout) return situation.spends() ? { role: 'scout', room: scout, body: [MOVE] } : null;
  const reservations = remote.reservations.filter(inside);
  const reserver = capacity >= BIG_RESERVER_CAPACITY ? BIG_RESERVER_BODY : RESERVER_BODY;
  const all = remote.sources.filter(inside);
  // Per tick, and per creep that it takes at a time.
  const worth = ({ room, distance }) => {
    const reservation = capacity >= RESERVE_CAPACITY && reservations.find((r) => r.room === room && r.allowed);
    const rate = reservation ? RESERVED_PER_TICK : ENERGY_PER_TICK;
    const share = reservation ? 1 / all.filter((s) => s.room === room).length : 0;
    const life = CREEP_CLAIM_LIFE_TIME - (reservation ? reservation.distance : 0);
    const net = left(distance, rate) - (share * cost(RESERVER_BODY)) / Math.max(1, life);
    const haulers = Math.ceil(economy.carryNeeded(distance, rate) / Math.max(1, Math.min(25, Math.floor(capacity / cost([CARRY, MOVE])))));
    return { net, each: net / (1 + haulers + share) };
  };
  const started = (s) => Number(s.miners > 0 || s.carry > 0);
  const sources = all
    .map((s) => ({ ...s, ...worth(s) }))
    .filter((s) => started(s) || s.net >= RING_LEAST)
    .sort((a, b) => started(b) - started(a) || b.each - a.each);
  for (const s of sources) {
    const role = s.miners === 0 ? 'remoteMiner' : 'remoteHauler';
    const body =
      s.miners === 0
        ? holding(s.rate > ENERGY_PER_TICK ? RESERVED_MINER_BODY : MINER_BODY, capacity, HOLD)
        : haulerFor(capacity, s.distance, s.rate, s.carry, true);
    if (body) return (started(s) ? keeps() : situation.spends()) ? { role, room: s.room, source: s.id, body } : null;
    const due = (r) => (r.active ? runsOut(remote, r, reserver, EARLY_MARGIN) : r.allowed && !r.starting);
    if (capacity >= RESERVE_CAPACITY && reservations.some((r) => r.room === s.room && due(r))) {
      return keeps() ? { role: 'reserver', room: s.room, body: reserver } : null;
    }
  }
  return null;
}

// Whether the colony owns more than one room. Only then is CPU short enough to leave energy lying for it: with one
// room, leaving a small leftover unserved lost energy on the poor maps.
const spread = () => Object.keys(Game.rooms).filter(owned).length > 1;

// Whether the colony has as many rooms as its CPU can feed beside all their neighbors, so that it has to choose.
const crowded = () => Game.cpu.limit <= SMALL_LIMIT && Object.keys(Game.rooms).filter(owned).length >= SMALL_ROOMS;

// Whether no further room is claimed (settle.js). A crowded colony has the CPU for one more only once it spends less of it
// on the same energy: with the big crews on and in every home the extensions for them, or its turn to build them over. In the lab such a fourth
// home gave 11% more energy per tick where its room has two sources, and less where it has one (settle.js asks for two).
function complete() {
  if (!crowded()) return false;
  const homes = Object.keys(Game.rooms).filter(owned);
  return homes.length >= MOST_ROOMS || !cramped() || !homes.every(extended);
}

// Whether the area allows no further room: in a novice area a player may own GCL_NOVICE rooms, and the game refuses the
// next claim with ERR_FULL. The rooms are counted first, as that is cheap and rings() asks in every tick.
function barred() {
  const homes = Object.keys(Game.rooms).filter(owned);
  return homes.length >= GCL_NOVICE && homes.some((name) => scouting.status(name) === 'novice');
}

// Whether CPU is what limits a crowded colony, so that creeps it saves are worth their energy (strategy.js): the brake has
// kept a source without its miner for CRAMPED_TICKS (rests). Neither three rooms nor many creeps say so: where the spawn is
// the limit, bigger creeps are only a cost (#307). Kept while crowded, as they bring the sources back themselves.
function cramped() {
  if (!crowded()) delete Memory.cramped;
  return Boolean(Memory.cramped?.on);
}

// Whether the sources of a neighbor get a container (box.js): once the crews are big, and after the home's extensions, so
// that the income doesn't fall while the third room grows. One home after another starts, as together they cost too much.
/** @param {string} home @param {string} name */
const boxes = (home, name) => cramped() && !owned(name) && extended(home) && turn(home);

// Whether a home's turn to build has come: one more home every BOX_TURN ticks from the brake on, by room name.
/** @param {string} home */
const turn = (home) => Object.keys(Game.rooms).filter(owned).sort().indexOf(home) <= (Game.time - Memory.cramped.on) / BOX_TURN;

// Whether a home has its crowded number of extensions. planner.js notes it, but not where that is no higher than the usual one.
/** @param {string} home */
function extended(home) {
  const room = Game.rooms[home];
  if (!room) return false;
  if (Memory.cramped.done?.[home]) return true;
  const { usual, crowded } = extensions(room);
  return crowded <= usual;
}

// The extensions of a home's row, and those while the CPU is the limit. With several rooms the row has other numbers. A
// crowded colony gets those of one room, but never more than the crowded ones: that is ten up to level 6, and from level 7
// on what the big crews need (#388). Once those are on, a home at BIG_LEVEL builds the rest in its turn (planner.js): until
// it had that, its usual number is the one of several rooms.
/** @param {Room} room */
function extensions(room) {
  const row = strategy.of(room);
  const poor = poorNeighbors(room.name);
  const alone = poor ? row.poorExtensions : row.extensions;
  const most = poor ? row.crowdedPoorExtensions : row.crowdedExtensions;
  const shared = poor ? row.sharedPoorExtensions : row.sharedExtensions;
  if (crowded()) return { usual: Math.min(waitsForTurn(room) ? shared : alone, most), crowded: most };
  if (!spread()) return { usual: alone, crowded: most };
  return { usual: shared, crowded: most };
}

// Whether a home is one that takes its turn first.
/** @param {Room} room */
const big = (room) => room.controller.level >= BIG_LEVEL;

// Whether such a home still has its turn to come, with the big crews on.
/** @param {Room} room */
const waitsForTurn = (room) => big(room) && Boolean(Memory.cramped?.on) && !Memory.cramped.done?.[room.name];

// Whether a container stands at a neighbor's source.
/** @param {string} name @param {Id<Source>} id */
function boxed(name, id) {
  const source = !owned(name) && Game.getObjectById(id);
  return Boolean(source) && Boolean(box.at(source));
}

// What spawning.js saw when a home had a spawn free for its neighbors: whether the brake alone held a miner back. By home, as
// one whose brake holds nothing back says nothing about the others. Ticks nobody saw count only between two that were seen.
// With a home at BIG_LEVEL the switch goes on at once: it has the crowded extensions anyway (#388), and the wait often
// never ended (#392). Only the home that asks is looked at.
/**
 * @param {string} home
 * @param {boolean} resting
 */
function rests(home, resting) {
  if (!crowded() || cramped()) return;
  if (Game.rooms[home].controller.level >= BIG_LEVEL) {
    Memory.cramped = { since: {}, on: Game.time };
    return;
  }
  const state = (Memory.cramped = Memory.cramped || { since: {} });
  if (!resting) delete state.since[home];
  else if (!state.since[home]) state.since[home] = Game.time;
  else if (Game.time >= state.since[home] + CRAMPED_TICKS) Memory.cramped = { on: Game.time };
}

// Whether CPU is there for creeps the colony could do without: those behind the neighbors, for another home, or renewed.
// A crowded colony goes by one rule for all of them (situation.js), as the bucket is still full when its last room is
// claimed and can't tell what is coming (#222). With fewer rooms that rule left CPU unused and cost 2% to 5% on the deep
// wide maps (#292), so each use has a limit.
/** @param {number} least the bucket it takes with fewer rooms */
const affords = (least) => (crowded() ? situation.spends() : Game.cpu.bucket >= least);

// The body of the hauler a source lacks, if it lacks one. A step costs the same CPU whatever a creep carries, so in a
// colony of several rooms a small leftover stays unserved beside a hauler that is there.
/**
 * @param {number} capacity of the home whose spawn builds it
 * @param {number} distance
 * @param {number} rate
 * @param {number} carry CARRY parts the source's haulers have
 * @param {boolean} spare whether the colony has several rooms: the crew has slack, and a small leftover stays unserved
 * @param {boolean} [stored] whether a container stands at the source: nothing rots there, so the crew needs no slack
 */
function haulerFor(capacity, distance, rate, carry, spare, stored) {
  const missing = economy.carryNeeded(spare && !stored ? distance + HAUL_SLACK : distance, rate) - carry;
  if (missing <= 0 || (spare && carry > 0 && missing <= LEFTOVER)) return null;
  return economy.haulerBody(capacity, rate > ENERGY_PER_TICK ? Math.max(MIN_HAULER, missing) : missing);
}

// What a young home with nothing to order for itself orders for another one, whose spawns are all busy: a hauler for the
// nearest source there that lacks one. A miner would come too late from here. The cheap checks come first, as survey() of
// the other home costs CPU. A creep ordered this tick is in Game.creeps with its body and memory, so whichever of the two
// homes runs second counts the other's order.
/**
 * @param {Room} room
 * @returns {{ role: string, body: BodyPartConstant[], room: string, source: Id<Source>, home: string } | null}
 */
function help(room) {
  const capacity = economy.reachableCapacity(room);
  if (room.controller.level >= GROWN_LEVEL || capacity < HELP_CAPACITY || room.energyAvailable < capacity) return null;
  if (!affords(HELP_BUCKET) || !open(room) || !growing(room)) return null;
  const spare = spread();
  for (const home of Object.keys(Memory.remote)) {
    if (home === room.name || !owned(home)) continue;
    // A spawn that is off, or that is held back (orderingSpawns), orders nothing, so it doesn't count as free.
    const spawns = orderingSpawns(Game.rooms[home]);
    if (spawns.length === 0 || !spawns.every((s) => s.spawning)) continue;
    const abroad = survey(Game.rooms[home]);
    if (!abroad.open) continue;
    for (const { id, room: name, distance, rate, miners, carry, boxed } of abroad.sources) {
      if (miners === 0 || abroad.third.has(name) || (!abroad.further && abroad.far.has(name))) continue;
      const body = haulerFor(capacity, distance, rate, carry, spare, boxed);
      if (body) return { role: 'remoteHauler', room: name, source: id, body, home };
    }
  }
  return null;
}

// The miner's body with as many CARRY as the capacity still allows. Empty ones weigh nothing on the way.
/**
 * @param {BodyPartConstant[]} body
 * @param {number} capacity
 * @param {number} most CARRY parts at most
 */
function holding(body, capacity, most) {
  const spare = capacity - body.reduce((n, part) => n + BODYPART_COST[part], 0);
  return body.concat(economy.repeat(CARRY, Math.min(most, Math.floor(spare / BODYPART_COST[CARRY]))));
}

// Called when a creep has been ordered.
/**
 * @param {string} home
 * @param {{ role: string, room: string }} next
 */
function ordered(home, next) {
  const record = roomsOf(home)[next.room];
  if (next.role === 'scout') {
    record.scouts++;
    record.scoutAt = Game.time;
  }
  if (next.role === 'fighter') record.fighters = (record.fighters || 0) + 1;
  if (next.role === 'attacker') attacker.ordered(record);
  if (next.role === 'reserver') {
    record.reservers = (record.reservers || 0) + 1;
    record.reserverAt = Game.time;
  }
}

// A fighter from a grown home first walks that home's way to the young one: the game's own path may cross a room with
// towers. True while it is on the way.
/** @param {Creep} creep */
function arriving(creep) {
  const { memory } = creep;
  if (!memory.from) return false;
  const plan = roomsOf(memory.from)[memory.home]?.controller;
  if (plan?.path && (creep.room.name !== memory.home || nearExit(creep.pos))) {
    follow(creep, routeOf(memory.from, `${memory.home} controller`, plan), 1);
    return true;
  }
  for (const name of ['from', 'last', 'before', 'stuck', 'detour', 'at']) delete memory[name];
  return false;
}

// Moves a remote creep. True when that is all for this tick; false for a loaded hauler at home, which unloads like
// the home haulers.
/** @param {Creep} creep */
function act(creep) {
  const { role, home, room, source } = creep.memory;
  const rooms = roomsOf(home);
  const record = rooms[room];
  if (!record) return true;
  if (role === 'scout') {
    // The room is on record from the first tick in it.
    if (creep.room.name === room) totals.suicide(creep);
    // To a room behind a neighbor along a route of its own. The game's path may cross a room with towers, and where a
    // neighbor is split by walls it leads back through home, from where the scout would be sent the same way again.
    else if (record.ring) {
      if (record.controller.path) follow(creep, routeOf(home, `${room} controller`, record.controller), 1);
    } else if (record.via) scout(creep, rooms);
    else creep.moveTo(new RoomPosition(25, 25, room), { range: 20, reusePath: 50 });
    return true;
  }
  if (role === 'fighter') {
    if (!arriving(creep)) fighter.act(creep, rooms);
    return true;
  }
  if (role === 'attacker') {
    attacker.act(creep, rooms);
    return true;
  }
  const plan = role === 'reserver' ? record.controller : record.sources[source];
  const route = plan && plan.path && routeOf(home, source || `${room} controller`, plan);
  if (!route) return true;
  const atHome = creep.room.name === home;
  if (owned(room) && handOver(creep, route)) return true;
  // Beyond a neighbor with hostiles in it, the way home is the dangerous one: the miner keeps mining, the others wait.
  const cutOff = mineable(record) && creep.room.name === room && (record.ring ? shut(rooms, record) : Boolean(rooms[record.via]?.hostile));
  if (cutOff && role !== 'remoteMiner') {
    // On an exit tile the game would move it out of the room.
    if (nearExit(creep.pos)) follow(creep, route, 1);
    return true;
  }
  // What a core has reserved, a reserver takes down.
  const retaking = role === 'reserver' && invaded(record) && passable(rooms, room);
  if (!cutOff && !retaking && closed(rooms, record)) {
    if (atHome && creep.store[RESOURCE_ENERGY] > 0) return false;
    if (!atHome || nearExit(creep.pos)) follow(creep, route, -1);
    return true;
  }
  if (useless(creep, record)) {
    totals.suicide(creep);
    return true;
  }
  if (role === 'reserver') {
    reserve(creep, route);
    return true;
  }
  if (role === 'remoteMiner') {
    const target = Game.getObjectById(/** @type {Id<Source>} */ (source));
    if (target && creep.pos.isNearTo(target)) {
      if (replaced(creep, target, record)) totals.suicide(creep);
      else if (!owned(room) && box.mine(creep, target, boxes(home, room), !nearExit(creep.pos))) return true;
      else {
        creep.harvest(target);
        if (creep.store[RESOURCE_ENERGY] > 0 && !fills(creep, target)) {
          const [hauler] = creep.pos.findInRange(FIND_MY_CREEPS, 1, {
            filter: (c) => c.memory.role === 'remoteHauler' && !c.memory.working && c.store.getFreeCapacity() > 0,
          });
          if (hauler) creep.transfer(hauler, RESOURCE_ENERGY);
        }
      }
    } else if (target && creep.room.name === room && creep.pos.inRangeTo(target.pos, 3) && taken(route) && !worked(target)) {
      // Another tile at the source may be free.
      creep.moveTo(target, { range: 1, reusePath: 3, maxRooms: 1 });
    } else follow(creep, route, 1);
    return true;
  }
  if (creep.memory.working) {
    if (atHome && !nearExit(creep.pos)) return false;
    follow(creep, route, -1);
    return true;
  }
  collect(creep, route, plan, atHome);
  return true;
}

// Whether a miner beside a hauler keeps its energy, as at home: until its store can't take two more harvests, or the source is empty.
/** @param {Creep} creep @param {Source} source */
function fills(creep, source) {
  if (source.energy === 0 || creep.store.getFreeCapacity(RESOURCE_ENERGY) < 2 * HARVEST_POWER * creep.getActiveBodyparts(WORK)) return false;
  return savesActions(creep.memory.home);
}

// Whether somebody stands on the last tile of a route.
/** @param {{ tiles: RoomPosition[] }} route */
const taken = ({ tiles }) => tiles[tiles.length - 1].lookFor(LOOK_CREEPS).length > 0;

// Whether a miner is beside the source. A relief waits for it on the route: elsewhere it would start a second pile.
/** @param {Source} source */
const worked = (source) => source.pos.findInRange(FIND_MY_CREEPS, 1, { filter: (c) => c.memory.role === 'remoteMiner' }).length > 0;

// Walks the way to a room behind a neighbor. Walls that players built there can't be seen before somebody is in the
// room: a scout that gets no further has the way searched once more, and dies if that doesn't help. It counts as lost.
/**
 * @param {Creep} creep
 * @param {Record<string, any>} rooms
 */
function scout(creep, rooms) {
  const { memory } = creep;
  const { home, room } = memory;
  const record = rooms[room];
  // run() searches it on the next tick.
  if (record.way?.via !== record.via) return;
  if (!record.way.path) return totals.suicide(creep);
  const route = routeOf(home, `${room} scout`, record.way);
  if (memory.made !== record.way.made) {
    Object.assign(memory, { made: record.way.made, best: -1, since: Game.time });
    delete memory.at;
  }
  const i = route.index[key(creep.pos)];
  if (i > memory.best) Object.assign(memory, { best: i, since: Game.time });
  else if (Game.time > memory.since + SCOUT_STUCK) {
    const from = Game.rooms[home];
    if (memory.searched || !from || from.find(FIND_MY_SPAWNS).length === 0) return totals.suicide(creep);
    if (lastSearch === Game.time) return;
    lastSearch = Game.time;
    memory.searched = true;
    findWay(from, rooms, room);
    // No way at all, even if the next search tries another neighbor: this one is lost.
    if (!record.way.path) totals.suicide(creep);
    return;
  }
  follow(creep, route, 1);
}

// A hauler that just unloaded starts back along its route in the same tick. Not one that collect() is about to recycle
// or that has no room to go to: those stay until the next tick, when their store reads empty.
/** @param {Creep} creep */
function setOut(creep) {
  const { home, room, source } = creep.memory;
  const rooms = roomsOf(home);
  const record = rooms[room];
  if (!record || closed(rooms, record)) return;
  const plan = record.sources[source];
  if (!plan || !plan.path || creep.ticksToLive - 1 < 2 * plan.distance) return;
  follow(creep, routeOf(home, source, plan), 1);
}

// Once its room is claimed, home has no more use for a miner or hauler there. The new room has, for its spawn: they get
// the roles they would have at home. A loaded hauler brings its load home first.
/**
 * @param {Creep} creep
 * @param {ReturnType<typeof routeOf>} route
 */
function handOver(creep, route) {
  const { memory } = creep;
  const role = { remoteMiner: 'miner', remoteHauler: 'hauler' }[memory.role];
  const there = creep.room.name === memory.room;
  if (!role || (!there && creep.store[RESOURCE_ENERGY] > 0) || !passable(roomsOf(memory.home), memory.room)) return false;
  if (there && !nearExit(creep.pos)) {
    memory.role = role;
    for (const name of ['home', 'room', 'last', 'before', 'stuck', 'detour', 'at', 'pushed', 'park']) delete memory[name];
  } else follow(creep, route, 1);
  return true;
}

// Whether a creep sent to a room should stay away from it: from one that isn't ours, and from one that is.
/** @param {string} home @param {string} room */
const closedTo = (home, room) => closed(roomsOf(home), roomsOf(home)[room]);
/** @param {string} home @param {string} room */
const shutTo = (home, room) => !passable(roomsOf(home), room);

// One step on the way to the controller of the creep's room, or back home. At home it waits off the exit.
/** @param {Creep} creep @param {1 | -1} way */
function travel(creep, way) {
  const { home, room } = creep.memory;
  const plan = roomsOf(home)[room].controller;
  if (way < 0 && creep.room.name === home && !nearExit(creep.pos)) return;
  if (plan && plan.path) follow(creep, routeOf(home, `${room} controller`, plan), way);
}

// Walks to the controller and keeps the room reserved.
/**
 * @param {Creep} creep
 * @param {ReturnType<typeof routeOf>} route
 */
function reserve(creep, route) {
  const { controller } = creep.room;
  const there = controller && creep.room.name === creep.memory.room;
  if (there && creep.pos.isNearTo(controller)) {
    if (controller.reservation?.username === INVADER) {
      roomsOf(creep.memory.home)[creep.room.name].reservers = 0; // it has arrived
      creep.attackController(controller);
    } else creep.reserveController(controller);
  }
  // The one it relieves may still stand at the end of the route.
  else if (there && creep.pos.inRangeTo(controller, 3)) creep.moveTo(controller, { range: 1, reusePath: 3, maxRooms: 1 });
  else follow(creep, route, 1);
}

// Whether the bigger miner for a reserved source has come. Two of them would leave two piles, and both decay.
/**
 * @param {Creep} creep
 * @param {Source} source
 * @param {any} record
 */
function replaced(creep, source, record) {
  const work = parts(creep, WORK);
  if (!(record.reserved > Game.time) || HARVEST_POWER * work >= RESERVED_PER_TICK) return false;
  const bigger = (c) => c.memory.role === 'remoteMiner' && c.memory.source === source.id && parts(c, WORK) > work;
  return source.pos.findInRange(FIND_MY_CREEPS, 2, { filter: bigger }).length > 0;
}

/**
 * @param {Creep} creep
 * @param {ReturnType<typeof routeOf>} route
 * @param {any} plan
 * @param {boolean} atHome
 */
function collect(creep, route, plan, atHome) {
  // Too old for another trip. Without it the next one is ordered. One that was only pushed over the exit goes back.
  if (!atHome && !onExit(creep.pos)) delete creep.memory.pushed;
  if (atHome && !creep.memory.pushed && creep.ticksToLive < 2 * plan.distance && creep.store[RESOURCE_ENERGY] === 0) return totals.suicide(creep);
  if (atHome) return follow(creep, route, 1);
  if (creep.store[RESOURCE_ENERGY] > 0 && creep.ticksToLive < plan.distance + 20) {
    creep.memory.working = true;
    return follow(creep, route, -1);
  }
  const target = new RoomPosition(plan.x, plan.y, creep.memory.room);
  if (fromBox(creep, route, target)) return;
  // Only in its own room: on the way through a neighbor it would empty the pile of the miner there and turn around.
  const [pile] = creep.room.name === creep.memory.room ? economy.pilesBeside(creep.pos) : [];
  if (pile) {
    if (pile.amount < creep.store.getFreeCapacity() && waitsForLoad(creep)) return;
    creep.pickup(pile);
    if (pile.amount < creep.store.getFreeCapacity()) return;
    creep.memory.working = true;
    return follow(creep, route, -1);
  }
  if (creep.pos.roomName !== target.roomName || !creep.pos.inRangeTo(target, 3)) return follow(creep, route, 1);
  // Usually the pile is at the end of the route. A second miner may have dropped it on another side.
  const [far] = target
    .findInRange(FIND_DROPPED_RESOURCES, 1, { filter: (r) => r.resourceType === RESOURCE_ENERGY })
    .sort((a, b) => b.amount - a.amount);
  if (far) return void creep.moveTo(far, { range: 1, reusePath: 3, maxRooms: 1 });
  const [miner] = target.findInRange(FIND_MY_CREEPS, 1, {
    filter: (c) => c.memory.role === 'remoteMiner' && c.store[RESOURCE_ENERGY] > 0,
  });
  if (miner && !creep.pos.isNearTo(miner)) return void creep.moveTo(miner, { range: 1, reusePath: 3, maxRooms: 1 });
  makeWay(creep);
}

// A hauler near a source with a container takes its load there (box.js). False when there is none, or nothing is in it or
// beside it: then it looks for piles as elsewhere.
/**
 * @param {Creep} creep
 * @param {ReturnType<typeof routeOf>} route
 * @param {RoomPosition} target the source
 */
function fromBox(creep, route, target) {
  if (creep.pos.roomName !== target.roomName || !creep.pos.inRangeTo(target, 3) || owned(target.roomName)) return false;
  const source = Game.getObjectById(/** @type {Id<Source>} */ (creep.memory.source));
  const container = source && box.at(source);
  if (!container) return false;
  const did = box.load(creep, source, container, worked(source));
  if (did === 'waits') makeWay(creep);
  if (did === 'full') {
    creep.memory.working = true;
    follow(creep, route, -1);
  }
  return Boolean(did);
}

// Whether a hauler beside a pile that doesn't fill it leaves it lying: each pickup costs the same CPU, however little it
// brings. Not without a miner that adds to it.
/** @param {Creep} creep */
function waitsForLoad(creep) {
  if (!savesActions(creep.memory.home)) return false;
  const source = Game.getObjectById(/** @type {Id<Source>} */ (creep.memory.source));
  return Boolean(source) && source.energy > 0 && worked(source);
}

// Whether a home's haulers and miners wait for full loads (strategy.js). Only while CPU is short: the bucket is below
// SAVE_BUCKET. With one room of ours it is not.
/** @param {string} home */
const savesActions = (home) =>
  Game.cpu.bucket < SAVE_BUCKET && Boolean(Game.rooms[home]?.controller) && spread() && strategy.of(Game.rooms[home]).fullLoads;

// A hauler with nothing to fetch may stand on somebody's way, and just inside an exit that locks the room: the new
// miner comes no further than the exit tile. So within 2 tiles of an exit it swaps tiles with a creep beside it whose
// route goes on through its own.
/** @param {Creep} creep */
function makeWay(creep) {
  const { x, y } = creep.pos;
  if (Math.min(x, y, 49 - x, 49 - y) > 2) return;
  const [other] = creep.pos.findInRange(FIND_MY_CREEPS, 1, { filter: (c) => wantsTile(c, creep.pos, creep.memory.source) });
  if (!other) return;
  creep.move(creep.pos.getDirectionTo(other.pos));
  if (onExit(other.pos)) creep.memory.pushed = true;
}

// Whether the next tile on a creep's route is this one. A miner or reserver on its way counts, and a hauler that is loaded
// or bound for another source. A creep at its work stays where it is.
/**
 * @param {Creep} creep
 * @param {RoomPosition} pos
 * @param {string} own the source of the hauler on it
 */
function wantsTile(creep, pos, own) {
  const { role, home, room, source, working } = creep.memory;
  if (role !== 'remoteMiner' && role !== 'reserver' && role !== 'remoteHauler') return false;
  // An empty hauler only if it goes to another source: two that wait at the same one would swap for ever.
  if (role === 'remoteHauler' && !working && source === own) return false;
  const record = roomsOf(home)[room];
  const plan = record && (role === 'reserver' ? record.controller : record.sources[source]);
  if (!plan || !plan.path) return false;
  if (role === 'remoteMiner') {
    const mine = Game.getObjectById(/** @type {Id<Source>} */ (source));
    if (mine && creep.pos.isNearTo(mine)) return false;
  }
  if (role === 'reserver' && creep.room.name === room && creep.room.controller && creep.pos.isNearTo(creep.room.controller)) return false;
  const { tiles, index } = routeOf(home, source || `${room} controller`, plan);
  const i = index[key(creep.pos)];
  const next = i === undefined ? undefined : tiles[i + (role === 'remoteHauler' && working ? -1 : 1)];
  return Boolean(next) && key(next) === key(pos);
}

const onExit = ({ x, y }) => x === 0 || x === 49 || y === 0 || y === 49;

const nearExit = ({ x, y }) => x < 2 || x > 47 || y < 2 || y > 47;

// Two homes have two routes to the same source.
/**
 * @param {string} home
 * @param {string} target
 * @param {any} plan
 */
function routeOf(home, target, plan) {
  const id = `${home} ${target}`;
  if (routes[id] && routes[id].made === plan.made) return routes[id];
  const tiles = [];
  for (const [room, digits] of plan.path) {
    for (let i = 0; i < digits.length; i += 4) {
      tiles.push(new RoomPosition(Number(digits.slice(i, i + 2)), Number(digits.slice(i + 2, i + 4)), room));
    }
  }
  /** @type {Record<string, number>} */
  const index = {};
  tiles.forEach((tile, i) => (index[key(tile)] = i));
  // Whether it crosses a room twice: only then does follow() have to remember how far the creep got.
  const twice = new Set(plan.path.map(([room]) => room)).size < plan.path.length;
  routes[id] = { made: plan.made, tiles, index, twice };
  return routes[id];
}

// One step along the route: `way` 1 goes to the source, -1 goes home. No path search, except to get on the route or
// around a creep that doesn't move. Two creeps that meet swap tiles.
/**
 * @param {Creep} creep
 * @param {{ tiles: RoomPosition[], index: Record<string, number>, twice?: boolean }} route
 * @param {1 | -1} way
 */
function follow(creep, { tiles, index, twice }, way) {
  if (creep.fatigue > 0) return;
  const { memory } = creep;
  const here = key(creep.pos);
  // Either of the last two places: a creep on an exit tile is moved to the other room and back, on a new one every tick.
  memory.stuck = memory.last === here || memory.before === here ? (memory.stuck || 0) + 1 : 0;
  memory.before = memory.last;
  memory.last = here;
  if (memory.stuck > MAX_STUCK) {
    memory.detour = Game.time + DETOUR;
    memory.stuck = 0;
  }
  const i = index[here];
  if (twice && i !== undefined) memory.at = i;
  if (i !== undefined && !(memory.detour > Game.time)) {
    const next = tiles[i + way];
    // On an exit tile the game itself moves the creep to the next room.
    if (next && next.roomName === creep.pos.roomName) creep.move(creep.pos.getDirectionTo(next));
    return;
  }
  const target = ahead(tiles, creep.pos.roomName, memory.at, way);
  if (target) creep.moveTo(target, { reusePath: DETOUR, maxRooms: 1 });
  else creep.moveTo(new RoomPosition(25, 25, memory.home), { range: 20, reusePath: 20 });
}

// The last tile, the way the creep is going, of the route's current stretch in a room. Coming closer to it, the creep
// gets back on the route by itself. A route may cross a room twice, in parts that don't join there: the current stretch
// is the one not passed yet, going by the last place on the route, and the first one before the creep has been on it.
/**
 * @param {RoomPosition[]} tiles
 * @param {string} roomName
 * @param {number | undefined} at
 * @param {1 | -1} way
 */
function ahead(tiles, roomName, at, way) {
  /** @type {number[][]} */
  const stretches = [];
  tiles.forEach((tile, i) => {
    if (tile.roomName !== roomName) return;
    const last = stretches[stretches.length - 1];
    if (last && last[1] === i - 1) last[1] = i;
    else stretches.push([i, i]);
  });
  let stretch = stretches[0];
  if (at !== undefined) {
    stretch =
      way > 0
        ? stretches.find(([, end]) => end >= at) || stretches[stretches.length - 1]
        : [...stretches].reverse().find(([start]) => start <= at) || stretch;
  }
  return stretch && tiles[way > 0 ? stretch[1] : stretch[0]];
}

module.exports = {
  ROLES, run, survey, nextCreep, nextRing, renewal, help, growing, haulerFor, spread, savesActions, crowded, complete, barred, cramped, rests, big, affords, ordered, act, setOut, replaceAhead, owned, passable, unseen, closed, closedTo, shutTo, nearExit, travel, poorNeighbors, racing, shortOfTime, orderingSpawns, extensions, tilesCache: around,
};
