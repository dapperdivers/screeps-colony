// The rooms to claim that no home mines or scouts by itself, up to four rooms away: which there are, how long the way is,
// and how the claimer and the settlers walk it. What scouting.js knows of a room goes as soon as it is ours, and
// Memory.remote must not hold it (remote.js would mine it), so Memory.settle.rooms keeps a record of its own by name:
//   home       the one that sends the creeps; way: the rooms from there to it, both included; x, y its controller
//   made       when a way was last searched; without `way` none was ever found
//   moves      the MOVE parts of its claimer; missing if none that home can pay for lives long enough
//   ticks      the walk of the slowest settler
//   claimers, claimerAt, crews, crewAt, settling: as settle.js keeps them for the rooms nearby
// It is kept while the room is ours, as a room may lose its spawn and be settled again.
const economy = require('economy');
const remote = require('remote');
const scouting = require('scouting');
const totals = require('totals');
const walk = require('walk');

const CLAIM_LIMIT = 500; // ticks a claimer may walk of the 600 it lives
const CREW_LIMIT = 500; // ticks the slowest settler may walk
const MOST_MOVES = 5; // with them a claimer crosses swamp at full speed
const AGAIN = 500; // ticks before a way that is closed, or wasn't found, is searched again
const SLOWEST = { weight: 5, moves: 3 }; // the settlers' miner (role.settler.js)

/** @returns {Record<string, any>} */
const records = () => Memory.settle?.rooms || {};

// The record of a room that this home settles from afar.
/** @param {string} home @param {string} name */
function of(home, name) {
  const record = records()[name];
  return record && record.home === home ? record : undefined;
}

/** @param {string} name whether one of our homes knows the room as one nearby */
const near = (name) => Object.keys(Memory.remote || {}).some((home) => remote.owned(home) && Memory.remote[home][name]);

// The rooms that may be claimed by what the last look said, if there is a way.
/** @param {number} least sources */
function candidates(least) {
  return Object.entries(Memory.scouting || {})
    .filter(([, seen]) => seen.seen && seen.controller && seen.sources >= least && !seen.reserved && !scouting.closed(seen))
    .filter(([name, seen]) => (seen.way || seen.made === undefined) && !remote.owned(name) && !near(name))
    .map(([name]) => name);
}

// The ticks a body needs for a way: a part that isn't MOVE brings 2 fatigue on plains and 10 on swamp, a MOVE takes 2.
/**
 * @param {{ plain: number, swamp: number }} tiles
 * @param {{ weight: number, moves: number }} body
 */
const ticks = ({ plain, swamp }, { weight, moves }) => plain * Math.ceil(weight / moves) + swamp * Math.ceil((5 * weight) / moves);

/** @param {string} home @param {{ plain: number, swamp: number }} tiles */
function movesFor(home, tiles) {
  const spare = economy.reachableCapacity(Game.rooms[home]) - BODYPART_COST[CLAIM];
  for (let moves = 1; moves <= MOST_MOVES && moves * BODYPART_COST[MOVE] <= spare; moves++) {
    if (ticks(tiles, { weight: 1, moves }) <= CLAIM_LIMIT) return moves;
  }
  return undefined;
}

// Whether the way to a room is still open: nobody owns a room on it, and nothing armed was seen there a short while ago.
/** @param {any} record */
function open({ home, way }) {
  return Boolean(way) && way.slice(1, -1).every((name) => {
    if (remote.owned(name)) return true;
    if (Memory.remote?.[home]?.[name]?.hostile) return false;
    const seen = Memory.scouting?.[name];
    if (!seen || !scouting.closed(seen)) return true;
    return Boolean(seen.armed && !seen.owner && !seen.keeper && !seen.core && Game.time > seen.seen + CREEP_LIFE_TIME);
  });
}

// Searches the way to a room from whichever of these homes is nearest, unless the last one is still good. False while the
// answer has to wait for a tick with a search to spare.
/**
 * @param {string} name
 * @param {string[]} homes
 * @param {{ x: number, y: number }} at its controller
 */
function measure(name, homes, at) {
  const old = records()[name];
  const good = old && old.moves && homes.includes(old.home) && open(old);
  if (good || (old && Game.time < old.made + AGAIN)) return true;
  if (homes.length === 0) return true;
  if (!scouting.maySearch()) return false;
  const goals = homes.map((home) => ({ pos: economy.mainSpawn(Game.rooms[home]).pos, range: 1 }));
  const { path, incomplete } = PathFinder.search(new RoomPosition(at.x, at.y, name), goals, {
    plainCost: 1,
    swampCost: 5,
    maxOps: 20000,
    maxRooms: 16,
    roomCallback: scouting.roomsFor([name]),
  });
  Memory.settle = Memory.settle || {};
  Memory.settle.rooms = Memory.settle.rooms || {};
  const record = (Memory.settle.rooms[name] = { ...old, made: Game.time, x: at.x, y: at.y });
  // An old way is kept: what closes it may pass, and open() says when it has.
  if (incomplete || path.length === 0) return true;
  record.way = [name, ...path.map((p) => p.roomName)].filter((room, i, all) => room !== all[i - 1]).reverse();
  record.home = record.way[0];
  const tiles = { plain: 0, swamp: 0 };
  for (const { x, y, roomName } of path) tiles[Game.map.getRoomTerrain(roomName).get(x, y) & TERRAIN_MASK_SWAMP ? 'swamp' : 'plain']++;
  record.ticks = ticks(tiles, SLOWEST);
  record.moves = movesFor(record.home, tiles);
  return true;
}

// Whether claimer and settlers can walk to a room that was measured.
/** @param {string} name */
function reachable(name) {
  const record = records()[name];
  return Boolean(record && record.moves && record.ticks <= CREW_LIMIT && open(record));
}

// One step to the room, or back home, of a creep from there. The first look into each room is written down: the last one
// may be 10,000 ticks old.
/**
 * @param {Creep} creep
 * @param {any} record
 * @param {1 | -1} way
 */
function travel(creep, record, way) {
  if (creep.spawning) return; // it would count as standing still
  const { memory } = creep;
  if (memory.last !== creep.room.name) {
    memory.last = creep.room.name;
    scouting.look(creep.room);
    if (Memory.scouting?.[creep.room.name]?.owner) walk.forget(creep.name);
  }
  if (walk.stuck(creep)) return void totals.suicide(creep);
  // What only passes through doesn't close the way for those already on it.
  const rooms = (record.way || []).filter((name) => !Memory.scouting?.[name]?.owner);
  const to = way > 0 ? memory.room : record.home;
  const claims = way > 0 && memory.role === 'claimer';
  walk.step(creep, to, claims ? { pos: new RoomPosition(record.x, record.y, to), range: 1 } : undefined, rooms);
}

module.exports = { records, of, candidates, measure, reachable, open, travel };
