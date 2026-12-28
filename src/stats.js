const situation = require('situation');

// The numbers the simulator and the analyst knight read. Keep the shape stable.

// The energy counts are the slow part, so they are taken every COUNT_EVERY ticks and
// copied from the last row in between.
const COUNT_EVERY = 10;

// Energy on the ground in a room, and energy kept in its containers and our own storage.
// A pile decays by ceil(amount / 1000) per tick, so decay is summed per pile.
function energyIn(room) {
  let ground = 0;
  let decay = 0;
  for (const pile of room.find(FIND_DROPPED_RESOURCES)) {
    if (pile.resourceType !== RESOURCE_ENERGY) continue;
    ground += pile.amount;
    decay += Math.ceil(pile.amount / 1000);
  }
  let stored = 0;
  const keeps = room.find(FIND_STRUCTURES, {
    filter: (s) => s.structureType === STRUCTURE_CONTAINER || (s.structureType === STRUCTURE_STORAGE && s.my),
  });
  for (const s of keeps) stored += s.store[RESOURCE_ENERGY] || 0;
  return { ground, decay, stored };
}

/** @param {Room} room */
function isOurs(room) {
  return Boolean(room.controller && room.controller.my);
}

// Owned by another player, or reserved by one: the home room's owner is us.
/**
 * @param {Room} room
 * @param {string} me
 */
function heldByOther(room, me) {
  const controller = room.controller;
  if (!controller) return false;
  if (controller.owner) return true;
  return Boolean(controller.reservation && controller.reservation.username !== me);
}

// A home room's numbers include the rooms next to it that we can see and that nobody else holds:
// their piles decay too. Rooms we own have their own row; rooms another player owns or reserves
// are left out, since their piles and containers are that player's.
function energyAround(home) {
  const total = { ground: 0, decay: 0, stored: 0 };
  const me = home.controller && home.controller.owner && home.controller.owner.username;
  const names = [home.name, ...Object.values(Game.map.describeExits(home.name) || {})];
  for (const name of names) {
    const room = name === home.name ? home : Game.rooms[name];
    if (!room || (name !== home.name && (isOurs(room) || heldByOther(room, me)))) continue;
    const part = energyIn(room);
    total.ground += part.ground;
    total.decay += part.decay;
    total.stored += part.stored;
  }
  return total;
}

function run() {
  const rooms = {};
  const previous = (Memory.stats && Memory.stats.rooms) || {};
  for (const name in Game.rooms) {
    const room = Game.rooms[name];
    if (!room.controller || !room.controller.my) continue;
    const row = {
      rcl: room.controller.level,
      progress: room.controller.progress,
      energy: room.energyAvailable,
      capacity: room.energyCapacityAvailable,
      hostiles: room.find(FIND_HOSTILE_CREEPS).length,
    };
    // Missing when situation.js failed this tick.
    const posture = situation.current(room);
    if (posture) Object.assign(row, { posture: posture.name, why: posture.why });
    const last = previous[name] || {};
    const counted = typeof last.ground === 'number' && typeof last.decay === 'number' && typeof last.stored === 'number';
    if (Game.time % COUNT_EVERY === 0 || !counted) {
      Object.assign(row, energyAround(room));
    } else {
      Object.assign(row, { ground: last.ground, decay: last.decay, stored: last.stored });
    }
    rooms[name] = row;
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
