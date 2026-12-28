// Roads on the routes that carry the most energy. A hauler on a road needs half the MOVE parts. A road tile takes tens of
// thousands of ticks to pay back, so roads are built late, from what waits at the controller, the busiest tiles first.
// Memory.roads[home] holds the network: the planned tiles in building order, and what each home route means for haulers.
const economy = require('economy');

// Energy waiting at the controller from which roads are built. The container there holds 2,000, so this takes a pile beside
// it as well: what fits in the container is left to the upgraders.
const SURPLUS = 2500;
const MAX_SITES = 3; // road sites open at a time. Finished tiles are of use at once, half-built ones aren't.
const MAX_WORKERS = 1;
const MAX_IDLE = 100; // ticks a worker stays without work before it is recycled. More than the 50 between two checks.
const REPLAN = 500; // ticks between two plans. New neighbor rooms and buildings change the routes.
const HOME_FLOW = 10; // energy per tick a home source sends down its route, and about what the spawn takes
const WORN = 0.5; // share of its hits at which a road needs a repair
const TOP_UP = 0.8; // and at which it gets one from a worker that is there anyway
const FINISHED = 0.9; // share of a route that is road from which its haulers are built for roads: slow ones jam the others
const WORTH_A_TRIP = 50; // energy a pile or container must hold before a worker takes it
// Controller level from which the routes are planned and roads are built. From level 2 on, the first road stood at tick
// 10,000 to 13,000, and maps 1 and 2 were still behind at tick 20,000, also with shared tiles or the home room only (#57).
const MIN_LEVEL = 3;
// Costs for PathFinder once roads stand. Until then routes are searched as if there were no roads. A plain tile takes a hauler with one MOVE for two CARRY 3 ticks there and back, and a road 2.
// The difference is kept smaller, because a detour to a road costs the other creeps time.
// Whether all routes are planned together, so that they share tiles.
const JOINT = true;
// Whether haulers get the road body as soon as it is the cheaper one, instead of from FINISHED on.
const BY_COST = true;
// Costs for that: a new road tile has to be paid for, one that another route uses as well doesn't.
const SHARED_COST = 2;
const JOINT_COSTS = { plainCost: 3, swampCost: 8, heuristicWeight: 2 };
const PASSES = 2; // the first routes were searched before the others were known
const PATH_COSTS = { plainCost: 4, swampCost: 20, heuristicWeight: 3 };
const ROAD_COST = 3;
// Ticks a hauler needs on a tile there and back, empty one way, with one and with two CARRY for each MOVE.
const TICKS = { road: [2, 2], plain: [2, 3], swamp: [6, 11] };
/** @type {BodyPartConstant[]} */
const WORKER_BODY = [WORK, WORK, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE, MOVE];
/** @type {BodyPartConstant[]} */
const SMALL_WORKER_BODY = [WORK, CARRY, CARRY, CARRY, MOVE, MOVE];
const WORKER_COST = 700;

/** @typedef {{ id: string, x: number, y: number, room: string, urgent: boolean }} Job */
// What there is to build and repair, per home room. Only a cache: every check makes it again.
/** @type {Record<string, Job[]>} */
const jobs = {};
/** @type {Record<string, { made: number, keys: Set<string> }>} */
const planned = {};
// The tiles of all other routes while a plan is made.
/** @type {Set<string> | null} */
let sketch = null;

const key = ({ roomName, x, y }) => `${roomName},${x},${y}`;
const onExit = ({ x, y }) => x === 0 || x === 49 || y === 0 || y === 49;
const isRoad = (o) => o.structureType === STRUCTURE_ROAD;

/** @param {string} home */
const networkOf = (home) => Memory.roads && Memory.roads[home];

// Tiles in Memory are one string of 4 digits per tile for each stretch in one room.
/** @param {RoomPosition[]} tiles */
function pack(tiles) {
  const path = [];
  for (const { roomName, x, y } of tiles) {
    let part = path[path.length - 1];
    if (!part || part[0] !== roomName) path.push((part = [roomName, '']));
    part[1] += String(x).padStart(2, '0') + String(y).padStart(2, '0');
  }
  return path;
}

/** @param {[string, string][]} path */
function unpack(path) {
  const tiles = [];
  for (const [room, digits] of path) {
    for (let i = 0; i < digits.length; i += 4) {
      tiles.push(new RoomPosition(Number(digits.slice(i, i + 2)), Number(digits.slice(i + 2, i + 4)), room));
    }
  }
  return tiles;
}

// The planned tiles of a home room's network, for quick lookups.
/** @param {string} home */
function keysOf(home) {
  const network = networkOf(home);
  if (!network) return new Set();
  if (!planned[home] || planned[home].made !== network.made) {
    planned[home] = { made: network.made, keys: new Set(unpack(network.path).map(key)) };
  }
  return planned[home].keys;
}

// How far these tiles are for a hauler, in ticks one way, and how many CARRY it should have for each MOVE.
/** @param {{ road: boolean, swamp: boolean }[]} tiles */
function travel(tiles) {
  const time = [0, 0];
  for (const { road, swamp } of tiles) {
    const ticks = road ? TICKS.road : swamp ? TICKS.swamp : TICKS.plain;
    time[0] += ticks[0];
    time[1] += ticks[1];
  }
  // Two CARRY and a MOVE cost 150 for 100 energy, two pairs of CARRY and MOVE 200. The rest is how long the trip takes.
  const enough = BY_COST ? 150 * time[1] < 200 * time[0] : tiles.filter((t) => t.road).length >= FINISHED * tiles.length;
  const perMove = tiles.length > 0 && enough ? 2 : 1;
  return { perMove, distance: Math.ceil(time[perMove - 1] / 2) };
}

// What the ground on these tiles is. A room we can't see shows no roads. Exits can't have one, so they don't count as gaps.
/** @param {RoomPosition[]} tiles */
function survey(tiles) {
  /** @type {Record<string, { terrain: RoomTerrain, roads: Set<string> }>} */
  const rooms = {};
  return tiles.map((tile) => {
    const { roomName, x, y } = tile;
    if (!rooms[roomName]) {
      const room = Game.rooms[roomName];
      const roads = room ? room.find(FIND_STRUCTURES, { filter: isRoad }).map((s) => key(s.pos)) : [];
      rooms[roomName] = { terrain: Game.map.getRoomTerrain(roomName), roads: new Set(roads) };
    }
    const { terrain, roads } = rooms[roomName];
    return { road: onExit(tile) || roads.has(key(tile)), swamp: terrain.get(x, y) === TERRAIN_MASK_SWAMP };
  });
}

// Whether any road of this home's network stands.
/** @param {string} home */
const built = (home) => Boolean(networkOf(home) && networkOf(home).built);

// What a route search costs. Without a standing road it is the plain search: these costs search much longer, and they
// bend routes for roads that may never come.
/** @param {string} home */
const searchCosts = (home) => {
  if (JOINT && (sketch || networkOf(home))) return JOINT_COSTS;
  return built(home) ? PATH_COSTS : { plainCost: 1, swampCost: 5 };
};

// Draws routes to the roads that stand or are planned, once some stand. Call it before the tiles nobody may use are set.
/**
 * @param {CostMatrix} matrix
 * @param {string} home
 * @param {string} name
 */
function attract(matrix, home, name) {
  if (JOINT ? !sketch && !networkOf(home) : !built(home)) return;
  const cost = JOINT ? SHARED_COST : ROAD_COST;
  for (const id of sketch || keysOf(home)) {
    const [room, x, y] = id.split(',');
    if (room === name) matrix.set(Number(x), Number(y), cost);
  }
  if (!Game.rooms[name]) return;
  for (const { pos } of Game.rooms[name].find(FIND_STRUCTURES, { filter: isRoad })) matrix.set(pos.x, pos.y, cost);
}

// A route inside the home room, from the drop spot. Not through the places where miners and upgraders stand.
/**
 * @param {Room} room
 * @param {RoomPosition} to
 */
function homeRoute(room, to) {
  const { path, incomplete } = PathFinder.search(economy.dropSpot(room), { pos: to, range: 1 }, {
    ...searchCosts(room.name),
    maxRooms: 1,
    roomCallback: () => {
      const matrix = new PathFinder.CostMatrix();
      attract(matrix, room.name, room.name);
      const obstacles = /** @type {string[]} */ (OBSTACLE_OBJECT_TYPES);
      for (const { pos, structureType } of [...room.find(FIND_STRUCTURES), ...room.find(FIND_CONSTRUCTION_SITES)]) {
        if (obstacles.includes(structureType) || structureType === STRUCTURE_CONTAINER) matrix.set(pos.x, pos.y, 255);
      }
      for (const { x, y } of economy.dropRing(room).places) matrix.set(x, y, 255);
      return matrix;
    },
  });
  return incomplete ? null : path;
}

// Orders the tiles of all routes: those that most energy crosses first. Of equal ones a whole route comes before the
// next, the shortest first, because haulers get smaller only when enough of their way is road. On swamp a road costs
// five times as much and saves nine times as much.
/** @param {{ flow: number, tiles: RoomPosition[] }[]} routes */
function rank(routes) {
  /** @type {Map<string, { tile: RoomPosition, flow: number, order: number }>} */
  const found = new Map();
  let order = 0;
  for (const { flow, tiles } of [...routes].sort((a, b) => a.tiles.length - b.tiles.length)) {
    for (const tile of tiles) {
      if (onExit(tile)) continue; // the game takes no sites there
      const known = found.get(key(tile));
      if (known) known.flow += flow;
      else found.set(key(tile), { tile, flow, order: order++ });
    }
  }
  const all = [...found.values()];
  const ground = survey(all.map((t) => t.tile));
  all.forEach((t, i) => ground[i].swamp && (t.flow *= 9 / 5));
  return all.sort((a, b) => b.flow - a.flow || a.order - b.order).map((t) => t.tile);
}

// Mined neighbor rooms, as remote.js has them on record.
/** @param {string} home */
const abroad = (home) =>
  Object.entries((Memory.remote && Memory.remote[home]) || {}).filter(([, r]) => r.seen && !r.taken && !r.hostile && r.sources);

// Searches every route again with the tiles of all the others at hand, the busiest routes first.
/** @param {{ flow: number, tiles: RoomPosition[] | null, find: (() => RoomPosition[] | null) | null }[]} routes */
function join(routes) {
  const order = routes.filter((route) => route.find).sort((a, b) => b.flow - a.flow);
  for (let pass = 0; pass < PASSES; pass++) {
    for (const route of order) {
      sketch = new Set();
      for (const other of routes) if (other !== route) for (const tile of other.tiles || []) sketch.add(key(tile));
      try {
        route.tiles = /** @type {() => RoomPosition[] | null} */ (route.find)() || route.tiles;
      } finally {
        sketch = null;
      }
    }
  }
}

/**
 * @param {Room} room
 * @param {StructureSpawn} spawn
 * @param {StructureContainer[]} containers one per source
 * @param {(room: Room, target: string, plan: any, from: RoomPosition) => void} reroute searches a remote route again
 */
function makePlan(room, spawn, containers, reroute) {
  /** @type {{ flow: number, tiles: RoomPosition[] | null, find: (() => RoomPosition[] | null) | null }[]} */
  const routes = [];
  const local = (to) => {
    const route = { flow: HOME_FLOW, tiles: null, find: () => homeRoute(room, to) };
    if (!JOINT) route.tiles = route.find();
    routes.push(route);
    return route;
  };
  const spawnRoute = local(spawn.pos);
  const sourceRoutes = room.find(FIND_SOURCES).map((source, i) => ({ id: source.id, route: local(containers[i].pos) }));
  for (const [name, record] of abroad(room.name)) {
    const flow = record.reserved > Game.time ? 10 : 5;
    for (const plan of Object.values(record.sources)) {
      if (!plan.path) continue;
      const find = () => {
        reroute(room, name, plan, economy.dropSpot(room));
        return unpack(plan.path);
      };
      // A room we can't see hides its roads and buildings, so its route stays.
      routes.push({ flow, tiles: unpack(plan.path), find: Game.rooms[name] ? find : null });
    }
  }
  if (JOINT) join(routes);
  const home = {};
  const toSpawn = spawnRoute.tiles || [];
  for (const { id, route } of sourceRoutes) {
    if (!route.tiles) continue;
    // Haulers go to the spawn as well, so its way counts for their size.
    const length = route.tiles.length + toSpawn.length;
    const { perMove, distance } = travel(survey([...route.tiles, ...toSpawn]));
    home[id] = { perMove, slower: distance / Math.max(1, length) };
  }
  Memory.roads = Memory.roads || {};
  const done = routes.map(({ flow, tiles }) => ({ flow, tiles: tiles || [] }));
  Memory.roads[room.name] = { made: Game.time, path: pack(rank(done)), home, built: built(room.name) };
}

/**
 * @param {Room} room
 */
function surplus(room) {
  const container = economy.controllerContainer(room);
  if (!container) return 0;
  return economy.pilesBeside(container.pos).reduce((n, r) => n + r.amount, container.store[RESOURCE_ENERGY]);
}

// Every 50 ticks: looks at the planned tiles, lists the work, and places the next sites.
/**
 * @param {Room} room
 * @param {(room: Room, target: string, plan: any, from: RoomPosition) => void} reroute
 */
function run(room, reroute) {
  jobs[room.name] = [];
  const spawn = room.find(FIND_MY_SPAWNS)[0];
  if (!spawn || room.controller.level < MIN_LEVEL) return;
  if (!networkOf(room.name) || Game.time >= networkOf(room.name).made + REPLAN) {
    // Containers stop decay and roads don't, so they come first.
    const containers = room.find(FIND_SOURCES).map(economy.sourceContainer);
    if (containers.every(Boolean) && economy.controllerContainer(room)) makePlan(room, spawn, containers, reroute);
  }
  if (!networkOf(room.name)) return;

  const names = [room.name, ...abroad(room.name).map(([name]) => name)].filter((name) => Game.rooms[name]);
  const standing = {};
  const sites = {};
  for (const name of names) {
    for (const s of Game.rooms[name].find(FIND_STRUCTURES, { filter: isRoad })) standing[key(s.pos)] = s;
    for (const s of Game.rooms[name].find(FIND_MY_CONSTRUCTION_SITES, { filter: isRoad })) sites[key(s.pos)] = s;
  }
  // A room we can't see may still have its roads.
  const unseen = abroad(room.name).some(([name]) => !Game.rooms[name]);
  const network = networkOf(room.name);
  network.built = Object.keys(standing).length > 0 || (unseen && Boolean(network.built));
  const add = ({ id, pos }, urgent) => jobs[room.name].push({ id, x: pos.x, y: pos.y, room: pos.roomName, urgent });
  for (const site of Object.values(sites)) add(site, false);
  // Other sites are worth more, so their builders get the energy.
  const others = room.find(FIND_MY_CONSTRUCTION_SITES).some((s) => !isRoad(s));
  let free = others || surplus(room) < SURPLUS ? 0 : MAX_SITES - Object.keys(sites).length;
  for (const tile of unpack(networkOf(room.name).path)) {
    const road = standing[key(tile)];
    if (road && road.hits < road.hitsMax * TOP_UP) add(road, road.hits < road.hitsMax * WORN);
    if (road || sites[key(tile)] || free <= 0 || !names.includes(tile.roomName)) continue;
    if (tile.createConstructionSite(STRUCTURE_ROAD) === OK) free--;
  }
}

// The worker to order when the colony wants nothing more important, or null. Building waits for a surplus, repairs don't.
/**
 * @param {Room} room
 * @param {number} pile energy waiting at the controller
 * @returns {{ role: string, body: BodyPartConstant[] } | null}
 */
function nextCreep(room, pile) {
  const open = jobs[room.name] || [];
  if (open.length === 0 || !(pile >= SURPLUS || open.some((j) => j.urgent))) return null;
  const workers = Object.values(Game.creeps).filter((c) => c.memory.role === 'roadWorker' && c.memory.home === room.name);
  if (workers.length >= MAX_WORKERS) return null;
  return { role: 'roadWorker', body: room.energyCapacityAvailable >= WORKER_COST ? WORKER_BODY : SMALL_WORKER_BODY };
}

// CARRY for each MOVE in haulers of a home source, and how much slower than one tile per tick they walk with it.
/**
 * @param {string} home
 * @param {string} source
 * @returns {{ perMove: number, slower: number }}
 */
function haulage(home, source) {
  return (built(home) && networkOf(home).home[source]) || { perMove: 1, slower: 1 };
}

// What a worker does each tick.
/** @param {Creep} creep */
function act(creep) {
  const { memory } = creep;
  const open = jobs[memory.home] || [];
  let job = open.find((j) => j.id === memory.job && isOpen(j));
  if (!job) {
    job = pick(creep, open.filter(isOpen));
    memory.job = job && job.id;
  }
  if (!job) return retire(creep);
  memory.idle = 0;
  if (!memory.working) return refill(creep);
  const pos = new RoomPosition(job.x, job.y, job.room);
  const target = /** @type {ConstructionSite | StructureRoad | null} */ (Game.getObjectById(/** @type {Id<any>} */ (job.id)));
  if (!target || !creep.pos.inRangeTo(pos, 3)) return void creep.moveTo(pos, { range: 2, reusePath: 10 });
  if ('progress' in target) creep.build(target);
  else creep.repair(target);
  stepAside(creep, pos);
}

// Whether there is still something to do. In a room we can't see, the last check counts.
/** @param {Job} job */
function isOpen({ id, room }) {
  const target = /** @type {ConstructionSite | StructureRoad | null} */ (Game.getObjectById(/** @type {Id<any>} */ (id)));
  if (!target) return !Game.rooms[room];
  return 'progress' in target || target.hits < target.hitsMax;
}

// The nearest work in this room, else the first in the list.
/**
 * @param {Creep} creep
 * @param {Job[]} open
 */
function pick(creep, open) {
  const here = open.filter((j) => j.room === creep.room.name);
  return here.sort((a, b) => creep.pos.getRangeTo(a.x, a.y) - creep.pos.getRangeTo(b.x, b.y))[0] || open[0];
}

/** @param {Creep} creep */
function retire(creep) {
  creep.memory.idle = (creep.memory.idle || 0) + 1;
  // A neighbor room without work may be one that hostiles came into.
  if (creep.room.name !== creep.memory.home) return void creep.moveTo(new RoomPosition(25, 25, creep.memory.home), { range: 20, reusePath: 20 });
  const spawn = Object.values(Game.spawns).find((s) => s.room.name === creep.memory.home);
  if (creep.memory.idle <= MAX_IDLE || !spawn) return;
  if (spawn.recycleCreep(creep) === ERR_NOT_IN_RANGE) creep.moveTo(spawn, { reusePath: 10 });
}

// At home it takes what waits at the controller: the sources' containers hold the colony's income. Abroad it takes what the
// miner there dropped, because the way home and back is long.
/** @param {Creep} creep */
function refill(creep) {
  if (creep.room.name === creep.memory.home) return refillAtController(creep);
  const nearest = creep.pos.findClosestByPath(FIND_DROPPED_RESOURCES, {
    filter: (r) => r.resourceType === RESOURCE_ENERGY && r.amount >= WORTH_A_TRIP,
  });
  if (nearest) take(creep, nearest);
  else if (creep.store[RESOURCE_ENERGY] > 0) creep.memory.working = true;
  else creep.moveTo(new RoomPosition(25, 25, creep.memory.home), { range: 20, reusePath: 20 });
}

/** @param {Creep} creep */
function refillAtController(creep) {
  const spot = economy.dropSpot(creep.room);
  const [pile] = economy.pilesBeside(spot);
  const container = economy.controllerContainer(creep.room);
  if (pile && pile.amount >= WORTH_A_TRIP) take(creep, pile);
  else if (container && container.store[RESOURCE_ENERGY] >= WORTH_A_TRIP) take(creep, container);
  else if (creep.store[RESOURCE_ENERGY] > 0) creep.memory.working = true;
}

/**
 * @param {Creep} creep
 * @param {Resource | StructureContainer} from
 */
function take(creep, from) {
  const result = 'store' in from ? creep.withdraw(from, RESOURCE_ENERGY) : creep.pickup(from);
  if (result === ERR_NOT_IN_RANGE) creep.moveTo(from, { reusePath: 10 });
}

// Off the route, or every hauler that passes has to walk around the worker.
/**
 * @param {Creep} creep
 * @param {RoomPosition} pos
 */
function stepAside(creep, pos) {
  const route = keysOf(creep.memory.home);
  if (!route.has(key(creep.pos))) return;
  const free = economy
    .openAround(creep.room, creep.pos)
    .find((p) => p.inRangeTo(pos, 3) && !route.has(key(p)) && p.lookFor(LOOK_CREEPS).length === 0);
  if (free) creep.move(creep.pos.getDirectionTo(free));
}

module.exports = {
  act, attract, built, haulage, isRoad, nextCreep, pack, rank, run, searchCosts, survey, travel, unpack,
};
