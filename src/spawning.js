// Decides which creep to build next, and how big. The order is here; what a role wants is in its role.<name>.js.
const economy = require('economy');
const remote = require('remote');
const settle = require('settle');
const survey = require('survey');
const miner = require('role.miner');
const hauler = require('role.hauler');
const upgrader = require('role.upgrader');
const builder = require('role.builder');
const mineral = require('role.mineral');
const harvester = require('role.harvester');

const STARTED = 10; // energy mined per tick from which haulers are sized for a full spawn
// Every action costs the same CPU whatever the size of the creep, so home haulers are few: a source's need is split
// evenly over as few as a full spawn can pay for.
const SPLIT_CAPACITY = 650; // energy capacity from which this is done
const LOAD_TICKS = 1000; // the busy share of a spawn is averaged over about this many ticks
const SHORT_LOAD = 0.85; // busy share from which time is short: about 0.98 beside wide maps, 0.67 without them (#195)
const PLENTY = 1000; // energy waiting at the controller, with remote income, for more builders and all upgraders

/** @param {Room} room */
function run(room) {
  // One order per tick, at the first free spawn. The creeps that are still spawning count as alive in the next one.
  const spawns = economy.workingSpawns(room);
  const short = spawns.length > 1 && shortOfTime(room, spawns[0]);
  const spawn = spawns.find((s) => !s.spawning);
  // Another spawn than the first orders only while time is short: elsewhere its creeps cost more than they bring.
  if (!spawn || (spawn !== spawns[0] && !short)) return;
  const capacity = room.energyCapacityAvailable;
  const abroad = remote.survey(room);
  const income = abroad.sources.reduce((n, s) => n + s.income, 0);
  const home = nextCreep({ ...survey.survey(room, economy.mainSpawn(room)), remoteIncome: income }, capacity);
  // Home comes first, also while its next creep is not affordable yet. Only an upgrader for the second row waits for the
  // second room and the neighbors: ordered before them, it let reservations run out (#153).
  const first = home && !home.rear;
  const settling = first ? null : settle.nextCreep(room);
  const away = first ? null : settling || remote.nextCreep(abroad, capacity);
  const own = away || home || mineral.next(room, capacity);
  // Nothing to order here: the spawn may build a hauler for another home.
  const helping = own ? null : remote.help(room);
  const next = own || helping;
  // Not affordable yet: spawnCreep refuses, and the same choice comes up again next tick.
  if (!next || next.body.length === 0) return;
  const memory = Object.assign(
    { role: next.role, working: false },
    next.source && { source: next.source },
    away && { home: room.name, room: away.room },
    helping && { home: helping.home, room: helping.room },
    settling && settling.as && { settles: settling.settles, as: settling.as },
  );
  const result = spawn.spawnCreep(next.body, `${next.role}-${Game.time}`, { memory });
  if (away && result === OK) (settling ? settle : remote).ordered(room.name, away);
}

// Whether the first spawn has been busy nearly all of the time lately: then it delays orders, and another one pays.
/**
 * @param {Room} room
 * @param {StructureSpawn} first
 */
function shortOfTime(room, first) {
  const home = Memory.homes && Memory.homes[room.name];
  if (!home) return false;
  home.load = (home.load || 0) + ((first.spawning ? 1 : 0) - (home.load || 0)) / LOAD_TICKS;
  return home.load > SHORT_LOAD;
}

// colony comes from survey.survey(). Bodies are sized for a full spawn, so something must always be
// bringing energy in. That is what the first rule guarantees.
/**
 * @param {ReturnType<typeof survey.survey> & { remoteIncome?: number }} colony
 * @param {number} capacity
 */
function nextCreep(colony, capacity) {
  const supplied = colony.sources.some((s) => s.energyPerTick > 0 && s.carry > 0);
  const restart = harvester.restart(colony, supplied);
  if (restart) return restart;

  const mined = colony.sources.reduce((n, s) => n + s.energyPerTick, 0);
  // Until there is a real income, waiting for a full spawn costs more than small haulers do.
  const budget = mined < STARTED ? Math.min(capacity, Math.max(100, colony.energy)) : capacity;
  const split = mined >= STARTED && capacity >= SPLIT_CAPACITY;
  for (const s of colony.sources) {
    const next =
      miner.first(s, supplied, capacity, budget) ||
      hauler.next(s, budget, split, capacity) ||
      miner.more(s, capacity) ||
      builder.forTower(colony, capacity);
    if (next) return next;
  }
  // More than the colony spends waits at the controller: worth more builders, and all the upgraders beside them.
  const plenty = colony.remoteIncome > 0 && colony.pile >= PLENTY;
  return (
    upgrader.first(colony, capacity) ||
    builder.more(colony, capacity, plenty) ||
    upgrader.more(colony, capacity, mined, plenty)
  );
}

module.exports = { run, nextCreep };
