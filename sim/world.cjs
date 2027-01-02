// The world a simulation runs in: the server, the rooms and the bot. run.cjs and inspect.cjs start our colony here;
// score.cjs, which also plays other bots, uses the same map and code loading.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { TerrainMatrix } = require('screeps-server-mockup');
const { addInvaders } = require('./invaders.cjs');
const { HOME: ROOM, generateLive, generateMap, neighborsOf } = require('./map.cjs');
const { mapOf, prepareStart, startModules } = require('./live.cjs');
const { addBucket } = require('./meter.cjs');
const { InProcessServer } = require('./server.cjs');

function loadModules(dir) {
  const modules = {};
  for (const f of fs.readdirSync(dir)) {
    if (f.endsWith('.js')) modules[path.basename(f, '.js')] = fs.readFileSync(path.join(dir, f), 'utf8');
  }
  return modules;
}

// The most ticks a start can be late. A colony that is 50 ticks late fails the check "dead for 50 ticks" of run.cjs.
const MAX_LATE = 30;

// The modules of a bot that does nothing in the first `late` ticks of the game (the first tick is 1): another start of the
// same code. Its own `main` keeps running under another name.
function lateModules(modules, late) {
  if (!late) return modules;
  const main = `const colony = require('late_main');\nmodule.exports.loop = () => { if (Game.time > ${late}) colony.loop(); };\n`;
  return { ...modules, late_main: modules.main, main };
}

// One closed room with two sources and some walls: small, fast and the same every run.
async function buildRoom(world, room) {
  const terrain = new TerrainMatrix();
  for (let i = 0; i < 50; i++) {
    for (const [x, y] of [[i, 0], [i, 49], [0, i], [49, i]]) terrain.set(x, y, 'wall');
  }
  for (let y = 18; y <= 30; y++) terrain.set(18, y, 'wall');
  for (let x = 28; x <= 38; x++) terrain.set(x, 20, 'swamp');
  await world.addRoom(room);
  await world.setTerrain(room, terrain);
  await world.addRoomObject(room, 'controller', 35, 35, { level: 0 });
  for (const [x, y] of [[10, 25], [36, 12]]) {
    await world.addRoomObject(room, 'source', x, y, { energy: 3000, energyCapacity: 3000, ticksToRegeneration: 300 });
  }
}

const NOVICE_UNTIL = Date.UTC(2100, 0); // far ahead, so that nothing of a run depends on the clock
const RIVAL = 'rival'; // owns a room on a poor map or what is left over in others, and does nothing
const LAPSE_FROM = 5000; // the tick from which it reserves the free neighbor of a lapse map
const LAPSE_GROWS = 800; // for this long the time left grows by one a tick, as with two CLAIM; then it runs down

// The ticks left of that reservation after `tick`, or null where there is nothing to change: before it, and once it
// only runs down, which the engine does itself.
function lapseLeft(tick) {
  const age = tick - LAPSE_FROM;
  return age >= 0 && age < LAPSE_GROWS ? age + 1 : null;
}

// Has the rival reserve `room` while the server runs. `afterTick` holds one function, so the one before is kept.
function addLapse(server, room) {
  const { db } = server.common.storage;
  const before = server.afterTick;
  let ticks = 0;
  server.afterTick = async () => {
    if (before) await before();
    const left = lapseLeft(++ticks);
    if (left === null) return;
    const endTime = (await server.world.gameTime) + left;
    await db['rooms.objects'].update({ $and: [{ room }, { type: 'controller' }] }, { $set: { reservation: { user: RIVAL, endTime } } });
  };
}

// Whether the rival of a contest map reserves the free neighbor, given its reservation and the game time: whenever nobody
// holds one that is still running, and to renew its own.
/** @param {{ user: string, endTime: number } | null | undefined} held @param {number} now */
const rivalTakes = (held, now) => !held || held.user === RIVAL || held.endTime <= now;

// Has the rival come for `room` from tick `from` on, and look every tick. `rivalFrom` of the result is the tick at which
// it first got the room, or null.
function addContest(server, room, from) {
  const { db } = server.common.storage;
  const before = server.afterTick;
  const contest = { rivalFrom: null };
  const query = { $and: [{ room }, { type: 'controller' }] };
  let ticks = 0;
  server.afterTick = async () => {
    if (before) await before();
    if (++ticks < from) return;
    const [controller] = await db['rooms.objects'].find(query);
    const now = await server.world.gameTime;
    if (!rivalTakes(controller.reservation, now)) return;
    if (contest.rivalFrom === null) contest.rivalFrom = ticks;
    await db['rooms.objects'].update(query, { $set: { reservation: { user: RIVAL, endTime: now + 5000 } } });
  };
  return contest;
}

const RIVAL_GROWS = 5; // added to the end of its reservation each tick: 4 ticks more are left, as Hivemind builds one up
const RIVAL_MOST = 5000; // the most a reservation can have left
const RIVAL_RENEWS = 1500; // ticks it renews a room it took
const RIVAL_AWAY = 1000; // ticks it leaves a room alone after its reservation ran out
const RESERVER_DIES_EVERY = 1500; // ticks between two reservers of ours that die

// The rooms the rival of a map that isn't poor comes for: the home's neighbors. With --gcl, every room but the first
// home, so that it also comes to a second home's neighbors; it leaves owned rooms alone.
const contestRooms = (rooms, gcl) => (gcl ? rooms.filter((name) => name !== ROOM) : neighborsOf(rooms));

// The rival of a contest run on a map that isn't poor (--contest without --poor). From tick `from` after this call on:
// it reserves any of `rooms` that nobody owns or holds, builds that up, renews it for RIVAL_RENEWS ticks, lets it run
// out and stays away for RIVAL_AWAY. And one reserver of ours dies every RESERVER_DIES_EVERY ticks, the rooms taking
// turns, among those whose reservation is ours. No random numbers. Call it after the warm-up, as addCores.
/** @param {{ id: string, memory: Promise<string> }} bot @param {string[]} rooms the neighbors of home */
function addRival(server, bot, rooms, from) {
  const { db } = server.common.storage;
  const before = server.afterTick;
  const order = [...rooms].sort();
  const state = new Map(order.map((room) => [room, { phase: 'free' }]));
  const rival = { rivalFrom: null, reserversKilled: 0 };
  let ticks = 0;
  let turn = 0;
  const controllerOf = async (room) => (await db['rooms.objects'].find({ $and: [{ room }, { type: 'controller' }] }))[0];

  async function hold(room, now) {
    const controller = await controllerOf(room);
    if (!controller || controller.user) return;
    const at = state.get(room);
    const { reservation } = controller;
    const running = reservation && reservation.endTime > now ? reservation : null;
    const other = !rivalTakes(running, now); // ours or the invaders'
    if (at.phase === 'holding' && other) at.phase = 'free';
    else if (at.phase === 'holding' && ticks - at.since >= RIVAL_RENEWS) at.phase = 'fading';
    if (at.phase === 'fading' && (!running || other)) Object.assign(at, { phase: 'away', until: ticks + RIVAL_AWAY });
    if (at.phase === 'away' && ticks >= at.until) at.phase = 'free';
    if (at.phase === 'free' && !running) {
      Object.assign(at, { phase: 'holding', since: ticks });
      if (rival.rivalFrom === null) rival.rivalFrom = ticks;
    }
    if (at.phase !== 'holding') return;
    const endTime = Math.min(now + RIVAL_MOST, (running ? running.endTime : now) + RIVAL_GROWS);
    await db['rooms.objects'].update({ $and: [{ room }, { type: 'controller' }] }, { $set: { reservation: { user: RIVAL, endTime } } });
  }

  // The reserver of `room` that has the longest to live, by name where two have as long, or undefined.
  function victim(memory, creeps, room) {
    return creeps
      .filter((c) => !c.spawning && (memory.creeps || {})[c.name]?.role === 'reserver' && memory.creeps[c.name].room === room)
      .sort((a, b) => b.ageTime - a.ageTime || a.name.localeCompare(b.name))[0];
  }

  async function kill(now) {
    const memory = JSON.parse((await bot.memory) || '{}');
    const creeps = await db['rooms.objects'].find({ $and: [{ type: 'creep' }, { user: bot.id }] });
    for (let i = 0; i < order.length; i++) {
      const k = (turn + i) % order.length;
      const reservation = (await controllerOf(order[k]))?.reservation;
      if (!reservation || reservation.user !== bot.id || reservation.endTime <= now) continue;
      const creep = victim(memory, creeps, order[k]);
      if (!creep) continue;
      // The engine lets it die of this in the next tick, with a tombstone.
      await db['rooms.objects'].update({ _id: creep._id }, { $set: { ageTime: now } });
      rival.reserversKilled++;
      turn = k + 1;
      return;
    }
  }

  server.afterTick = async () => {
    if (before) await before();
    if (++ticks < from) return;
    const now = await server.world.gameTime;
    for (const room of order) await hold(room, now);
    if ((ticks - from) % RESERVER_DIES_EVERY === 0) await kill(now);
  };
  return rival;
}

// The rooms of a generated map or arena.
async function buildMap(world, map) {
  const homes = map.homes ? map.homes.map((h) => h.room) : [ROOM];
  for (const [room, { terrain, objects }] of Object.entries(map.rooms)) {
    await world.addRoom(room);
    await world.setTerrain(room, TerrainMatrix.unserialize(terrain));
    for (const { type, x, y, taken, reserved } of objects) {
      // A source in a room nobody owns holds half as much, and one in a room of source keepers more.
      const energy = homes.includes(room) ? 3000 : room === map.keepers ? 4000 : 1500;
      const attributes = {
        source: { energy, energyCapacity: energy, ticksToRegeneration: 300 },
        controller: taken
          ? { level: 4, user: RIVAL, progress: 0, downgradeTime: 1e9 }
          : { level: 0, ...(reserved && { reservation: { user: RIVAL, endTime: 1e9 } }) },
        // The first keeper comes as soon as somebody is in the room: before that the engine leaves it alone.
        keeperLair: { nextSpawnTime: 1 },
        mineral: { mineralType: 'H', density: 3, mineralAmount: 70000 },
      }[type];
      await world.addRoomObject(room, type, x, y, attributes);
    }
  }
}

// What a former owner leaves in a room (--leftovers): per type the energy it holds at most, and its hits.
const LEFTOVERS = [
  { type: 'spawn', count: 1, capacity: 300, hits: 5000 },
  { type: 'tower', count: 1, capacity: 1000, hits: 3000 },
  { type: 'extension', count: 10, capacity: 50, hits: 1000 },
];

const RING_HITS = 100000; // of each wall of the ring around the controller (--leftovers walls)

// Tiles for `count` of those in a generated room, nearest to its controller first, where ours would go. They are a
// checkerboard with no wall around any of them, so whatever goes through one can go round it: nothing is cut off.
function leftoverTiles({ terrain, objects }, count) {
  const range = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
  const controller = objects.find((o) => o.type === 'controller');
  const sources = objects.filter((o) => o.type === 'source');
  const open = ({ x, y }) => [-1, 0, 1].every((dy) => [-1, 0, 1].every((dx) => terrain[(y + dy) * 50 + x + dx] !== '1'));
  const tiles = [];
  for (let y = 2; y < 48; y++) {
    for (let x = 2; x < 48; x++) {
      const at = { x, y };
      if ((x + y) % 2 === 0 && range(at, controller) >= 4 && sources.every((s) => range(at, s) >= 3) && open(at)) tiles.push(at);
    }
  }
  if (tiles.length < count) throw new Error('no room for the leftovers');
  return tiles.sort((a, b) => range(a, controller) - range(b, controller)).slice(0, count);
}

// The open tiles at range 2 of a generated room's controller (--leftovers walls): a ring that closes it off.
function ringTiles({ terrain, objects }) {
  const { x, y } = objects.find((o) => o.type === 'controller');
  const tiles = [];
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      const at = { x: x + dx, y: y + dy };
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 2 || at.x < 1 || at.x > 48 || at.y < 1 || at.y > 48) continue;
      if (terrain[at.y * 50 + at.x] !== '1' && !objects.some((o) => o.x === at.x && o.y === at.y)) tiles.push(at);
    }
  }
  return tiles;
}

// Puts them into every room but home that has two sources and no owner, with `walls` the ring too. Returns how many rooms got them.
async function addLeftovers(world, map, walls) {
  const rooms = Object.entries(map.rooms).filter(([name, { objects }]) =>
    name !== ROOM && objects.filter((o) => o.type === 'source').length === 2 && objects.some((o) => o.type === 'controller' && !o.taken));
  for (const [name, room] of rooms) {
    const things = LEFTOVERS.flatMap((thing) => new Array(thing.count).fill(thing));
    const tiles = leftoverTiles(room, things.length);
    for (const [i, { type, capacity, hits }] of things.entries()) {
      await world.addRoomObject(name, type, tiles[i].x, tiles[i].y, {
        user: RIVAL, store: { energy: 0 }, storeCapacityResource: { energy: capacity }, hits, hitsMax: hits, notifyWhenAttacked: false,
        ...(type === 'spawn' && { name: `Rival-${name}`, spawning: null }),
      });
    }
    for (const { x, y } of walls ? ringTiles(room) : []) {
      await world.addRoomObject(name, 'constructedWall', x, y, { hits: RING_HITS, hitsMax: 300000000, notifyWhenAttacked: false });
    }
  }
  return rooms.length;
}

// Starts a server with the colony from `src` in the default room, or in the world generated from `seed`.
// Console lines that start with ERROR are collected in `errors`. The caller stops the server.
// Generated worlds have the game's invaders. The default room has no exits for them to come through.
// With `wide` there is something to mine behind the neighbor rooms too, and with `deep` further still (sim/map.cjs). With `leftovers` another player's
// buildings stand in the rooms with two sources; `leftovers` of the result is how many rooms got them. With 'walls' instead of true a ring of walls closes off the controller there.
// With `start`, the data of sim/live.cjs, the world is that one, and `src` is only the code of its warm-up. `beyond` adds
// its rooms further out, `swamp` swamp around its home sources, and `rough` and `narrow` change its terrain (sim/map.cjs).
// `worldSize` is the width of the world in rooms, for distances past the map (sim/server.cjs).
// `prepare(world, spawn)` can change the world once the bot is in it, before the server starts.
async function startColony({ src, seed = null, prepare = null, wide = false, deep = false, poor = false, reserved = false, lapse = false, contest = null, split = false, keepers = false, late = 0, leftovers = false, start = null, beyond = false, detour = false, swamp = false, rough = 0, narrow = false, passage = 0, worldSize = null, novice = false }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'screeps-sim-'));
  const server = new InProcessServer({ path: dir, logdir: path.join(dir, 'logs') });
  server.worldSize = worldSize;
  const errors = [];
  try {
    await server.world.reset();
    const drawn = start && mapOf(start, beyond, detour);
    const map = seed === null ? null : drawn ? generateLive(seed, drawn.data, { beyond: drawn.beyond, swamp, rough, narrow, keepers, passage }) : generateMap(seed, { wide, deep, poor, reserved, lapse, contest, split, keepers });
    if (map) await buildMap(server.world, map);
    else await buildRoom(server.world, ROOM);
    // Every room is in a novice area: the game then allows GCL_NOVICE rooms, and getRoomStatus says so, as on live.
    if (novice) await (await server.world.load()).db.rooms.update({}, { $set: { novice: NOVICE_UNTIL } });
    const left = map && leftovers ? await addLeftovers(server.world, map, leftovers === 'walls') : 0;
    const spawn = map ? map.spawn : { x: 25, y: 25 };
    // 20 CPU: what an account without a CPU unlock gets on the official server.
    const own = start ? startModules(loadModules(src), start) : loadModules(src);
    const bot = await server.world.addBot({ username: 'colony', room: ROOM, ...spawn, cpu: 20, modules: lateModules(own, late) });
    // A real account lists the rooms it owns, and the engine counts them before a claim. The mockup leaves the list out,
    // so claimController throws. The engine adds and removes rooms from then on.
    const { db } = await server.world.load();
    if (poor || leftovers || contest || start) await db.users.insert({ _id: RIVAL, username: 'Rival', usernameLower: 'rival', cpu: 0, gcl: 0, active: 0, rooms: [], badge: {} });
    await db.users.update({ _id: bot.id }, { $set: { rooms: [ROOM] } });
    bot.on('console', (logs) => logs.filter((l) => l.startsWith('ERROR')).forEach((l) => errors.push(l)));
    if (start) await prepareStart(server, bot, start, Object.fromEntries(map.homes.map((h) => [h.room, h.spawn])));
    if (prepare) await prepare(server.world, spawn);
    if (map) await addInvaders(server, seed);
    if (map && map.lapse) addLapse(server, map.lapse);
    const rival = map && map.contest ? addContest(server, map.contest, contest) : null;
    const bucket = await addBucket(server, bot);
    await server.start();
    return { server, bot, errors, bucket, rival, leftovers: left, keepers: map && map.keepers, rooms: map ? Object.keys(map.rooms) : [ROOM] };
  } catch (err) {
    stopColony(server);
    throw err;
  }
}

function stopColony(server) {
  server.removeAllListeners();
  server.stop();
}

module.exports = { MAX_LATE, ROOM, addContest, addLapse, addRival, contestRooms, buildMap, lapseLeft, lateModules, loadModules, rivalTakes, startColony, stopColony };
