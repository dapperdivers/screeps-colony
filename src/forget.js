// Forgets what the colony keeps about rooms it no longer owns, so that a respawn starts clean. Memory.remote, Memory.homes,
// Memory.situation, Memory.market and Memory.roads are keyed by room name. A room we lost keeps its records only while a creep from it still lives:
// remote.js reads Memory.remote[home] for each of them, and would throw or recreate the record without it.
// Runs every tick, even when the colony owns no room at all.

/** @param {string} name */
const owned = (name) => Boolean(Game.rooms[name] && Game.rooms[name].controller && Game.rooms[name].controller.my);

/** @param {string} home */
function creepsFrom(home) {
  return Object.values(Game.creeps).some((creep) => creep.memory.home === home);
}

module.exports.run = function () {
  if (Memory.remote) {
    for (const home of Object.keys(Memory.remote)) {
      if (!owned(home) && !creepsFrom(home)) delete Memory.remote[home];
    }
  }
  for (const key of ['homes', 'situation', 'market', 'roads']) {
    if (!Memory[key]) continue;
    for (const name of Object.keys(Memory[key])) {
      if (!owned(name)) delete Memory[key][name];
    }
  }
};
