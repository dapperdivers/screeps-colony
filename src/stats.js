const situation = require('situation');

// The numbers the simulator and the analyst knight read. Keep the shape stable.
function run() {
  const rooms = {};
  for (const name in Game.rooms) {
    const room = Game.rooms[name];
    if (!room.controller || !room.controller.my) continue;
    const posture = situation.current(room);
    rooms[name] = {
      rcl: room.controller.level,
      progress: room.controller.progress,
      energy: room.energyAvailable,
      capacity: room.energyCapacityAvailable,
      hostiles: room.find(FIND_HOSTILE_CREEPS).length,
      posture: posture && posture.name,
      why: posture && posture.why,
    };
  }
  Memory.stats = {
    tick: Game.time,
    cpu: Game.cpu.getUsed(),
    bucket: Game.cpu.bucket,
    creeps: Object.keys(Game.creeps).length,
    rooms,
  };
}

module.exports = { run };
