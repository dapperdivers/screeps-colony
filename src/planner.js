// Places spawn, tower, rampart, extension and container sites near the spawn whenever the controller level allows more, and at
// level 6 what boosted upgraders need, if the market says that it pays.
const economy = require('economy');
const hub = require('hub');
const market = require('market');
const remote = require('remote');
const strategy = require('strategy');

const MAX_RANGE = 10;
// Energy waiting at the controller from which extensions start while a container is still being built: the upgraders
// can't use it, and it decays.
const EXTENSIONS_BESIDE = 1000;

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

// Picks up to `count` tiles, nearest to the spawn first, or to `near`. They form a checkerboard, so creeps can pass between
// them. `blocked` holds the tiles creeps can't walk on, `occupied` every other tile that can't take a site, and
// `parked` the containers miners stand on: nobody can pass there, but haulers have to get to them. `keep` lists what
// else must keep a path: the other spawns, and what creeps load. A creep must get to every picked tile, and later ones
// must not lock it in: a builder works from 3 tiles away, but an extension in a pocket never fills (#247).
/** @param {any} options */
function plan({ spawn, near = spawn, sources, controller, isWall, blocked, occupied, parked = [], keep = [], count }) {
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
  candidates.sort((a, b) => range(a, near) - range(b, near));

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

const BEFORE_STORE = 4; // the row for a room of a higher level whose store is still missing
/** @param {string} type @param {Room} room */
function limit(type, room) {
  const { level } = room.controller;
  if (type === STRUCTURE_SPAWN) return remote.shortOfTime(room) ? Math.min(MOST_SPAWNS, CONTROLLER_STRUCTURES[type][level]) : 1;
  // The extractor only when our mineral is to be sold: without that it is 5,000 energy for nothing.
  if (type === STRUCTURE_EXTRACTOR) return level >= 6 && market.mines(room.name) ? 1 : 0;
  if (INDUSTRY.includes(/** @type {any} */ (type))) return level >= 6 && market.builds(room.name) ? 1 : 0;
  if (type !== STRUCTURE_EXTENSION) return CONTROLLER_STRUCTURES[type][level];
  // More of them only once a filler can serve them from a store (base()).
  const row = strategy.of(room);
  const { extensions, poorExtensions } = row.store && !hub.state(room).store ? strategy.at(Math.min(level, BEFORE_STORE)) : row;
  return Math.min(CONTROLLER_STRUCTURES[type][level], remote.poorNeighbors(room.name) ? poorExtensions : extensions);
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

const HUB_RANGE = 3; // tiles from the spawn to the store at most
const LINK_RANGE = 2; // from the drop spot to the link there: beside the places, not on one

const ringOf = (pos, n) => {
  const tiles = [];
  for (let x = pos.x - n; x <= pos.x + n; x++) for (let y = pos.y - n; y <= pos.y + n; y++) if (range({ x, y }, pos) === n) tiles.push({ x, y });
  return tiles;
};

// The places of the store, the tile the filler works from, the links and two free tiles for a terminal and a lab, which
// touch the store and the filler's tile too. Null where there is no room. `standing` is a store that stands already;
// `containers` are those of the sources, and `far` the source whose link is wanted.
/** @param {any} options */
function planHub({ spawn, spot, places, haulers, sources, controller, containers, far, isWall, blocked, occupied, keep, beside, standing }) {
  const closed = closedTiles(isWall, new Set([...blocked, ...containers.map((c) => key(c.x, c.y))]));
  const open = reachable(spawn, closed);
  const targets = [controller, ...sources, ...containers, ...keep].filter((t) => nextTo(open, t));
  const used = new Set([...haulers, ...places, spot].map((t) => key(t.x, t.y)));
  const free = ({ x, y }) =>
    x >= 2 && x <= 47 && y >= 2 && y <= 47 && !isWall(x, y) && !blocked.has(key(x, y)) && !occupied.has(key(x, y)) && !used.has(key(x, y));
  const away = (tile) => range(tile, spawn) > 1 && [controller, ...sources].every((t) => range(t, tile) > 1);
  /** @type {{ x: number, y: number }[]} */
  const taken = [];
  // Whether everything still has its path with these tiles closed too, and the filler gets to where it works.
  const fits = (tiles, stand) => {
    const all = [...taken, ...tiles];
    for (const t of all) closed[key(t.x, t.y)] = 1;
    const after = reachable(spawn, closed);
    for (const t of all) closed[key(t.x, t.y)] = 0;
    return targets.every((t) => nextTo(after, t)) && (!stand || Boolean(after[key(stand.x, stand.y)]));
  };
  const touches = (tile) => places.filter((p) => range(p, tile) === 1).length;
  const [feed] = ringOf(spot, LINK_RANGE)
    .filter((t) => free(t) && away(t) && !haulers.some((h) => range(h, t) < 1) && touches(t) > 0)
    .sort((a, b) => touches(b) - touches(a) || haulers.filter((h) => range(h, a) === 1).length - haulers.filter((h) => range(h, b) === 1).length)
    .filter((t, i) => i < MAX_SEARCHES && fits([t]));
  if (feed) taken.push(feed);
  const atSpot = beside === 'spot';
  if (atSpot && !feed && !standing) return null;
  const stores = standing ? [standing] : atSpot ? [feed] : [...ringOf(spawn, 2), ...ringOf(spawn, HUB_RANGE)].filter((t) => free(t) && away(t));
  let searches = 0;
  for (const store of stores.sort((a, b) => range(a, spot) - range(b, spot))) {
    const around = ringOf(store, 1).filter(free);
    // Beside the spawn as well, the filler fills it without a step.
    for (const stand of around.sort((a, b) => range(a, spawn) - range(b, spawn))) {
      const reach = around.filter((t) => range(t, stand) === 1 && away(t));
      const other = ringOf(stand, 1).filter((t) => free(t) && away(t) && range(t, store) > 0 && !reach.includes(t));
      const link = other[0] || reach[2];
      if (!link || reach.length < 2 || ++searches > MAX_SEARCHES) continue;
      const two = reach.filter((t) => t !== link).slice(0, 2);
      if (!fits([store, link, ...two], stand)) continue;
      taken.push(store, link, ...two);
      const container = far && containers.find((c) => range(c, far) <= 1);
      const source = container && ringOf(container, 1).find((t) => free(t) && range(t, spawn) > 1 && !taken.some((o) => range(o, t) === 0) && fits([t]));
      return { store, stand, link, free: two, ...(feed && { spot: feed }), ...(source && { source: { ...source, id: far.id } }) };
    }
  }
  return null;
}

// The store, then the links, then, once the extensions stand, the road: one after the other, because builders work on
// what is furthest along. True while something of it is still to come before the extensions.
/** @param {Room} room @param {Structure[]} structures @param {ConstructionSite[]} sites @param {boolean} grown */
function base(room, structures, sites, grown) {
  const row = strategy.of(room);
  const home = Memory.homes && Memory.homes[room.name];
  if (!row.store || !home) return false;
  if (!home.hub) home.hub = placeHub(room, structures, sites, row) || {};
  const { hub: places } = home;
  if (!places.store) return false;
  const all = [...structures, ...sites];
  const missing = (tile, type) => !all.some((s) => s.structureType === type && range(s.pos, tile) === 0);
  const put = ({ x, y }, type) => room.createConstructionSite(x, y, type) === OK;
  const store = row.store === 'storage' ? STRUCTURE_STORAGE : STRUCTURE_CONTAINER;
  const stands = structures.some((s) => [STRUCTURE_STORAGE, STRUCTURE_CONTAINER].includes(/** @type {any} */ (s.structureType)) && range(s.pos, places.store) === 0);
  // What this level had before the store comes first: it may have been lost.
  if (!stands) return grown && missing(places.store, store) ? put(places.store, store) : false;
  const tiles = { hub: places.link, spot: row.hub === 'spot' ? undefined : places.spot, source: places.source };
  const links = row.links.map((name) => tiles[name]).filter((t) => t).slice(0, CONTROLLER_STRUCTURES[STRUCTURE_LINK][room.controller.level]);
  const next = links.filter((t) => missing(t, STRUCTURE_LINK));
  if (next.length > 0) return next.map((t) => put(t, STRUCTURE_LINK)).some((ok) => ok);
  if (sites.some((s) => s.structureType === STRUCTURE_LINK)) return true;
  if (row.roads && grown) pave(room, structures, sites, places);
  return false;
}

/** @param {Room} room @param {Structure[]} structures @param {ConstructionSite[]} sites @param {typeof strategy.LEVELS[number]} row */
function placeHub(room, structures, sites, row) {
  const spawn = economy.mainSpawn(room).pos;
  const spot = economy.dropSpot(room);
  const sources = room.find(FIND_SOURCES);
  const steps = (s) => spawn.findPathTo(s.pos, { ignoreCreeps: true, maxRooms: 1 }).length;
  const [far] = sources.length > 1 ? [...sources].sort((a, b) => steps(b) - steps(a)) : [];
  const all = [...structures, ...sites];
  const containers = all.filter((c) => c.structureType === STRUCTURE_CONTAINER && range(c.pos, spot) > 0 && sources.some((s) => range(c.pos, s.pos) <= 1));
  const standing = structures.find((s) => s.structureType === STRUCTURE_STORAGE);
  const plain = ({ x, y }) => ({ x, y });
  return planHub({
    spawn: plain(spawn), spot: plain(spot), ...tilesOf(room, all),
    places: economy.dropRing(room).places.map(plain),
    haulers: economy.dropRing(room).haulers.map(plain),
    sources: sources.map((s) => plain(s.pos)),
    controller: plain(room.controller.pos),
    containers: containers.map((c) => plain(c.pos)),
    far: far && { ...plain(far.pos), id: far.id },
    keep: [plain(spot), ...all.filter((s) => LOADED.includes(/** @type {any} */ (s.structureType))).map((s) => plain(s.pos))],
    beside: row.hub,
    standing: standing && plain(standing.pos),
  });
}

// The road from the store to the nearest source that has no link. Its haulers get fewer MOVE once all of it stands.
/** @param {Room} room @param {Structure[]} structures @param {ConstructionSite[]} sites @param {any} places */
function pave(room, structures, sites, places) {
  if (!places.trunk) {
    const from = new RoomPosition(places.store.x, places.store.y, room.name);
    const ways = room
      .find(FIND_SOURCES)
      .filter((s) => !(places.source && places.source.id === s.id && hub.linkOf(s)))
      .map((s) => ({ source: s.id, tiles: from.findPathTo((economy.sourceContainer(s) || s).pos, { ignoreCreeps: true, maxRooms: 1, range: 1 }).map(({ x, y }) => ({ x, y })) }))
      .sort((a, b) => a.tiles.length - b.tiles.length);
    if (!ways.length) return;
    places.trunk = ways[0];
  }
  const road = (list, tile) => list.some((s) => s.structureType === STRUCTURE_ROAD && range(s.pos, tile) === 0);
  const bare = places.trunk.tiles.filter((t) => !road(structures, t));
  places.paved = bare.length === 0;
  for (const t of bare) if (!road(sites, t)) room.createConstructionSite(t.x, t.y, STRUCTURE_ROAD);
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
  const { store, stand, link, spot, source, free = [] } = hub.state(room).plan;
  for (const tile of [economy.dropSpot(room), ...haulers, store, stand, link, spot, source, ...free].filter((t) => t)) occupied.add(key(tile.x, tile.y));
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
  const ready = !building && !spotEmpty && bare.length === 0 && missing.every(({ type }) => type === STRUCTURE_EXTENSION);
  if (ready && base(room, structures, sites, missing.length === 0)) return;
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
      near: type === STRUCTURE_EXTENSION ? hub.state(room).plan.stand : undefined,
      sources,
      controller: room.controller.pos,
      isWall,
      blocked,
      occupied,
      parked,
      keep: loaded,
      count,
    });
    for (const { x, y } of positions) {
      room.createConstructionSite(x, y, type);
      blocked.add(key(x, y));
      loaded.push({ x, y });
    }
  }
}

module.exports = { run, plan, planHub, planLab, planSourceContainer };
