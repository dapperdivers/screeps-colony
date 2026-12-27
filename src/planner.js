// Places extension sites near the spawn whenever the controller level allows more.
const MAX_RANGE = 10;

const range = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const key = (x, y) => y * 50 + x;

// Every tile a creep can walk to from the start position.
function reachable(start, isWall, blocked) {
  const seen = new Set([key(start.x, start.y)]);
  const queue = [start];
  for (let i = 0; i < queue.length; i++) {
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const x = queue[i].x + dx;
        const y = queue[i].y + dy;
        if (x < 0 || y < 0 || x > 49 || y > 49 || seen.has(key(x, y))) continue;
        if (isWall(x, y) || blocked.has(key(x, y))) continue;
        seen.add(key(x, y));
        queue.push({ x, y });
      }
    }
  }
  return seen;
}

function nextTo(tiles, pos) {
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      if ((dx || dy) && tiles.has(key(pos.x + dx, pos.y + dy))) return true;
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

  const taken = new Set(blocked);
  let open = reachable(spawn, isWall, taken);
  // Targets that have a path now must keep it.
  const targets = [controller, ...sources].filter((target) => nextTo(open, target));
  const picked = [];
  for (const pos of candidates) {
    if (picked.length >= count) break;
    taken.add(key(pos.x, pos.y));
    const after = reachable(spawn, isWall, taken);
    if (targets.every((target) => nextTo(after, target))) picked.push(pos);
    else taken.delete(key(pos.x, pos.y));
  }
  return picked;
}

function run(room) {
  const spawn = room.find(FIND_MY_SPAWNS)[0];
  if (!spawn) return;
  const structures = room.find(FIND_STRUCTURES);
  const sites = room.find(FIND_CONSTRUCTION_SITES);
  const extensions = [...structures, ...sites].filter((s) => s.structureType === STRUCTURE_EXTENSION);
  const count = CONTROLLER_STRUCTURES[STRUCTURE_EXTENSION][room.controller.level] - extensions.length;
  if (count <= 0) return;

  const blocked = new Set();
  const occupied = new Set();
  for (const o of [...structures, ...sites]) {
    (OBSTACLE_OBJECT_TYPES.includes(o.structureType) ? blocked : occupied).add(key(o.pos.x, o.pos.y));
  }
  const terrain = room.getTerrain();
  const positions = plan({
    spawn: spawn.pos,
    sources: room.find(FIND_SOURCES).map((s) => s.pos),
    controller: room.controller.pos,
    isWall: (x, y) => terrain.get(x, y) === TERRAIN_MASK_WALL,
    blocked,
    occupied,
    count,
  });
  for (const { x, y } of positions) room.createConstructionSite(x, y, STRUCTURE_EXTENSION);
}

module.exports = { run, plan };
