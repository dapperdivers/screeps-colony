// Rebuilds a lost spawn. No creep can be replaced until it stands, so the ones left alive bring everything they mine to
// one tile beside its site, the yard, and build from there. Memory.homes keeps where the spawn stood.
const economy = require('economy');
const planner = require('planner');

const SOURCE_WORK = 5; // empties a source
const RETRY = 10; // ticks until the next try when no place was found: the search is heavy
const ASSIGN_EVERY = 10; // ticks between two looks for sources without miners
const BACKLOG = 300; // energy waiting at the yard at which building is what falls behind, not mining
const WORTH_A_TRIP = 50; // energy a pile or container must hold before a creep walks there
const MAX_WAIT = 5; // ticks a hauler tries to get on the yard before it drops where it is
const YARD_RANGE = 3; // from here a creep reaches the site, and a hauler counts as arrived
const SAVE_BELOW = 1000; // ticks to the loss of a controller level at which a creep upgrades
const SAVED_ABOVE = 2000; // and at which it stops. One upgrade adds 100.

const range = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const energyIn = (o) => ('store' in o ? o.store[RESOURCE_ENERGY] : o.amount);
const isBuilder = (creep) => ['builder', 'upgrader', 'harvester'].includes(creep.memory.role);

/** @param {Room} room */
function run(room) {
  Memory.homes = Memory.homes || {};
  const home = (Memory.homes[room.name] = Memory.homes[room.name] || {});
  const spawn = room.find(FIND_MY_SPAWNS)[0];
  if (spawn) {
    const { x, y } = spawn.pos;
    if (home.site || !home.at || range(home.at, spawn.pos) > 0) Memory.homes[room.name] = { at: { x, y } };
    return;
  }
  const site = room.find(FIND_MY_CONSTRUCTION_SITES).find((s) => s.structureType === STRUCTURE_SPAWN);
  if (!site) {
    delete home.site;
    if (!(home.retry > Game.time)) place(room, home);
    return;
  }
  if (home.site !== site.id) Object.assign(home, { site: site.id, yard: pickYard(room, site.pos), mines: {} });
  const left = room.controller.ticksToDowngrade;
  if (left < SAVE_BELOW) home.saving = true;
  else if (!(left < SAVED_ABOVE)) delete home.saving;
  if (Game.time % ASSIGN_EVERY === 0) assignMiners(room, home);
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

// Miners die and can't be replaced. Then an upgrader or builder takes over, as long as the others can build with all
// that is mined. When energy piles up at the yard, builders come back to it.
/**
 * @param {Room} room
 * @param {any} home
 */
function assignMiners(room, home) {
  for (const name in home.mines) if (!Game.creeps[name]) delete home.mines[name];
  const yard = new RoomPosition(home.yard.x, home.yard.y, room.name);
  if (economy.pilesBeside(yard).reduce((n, r) => n + r.amount, 0) > BACKLOG) {
    for (const name in home.mines) if (Game.creeps[name].memory.role === 'builder') delete home.mines[name];
    return;
  }
  const creeps = room.find(FIND_MY_CREEPS);
  const work = (list) => list.reduce((n, c) => n + c.getActiveBodyparts(WORK), 0);
  const free = creeps.filter((c) => ['upgrader', 'builder'].includes(c.memory.role) && !home.mines[c.name]);
  const mines = (c) => home.mines[c.name] || (c.memory.role === 'miner' && c.memory.source);
  const income = (source, more = 0) => HARVEST_POWER * Math.min(SOURCE_WORK, more + work(creeps.filter((c) => mines(c) === source.id)));
  const sources = room.find(FIND_SOURCES);
  for (const source of sources) {
    const elsewhere = sources.filter((s) => s !== source).reduce((n, s) => n + income(s), 0);
    const there = creeps.filter((c) => mines(c) === source.id);
    let missing = SOURCE_WORK - work(there);
    let tiles = economy.openAround(room, source.pos).length - there.length;
    // Upgraders first: they carry too little to be of use as anything else.
    free.sort((a, b) => Number(a.memory.role === 'builder') - Number(b.memory.role === 'builder') || range(a.pos, source.pos) - range(b.pos, source.pos));
    while (missing > 0 && tiles > 0 && free.length > 1 && work(free.slice(1)) * BUILD_POWER >= elsewhere + income(source, work(free.slice(0, 1)))) {
      const creep = free.shift();
      home.mines[creep.name] = source.id;
      missing -= work([creep]);
      tiles--;
    }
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
  if (memory.role === 'hauler') return haul(creep, yard);
  if (!isBuilder(creep)) return false;
  if (home.saving && isSaver(creep)) {
    if (creep.upgradeController(room.controller) === ERR_NOT_IN_RANGE) creep.moveTo(room.controller, { range: 3, reusePath: 10 });
    return true;
  }
  const source = Game.getObjectById(/** @type {Id<Source>} */ (home.mines[creep.name]));
  if (source) mine(creep, source);
  else build(creep, site, yard);
  return true;
}

// The creep that keeps the controller's level: of those with energy the one nearest to it.
/** @param {Creep} creep */
function isSaver(creep) {
  const loaded = creep.room.find(FIND_MY_CREEPS, { filter: (c) => isBuilder(c) && c.store[RESOURCE_ENERGY] > 0 });
  const nearest = creep.room.controller.pos.findClosestByRange(loaded);
  return Boolean(nearest) && nearest.name === creep.name;
}

// What doesn't fit falls on the ground, or into the container the creep stands on.
/**
 * @param {Creep} creep
 * @param {Source} source
 */
function mine(creep, source) {
  if (creep.harvest(source) === ERR_NOT_IN_RANGE) creep.moveTo(source, { reusePath: 10 });
}

/**
 * @param {Creep} creep
 * @param {RoomPosition} yard
 */
function haul(creep, yard) {
  const { memory } = creep;
  if (creep.store[RESOURCE_ENERGY] === 0) memory.working = false;
  if (creep.store.getFreeCapacity() === 0) memory.working = true;
  if (!memory.working) {
    const source = Game.getObjectById(/** @type {Id<Source>} */ (memory.source));
    const enough = creep.store.getFreeCapacity(RESOURCE_ENERGY);
    // Its source comes first. When that has no full load, a stock somewhere else in the room may.
    const other = !(source && stocks(creep.room, yard, enough).some((s) => range(s.pos, source.pos) <= 2))
      && creep.pos.findClosestByPath(stocks(creep.room, yard, enough));
    if (other) take(creep, other);
    return Boolean(other);
  }
  // A tower under attack still gets its energy.
  const hungry = (s) => s.structureType === STRUCTURE_TOWER && s.store.getFreeCapacity(RESOURCE_ENERGY) > 0;
  if (creep.room.find(FIND_HOSTILE_CREEPS).length > 0 && creep.room.find(FIND_MY_STRUCTURES, { filter: hungry }).length > 0) return false;
  memory.waited = range(creep.pos, yard) <= YARD_RANGE ? (memory.waited || 0) + 1 : 0;
  if (range(creep.pos, yard) === 0 || memory.waited > MAX_WAIT) {
    creep.drop(RESOURCE_ENERGY);
    memory.waited = 0;
  } else creep.moveTo(yard, { reusePath: 10 });
  return true;
}

// Stands beside the yard, and refills in the same tick as it builds.
/**
 * @param {Creep} creep
 * @param {ConstructionSite} site
 * @param {RoomPosition} yard
 */
function build(creep, site, yard) {
  const carried = creep.store[RESOURCE_ENERGY];
  if (carried > 0) creep.build(site);
  const [pile] = economy.pilesBeside(creep.pos);
  if (pile && carried <= creep.getActiveBodyparts(WORK) * BUILD_POWER) creep.pickup(pile);
  if (creep.memory.working && carried === 0) creep.memory.working = false;
  if (!creep.memory.working && creep.store.getFreeCapacity() === 0) creep.memory.working = true;
  // Haulers bring the energy. Only without them do builders fetch it, and upgraders, who are slow, only without builders.
  const fetchers = creep.memory.role === 'upgrader' ? ['hauler', 'builder', 'harvester'] : ['hauler'];
  const alone = !creep.room.find(FIND_MY_CREEPS).some((c) => fetchers.includes(c.memory.role));
  if (alone && !creep.memory.working && economy.pilesBeside(yard).length === 0) return fetch(creep, yard);
  const arrived = range(creep.pos, yard) === 1 && range(creep.pos, site.pos) > 0;
  if (arrived) return;
  const open = economy.openAround(creep.room, yard).filter((t) => t.lookFor(LOOK_CREEPS).length === 0);
  const spot = creep.pos.findClosestByRange(open);
  if (spot) creep.moveTo(spot, { reusePath: 5 });
  else if (!creep.pos.inRangeTo(site, YARD_RANGE)) creep.moveTo(site, { range: YARD_RANGE, reusePath: 10 });
}

// The nearest stock, or straight from a source when there is none.
/**
 * @param {Creep} creep
 * @param {RoomPosition} yard
 */
function fetch(creep, yard) {
  const stock = creep.pos.findClosestByPath(stocks(creep.room, yard, WORTH_A_TRIP));
  if (stock) return take(creep, stock);
  const source = creep.pos.findClosestByPath(FIND_SOURCES_ACTIVE);
  if (source) mine(creep, source);
}

// Energy lying around or in containers, except at the yard.
/**
 * @param {Room} room
 * @param {RoomPosition} yard
 * @param {number} least
 * @returns {(Resource | StructureContainer)[]}
 */
function stocks(room, yard, least) {
  const useful = (o) => energyIn(o) >= least && range(o.pos, yard) > 1;
  /** @type {StructureContainer[]} */
  const containers = room.find(FIND_STRUCTURES, { filter: (s) => s.structureType === STRUCTURE_CONTAINER && useful(s) });
  return [...room.find(FIND_DROPPED_RESOURCES, { filter: (r) => r.resourceType === RESOURCE_ENERGY && useful(r) }), ...containers];
}

/**
 * @param {Creep} creep
 * @param {Resource | StructureContainer} from
 */
function take(creep, from) {
  const result = 'store' in from ? creep.withdraw(from, RESOURCE_ENERGY) : creep.pickup(from);
  if (result === ERR_NOT_IN_RANGE) creep.moveTo(from, { range: 1, reusePath: 10 });
}

module.exports = { run, act, nearby };
