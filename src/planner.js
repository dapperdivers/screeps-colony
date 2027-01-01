// Places spawn, tower, rampart, extension and container sites near the spawn whenever the controller level allows more, and at
// level 6 what boosted upgraders need, if the market says that it pays.
const economy = require('economy');
const market = require('market');
const remote = require('remote');
const strategy = require('strategy');

const MAX_RANGE = 10;
// Energy waiting at the controller from which extensions start while a container is still being built: the upgraders
// can't use it, and it decays.
const EXTENSIONS_BESIDE = 1000;
const TURN_TICKS = 5000; // the most a home's turn to build the crowded numbers takes (hasTurn)

const range = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const key = (x, y) => y * 50 + x;

// Numbers every tile a creep can walk to from the start position: 1 for the start, one more for each step.
// Plain arrays keep this cheap on CPU.
function reachable(start, closed) {
  const seen = new Uint16Array(2500);
  const queue = [key(start.x, start.y)];
  seen[queue[0]] = 1;
  for (let i = 0; i < queue.length; i++) {
    const cx = queue[i] % 50;
    const cy = (queue[i] - cx) / 50;
    for (let y = Math.max(cy - 1, 0); y <= Math.min(cy + 1, 49); y++) {
      for (let x = Math.max(cx - 1, 0); x <= Math.min(cx + 1, 49); x++) {
        const tile = key(x, y);
        if (seen[tile] || closed[tile]) continue;
        seen[tile] = seen[queue[i]] + 1;
        queue.push(tile);
      }
    }
  }
  return seen;
}

function nextTo(tiles, pos) {
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      if ((dx || dy) && tiles[key(pos.x + dx, pos.y + dy)]) return true;
    }
  }
  return false;
}

// Whether creeps can still get around a tile once it is closed: the open tiles beside it touch each other. Then no
// path is cut, and the room doesn't have to be numbered again.
function canGoAround(open, pos) {
  const beside = [];
  for (let x = pos.x - 1; x <= pos.x + 1; x++) {
    for (let y = pos.y - 1; y <= pos.y + 1; y++) {
      if ((x !== pos.x || y !== pos.y) && open[key(x, y)]) beside.push({ x, y });
    }
  }
  const linked = beside.splice(0, 1);
  for (const tile of linked) {
    for (let i = beside.length - 1; i >= 0; i--) if (range(tile, beside[i]) === 1) linked.push(...beside.splice(i, 1));
  }
  return beside.length === 0;
}

// Whether a creep on one tile can touch both of these.
function shareTile(closed, a, b) {
  for (let x = a.x - 1; x <= a.x + 1; x++) {
    for (let y = a.y - 1; y <= a.y + 1; y++) {
      const tile = { x, y };
      if (!closed[key(x, y)] && range(tile, a) === 1 && range(tile, b) === 1) return true;
    }
  }
  return false;
}

function closedTiles(isWall, tiles) {
  const closed = new Uint8Array(2500);
  for (let tile = 0; tile < 2500; tile++) {
    if (tiles.has(tile) || isWall(tile % 50, Math.floor(tile / 50))) closed[tile] = 1;
  }
  return closed;
}

// Picks up to `count` tiles, nearest to the spawn first. They form a checkerboard, so creeps can pass between
// them. `blocked` holds the tiles creeps can't walk on, `occupied` every other tile that can't take a site, and
// `parked` the containers miners stand on: nobody can pass there, but haulers have to get to them. `keep` lists what
// else must keep a path: the other spawns, and what creeps load. A creep must get to every picked tile, and later ones
// must not lock it in: a builder works from 3 tiles away, but an extension in a pocket never fills (#247).
/** @param {any} options */
function plan({ spawn, sources, controller, isWall, blocked, occupied, parked = [], keep = [], count }) {
  const candidates = [];
  // The two outermost rows are left free, so exits stay usable.
  for (let x = 2; x <= 47; x++) {
    for (let y = 2; y <= 47; y++) {
      const pos = { x, y };
      const distance = range(pos, spawn);
      if (distance < 2 || distance > MAX_RANGE || (x + y) % 2 !== (spawn.x + spawn.y) % 2) continue;
      if (isWall(x, y) || blocked.has(key(x, y)) || occupied.has(key(x, y))) continue;
      if ([controller, ...sources].some((target) => range(pos, target) < 2)) continue;
      candidates.push(pos);
    }
  }
  candidates.sort((a, b) => range(a, spawn) - range(b, spawn));

  const closed = closedTiles(isWall, new Set([...blocked, ...parked.map((p) => key(p.x, p.y))]));
  let open = reachable(spawn, closed);
  // Targets that have a path now must keep it.
  const targets = [controller, ...sources, ...parked, ...keep].filter((target) => nextTo(open, target));
  const picked = [];
  for (const pos of candidates) {
    if (picked.length >= count) break;
    closed[key(pos.x, pos.y)] = 1;
    const after = canGoAround(open, pos) ? open.slice() : reachable(spawn, closed);
    after[key(pos.x, pos.y)] = 0;
    if (targets.every((target) => nextTo(after, target)) && nextTo(after, pos)) {
      picked.push(pos);
      targets.push(pos);
      open = after;
    } else closed[key(pos.x, pos.y)] = 0;
  }
  return picked;
}

// The tile for the next source container: beside the source that is the fewest steps from the spawn, on its nearest
// tile where a parked miner cuts nothing off. Null if no source has one. `occupied` includes the ring around the drop
// spot, which upgraders and haulers need. `keep` lists what must keep a tile beside it.
function planSourceContainer({ spawn, sources, isWall, blocked, occupied, parked, keep = [] }) {
  const closed = closedTiles(isWall, new Set([...blocked, ...parked.map((p) => key(p.x, p.y))]));
  const steps = reachable(spawn, closed);
  const size = (tiles) => tiles.reduce((n, step) => n + (step ? 1 : 0), 0);
  const candidates = [];
  for (const source of sources) {
    for (let x = source.x - 1; x <= source.x + 1; x++) {
      for (let y = source.y - 1; y <= source.y + 1; y++) {
        const tile = key(x, y);
        if (steps[tile] && !occupied.has(tile) && range({ x, y }, spawn) > 0) candidates.push({ x, y, steps: steps[tile] });
      }
    }
  }
  candidates.sort((a, b) => a.steps - b.steps);
  const before = size(steps);
  const targets = keep.filter((target) => nextTo(steps, target));
  for (const { x, y } of candidates) {
    closed[key(x, y)] = 1;
    const after = reachable(spawn, closed);
    after[key(x, y)] = 0;
    if (size(after) === before - 1 && targets.every((target) => nextTo(after, target))) return { x, y };
    closed[key(x, y)] = 0;
  }
  return null;
}

// A missing spawn comes first, then the tower, so that it gets the best tile left and is never kept waiting by extensions.
const STRUCTURES = [STRUCTURE_SPAWN, STRUCTURE_TOWER, STRUCTURE_EXTENSION];
// A second one from level 7, once time is short (remote.shortOfTime): the home mines rooms behind its neighbors. It stays
// when that ends. Level 8 allows a third, which did not pay.
const MOST_SPAWNS = 2;
// What creeps put energy into, also while it is only a site. What stands has a store.
const LOADED = [STRUCTURE_SPAWN, STRUCTURE_TOWER, STRUCTURE_EXTENSION, STRUCTURE_TERMINAL, STRUCTURE_LAB];
// What boosted upgraders need, in this order: the terminal is what the lab is filled from.
const INDUSTRY = [STRUCTURE_EXTRACTOR, STRUCTURE_TERMINAL, STRUCTURE_LAB];
const MAX_SEARCHES = 20; // times planLab numbers the room again at most
const LAB_RANGE = 5; // tiles from the terminal for a lab that finds no place beside the upgraders' way
const SPOT_FREE = 4; // tiles around the drop spot without lab and terminal: upgraders wait there for a place

// Ramparts over the spawn and the towers, one site at a time. Only a tower can keep them up, so it comes first.
/**
 * @param {Room} room
 * @param {Structure[]} structures
 */
function shield(room, structures) {
  const towers = structures.filter((s) => s.structureType === STRUCTURE_TOWER);
  if (towers.length === 0) return;
  const bare = [...room.find(FIND_MY_SPAWNS), ...towers].find(
    ({ pos }) => !structures.some((s) => s.structureType === STRUCTURE_RAMPART && range(s.pos, pos) === 0),
  );
  if (bare) room.createConstructionSite(bare.pos.x, bare.pos.y, STRUCTURE_RAMPART);
}

/** @param {string} type @param {Room} room */
function limit(type, room) {
  const { level } = room.controller;
  if (type === STRUCTURE_SPAWN) return remote.shortOfTime(room) ? Math.min(MOST_SPAWNS, CONTROLLER_STRUCTURES[type][level]) : 1;
  // The extractor only when our mineral is to be sold: without that it is 5,000 energy for nothing.
  if (type === STRUCTURE_EXTRACTOR) return level >= 6 && (market.mines(room.name) || market.sells(room)) ? 1 : 0;
  // Our mineral can be sold without a lab (#283).
  if (type === STRUCTURE_TERMINAL) return level >= 6 && (market.builds(room.name) || market.sells(room)) ? 1 : 0;
  if (INDUSTRY.includes(/** @type {any} */ (type))) return level >= 6 && market.builds(room.name) ? 1 : 0;
  if (type !== STRUCTURE_EXTENSION) return CONTROLLER_STRUCTURES[type][level];
  const { usual, crowded } = numbers(room);
  return Math.min(CONTROLLER_STRUCTURES[type][level], remote.readiesIn(room) || (remote.cramped() && hasTurn(room)) ? crowded : usual);
}

// The extensions of a home's row, and those while the CPU is the limit (remote.cramped).
/** @param {Room} room */
function numbers(room) {
  const row = strategy.of(room);
  const poor = remote.poorNeighbors(room.name);
  return { usual: poor ? row.poorExtensions : row.extensions, crowded: poor ? row.crowdedPoorExtensions : row.crowdedExtensions };
}

// The crowded numbers are built in one home at a time, as together they cost three homes 135,000 energy: first where the
// most remote haulers are at work. The turn stays until that home is done (handOn), as the count changes while it builds.
// A home without a spawn, or whose level has no more extensions to give, gets none. In Memory.cramped with the switch.
/** @param {Room} room */
function hasTurn(room) {
  const state = Memory.cramped;
  state.done = state.done || {};
  if (state.done[room.name]) return true;
  const waits = (name) => {
    const home = Game.rooms[name];
    if (state.done[name] || !remote.owned(name) || !economy.mainSpawn(home)) return false;
    const { usual, crowded } = numbers(home);
    return crowded > usual;
  };
  if (!state.turn || !waits(state.turn.home)) {
    const haulers = (name) => Object.values(Game.creeps).filter((c) => c.memory.role === 'remoteHauler' && c.memory.home === name).length;
    const [home] = Object.keys(Game.rooms).filter(waits).sort((a, b) => haulers(b) - haulers(a));
    if (home) state.turn = { home, since: Game.time };
    else delete state.turn;
  }
  return state.turn?.home === room.name;
}

// Ends a home's turn once its extensions stand, no tile is left for the rest, or it took TURN_TICKS: nothing that goes wrong
// in one home may keep the others waiting.
/**
 * @param {Room} room
 * @param {number} standing
 * @param {boolean} full whether no tile is left for another one
 */
function handOn(room, standing, full) {
  const turn = Memory.cramped?.turn;
  if (turn?.home !== room.name) return;
  if (!full && standing < limit(STRUCTURE_EXTENSION, room) && Game.time < turn.since + TURN_TICKS) return;
  Memory.cramped.done[room.name] = true;
  delete Memory.cramped.turn;
}

// The tiles for the lab and the terminal, { lab, terminal }, or null. The lab goes beside the way of a new upgrader from
// the spawn to the drop spot, the first tile it passes, so that it is boosted without a detour or a stop. The terminal
// goes so near that a hauler on one tile touches both. `terminal` is given once it stands. `ways` holds every tile
// that the creeps walk between spawn, sources and drop spot: none of them is built on. `reach` lists what must keep a path.
function planLab({ spawn, spot, way, ways, isWall, blocked, occupied, parked, reach, avoid, terminal = null }) {
  const closed = closedTiles(isWall, new Set([...blocked, ...parked.map((p) => key(p.x, p.y))]));
  const open = reachable(spawn, closed);
  const targets = reach.filter((target) => nextTo(open, target));
  const free = ({ x, y }) => x >= 2 && x <= 47 && y >= 2 && y <= 47 && range({ x, y }, spawn) > 1 && range({ x, y }, spot) > SPOT_FREE
    && !isWall(x, y) && !blocked.has(key(x, y)) && !occupied.has(key(x, y)) && !ways.has(key(x, y)) && !avoid.some((p) => range(p, { x, y }) < 2);
  // Whether everything keeps its path with these tiles built on. The room is numbered again only where creeps can't
  // simply go around them, and only MAX_SEARCHES times: that is heavy.
  let searches = 0;
  const cutsNothing = (tiles) => {
    let after = open.slice();
    let around = true;
    for (const p of tiles) {
      around = around && canGoAround(after, p);
      after[key(p.x, p.y)] = 0;
    }
    if (!around) {
      if (++searches > MAX_SEARCHES) return false;
      for (const p of tiles) closed[key(p.x, p.y)] = 1;
      after = reachable(spawn, closed);
      for (const p of tiles) closed[key(p.x, p.y)] = 0;
    }
    return targets.every((target) => nextTo(after, target)) && tiles.every((p) => nextTo(after, p));
  };
  const around = (pos, n) => {
    const tiles = [];
    for (let y = pos.y - n; y <= pos.y + n; y++) for (let x = pos.x - n; x <= pos.x + n; x++) if (free({ x, y })) tiles.push({ x, y });
    return tiles;
  };
  if (terminal) {
    // The creeps walk around the terminal now, maybe over the tile that was meant for the lab. A terminal without a lab
    // is worth nothing, so any tile beside their way will do then, and at last any near the terminal.
    const beside = way.flatMap((step) => around(step, 1));
    const together = beside.filter((lab) => range(lab, terminal) <= 2 && shareTile(closed, lab, terminal));
    const lab = [...together, ...beside, ...around(terminal, LAB_RANGE)].find((tile) => cutsNothing([tile]));
    return lab ? { lab, terminal } : null;
  }
  const tried = new Set();
  for (const step of way) {
    for (const lab of around(step, 1)) {
      if (tried.has(key(lab.x, lab.y))) continue;
      tried.add(key(lab.x, lab.y));
      for (const other of around(lab, 2)) {
        if (range(lab, other) > 0 && shareTile(closed, lab, other) && cutsNothing([lab, other])) return { lab, terminal: other };
      }
    }
  }
  return null;
}

// Extractor, terminal and lab, one after the other, once everything else stands and no site is open: together they
// cost 155,000 energy.
/**
 * @param {Room} room
 * @param {Structure[]} structures
 */
function industry(room, structures) {
  const type = INDUSTRY.find((t) => limit(t, room) > structures.filter((s) => s.structureType === t).length);
  if (!type) return;
  const [deposit] = room.find(FIND_MINERALS);
  if (type === STRUCTURE_EXTRACTOR) {
    if (deposit) room.createConstructionSite(deposit.pos.x, deposit.pos.y, type);
    return;
  }
  if (type === STRUCTURE_TERMINAL && !market.connected(room.name)) return;
  const spawn = economy.mainSpawn(room).pos;
  const spot = economy.dropSpot(room);
  const sources = room.find(FIND_SOURCES).map((s) => s.pos);
  const path = (from, to) => from.findPathTo(to, { ignoreCreeps: true, maxRooms: 1 }).map(({ x, y }) => ({ x, y }));
  const way = path(spawn, spot);
  const ways = new Set([way, ...sources.flatMap((s) => [path(s, spawn), path(s, spot)])].flat().map((p) => key(p.x, p.y)));
  const containers = structures.filter((s) => s.structureType === STRUCTURE_CONTAINER);
  const parked = containers.filter((c) => range(c.pos, spot) > 0 && sources.some((s) => range(c.pos, s) <= 1)).map((c) => c.pos);
  const standing = structures.find((s) => s.structureType === STRUCTURE_TERMINAL);
  const avoid = [room.controller.pos, ...sources, ...(deposit ? [deposit.pos] : [])];
  const places = planLab({
    spawn, spot, way, ways, parked, avoid, ...tilesOf(room, structures),
    reach: [...avoid, spot, ...parked, ...structures.filter((s) => 'store' in s).map((s) => s.pos)],
    terminal: standing ? standing.pos : null,
  });
  const at = places && (type === STRUCTURE_TERMINAL ? places.terminal : places.lab);
  if (at) room.createConstructionSite(at.x, at.y, type);
}

// `blocked` holds the tiles creeps can't walk on, `occupied` every other tile that can't take a site.
/**
 * @param {Room} room
 * @param {(Structure | ConstructionSite)[]} objects
 */
function tilesOf(room, objects) {
  const blocked = new Set();
  const occupied = new Set();
  const obstacles = /** @type {string[]} */ (OBSTACLE_OBJECT_TYPES);
  for (const o of objects) (obstacles.includes(o.structureType) ? blocked : occupied).add(key(o.pos.x, o.pos.y));
  const { haulers } = economy.dropRing(room);
  // Haulers drop energy here and come and go beside it, so these tiles have to stay walkable.
  for (const tile of [economy.dropSpot(room), ...haulers]) occupied.add(key(tile.x, tile.y));
  const terrain = room.getTerrain();
  const isWall = (x, y) => terrain.get(x, y) === TERRAIN_MASK_WALL;
  return { blocked, occupied, isWall };
}

/** @param {Room} room */
function run(room) {
  const spawn = economy.mainSpawn(room);
  if (!spawn) return;
  const structures = room.find(FIND_STRUCTURES);
  shield(room, structures);
  const sites = room.find(FIND_CONSTRUCTION_SITES);
  const containers = [...structures, ...sites].filter((s) => s.structureType === STRUCTURE_CONTAINER);
  const spot = economy.dropSpot(room);
  const onSpot = (c) => range(c.pos, spot) === 0;
  const sources = room.find(FIND_SOURCES).map((s) => s.pos);
  const filled = (source) => containers.some((c) => !onSpot(c) && range(c.pos, source) <= 1);
  const spotEmpty = !containers.some(onSpot);
  const bare = sources.filter((source) => !filled(source));
  const building = sites.some((s) => s.structureType === STRUCTURE_CONTAINER);
  const missing = STRUCTURES.map((type) => {
    const placed = [...structures, ...sites].filter((s) => s.structureType === type).length;
    return { type, count: limit(type, room) - placed };
  }).filter(({ count }) => count > 0);
  const built = (list) => list.filter((s) => s.structureType === STRUCTURE_EXTENSION).length;
  handOn(room, built(structures), false);
  if (missing.length === 0 && sites.length === 0) industry(room, structures);
  if (missing.length === 0 && (building || (!spotEmpty && bare.length === 0))) return;

  const { blocked, occupied, isWall } = tilesOf(room, [...structures, ...sites]);
  const { places } = economy.dropRing(room);
  /** @type {{ x: number, y: number }[]} */
  const parked = containers.filter((c) => !onSpot(c) && sources.some((s) => range(c.pos, s) <= 1)).map((c) => c.pos);

  // What creeps load, standing or being built: nothing new may lock it in. Also the other spawns, and what is picked now.
  /** @type {{ x: number, y: number }[]} */
  const loaded = [...structures, ...sites]
    .filter((s) => 'store' in s || LOADED.includes(/** @type {any} */ (s.structureType)))
    .filter((s) => range(s.pos, spawn.pos) > 0)
    .map((s) => s.pos);

  // Containers come before the extensions: they stop decay, and extensions don't. The sources' own come first, because
  // the miners build them where the energy already is. The one on the drop spot follows.
  let waiting = building;
  let left = bare;
  while (left.length > 0) {
    const next = planSourceContainer({
      spawn: spawn.pos,
      sources: left,
      isWall,
      blocked,
      occupied: new Set([...occupied, ...places.map((p) => key(p.x, p.y))]),
      parked,
      keep: loaded,
    });
    // A container that can't be placed must not hold up the extensions.
    if (!next || room.createConstructionSite(next.x, next.y, STRUCTURE_CONTAINER) !== OK) break;
    waiting = true;
    occupied.add(key(next.x, next.y));
    parked.push(next);
    left = left.filter((s) => range(next, s) > 1);
  }
  // Level 1 needs only 200 energy to end, so nothing is built there that takes a builder.
  if (!waiting && spotEmpty && room.controller.level > 1) {
    waiting = room.createConstructionSite(spot.x, spot.y, STRUCTURE_CONTAINER) === OK;
  }

  // At level 2 beside good neighbors, and while there is a neighbor to race for, extensions don't wait for the containers (remote.racing).
  const held = waiting && !remote.racing(room) && economy.controllerPile(room) < EXTENSIONS_BESIDE;
  for (const { type, count } of missing) {
    if (type === STRUCTURE_EXTENSION && held) continue;
    const positions = plan({
      spawn: spawn.pos,
      sources,
      controller: room.controller.pos,
      isWall,
      blocked,
      occupied,
      parked,
      keep: loaded,
      count,
    });
    if (type === STRUCTURE_EXTENSION && positions.length === 0 && built(sites) === 0) handOn(room, built(structures), true);
    for (const { x, y } of positions) {
      room.createConstructionSite(x, y, type);
      blocked.add(key(x, y));
      loaded.push({ x, y });
    }
  }
}

// Whether a home still builds the crowded numbers before the next claim (remote.readies).
const readying = () =>
  remote.readies() &&
  Object.keys(Game.rooms).filter(remote.owned).some((name) => {
    const room = Game.rooms[name];
    if (!remote.readiesIn(room)) return false;
    return room.find(FIND_MY_STRUCTURES, { filter: (s) => s.structureType === STRUCTURE_EXTENSION }).length < limit(STRUCTURE_EXTENSION, room);
  });

module.exports = { run, readying, plan, planLab, planSourceContainer };
