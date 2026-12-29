// Roads on the routes to the remote sources, for a home whose spawn is the limit (remote.shortOfTime): a hauler on a road
// needs half the MOVE, and the spawn time that saves builds another crew. remote.js keeps the routes; nothing here moves them.
// Memory.roads[home] holds what stands: `tiles`, 4 digits per road and room, where the last count holds for a room we
// can't see, and `routes`, what the road means for the haulers of a source. role.roadWorker.js builds and repairs.

const MIN_LEVEL = 5;
const PAYBACK = 45000; // ticks within which a road has to pay for itself, as the boost has to (market.js)
const MAX_SITES = 6; // open at a time: as many as a worker builds between two checks
const WORN = 0.5; // share of its hits at which a road needs a worker
const TOP_UP = 0.7; // and at which one that is there anyway repairs it
// Ticks a hauler needs on a tile there and back, empty one way, with one and with two CARRY for each MOVE.
const TICKS = { road: [2, 2], plain: [2, 3], swamp: [6, 11] };
const COST = { plain: 300, swamp: 1500 };
// Energy per tick that keeps a tile standing: it loses 100 hits per 1,000 ticks, and nearly twice that under haulers.
const UPKEEP = { plain: 0.002, swamp: 0.01 };
const CARRY_CAPACITY = 50;

/** @typedef {{ room: string, at: string, x: number, y: number }} Tile */
/** @typedef {Tile & { build: boolean, urgent: boolean }} Job */
/** @typedef {{ id: string, distance: number, rate: number, income: number }} Mined */

// What there is to build and repair, and the tiles of all routes, per home. Only a cache: every check makes it again.
/** @type {Record<string, { jobs: Job[], busy: Set<string> }>} */
const work = {};

const onExit = ({ x, y }) => x === 0 || x === 49 || y === 0 || y === 49;
/** @param {{ structureType: string }} o */
const isRoad = (o) => o.structureType === STRUCTURE_ROAD;
const digits = ({ x, y }) => String(x).padStart(2, '0') + String(y).padStart(2, '0');
/** @param {{ room: string, at: string }} tile */
const key = ({ room, at }) => room + at;

/** @param {[string, string][]} path as remote.js keeps it */
function unpack(path) {
  /** @type {Tile[]} */
  const tiles = [];
  for (const [room, all] of path) {
    for (let i = 0; i < all.length; i += 4) {
      const at = all.slice(i, i + 4);
      tiles.push({ room, at, x: Number(at.slice(0, 2)), y: Number(at.slice(2)) });
    }
  }
  return tiles;
}

// How long the way is for a hauler, in ticks one way, and how many CARRY it should have for each MOVE. Exits can't have a
// road, and a creep crosses them by itself.
/** @param {{ road: boolean, swamp: boolean }[]} ground */
function travel(ground) {
  const time = [0, 0];
  for (const { road, swamp } of ground) {
    const ticks = road ? TICKS.road : swamp ? TICKS.swamp : TICKS.plain;
    time[0] += ticks[0];
    time[1] += ticks[1];
  }
  // For the same energy per tick: two CARRY and a MOVE are 3 parts for two loads, two pairs of them 4.
  const perMove = 3 * time[1] < 4 * time[0] ? 2 : 1;
  return { perMove, distance: Math.ceil(time[perMove - 1] / 2) };
}

// Body parts that a road on the whole route saves per life of a creep. Fractions count.
/** @param {{ road: boolean, swamp: boolean }[]} ground @param {number} rate */
function partsSaved(ground, rate) {
  const plain = ground.reduce((n, { swamp }) => n + (swamp ? TICKS.swamp : TICKS.plain)[0], 0);
  return (rate * (2 * plain - 1.5 * 2 * ground.length)) / CARRY_CAPACITY;
}

// The routes that get a road, the one to build first at the head: the most parts saved per energy that is still to be spent,
// so a road that was begun is finished first, and of equal ones the shorter. `worth` is what a body part is worth.
/**
 * @template {{ rate: number, ground: { road: boolean, swamp: boolean }[] }} T
 * @param {T[]} routes
 * @param {number} worth
 * @returns {T[]}
 */
function choose(routes, worth) {
  const judged = routes.map((route) => {
    const sum = (what) => route.ground.reduce((n, { road, swamp }) => n + (road && what === COST ? 0 : what[swamp ? 'swamp' : 'plain']), 0);
    const cost = sum(COST);
    const saved = partsSaved(route.ground, route.rate);
    const gain = (saved * worth) / CREEP_LIFE_TIME - sum(UPKEEP);
    return { route, cost, pays: gain > 0 && cost / gain <= PAYBACK, rank: Math.round((1e5 * saved) / Math.max(1, cost)) };
  });
  return judged
    .filter(({ cost, pays }) => cost > 0 && pays)
    .sort((a, b) => b.rank - a.rank || a.route.ground.length - b.route.ground.length)
    .map(({ route }) => route);
}

// What a body part is worth where the spawn is the limit: its energy, and what a part of the remote creeps brings home in its
// life, because another crew could be built in that time.
/** @param {string} home @param {Mined[]} sources */
function partWorth(home, sources) {
  const roles = ['remoteMiner', 'remoteHauler', 'reserver'];
  const parts = Object.values(Game.creeps)
    .filter((c) => c.memory.home === home && roles.includes(c.memory.role))
    .reduce((n, c) => n + c.body.length, 0);
  const income = sources.reduce((n, s) => n + s.income, 0);
  return BODYPART_COST[MOVE] + (income * CREEP_LIFE_TIME) / Math.max(1, parts);
}

// Every 50 ticks: counts the roads, places the next sites, and lists the work.
/**
 * @param {Room} room
 * @param {() => { sources: Mined[] }} survey the remote sources the home mines, asked for only when they matter
 * @param {() => boolean} short whether new roads may be started
 */
function run(room, survey, short) {
  work[room.name] = { jobs: [], busy: new Set() };
  const { jobs, busy } = work[room.name];
  let kept = Memory.roads && Memory.roads[room.name];
  const starts = room.controller.level >= MIN_LEVEL && short();
  if (!kept && !starts) return;
  if (!kept) {
    Memory.roads = Memory.roads || {};
    kept = Memory.roads[room.name] = { tiles: {}, routes: {} };
  }
  const { sources } = survey();
  const rooms = Memory.remote[room.name];
  const planOf = (id) => Object.values(rooms).map((r) => r.sources && r.sources[id]).find(Boolean);
  const routes = sources.map((s) => ({ ...s, tiles: unpack(planOf(s.id).path) }));

  /** @type {Record<string, StructureRoad>} */
  const roads = {};
  const seen = new Set(routes.flatMap((r) => r.tiles.map((t) => t.room)).filter((name) => Game.rooms[name]));
  for (const name of seen) {
    const found = /** @type {StructureRoad[]} */ (Game.rooms[name].find(FIND_STRUCTURES, { filter: isRoad }));
    for (const road of found) roads[name + digits(road.pos)] = road;
    if (found.length > 0) kept.tiles[name] = found.map((road) => digits(road.pos)).join('');
    else delete kept.tiles[name];
  }
  const standing = new Set(unpack(Object.entries(kept.tiles)).map(key));
  /** @type {Record<string, RoomTerrain>} */
  const terrain = {};
  const surveyed = routes.map((route) => ({
    ...route,
    ground: route.tiles.map((t) => ({
      road: onExit(t) || standing.has(key(t)),
      swamp: ((terrain[t.room] = terrain[t.room] || Game.map.getRoomTerrain(t.room)).get(t.x, t.y) & TERRAIN_MASK_SWAMP) > 0,
    })),
  }));
  kept.routes = {};
  for (const { id, tiles, ground } of surveyed) {
    if (tiles.some((t) => standing.has(key(t)))) kept.routes[id] = travel(ground);
    for (const tile of tiles) busy.add(key(tile));
  }

  const listed = new Set();
  const add = (/** @type {Tile} */ tile, build, urgent) => {
    if (listed.has(key(tile))) return;
    listed.add(key(tile));
    jobs.push({ ...tile, build, urgent });
  };
  const sites = new Set(Object.values(Game.constructionSites).filter(isRoad).map((s) => s.pos.roomName + digits(s.pos)));
  const own = new Set(surveyed.flatMap((r) => r.tiles).filter((t) => sites.has(key(t))).map(key));
  let free = starts ? MAX_SITES - own.size : 0;
  const chosen = choose(surveyed.filter((r) => r.income > 0), partWorth(room.name, sources));
  for (const { tiles, ground } of [...chosen, ...surveyed.filter((r) => !chosen.includes(r))]) {
    tiles.forEach((tile, i) => {
      if (own.has(key(tile))) return add(tile, true, false);
      if (free <= 0 || ground[i].road || !seen.has(tile.room) || !chosen.some((r) => r.tiles === tiles)) return;
      if (new RoomPosition(tile.x, tile.y, tile.room).createConstructionSite(STRUCTURE_ROAD) !== OK) return;
      own.add(key(tile));
      free--;
      add(tile, true, false);
    });
  }
  for (const { tiles } of surveyed) {
    for (const tile of tiles) {
      const road = roads[key(tile)];
      if (road && road.hits < road.hitsMax * TOP_UP) add(tile, false, road.hits < road.hitsMax * WORN);
    }
  }
}

// What the road on a source's route means for its haulers, if any stands there.
/**
 * @param {string} home
 * @param {string} source
 * @returns {{ perMove: number, distance: number } | undefined}
 */
const haulage = (home, source) => Memory.roads?.[home]?.routes[source];

/** @param {string} home @returns {Job[]} */
const jobsOf = (home) => (work[home] ? work[home].jobs : []);

// Whether a route of the home crosses this tile.
/** @param {string} home @param {RoomPosition} pos */
const onRoute = (home, pos) => Boolean(work[home]) && work[home].busy.has(pos.roomName + digits(pos));

module.exports = { run, choose, travel, haulage, jobsOf, onRoute, isRoad };
