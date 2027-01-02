// Rebuilds a lost spawn. No creep can be replaced until it stands, so the ones left alive bring everything they mine to
// one tile beside its site, the yard, and build from there. Memory.homes keeps where the spawn stood.
const economy = require('economy');
const planner = require('planner');

const SOURCE_WORK = 5; // empties a source
const LEAST_WORK = 3; // at a source with this much or less a creep takes over for good. Builders on a trip fill smaller gaps.
const LAST_TRIP = 160; // ticks to live under which a builder stays at the yard: it would die on the way
const RETRY = 10; // ticks until the next try when no place was found: the search is heavy
const ASSIGN_EVERY = 10; // ticks between two looks for sources without miners
const BACKLOG = 150; // energy waiting at the yard at which building is what falls behind, not mining
const HAULERS_PER_SOURCE = 2; // with fewer than this at a home source, a remote hauler at home takes over
const WORTH_A_TRIP = 50; // energy a pile or container must hold before a creep walks there
const WORTH_HANDING = 25; // free capacity a builder must have before a hauler hands it energy
const MAX_WAIT = 10; // ticks a hauler holds its load at the yard for the builders before it drops where it is
const YARD_RANGE = 3; // from here a creep reaches the site, and a hauler counts as arrived
const WALLS_PER_TICK = 25; // destroyed at most: each costs 0.2 CPU
const SAVE_BELOW = 1000; // ticks to the loss of a controller level at which a creep upgrades
const SAVED_ABOVE = 2000; // and at which it stops. One upgrade adds 100.

const range = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const energyIn = (o) => ('store' in o ? o.store[RESOURCE_ENERGY] : o.amount);
const isBuilder = (creep) => ['builder', 'upgrader', 'harvester'].includes(creep.memory.role);

/** @param {Room} room */
function run(room) {
  Memory.homes = Memory.homes || {};
  const home = (Memory.homes[room.name] = Memory.homes[room.name] || {});
  const cleared = clear(room);
  // While the main spawn stands, its place stays. Once it is lost, another one becomes the main one.
  const spawn = economy.mainSpawn(room);
  if (spawn) {
    const { x, y } = spawn.pos;
    if (home.site || !home.at || range(home.at, spawn.pos) > 0) Memory.homes[room.name] = { at: { x, y } };
    return;
  }
  const site = room.find(FIND_MY_CONSTRUCTION_SITES).find((s) => s.structureType === STRUCTURE_SPAWN);
  if (!site) {
    delete home.site;
    // What was cleared counts until the tick ends, so the site goes down in the next one, without the wait of a retry.
    if (cleared) delete home.retry;
    else if (!(home.retry > Game.time)) place(room, home);
    return;
  }
  if (home.site !== site.id) Object.assign(home, { site: site.id, yard: pickYard(room, site.pos), mines: {} });
  const left = room.controller.ticksToDowngrade;
  if (left < SAVE_BELOW) home.saving = true;
  else if (!(left < SAVED_ABOVE)) delete home.saving;
  if (Game.time % ASSIGN_EVERY !== 0) return;
  // Only where a spawn once stood: a claimed room that waits for its first one is left to its settlers.
  if (home.at) {
    enlist(room);
    promote(room, home, site);
  }
  assignMiners(room, home);
}

// The game counts what another player left in a room against what our level allows, so a room with a former owner's
// spawn never gets ours. Removes their sites and destroys their structures, and says whether there were any. A full
// storage or terminal stays: it only stands in the way, and holds what we may want. Until our first spawn stands the walls
// go too, some per tick: they have no owner, and we build none. The border walls of a start area have no hits and stay.
/** @param {Room} room */
function clear(room) {
  if (!room.controller.my) return false;
  let cleared = room.find(FIND_HOSTILE_CONSTRUCTION_SITES).filter((site) => site.remove() === OK).length;
  // destroy() answers OK for what has no building cost, such as an invader core, and the engine then ignores it.
  const theirs = room.find(FIND_HOSTILE_STRUCTURES).filter((s) => {
    if (!(s.structureType in CONSTRUCTION_COST)) return false;
    const holds = s.structureType === STRUCTURE_STORAGE || s.structureType === STRUCTURE_TERMINAL;
    return !holds || /** @type {StructureStorage | StructureTerminal} */ (s).store.getUsedCapacity() === 0;
  });
  if (room.find(FIND_MY_SPAWNS).length === 0) {
    const walls = room.find(FIND_STRUCTURES).filter((s) => s.structureType === STRUCTURE_WALL && s.hits > 0);
    theirs.push(.../** @type {any[]} */ (walls.sort((a, b) => range(a.pos, room.controller.pos) - range(b.pos, room.controller.pos)).slice(0, WALLS_PER_TICK)));
  }
  // The game refuses while a hostile creep is in the room.
  if (theirs.length > 0 && room.find(FIND_HOSTILE_CREEPS).length === 0) cleared += theirs.filter((s) => s.destroy() === OK).length;
  if (cleared > 0) console.log(`${room.name}: cleared ${cleared} left by another player`);
  return cleared > 0;
}

// No home hauler can be spawned, so this room's remote haulers that are at home replace those that died.
/** @param {Room} room */
function enlist(room) {
  const creeps = room.find(FIND_MY_CREEPS);
  const sources = room.find(FIND_SOURCES);
  const count = (source) => creeps.filter((c) => c.memory.role === 'hauler' && c.memory.source === source.id).length;
  for (const { memory, store } of creeps) {
    if (memory.role !== 'remoteHauler' || memory.home !== room.name) continue;
    const [source] = sources.sort((a, b) => count(a) - count(b));
    if (!source || count(source) >= HAULERS_PER_SOURCE) return;
    Object.assign(memory, { role: 'hauler', source: source.id, working: store[RESOURCE_ENERGY] > 0 });
    // What remote.js and delivery.js keep about the way and the target.
    for (const name of ['home', 'room', 'last', 'before', 'stuck', 'detour', 'target']) delete memory[name];
  }
}

// When no creep is left that builds, a builder at a source comes back to the site. Without one of those either, the
// miner with a CARRY and the longest life builds.
/**
 * @param {Room} room
 * @param {any} home
 * @param {ConstructionSite} site
 */
function promote(room, home, site) {
  const creeps = room.find(FIND_MY_CREEPS);
  const builders = creeps.filter(isBuilder);
  if (builders.some((c) => !home.mines[c.name])) return;
  if (builders.length > 0) return void delete home.mines[builders[0].name];
  const miners = creeps.filter((c) => c.memory.role === 'miner');
  const [next] = miners.filter((c) => c.getActiveBodyparts(CARRY) > 0).sort((a, b) => b.ticksToLive - a.ticksToLive);
  // The last miner only when what lies in the room finishes the spawn.
  if (next && (miners.length > 1 || lying(room) >= site.progressTotal - site.progress)) next.memory.role = 'builder';
}

// Energy on the ground, in containers and in towers.
/** @param {Room} room */
function lying(room) {
  const stored = room.find(FIND_STRUCTURES, { filter: (s) => s.structureType === STRUCTURE_CONTAINER || s.structureType === STRUCTURE_TOWER });
  const dropped = room.find(FIND_DROPPED_RESOURCES, { filter: (r) => r.resourceType === RESOURCE_ENERGY });
  return [...stored, ...dropped].reduce((n, o) => n + energyIn(o), 0);
}

// On the old place if the game allows it, else as near to it as the planner finds a tile that cuts nothing off.
/**
 * @param {Room} room
 * @param {any} home
 */
function place(room, home) {
  const put = ({ x, y }) => room.createConstructionSite(x, y, STRUCTURE_SPAWN) === OK;
  if ((home.at && put(home.at)) || nearby(room, home.at || economy.dropSpot(room)).some(put)) delete home.retry;
  else home.retry = Game.time + RETRY;
}

/**
 * @param {Room} room
 * @param {{ x: number, y: number }} center
 * @returns {{ x: number, y: number }[]}
 */
function nearby(room, center) {
  const key = ({ x, y }) => y * 50 + x;
  const obstacles = /** @type {string[]} */ (OBSTACLE_OBJECT_TYPES);
  const blocked = new Set();
  const { haulers, places } = economy.dropRing(room);
  const occupied = new Set([economy.dropSpot(room), ...haulers, ...places].map(key));
  for (const o of [...room.find(FIND_STRUCTURES), ...room.find(FIND_CONSTRUCTION_SITES)]) {
    (obstacles.includes(o.structureType) ? blocked : occupied).add(key(o.pos));
  }
  const terrain = room.getTerrain();
  return planner.plan({
    spawn: center,
    sources: room.find(FIND_SOURCES).map((s) => s.pos),
    controller: room.controller.pos,
    isWall: (x, y) => terrain.get(x, y) === TERRAIN_MASK_WALL,
    blocked,
    occupied,
    count: 5,
  });
}

// The tile beside the site where haulers drop: on a big pile if there is one, else with the most room around it.
/**
 * @param {Room} room
 * @param {RoomPosition} site
 */
function pickYard(room, site) {
  const score = (tile) => {
    const piled = tile.lookFor(LOOK_ENERGY).reduce((n, r) => n + r.amount, 0);
    return piled + economy.openAround(room, tile).length;
  };
  const [best] = economy.openAround(room, site).map((tile) => ({ tile, score: score(tile) })).sort((a, b) => b.score - a.score);
  const { x, y } = best ? best.tile : site;
  return { x, y };
}

/**
 * @param {Room} room
 * @param {any} home
 * @param {Source} source
 */
function minersAt(room, home, source) {
  const mines = (c) => home.mines[c.name] === source.id || (c.memory.role === 'miner' && c.memory.source === source.id);
  return room.find(FIND_MY_CREEPS).filter(mines);
}

// Miners die and can't be replaced. Then an upgrader or builder takes over, as long as the others can build with all
// that is mined. When energy piles up at the yard, they come back to it.
/**
 * @param {Room} room
 * @param {any} home
 */
function assignMiners(room, home) {
  const yard = new RoomPosition(home.yard.x, home.yard.y, room.name);
  if (economy.pilesBeside(yard).reduce((n, r) => n + r.amount, 0) > BACKLOG) {
    home.mines = {};
    return;
  }
  for (const name in home.mines) if (!Game.creeps[name]) delete home.mines[name];
  const creeps = room.find(FIND_MY_CREEPS);
  const sources = room.find(FIND_SOURCES);
  const work = (list) => list.reduce((n, c) => n + c.getActiveBodyparts(WORK), 0);
  const at = (source) => minersAt(room, home, source);
  const income = () => sources.reduce((n, s) => n + HARVEST_POWER * Math.min(SOURCE_WORK, work(at(s))), 0);
  // Upgraders first: they carry too little to be of use as anything else.
  const free = creeps
    .filter((c) => ['upgrader', 'builder'].includes(c.memory.role) && !home.mines[c.name])
    .sort((a, b) => Number(a.memory.role === 'builder') - Number(b.memory.role === 'builder'));
  while (free.length > 1) {
    const creep = free.shift();
    const [source] = sources
      .filter((s) => work(at(s)) <= LEAST_WORK && economy.openAround(room, s.pos).length > at(s).length)
      .sort((a, b) => work(at(a)) - work(at(b)) || range(a.pos, creep.pos) - range(b.pos, creep.pos));
    if (!source) return;
    home.mines[creep.name] = source.id;
    if (work(free) * BUILD_POWER >= income()) continue;
    delete home.mines[creep.name];
    return;
  }
}

// What a creep does while its room has no spawn. False when its usual role goes on.
/** @param {Creep} creep */
function act(creep) {
  const { room, memory } = creep;
  const home = Memory.homes && Memory.homes[room.name];
  const site = home && home.site && Game.getObjectById(/** @type {Id<ConstructionSite>} */ (home.site));
  if (!site) return false;
  const yard = new RoomPosition(home.yard.x, home.yard.y, room.name);
  if (memory.role === 'hauler') return haul(creep, home, yard);
  // This room's remote haulers bring their load to the yard too. Empty, they go on as ever.
  if (memory.role === 'remoteHauler' && memory.home === room.name && creep.store[RESOURCE_ENERGY] > 0) {
    memory.working = true;
    return haul(creep, home, yard);
  }
  if (!isBuilder(creep)) return false;
  if (home.saving && isSaver(creep)) {
    if (creep.upgradeController(room.controller) === ERR_NOT_IN_RANGE) creep.moveTo(room.controller, { range: 3, reusePath: 10 });
    return true;
  }
  const source = Game.getObjectById(/** @type {Id<Source>} */ (home.mines[creep.name]));
  if (source) mine(creep, source);
  else build(creep, home, site, yard);
  return true;
}

// The creep that keeps the controller's level: of those with energy the one nearest to it.
/** @param {Creep} creep */
function isSaver(creep) {
  const loaded = creep.room.find(FIND_MY_CREEPS, { filter: (c) => isBuilder(c) && c.store[RESOURCE_ENERGY] > 0 });
  const nearest = creep.room.controller.pos.findClosestByRange(loaded);
  return Boolean(nearest) && nearest.name === creep.name;
}

// Hands what it has to a hauler beside it, so that never lies on the ground.
/**
 * @param {Creep} creep
 * @param {Source} source
 */
function mine(creep, source) {
  if (creep.harvest(source) === ERR_NOT_IN_RANGE) creep.moveTo(source, { reusePath: 10 });
  if (creep.memory.role !== 'upgrader' || creep.store.getFreeCapacity() > 0) return;
  const [hauler] = creep.pos.findInRange(FIND_MY_CREEPS, 1, {
    filter: (c) => c.memory.role === 'hauler' && !c.memory.working && c.store.getFreeCapacity(RESOURCE_ENERGY) > 0,
  });
  if (hauler) creep.transfer(hauler, RESOURCE_ENERGY);
}

/**
 * @param {Creep} creep
 * @param {any} home
 * @param {RoomPosition} yard
 */
function haul(creep, home, yard) {
  const { memory } = creep;
  if (creep.store[RESOURCE_ENERGY] === 0) memory.working = false;
  if (creep.store.getFreeCapacity() === 0) memory.working = true;
  if (!memory.working) {
    collect(creep, yard);
    return true;
  }
  // A tower under attack still gets its energy.
  const hungry = (s) => s.structureType === STRUCTURE_TOWER && s.store.getFreeCapacity(RESOURCE_ENERGY) > 0;
  if (creep.room.find(FIND_HOSTILE_CREEPS).length > 0 && creep.room.find(FIND_MY_STRUCTURES, { filter: hungry }).length > 0) return false;
  // What a builder takes over directly doesn't decay.
  const [builder] = range(creep.pos, yard) > YARD_RANGE ? [] : creep.pos.findInRange(FIND_MY_CREEPS, 1, {
    filter: (c) => isBuilder(c) && !home.mines[c.name] && range(c.pos, yard) <= YARD_RANGE && c.store.getFreeCapacity(RESOURCE_ENERGY) >= WORTH_HANDING,
  });
  if (builder) {
    creep.transfer(builder, RESOURCE_ENERGY);
    return true;
  }
  memory.waited = range(creep.pos, yard) <= YARD_RANGE ? (memory.waited || 0) + 1 : 0;
  // A pile costs 1 energy per tick whatever its size, so adding to one is free but starting one is not.
  const onPile = range(creep.pos, yard) === 0 && yard.lookFor(LOOK_ENERGY).length > 0;
  if (onPile || memory.waited > MAX_WAIT) {
    creep.drop(RESOURCE_ENERGY);
    memory.waited = 0;
  } else creep.moveTo(yard, { reusePath: 10 });
  return true;
}

// Stands beside the yard, and refills in the same tick as it builds.
/**
 * @param {Creep} creep
 * @param {any} home
 * @param {ConstructionSite} site
 * @param {RoomPosition} yard
 */
function build(creep, home, site, yard) {
  const carried = creep.store[RESOURCE_ENERGY];
  if (carried > 0) creep.build(site);
  const [pile] = economy.pilesBeside(creep.pos);
  if (pile && carried <= creep.getActiveBodyparts(WORK) * BUILD_POWER) creep.pickup(pile);
  if (creep.memory.working && carried === 0) creep.memory.working = false;
  if (!creep.memory.working && creep.store.getFreeCapacity() === 0) creep.memory.working = true;
  const waiting = economy.pilesBeside(yard).reduce((n, r) => n + r.amount, 0);
  if (creep.memory.working || waiting > BACKLOG || creep.ticksToLive < LAST_TRIP) creep.memory.fetching = false;
  else if (carried === 0 && waiting === 0) creep.memory.fetching = true;
  if (creep.memory.fetching && fetch(creep, home, yard)) return;
  const arrived = range(creep.pos, yard) === 1 && range(creep.pos, site.pos) > 0;
  if (arrived) return;
  const open = economy.openAround(creep.room, yard).filter((t) => t.lookFor(LOOK_CREEPS).length === 0);
  const spot = creep.pos.findClosestByRange(open);
  if (spot) creep.moveTo(spot, { reusePath: 5 });
  else if (!creep.pos.inRangeTo(site, YARD_RANGE)) creep.moveTo(site, { range: YARD_RANGE, reusePath: 10 });
}

// Gets energy from the nearest stock, or straight from a source: what a creep mines into its own store doesn't decay.
// Upgraders are slow, so they only do it when nobody else is left who can. False when there is nothing to do but wait.
/**
 * @param {Creep} creep
 * @param {any} home
 * @param {RoomPosition} yard
 */
function fetch(creep, home, yard) {
  const others = (roles) => creep.room.find(FIND_MY_CREEPS).some((c) => roles.includes(c.memory.role));
  if (creep.memory.role === 'upgrader' && others(['hauler', 'builder', 'harvester'])) return false;
  const stock = creep.pos.findClosestByPath(stocks(creep.room, yard, WORTH_A_TRIP));
  const work = (source) => minersAt(creep.room, home, source).reduce((n, c) => n + c.getActiveBodyparts(WORK), 0);
  const understaffed = { filter: (s) => work(s) < SOURCE_WORK };
  const source = !stock && (creep.pos.findClosestByPath(FIND_SOURCES_ACTIVE, understaffed) || creep.pos.findClosestByPath(FIND_SOURCES_ACTIVE));
  if (stock) take(creep, stock);
  else if (source) mine(creep, source);
  return Boolean(stock || source);
}

// Fills a hauler at its source. Every pile loses at least 1 energy per tick, so haulers there take different ones. They
// leave when they are full, or half full with nothing beside them.
/**
 * @param {Creep} creep
 * @param {RoomPosition} yard
 */
function collect(creep, yard) {
  const { memory, pos } = creep;
  const load = creep.store.getFreeCapacity(RESOURCE_ENERGY);
  const source = Game.getObjectById(/** @type {Id<Source>} */ (memory.source));
  const mined = source ? stocks(creep.room, yard, 1).filter((s) => range(s.pos, source.pos) <= 2) : [];
  const most = (list) => list.sort((a, b) => unclaimed(b) - unclaimed(a))[0];
  const beside = most(mined.filter((s) => range(s.pos, pos) <= 1));
  const biggest = most(mined);
  if (biggest && unclaimed(biggest) >= load) return take(creep, biggest);
  // Its source comes first. When that has no full load, a stock somewhere else in the room may.
  const other = pos.findClosestByPath(stocks(creep.room, yard, load));
  if (other) return take(creep, other);
  const away = 2 * range(pos, yard);
  const worked = source && source.pos.findInRange(FIND_MY_CREEPS, 1, { filter: (c) => c.getActiveBodyparts(WORK) > 0 }).length > 0;
  const half = creep.store[RESOURCE_ENERGY] >= creep.store.getCapacity(RESOURCE_ENERGY) / 2 && !beside;
  if (creep.store[RESOURCE_ENERGY] > 0 && (half || creep.ticksToLive <= away || (!worked && !biggest))) {
    memory.working = true;
    creep.moveTo(yard, { reusePath: 10 });
  } else if (beside || biggest) take(creep, beside || biggest);
  else if (source && range(pos, source.pos) > 2) creep.moveTo(source, { range: 2, reusePath: 10 });
}

// What creeps have taken from each stock in this tick, so the next one looks for another.
const claims = { tick: -1, taken: /** @type {Record<string, number>} */ ({}) };

/** @param {Resource | StructureContainer | StructureTower} from */
function unclaimed(from) {
  return energyIn(from) - ((claims.tick === Game.time && claims.taken[from.id]) || 0);
}

// Energy lying around, in containers or in towers, except at the yard.
/**
 * @param {Room} room
 * @param {RoomPosition} yard
 * @param {number} least
 * @returns {(Resource | StructureContainer | StructureTower)[]}
 */
function stocks(room, yard, least) {
  const useful = (o) => unclaimed(o) >= least && range(o.pos, yard) > 1;
  // Without a spawn the colony ends, so the tower gives up its energy too, unless there is something to shoot at.
  const types = room.find(FIND_HOSTILE_CREEPS).length > 0 ? [STRUCTURE_CONTAINER] : [STRUCTURE_CONTAINER, STRUCTURE_TOWER];
  /** @type {(StructureContainer | StructureTower)[]} */
  const containers = room.find(FIND_STRUCTURES, { filter: (s) => types.some((type) => type === s.structureType) && useful(s) });
  return [...room.find(FIND_DROPPED_RESOURCES, { filter: (r) => r.resourceType === RESOURCE_ENERGY && useful(r) }), ...containers];
}

/**
 * @param {Creep} creep
 * @param {Resource | StructureContainer | StructureTower} from
 */
function take(creep, from) {
  const result = 'store' in from ? creep.withdraw(from, RESOURCE_ENERGY) : creep.pickup(from);
  if (result === ERR_NOT_IN_RANGE) creep.moveTo(from, { range: 1, reusePath: 10 });
  const load = creep.store.getFreeCapacity(RESOURCE_ENERGY);
  // A creep on its way to a miner's small pile leaves it to those who are there.
  if (result !== OK && energyIn(from) < load) return;
  if (claims.tick !== Game.time) Object.assign(claims, { tick: Game.time, taken: {} });
  claims.taken[from.id] = (claims.taken[from.id] || 0) + load;
}

module.exports = { run, act, nearby };
