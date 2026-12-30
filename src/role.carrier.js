// Carries what a level 8 home can't use to another room of ours below that level: its own controller takes 15 energy per
// tick and no more. It loads at home's drop spot and unloads at the other room's. When to order one, and how big.
const economy = require('economy');
const remote = require('remote');
const { choose, take } = require('energy');
const { stock } = require('delivery');
const totals = require('totals');

const FULL_LEVEL = 8;
const SURPLUS = 3000; // energy waiting at home's controller from which one more is ordered
const RATE = 20; // energy per tick at most to one room
const MOST_CARRY = 25; // in one
// Energy a carrier leaves at home: with less than 1,000 there the terminal doesn't get all it wants (boost.js), and a
// boost adds more per energy than carrying. As much as this fits into the container, where nothing rots.
const LEAVE = 1500;
const LAST_TRIP = 20; // ticks to live a carrier needs beyond the way, or it doesn't set out

const recordsOf = (home) => (Memory.remote && Memory.remote[home]) || {};
/** @param {string} home @param {string} room */
const distanceTo = (home, room) => recordsOf(home)[room]?.controller?.distance;
/** @param {string} room */
const growing = (room) => remote.owned(room) && Game.rooms[room].controller.level < FULL_LEVEL;
/** @param {string} room */
const boundFor = (room) => Object.values(Game.creeps).filter((c) => c.memory.role === 'carrier' && c.memory.room === room);
/** @param {Creep} creep */
const parts = (creep) => creep.body.filter((p) => p.type === CARRY).length;

// The rooms this home can bring energy to, with the CARRY that is missing on the way there. The least served comes first.
/** @param {string} home */
function targets(home) {
  return Object.keys(recordsOf(home))
    .filter((name) => growing(name) && distanceTo(home, name) && !remote.shutTo(home, name))
    .map((name) => {
      const has = boundFor(name).reduce((n, c) => n + parts(c), 0);
      return { name, has, missing: economy.carryNeeded(distanceTo(home, name), RATE) - has };
    })
    .sort((a, b) => a.has - b.has);
}

/** @param {Creep} creep */
function run(creep) {
  const { memory, store } = creep;
  const { home } = memory;
  if (store[RESOURCE_ENERGY] === 0) memory.working = false;
  if (!growing(memory.room) || !distanceTo(home, memory.room)) {
    const [next] = targets(home);
    if (!next) return retire(creep);
    memory.room = next.name;
    delete memory.at; // its place on the old route (remote.js)
  }
  const { room } = memory;
  // Hostiles are there or on the way: at home it waits for them to go.
  const shut = remote.shutTo(home, room);
  if (memory.working) {
    if (shut) return remote.travel(creep, -1);
    if (creep.room.name === room && !remote.nearExit(creep.pos)) return stock(creep);
    return remote.travel(creep, 1);
  }
  if (creep.room.name !== home || remote.nearExit(creep.pos)) return remote.travel(creep, -1);
  if (!shut) load(creep, distanceTo(home, room));
}

// Off the way until a whole load waits beside what the upgraders need: the tiles at the drop spot are the haulers' too.
/**
 * @param {Creep} creep at home
 * @param {number} way steps to the other room's controller
 */
function load(creep, way) {
  const { memory, room, store } = creep;
  const held = store[RESOURCE_ENERGY];
  if (creep.ticksToLive <= way + LAST_TRIP) {
    if (held === 0) totals.suicide(creep);
    else memory.working = true;
    return;
  }
  const free = store.getFreeCapacity(RESOURCE_ENERGY);
  if (free === 0) {
    memory.working = true;
    return remote.travel(creep, 1);
  }
  const container = economy.controllerContainer(room);
  const [pile] = economy.pilesBeside(economy.dropSpot(room));
  const from = choose(pile, container);
  if (!from || economy.controllerPile(room) < LEAVE + free) return;
  take(creep, from);
}

// No room takes its load any more: that goes to home's own controller, and the creep ends itself.
/** @param {Creep} creep */
function retire(creep) {
  const { memory, room, store } = creep;
  const back = remote.owned(memory.home) ? memory.home : null;
  if (store[RESOURCE_ENERGY] === 0 || !back) return void totals.suicide(creep);
  if (room.name === back && !remote.nearExit(creep.pos)) return stock(creep);
  if (recordsOf(back)[memory.room]?.controller?.path) remote.travel(creep, -1);
  else creep.moveTo(new RoomPosition(25, 25, back), { range: 20, reusePath: 20 });
}

// Ordered when home itself and the rooms it mines want nothing: spawning.js asks for those first.
/** @param {Room} room */
function next(room) {
  if (room.controller.level < FULL_LEVEL || !remote.growing(room) || economy.controllerPile(room) < SURPLUS) return null;
  const lacking = targets(room.name).find(({ missing }) => missing > 0);
  if (!lacking) return null;
  return { role: 'carrier', room: lacking.name, body: economy.haulerBody(economy.reachableCapacity(room), Math.min(MOST_CARRY, lacking.missing)) };
}

// Energy per tick that carriers bring this room. Its spawn counts it, or it would order too few upgraders.
/** @param {Room} room */
function income(room) {
  return boundFor(room.name).reduce((n, c) => {
    const distance = distanceTo(c.memory.home, room.name);
    return distance ? n + (RATE * parts(c)) / economy.carryNeeded(distance, RATE) : n;
  }, 0);
}

module.exports = { run, next, income };
