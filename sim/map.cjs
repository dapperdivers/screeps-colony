// Builds a world from a seed: the colony's room and its neighbors. The same seed always gives the same world.
// Pure: it needs no server, and it never uses Math.random.
const { random } = require('./random.cjs');

const SIZE = 50;
const PLAIN = 0;
const WALL = 1;
const SWAMP = 2;
const HOME = 'W0N1';

// Each side of the home room: the room behind it, the room behind that one, the side of both that faces home, and the
// tile at position i. `far` is one room farther still: only a wide or a deep map has it, and `last`, behind it, only a deep one.
const SIDES = {
  top: { room: 'W0N2', outer: 'W0N3', far: 'W0N4', last: 'W0N5', opposite: 'bottom', tile: (i, depth) => [i, depth] },
  right: { room: 'E0N1', outer: 'E1N1', far: 'E2N1', last: 'E3N1', opposite: 'left', tile: (i, depth) => [SIZE - 1 - depth, i] },
  bottom: { room: 'W0N0', outer: 'W0S0', far: 'W0S1', last: 'W0S2', opposite: 'top', tile: (i, depth) => [i, SIZE - 1 - depth] },
  left: { room: 'W1N1', outer: 'W2N1', far: 'W3N1', last: 'W4N1', opposite: 'right', tile: (i, depth) => [depth, i] },
};

// The room at a corner of home's row, between the rooms behind two sides. Only a keeper room of a poor map lies there.
const CORNERS = { 'top left': 'W1N2', 'top right': 'E0N2', 'bottom left': 'W1N0', 'bottom right': 'E0N0' };

const between = (rng, min, max) => min + Math.floor(rng() * (max - min + 1));
const distance = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const inside = (x, y) => x >= 0 && y >= 0 && x < SIZE && y < SIZE;

function around(x, y) {
  const tiles = [];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if ((dx || dy) && inside(x + dx, y + dy)) tiles.push([x + dx, y + dy]);
    }
  }
  return tiles;
}

// Random walks with a thick brush give irregular patches.
function paint(rng, tiles, value, patches) {
  for (let p = 0; p < patches; p++) {
    let x = between(rng, 1, SIZE - 2);
    let y = between(rng, 1, SIZE - 2);
    for (let step = between(rng, 5, 30); step > 0; step--) {
      for (const [bx, by] of [[x, y], [x + 1, y], [x, y + 1], [x + 1, y + 1]]) {
        if (inside(bx, by)) tiles[by * SIZE + bx] = value;
      }
      x = Math.min(SIZE - 2, Math.max(1, x + between(rng, -1, 1)));
      y = Math.min(SIZE - 2, Math.max(1, y + between(rng, -1, 1)));
    }
  }
}

// Which tiles a creep can walk to from `start`. Room objects block the way.
function flood(tiles, blocked, start) {
  const seen = new Set([start[1] * SIZE + start[0]]);
  const queue = [start];
  for (let head = 0; head < queue.length; head++) {
    for (const [x, y] of around(...queue[head])) {
      const i = y * SIZE + x;
      if (seen.has(i) || tiles[i] === WALL || blocked.has(i)) continue;
      seen.add(i);
      queue.push([x, y]);
    }
  }
  return seen;
}

// One attempt at a room. Returns null if something in it cannot be reached.
// `wanted` lists the objects to place; `spawn` says whether the colony starts here.
function tryRoom(rng, exits, wanted, spawn) {
  const tiles = new Array(SIZE * SIZE).fill(PLAIN);
  paint(rng, tiles, SWAMP, between(rng, 4, 9));
  paint(rng, tiles, WALL, between(rng, 8, 18));
  for (let i = 0; i < SIZE; i++) {
    for (const side of Object.values(SIDES)) {
      const [x, y] = side.tile(i, 0);
      tiles[y * SIZE + x] = WALL;
    }
  }
  const exitTiles = [];
  for (const { side, from, to } of exits) {
    for (let i = from; i <= to; i++) {
      for (const depth of [0, 1, 2]) {
        const [x, y] = SIDES[side].tile(i, depth);
        tiles[y * SIZE + x] = PLAIN;
      }
      exitTiles.push(SIDES[side].tile(i, 0));
    }
  }

  const placed = [];
  const place = (type, margin) => {
    for (let attempt = 0; attempt < 200; attempt++) {
      const at = { type, x: between(rng, margin, SIZE - 1 - margin), y: between(rng, margin, SIZE - 1 - margin) };
      if (placed.every((o) => distance(o, at) >= (o.type === type ? 15 : 8))) {
        placed.push(at);
        return true;
      }
    }
    return false;
  };
  if (spawn && !place('spawn', 10)) return null;
  if (!wanted.every((type) => place(type, 4))) return null;

  // Room to build around the spawn. Everything else sits in rock, as in the game.
  const blocked = new Set();
  for (const { type, x, y } of placed) {
    blocked.add(y * SIZE + x);
    if (type === 'spawn') {
      for (let dy = -3; dy <= 3; dy++) {
        for (let dx = -3; dx <= 3; dx++) tiles[(y + dy) * SIZE + x + dx] = PLAIN;
      }
    } else {
      tiles[y * SIZE + x] = WALL;
    }
  }

  const start = spawn ? [placed[0].x + 1, placed[0].y] : exitTiles[0];
  const reached = flood(tiles, blocked, start);
  const has = ([x, y]) => reached.has(y * SIZE + x);
  // Two free tiles next to each object, so more than one creep can work it.
  const reachable = (o) => o.type === 'spawn' || around(o.x, o.y).filter(has).length >= 2;
  if (!exitTiles.every(has) || !placed.every(reachable)) return null;
  return { terrain: tiles.join(''), objects: placed };
}

// Every room with a controller has a mineral in the game, and other bots rely on it. It goes into rock that is already
// there, so the terrain doesn't change.
function addMineral(rng, { terrain, objects }, [exit]) {
  const tiles = [...terrain].map(Number);
  const [startX, startY] = SIDES[exit.side].tile(exit.from, 0);
  const reached = flood(tiles, new Set(), [startX, startY]);
  const spots = [];
  for (let y = 4; y < SIZE - 4; y++) {
    for (let x = 4; x < SIZE - 4; x++) {
      if (tiles[y * SIZE + x] !== WALL || objects.some((o) => distance(o, { x, y }) < 4)) continue;
      if (around(x, y).filter(([ax, ay]) => reached.has(ay * SIZE + ax)).length >= 2) spots.push({ type: 'mineral', x, y });
    }
  }
  if (!spots.length) throw new Error('no rock for a mineral');
  objects.push(spots[between(rng, 0, spots.length - 1)]);
}

function buildRoom(rng, exits, wanted, spawn = false) {
  for (let attempt = 0; attempt < 1000; attempt++) {
    const room = tryRoom(rng, exits, wanted, spawn);
    if (room) return room;
  }
  throw new Error('could not generate a room');
}

// An exit on the side of a room that faces away from home, and the empty room behind it. `from` is a tile of the
// entrance on the side towards home. Returns the exit too. The game's invaders only come
// through an exit to a room that nobody owns or reserves. With `entrance` home lies on that side, and the exit may be on any other. Only tiles on the edge open, where a creep from home can reach
// the tile inside, so nothing else in the room changes.
function addOuterExit(rng, room, { side, from, entrance = SIDES[side].opposite }) {
  const tiles = [...room.terrain].map(Number);
  const at = ([x, y]) => y * SIZE + x;
  const blocked = new Set(room.objects.map(({ x, y }) => at([x, y])));
  const reached = flood(tiles, blocked, SIDES[entrance].tile(from, 0));
  const size = between(rng, 4, 11);
  const fits = (start) => Array.from({ length: size }, (_, i) => start + i).every((i) => reached.has(at(SIDES[side].tile(i, 1))));
  const starts = Array.from({ length: SIZE - 1 - size }, (_, i) => i + 1).filter(fits);
  if (!starts.length) throw new Error('no place for an outer exit');
  const start = starts[between(rng, 0, starts.length - 1)];
  const behind = new Array(SIZE * SIZE).fill(PLAIN);
  for (let i = 0; i < SIZE; i++) {
    for (const { tile } of Object.values(SIDES)) behind[at(tile(i, 0))] = WALL;
  }
  for (let i = start; i < start + size; i++) {
    tiles[at(SIDES[side].tile(i, 0))] = PLAIN;
    behind[at(SIDES[SIDES[side].opposite].tile(i, 0))] = PLAIN;
  }
  room.terrain = tiles.join('');
  return { exit: { side, from: start, to: start + size - 1 }, behind: { terrain: behind.join(''), objects: [] } };
}

// A room of source keepers: three sources, a mineral, a lair near each of them and no controller. The lairs are in rock,
// as in the game, and a keeper takes the first source or mineral within 5 tiles of its lair.
function keeperRoom(rng, exit) {
  const entrance = [{ ...exit, side: SIDES[exit.side].opposite }];
  for (let attempt = 0; attempt < 1000; attempt++) {
    const room = buildRoom(rng, entrance, ['source', 'source', 'source', 'mineral']);
    const reached = flood([...room.terrain].map(Number), new Set(), SIDES[entrance[0].side].tile(exit.from, 0));
    const lairs = room.objects.map((own) => {
      const spots = [];
      for (let y = own.y - 5; y <= own.y + 5; y++) {
        for (let x = own.x - 5; x <= own.x + 5; x++) {
          const at = { type: 'keeperLair', x, y };
          if (x < 2 || y < 2 || x > SIZE - 3 || y > SIZE - 3 || distance(at, own) < 3) continue;
          if (room.terrain[y * SIZE + x] !== String(WALL) || !around(x, y).some(([ax, ay]) => reached.has(ay * SIZE + ax))) continue;
          if (room.objects.every((o) => o === own || distance(o, at) > 5)) spots.push(at);
        }
      }
      return spots.length ? spots[between(rng, 0, spots.length - 1)] : null;
    });
    if (lairs.every(Boolean)) return { terrain: room.terrain, objects: [...room.objects, ...lairs] };
  }
  throw new Error('could not generate a keeper room');
}

// Puts a keeper room behind the free neighbor `near`, entered from home through `side`, on one of its closed sides. Only
// that exit changes.
function addKeepers(rng, rooms, near, { side, from }) {
  const closed = side === 'top' || side === 'bottom' ? ['left', 'right'] : ['top', 'bottom'];
  if (between(rng, 0, 1)) closed.reverse();
  for (const turn of closed) {
    let exit;
    try {
      ({ exit } = addOuterExit(rng, near, { side: turn, from, entrance: SIDES[side].opposite }));
    } catch {
      continue; // rock or an object is in the way everywhere: the other side
    }
    const name = CORNERS[`${side} ${turn}`] || CORNERS[`${turn} ${side}`];
    rooms[name] = keeperRoom(rng, exit);
    return name;
  }
  throw new Error('no place for a keeper room');
}

// Returns { spawn: {x, y}, rooms: { name: { terrain, objects } } }. terrain has one character per tile,
// row by row: 0 plain, 1 wall, 2 swamp. The home room is W0N1. Behind each neighbor lies an empty room for the invaders.
// With `wide` that room is like a neighbor, with a controller, one or two sources and a mineral, and the empty one lies
// behind it. The home room and the neighbors are the same either way.
// With `keepers`, beside `poor` and `deep`, a keeper room lies behind the free neighbor too, and `keepers` in the result names it.
// With `deep`, beside `wide` or `poor`, `far` has a controller, sources and a mineral too, and `last` behind it as well.
function generateMap(seed, { wide = false, deep = false, poor = false, reserved = false, lapse = false, contest = null, split = false, keepers = false } = {}) {
  if (poor) return generatePoor(seed, { deep, reserved, lapse, contest, split, keepers });
  const rng = random(seed);
  const sides = Object.keys(SIDES);
  for (let i = sides.length - 1; i > 0; i--) {
    const j = between(rng, 0, i);
    [sides[i], sides[j]] = [sides[j], sides[i]];
  }
  const exits = sides.slice(0, between(rng, 2, 4)).map((side) => {
    const from = between(rng, 5, 33);
    return { side, from, to: from + between(rng, 4, 11) };
  });

  // Minerals have their own random numbers. Drawing from `rng` would move everything that comes after.
  const mineralRng = random(`${seed}/minerals`);
  const outerRng = random(`${seed}/outer`);
  const wideRng = random(`${seed}/wide`);
  const home = buildRoom(rng, exits, ['source', 'source', 'controller', 'mineral'], true);
  const [spawn, ...objects] = home.objects;
  const rooms = { [HOME]: { terrain: home.terrain, objects } };
  // A room to mine, entered through the same tiles as `exit`, which leads there.
  const mineable = (rng, mineralRng, exit) => {
    const wanted = between(rng, 1, 2) === 2 ? ['source', 'source', 'controller'] : ['source', 'controller'];
    const entrance = [{ ...exit, side: SIDES[exit.side].opposite }];
    const room = buildRoom(rng, entrance, wanted);
    addMineral(mineralRng, room, entrance);
    return room;
  };
  for (const exit of exits) rooms[SIDES[exit.side].room] = mineable(rng, mineralRng, exit);
  for (const exit of exits) {
    const { room, outer, far } = SIDES[exit.side];
    const { exit: next, behind } = addOuterExit(outerRng, rooms[room], exit);
    rooms[outer] = wide ? mineable(wideRng, wideRng, next) : behind;
    if (!wide) continue;
    const third = addOuterExit(wideRng, rooms[outer], next);
    rooms[far] = third.behind;
    if (!deep) continue;
    rooms[far] = mineable(wideRng, wideRng, third.exit);
    rooms[SIDES[exit.side].last] = mineable(wideRng, wideRng, addOuterExit(wideRng, rooms[far], third.exit).exit);
  }
  return { spawn: { x: spawn.x, y: spawn.y }, rooms };
}

// Two neighbors: one with two sources that another player owns, one with one free source. Behind the free one lies a
// room to mine, as on a wide map. With `reserved` the rival reserves the free neighbor too, and the terrain is the same.
// With `lapse` the rival owns that far room, and `lapse` in the result names the free neighbor, which it reserves for a
// while during the run (sim/world.cjs). With `split` walls cut the free neighbor in two (splitRoom).
function generatePoor(seed, { deep = false, reserved = false, lapse = false, contest = null, split = false, keepers = false } = {}) {
  const rng = random(`${seed}/poor`);
  const mineralRng = random(`${seed}/poor/minerals`);
  const sides = Object.keys(SIDES);
  for (let i = sides.length - 1; i > 0; i--) {
    const j = between(rng, 0, i);
    [sides[i], sides[j]] = [sides[j], sides[i]];
  }
  const [rival, free] = sides.slice(0, 2).map((side) => {
    const from = between(rng, 5, 33);
    return { side, from, to: from + between(rng, 4, 11) };
  });
  const home = buildRoom(rng, [rival, free], ['source', 'source', 'controller', 'mineral'], true);
  const [spawn, ...objects] = home.objects;
  const rooms = { [HOME]: { terrain: home.terrain, objects } };
  const mineable = (exit, sources) => {
    const entrance = [{ ...exit, side: SIDES[exit.side].opposite }];
    const room = buildRoom(rng, entrance, [...new Array(sources).fill('source'), 'controller']);
    addMineral(mineralRng, room, entrance);
    return room;
  };
  const taken = mineable(rival, 2);
  taken.objects.find((o) => o.type === 'controller').taken = true;
  rooms[SIDES[rival.side].room] = taken;
  rooms[SIDES[rival.side].outer] = addOuterExit(rng, taken, rival).behind;
  const near = mineable(free, 1);
  if (reserved) near.objects.find((o) => o.type === 'controller').reserved = true;
  rooms[SIDES[free.side].room] = near;
  const { exit: next } = addOuterExit(rng, near, free);
  const outer = mineable(next, between(rng, 1, 2));
  rooms[SIDES[free.side].outer] = outer;
  if (lapse || contest) outer.objects.find((o) => o.type === 'controller').taken = true;
  const third = addOuterExit(rng, outer, next);
  rooms[SIDES[free.side].far] = third.behind;
  // After everything a map without it has: its random numbers shift nothing.
  if (deep) {
    const beyond = mineable(third.exit, 1);
    rooms[SIDES[free.side].far] = beyond;
    rooms[SIDES[free.side].last] = mineable(addOuterExit(rng, beyond, third.exit).exit, between(rng, 1, 2));
  }
  const guarded = keepers ? addKeepers(random(`${seed}/keepers`), rooms, near, free) : null;
  // Last, and without random numbers: everything else is as without it.
  if (split) splitRoom(rooms[HOME], near, free);
  return { spawn: { x: spawn.x, y: spawn.y }, rooms, ...(lapse && { lapse: SIDES[free.side].room }), ...(contest && { contest: SIDES[free.side].room }), ...(guarded && { keepers: guarded }) };
}

// Cuts a neighbor in two, as on the live map (#120): the entrance from home, `side` with the tiles `from` to `to`, now
// ends in a pocket 8 deep, and a second entrance beside it leads to the rest of the room. The game's own path from the
// pocket to the room behind leads back through home. A wall under an object is left out.
function splitRoom(home, near, { side, from, to }) {
  // Changes a room's terrain, in tiles counted along a side and away from it.
  const carve = (room, tileSide, dig) => {
    const tiles = [...room.terrain];
    const busy = new Set(room.objects.map(({ x, y }) => y * SIZE + x));
    const at = (i, depth) => {
      const [x, y] = SIDES[tileSide].tile(i, depth);
      return y * SIZE + x;
    };
    const get = (i, depth) => Number(tiles[at(i, depth)]);
    dig(get, (i, depth, value) => {
      if (!busy.has(at(i, depth))) tiles[at(i, depth)] = String(value);
    });
    room.terrain = tiles.join('');
  };
  const second = from >= 14 ? 6 : 40;
  const entrance = (get, set) => {
    for (let i = second; i < second + 4; i++) {
      for (let depth = 0; depth < 25; depth++) {
        if (depth === 0 || get(i, depth) === WALL) set(i, depth, PLAIN);
      }
    }
  };
  carve(home, side, entrance);
  carve(near, SIDES[side].opposite, (get, set) => {
    for (let i = from - 2; i <= to + 2; i++) {
      for (let depth = 1; depth <= 9; depth++) set(i, depth, i < from || i > to || depth === 9 ? WALL : PLAIN);
    }
    entrance(get, set);
  });
}

// The same room seen in a mirror: left becomes right.
function mirror({ terrain, objects }) {
  const rows = Array.from({ length: SIZE }, (_, y) => [...terrain.slice(y * SIZE, (y + 1) * SIZE)].reverse().join(''));
  return { terrain: rows.join(''), objects: objects.map((o) => ({ ...o, x: SIZE - 1 - o.x })) };
}

// The two sides of an arena.
const HOMES = ['W2N1', 'W0N1'];

// A world for two colonies: three rooms wide and two high. The homes are at the ends of the lower row and mirror each
// other, like the rooms above them, so neither side has the better start. The two rooms between them belong to nobody.
// Returns { homes: [{ room, spawn }], rooms }, with rooms as in generateMap.
function generateArena(seed) {
  const rng = random(`${seed}/arena`);
  const mineralRng = random(`${seed}/arena/minerals`);
  const gap = (side) => {
    const from = between(rng, 5, 33);
    return { side, from, to: from + between(rng, 4, 11) };
  };
  const facing = (exit) => ({ ...exit, side: SIDES[exit.side].opposite });
  const middle = ['source', 'source', 'controller'];
  const [lower, upper, outer, inner] = [gap('right'), gap('right'), gap('top'), gap('top')];

  const home = buildRoom(rng, [lower, outer], ['source', 'source', 'controller', 'mineral'], true);
  const above = buildRoom(rng, [upper, facing(outer)], ['source', 'controller']);
  addMineral(mineralRng, above, [upper]);
  const between1 = buildRoom(rng, [facing(lower), lower, inner], middle);
  addMineral(mineralRng, between1, [lower]);
  const between2 = buildRoom(rng, [facing(upper), upper, facing(inner)], middle);
  addMineral(mineralRng, between2, [upper]);

  const rooms = { W2N1: home, W2N2: above, W1N1: between1, W1N2: between2, W0N1: mirror(home), W0N2: mirror(above) };
  const homes = HOMES.map((room) => {
    const [{ x, y }, ...objects] = rooms[room].objects;
    rooms[room] = { terrain: rooms[room].terrain, objects };
    return { room, spawn: { x, y } };
  });
  return { homes, rooms };
}

// The place of a room in the world, east and south counting up.
const placeOf = (name) => {
  const [, we, x, ns, y] = /^([WE])(\d+)([NS])(\d+)$/.exec(name);
  return [we === 'W' ? -x - 1 : Number(x), ns === 'N' ? -y - 1 : Number(y)];
};

// The side of room `a` that touches room `b`, or null.
function sideTowards(a, b) {
  const [dx, dy] = placeOf(b).map((v, k) => v - placeOf(a)[k]);
  if (Math.abs(dx) + Math.abs(dy) !== 1) return null;
  return dx ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'bottom' : 'top';
}

// A world with the rooms of sim/live.json: two homes beside each other, their neighbors, rooms that another player owns
// and empty ones for the invaders. The file says which rooms there are, the seed draws their terrain. Rooms of the file
// that touch have an exit to each other. `homes` in the result has each home with its spawn. With `beyond` the rooms of
// that list are there too (addBeyond). With `swamp` each home source has a ring of swamp around it (addSwamp). With
// `keepers` the room of the file's `keepers` is one of source keepers (addLiveKeepers), and `keepers` in the result names it.
// With `narrow` the controller of each neighbor has one free tile (narrowController), and with `rough` that share of the
// open tiles of each room is swamp (roughen). Both come from the options only: the grown start draws the same data.
// With `passage`, 1 or 2, the way to a drop spot is that many tiles wide (addPassage).
function generateLive(seed, { homes, neighbors, owned, empty, beyond, keepers }, options = {}) {
  const rng = random(`${seed}/live`);
  const mineralRng = random(`${seed}/live/minerals`);
  const names = [...Object.keys(homes), ...Object.keys(neighbors), ...Object.keys(owned), ...empty];
  const exits = Object.fromEntries(names.map((name) => [name, []]));
  for (const [i, a] of names.entries()) {
    for (const b of names.slice(i + 1)) {
      const side = sideTowards(a, b);
      if (!side) continue;
      const from = between(rng, 5, 33);
      const exit = { from, to: from + between(rng, 4, 11) };
      exits[a].push({ side, ...exit });
      exits[b].push({ side: SIDES[side].opposite, ...exit });
    }
  }
  const rooms = {};
  const spawns = [];
  for (const name of names) {
    const { sources = 0 } = homes[name] || neighbors[name] || owned[name] || {};
    const wanted = [...new Array(sources).fill('source'), ...(sources ? ['controller'] : [])];
    const room = buildRoom(rng, exits[name], wanted, name in homes);
    if (sources) addMineral(mineralRng, room, exits[name]);
    if (name in owned) room.objects.find((o) => o.type === 'controller').taken = true;
    if (name in homes) {
      const [{ x, y }] = room.objects.splice(0, 1);
      spawns.push({ room: name, spawn: { x, y } });
      if (options.swamp) addSwamp(room, { x, y });
    }
    rooms[name] = room;
  }
  if (options.beyond) addBeyond(random(`${seed}/live/beyond`), rooms, exits, beyond);
  // The room is drawn with the others first, so that leaving it out doesn't move every room after it.
  if (options.keepers) addLiveKeepers(random(`${seed}/live/keepers`), rooms, exits, keepers);
  if (options.narrow) for (const name of Object.keys(neighbors)) narrowController(rooms[name]);
  // Last, so that the keeper room gets patches too. Random numbers of their own for each room: nothing else moves.
  if (options.rough) {
    for (const [name, room] of Object.entries(rooms)) {
      const spawn = spawns.find((s) => s.room === name)?.spawn;
      roughen(random(`${seed}/live/rough/${name}`), room, options.rough, spawn ? [...room.objects, spawn] : room.objects);
    }
  }
  // Very last: rock, which nothing above may paint over.
  if (options.passage) addPassage(seed, options.passage, rooms, spawns);
  return { spawn: spawns[0].spawn, homes: spawns, rooms, ...(options.keepers && { keepers: keepers.room }) };
}

// Replaces the empty room `room` behind the neighbor `near` by a keeper room with the same entrance, and opens a second
// exit opposite it, to the new empty room `behind`. Only those two rooms change. It draws another keeper room where rock
// or an object closes the whole far side.
function addLiveKeepers(rng, rooms, exits, { near, room, behind }) {
  const side = sideTowards(near, room);
  const entrance = exits[near].find((exit) => exit.side === side);
  const back = SIDES[side].opposite;
  for (let attempt = 0; attempt < 100; attempt++) {
    const guarded = keeperRoom(rng, entrance);
    let outer;
    try {
      outer = addOuterExit(rng, guarded, { side: sideTowards(room, behind), from: entrance.from, entrance: back });
    } catch {
      continue;
    }
    rooms[room] = guarded;
    rooms[behind] = outer.behind;
    return;
  }
  throw new Error('no place for a second exit of the keeper room');
}

// --passage, by map seed: every tile PASSAGE_RANGE from `drop`, the drop spot of `room`, turns into rock but those of the
// width asked for (#372). The map is drawn before the code picks the drop spot, so test/passage.test.cjs holds `drop` against it.
const PASSAGE_RANGE = 4;
const PASSAGES = {
  1: { room: 'W0N0', drop: { x: 20, y: 34 }, tiles: { 1: [[18, 30]], 2: [[18, 30], [19, 30]] } },
  3: { room: 'W0N0', drop: { x: 15, y: 32 }, tiles: { 1: [[19, 30]], 2: [[19, 30], [19, 31]] } },
};

// Never onto an object, the spawn or an exit.
function addPassage(seed, width, rooms, spawns) {
  const passage = PASSAGES[seed];
  if (!passage) throw new Error(`--passage knows maps ${Object.keys(PASSAGES).join(' and ')} only, not ${seed}`);
  const room = rooms[passage.room];
  const spawn = spawns.find((s) => s.room === passage.room).spawn;
  const kept = new Set([...room.objects, spawn].map(({ x, y }) => `${x},${y}`).concat(passage.tiles[width].map(String)));
  room.terrain = [...room.terrain].map((tile, i) => {
    const at = { x: i % SIZE, y: Math.floor(i / SIZE) };
    const edge = at.x === 0 || at.y === 0 || at.x === SIZE - 1 || at.y === SIZE - 1;
    return distance(passage.drop, at) === PASSAGE_RANGE && !edge && !kept.has(`${at.x},${at.y}`) ? String(WALL) : tile;
  }).join('');
}

// Round patches of swamp until `share` of the open tiles, those that are no wall, are swamp. A room with more stays as it
// is. Walls, the exits at the edge and the tiles of `taken` stay.
function roughen(rng, room, share, taken) {
  const tiles = [...room.terrain].map(Number);
  const kept = new Set(taken.map(({ x, y }) => y * SIZE + x));
  const enough = share * tiles.filter((tile) => tile !== WALL).length;
  let wet = tiles.filter((tile) => tile === SWAMP).length;
  for (let patch = 0; patch < 1000 && wet < enough; patch++) {
    const x = between(rng, 2, SIZE - 3);
    const y = between(rng, 2, SIZE - 3);
    const r = between(rng, 2, 4);
    for (let i = Math.max(1, x - r); i <= Math.min(SIZE - 2, x + r); i++) {
      for (let j = Math.max(1, y - r); j <= Math.min(SIZE - 2, y + r); j++) {
        const at = j * SIZE + i;
        if (wet >= enough || (i - x) ** 2 + (j - y) ** 2 > r * r || tiles[at] !== PLAIN || kept.has(at)) continue;
        tiles[at] = SWAMP;
        wet++;
      }
    }
  }
  room.terrain = tiles.join('');
}

// Walls around the controller but for one tile, the one with the most open tiles beside it that are not at the
// controller. That tile, every object and every exit of the room stay reachable, or the next best tile is taken.
function narrowController(room) {
  const terrain = [...room.terrain].map(Number);
  const controller = room.objects.find((o) => o.type === 'controller');
  const blocked = new Set(room.objects.map(({ x, y }) => y * SIZE + x));
  const edge = (i) => i % SIZE === 0 || i % SIZE === SIZE - 1 || i < SIZE || i >= SIZE * (SIZE - 1);
  const exitTiles = terrain.flatMap((tile, i) => (edge(i) && tile !== WALL ? [i] : []));
  const free = around(controller.x, controller.y).filter(([x, y]) => terrain[y * SIZE + x] !== WALL && !blocked.has(y * SIZE + x));
  const ways = ([x, y]) => around(x, y).filter(([ax, ay]) => terrain[ay * SIZE + ax] !== WALL && distance(controller, { x: ax, y: ay }) > 1).length;
  for (const keep of [...free].sort((a, b) => ways(b) - ways(a))) {
    const tiles = [...terrain];
    for (const [x, y] of free) if (x !== keep[0] || y !== keep[1]) tiles[y * SIZE + x] = WALL;
    const seen = flood(tiles, blocked, [exitTiles[0] % SIZE, Math.floor(exitTiles[0] / SIZE)]);
    const reached = seen.has(keep[1] * SIZE + keep[0]) && exitTiles.every((i) => seen.has(i)) &&
      room.objects.every((o) => o === controller || around(o.x, o.y).some(([x, y]) => seen.has(y * SIZE + x)));
    if (!reached) continue;
    room.terrain = tiles.join('');
    return;
  }
  throw new Error('no tile beside the controller leaves the room reachable');
}

const RING = [3, 6]; // tiles from a source
const CLEAR = 5; // tiles the ring stays from the spawn

// Swamp on every plain tile of the ring around each source. Without random numbers: nothing else on the map moves.
function addSwamp(room, spawn) {
  const sources = room.objects.filter((o) => o.type === 'source');
  room.terrain = [...room.terrain].map((tile, i) => {
    const at = { x: i % SIZE, y: Math.floor(i / SIZE) };
    const ringed = sources.some((s) => distance(s, at) >= RING[0] && distance(s, at) <= RING[1]);
    return tile === String(PLAIN) && ringed && distance(spawn, at) >= CLEAR ? String(SWAMP) : tile;
  }).join('');
}

// Adds rooms further out, each with the exits its entry names and no other, though it may touch more rooms. They have
// random numbers of their own, so the others stay as they are but for the opening where a new room begins.
function addBeyond(rng, rooms, exits, beyond) {
  const own = Object.fromEntries(Object.keys(beyond).map((name) => [name, []]));
  for (const [name, { exits: to }] of Object.entries(beyond)) {
    for (const next of to) {
      const side = sideTowards(next, name);
      let exit;
      if (rooms[next]) {
        const [entrance] = exits[next];
        ({ exit } = addOuterExit(rng, rooms[next], { side, from: entrance.from, entrance: entrance.side }));
      } else {
        const from = between(rng, 5, 33);
        exit = { side, from, to: from + between(rng, 4, 11) };
        own[next].push(exit);
      }
      own[name].push({ ...exit, side: SIDES[side].opposite });
    }
  }
  for (const [name, { sources }] of Object.entries(beyond)) {
    rooms[name] = buildRoom(rng, own[name], [...new Array(sources).fill('source'), 'controller']);
    addMineral(rng, rooms[name], own[name]);
  }
}

/** Those of a map's rooms that border the home room. @param {string[]} rooms */
const neighborsOf = (rooms) => rooms.filter((name) => Object.values(SIDES).some(({ room }) => room === name));

module.exports = { HOME, PASSAGES, generateArena, generateLive, generateMap, neighborsOf };
