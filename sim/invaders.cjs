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

const CORE_EVERY = 500; // ticks between two cores

/**
 * Puts a level 0 core into one neighbor after the other, as a stronghold nearby does: the first `from` ticks from now, the
 * next every CORE_EVERY ticks, until each neighbor with a controller nobody owns has had one. The server's own
 * expandStronghold also reads the stronghold's room, which lies outside the map, so this inserts what it would.
 * @param {import('./server.cjs').InProcessServer} server
 * @param {string} seed
 * @param {string[]} neighbors
 * @param {number} from
 * @returns {Promise<{ result: () => { coresKilled: number, coreTicks: number } }>} the cores that are gone again, and the
 *   ticks that invaders held a neighbor's reservation, summed over the neighbors
 */
async function addCores(server, seed, neighbors, from) {
  const { db } = server.common.storage;
  const utils = require('@screeps/backend/lib/utils');
  const C = require('@screeps/common/lib/constants');
  const rng = random(`${seed}/cores`);
  const before = server.afterTick;
  const waiting = [...neighbors].sort();
  let ticks = 0;
  let placed = 0;
  let standing = 0;
  let coreTicks = 0;

  async function place() {
    while (waiting.length) {
      const room = waiting.shift();
      const objects = await db['rooms.objects'].find({ room });
      const controller = objects.find((o) => o.type === 'controller');
      if (!controller || controller.user || objects.some((o) => o.type === 'invaderCore')) continue;
      const original = Math.random;
      Math.random = rng;
      let pos;
      try {
        const [low, high] = [(v) => Math.max(1, v - 5), (v) => Math.min(48, v + 5)];
        pos = await utils.findFreePos(room, 1, { x1: low(controller.x), x2: high(controller.x), y1: low(controller.y), y2: high(controller.y) });
      } catch {
        continue; // no free tile: the server leaves such a room alone too
      } finally {
        Math.random = original;
      }
      // Without a strongholdId it would keep its room active, which the real one doesn't.
      await db['rooms.objects'].insert({ type: 'invaderCore', level: 0, room, x: pos.x, y: pos.y, user: '2', hits: C.INVADER_CORE_HITS, hitsMax: C.INVADER_CORE_HITS, strongholdId: `${seed}-cores`, effects: [] });
      await utils.activateRoom(room);
      placed++;
      return;
    }
  }

  server.afterTick = async () => {
    if (before) await before();
    ticks++;
    if (ticks >= from && (ticks - from) % CORE_EVERY === 0) await place();
    if (!placed) return;
    const now = await server.world.gameTime;
    const objects = await db['rooms.objects'].find({ $and: [{ room: { $in: neighbors } }, { type: { $in: ['invaderCore', 'controller'] } }] });
    standing = objects.filter((o) => o.type === 'invaderCore').length;
    coreTicks += objects.filter((o) => o.reservation && o.reservation.user === '2' && o.reservation.endTime > now).length;
  };
  return { result: () => ({ coresKilled: placed - standing, coreTicks }) };
}

module.exports = { CORE_EVERY, addCores, addInvaders };
