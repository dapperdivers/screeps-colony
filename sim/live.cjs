// --from live: the run starts from a colony like the real one (#275). sim/live.json says what it has; renew it from #48.
// Both sides of a comparison get the same start, whatever their planner wants: the base's code plays a warm-up on it, the
// buildings that the file doesn't allow are never built, and at tick 0 the code under test takes over with Memory left as
// it is, like a deploy to the real game. From then on every building costs its energy. `containerHits` of the file is the share of their hits that the containers
// at home sources have at tick 0: live's are old, and a miner repairs them now and then.
// --first-level 7 or 8 starts the first home of either at that level, with the extensions of the file (#388).
// --from grown: the map of --from live --beyond --detour, some 40,000 ticks later: main's three homes have grown (#361).
// sim/grown.json says what they have. `map` in it names the start whose map and swamp it uses, and `detour` that the rooms
// of --beyond are reached that way, so that they are tile for tile the same. `buildings` of a home is what must stand
// after the warm-up besides the spawn and the extensions, and `cramped` that the colony has switched to its big creeps.
const C = require('@screeps/common/lib/constants');
const { finish, setGcl, standing } = require('./level.cjs');

const FROM = ['live', 'grown'];
// The levels of --first-level, and the progress of the first home there. It keeps the extensions of the file (#388).
const FIRST_PROGRESS = { 7: 100000, 8: 0 };

/**
 * The data of a start, with what `byMap` of its file has for that map in place of the rest, and with its first home at the
 * level of --first-level. That changes a copy: `require` gives everybody the same object.
 * @param {string} name @param {string | null} [map] @param {number} [firstLevel]
 */
function readStart(name, map = null, firstLevel = undefined) {
  if (!FROM.includes(name)) throw new Error(`the start must be one of ${FROM.join(', ')}, got ${JSON.stringify(name)}`);
  const data = require(`./${name}.json`);
  const own = map !== null && data.byMap?.[map] ? { ...data, ...data.byMap[map] } : data;
  if (firstLevel === undefined) return own;
  const [[first, home], ...rest] = Object.entries(own.homes);
  return { ...own, homes: Object.fromEntries([[first, { ...home, level: firstLevel, progress: FIRST_PROGRESS[firstLevel] }], ...rest]) };
}

/** The data that sim/map.cjs draws a start's map from, and whether its rooms further out are there: with `detour` those of that entry. */
const mapOf = (data, beyond = false, detour = false) => {
  if (data.map) return mapOf(readStart(data.map), true, data.detour);
  return { data: detour ? { ...data, beyond: data.detour } : data, beyond };
};

/** The global level a start sets by itself, or null where it leaves that to --gcl. @param {string | null} from */
const gclOf = (from) => {
  const { map, homes } = from ? readStart(from) : {};
  return map ? Object.keys(homes).length : null;
};

// What --beyond is for: only the start has these rooms. One that always has them must not have two spellings.
const checkBeyond = ({ beyond, from }) => {
  if (beyond && !from) throw new Error('--beyond needs --from');
  if (beyond && readStart(from).map) throw new Error(`--beyond cannot be combined with --from ${from}: it always has these rooms`);
};

// --detour changes the way to the rooms of --beyond (sim/live.json), so it needs them. The grown start sets its own way.
const checkDetour = ({ detour, beyond, from }) => {
  if (detour && (from !== 'live' || !beyond)) throw new Error('--detour needs --from live and --beyond');
};

// --first-level starts the first home of a start at level 7 or 8.
const checkFirstLevel = ({ firstLevel, from }) => {
  if (firstLevel !== undefined && !from) throw new Error('--first-level needs --from');
};

/** The level of --first-level as a number. Throws unless it is 7 or 8. @param {any} value */
function parseFirstLevel(value, name = '--first-level') {
  const level = typeof value === 'string' && /^[78]$/.test(value) ? Number(value) : value;
  if (level !== 7 && level !== 8) throw new Error(`${name} must be 7 or 8, got ${JSON.stringify(value)}`);
  return level;
}

// --novice, for a start only, puts every room into a novice area (sim/world.cjs).
const checkNovice = ({ novice, from }) => {
  if (novice && !from) throw new Error('--novice needs --from');
};

// --vacated makes the rooms of --beyond with two sources look owned in the bot's records (playStart), while the game has them free.
const checkVacated = ({ vacated, beyond, from }) => {
  if (vacated && (from !== 'live' || !beyond)) throw new Error('--vacated needs --from live and --beyond');
};

/** The rooms of --vacated: those of `beyond`, or of `detour`, with two sources or more. */
const vacatedRooms = (data, detour = false) => {
  const rooms = mapOf(data, true, detour).data.beyond;
  return Object.keys(rooms).filter((name) => rooms[name].sources >= 2);
};

const VACATED_AGO = 3000; // ticks before the run that the look of --vacated is said to be from

/**
 * Writes into the bot's Memory that these rooms had an owner at the last look. Throws without a look at one, as the run
 * would then test nothing.
 */
function vacate(memory, rooms, now) {
  for (const name of rooms) {
    const record = memory.scouting?.[name];
    if (!record?.seen) throw new Error(`--vacated: after the warm-up the bot has no record of ${name}`);
    Object.assign(record, { owner: 'Rival', level: 3, seen: Math.max(1, now - VACATED_AGO) }); // 0 would read as never seen
    delete record.made;
    delete record.way;
    delete record.distance;
  }
}

/**
 * What a --novice run says about its claims: the claimers seen, and how many of them claimed nothing. The game refuses a
 * claim in the runtime and saves no intent, so this counts every claimer that neither brought a room nor still lives.
 * @param {{ seen: number, alive: number, claimed: number }} counts
 */
const claimResult = ({ seen, alive, claimed }) => ({ claimers: seen, claimsRefused: Math.max(0, seen - alive - claimed) });

// --swamp changes the map of --from live only: the grown start sets its own terrain.
const checkSwamp = ({ swamp, from }) => {
  if (swamp && from !== 'live') throw new Error('--swamp needs --from live');
};

const MAX_ROUGH = 0.5; // the share of swamp: much more, and the patches can't reach it around walls and exits

/** The share of --rough as a number. Throws unless it is one from 0, which is off, to MAX_ROUGH. @param {any} value */
function parseRough(value, name = '--rough') {
  const share = typeof value === 'string' && /^(\d+(\.\d*)?|\.\d+)$/.test(value) ? Number(value) : value;
  if (typeof share !== 'number' || !(share >= 0 && share <= MAX_ROUGH)) throw new Error(`${name} needs a share of the open tiles from 0 to ${MAX_ROUGH}, got ${JSON.stringify(value)}`);
  return share;
}

// --rough and --narrow change the map of --from live only: the grown start sets its own terrain.
const checkTerrain = ({ rough, narrow, from }) => {
  if (from === 'live') return;
  if (rough !== undefined) throw new Error('--rough needs --from live');
  if (narrow) throw new Error('--narrow needs --from live');
};

/**
 * The share of swamp of a run: --rough, without it `rough` of the file of the start, or of the one whose map it uses. None
 * is 0. @param {string | null} from @param {number} [asked]
 */
const roughOf = (from, asked) => (from ? (asked ?? readStart(readStart(from).map ?? from).rough ?? 0) : 0);

// What the start sets by itself, or what was made for another map.
const ALONE = ['level', 'stock', 'market', 'book', 'scenario', 'wide', 'deep', 'poor', 'reserved', 'lapse', 'contest', 'split', 'cores', 'raiders', 'leftovers'];
const TRADES = 'live'; // the start that goes with a market all the same (#317)
const RAIDED = 'live'; // and with raiders (#372)

// --passage narrows a way in a home of --from live (sim/map.cjs).
const checkPassage = ({ passage, from }) => {
  if (passage !== undefined && from !== 'live') throw new Error('--passage needs --from live');
};

/** The width of --passage as a number. Throws unless it is 1 or 2. @param {any} value */
function parsePassage(value, name = '--passage') {
  const width = typeof value === 'string' && /^[12]$/.test(value) ? Number(value) : value;
  if (width !== 1 && width !== 2) throw new Error(`${name} needs a width of 1 or 2 tiles, got ${JSON.stringify(value)}`);
  return width;
}

/**
 * --raid-room names the room of --raiders, or `new` for the one we claimed last and have no spawn in, and --raid-every the
 * ticks from one group to the next, or `once`. Throws unless they are beside them.
 * @param {{ raidRoom?: any, raidEvery?: any, raiders?: any }} opts
 */
function checkRaidRoom({ raidRoom, raidEvery, raiders }) {
  if (raidEvery !== undefined) {
    if (raidEvery !== 'once' && !(Number.isInteger(raidEvery) && raidEvery >= 1)) throw new Error(`--raid-every needs "once" or a whole number of ticks from 1 up, got ${JSON.stringify(raidEvery)}`);
    if (!raiders) throw new Error('--raid-every needs --raiders');
  }
  if (raidRoom === undefined) return;
  if (raidRoom !== 'new' && (typeof raidRoom !== 'string' || !/^[WE]\d+[NS]\d+$/.test(raidRoom))) throw new Error(`--raid-room needs a room name or "new", got ${JSON.stringify(raidRoom)}`);
  if (!raiders) throw new Error('--raid-room needs --raiders');
}

/** The value of --raid-every: a number, or the text as it is for checkRaidRoom. @param {string} text */
const parseRaidEvery = (text) => (/^\d+$/.test(text) ? Number(text) : text);

/** The level that --market goes by: the one asked for, or that of a start's first home. @param {string | null | undefined} from @param {any} [level] @param {number} [firstLevel] */
const marketLevel = (from, level, firstLevel) => (from ? Object.values(readStart(from, null, firstLevel).homes)[0].level : level);

/**
 * Throws unless --keepers, if asked for, has a room to be in: that of a poor deep map, or that of --from live.
 * @param {Record<string, any>} opts
 */
function checkKeepers({ keepers, poor, deep, split, from }) {
  if (!keepers || from === 'live') return;
  if (from) throw new Error(`--keepers cannot be combined with --from ${from}: of the starts only live has a keeper room`);
  if (split) throw new Error('--keepers cannot be combined with --split');
  if (!poor || !deep) throw new Error('--keepers needs --poor and --deep, or --from live');
}

/** Throws if `opts` ask for something that doesn't go with a start. @param {Record<string, any>} opts */
function checkStart({ from, map, gcl, ...opts }) {
  const homes = Object.keys(readStart(from).homes).length;
  if (!map) throw new Error('--from needs --map');
  const other = ALONE.find((key) => opts[key] && !(key === 'market' && from === TRADES) && !(key === 'raiders' && from === RAIDED));
  if (other) throw new Error(`--from cannot be combined with ${other}: the start sets its own`);
  checkKeepers({ ...opts, from });
  if (gcl < homes) throw new Error(`--from ${from} needs --gcl ${homes} or more: it has ${homes} homes`);
}

// Every column of the strategy table that says how many extensions a home gets, also one that a later version adds.
const EXTENSIONS = /extensions$/i;

/**
 * The warm-up's modules: the strategy table of the homes' levels asks for as many extensions as the file says, because the
 * planner alone builds fewer beside poor neighbors.
 * @param {Record<string, string>} modules
 */
function startModules(modules, { homes }) {
  if (!modules.strategy) throw new Error('--from needs a src/strategy.js to start from');
  const rows = Object.values(homes).map(({ level, extensions }) => `for (const key of Object.keys(module.exports.LEVELS[${level}])) if (${EXTENSIONS}.test(key)) module.exports.LEVELS[${level}][key] = ${extensions};`);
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

/**
 * Makes every home the bot's, with a spawn. The first has both already. `spawns` is by room; a home without an entry gets
 * its spawn in the warm-up, where src/recovery.js puts it. Before the server starts.
 */
async function prepareStart(server, bot, data, spawns) {
  const { db } = await server.world.load();
  const rooms = Object.keys(data.homes);
  for (const [i, room] of rooms.entries()) {
    if (i === 0) continue;
    await db['rooms.objects'].update(controllerIn(room), { $set: { user: bot.id } });
    await db.rooms.update({ _id: room }, { $set: { active: true } });
    if (!spawns[room]) continue;
    await server.world.addRoomObject(room, 'spawn', spawns[room].x, spawns[room].y, {
      user: bot.id, name: `Spawn-${room}`, store: { energy: C.SPAWN_ENERGY_START }, storeCapacityResource: { energy: C.SPAWN_ENERGY_CAPACITY },
      hits: C.SPAWN_HITS, hitsMax: C.SPAWN_HITS, spawning: null, notifyWhenAttacked: true,
    });
  }
  await db.users.update({ _id: bot.id }, { $set: { rooms } });
  await setGcl(server, bot, rooms.length);
  await setHomes(server, data);
}

// With three rooms src/situation.js spends the bucket on purpose, from full down to 5,000, and saves again: it is full at
// the end of a warm-up only by chance. Below that the start would hand a shortage of CPU to the run.
/** @param {number} held @param {number} [least] */
function checkBucket(held, least = 0) {
  if (!(held >= least)) throw new Error(`--from: after the warm-up the bucket holds ${held}, not ${least} or more`);
}

/** Throws unless a home has its creeps and as many of each other building as the file says, or more. */
function checkHome(room, { others, buildings, creeps }) {
  const missing = Object.entries(buildings).filter(([type, count]) => !((others[type] || 0) >= count));
  if (missing.length) throw new Error(`--from: after the warm-up ${room} has ${missing.map(([type, count]) => `${others[type] || 0} ${type}, not ${count}`).join(' and ')}`);
  if (!creeps) throw new Error(`--from: after the warm-up ${room} has no creeps`);
}

/** The containers beside a source in one of these rooms get `share` of their hits. */
async function ageContainers(server, rooms, share) {
  const { db } = server.common.storage;
  for (const room of rooms) {
    const objects = await server.world.roomObjects(room);
    const sources = objects.filter((o) => o.type === 'source');
    for (const { _id, type, x, y, hitsMax } of objects) {
      if (type !== 'container' || !sources.some((s) => Math.max(Math.abs(s.x - x), Math.abs(s.y - y)) <= 1)) continue;
      await db['rooms.objects'].update({ _id }, { $set: { hits: Math.round(share * hitsMax) } });
    }
  }
}

/**
 * Sets Memory.cramped as the code writes it once its brake has switched a crowded colony to big creeps, with every home
 * done (src/remote.js, src/planner.js). Code that doesn't know it never reads it.
 */
async function setCramped(server, bot, homes) {
  const { env } = server.common.storage;
  const memory = JSON.parse((await env.get(env.keys.MEMORY + bot.id)) || '{}');
  memory.cramped = { on: await server.world.gameTime, done: Object.fromEntries(homes.map((room) => [room, true])) };
  await env.set(env.keys.MEMORY + bot.id, JSON.stringify(memory));
}

/**
 * Plays the warm-up, sets what the file says and puts the code under test into the bot. Throws if a building is missing, and
 * where the file lists `buildings` also without creeps in that home, or with less in the bucket than the file's `bucket`.
 * @param {Record<string, string>} modules of the code under test
 * @param {string[]} [vacated] the rooms of --vacated
 */
async function playStart(server, bot, data, modules, vacated = []) {
  const { db, env } = server.common.storage;
  const homes = Object.keys(data.homes);
  const terrain = {};
  for (const room of homes) [{ terrain: terrain[room] }] = await db['rooms.terrain'].find({ room });
  // A site the start doesn't allow: of a kind it is without, an extension more than the file's, or from level 7 on a second
  // spawn, which the colony then pays for in the run.
  const refused = (site, room, objects) =>
    data.without.includes(site.structureType) ||
    (site.structureType === 'spawn' && standing(objects).buildings.spawn >= 1) ||
    (site.structureType === 'extension' && (standing(objects).buildings.extension || 0) >= data.homes[room].extensions);
  const drop = (o) => db['rooms.objects'].removeWhere({ _id: o._id });
  // Before the warm-up, so that it grows the crews and extensions that go with it.
  if (data.cramped) await setCramped(server, bot, homes);
  for (let i = 0; i < data.warmUp; i++) {
    await server.tick();
    await holdHomes(server, data);
    if ((await db['rooms.objects'].count({ type: 'constructionSite' })) === 0) continue;
    const gameTime = await server.world.gameTime;
    for (const room of homes) {
      const objects = await server.world.roomObjects(room);
      for (const site of objects.filter((o) => o.type === 'constructionSite')) {
        const no = refused(site, room, objects);
        const built = no ? null : finish(site, { objects, terrain: terrain[room], gameTime });
        if (!built && !no) continue; // a creep is in the way: the next tick
        await drop(site);
        if (built) objects.splice(objects.indexOf(site), 1, await db['rooms.objects'].insert(built));
      }
    }
  }
  for (const room of homes) {
    const objects = await server.world.roomObjects(room);
    // What was not finished would be a free start for the run.
    for (const o of objects) if (o.type === 'constructionSite' || data.without.includes(o.type)) await drop(o);
    const { extension = 0, spawn = 0, ...others } = standing(objects).buildings;
    const { extensions, buildings } = data.homes[room];
    if (extension !== extensions || spawn !== 1) throw new Error(`--from: after the warm-up ${room} has ${spawn} spawns and ${extension} extensions, not 1 and ${extensions}`);
    if (buildings) checkHome(room, { others, buildings, creeps: objects.filter((o) => o.type === 'creep' && o.user === bot.id).length });
    // The real homes have had none for long.
    await db['rooms.objects'].update(controllerIn(room), { $set: { safeMode: 0 } });
  }
  if (data.bucket) checkBucket((await db.users.findOne({ _id: bot.id })).cpuAvailable, data.bucket);
  await setHomes(server, data);
  if (data.containerHits) await ageContainers(server, homes, data.containerHits);
  // The time a reservation has left is kept twice: by the game, and in Memory for when the room is out of sight.
  const now = await server.world.gameTime;
  const memory = JSON.parse((await env.get(env.keys.MEMORY + bot.id)) || '{}');
  for (const [room, { left }] of Object.entries(data.neighbors)) {
    await db['rooms.objects'].update(controllerIn(room), { $set: { reservation: { user: bot.id, endTime: now + left } } });
    for (const rooms of Object.values(memory.remote || {})) if (rooms[room]) rooms[room].reserved = now + left;
  }
  vacate(memory, vacated, now);
  await env.set(env.keys.MEMORY + bot.id, JSON.stringify(memory));
  // Again: the code deletes it in a tick in which it doesn't see all three rooms as its own.
  if (data.cramped) await setCramped(server, bot, homes);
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

module.exports = { CURVE_STEP, FROM, checkBeyond, checkBucket, checkDetour, checkFirstLevel, checkHome, checkKeepers, checkNovice, claimResult, checkPassage, checkRaidRoom, parseRaidEvery, checkStart, checkSwamp, checkTerrain, checkVacated, gclOf, lastPart, mapOf, marketLevel, parseFirstLevel, parsePassage, parseRough, playStart, prepareStart, readStart, roughOf, siteMeter, snapshot, startModules, vacate, vacatedRooms, watchSites };
