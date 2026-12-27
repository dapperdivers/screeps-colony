// Decides which creep to build next, and how big.
const economy = require('economy');
const remote = require('remote');

const MAX_BUILDERS = 4;
const TOWER_BUILDERS = 3; // while a tower is unbuilt
const SPARE_PILE = 200; // energy waiting at the controller that justifies one more upgrader
const SITE_UPGRADERS = 2; // upgraders at most while a site is open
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
  const home = nextCreep({ ...economy.survey(room, spawn), remoteIncome: income }, capacity);
  // Home comes first, also while its next creep is not affordable yet.
  const away = home ? null : remote.nextCreep(abroad, capacity);
  const next = home || away;
  // Not affordable yet: spawnCreep refuses, and the same choice comes up again next tick.
  if (!next || next.body.length === 0) return;
  const memory = Object.assign(
    { role: next.role, working: false },
    next.source && { source: next.source },
    away && { home: room.name, room: away.room },
  );
  const result = spawn.spawnCreep(next.body, `${next.role}-${Game.time}`, { memory });
  if (away && result === OK) remote.ordered(room.name, away);
}

// colony comes from economy.survey(). Bodies are sized for a full spawn, so something must always be
// bringing energy in. That is what the first rule guarantees.
/**
 * @param {ReturnType<typeof economy.survey> & { remoteIncome?: number }} colony
 * @param {number} capacity
 */
function nextCreep(colony, capacity) {
  // No energy arrives unless one source has both a miner and a hauler. The harvester does both jobs for 200 energy,
  // which the spawn regenerates by itself, so the colony restarts from nothing.
  const supplied = colony.sources.some((s) => s.energyPerTick > 0 && s.carry > 0);
  if (!supplied && colony.harvesters === 0) return { role: 'harvester', body: UNIT };

  for (const s of colony.sources) {
    if (s.miners === 0) return { role: 'miner', source: s.id, body: economy.minerBody(capacity) };
    const missing = economy.carryNeeded(s.distance, s.energyPerTick) - s.carry;
    if (missing > 0) return { role: 'hauler', source: s.id, body: economy.haulerBody(capacity, missing) };
    if (colony.upgraders === 0) return { role: 'upgrader', body: economy.upgraderBody(capacity) };
    // Without its tower the colony has no defense, so these don't wait for the second source. The cheap body gets
    // them started sooner: with the other one the raid scenario arrives before the tower is up.
    if (colony.towerSite && colony.builders < TOWER_BUILDERS) return { role: 'builder', body: bodyFor(capacity, UNIT) };
  }
  if (colony.hasSites && colony.builders < MAX_BUILDERS) return { role: 'builder', body: bodyFor(capacity, CARRYING_UNIT) };
  // Level 1 needs only 200 energy, and more miners there would keep it all in the spawn.
  for (const s of colony.level > 1 ? colony.sources : []) {
    if (s.missingWork > 0 && s.miners < s.maxMiners) {
      return { role: 'miner', source: s.id, body: economy.minerBody(capacity, s.missingWork) };
    }
  }
  const mined = colony.sources.reduce((n, s) => n + s.energyPerTick, colony.remoteIncome || 0);
  // While something is being built, the builders get the energy that more upgraders would take. Remote mining can bring
  // more than they use, and what doesn't fit into the container decays.
  const plenty = colony.remoteIncome > 0 && colony.pile >= PLENTY;
  const allowed = colony.hasSites && !plenty ? Math.min(SITE_UPGRADERS, colony.places) : colony.places;
  if (colony.pile >= SPARE_PILE && colony.upgraderWork < mined && colony.upgraders < allowed) {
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
