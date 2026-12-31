// The settler walks to a room we claimed and is a miner, hauler or builder there: recovery.js has them build the missing
// spawn. Each source gets a crew of all three, because builders alone leave most of what they mine at the source.
// `as` in its memory is the role it takes on arrival, `settles` the room, so home can count it.
const economy = require('economy');
const far = require('far');
const remote = require('remote');
const totals = require('totals');

/** @type {BodyPartConstant[]} */
const MINER_BODY = [WORK, WORK, WORK, WORK, WORK, MOVE, MOVE, MOVE]; // empties a source
/** @type {BodyPartConstant[]} */
const BUILDER_BODY = [WORK, WORK, WORK, CARRY, CARRY, MOVE, MOVE, MOVE]; // builds 15 per tick, and a source gives 10
const BUILDERS = 1; // per source
const TICKS_PER_TILE = 2; // the miner's, the slowest of them

/** @param {Creep} creep */
function run(creep) {
  const { home, room, as } = creep.memory;
  const lost = !remote.owned(room);
  // On an exit tile the game would move it back to the room it came from.
  if (creep.room.name === (lost ? home : room) && !remote.nearExit(creep.pos)) {
    // At home there is a miner and a hauler for each source already.
    if (lost && as !== 'builder') return void totals.suicide(creep);
    creep.memory.role = as;
    for (const key of ['home', 'room', 'as', 'last', 'before', 'stuck', 'detour', 'at']) delete creep.memory[key];
    if (lost) delete creep.memory.settles;
    return;
  }
  const record = far.of(home, room);
  if (record) return far.travel(creep, record, lost ? -1 : 1);
  // The record of a far room went with the room.
  if (!Memory.remote?.[home]?.[room]) return void totals.suicide(creep);
  remote.travel(creep, lost || remote.shutTo(home, room) ? -1 : 1);
}

// What a creep does or will do in the new room. Home's own miners and haulers there are handed over (remote.js).
/** @param {CreepMemory} memory */
const job = ({ role, as }) => ({ settler: as, remoteMiner: 'miner', remoteHauler: 'hauler' })[role] || role;

// The next one the crews miss, source by source, nearest to the spawn site first.
/**
 * @param {string} room
 * @param {any} record in Memory.remote of the home, or of a far room (far.js)
 * @param {Creep[]} creeps
 * @param {number} capacity
 */
function next(room, record, creeps, capacity) {
  const walk = record.ticks ?? TICKS_PER_TILE * record.controller.distance;
  // One that dies before the next one arrives doesn't count.
  const lasting = creeps.filter((c) => !(c.ticksToLive <= 3 * c.body.length + walk));
  const order = (as, body, source) =>
    body.reduce((n, part) => n + BODYPART_COST[part], 0) <= capacity ? { role: 'settler', room, settles: room, as, body, source } : null;
  const sources = distances(room);
  for (const [i, { id, distance }] of sources.entries()) {
    const at = (as) => lasting.filter((c) => c.memory.source === id && job(c.memory) === as);
    if (at('miner').length === 0) return order('miner', MINER_BODY, id);
    const need = economy.carryNeeded(distance, HARVEST_POWER * economy.MINER_WORK);
    const carry = at('hauler').reduce((n, c) => n + c.body.filter((p) => p.type === CARRY).length, 0);
    // As few as a full spawn can pay for, all of the same size.
    const biggest = Math.max(1, Math.floor(capacity / 100));
    if (carry < need) return order('hauler', economy.haulerBody(capacity, Math.ceil(need / Math.ceil(need / biggest))), id);
    // Those the room still has count too: it may be settled again while some of its own live.
    const builders = lasting.filter((c) => (c.memory.settles === room || c.room?.name === room) && job(c.memory) === 'builder');
    if (builders.length < BUILDERS * (i + 1)) return order('builder', BUILDER_BODY);
  }
  return null;
}

// Steps from each source to the spawn site. Kept until the next global reset: the search is heavy.
/** @type {Record<string, { at: string, sources: { id: Id<Source>, distance: number }[] }>} */
const known = {};

/** @param {string} name */
function distances(name) {
  const room = Game.rooms[name];
  const { yard } = (Memory.homes && Memory.homes[name]) || {};
  const to = yard ? new RoomPosition(yard.x, yard.y, name) : economy.dropSpot(room);
  const at = `${to.x},${to.y}`;
  if (!known[name] || known[name].at !== at) {
    const steps = (source) => Math.max(1, source.pos.findPathTo(to, { ignoreCreeps: true, maxRooms: 1 }).length);
    const sources = room.find(FIND_SOURCES).map((source) => ({ id: source.id, distance: steps(source) }));
    known[name] = { at, sources: sources.sort((a, b) => a.distance - b.distance) };
  }
  return known[name].sources;
}

module.exports = { run, next };
