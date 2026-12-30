// The storage of a grown home and what belongs to it: where it stands, whether a filler serves the spawn from it, and the
// links. The planner decides the places once and keeps them in Memory.homes[room].hub (planner.js).
const economy = require('economy');

const KEEP = 1000; // energy the store keeps for the filler before any of it goes to the upgraders or builders
const LEAST = 300; // under this it counts as empty, and everybody delivers as without a filler
const ENOUGH = 1500; // in the controller's container, from which a load goes into the store instead
const SEND = 400; // energy a link sends at least

/** @typedef {{ x: number, y: number }} Tile */
/** @typedef {{ store?: Tile, stand?: Tile, link?: Tile, spot?: Tile, source?: Tile & { id: string }, free?: Tile[], trunk?: { source: string, tiles: Tile[] }, paved?: boolean, income?: string }} Hub */
/** @typedef {StructureStorage | StructureContainer} Store */
/** @typedef {{ tick: number, plan: Hub, store?: Store, link?: StructureLink, spot?: StructureLink, source?: StructureLink, served?: boolean }} State */

/** @type {Record<string, State>} */
const states = {};
/** @type {State} */
const NOTHING = { tick: -1, plan: {} };

// What stands of a room's hub, looked up once per tick.
/** @param {Room} room @returns {State} */
function state(room) {
  const plan = /** @type {Hub | undefined} */ (Memory.homes && Memory.homes[room.name] && Memory.homes[room.name].hub);
  if (!plan || !plan.store) return NOTHING;
  const known = states[room.name];
  if (known && known.tick === Game.time) return known;
  const at = (tile, types) =>
    tile && new RoomPosition(tile.x, tile.y, room.name).lookFor(LOOK_STRUCTURES).find((s) => types.includes(s.structureType));
  const store = at(plan.store, [STRUCTURE_STORAGE, STRUCTURE_CONTAINER]);
  const link = (tile) => /** @type {StructureLink | undefined} */ (at(tile, [STRUCTURE_LINK]));
  return (states[room.name] = {
    tick: Game.time,
    plan,
    store: /** @type {Store | undefined} */ (store),
    link: link(plan.link),
    spot: link(plan.spot),
    source: link(plan.source),
  });
}

// Whether a living filler keeps spawn, extensions and towers full, so that nobody else has to. Not while a hostile is in
// the room: then the towers need everybody.
/** @param {Room} room */
function served(room) {
  const now = state(room);
  if (!now.store || now.store.store[RESOURCE_ENERGY] < LEAST) return false;
  if (now.served === undefined) {
    now.served =
      room.find(FIND_HOSTILE_CREEPS).length === 0 && room.find(FIND_MY_CREEPS).some((c) => c.memory.role === 'filler' && !c.spawning);
  }
  return now.served;
}

// Whether links carry the upgraders' energy from the store to them, so that all income can go to the store.
/** @param {Room} room */
function piped(room) {
  const { store, link, spot } = state(room);
  return Boolean(store && link && spot);
}

// Where the ways of the income end: at the store while links take it on from there, else at the drop spot.
/** @param {Room} room */
function income(room) {
  return piped(room) ? state(room).store.pos : economy.dropSpot(room);
}

// The store, when a hauler's load belongs there and not at the controller. Chosen once per load.
/** @param {Creep} creep @returns {Store | StructureLink | null} */
function sink(creep) {
  const { store, link, spot, source } = state(creep.room);
  if (!store || !['hauler', 'remoteHauler'].includes(creep.memory.role)) return null;
  if (store.store.getFreeCapacity(RESOURCE_ENERGY) < creep.store[RESOURCE_ENERGY]) return null;
  if (piped(creep.room) && served(creep.room)) {
    // Straight into the link while it has room and the upgraders use it up: the filler has enough to do.
    const passes = link.store.getFreeCapacity(RESOURCE_ENERGY) >= creep.store[RESOURCE_ENERGY];
    return passes && (!source || spot.store.getFreeCapacity(RESOURCE_ENERGY) >= SEND) ? link : store;
  }
  if (creep.memory.load === undefined || creep.memory.load < Game.time) {
    creep.memory.load = Game.time + 50;
    creep.memory.hub = store.store[RESOURCE_ENERGY] < KEEP || economy.controllerPile(creep.room) >= ENOUGH;
  }
  return creep.memory.hub ? store : null;
}

// Whether the upgraders are about to run dry while the store has energy for them.
/** @param {Room} room */
function starving(room) {
  const { link, spot } = state(room);
  return piped(room) && spare(room) > 0 && link.store[RESOURCE_ENERGY] < SEND && spot.store[RESOURCE_ENERGY] < SEND;
}

// What the store can give to upgraders and builders.
/** @param {Room} room */
function spare(room) {
  const { store } = state(room);
  return store ? Math.max(0, store.store[RESOURCE_ENERGY] - KEEP) : 0;
}

// What the upgraders draw from beside their container: the link there, or the store itself where it stands beside them.
/** @param {Room} room @returns {StructureLink | Store | undefined} */
function feeder(room) {
  const { plan, store, spot } = state(room);
  if (spot) return spot;
  return store && plan.spot && plan.spot.x === plan.store.x && plan.spot.y === plan.store.y && spare(room) > 0 ? store : undefined;
}

// Energy on its way to the upgraders, on top of what waits at the drop spot.
/** @param {Room} room */
function waiting(room) {
  const { spot } = state(room);
  if (spot) return spot.store[RESOURCE_ENERGY] + (piped(room) && served(room) ? spare(room) : 0);
  return feeder(room) ? spare(room) : 0;
}

// The link beside a source's miner, once another one can take what it sends.
/** @param {Source} source */
function linkOf(source) {
  const { plan, link, spot, source: own } = state(source.room);
  return own && plan.source.id === source.id && (link || spot) ? own : undefined;
}

// Sends what the links hold: the source's straight to the upgraders if there is room, else to the hub.
/** @param {Room} room */
function run(room) {
  const { link, spot, source } = state(room);
  const targets = [spot, link].filter((l) => l);
  const taken = new Set();
  for (const from of [source, link]) {
    if (!from || from.cooldown > 0 || from.store[RESOURCE_ENERGY] < SEND) continue;
    const to = targets.find((l) => l !== from && !taken.has(l) && (from !== link || l === spot) && l.store.getFreeCapacity(RESOURCE_ENERGY) >= from.store[RESOURCE_ENERGY]);
    if (to && from.transferEnergy(to) === OK) taken.add(to);
  }
}

module.exports = { state, served, piped, income, sink, spare, starving, feeder, waiting, linkOf, run, KEEP, LEAST, SEND };
