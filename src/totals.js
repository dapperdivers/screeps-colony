// Running totals in Memory.stats.totals, for a reader that looks only now and then: it subtracts two readings.
// src/stats.js describes the fields. main.js calls begin() first thing in the tick, before it deletes the memory of
// dead creeps, and end() after everything else. Requires only scouting.js, which requires none: many modules require this one.

const scouting = require('scouting');

const CPU_WINDOW = 1000;

// name -> the tick at which that creep dies of old age, and the room it stood in, as seen at the end of the last tick.
// Not in Memory, so a death in the tick of a global reset isn't counted.
let expiry = new Map();
// The creeps that begin() found gone before their time in this tick: the room each stood in, and from its memory its
// home, the room it was for and its role, which main.js deletes right after.
/** @type {{ stood: string, home?: string, room?: string, role?: string }[]} */
let gone = [];
// The sources of the rooms with a row in this tick, and whether each is open with no miner beside it.
/** @type {{ room: string, id: string, empty: boolean }[]} */
let posts = [];
// What the spawn of each home did in this tick: the role it was building or had ordered, also one that waits to be paid
// for, or `renewing`. Only for the record of intruders.js.
/** @type {Record<string, string>} */
let spawnWork = {};
// Creeps we removed ourselves in this tick. They are no loss.
const removed = new Set();

const numbers = (object, ...keys) => Boolean(object) && keys.every((key) => Number.isFinite(object[key]));
const numberOrNull = (value) => value === null || Number.isFinite(value);

// Not `remote`: totals from before it lack it, and it must not make the others start again.
/** @param {any} t */
const sound = (t) => numbers(t, 'since', 'lost', 'spawnEnergy', 'errors')
  && numbers(t.harvested, 'home', 'remote')
  && numbers(t.cpu, 'from', 'max') && numberOrNull(t.cpu.last)
  && Boolean(t.rooms) && typeof t.rooms === 'object';

const soundRemote = (row) => numbers(row, 'since', 'sources', 'mined', 'lapsed', 'closed', 'unreserved', 'onWay', 'none') && typeof row.home === 'string';

const soundRow = (row) => numbers(row, 'since', 'hostileTicks', 'spawnBusy') && numberOrNull(row.hostileAt);

const windowStart = () => Game.time - (Game.time % CPU_WINDOW);

/** @param {Room} room */
const isOurs = (room) => Boolean(room.controller && room.controller.my);

// The totals of the last tick, or new ones when they are missing or damaged.
function load() {
  if (!Memory.stats || typeof Memory.stats !== 'object') Memory.stats = {};
  if (!sound(Memory.stats.totals)) {
    Memory.stats.totals = {
      since: Game.time,
      lost: 0,
      spawnEnergy: 0,
      errors: 0,
      harvested: { home: 0, remote: 0 },
      cpu: { from: windowStart(), max: 0, last: null },
      rooms: {},
      remote: {},
    };
  }
  return Memory.stats.totals;
}

// The totals while they can be added to, else nothing.
const current = () => {
  const totals = Memory.stats && Memory.stats.totals;
  return sound(totals) ? totals : null;
};

// Creeps that are gone before their time ran out.
function countLost(totals) {
  for (const name in Memory.creeps) {
    const last = expiry.get(name);
    if (Game.creeps[name] || !(last?.at > Game.time)) continue;
    totals.lost++;
    const { home, room, role } = /** @type {any} */ (Memory.creeps[name] || {});
    gone.push({ stood: last.room, home, room, role });
  }
  expiry = new Map();
}

// Only rooms we own now have a row, so the size stays bounded. A room claimed again starts again, with a new `since`.
function countRooms(totals) {
  const rows = {};
  for (const name in Game.rooms) {
    const room = Game.rooms[name];
    if (!isOurs(room)) continue;
    const old = totals.rooms[name];
    const row = soundRow(old) ? old : { since: Game.time, hostileTicks: 0, hostileAt: null, spawnBusy: 0 };
    if (room.find(FIND_HOSTILE_CREEPS).length > 0) {
      row.hostileTicks++;
      row.hostileAt = Game.time;
    }
    row.spawnBusy += room.find(FIND_MY_SPAWNS).filter((spawn) => spawn.spawning).length;
    rows[name] = row;
  }
  totals.rooms = rows;
}

// What our creeps took out of sources in the last tick, from the event log of every room we can see.
function countHarvest(totals) {
  for (const name in Game.rooms) {
    const room = Game.rooms[name];
    const where = isOurs(room) ? 'home' : 'remote';
    for (const { event, objectId, data } of room.getEventLog()) {
      if (event !== EVENT_HARVEST) continue;
      const source = /** @type {any} */ (Game.getObjectById(/** @type {any} */ (data).targetId));
      // Only a source has an energyCapacity among what can be harvested.
      if (!source || source.energyCapacity === undefined) continue;
      const creep = /** @type {any} */ (Game.getObjectById(/** @type {any} */ (objectId)));
      if (!creep || !creep.my) continue;
      const { amount } = /** @type {any} */ (data);
      totals.harvested[where] += amount;
      const row = where === 'remote' && totals.remote?.[name];
      if (row) row.mined += amount; // one that is damaged starts again in countRemote()
    }
  }
}

// Whether nobody of that home may mine the room: closed() and shut() of remote.js, which requires this module. Keep them alike.
/**
 * @param {Record<string, any>} rooms Memory.remote of the home
 * @param {any} record
 */
function closed(rooms, record) {
  if (!record.seen || record.taken || record.hostile) return true;
  if (record.ring) return !scouting.clear(rooms, record.ring);
  if (!record.via) return false;
  const near = rooms[record.via] || {};
  const room = Game.rooms[record.via];
  if (room && isOurs(room)) return Boolean(near.hostile);
  return !near.seen || Boolean(near.hostile) || (Boolean(near.taken) && near.claimed !== false);
}

// The living remote miners by the room they are for.
function minersByRoom() {
  /** @type {Record<string, Creep[]>} */
  const miners = {};
  for (const name in Game.creeps) {
    const { role, room } = /** @type {any} */ (Memory.creeps?.[name] || {});
    if (role === 'remoteMiner' && room) (miners[room] ||= []).push(Game.creeps[name]);
  }
  return miners;
}

// A row per remote room, from its first miner on until the room is ours or its home's record of it is gone. The records
// are those of the last tick, as the event log is.
function countRemote(totals) {
  const miners = minersByRoom();
  const old = totals.remote && typeof totals.remote === 'object' ? totals.remote : {};
  const rows = {};
  for (const name of new Set([...Object.keys(old), ...Object.keys(miners)])) {
    const own = miners[name] || [];
    // Without a ticksToLive it is still spawning.
    const last = own.reduce((a, b) => ((b.ticksToLive ?? Infinity) > (a.ticksToLive ?? Infinity) ? b : a), own[0]);
    const row = soundRemote(old[name]) ? old[name] : { since: Game.time, sources: 0, mined: 0, lapsed: 0, closed: 0, unreserved: 0, onWay: 0, none: 0 };
    const home = last ? /** @type {any} */ (Memory.creeps[last.name]).home : row.home;
    const rooms = Memory.remote?.[home];
    const record = rooms?.[name];
    if (!record || (Game.rooms[name] && isOurs(Game.rooms[name]))) continue;
    const sources = Object.entries(record.sources || {});
    const reserved = record.reserved > Game.time;
    row.home = home;
    row.sources = sources.length;
    if (!reserved) row.lapsed++;
    for (const [id, { x, y }] of sources) {
      const beside = ({ pos }) => pos.roomName === name && Math.max(Math.abs(pos.x - x), Math.abs(pos.y - y)) <= 1;
      const manned = own.some(beside);
      const shut = !manned && closed(rooms, record);
      posts.push({ room: name, id, empty: !manned && !shut });
      if (manned) continue;
      if (shut) row.closed++;
      else if (!reserved) row.unreserved++;
      else if (own.some((creep) => /** @type {any} */ (Memory.creeps[creep.name]).source === id)) row.onWay++;
      else row.none++;
    }
    rows[name] = row;
  }
  totals.remote = rows;
}

function begin() {
  removed.clear();
  gone = []; // first, so that a failure below leaves no old ones
  posts = [];
  spawnWork = {};
  const totals = load();
  // First: main.js deletes the memory of the dead right after this.
  countLost(totals);
  countRooms(totals);
  countHarvest(totals);
  // Last: it reads records of another module, and a failure must not cost the others.
  countRemote(totals);
}

function end() {
  const record = new Map();
  for (const name in Game.creeps) {
    const creep = Game.creeps[name];
    // One without an id was ordered in this tick, and the order may still fail.
    if (!creep.id || removed.has(name)) continue;
    // While spawning there is no ticksToLive, and it can't die of age.
    record.set(name, { at: creep.ticksToLive === undefined ? Infinity : Game.time + creep.ticksToLive, room: creep.room?.name });
  }
  expiry = record;
  removed.clear();

  const totals = current();
  if (!totals) return;
  const { cpu } = totals;
  const from = windowStart();
  if (cpu.from !== from) {
    cpu.last = cpu.from === from - CPU_WINDOW ? cpu.max : null;
    cpu.from = from;
    cpu.max = 0;
  }
  cpu.max = Math.max(cpu.max, Game.cpu.getUsed());
}

// Called by guard() for what it caught, so it must not throw.
function error() {
  try {
    const totals = current();
    if (totals) totals.errors++;
  } catch (err) {
    console.log(`ERROR totals: ${err}`);
  }
}

// The cost of a creep just ordered. Renewing one is not counted.
/** @param {BodyPartConstant[]} body */
function spawned(body) {
  const totals = current();
  if (totals) totals.spawnEnergy += body.reduce((sum, part) => sum + BODYPART_COST[part], 0);
}

// Every suicide() and recycleCreep() of ours goes through these two, so that it isn't counted as lost.
/** @param {Creep} creep */
function suicide(creep) {
  const result = creep.suicide();
  if (result === OK) removed.add(creep.name);
  return result;
}

/**
 * @param {StructureSpawn} spawn
 * @param {Creep} creep
 */
function recycle(spawn, creep) {
  const result = spawn.recycleCreep(creep);
  if (result === OK) removed.add(creep.name);
  return result;
}

const losses = () => gone;
const minerPosts = () => posts;
const spawnDoes = (home, role = 'unknown') => {
  spawnWork[home] = role;
};
const spawnDid = (home) => spawnWork[home] || 'nothing';

module.exports = { begin, end, losses, minerPosts, spawnDoes, spawnDid, error, spawned, suicide, recycle };
