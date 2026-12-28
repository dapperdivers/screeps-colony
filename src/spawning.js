// Decides which creep to build next, and how big.
const economy = require('economy');
const remote = require('remote');
const roads = require('roads');

const MAX_BUILDERS = 4;
const TOWER_BUILDERS = 3; // while a tower is unbuilt
const SPARE_PILE = 200; // energy waiting at the controller that justifies one more upgrader
const SITE_UPGRADERS = 4; // upgraders at most while a site is open
const TOWER_UPGRADERS = 2; // and while that is a tower, which has to stand before the first raid
const STARTED = 10; // energy mined per tick from which haulers are sized for a full spawn
// Every action costs the same CPU whatever the size of the creep, so home haulers are few: a source's need is split
// evenly over as few as a full spawn can pay for.
const SPLIT_CAPACITY = 800; // energy capacity from which this is done
const PLENTY = 1000; // energy waiting at the controller that is enough for builders and all upgraders, with remote income
const UNIT = [WORK, CARRY, MOVE]; // 200 energy
// 300 energy. Builders spend their time walking, so they carry two loads for each WORK.
const CARRYING_UNIT = [WORK, CARRY, CARRY, MOVE, MOVE];
const MAX_UNITS = 3;

/** @param {Room} room */
function run(room) {
  const spawn = room.find(FIND_MY_SPAWNS).find((s) => !s.spawning);
  if (!spawn) return;
  const capacity = room.energyCapacityAvailable;
  const abroad = remote.survey(room);
  const income = abroad.sources.reduce((n, s) => n + s.income, 0);
  const colony = economy.survey(room, spawn);
  const sources = colony.sources.map((s) => {
    const { perMove, slower } = roads.haulage(room.name, s.id);
    return { ...s, perMove, distance: s.distance * slower };
  });
  const home = nextCreep({ ...colony, sources, remoteIncome: income }, capacity);
  // Home comes first, also while its next creep is not affordable yet.
  // With a surplus at the controller more income is of no use yet, so roads come before more remote creeps.
  const road = home ? null : roads.nextCreep(room, colony.pile);
  const away = home || road ? null : remote.nextCreep(abroad, capacity);
  const next = home || road || away;
  // Not affordable yet: spawnCreep refuses, and the same choice comes up again next tick.
  if (!next || next.body.length === 0) return;
  const memory = Object.assign(
    { role: next.role, working: false },
    'source' in next && next.source && { source: next.source },
    road && { home: room.name },
    away && { home: room.name, room: away.room },
  );
  const result = spawn.spawnCreep(next.body, `${next.role}-${Game.time}`, { memory });
  if (away && result === OK) remote.ordered(room.name, away);
}

// colony comes from economy.survey(). Bodies are sized for a full spawn, so something must always be
// bringing energy in. That is what the first rule guarantees.
/**
 * @param {ReturnType<typeof economy.survey> & { remoteIncome?: number, sources: { perMove?: number }[] }} colony
 * @param {number} capacity
 */
function nextCreep(colony, capacity) {
  // No energy arrives unless one source has both a miner and a hauler. The harvester does both jobs for 200 energy,
  // which the spawn regenerates by itself, so the colony restarts from nothing.
  const supplied = colony.sources.some((s) => s.energyPerTick > 0 && s.carry > 0);
  if (!supplied && colony.harvesters === 0) return { role: 'harvester', body: UNIT };

  const mined = colony.sources.reduce((n, s) => n + s.energyPerTick, 0);
  // Until there is a real income, waiting for a full spawn costs more than small haulers do.
  const budget = mined < STARTED ? Math.min(capacity, Math.max(100, colony.energy)) : capacity;
  const split = mined >= STARTED && capacity >= SPLIT_CAPACITY;
  for (const s of colony.sources) {
    if (s.miners === 0) {
      const energy = supplied ? capacity : Math.max(200, budget); // the first one can be small too
      return { role: 'miner', source: s.id, body: economy.minerBody(energy) };
    }
    const need = economy.carryNeeded(s.distance, s.energyPerTick);
    if (need > s.carry) {
      // A road hauler carries two CARRY for each MOVE, so the biggest one the spawn can pay for is another size.
      const biggest = economy.haulerBody(capacity, Infinity, s.perMove).filter((p) => p === CARRY).length;
      const size = split ? Math.ceil(need / Math.ceil(need / biggest)) : need - s.carry;
      return { role: 'hauler', source: s.id, body: economy.haulerBody(budget, size, s.perMove) };
    }
    if (s.missingWork > 0 && s.miners < s.maxMiners) {
      return { role: 'miner', source: s.id, body: economy.minerBody(capacity, s.missingWork) };
    }
    // Without its tower the colony has no defense, so these don't wait for the second source. The cheap body gets
    // them started sooner: with the other one the raid scenario arrives before the tower is up.
    if (colony.towerSite && colony.builders < TOWER_BUILDERS) return { role: 'builder', body: bodyFor(capacity, UNIT) };
  }
  if (colony.upgraders === 0) return { role: 'upgrader', body: economy.upgraderBody(capacity) };
  if (colony.hasSites && colony.builders < MAX_BUILDERS) return { role: 'builder', body: bodyFor(capacity, CARRYING_UNIT) };
  // While something is being built, the builders get the energy that more upgraders would take. Remote mining can bring
  // more than they use, and what doesn't fit into the container decays. A tower site keeps its limit even then.
  const plenty = colony.remoteIncome > 0 && colony.pile >= PLENTY;
  const siteMost = colony.hasSites && !plenty ? SITE_UPGRADERS : colony.places;
  const most = Math.min(colony.towerSite ? TOWER_UPGRADERS : siteMost, colony.places);
  const income = mined + (colony.remoteIncome || 0);
  if (colony.pile >= SPARE_PILE && colony.upgraderWork < income && colony.upgraders < most) {
    return { role: 'upgrader', body: economy.upgraderBody(capacity) };
  }
  return null;
}

/**
 * @param {number} energy
 * @param {BodyPartConstant[]} unit
 */
function bodyFor(energy, unit) {
  const cost = unit.reduce((n, part) => n + (part === WORK ? 100 : 50), 0);
  const units = Math.min(Math.floor(energy / cost), MAX_UNITS);
  let body = [];
  for (let i = 0; i < units; i++) body = body.concat(unit);
  return body;
}

module.exports = { run, nextCreep, bodyFor };
