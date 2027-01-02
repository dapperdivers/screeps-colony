// What state the colony is in. read() gives the facts, posture() picks what to do from them, and assess() holds on to
// that for a while, so it doesn't flap. A rule that depends on the situation reads it from here.
// Loads economy, but not defense, remote or spawning: they load this.
const economy = require('economy');

const THREAT_RANGE = 8; // how close to the spawn an armed hostile counts as a danger
const SPARE_PILE = 200; // as in role.upgrader.js: less than this at the controller is short of energy
const PLENTY = 1000; // as in spawning.js: this much waiting there is more than is being used
// With as many rooms as the CPU can feed the bucket is spent on purpose (spends): from full, for a while, as long as the
// forecast fits into the CPU we get.
const SPEND_FROM = 10000;
const SPEND_UNTIL = 5000;
const SPEND_TICKS = 1500; // a creep's life: the bucket shows only then what the crews ordered cost
const CREEP_CPU = 0.28; // per living creep: 0.1 for itself and 0.2 for each of its 0.9 actions
const SPEND_ROOM = 0.9; // share of the CPU the forecast may take when spending starts: the crews ordered need the rest
const WAIT = 5; // ticks without a reason before the posture goes down to a less safe one

/**
 * @typedef {{ level: number, protection: { ticks: number, charges: number, cooldown: number },
 *   defense: 'ready' | 'empty' | 'building' | 'none', threat: 'spawn' | 'armed' | 'unarmed' | 'none',
 *   handled?: boolean, fallen?: boolean,
 *   economy: 'lost' | 'starting' | 'surplus' | 'short' | 'balanced', bucket: number }} Facts
 * @typedef {Omit<Facts, 'economy' | 'bucket'>} Danger
 * @typedef {{ name: string, why: string }} Posture
 */

// Safest first; the first row that matches counts. `why` is fixed text: names in the game are chosen by other players.
/** @type {{ name: string, why: string, when: (facts: Facts) => boolean }[]} */
const POSTURES = [
  { name: 'rebuild', why: 'the spawn is lost', when: (f) => f.economy === 'lost' },
  {
    name: 'defend',
    why: 'hostiles at the spawn, or armed with no ready tower, and no safe mode',
    when: (f) => !(f.protection.ticks > 0) && (f.threat === 'spawn' || (f.threat === 'armed' && f.defense !== 'ready')),
  },
  {
    name: 'fortify',
    why: 'no safe mode and no ready tower',
    when: (f) => !(f.protection.ticks > 0) && f.level >= 3 && f.defense !== 'ready',
  },
  { name: 'grow', why: 'nothing speaks against it', when: () => true },
];

// Both only for this tick. Keyed by the room object, which the game makes anew every tick.
/** @type {WeakMap<Room, { tick: number, facts: Facts }>} */
const known = new WeakMap();
/** @type {WeakMap<Room, { tick: number, facts: Danger }>} */
const endangered = new WeakMap();
/** @type {WeakMap<Room, { tick: number, posture: Posture }>} */
const assessed = new WeakMap();

// Whether this creep can hurt others now. Scouts, miners and haulers can't.
/** @param {Creep} creep */
const armed = (creep) => creep.getActiveBodyparts(ATTACK) + creep.getActiveBodyparts(RANGED_ATTACK) > 0;

// Whether creeps that can dismantle are at the spawn. Any miner has WORK too, so one that is only near it counts once
// the spawn has lost hits or its rampart is under attack. Ramparts are rarely at full hits, so those say nothing.
/**
 * @param {Room} room
 * @param {StructureSpawn} spawn
 * @param {Creep[]} close
 */
function dismantled(room, spawn, close) {
  const workers = close.filter((h) => h.getActiveBodyparts(WORK) > 0);
  if (workers.length === 0) return false;
  if (spawn.hits < spawn.hitsMax || workers.some((h) => spawn.pos.inRangeTo(h, 1))) return true;
  const ramparts = room.find(FIND_MY_STRUCTURES, {
    filter: (s) => s.structureType === STRUCTURE_RAMPART && spawn.pos.isEqualTo(s.pos),
  });
  return ramparts.some(({ id }) => room.getEventLog().some((e) => e.event === EVENT_ATTACK && e.data.targetId === id));
}

// Whether armed hostiles have just killed one of ours in a far home of ours (far.js) without a tower, and whether that
// home can deal with them by itself (outpost.js). Nothing for all other rooms, whose safe mode rule is the usual one.
/** @param {Room} room @param {Facts['defense']} defense */
function raided(room, defense) {
  const record = Memory.settle?.rooms?.[room.name];
  if (!record || (defense !== 'none' && defense !== 'building')) return {};
  const handled = record.handled >= Game.time - 1;
  const hostiles = room.find(FIND_HOSTILE_CREEPS).filter(armed).map(({ id }) => id);
  if (hostiles.length === 0) return { handled };
  const hit = room.getEventLog().flatMap((e) => (e.event === EVENT_ATTACK && hostiles.includes(/** @type {any} */ (e.objectId)) ? [e.data.targetId] : []));
  const fallen = hit.length > 0 && room.find(FIND_TOMBSTONES).some((t) => t.creep.my && hit.includes(t.creep.id));
  return { handled, fallen };
}

/**
 * @param {Room} room
 * @returns {Facts['defense']}
 */
function defenseOf(room) {
  const tower = (s) => s.structureType === STRUCTURE_TOWER;
  /** @type {StructureTower[]} */
  const towers = room.find(FIND_MY_STRUCTURES, { filter: tower });
  if (towers.some((t) => t.store[RESOURCE_ENERGY] >= TOWER_ENERGY_COST)) return 'ready';
  if (towers.length > 0) return 'empty';
  return room.find(FIND_MY_CONSTRUCTION_SITES, { filter: tower }).length > 0 ? 'building' : 'none';
}

/**
 * @param {Room} room
 * @param {StructureSpawn | undefined} spawn
 * @returns {Facts['threat']}
 */
function threatOf(room, spawn) {
  const hostiles = room.find(FIND_HOSTILE_CREEPS);
  if (hostiles.length === 0) return 'none';
  if (spawn) {
    const close = hostiles.filter((h) => spawn.pos.inRangeTo(h, THREAT_RANGE));
    if (close.some(armed) || dismantled(room, spawn, close)) return 'spawn';
  }
  return hostiles.some(armed) ? 'armed' : 'unarmed';
}

// Without survey.survey(): that costs too much for this.
/**
 * @param {Room} room
 * @param {StructureSpawn | undefined} spawn
 * @returns {Facts['economy']}
 */
function economyOf(room, spawn) {
  if (!spawn) return 'lost';
  const creeps = room.find(FIND_MY_CREEPS);
  const sources = (role) => creeps.filter((c) => c.memory.role === role).map((c) => c.memory.source);
  const hauled = sources('hauler');
  if (!sources('miner').some((source) => hauled.includes(source))) return 'starting';
  const container = economy.controllerContainer(room);
  const pile = economy
    .pilesBeside(economy.dropSpot(room))
    .reduce((n, r) => n + r.amount, container ? container.store[RESOURCE_ENERGY] : 0);
  if (pile >= PLENTY) return 'surplus';
  return pile < SPARE_PILE ? 'short' : 'balanced';
}

// The facts about what threatens an owned room, worked out once per tick. Safe mode needs only these, so a failure
// in the economy doesn't stop it.
/**
 * @param {Room} room
 * @returns {Danger}
 */
function danger(room) {
  const cached = endangered.get(room);
  if (cached && cached.tick === Game.time) return cached.facts;
  const { level, safeMode, safeModeAvailable, safeModeCooldown } = room.controller;
  const defense = defenseOf(room);
  /** @type {Danger} */
  const facts = {
    level,
    protection: { ticks: safeMode || 0, charges: safeModeAvailable || 0, cooldown: safeModeCooldown || 0 },
    defense,
    threat: threatOf(room, economy.mainSpawn(room)),
    ...raided(room, defense),
  };
  endangered.set(room, { tick: Game.time, facts });
  return facts;
}

// All facts about an owned room, worked out once per tick.
/**
 * @param {Room} room
 * @returns {Facts}
 */
function read(room) {
  const cached = known.get(room);
  if (cached && cached.tick === Game.time) return cached.facts;
  /** @type {Facts} */
  const facts = { ...danger(room), economy: economyOf(room, economy.mainSpawn(room)), bucket: Game.cpu.bucket };
  known.set(room, { tick: Game.time, facts });
  return facts;
}

// What the facts of this tick ask for.
/**
 * @param {Facts} facts
 * @returns {Posture}
 */
function posture(facts) {
  const { name, why } = POSTURES.find((row) => row.when(facts));
  return { name, why };
}

const rank = (name) => POSTURES.findIndex((row) => row.name === name);

// The posture the colony holds. A safer one counts at once, a less safe one only after WAIT ticks in which the facts
// never asked for the held one. In Memory, so a new upload keeps it.
/**
 * @param {Room} room
 * @returns {Posture}
 */
function assess(room) {
  const done = assessed.get(room);
  if (done && done.tick === Game.time) return done.posture;
  const now = posture(module.exports.read(room));
  Memory.situation = Memory.situation || {};
  let held = Memory.situation[room.name];
  // A name that is no longer in the table holds nothing.
  if (!held || rank(held.name) < 0 || rank(now.name) <= rank(held.name) || Game.time >= held.last + WAIT) {
    held = Memory.situation[room.name] = { ...now, last: Game.time };
  }
  const result = { name: held.name, why: held.why };
  assessed.set(room, { tick: Game.time, posture: result });
  return result;
}

// What assess() gave this tick. Nothing if it didn't, or failed.
/** @param {Room} room */
function current(room) {
  const done = assessed.get(room);
  return done && done.tick === Game.time ? done.posture : undefined;
}

// Whether CPU is there for creeps the colony could do without. Judged by the living creeps and the bucket, never by
// Game.cpu.getUsed(), which is real time in the simulator and never the same twice. In Memory, so a new upload keeps it.
function spends() {
  const { bucket, limit } = Game.cpu;
  const forecast = Object.keys(Game.creeps).length * CREEP_CPU;
  if (bucket >= SPEND_UNTIL && forecast <= limit) {
    if (Game.time < Memory.spending + SPEND_TICKS) return true;
    if (bucket >= SPEND_FROM && forecast <= limit * SPEND_ROOM) {
      Memory.spending = Game.time;
      return true;
    }
  }
  delete Memory.spending;
  return false;
}

// Whether a crew that spending has started is kept complete: only while the bucket is nearly full and the living creeps fit
// into the CPU. spends() starts from fewer creeps than a colony has with that crew, so by it alone the crew would come and go.
/** @param {number} least the bucket it takes */
const sustains = (least) => Game.cpu.bucket >= least && Object.keys(Game.creeps).length * CREEP_CPU <= Game.cpu.limit;

module.exports = { THREAT_RANGE, spends, sustains, armed, danger, read, posture, assess, current };
