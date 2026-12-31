// Mines a room of source keepers beside a crew that kills them (role.keeper.js): which home does, what it orders for that,
// and the miners and haulers, who leave a source before its next keeper comes. What is known of the room is in
// Memory.remote[home][room], as `lairs` and `mines`: its `sources` stay empty, so nothing else counts it as a room to mine.
const delivery = require('delivery');
const economy = require('economy');
const keeper = require('role.keeper');
const remote = require('remote');
const strategy = require('strategy');
const totals = require('totals');

const MINES = 2; // sources mined, the nearest: a crew of level 5 clears no more, and one spawn has no time for a third
const MOST_TILES = 130; // to a source that is mined
const RATE = 12; // energy per tick that haulers are ordered for: a source of 4,000 is free for about 216 of 300 ticks
const MINER_WORK = 10; // empties it in 200 of them
const MARGIN = 4; // ticks before a keeper comes at which everybody is off its ground
const WORTH = 15; // ticks at the source that are worth the way in
const LATE = 15; // ticks a new crew needs to gather
const EARN = 40; // ticks until the spawn has done what it has begun
const WAIT = 15; // ticks of a hauler's trip in which a keeper lives
const LAST = 100; // ticks a crew must have left beyond the way to be made complete again
const MAX_LOST = 2; // crews lost in a row before the room is left alone for CLOSED_TICKS
const CLOSED_TICKS = 5000;
const LEAST = 300; // energy in spawn and extensions below which these haulers help to fill them
const GATHER = 7; // tiles before the entrance

/** @returns {BodyPartConstant[]} */
const minerBody = () => [...economy.repeat(MOVE, MINER_WORK - 1), ...economy.repeat(WORK, MINER_WORK), CARRY, CARRY, MOVE];

const at = ({ x, y }) => `${x},${y}`;
const nearest = (record) =>
  Object.entries(record.mines || {})
    .filter(([, plan]) => plan.distance && plan.distance <= MOST_TILES)
    .sort(([, a], [, b]) => a.distance - b.distance);

/** @param {string} home */
const crewOf = (home) => Object.values(Game.creeps).filter((c) => c.memory.role === 'keeper' && c.memory.home === home);

// The one home that mines a keeper room, and that room: the shortest way of all, or nothing. It stays while a crew lives.
/** @type {{ tick: number, game: any, pick: { home: string, room: string } | null }} */
const chosen = { tick: -1, game: null, pick: null };
function choose() {
  if (chosen.tick === Game.time && chosen.game === Game) return chosen.pick;
  let best = null;
  for (const [home, rooms] of Object.entries(Memory.remote || {})) {
    if (!Object.values(rooms).some((record) => record.mines) || !remote.owned(home) || !strategy.of(Game.rooms[home]).keeperExtensions) continue;
    for (const [room, record] of Object.entries(rooms)) {
      if (!record.mines || record.fort || Game.time < record.leaveUntil) continue;
      const near = nearest(record);
      if (near.length === 0 || !Object.values(record.mines).every((plan) => plan.made)) continue;
      const steps = near[0][1].distance - (crewOf(home).some((c) => c.memory.room === room) ? 1000 : 0);
      if (!best || steps < best.steps) best = { home, room, steps };
    }
  }
  Object.assign(chosen, { tick: Game.time, game: Game, pick: best && { home: best.home, room: best.room } });
  return chosen.pick;
}

// Whether a home builds the extensions for a crew.
/** @param {Room} room */
const wanted = (room) => Boolean(strategy.of(room).keeperExtensions) && choose()?.home === room.name;

// Searches the ways to the sources of a keeper room, around the ground of all lairs but the source's own.
/** @param {Room} room */
function run(room) {
  if (!strategy.of(room).keeperExtensions || room.find(FIND_MY_SPAWNS).length === 0) return;
  for (const [name, record] of Object.entries((Memory.remote || {})[room.name] || {})) {
    if (!record.mines || record.fort || remote.closedTo(room.name, name)) continue;
    const plan = Object.values(record.mines).find((p) => !p.made || Game.time >= p.made + remote.ROUTE_AGE);
    if (!plan) continue;
    const open = Object.keys(record.lairs).filter((id) => record.lairs[id].to.x === plan.x && record.lairs[id].to.y === plan.y);
    return remote.searchAround(room, name, plan, (matrix) => keeper.avoid(name, record, matrix, { open }));
  }
}

/**
 * @typedef {{ id: string, plan: any, route: ReturnType<typeof remote.routeOf>, guards: string[], edge: number }} Mine
 * @typedef {{ mines: Mine[], guards: string[], rally: RoomPosition, gather: RoomPosition[], busy: (t: { x: number, y: number }) => boolean }} Site
 */

// What follows from the ways: for each source the lairs whose ground its way crosses (`guards`) and the last tile before
// it (`edge`), and where the crew gathers, before the entrance and behind it. Only a cache.
/** @type {Record<string, { made: string, site: Site }>} */
const sites = {};
/**
 * @param {string} home
 * @param {string} name
 * @returns {Site | null}
 */
function siteOf(home, name) {
  const record = Memory.remote[home][name];
  const near = nearest(record);
  const made = near.map(([id, { made: m }]) => `${id} ${m}`).join() + Object.values(record.lairs).map((l) => l.rest && at(l.rest)).join();
  const id = `${home} ${name}`;
  if (sites[id]?.made === made) return sites[id].site;
  /** @type {Mine[]} */
  const mines = [];
  for (const [source, plan] of near) {
    if (mines.length >= MINES) break;
    const route = remote.routeOf(home, source, plan);
    const inside = route.tiles.map((t, i) => i).filter((i) => route.tiles[i].roomName === name);
    const guards = Object.keys(record.lairs).filter((lair) => inside.some((i) => keeper.inZone(record.lairs[lair], route.tiles[i])));
    // A keeper that can't be reached from where a crew has room closes the source.
    if (guards.some((lair) => record.lairs[lair].rest && !keeper.post(name, record, lair))) continue;
    const first = inside.find((i) => guards.some((lair) => keeper.inZone(record.lairs[lair], route.tiles[i])));
    mines.push({ id: source, plan, route, guards, edge: Math.max(0, (first ?? route.tiles.length) - 1) });
  }
  const site = mines.length > 0 ? layout(name, mines) : null;
  sites[id] = { made, site };
  return site;
}

/**
 * @param {string} name
 * @param {Mine[]} mines
 * @returns {Site}
 */
function layout(name, mines) {
  const [{ route: { tiles }, edge }] = mines;
  const walked = new Set(mines.flatMap(({ route }) => route.tiles.map((t) => `${t.roomName} ${at(t)}`)));
  const enter = tiles.findIndex((t) => t.roomName === name);
  const from = Math.max(0, enter - GATHER);
  const gather = [];
  for (let i = from; i >= 0 && gather.length < keeper.SIZE; i--) {
    for (const t of beside(tiles[i])) {
      if (gather.length < keeper.SIZE && !walked.has(`${t.roomName} ${at(t)}`) && !gather.some((g) => at(g) === at(t))) gather.push(t);
    }
  }
  return {
    mines,
    guards: [...new Set(mines.flatMap(({ guards }) => guards))],
    rally: tiles[Math.min(enter + 3, Math.max(edge, enter + 1))],
    gather,
    busy: ({ x, y }) => walked.has(`${name} ${x},${y}`),
  };
}

// The tiles around one that are no rock and not at an exit.
/** @param {RoomPosition} pos */
function beside(pos) {
  const terrain = Game.map.getRoomTerrain(pos.roomName);
  const tiles = [];
  for (let x = pos.x - 1; x <= pos.x + 1; x++) {
    for (let y = pos.y - 1; y <= pos.y + 1; y++) {
      if (x < 2 || y < 2 || x > 47 || y > 47 || terrain.get(x, y) === TERRAIN_MASK_WALL) continue;
      tiles.push(new RoomPosition(x, y, pos.roomName));
    }
  }
  return tiles;
}

// The creeps of each crew, by the tick it was begun. They are always in the same order.
/** @param {string} home @param {string} name */
function crews(home, name) {
  /** @type {Record<string, Creep[]>} */
  const groups = {};
  for (const c of crewOf(home)) if (c.memory.room === name) (groups[c.memory.crew] ||= []).push(c);
  for (const group of Object.values(groups)) group.sort((a, b) => (a.name < b.name ? -1 : 1));
  return groups;
}

const life = (c) => c.ticksToLive ?? CREEP_LIFE_TIME;

// Counts the crews that were lost before their time. One that grew old, or was relieved, starts the count again.
/** @param {any} record @param {Record<string, Creep[]>} groups */
function count(record, groups) {
  const known = record.crews || {};
  for (const id in known) {
    if (groups[id]) continue;
    record.lost = Game.time < known[id] - LATE ? (record.lost || 0) + 1 : 0;
    if (record.lost >= MAX_LOST) {
      record.leaveUntil = Game.time + CLOSED_TICKS;
      record.lost = 0;
    }
  }
  record.crews = Object.fromEntries(Object.entries(groups).map(([id, crew]) => [id, Game.time + Math.max(...crew.map(life))]));
}

// What to order for the keeper room. A crew that is begun or has to be relieved is `urgent`: nobody mines there without
// one. The rest waits until all other sources have what they need.
/**
 * @param {Room} room
 * @param {ReturnType<typeof remote.survey>} abroad
 */
function survey(room, abroad) {
  /** @type {{ urgent: any, next: any, income: number }} */
  const orders = { urgent: null, next: null, income: 0 };
  const pick = strategy.of(room).keeperExtensions ? choose() : null;
  if (!pick || pick.home !== room.name) return orders;
  const { room: name } = pick;
  const record = Memory.remote[room.name][name];
  const groups = crews(room.name, name);
  count(record, groups);
  if (Game.time < record.leaveUntil || remote.closedTo(room.name, name)) return orders;
  const site = siteOf(room.name, name);
  if (!site) return orders;
  const complete = Object.values(groups).filter((crew) => crew.length >= keeper.SIZE);
  const capacity = economy.reachableCapacity(room);
  const creeps = Object.values(Game.creeps).filter((c) => c.memory.home === room.name && c.memory.room === name);
  const needs = site.mines.map(({ id, plan }) => {
    const mine = creeps.filter((c) => c.memory.source === id);
    const miners = mine.filter((c) => c.memory.role === 'remoteMiner');
    const carry = mine.filter((c) => c.memory.role === 'remoteHauler').reduce((n, c) => n + remote.parts(c, CARRY), 0);
    if (complete.length > 0 && miners.length > 0) orders.income += Math.min(RATE, (RATE * carry) / economy.carryNeeded(plan.distance + WAIT, RATE));
    return { id, distance: plan.distance, carry, miners: miners.filter((c) => life(c) > 3 * c.body.length + plan.distance + LATE).length };
  });
  if (capacity < keeper.COST || !remote.orderingFar(room, abroad.open)) return orders;
  const member = (crew) => ({ role: 'keeper', room: name, crew, body: keeper.body() });
  // Home earns the next crew as slowly as it earned this one, whose creeps are that far apart in age.
  const apart = (crew) => Math.max(3 * keeper.body().length, (Math.max(...crew.map(life)) - Math.min(...crew.map(life))) / (keeper.SIZE - 1));
  const lead = (each) => keeper.SIZE * each + site.mines[0].plan.distance + LATE + EARN;
  const way = lead(3 * keeper.body().length);
  if (!complete.some((crew) => Math.min(...crew.map(life)) > lead(apart(crew)))) {
    const begun = Object.entries(groups).find(([, crew]) => crew.length < keeper.SIZE && Math.min(...crew.map(life)) > way + LAST);
    if (begun) orders.urgent = member(Number(begun[0]));
    else if (complete.length > 0) orders.urgent = member(Game.time);
    else orders.next = member(Game.time);
  }
  if (orders.urgent || orders.next || complete.length === 0) return orders;
  for (const { id, distance, carry, miners } of needs) {
    const body = miners === 0 ? minerBody() : remote.haulerFor(capacity, distance + WAIT, RATE, carry, true);
    if (!body) continue;
    orders.next = { role: miners === 0 ? 'remoteMiner' : 'remoteHauler', room: name, source: id, body };
    break;
  }
  return orders;
}

/** @param {Creep} creep */
const recordOf = ({ memory }) => Memory.remote?.[memory.home]?.[memory.room];

// Whether a creep works in a keeper room, and so is moved from here.
/** @param {Creep} creep */
const owns = (creep) => creep.memory.role === 'keeper' || (['remoteMiner', 'remoteHauler'].includes(creep.memory.role) && Boolean(recordOf(creep)?.mines));

// Ticks a creep takes over these tiles.
/** @param {Creep} creep @param {RoomPosition[]} tiles */
function ticksOver(creep, tiles) {
  const loaded = Math.ceil(creep.store.getUsedCapacity() / CARRY_CAPACITY);
  const heavy = creep.body.length - remote.parts(creep, MOVE) - remote.parts(creep, CARRY) + loaded;
  const moves = 2 * Math.max(1, creep.getActiveBodyparts(MOVE));
  return tiles.reduce((n, t) => {
    const swamp = Game.map.getRoomTerrain(t.roomName).get(t.x, t.y) === TERRAIN_MASK_SWAMP;
    return n + Math.max(1, Math.ceil((heavy * (swamp ? 10 : 2)) / moves));
  }, 0);
}

// Moves a miner, a hauler or the crew of a keeper room. True when that is all for this tick; false for a loaded hauler
// at home, which unloads like the others.
/** @param {Creep} creep */
function act(creep) {
  const { role, home, room, source } = creep.memory;
  const record = recordOf(creep);
  const site = record?.mines && siteOf(home, room);
  const atHome = creep.room.name === home && !remote.nearExit(creep.pos);
  if (atHome && role === 'remoteHauler' && creep.store[RESOURCE_ENERGY] > 0) {
    // Home's own haulers fill the spawn. For the last hungry extension these walked past the drop spot and back.
    if (creep.room.energyAvailable < LEAST || !creep.room.find(FIND_MY_CREEPS).some((c) => c.memory.role === 'hauler')) return false;
    delivery.stock(creep);
    return true;
  }
  if (!site) return true;
  const mine = site.mines.find((m) => m.id === source);
  const away = record.fort || Game.time < record.leaveUntil || remote.closedTo(home, room);
  if (away || (record.raid >= Game.time - 1 && role !== 'keeper')) {
    if (!atHome) retreat(creep, record, (mine || site.mines[0]).route);
    return true;
  }
  if (role === 'keeper') crew(creep, record, site);
  // Its source is no longer among those that are mined.
  else if (!mine) atHome ? totals.suicide(creep) : retreat(creep, record, site.mines[0].route);
  else work(creep, record, mine);
  return true;
}

// Towards home. In the keeper room around the lairs, unless it is on its way already.
/** @param {Creep} creep @param {any} record @param {Mine['route']} route */
function retreat(creep, record, route) {
  const { room } = creep.memory;
  if (creep.room.name === room && route.index[`${room},${at(creep.pos)}`] === undefined) {
    const door = route.tiles.find((t) => t.roomName === room);
    creep.moveTo(door, { range: 0, reusePath: 5, maxRooms: 1, costCallback: (name, matrix) => (name === room ? keeper.avoid(room, record, matrix) : undefined) });
  } else remote.follow(creep, route, -1);
}

/** @type {{ tick: number, done: Set<number> }} */
const played = { tick: -1, done: new Set() };

// Plays the whole crew when the first of it has its turn.
/** @param {Creep} creep @param {any} record @param {Site} site */
function crew(creep, record, site) {
  const { home, room, crew: id } = creep.memory;
  if (played.tick !== Game.time) Object.assign(played, { tick: Game.time, done: new Set() });
  if (played.done.has(id)) return;
  played.done.add(id);
  const groups = crews(home, room);
  const all = groups[id];
  const members = all.filter((c) => !c.spawning);
  const others = Object.entries(groups).filter(([other]) => Number(other) !== id);
  const [first] = members;
  if (members.length === keeper.SIZE && first.memory.inside) {
    // Relieved: the next one stands at the entrance, and no fight is under way.
    const relief = others.some(([other, c]) => Number(other) > id && c.length === keeper.SIZE && c[0].memory.ready);
    if (relief && !keeper.watch(room, record).alive[first.memory.lair]) {
      delete record.crews?.[id];
      return keeper.retire(members);
    }
    if (first.memory.formed) return keeper.hold(members, record, site.guards, site.rally, site.busy);
    enter(members, room, site);
    return;
  }
  const waiting = members.map((c, i) => gatherAt(c, record, site, site.gather[i] || site.gather[0]));
  const ready = members.length === keeper.SIZE && waiting.every(Boolean);
  for (const c of members) {
    delete c.memory.formed;
    delete c.memory.inside;
    if (ready) c.memory.ready = true;
    else delete c.memory.ready;
  }
  if (ready && !others.some(([, c]) => c[0].memory.inside)) for (const c of members) c.memory.inside = true;
}

// Through the entrance, and together again behind it.
/** @param {Creep[]} members @param {string} room @param {Site} site */
function enter(members, room, site) {
  const { rally, mines: [{ route }] } = site;
  const there = members.map((c) => {
    if (c.room.name !== room) return remote.follow(c, route, 1), false;
    if (!keeper.onExit(c.pos) && c.pos.getRangeTo(rally) <= 1) return true;
    c.moveTo(rally, { range: 1, reusePath: 3, maxRooms: 1 });
    return false;
  });
  if (there.every(Boolean)) for (const c of members) c.memory.formed = true;
}

// Sends one of an incomplete crew to its place before the entrance. True when it is there.
/** @param {Creep} creep @param {any} record @param {Site} site @param {RoomPosition} spot */
function gatherAt(creep, record, site, spot) {
  const [{ route }] = site.mines;
  if (creep.room.name === creep.memory.room) return retreat(creep, record, route), false;
  if (creep.room.name !== spot.roomName) return remote.follow(creep, route, 1), false;
  if (creep.pos.isEqualTo(spot)) return true;
  creep.moveTo(spot, { range: 0, reusePath: 10, maxRooms: 1 });
  return creep.pos.getRangeTo(spot) <= 1;
}

// A miner or hauler. It goes onto a lair's ground only when there is time to do something there, and leaves in time.
/** @param {Creep} creep @param {any} record @param {Mine} mine */
function work(creep, record, { id, plan, route, guards, edge }) {
  const { memory, pos } = creep;
  const miner = memory.role === 'remoteMiner';
  const inside = creep.room.name === memory.room;
  if (!miner && creep.room.name === memory.home && !memory.pushed && creep.ticksToLive < 2 * plan.distance + MARGIN) return totals.suicide(creep);
  if (memory.working && !miner) return remote.follow(creep, route, -1);
  const { free } = keeper.watch(memory.room, record);
  const time = Math.min(...guards.map((lair) => free[lair]));
  const i = route.index[`${creep.room.name},${at(pos)}`];
  const ground = inside && guards.some((lair) => keeper.inZone(record.lairs[lair], pos));
  const last = route.tiles.length - 1;
  if (ground) {
    const out = ticksOver(creep, route.tiles.slice(edge, i ?? last));
    if (time <= out + MARGIN) {
      // More than half a load is taken home at once.
      if (creep.store[RESOURCE_ENERGY] > creep.store.getFreeCapacity()) memory.working = true;
      return remote.follow(creep, route, -1);
    }
    return miner ? mineAt(creep, id, route) : fetch(creep, plan, route);
  }
  if (i === undefined ? !inside : i < edge) return remote.follow(creep, route, 1);
  if (time > 2 * ticksOver(creep, route.tiles.slice(edge)) + MARGIN + WORTH) return remote.follow(creep, route, 1);
  aside(creep, route, record);
}

/** @param {Creep} creep @param {string} id @param {Mine['route']} route */
function mineAt(creep, id, route) {
  const source = Game.getObjectById(/** @type {Id<Source>} */ (id));
  if (!source) return;
  const box = boxAt(source);
  if (box && !creep.pos.isEqualTo(box.pos) && creep.pos.inRangeTo(source.pos, 2)) {
    creep.harvest(source);
    creep.moveTo(box, { range: 0, reusePath: 3, maxRooms: 1 });
  } else if (creep.pos.isNearTo(source)) {
    if (!keepUp(creep, source, box)) creep.harvest(source);
    // Its relief is here.
    const next = (c) => c.memory.role === 'remoteMiner' && c.memory.source === id && c.ticksToLive > creep.ticksToLive;
    if (creep.ticksToLive < LAST && source.pos.findInRange(FIND_MY_CREEPS, 2, { filter: next }).length > 0) totals.suicide(creep);
  } else if (creep.pos.inRangeTo(source.pos, 3) && remote.taken(route)) creep.moveTo(source, { range: 1, reusePath: 3, maxRooms: 1 });
  else remote.follow(creep, route, 1);
}

// The container beside a source. Without a controller in the room, economy.js can't tell it.
/** @param {Source} source */
const boxAt = (source) =>
  /** @type {StructureContainer | undefined} */ (source.pos.findInRange(FIND_STRUCTURES, 1).find((s) => s.structureType === STRUCTURE_CONTAINER));

// Builds the container the miner stands on, and keeps it up: what lies on the ground beside a source loses 3 energy per
// tick, a container 0.5. True when that was its work for this tick.
/** @param {Creep} creep @param {Source} source @param {StructureContainer | undefined} box */
function keepUp(creep, source, box) {
  const held = creep.store[RESOURCE_ENERGY];
  if (box) return held >= MINER_WORK && box.hits < 0.6 * box.hitsMax && creep.repair(box) === OK;
  const site = source.pos.findInRange(FIND_MY_CONSTRUCTION_SITES, 1)[0];
  if (!site) creep.room.createConstructionSite(creep.pos.x, creep.pos.y, STRUCTURE_CONTAINER);
  return Boolean(site) && held >= CARRY_CAPACITY && creep.build(site) === OK;
}

/** @param {Creep} creep @param {any} plan @param {Mine['route']} route */
function fetch(creep, plan, route) {
  const { memory, store } = creep;
  delete memory.pushed;
  if (store[RESOURCE_ENERGY] > 0 && creep.ticksToLive < plan.distance + LATE) memory.working = true;
  const [pile] = economy.pilesBeside(creep.pos);
  if (pile) {
    creep.pickup(pile);
    if (pile.amount >= store.getFreeCapacity()) memory.working = true;
  }
  const source = Game.getObjectById(/** @type {Id<Source>} */ (memory.source));
  const box = source ? boxAt(source) : undefined;
  const held = box ? box.store[RESOURCE_ENERGY] : 0;
  if (!pile && box && held > 0 && creep.pos.isNearTo(box.pos)) {
    creep.withdraw(box, RESOURCE_ENERGY);
    if (held >= store.getFreeCapacity()) memory.working = true;
  }
  if (memory.working) return remote.follow(creep, route, -1);
  if (pile) return;
  const target = new RoomPosition(plan.x, plan.y, memory.room);
  if (!creep.pos.inRangeTo(target, 3)) return remote.follow(creep, route, 1);
  const [far] = target
    .findInRange(FIND_DROPPED_RESOURCES, 1, { filter: (r) => r.resourceType === RESOURCE_ENERGY })
    .sort((a, b) => b.amount - a.amount);
  if (far) creep.moveTo(far, { range: 1, reusePath: 3, maxRooms: 1 });
  else if (box && !creep.pos.isNearTo(box.pos)) creep.moveTo(box, { range: 1, reusePath: 3, maxRooms: 1 });
}

// Off the way of the others while it waits.
/** @param {Creep} creep @param {Mine['route']} route @param {any} record */
function aside(creep, route, record) {
  const onWay = (t) => route.index[`${t.roomName},${at(t)}`] !== undefined;
  if (!onWay(creep.pos) || creep.fatigue > 0) return;
  const zone = (t) => t.roomName === creep.memory.room && Object.values(record.lairs).some((lair) => keeper.inZone(lair, t));
  const i = route.index[`${creep.room.name},${at(creep.pos)}`];
  const free = beside(creep.pos).find((t) => !onWay(t) && !zone(t) && t.lookFor(LOOK_CREEPS).length === 0);
  if (free) creep.move(creep.pos.getDirectionTo(free));
  // No place here: further back there may be one.
  else if (i > 0) remote.follow(creep, route, -1);
}

module.exports = { act, choose, owns, run, siteOf, survey, wanted };
