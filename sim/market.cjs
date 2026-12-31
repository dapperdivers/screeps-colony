// --market <compound>=<price>[,...] (parseMarket) puts an NPC terminal into a neighbor room after the warm-up: it sells
// each compound at its price and buys energy at 1 credit. From level 6 the colony starts with a terminal and a lab of its
// own, as with --stock, but with no compound, so it has to trade. --book <n> (parseBook) adds n worse orders for each of
// the five resources the colony reads, always the same ones. The engine knows nothing of terminal connections, so
// `Game.map.hasTerminalConnection` is not tested.
// `mineral=<price>` in the value has the neighbor buy the home's own mineral too, whatever it is; it may stand alone. The
// colony then starts with an extractor as well. --bare (parseBare) gives none of the buildings: the colony has to decide
// for them and to pay (#283).
// With --from live (#317) nothing is given either, the colony has measured its income in the warm-up, and the neighbors'
// terminals stand as far away as the real ones (FAR), because the fee is most of what decides there.
const { MINERAL_MIN_AMOUNT } = require('@screeps/common/lib/constants');
const { STOCKS, STOCK_LEVEL, WARM_UP } = require('./level.cjs');

const MINERALS = Object.keys(MINERAL_MIN_AMOUNT); // what deposits hold

const MARKET_LEVEL = 5; // src/market.js reads the market from this level on
// Energy per tick that reaches the controller of a colony that has grown into its level, without a boost, which
// src/market.js reads from Memory. Measured on map 1 at 0dce32f: the mean of the ticks 3,001 to 5,000 of a warm-up at that
// level. The run's own warm-up is too short to measure it: at tick 1,500 the colony still grows (13.7 in its last 500
// ticks at level 6).
const INCOME = { 5: 38.1, 6: 38.1, 7: 37.2, 8: 15 };
// A poor map (--poor) has less (#249): the mean of poor maps 1, 2 and 3 at 2445727, measured the same way.
// Per map, levels 5 to 8 on maps 1 / 2 / 3: 28.63 / 24.07 / 25.29, the same, 25.91 / 21.25 / 24.19, 15.00 / 14.92 / 14.89.
const INCOME_POOR = { 5: 26, 6: 26, 7: 23.8, 8: 14.9 };
const ENERGY_PRICE = 1; // credits that the good order pays for one energy
const ENDLESS = 1e8; // the amount of a good order: it never runs out
// Where the NPC terminals of --from live stand. The engine's fee per unit is 1 - exp(-rooms / 30): 12 rooms from the homes
// give 0.33 for energy and compounds, and 38 give 0.718 for the mineral, as in #48. No such rooms are in the world, so no
// creep can walk or look there: a deal needs only the terminal. But distances wrap at the world's size, which is
// that of the map, a few rooms: `worldSize` is one where 38 rooms are the short way.
const FAR = { goods: 'E11N1', mineral: 'E37N1', worldSize: 77 };
const MINERAL = 'mineral'; // the name in --market for the mineral of the home room
const PRICE_UNIT = 1000; // the engine's database holds prices times this

/** Reads the value of --market into [{ compound, price }]. Throws on a wrong one. */
function parseMarket(value, level, name = '--market') {
  const wrong = (why) => new Error(`${name} ${why}`);
  if (typeof value !== 'string' || !value) throw wrong(`needs <compound>=<price>[,...], got ${JSON.stringify(value) ?? 'nothing'}`);
  const offers = value.split(',').map((part) => {
    const [compound, price, ...rest] = part.split('=');
    if (price === undefined || rest.length) throw wrong(`needs <compound>=<price>[,...], got "${part}"`);
    if (!STOCKS.includes(compound) && compound !== MINERAL) throw wrong(`takes ${STOCKS.join(', ')} and ${MINERAL}, got "${compound}"`);
    if (!/^\d+(\.\d+)?$/.test(price) || !(Math.round(Number(price) * PRICE_UNIT) > 0)) throw wrong(`needs a price above 0, got "${price}"`);
    return { compound, price: Number(price) };
  });
  if (new Set(offers.map((o) => o.compound)).size !== offers.length) throw wrong(`names a compound twice: "${value}"`);
  if (!(level >= MARKET_LEVEL)) throw wrong(`needs a level from ${MARKET_LEVEL} on: below it the colony doesn't read the market`);
  return offers;
}

/** Reads the value of --book, which needs a market. Throws on anything but a whole number from 1 up. */
function parseBook(value, market, name = '--book') {
  if (!/^[1-9]\d*$/.test(String(value)) || (typeof value !== 'string' && typeof value !== 'number')) throw new Error(`${name} needs a whole number from 1 up, got ${JSON.stringify(value) ?? 'nothing'}`);
  if (!market) throw new Error(`${name} needs --market`);
  return Number(value);
}

/** Checks --bare, which needs a market and a level where the buildings would be given. */
function parseBare(market, level, name = '--bare') {
  if (!market) throw new Error(`${name} needs --market`);
  if (!(level >= STOCK_LEVEL)) throw new Error(`${name} needs a level from ${STOCK_LEVEL} on: below it nothing is given`);
  return true;
}

/** The { compound: price } of a parsed market, for RESULT. */
const prices = (offers) => Object.fromEntries(offers.map((o) => [o.compound, o.price]));

async function editMemory(server, bot, change) {
  const { env } = server.common.storage;
  const memory = JSON.parse((await env.get(env.keys.MEMORY + bot.id)) || '{}');
  memory.market = memory.market || {};
  change(memory.market);
  await env.set(env.keys.MEMORY + bot.id, JSON.stringify(memory));
}

/** Before the first tick: from level 6 the colony is told to build what it needs to trade. Below that it decides itself. */
async function wantMarket(server, bot, room, level, { offers = [], bare = false } = {}) {
  if (level < STOCK_LEVEL || bare) return;
  const mine = offers.some((o) => o.compound === MINERAL);
  const next = (await server.world.gameTime) + WARM_UP + 1;
  await editMemory(server, bot, (market) => (market[room] = { next, compound: null, build: true, mine, yes: 0 }));
}

const roomName = (x, y) => `${x < 0 ? `W${-x - 1}` : `E${x}`}${y < 0 ? `N${-y - 1}` : `S${y}`}`;

/**
 * The rooms of the book around `home`, nearest first. The distance wraps at the world's size, which is a few rooms here,
 * and a room further off than that would have a negative one.
 */
function bookRooms(home, worldSize) {
  const [, we, x, ns, y] = /^([WE])(\d+)([NS])(\d+)$/.exec(home);
  const [hx, hy] = [we === 'W' ? -x - 1 : Number(x), ns === 'N' ? -y - 1 : Number(y)];
  const reach = Math.max(1, worldSize - 1);
  const offsets = [];
  for (let dx = -reach; dx <= reach; dx++) {
    for (let dy = -reach; dy <= reach; dy++) if (dx || dy) offsets.push([dx, dy]);
  }
  offsets.sort((a, b) => Math.max(...a.map(Math.abs)) - Math.max(...b.map(Math.abs)));
  return offsets.map(([dx, dy]) => roomName(hx + dx, hy + dy));
}

const order = (id, type, resourceType, price, amount, room) => ({
  _id: id, type, resourceType, price, amount, remainingAmount: amount, totalAmount: amount, roomName: room, active: true, created: 1, createdTimestamp: 1,
});

/**
 * `n` worse orders for each resource the colony reads, the same every time. No two of one resource have both price and
 * room in common: orders in one room differ by `k`, and each step below is prime to its range up to 800 of them.
 * Worse, after the transfer: energy is bought below the good order, a compound of the market is sold above its price,
 * one the market doesn't name from 100 credits up, and the mineral is bought for so little that mining it never pays.
 */
function bookOrders(n, offers, mineral, rooms) {
  const good = prices(offers);
  const out = [];
  for (const resource of ['energy', mineral, ...STOCKS]) {
    if (!resource) continue;
    for (let i = 0; i < n; i++) {
      const k = Math.floor(i / rooms.length);
      let type = 'sell';
      let price;
      if (resource === 'energy') [type, price] = ['buy', 100 + ((k * 61) % 800)];
      else if (resource === mineral) [type, price] = ['buy', 1 + (k % 20)];
      else if (good[resource] !== undefined) price = Math.round(good[resource] * PRICE_UNIT) + 10 + ((k * 397) % 5000);
      else price = 100 * PRICE_UNIT + ((k * 7919) % 100000);
      out.push(order(`book-${resource}-${i}`, type, resource, price, 100 + ((i * 131) % 9901), rooms[i % rooms.length]));
    }
  }
  return out;
}

/** A wall tile with nothing on it, so the terminal is in no creep's way. */
function wallSpot(terrain, objects) {
  for (let y = 1; y < 49; y++) {
    for (let x = 1; x < 49; x++) {
      if (Number(terrain[y * 50 + x]) & 1 && !objects.some((o) => o.x === x && o.y === y)) return { x, y };
    }
  }
  return { x: 1, y: 1 };
}

/**
 * After the warm-up: puts the NPC terminal and the orders into the world, and the income into Memory, with a look at the
 * market in the first tick of the run. Without a terminal and a lab from level 6 it throws for our own code, and leaves
 * another version of the colony as it is. With `far` the terminals stand in the rooms of FAR, and Memory stays as it is.
 */
async function openMarket(server, bot, { home, neighbors, level, offers: asked, book = 0, own, poor = false, bare = false, far = false }) {
  const offers = asked.filter((o) => o.compound !== MINERAL);
  const forMineral = asked.find((o) => o.compound === MINERAL);
  if (level >= STOCK_LEVEL && own && !bare && !far) {
    const objects = await server.world.roomObjects(home);
    for (const type of ['terminal', 'lab']) {
      if (!objects.some((o) => o.type === type)) throw new Error(`--market: after the warm-up there is no ${type}`);
    }
  }
  const { db } = server.common.storage;
  const seller = far ? FAR.goods : [...neighbors].sort()[0];
  const buyer = far ? FAR.mineral : seller;
  const store = Object.fromEntries(['energy', ...offers.map((o) => o.compound)].map((type) => [type, ENDLESS]));
  // Without a user the terminal and the orders are an NPC's, and nobody's credits run out.
  for (const room of new Set([seller, buyer])) {
    const [{ terrain } = {}] = await db['rooms.terrain'].find({ room });
    const spot = terrain ? wallSpot(terrain, await server.world.roomObjects(room)) : { x: 25, y: 25 };
    await db['rooms.objects'].insert({ type: 'terminal', room, ...spot, store: { ...store } });
  }
  const good = offers.map((o) => order(`market-${o.compound}`, 'sell', o.compound, Math.round(o.price * PRICE_UNIT), ENDLESS, seller));
  good.push(order('market-energy', 'buy', 'energy', ENERGY_PRICE * PRICE_UNIT, ENDLESS, seller));
  const mineral = (await server.world.roomObjects(home)).find((o) => o.type === 'mineral');
  if (forMineral) {
    if (!mineral) throw new Error(`--market: there is no mineral in ${home}`);
    good.push(order('market-mineral', 'buy', mineral.mineralType, Math.round(forMineral.price * PRICE_UNIT), ENDLESS, buyer));
    // What was dug in the warm-up is no part of the result.
    const terminal = (await server.world.roomObjects(home)).find((o) => o.type === 'terminal');
    if (terminal) await db['rooms.objects'].update({ _id: terminal._id }, { $set: { store: { ...terminal.store, [mineral.mineralType]: 0 } } });
  }
  for (const o of good) await db['market.orders'].insert(o);
  if (book) {
    const worldSize = require('@screeps/driver').getWorldSize();
    for (const o of bookOrders(book, offers, mineral && mineral.mineralType, bookRooms(home, worldSize))) await db['market.orders'].insert(o);
  }
  if (far) return;
  const next = await server.world.gameTime;
  await editMemory(server, bot, (market) => {
    market[home] = { ...market[home], income: (poor ? INCOME_POOR : INCOME)[level], next, yes: 0 };
    delete market[home].from;
  });
}

/** The upgraders' compounds in these objects: stores and piles. An NPC's terminal is no part of the colony. */
function compoundIn(objects) {
  let total = 0;
  for (const o of objects) {
    if (o.type === 'terminal' && !o.user) continue;
    for (const type of STOCKS) {
      total += (o.store && o.store[type]) || 0;
      if (o.type === 'energy' && o.resourceType === type) total += o[type] || 0;
    }
  }
  return total;
}

/**
 * What the engine's records of the deals say: the compound that came to `user`, and the energy that left through its
 * terminal, sold or as the cost of a transfer, and the units of a mineral it sold. `fee(from, to, amount)` is that cost, which the colony's side pays.
 */
function traded(transactions, user, fee) {
  let compoundBought = 0;
  let energyTraded = 0;
  let mineralSold = 0;
  for (const { sender, recipient, resourceType, amount, from, to } of transactions) {
    if ((sender === user) === (recipient === user)) continue;
    if (recipient === user && STOCKS.includes(resourceType)) compoundBought += amount;
    if (sender === user && resourceType === 'energy') energyTraded += amount;
    if (sender === user && MINERALS.includes(resourceType)) mineralSold += amount;
    energyTraded += fee(from, to, amount);
  }
  return { compoundBought, energyTraded, mineralSold };
}

/** `traded` for the bot of a running server, and the credits it has. */
async function deals(server, bot) {
  // Loaded here, because it needs the driver that the server sets up.
  const utils = require('@screeps/engine/dist/utils');
  const transactions = await server.common.storage.db.transactions.find({});
  const { money = 0 } = await server.common.storage.db.users.findOne({ _id: bot.id });
  return { ...traded(transactions, bot.id, (from, to, amount) => utils.calcTerminalEnergyCost(amount, utils.calcRoomsDistance(from, to, true))), credits: Math.round(money / PRICE_UNIT) };
}

/** The compound in all of `rooms`. */
async function compoundInRooms(server, rooms) {
  let total = 0;
  for (const room of rooms) total += compoundIn(await server.world.roomObjects(room));
  return total;
}

module.exports = { FAR, INCOME, INCOME_POOR, MARKET_LEVEL, bookOrders, bookRooms, compoundIn, compoundInRooms, deals, openMarket, parseBare, parseBook, parseMarket, prices, traded, wantMarket };
