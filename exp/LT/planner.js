// Places tower and extension sites near the spawn whenever the controller level allows more.
const economy = require('economy');

const MAX_RANGE = 10;

const range = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const key = (x, y) => y * 50 + x;

// Marks every tile a creep can walk to from the start position. Plain arrays keep this cheap on CPU.
function reachable(start, closed) {
  const seen = new Uint8Array(2500);
  const queue = [key(start.x, start.y)];
  seen[queue[0]] = 1;
  for (let i = 0; i < queue.length; i++) {
    const cx = queue[i] % 50;
    const cy = (queue[i] - cx) / 50;
    for (let y = Math.max(cy - 1, 0); y <= Math.min(cy + 1, 49); y++) {
      for (let x = Math.max(cx - 1, 0); x <= Math.min(cx + 1, 49); x++) {
        const tile = key(x, y);
        if (seen[tile] || closed[tile]) continue;
        seen[tile] = 1;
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

// Picks up to `count` tiles, nearest to the spawn first. They form a checkerboard, so creeps can pass between
// them. `blocked` holds the tiles creeps can't walk on, `occupied` every other tile that can't take a site.
function plan({ spawn, sources, controller, isWall, blocked, occupied, count }) {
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

  const closed = new Uint8Array(2500);
  for (let tile = 0; tile < 2500; tile++) {
    if (blocked.has(tile) || isWall(tile % 50, Math.floor(tile / 50))) closed[tile] = 1;
  }
  const open = reachable(spawn, closed);
  // Targets that have a path now must keep it.
  const targets = [controller, ...sources].filter((target) => nextTo(open, target));
  const picked = [];
  for (const pos of candidates) {
    if (picked.length >= count) break;
    closed[key(pos.x, pos.y)] = 1;
    const after = reachable(spawn, closed);
    if (targets.every((target) => nextTo(after, target))) picked.push(pos);
    else closed[key(pos.x, pos.y)] = 0;
  }
  return picked;
}

// The tower comes first, so it gets the best tile and is never kept waiting by extensions.
const STRUCTURES = [STRUCTURE_TOWER, STRUCTURE_EXTENSION];

/** @param {Room} room */
function run(room) {
  const spawn = room.find(FIND_MY_SPAWNS)[0];
  if (!spawn) return;
  const structures = room.find(FIND_STRUCTURES);
  const sites = room.find(FIND_CONSTRUCTION_SITES);
  const missing = STRUCTURES.map((type) => {
    const placed = [...structures, ...sites].filter((s) => s.structureType === type).length;
    return { type, count: CONTROLLER_STRUCTURES[type][room.controller.level] - placed };
  }).filter(({ count }) => count > 0);
  if (missing.length === 0) return;

  const blocked = new Set();
  const occupied = new Set();
  const obstacles = /** @type {string[]} */ (OBSTACLE_OBJECT_TYPES);
  for (const o of [...structures, ...sites]) {
    (obstacles.includes(o.structureType) ? blocked : occupied).add(key(o.pos.x, o.pos.y));
  }
  // Haulers drop energy here and come and go beside it, so these tiles have to stay walkable.
  for (const tile of [economy.dropSpot(room), ...economy.dropRing(room).haulers]) occupied.add(key(tile.x, tile.y));
  const terrain = room.getTerrain();
  for (const { type, count } of missing) {
    const positions = plan({
      spawn: spawn.pos,
      sources: room.find(FIND_SOURCES).map((s) => s.pos),
      controller: room.controller.pos,
      isWall: (x, y) => terrain.get(x, y) === TERRAIN_MASK_WALL,
      blocked,
      occupied,
      count,
    });
    for (const { x, y } of positions) {
      room.createConstructionSite(x, y, type);
      blocked.add(key(x, y));
    }
  }
}

module.exports = { run, plan };
