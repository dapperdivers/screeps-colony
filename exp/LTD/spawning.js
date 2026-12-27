// Decides which creep to build next, and how big.
const economy = require('economy');

const MAX_BUILDERS = 4;
const TOWER_BUILDERS = 3; // while a tower is unbuilt
const SPARE_PILE = 200; // energy waiting at the controller that justifies one more upgrader
const UNIT = [WORK, CARRY, MOVE]; // 200 energy
const UNIT_COST = 200;
const MAX_UNITS = 4;

/** @param {Room} room */
function run(room) {
  const spawn = room.find(FIND_MY_SPAWNS).find((s) => !s.spawning);
  if (!spawn) return;
  const next = nextCreep(economy.survey(room, spawn), room.energyCapacityAvailable);
  // Not affordable yet: spawnCreep refuses, and the same choice comes up again next tick.
  if (!next || next.body.length === 0) return;
  const memory = Object.assign({ role: next.role, working: false }, next.source && { source: next.source });
  spawn.spawnCreep(next.body, `${next.role}-${Game.time}`, { memory });
}

// colony comes from economy.survey(). Bodies are sized for a full spawn, so something must always be
// bringing energy in. That is what the first rule guarantees.
/**
 * @param {ReturnType<typeof economy.survey>} colony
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
    // Without its tower the colony has no defense, so these don't wait for the second source.
    if (colony.towerSite && colony.builders < TOWER_BUILDERS) return { role: 'builder', body: bodyFor(capacity) };
  }
  if (colony.hasSites && colony.builders < MAX_BUILDERS) return { role: 'builder', body: bodyFor(capacity) };
  for (const s of colony.sources) {
    if (s.missingWork > 0 && (colony.level > 1) && s.miners < s.maxMiners) {
      return { role: 'miner', source: s.id, body: economy.minerBody(capacity, capacity >= 550 ? 5 : s.missingWork) };
    }
  }
  const mined = colony.sources.reduce((n, s) => n + s.energyPerTick, 0);
  // Builders without a site stand beside the upgraders and take the same places.
  const standing = colony.upgraders + (colony.hasSites ? 0 : colony.builders);
  if (colony.pile >= SPARE_PILE && colony.upgraderWork < mined && standing < colony.places) {
    return { role: 'upgrader', body: economy.upgraderBody(capacity) };
  }
  return null;
}

function bodyFor(energy) {
  const units = Math.min(Math.floor(energy / 300), 3);
  let body = [];
  for (let i = 0; i < units; i++) body = body.concat([WORK, CARRY, CARRY, MOVE, MOVE]);
  return body;
}

module.exports = { run, nextCreep, bodyFor };
