// Decides which creep to build next, and how big.
const TARGETS = { harvester: 4, upgrader: 3, builder: 2 };
const UNIT = [WORK, CARRY, MOVE]; // 200 energy
const UNIT_COST = 200;
const MAX_UNITS = 4;

function run(room) {
  const spawn = room.find(FIND_MY_SPAWNS).find((s) => !s.spawning);
  if (!spawn) return;

  const count = { harvester: 0, upgrader: 0, builder: 0 };
  for (const creep of room.find(FIND_MY_CREEPS)) count[creep.memory.role]++;

  const role = nextRole(count, room.find(FIND_MY_CONSTRUCTION_SITES).length > 0);
  if (!role) return;

  // With no harvesters left, build whatever is affordable now, or the colony starves.
  const budget = count.harvester === 0 ? room.energyAvailable : room.energyCapacityAvailable;
  const body = bodyFor(budget);
  if (body.length === 0) return;
  spawn.spawnCreep(body, `${role}-${Game.time}`, { memory: { role, working: false } });
}

function nextRole(count, hasSites) {
  if (count.harvester < 2) return 'harvester';
  if (count.upgrader < 1) return 'upgrader';
  if (count.harvester < TARGETS.harvester) return 'harvester';
  if (hasSites && count.builder < TARGETS.builder) return 'builder';
  if (count.upgrader < TARGETS.upgrader) return 'upgrader';
  return null;
}

function bodyFor(energy) {
  const units = Math.min(Math.floor(energy / UNIT_COST), MAX_UNITS);
  let body = [];
  for (let i = 0; i < units; i++) body = body.concat(UNIT);
  return body;
}

module.exports = { run, nextRole, bodyFor };
