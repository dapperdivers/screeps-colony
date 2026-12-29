// Destroys the level 0 invader core that a stronghold nearby has put into a room we mine. Such a core never shoots and has
// no creeps, but it takes the room's reservation, and then nobody can harvest there. remote.js orders the attacker, keeps
// the records and hands them in: this must not load it, or the two would load each other.
const PACE = 1; // ticks for a tile of plain: ATTACK parts for each MOVE
const MAX_ATTACK = 10; // ATTACK parts at most
const AT_ONCE = 2; // attackers for one core: it falls sooner, and what it has reserved until then has to be waited for
const MAX_LOST = 2; // attackers in a row that never arrived before the room is left alone for RECHECK_TICKS
const RECHECK_TICKS = 5000;

/** @param {number} capacity @returns {BodyPartConstant[]} */
function bodyFor(capacity) {
  for (let attack = MAX_ATTACK; attack > 0; attack--) {
    const move = Math.ceil(attack / PACE);
    if (attack * BODYPART_COST[ATTACK] + move * BODYPART_COST[MOVE] <= capacity) return [...new Array(move).fill(MOVE), ...new Array(attack).fill(ATTACK)];
  }
  return [];
}

// Writes down the core in a room we can see, or that there is none: the stronghold sends the next one to the nearest room
// without, so the count of lost attackers starts again. A core with a level, or with a tower beside it, is a stronghold:
// it shoots, so it isn't noted. Returns whether the room is safe from one.
/**
 * @param {Room} room
 * @param {any} record
 */
function look(room, record) {
  const structures = room.find(FIND_HOSTILE_STRUCTURES);
  /** @type {any} */
  const core = structures.find((s) => s.structureType === STRUCTURE_INVADER_CORE);
  const safe = !(core && core.level > 0) && !structures.some((s) => s.structureType === STRUCTURE_TOWER);
  if (core && safe) {
    record.core = { x: core.pos.x, y: core.pos.y, hits: core.hits };
    if (room.find(FIND_MY_CREEPS).some((c) => c.memory.role === 'attacker')) record.attackers = 0;
  } else for (const key of ['core', 'attackers', 'attackerAt']) delete record[key];
  return safe;
}

// Whether an attacker may go to a room: there is a core, the reservation is ours or the invaders', and nothing armed is in
// it or on the way.
/**
 * @param {Record<string, any>} rooms Memory.remote of the home
 * @param {string} name
 */
function worth(rooms, name) {
  const { core, taken, invaded, hostile, via } = rooms[name] || {};
  return Boolean(core && (!taken || invaded) && !hostile && !rooms[via]?.hostile);
}

/** @param {any} record */
const distance = ({ controller, sources }) =>
  controller?.distance || Math.min(...Object.values(sources || {}).map((source) => source.distance || Infinity));

// The hits a creep can still take off the core of a room.
/**
 * @param {Creep} creep
 * @param {string} name
 * @param {any} record
 */
function power(creep, name, record) {
  const walk = creep.room.name === name ? 0 : PACE * distance(record);
  return creep.getActiveBodyparts(ATTACK) * ATTACK_POWER * Math.max(0, (creep.ticksToLive || CREEP_LIFE_TIME) - walk);
}

// The body to order for the core in a room, or null: while enough attackers are on it, or one that has finished elsewhere
// can take it, or when a new one would die before the core does.
/**
 * @param {Record<string, any>} rooms Memory.remote of the home
 * @param {string} name
 * @param {Creep[]} creeps those of the home
 * @param {number} capacity
 */
function wanted(rooms, name, creeps, capacity) {
  const record = rooms[name];
  if (!worth(rooms, name)) return null;
  if (record.attackers >= MAX_LOST && Game.time < record.attackerAt + RECHECK_TICKS) return null;
  const idle = (c) => !worth(rooms, c.memory.room) && power(c, name, record) >= record.core.hits;
  const attackers = creeps.filter((c) => c.memory.role === 'attacker' && power(c, name, record) > 0 && (c.memory.room === name || idle(c)));
  if (attackers.length >= AT_ONCE && attackers.reduce((n, c) => n + power(c, name, record), 0) >= record.core.hits) return null;
  const body = bodyFor(capacity);
  const damage = body.filter((part) => part === ATTACK).length * ATTACK_POWER;
  return damage * (CREEP_LIFE_TIME - PACE * distance(record)) >= record.core.hits ? body : null;
}

// Ticks until the attackers in a room have destroyed its core, 0 without one.
/**
 * @param {string} name
 * @param {any} record
 * @param {Creep[]} creeps
 */
function ticksLeft(name, { core }, creeps) {
  if (!core) return 0;
  const near = creeps.filter((c) => c.memory.role === 'attacker' && c.room.name === name && c.pos.inRangeTo(new RoomPosition(core.x, core.y, name), 1));
  return core.hits / near.reduce((n, c) => n + c.getActiveBodyparts(ATTACK) * ATTACK_POWER, 0);
}

// Goes to its room and hits the core until it is gone. Then it takes the next one that still needs somebody, if it lives
// long enough, or stays: somebody has to see the reservation end. From armed creeps it goes home.
/**
 * @param {Creep} creep
 * @param {Record<string, any>} rooms Memory.remote of its home
 */
function act(creep, rooms) {
  const { memory } = creep;
  if (!worth(rooms, memory.room)) {
    const others = Object.values(Game.creeps).filter((c) => c.memory.role === 'attacker' && c.name !== creep.name);
    const free = (name) => worth(rooms, name) && others.filter((c) => c.memory.room === name).length < AT_ONCE && power(creep, name, rooms[name]) >= rooms[name].core.hits;
    memory.room = Object.keys(rooms).find(free) || memory.room;
  }
  const { room, home } = memory;
  const { core, via, hostile, claimed } = rooms[room];
  if (!worth(rooms, room)) return void creep.moveTo(new RoomPosition(25, 25, hostile || claimed || rooms[via]?.hostile ? home : room), { range: 20, reusePath: 20 });
  const target = new RoomPosition(core.x, core.y, room);
  if (creep.room.name === room && creep.pos.isNearTo(target)) {
    const [structure] = creep.room.find(FIND_HOSTILE_STRUCTURES, { filter: (s) => s.structureType === STRUCTURE_INVADER_CORE });
    if (structure) creep.attack(structure);
    return;
  }
  // As a fighter does: from home to a room behind a neighbor by way of that one.
  if (via && creep.room.name === home) creep.moveTo(new RoomPosition(25, 25, via), { range: 20, reusePath: 20 });
  else creep.moveTo(target, { range: 1, reusePath: 20 });
}

// Called when one has been ordered.
/** @param {any} record */
function ordered(record) {
  record.attackers = (record.attackers || 0) + 1;
  record.attackerAt = Game.time;
}

module.exports = { act, look, ordered, ticksLeft, wanted };
