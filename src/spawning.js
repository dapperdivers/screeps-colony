// Decides which creep to build next, and how big. The order is here; what a role wants is in its role.<name>.js.
const economy = require('economy');
const remote = require('remote');
const renew = require('renew');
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
const PLENTY = 1000; // energy waiting at the controller, with remote income, for more builders and all upgraders

/** @param {Room} room */
function run(room) {
  // One order per tick, at the first free spawn. The creeps that are still spawning count as alive in the next one.
  const spawns = remote.orderingSpawns(room);
  let spawn = spawns.find((s) => !s.spawning);
  if (!spawn) return;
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
  // Renewing waits for everything but a remote hauler, also for what can't be paid yet.
  // Haulers wait at the main spawn, so only that one renews, and a hauler that is due goes to another.
  if (!next || next.role === 'remoteHauler') {
    const main = economy.mainSpawn(room);
    if (spawns.includes(main) && !main.spawning && renew.serve(main, abroad)) {
      spawn = spawns.find((s) => s !== main && !s.spawning);
      if (!spawn) return;
    }
  }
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
