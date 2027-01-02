// Decides which creep to build next, and how big. The order is here; what a role wants is in its role.<name>.js.
const economy = require('economy');
const remote = require('remote');
const renew = require('renew');
const settle = require('settle');
const survey = require('survey');
const outpost = require('outpost');
const miner = require('role.miner');
const hauler = require('role.hauler');
const upgrader = require('role.upgrader');
const builder = require('role.builder');
const mineral = require('role.mineral');
const harvester = require('role.harvester');
const delivery = require('delivery');
const carrier = require('role.carrier');
const explorer = require('role.explorer');
const totals = require('totals');
const situation = require('situation');

const STARTED = 10; // energy mined per tick from which haulers are sized for a full spawn
// Every action costs the same CPU whatever the size of the creep, so home haulers are few: a source's need is split
// evenly over as few as a full spawn can pay for.
const SPLIT_CAPACITY = 650; // energy capacity from which this is done
const WAITING = ['upgrader', 'builder']; // home roles that wait for a reservation about to run out
const PLENTY = 1000; // energy waiting at the controller, with remote income, for more builders and all upgraders

const SHED_BUCKET = 7000; // the least with which a colony with as many rooms as its CPU can feed keeps all crews for the neighbors

// What a creep can leave out while the last extensions are empty, and the most energy that may be short for it.
const SPARE_PARTS = { remoteMiner: [CARRY], upgrader: [WORK], remoteHauler: [CARRY, MOVE], hauler: [CARRY, MOVE] };
const SHORT_BY = 100;

/** @param {Room} room */
function run(room) {
  delivery.fed(room);
  // One order per tick, at the first free spawn. The creeps that are still spawning count as alive in the next one.
  const spawns = remote.orderingSpawns(room);
  const spawn = spawns.find((s) => !s.spawning);
  if (!spawn) {
    if (spawns.length > 0) totals.spawnDoes(room.name, Memory.creeps?.[spawns[0].spawning.name]?.role);
    return;
  }
  // A young home under a raid orders its fighter before all else, and nothing that would be born into the raid (#400).
  const raid = outpost.order(room);
  if (raid.body) {
    totals.spawnDoes(room.name, 'fighter');
    if (spawn.spawnCreep(raid.body, `fighter-${Game.time}`, { memory: { role: 'fighter', guards: room.name } }) !== OK) return;
    outpost.ordered(room);
    return totals.spawned(raid.body);
  }
  if (raid.waits) return;
  const capacity = economy.reachableCapacity(room);
  const abroad = remote.survey(room);
  const carried = carrier.income(room);
  const income = abroad.sources.reduce((n, s) => n + s.income, 0) + carried;
  const seen = survey.survey(room, economy.mainSpawn(room));
  const several = Object.keys(Game.rooms || {}).filter(remote.owned).length > 1;
  const home = nextCreep({ ...seen, remoteIncome: income, carried, several, unprotected: seen.towerSite && unprotected(room) }, capacity);
  // Home comes first, also while its next creep is not affordable yet. Only an upgrader for the second row waits for the
  // second room and the neighbors: ordered before them, it let reservations run out (#153).
  // With several rooms upgraders and builders wait for a reservation that runs out too: it is half of what a room gives,
  // and at live three of a second home's lapsed in one hour (#269).
  const held = several && home && WAITING.includes(home.role) ? remote.renewal(abroad, capacity) : null;
  const first = home && !home.rear && !held;
  const settling = first || held ? null : settle.nextCreep(room);
  // One explorer costs 50 energy, and behind the remote creeps a spawn that is always busy would never order it.
  const looking = first || held || settling ? null : explorer.next(room);
  const away = first || looking ? null : held || settling || nextAbroad(room, abroad, capacity) || carrier.next(room);
  const own = looking || away || home || mineral.next(room, capacity);
  // Nothing to order here: the spawn may build a hauler for another home.
  const helping = own ? null : remote.help(room);
  // Last of all the third ring, which only CPU to spare pays for.
  const ring = own || helping ? null : remote.nextRing(abroad, capacity);
  const sent = away || ring;
  // Only with several rooms of ours: with one, maps 1 to 3 from level 1 fell to 489,017, under 496,411 (#254).
  const next = several ? fit(own || helping || ring, room.energyAvailable) : own || helping;
  // Renewing waits for everything but a remote hauler, also for what can't be paid yet.
  if ((!next || next.role === 'remoteHauler') && renew.serve(spawn, abroad)) return totals.spawnDoes(room.name, 'renewing');
  // Not affordable yet: spawnCreep refuses, and the same choice comes up again next tick.
  if (!next || next.body.length === 0) return;
  totals.spawnDoes(room.name, next.role);
  const memory = Object.assign(
    { role: next.role, working: false },
    next.source && { source: next.source },
    sent && { home: sent.home || room.name, room: sent.room },
    // A fighter lent to a young home: it walks our way there first (remote.act).
    away && away.home && { from: room.name },
    helping && { home: helping.home, room: helping.room },
    settling && settling.as && { settles: settling.settles, as: settling.as },
  );
  const result = spawn.spawnCreep(next.body, `${next.role}-${Game.time}`, { memory });
  if (result === OK && !sent && next.role === 'harvester' && room.controller.level > 1) delivery.supplyLost(room);
  if (sent && result === OK) (settling ? settle : remote).ordered(sent.home || room.name, sent);
  if (result === OK) totals.spawned(next.body);
}

// With as many rooms as the CPU can feed, a new crew for a neighbor is ordered only while CPU is spent on purpose. What is
// at work is kept up, but with more creeps than the CPU feeds, or below SHED_BUCKET, no miner that died is replaced: its source
// rests. A young third home needs up to 27 small haulers of its own, more than 20 CPU feed beside all the neighbors, and by the
// bucket alone that was seen too late: it fell to 4,367 (#354).
/** @param {ReturnType<typeof remote.survey>} abroad */
function braked(abroad) {
  if (!remote.crowded() || situation.spends()) return abroad;
  const keeps = situation.sustains(SHED_BUCKET);
  const sources = abroad.sources.filter((s) => s.miners > 0 || (keeps && s.due));
  const rooms = new Set(sources.map((s) => s.room));
  return { ...abroad, sources, reservations: abroad.reservations.filter((r) => r.given || rooms.has(r.room)) };
}

// The next creep for the neighbors, behind the brake. In a crowded colony remote.js hears whether the brake alone keeps a
// miner from being ordered now. Another order before that miner tells neither.
/**
 * @param {Room} room
 * @param {ReturnType<typeof remote.survey>} abroad
 * @param {number} capacity
 */
function nextAbroad(room, abroad, capacity) {
  const left = braked(abroad);
  if (remote.crowded() && !remote.cramped()) {
    const kept = new Set(left.sources.map((s) => s.id));
    const free = kept.size < abroad.sources.length ? remote.nextCreep(abroad, capacity) : null;
    if (!free) remote.rests(room.name, false);
    else if (free.role === 'remoteMiner' && !kept.has(free.source)) remote.rests(room.name, true);
  }
  return remote.nextCreep(left, capacity);
}

// An order for a full spawn doesn't wait for its last extension: the creep comes a little smaller. The order itself
// comes back when it can be paid, or can't be cut enough.
/**
 * @param {{ role: string, body: BodyPartConstant[] } & Record<string, any> | null | undefined} next
 * @param {number} energy
 */
function fit(next, energy) {
  const parts = next && SPARE_PARTS[next.role];
  if (!parts) return next;
  const cost = (body) => body.reduce((n, part) => n + BODYPART_COST[part], 0);
  const short = cost(next.body) - energy;
  if (short <= 0 || short > SHORT_BY) return next;
  const body = [...next.body];
  while (cost(body) > energy) {
    // The bigger miner for a reserved source gives up a WORK once it has no spare CARRY: never below 5, as fewer is too
    // small for the source and would be ordered again.
    const count = (type) => body.filter((p) => p === type).length;
    const big = next.role === 'remoteMiner' && count(WORK) > 5 && count(CARRY) < 2;
    for (const part of big ? [WORK] : parts) {
      if (count(part) < 2) return next;
      body.splice(body.lastIndexOf(part), 1);
    }
  }
  return { ...next, body };
}

// No safe mode and no tower yet. If the facts can't be read, the orders are the usual ones.
/** @param {Room} room */
function unprotected(room) {
  if (room.controller.safeMode) return false;
  try {
    return situation.danger(room).defense === 'building';
  } catch (error) {
    console.log(`spawning: ${error.stack || error}`);
    return false;
  }
}

// colony comes from survey.survey(). Bodies are sized for a full spawn, so something must always be
// bringing energy in. That is what the first rule guarantees.
/**
 * @param {ReturnType<typeof survey.survey> & { remoteIncome?: number, carried?: number, several?: boolean, unprotected?: boolean }} colony
 * @param {number} capacity
 */
function nextCreep(colony, capacity) {
  const supplied = colony.sources.some((s) => s.energyPerTick > 0 && s.carry > 0);
  const restart = harvester.restart(colony, supplied);
  if (restart) return restart;

  const mined = colony.sources.reduce((n, s) => n + s.energyPerTick, 0);
  // Until there is a real income, waiting for a full spawn costs more than small haulers do.
  const budget = mined < STARTED ? Math.min(capacity, Math.max(100, colony.energy)) : capacity;
  // Miners too: one for a full spawn would wait for energy that nobody brings yet. 300 the spawn reaches by itself.
  const able = mined < STARTED ? Math.min(capacity, Math.max(300, colony.energy)) : capacity;
  const split = mined >= STARTED && capacity >= SPLIT_CAPACITY;
  for (const s of colony.sources) {
    // With one open tile a small miner would keep the full one out for its whole life.
    const size = s.maxMiners > 1 ? able : capacity;
    const next =
      miner.first(s, supplied, size, budget) ||
      builder.firstTower(colony, capacity, supplied) ||
      hauler.next(s, budget, split, capacity, colony.several) ||
      miner.more(s, size) ||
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

module.exports = { run, nextCreep, fit, braked };
