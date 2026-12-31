const situation = require('situation');

// The numbers the simulator and the analyst knight read. Keep the shape stable.
//
// Memory.stats:
//   tick        Game.time of this row
//   cpu         CPU used in this tick
//   bucket      CPU in the bucket
//   creeps      number of our creeps
//   rooms       per room we own: rcl (level), progress (controller points), energy and capacity (energy in and room in
//               spawn and extensions), hostiles (creeps), posture and why (names), and, every COUNT_EVERY ticks and with
//               the rooms around it, ground (energy in piles), decay (energy per tick) and stored (energy)
//   totals      running totals, kept by totals.js. They only grow, so subtract two readings; if `since` changed, don't.
//     since        Game.time they began
//     lost         creeps gone before their time ran out, without those we removed ourselves
//     spawnEnergy  energy of the bodies ordered (renewing is not counted)
//     errors       errors caught by guard()
//     harvested    energy our creeps took from sources: home (rooms we own) and remote (all others), a tick late
//     cpu          from (first tick of the window of 1,000), max (CPU, the highest tick in it so far) and last (the same
//                  of the window before; null when there is none)
//     rooms        per room we own: since (Game.time its row began), hostileTicks (ticks with a hostile creep in it),
//                  hostileAt (Game.time of the last one; null before the first) and spawnBusy (spawn ticks: with two
//                  spawns busy it grows by 2 in a tick)
//     remote       per remote room we mine: since (Game.time its row began, with its first miner; it goes when the room is
//                  ours or its home has no record of it), home (of its last miner), sources (how many), mined (energy, a
//                  tick late), lapsed (ticks without our reservation, with or without a miner), and the ticks each source
//                  had no miner beside it, by the first reason that fits: closed (hostiles, taken, or the room on the way
//                  is shut), unreserved, onWay (its miner lives or is spawning), none (no miner was ordered)
//   market      per room we own that has prices (market.js, every 1,000 ticks); missing while none has any
//     at           Game.time of the read
//     mineral      of its deposit ('O' and so on; null without one)
//     left         units left in the deposit
//     sell         what buyers pay for our mineral, over up to 10,000 units from the best after transfer: price (credits
//                  per unit), amount (units), fee (energy per unit for the transfer), perEnergy (credits per energy
//                  given up: price / (1 + fee)). Null when nobody buys it
//     energy       the same for energy; null when nobody buys it
//     day          the last full day of the market's history, mineral and energy: price (average) and volume; null each
//                  when the server has none
//     offers       GH, GH2O, XGH2O: credits per unit over one lot, left out when the market holds less. Empty for a home
//                  without a check
//     credits      the account's now, the same in every room
//     sold         units of our mineral this room has sold, a running total
//     unlock       the lowest price of a CPU unlock, in credits, the same in every room; null before the first read or
//                  when nobody sells one
//     pixel        the same for a pixel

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
  const before = Memory.stats;
  const previous = (before && before.rooms) || {};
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
  // Ours only, and left out while no home has prices.
  const market = {};
  for (const name in rooms) {
    const known = (Memory.market || {})[name] || {};
    if (known.prices) market[name] = { ...known.prices, credits: Game.market ? Game.market.credits : 0, sold: known.sold || 0, unlock: Memory.unlock ? Memory.unlock.price : null, pixel: Memory.pixel ? Memory.pixel.price : null };
  }
  if (Object.keys(market).length) Memory.stats.market = market;
  // totals.js counts in place; this only carries it over.
  if (before && before.totals) Memory.stats.totals = before.totals;
}

module.exports = { run };
