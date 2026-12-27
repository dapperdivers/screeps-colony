// What every simulation needs, whichever bot plays: a bot's code from disk, and a generated map in the server.
const fs = require('fs');
const path = require('path');
const { TerrainMatrix } = require('screeps-server-mockup');
const { HOME } = require('./map.cjs');

function loadModules(dir) {
  const modules = {};
  for (const f of fs.readdirSync(dir)) {
    if (f.endsWith('.js')) modules[path.basename(f, '.js')] = fs.readFileSync(path.join(dir, f), 'utf8');
  }
  return modules;
}

// The home room and its neighbors, as generated from the seed.
async function buildMap(world, map) {
  for (const [room, { terrain, objects }] of Object.entries(map.rooms)) {
    await world.addRoom(room);
    await world.setTerrain(room, TerrainMatrix.unserialize(terrain));
    for (const { type, x, y } of objects) {
      // A source in a room nobody owns holds half as much.
      const energy = room === HOME ? 3000 : 1500;
      const attributes = {
        source: { energy, energyCapacity: energy, ticksToRegeneration: 300 },
        controller: { level: 0 },
        mineral: { mineralType: 'H', density: 3, mineralAmount: 70000 },
      }[type];
      await world.addRoomObject(room, type, x, y, attributes);
    }
  }
}

module.exports = { buildMap, loadModules };
