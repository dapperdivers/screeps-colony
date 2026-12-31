// --from live: the run starts from a colony like the real one (#275). sim/live.json says what it has; renew it from #48.
// Both sides of a comparison get the same start, whatever their planner wants: the base's code plays a warm-up on it, the
// buildings that the file doesn't allow are never built, and at tick 0 the code under test takes over with Memory left as
// it is, like a deploy to the real game. From then on every building costs its energy.
const C = require('@screeps/common/lib/constants');
const { finish, setGcl, standing } = require('./level.cjs');

const FROM = ['live'];

/** The data of a start. @param {string} name */
function readStart(name) {
  if (!FROM.includes(name)) throw new Error(`the start must be one of ${FROM.join(', ')}, got ${JSON.stringify(name)}`);
  return require(`./${name}.json`);
}

// What --beyond is for: only the start has these rooms.
const checkBeyond = ({ beyond, from }) => {
  if (beyond && !from) throw new Error('--beyond needs --from');
};

// What the start sets by itself, or what was made for another map.
const ALONE = ['level', 'stock', 'market', 'book', 'scenario', 'wide', 'deep', 'poor', 'reserved', 'lapse', 'contest', 'split', 'keepers', 'cores', 'raiders', 'leftovers'];

/** Throws if `opts` ask for something that doesn't go with a start. @param {Record<string, any>} opts */
function checkStart({ from, map, ...opts }) {
  readStart(from);
  if (!map) throw new Error('--from needs --map');
  const other = ALONE.find((key) => opts[key]);
  if (other) throw new Error(`--from cannot be combined with ${other}: the start sets its own`);
}

/**
 * The warm-up's modules: the strategy table of the homes' levels asks for as many extensions as the file says, because the
 * planner alone builds fewer beside poor neighbors.
 * @param {Record<string, string>} modules
 */
function startModules(modules, { homes }) {
  if (!modules.strategy) throw new Error('--from needs a src/strategy.js to start from');
  const rows = Object.values(homes).map(({ level, extensions }) => `Object.assign(module.exports.LEVELS[${level}], { extensions: ${extensions}, poorExtensions: ${extensions} });`);
  return { ...modules, strategy: `${modules.strategy}\n${rows.join('\n')}\n` };
}

const controllerIn = (room) => ({ $and: [{ room }, { type: 'controller' }] });

async function setHomes(server, { homes }) {
  const { db } = await server.world.load();
  for (const [room, { level, progress }] of Object.entries(homes)) {
    await db['rooms.objects'].update(controllerIn(room), { $set: { level, progress, downgradeTime: null } });
  }
}

/** Sets back the homes whose level is not the file's: the planner must not see a higher one, as in warmUp of level.cjs. */
async function holdHomes(server, { homes }) {
  const { db } = server.common.storage;
  for (const [room, home] of Object.entries(homes)) {
    const { level } = await db['rooms.objects'].findOne(controllerIn(room));
    if (level !== home.level) await setHomes(server, { homes: { [room]: home } });
  }
}

/** Makes every home the bot's, with a spawn. The first has both already. `spawns` is by room. Before the server starts. */
async function prepareStart(server, bot, data, spawns) {
  const { db } = await server.world.load();
  const rooms = Object.keys(data.homes);
  for (const [i, room] of rooms.entries()) {
    if (i === 0) continue;
    await db['rooms.objects'].update(controllerIn(room), { $set: { user: bot.id } });
    await db.rooms.update({ _id: room }, { $set: { active: true } });
    await server.world.addRoomObject(room, 'spawn', spawns[room].x, spawns[room].y, {
      user: bot.id, name: `Spawn-${room}`, store: { energy: C.SPAWN_ENERGY_START }, storeCapacityResource: { energy: C.SPAWN_ENERGY_CAPACITY },
      hits: C.SPAWN_HITS, hitsMax: C.SPAWN_HITS, spawning: null, notifyWhenAttacked: true,
    });
  }
  await db.users.update({ _id: bot.id }, { $set: { rooms } });
  await setGcl(server, bot, rooms.length);
  await setHomes(server, data);
}

/**
 * Plays the warm-up, sets what the file says and puts the code under test into the bot. Throws if a building is missing.
 * @param {Record<string, string>} modules of the code under test
 */
async function playStart(server, bot, data, modules) {
  const { db, env } = server.common.storage;
  const homes = Object.keys(data.homes);
  const terrain = {};
  for (const room of homes) [{ terrain: terrain[room] }] = await db['rooms.terrain'].find({ room });
  const drop = (o) => db['rooms.objects'].removeWhere({ _id: o._id });
  for (let i = 0; i < data.warmUp; i++) {
    await server.tick();
    await holdHomes(server, data);
    if ((await db['rooms.objects'].count({ type: 'constructionSite' })) === 0) continue;
    const gameTime = await server.world.gameTime;
    for (const room of homes) {
      const objects = await server.world.roomObjects(room);
      for (const site of objects.filter((o) => o.type === 'constructionSite')) {
        const built = data.without.includes(site.structureType) ? null : finish(site, { objects, terrain: terrain[room], gameTime });
        if (!built && !data.without.includes(site.structureType)) continue; // a creep is in the way: the next tick
        await drop(site);
        if (built) objects.splice(objects.indexOf(site), 1, await db['rooms.objects'].insert(built));
      }
    }
  }
  for (const room of homes) {
    const objects = await server.world.roomObjects(room);
    // What was not finished would be a free start for the run.
    for (const o of objects) if (o.type === 'constructionSite' || data.without.includes(o.type)) await drop(o);
    const { extension = 0, spawn = 0 } = standing(objects).buildings;
    const { extensions } = data.homes[room];
    if (extension !== extensions || spawn !== 1) throw new Error(`--from: after the warm-up ${room} has ${spawn} spawns and ${extension} extensions, not 1 and ${extensions}`);
    // The real homes have had none for long.
    await db['rooms.objects'].update(controllerIn(room), { $set: { safeMode: 0 } });
  }
  await setHomes(server, data);
  // The time a reservation has left is kept twice: by the game, and in Memory for when the room is out of sight.
  const now = await server.world.gameTime;
  const memory = JSON.parse((await env.get(env.keys.MEMORY + bot.id)) || '{}');
  for (const [room, { left }] of Object.entries(data.neighbors)) {
    await db['rooms.objects'].update(controllerIn(room), { $set: { reservation: { user: bot.id, endTime: now + left } } });
    for (const rooms of Object.values(memory.remote || {})) if (rooms[room]) rooms[room].reserved = now + left;
  }
  await env.set(env.keys.MEMORY + bot.id, JSON.stringify(memory));
  // The driver makes a new isolate for code with a later time, so nothing in the old one's variables is left.
  await db['users.code'].update({ user: bot.id }, { $set: { modules, timestamp: Date.now() } });
}

/** What a colony has, for a comparison: buildings, energy, creeps and reservations, without ids. */
async function snapshot(server, bot, rooms) {
  const all = {};
  const now = await server.world.gameTime;
  for (const room of rooms) {
    all[room] = (await server.world.roomObjects(room))
      .filter((o) => o.user === bot.id || o.type in C.CONTROLLER_STRUCTURES || ['source', 'energy', 'controller'].includes(o.type))
      .map(({ type, x, y, name, store, energy, hits, level, progress, reservation, body, ageTime }) =>
        JSON.stringify({ type, x, y, name, store, energy, hits, level, progress, left: reservation && reservation.endTime - now, body: body && body.map((p) => p.type).join(), age: ageTime && ageTime - now }))
      .sort();
  }
  return all;
}

const LAST = 20000;

/** The ticks at the end of a run whose energy per tick a package is judged by: half of it, 20,000 at most. */
const lastPart = (ticks) => Math.min(LAST, Math.floor(ticks / 2));

const CURVE_STEP = 1000;

/**
 * The energy put into construction sites, from the sites of one tick to the next. Call `read` after every tick with all
 * of the bot's sites and a function that says whether a structure stands where one of them is gone.
 */
function watchSites() {
  let before = new Map();
  const seen = { built: 0 };
  return {
    seen,
    async read(sites, stands) {
      const now = new Map(sites.map((s) => [s._id, s]));
      for (const [id, old] of before) if (!now.has(id) && (await stands(old))) seen.built += old.progressTotal - old.progress;
      for (const [id, site] of now) seen.built += site.progress - (before.has(id) ? before.get(id).progress : 0);
      before = now;
    },
  };
}

/** `watchSites` for a running server. Returns the function to call after every tick, which gives the energy so far. */
function siteMeter(server, bot) {
  const { db } = server.common.storage;
  const { seen, read } = watchSites();
  const stands = async ({ room, x, y, structureType }) =>
    (await db['rooms.objects'].count({ $and: [{ room }, { x }, { y }, { type: structureType }] })) > 0;
  return async () => {
    await read(await db['rooms.objects'].find({ $and: [{ type: 'constructionSite' }, { user: bot.id }] }), stands);
    return seen.built;
  };
}

module.exports = { CURVE_STEP, FROM, checkBeyond, checkStart, lastPart, playStart, prepareStart, readStart, siteMeter, snapshot, startModules, watchSites };
