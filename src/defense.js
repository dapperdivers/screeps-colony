// Safe mode when a hostile that can fight gets close to the spawn.
function run(room) {
  const spawn = room.find(FIND_MY_SPAWNS)[0];
  if (!spawn) return;
  const threats = spawn.pos.findInRange(FIND_HOSTILE_CREEPS, 8, {
    filter: (c) => c.getActiveBodyparts(ATTACK) + c.getActiveBodyparts(RANGED_ATTACK) > 0,
  });
  const c = room.controller;
  if (threats.length > 0 && c.safeModeAvailable > 0 && !c.safeMode && !c.safeModeCooldown) c.activateSafeMode();
}

module.exports = { run };
