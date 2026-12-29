// --gcl <n> (parseGcl, setGcl) is at the other end of this file's job: what the account has, not the room.
// --level <n>: the colony starts at controller level n, with the buildings its own planner wants there.
// First a warm-up, which no result counts: the real code plays, and every site it places in the home room stands at the
// end of the tick, free and full. So the run starts from a colony that this code could have built, with the creeps it
// orders for that level. What the planner doesn't place is missing, and that shows in the result.
// --stock <compound> (parseStock, wantStock, fillStock) starts a level 6 colony with a full terminal beside its lab.
const path = require('path');
const C = require('@screeps/common/lib/constants');

const WARM_UP = 1500; // ticks
const STORAGE_START = 50000; // energy in a new storage: a small reserve, for a building that holds a million
const RECENT = 500; // the controller must gain energy in this many last ticks of the run
const STOCK_LEVEL = 6; // the first with a lab and a terminal
const STOCK_PER_TICK = 1.5; // compound in the terminal for each tick of the run: more than the upgraders can use
const STOCKS = Object.keys(C.BOOSTS.work).filter((type) => C.BOOSTS.work[type].upgradeController);
const FILLED = ['spawn', 'extension', 'tower'];

/** Reads the value of --level. Throws on anything but a whole number from 2 to 8. */
function parseLevel(value) {
  if (!/^[2-8]$/.test(value || '')) throw new Error(`--level needs a whole number from 2 to 8${value === undefined ? '' : `, got "${value}"`}`);
  return Number(value);
}

/** Reads the value of --gcl. Throws on anything but a whole number from 2 to 8. */
function parseGcl(value) {
  if (!/^[2-8]$/.test(value || '')) throw new Error(`--gcl needs a whole number from 2 to 8${value === undefined ? '' : `, got "${value}"`}`);
  return Number(value);
}

/** Checks the value of --stock against the level. Throws unless it is a compound for upgraders and the level is 6 or more. */
function parseStock(value, level, name = '--stock') {
  if (!STOCKS.includes(value)) throw new Error(`${name} must be one of ${STOCKS.join(', ')}${value === undefined ? '' : `, got ${JSON.stringify(value)}`}`);
  if (!(level >= STOCK_LEVEL)) throw new Error(`${name} needs a level from ${STOCK_LEVEL} on: below it there is no lab`);
  return value;
}

/**
 * Tells the colony, before its first tick, what a good market would: to build what boosted upgraders need. The warm-up
 * then finishes the planner's sites. The next look at the market comes after it. A colony without src/market.js ignores
 * the record, and plays without all of it.
 */
async function wantStock(server, bot, room, compound) {
  const { env } = server.common.storage;
  const memory = JSON.parse((await env.get(env.keys.MEMORY + bot.id)) || '{}');
  const next = (await server.world.gameTime) + WARM_UP + 1;
  memory.market = { [room]: { next, compound, build: true, mine: false, yes: 0 } };
  await env.set(env.keys.MEMORY + bot.id, JSON.stringify(memory));
}

/**
 * Puts the compound for `ticks` ticks into the terminal, after the warm-up. Without a terminal and a lab it throws for
 * our own code, which should have built them, and leaves another version of the colony as it is.
 */
async function fillStock(server, room, compound, ticks, own) {
  const objects = await server.world.roomObjects(room);
  const terminal = objects.find((o) => o.type === 'terminal');
  if (!terminal || !objects.some((o) => o.type === 'lab')) {
    if (own) throw new Error(`--stock ${compound}: after the warm-up there is no ${terminal ? 'lab' : 'terminal'}`);
    return;
  }
  const store = { ...terminal.store, [compound]: Math.ceil(STOCK_PER_TICK * ticks) };
  await server.common.storage.db['rooms.objects'].update({ _id: terminal._id }, { $set: { store } });
}

/** Whether this is the src/ of the working tree. @param {string} src */
const isOwn = (src) => path.resolve(src) === path.join(__dirname, '..', 'src');

/** Gives the bot the energy of global control level n, so it may own n rooms. */
async function setGcl(server, bot, n) {
  const gcl = C.GCL_MULTIPLY * (n - 1) ** C.GCL_POW;
  await server.common.storage.db.users.update({ _id: bot.id }, { $set: { gcl } });
}

/**
 * The building that a finished site becomes, or null if something stands in its way. The engine's own code for a creep
 * that builds makes it, so every type has what the engine gives it.
 * @param {object} site
 * @param {{ objects: object[], terrain: string, gameTime: number }} room `objects` holds the controller too
 */
function finish(site, { objects, terrain, gameTime }) {
  // Loaded here, because it needs the driver that the server sets up.
  const build = require('@screeps/engine/dist/processor/intents/creeps/build');
  const controller = objects.find((o) => o.type === 'controller');
  const almost = { ...site, progress: site.progressTotal - 1 };
  const builder = { type: 'creep', user: site.user, x: site.x, y: site.y, body: [{ type: 'work', hits: 100 }], store: { energy: 1 }, actionLog: {} };
  let built = null;
  build(builder, { id: site._id }, {
    roomObjects: Object.fromEntries([...objects.filter((o) => o._id !== site._id), almost].map((o) => [o._id, o])),
    roomTerrain: terrain,
    roomController: controller,
    gameTime,
    bulk: { update() {}, remove() {}, insert: (o) => (built = o) },
    stats: { inc() {} },
    eventLog: [],
  });
  if (!built) return null;
  // The engine does this one in the extension's first tick.
  if (built.type === 'extension') built.storeCapacityResource = { energy: C.EXTENSION_ENERGY_CAPACITY[controller.level] };
  if (FILLED.includes(built.type)) built.store = { energy: built.storeCapacityResource.energy };
  if (built.type === 'storage') built.store = { energy: STORAGE_START };
  return built;
}

/** Sets the controller to the level, with no progress and the full time before it would lose the level. */
async function setLevel(world, room, level) {
  const { db } = await world.load();
  // The engine sets the time when there is none.
  await db['rooms.objects'].update({ room, type: 'controller' }, { $set: { level, progress: 0, downgradeTime: null } });
}

/** Plays the warm-up. Call it after the server has started, with the level already set. */
async function warmUp(server, room, level, ticks = WARM_UP) {
  const { db } = server.common.storage;
  const [{ terrain }] = await db['rooms.terrain'].find({ room });
  for (let i = 0; i < ticks; i++) {
    await server.tick();
    const objects = await server.world.roomObjects(room);
    // The planner must not see a higher level, or the run would start with buildings from it.
    if (objects.find((o) => o.type === 'controller').level !== level) await setLevel(server.world, room, level);
    const sites = objects.filter((o) => o.type === 'constructionSite');
    if (!sites.length) continue;
    const gameTime = await server.world.gameTime;
    for (const site of sites) {
      const built = finish(site, { objects, terrain, gameTime });
      if (!built) continue; // a creep is in the way, so it waits for the next tick
      await db['rooms.objects'].removeWhere({ _id: site._id });
      objects.splice(objects.indexOf(site), 1, await db['rooms.objects'].insert(built));
    }
  }
  await setLevel(server.world, room, level);
}

/** The buildings among a room's objects, as { type: count }, and the energy in its storage. */
function standing(objects) {
  const buildings = {};
  for (const type of Object.keys(C.CONTROLLER_STRUCTURES)) {
    const count = objects.filter((o) => o.type === type).length;
    if (count) buildings[type] = count;
  }
  const storage = objects.find((o) => o.type === 'storage');
  return { storage: (storage && storage.store.energy) || 0, buildings };
}

/** All energy the bot has put into controllers. Unlike `progress`, it goes on at level 8. */
async function energySpent(server, bot) {
  return (await server.common.storage.db.users.findOne({ _id: bot.id })).gcl;
}

module.exports = { RECENT, STOCKS, STOCK_LEVEL, STORAGE_START, WARM_UP, energySpent, fillStock, finish, isOwn, parseGcl, parseLevel, parseStock, setGcl, setLevel, standing, wantStock, warmUp };
