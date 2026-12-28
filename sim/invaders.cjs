// The game's own invaders. The official server sends them into a room once enough energy was harvested there, which
// happens outside the engine, so the mockup never does it. This runs the server's own code for it (genInvaders in
// @screeps/backend) with seeded random numbers: the same colony on the same map meets the same invaders.
const { random } = require('./random.cjs');

// The server checks every five minutes. The official one runs a tick in about three seconds.
const EVERY = 100;

const sector = (room) => room.replace(/^([WE]\d*)\d([NS]\d*)\d$/, '$15$25');

/**
 * Lets invaders into the world's rooms from now on.
 * @param {import('./server.cjs').InProcessServer} server connected, with all its rooms
 * @param {string} seed
 */
async function addInvaders(server, seed) {
  const { db } = server.common.storage;
  const { config } = server.common.configManager;
  // These two register themselves on the shared config when they load.
  require('@screeps/backend/lib/cronjobs');
  const utils = require('@screeps/backend/lib/utils');
  const [, genInvaders] = config.cronjobs.genInvaders;

  // Invaders only come while their stronghold stands somewhere in the sector. Ours stands in a room outside the map.
  const names = (await db.rooms.find({})).map((r) => r._id);
  for (const room of new Set(names.map(sector))) {
    if (names.includes(room)) throw new Error(`${room} is the invaders' room, so it can't be part of the map`);
    await db['rooms.objects'].insert({ type: 'invaderCore', level: 1, room, x: 25, y: 25, user: '2' });
  }

  // On the server this runs beside the game and skips rooms that are being processed. Here it runs between two ticks.
  utils.getActiveRooms = async () => [];
  const rng = random(`${seed}/invaders`);
  let ticks = 0;
  server.afterTick = async () => {
    if (++ticks % EVERY) return;
    const original = Math.random;
    Math.random = rng;
    try {
      await genInvaders();
    } finally {
      Math.random = original;
    }
  };
}

module.exports = { EVERY, addInvaders };
