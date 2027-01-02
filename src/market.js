// Whether a boost for the upgraders is worth its price, and the deals that pay for it. The market can be read without a
// terminal, so the colony decides before it builds one. Memory.market[room] holds the decision:
// next: tick of the next check. yes: checks in a row that paid. build: the planner may place extractor, terminal and lab.
// compound: what to buy, or null. mine: whether our mineral pays for it. need, energy: credits and energy one lot costs.
// sell, buy: the orders. rest: tick from which the terminal may get more energy. income: energy per tick that reaches the
// controller, the typical one of `incomes`, the last measured windows. from: the measurement going on, { time, used }.
//
// getAllOrders copies every order, so a check reads one resource per tick, one read in a tick for the whole colony, and
// keeps only the orders a lot can use. The last read decides.
//
// sale: what our mineral is worth by itself, without a boost (#283):
// { orders, rate, gain, mine, yes, build, saved, claim }.
// orders: who buys it. rate: credits one energy brings after its transfer. gain: energy per tick that boost and sale are worth.
// mine: whether digging for it pays. yes, build: as above, for extractor and terminal only. saved: credits of our mineral set
// aside for the reserve. claim: free credits this home's boost counts on. usual: the last day's mean price of our mineral.
// sold: units of our mineral sold so far.
//
// prices: what the last read saw, for Memory.stats (the keys are listed in stats.js). A check writes them for its room;
// look() reads them for a home without a check (look: tick of its next one), and adds the usual prices of the last day
// (undated: not added yet).

const economy = require('economy');
const remote = require('remote');

const CHECK_TICKS = 1000; // getAllOrders is expensive
const FROM_LEVEL = 5; // one level before a terminal can be built
const LOW_BUCKET = 5000; // no check begins below this: its reads cost CPU
const CHECKS = 3; // that pay, in a row, before anything is built
// How much more a boosted upgrader of 7 WORK adds to the controller: the engine rounds its effect down.
const FACTOR = { GH: 10 / 7, GH2O: 12 / 7, XGH2O: 2 };
// Energy per tick that a boost must gain before anything is built for it: the buildings cost about 196,000 energy, and
// this pays them back within 45,000 ticks, half of level 6.
const MIN_GAIN = 4.4;
const WINDOWS = 3; // measurements of the income that count: one poor stretch doesn't decide
const LOT = 1300; // what one crew of upgraders needs in LOT_TICKS, and the reserve we keep
const LOT_TICKS = 1500;
const CAPPED_LEVEL = 8; // from here on the controller takes CONTROLLER_MAX_UPGRADE_PER_TICK energy and no more
const MINED = 1500; // mineral that a digger and its hauler (role.mineral.js) bring in their life: 2,040 in 2,000 ticks (#283)
const MINER_COST = 1100; // energy for the two
// The sale of our mineral. The owner may change these; `on: false` turns it off: nothing is built, dug or sold for a sale.
// The digger and its hauler stay, so a boost that sells our mineral still counts with them.
const SALE = {
  on: true,
  payback: 45000, // ticks within which boost and sale must have paid for what is missing of extractor and terminal
  reserve: 2000, // credits the account keeps, as the energy that would bring them. Only sales of our mineral fill it
  most: 2000, // units in one deal
  lowest: 0.7, // of the last day's mean price: nothing is sold below that
  homes: 1, // of ours that may have a terminal while one more is built for a sale
};
const SALE_LEVEL = 6; // the first with a terminal
const GROWN_HOME = 4; // a home of ours below this level is still growing: no sale building is begun meanwhile (#396)
const SALE_UNITS = 10000; // the best orders kept, up to this many units
const SALE_ORDERS = 25; // and this many: Memory is parsed every tick
const ENERGY_CAP = 10000; // energy the terminal holds at most
const LEAST_DEAL = 100; // units
const TIGHT_LEVEL = 7; // from level 6 and at 8 nothing says a higher bar for trading pays (#231)
const BATCH = 300; // units of the compound worth buying at once: more than one upgrader takes
const LOOK_LEVEL = 4; // prices are read from here on
const QUOTED = 10000; // units a price is the mean of, so that one tiny order doesn't look like a market
const DAY_MS = 86400000;

// Whether this home's energy is too dear to trade for a small gain: its spawn is short of time and it is at level 7.
/** @param {Room} room */
const tight = (room) => room.controller.level === TIGHT_LEVEL && remote.shortOfTime(room);

const held = (o) => o.amount ?? o.remainingAmount ?? 0;
/** @param {string} room */
const record = (room) => (Memory.market || {})[room];

// Takes from the orders, best first, until `done` says how much of the next one is enough. Only what an order really
// holds counts. Returns what was taken from each, with the amount.
function walk(orders, enough) {
  const taken = [];
  for (const o of orders) {
    const amount = Math.min(held(o), enough(o));
    if (amount > 0) taken.push({ id: o.id, resource: o.resourceType, price: o.price, amount, room: o.roomName });
  }
  return taken;
}

/** @param {{ amount: number, room: string }} o @param {string} home */
const fee = (o, home) => Game.market.calcTransactionCost(o.amount, home, o.room);
const sum = (list, get) => list.reduce((n, o) => n + get(o), 0);

// The energy orders that bring these credits, and the energy they take. Null if they can't. `orders` come best first.
function sellEnergy(orders, credits, home) {
  let left = credits;
  const taken = walk(orders, (o) => {
    const amount = Math.min(held(o), Math.ceil(Math.max(0, left) / o.price));
    left -= amount * o.price;
    return amount;
  });
  return left > 1e-6 ? null : { sell: taken, energy: sum(taken, (o) => o.amount + fee(o, home)) };
}

// What a lot of a compound costs in energy, with the cheapest way to get the credits for it that `free` ones don't pay.
// Null if the orders don't hold that much.
function price(offers, { mineral, energy, rate, amount, home, free = 0 }) {
  let wanted = LOT;
  const buy = walk(offers, (o) => {
    const part = Math.min(wanted, held(o));
    wanted -= part;
    return part;
  });
  if (wanted > 0) return null;
  const need = sum(buy, (o) => o.amount * o.price);
  const transfer = sum(buy, (o) => fee(o, home));
  const ways = [];
  const owed = Math.max(0, need - free);
  const alone = sellEnergy(energy, owed, home);
  if (alone) ways.push({ mine: false, ...alone });
  let dug = amount;
  const ours = walk(mineral, (o) => {
    const part = Math.min(dug, held(o));
    dug -= part;
    return part;
  });
  if (ours.length && owed > 0) {
    const rest = sellEnergy(energy, owed - sum(ours, (o) => o.amount * o.price), home);
    if (rest) ways.push({ mine: true, sell: [...ours, ...rest.sell], dug: sum(ours, (o) => o.amount), energy: MINER_COST + sum(ours, (o) => fee(o, home)) + rest.energy });
  }
  if (!ways.length) return null;
  const [best] = ways.sort((a, b) => a.energy - b.energy);
  return { ...best, buy, need, rate, energy: best.energy + transfer };
}

// The check that is being read: of which room, the tick of its last read, what is left to read and what is kept. In the
// heap, so that it costs no parsing. It is taken out before a read and put back after it: a read that throws or is cut
// off isn't repeated before the next check.
let check = null;
let readAt = 0; // tick of the last getAllOrders

/** @param {string} room */
const reading = (room) => Boolean(check) && check.home === room;

// The energy it costs to move one unit, asked once per room and check.
function perUnit(current, room) {
  let cost = current.far.get(room);
  if (cost === undefined) current.far.set(room, (cost = Game.market.calcTransactionCost(1000, current.home, room) / 1000));
  return cost;
}

/** @param {number} n */
const round = (n) => Math.round(n * 1000) / 1000;

// Takes `limit` units from the orders, best first.
function fill(orders, limit) {
  let wanted = limit;
  return walk(orders, (o) => {
    const part = Math.min(wanted, held(o));
    wanted -= part;
    return part;
  });
}

// What buyers pay, over the first QUOTED units from the best after transfer. Null if nobody buys. It sorts a copy: rank()
// keeps equal orders in the order they came.
function quote(current, orders) {
  const far = (roomName) => perUnit(current, roomName);
  const gain = (o) => o.price / (1 + far(o.roomName));
  const taken = fill([...orders].sort((a, b) => gain(b) - gain(a)), QUOTED);
  const amount = sum(taken, (o) => o.amount);
  if (!amount) return null;
  const price = sum(taken, (o) => o.amount * o.price) / amount;
  const transfer = sum(taken, (o) => o.amount * far(o.room)) / amount;
  return { price: round(price), amount, fee: round(transfer), perEnergy: round(price / (1 + transfer)) };
}

// The mean price of one lot of each compound, of those the market holds a lot of.
function lotPrices(offers) {
  const prices = {};
  for (const compound of Object.keys(FACTOR)) {
    const taken = fill(offers[compound] || [], LOT);
    if (sum(taken, (o) => o.amount) === LOT) prices[compound] = round(sum(taken, (o) => o.amount * o.price) / LOT);
  }
  return prices;
}

// The deposit of a room, as the prices name it.
/** @param {Room} room */
function depositOf(room) {
  const [deposit] = room.find(FIND_MINERALS);
  return { deposit, mineralType: deposit ? deposit.mineralType : null, left: deposit ? deposit.mineralAmount : 0 };
}

// One buy list of a check or a look: what it pays goes into `current.quotes`.
function note(current, resource, orders) {
  current.quotes[resource === RESOURCE_ENERGY ? 'energy' : 'sell'] = quote(current, orders);
}

function publish(current, known, offers) {
  const { mineralType, left, quotes } = current;
  known.prices = {
    at: Game.time, mineral: mineralType, left, sell: quotes.sell || null, energy: quotes.energy || null,
    day: { mineral: null, energy: null }, offers,
  };
  known.undated = true;
}

/** @param {OrderFilter['type']} type @param {ResourceConstant} resourceType @param {string} home */
function ordersOf(type, resourceType, home) {
  const orders = Game.market.getAllOrders(/** @type {OrderFilter} */ ({ type, resourceType }), home) || [];
  return orders.filter((o) => held(o) > 0 && o.price > 0);
}

// The best orders, until `size` of them adds up to `limit`: a lot can't use more.
function keep(orders, limit, size) {
  let total = 0;
  let count = 0;
  while (count < orders.length && (count === 0 || total < limit)) total += size(orders[count++]);
  return orders.slice(0, count);
}

// Best first, and no more than a lot can use. The energy orders are read first: the others are ranked with their rate.
function rank(current, type, resource, orders) {
  const far = (o) => perUnit(current, o.roomName);
  const { rate } = current;
  if (resource === RESOURCE_ENERGY) {
    // Each unit of energy sold costs the transfer on top.
    const gain = (o) => o.price / (1 + far(o));
    orders.sort((a, b) => gain(b) - gain(a));
    current.rate = orders.length ? gain(orders[0]) : 0; // credits for one energy, to weigh a transfer against a price
    // A lot that takes more than the whole income and the spare energy can't gain. The room's cost is rounded up: count a little less.
    current.energy = keep(orders, (current.income + current.spare) * current.ticks, (o) => held(o) * (1 + Math.max(0, far(o) - 0.001)));
  } else if (type === ORDER_BUY) {
    const worth = (o) => o.price - rate * far(o);
    if (SALE.on) current.sale = saleOrders(current, orders);
    current.mineral = keep(orders.filter((o) => o.price > rate * far(o)).sort((a, b) => worth(b) - worth(a)), current.amount, held);
  } else {
    const cost = (o) => o.price + rate * far(o);
    current.offers[resource] = keep(orders.sort((a, b) => cost(a) - cost(b)), LOT, held);
  }
}

// Ticks a lot lasts. At level 8 the upgraders have no more WORK than the controller takes energy, so they use less.
/** @param {Room} room */
const lasts = (room) =>
  room.controller.level < CAPPED_LEVEL ? LOT_TICKS : (LOT * CREEP_LIFE_TIME) / (CONTROLLER_MAX_UPGRADE_PER_TICK * LAB_BOOST_MINERAL);

// Energy per tick that the controller can't take: what rots beside it, and what waits there, spread over a lot's time.
/** @param {Room} room */
function spareOf(room) {
  if (room.controller.level < CAPPED_LEVEL) return 0;
  const rots = economy.pilesBeside(economy.dropSpot(room)).reduce((n, pile) => n + Math.ceil(pile.amount / ENERGY_DECAY), 0);
  return rots + economy.controllerPile(room) / lasts(room);
}

// Returns the compound that gains the most energy per tick for the controller, or null if none gains any. `income` is the
// energy that reaches it now. The compound is paid from what is to spare, then from that income, and boosted upgraders get
// no more energy than before, so a lot that costs `c` per tick more than the spare energy leaves (income - c) * factor.
function choose({ home, income, spare, ticks, rate, amount, energy, mineral, offers }, free = 0) {
  let best = null;
  for (const [compound, factor] of Object.entries(FACTOR)) {
    const lot = price(offers[compound], { mineral, energy, rate, amount, home, free });
    if (!lot) continue;
    const gained = (income - Math.max(0, lot.energy / ticks - spare)) * factor - income;
    if (gained > 0 && (!best || gained > best.gained)) best = { compound, gained, ...lot };
  }
  return best;
}

// The buyers of our mineral by itself: those our terminal can reach, that pay for the transfer and not too little, best
// first. One out of reach is left out and doesn't stop the building: with a long list there is always one.
function saleOrders(current, orders) {
  const rate = saleRate(current);
  if (!rate) return [];
  const far = (o) => perUnit(current, o.roomName);
  const worth = (o) => o.price - rate * far(o);
  const { usual } = record(current.home) || {};
  const reach = new Map();
  const reaches = (name) => {
    if (!reach.has(name)) reach.set(name, !Game.map.hasTerminalConnection || Game.map.hasTerminalConnection(current.home, name));
    return reach.get(name);
  };
  const good = orders.filter((o) => worth(o) > 0 && !tooLow(o.price, usual)).sort((a, b) => worth(b) - worth(a));
  const kept = [];
  for (let units = 0, i = 0; i < good.length && units < SALE_UNITS && kept.length < SALE_ORDERS; i++) {
    if (held(good[i]) < LEAST_DEAL || !reaches(good[i].roomName)) continue; // a tiny deal costs the terminal a cooldown too
    kept.push(good[i]);
    units += held(good[i]);
  }
  return fill(kept, SALE_UNITS).map((o) => ({ ...o, fee: round(far({ roomName: o.room })) }));
}

// Credits that one energy brings after its transfer, over many units: one good order is no market.
const saleRate = ({ quotes }) => (quotes.energy ? quotes.energy.perEnergy : 0);

/** @param {number} price @param {number | null} [usual] */
const tooLow = (price, usual) => Boolean(usual) && price < SALE.lowest * usual;

// What the sale of our mineral is worth, in energy per tick over the payback time, without what the boost's lot `found`
// sells already: no unit counts twice. The deposit is finite, and only units that somebody buys between two checks count.
// With `usual`, the last day's mean price, no unit counts for more than that in the gain: all of the mineral takes more
// than a day to sell (#396). Who buys, and whether digging pays, stay those of today's prices.
/** @param {number | null} [usual] */
function saleOf(current, found, usual) {
  const rate = saleRate(current);
  const orders = current.sale || [];
  const worth = (o) => o.price / rate - o.fee - MINER_COST / MINED;
  const paying = orders.filter((o) => worth(o) > 0);
  const bought = sum(paying, (o) => o.amount);
  if (!bought) return { orders, rate, gain: 0, mine: false };
  const used = found && found.mine ? found.dug / current.ticks : 0; // units per tick
  const perTick = Math.max(0, Math.min(MINED / CREEP_LIFE_TIME, bought / CHECK_TICKS) - used);
  const units = Math.min(perTick * SALE.payback, Math.max(0, current.left - used * SALE.payback));
  const lasting = (o) => Math.max(0, worth(usual ? { ...o, price: Math.min(o.price, usual) } : o));
  return { orders, rate, gain: round(((units / SALE.payback) * sum(paying, (o) => o.amount * lasting(o))) / bought), mine: true };
}

// The sale with the gain of the better of two: the mineral all sold for itself, or the boost with what its lot leaves.
// The boost's gain counts only if it will be collected: it pays for a lab by itself, or one stands. `usual` lowers the
// sale's part only (saleOf).
function worthOf(current, found, lab, usual) {
  const alone = saleOf(current, null, usual);
  if (!found || !saleOf(current, null).gain || (found.gained < MIN_GAIN && !lab)) return alone;
  return { ...alone, gain: Math.max(alone.gain, round(found.gained + saleOf(current, found, usual).gain)) };
}

// Starts a check of this room's market, always for this room: other orders may be out of its terminal's reach.
function begin(room, known) {
  const { deposit, mineralType, left } = depositOf(room);
  const reads = [[ORDER_BUY, RESOURCE_ENERGY], ...(deposit ? [[ORDER_BUY, deposit.mineralType]] : []), ...Object.keys(FACTOR).map((compound) => [ORDER_SELL, compound])];
  check = {
    home: room.name, time: Game.time - 1, reads, income: known.income, spare: spareOf(room), ticks: lasts(room), far: new Map(), rate: 0,
    amount: deposit ? Math.min(MINED, deposit.mineralAmount) : 0, energy: [], mineral: [], sale: [], offers: {}, mineralType, left, quotes: {},
  };
}

// Reads the next resource of this room's check, and decides after the last one. A check that wasn't continued in the tick
// before is dead.
/** @param {Room} room */
function step(room, known) {
  const current = check;
  if (!reading(room.name) || current.time !== Game.time - 1 || readAt === Game.time) return;
  check = null;
  readAt = Game.time;
  const [type, resourceType] = current.reads.shift();
  const orders = ordersOf(type, resourceType, current.home);
  if (type === ORDER_BUY) note(current, resourceType, orders); // before rank(), which sorts
  rank(current, type, resourceType, orders);
  current.time = Game.time;
  if (current.reads.length) check = current;
  else {
    const found = choose(current);
    // Credits that are earned already pay for the compound, but never for a building: that sum counts its full price.
    const free = freeCredits(room.name);
    settle(room, known, found, free > 0 ? choose(current, free) : found, free);
    // Only a terminal that is still to be built is decided by the price that lasts.
    if (SALE.on) settleSale(room, known, worthOf(current, found, labStands(room), terminalOf(room) ? null : known.usual));
    publish(current, known, lotPrices(current.offers));
  }
}

// The look going on: the buy lists of a home that gets no prices from a check. In the heap like `check`, but it may wait:
// a check goes first.
let looking = null;

// Whether this home is one to look for: ours, from LOOK_LEVEL on, and no check reads its market.
/** @param {Room | undefined} room */
function unchecked(room) {
  if (!room || !room.controller || !room.controller.my || room.controller.level < LOOK_LEVEL) return false;
  return room.controller.level < FROM_LEVEL || (record(room.name) || {}).income === undefined;
}

// Begins a look for the first home that is due. Its clock is its own, and holds nothing run() reads.
function beginLook() {
  for (const name in Game.rooms) {
    const room = Game.rooms[name];
    if (!unchecked(room) || Game.time < (record(name) || {}).look) continue;
    Memory.market = Memory.market || {};
    const known = (Memory.market[name] = Memory.market[name] || {});
    known.look = Game.time + CHECK_TICKS; // first, so that a look that throws isn't repeated every tick
    const { mineralType, left } = depositOf(room);
    const reads = [RESOURCE_ENERGY, ...(mineralType ? [mineralType] : [])];
    return { home: name, reads, mineralType, left, far: new Map(), quotes: {} };
  }
  return null;
}

// Reads one buy list, unless a check reads or goes on.
function readLook() {
  if (readAt === Game.time || (check && check.time >= Game.time - 1) || (Game.cpu && Game.cpu.bucket < LOW_BUCKET)) return;
  let current = looking;
  looking = null;
  if (!current || !unchecked(Game.rooms[current.home]) || !record(current.home)) current = beginLook();
  if (!current) return;
  readAt = Game.time;
  const resource = current.reads.shift();
  note(current, resource, ordersOf(ORDER_BUY, resource, current.home));
  if (current.reads.length) looking = current;
  else publish(current, record(current.home), {});
}

// The lowest price a CPU unlock and a pixel are offered at, in credits, for the owner: the colony never trades either. Null
// when nobody sells any. The same for every room, so one record each. One read every CHECK_TICKS, and not in a tick with
// another read.
/** @param {'unlock' | 'pixel'} name the record in Memory @param {MarketResourceConstant} resourceType */
function readOffer(name, resourceType) {
  if (Game.time < (Memory[name] ? Memory[name].next : 0) || readAt === Game.time) return;
  if ((check && check.time >= Game.time - 1) || (Game.cpu && Game.cpu.bucket < LOW_BUCKET)) return;
  const { price = null } = Memory[name] || {};
  Memory[name] = { next: Game.time + CHECK_TICKS, price }; // first, so that a read that throws isn't repeated every tick
  readAt = Game.time;
  const offers = Game.market.getAllOrders({ type: ORDER_SELL, resourceType }) || [];
  const prices = offers.filter((o) => o.amount > 0).map((o) => o.price);
  Memory[name].price = prices.length ? Math.min(...prices) : null;
}

// The last full day (UTC) of a resource's history, or null. The list may come in any order, and the server gives no list
// at all when it has none.
/** @param {ResourceConstant | null} resource */
function lastDay(resource) {
  if (!resource || !Game.market.getHistory) return null;
  const history = Game.market.getHistory(resource);
  if (!Array.isArray(history)) return null;
  const today = Math.floor(Date.now() / DAY_MS) * DAY_MS;
  let last = null;
  for (const entry of history) {
    if (!entry || !Number.isFinite(entry.avgPrice) || !Number.isFinite(entry.volume)) continue;
    const date = Date.parse(entry.date);
    if (date < today && (!last || date > last.date)) last = { date, price: round(entry.avgPrice), volume: entry.volume };
  }
  return last && { price: last.price, volume: last.volume };
}

// Once a tick, after every room's run(): the prices for a home without a check, and the usual price beside new ones.
// getHistory is only asked here, so that one that throws can't cost a check.
function look() {
  if (!Game.market || !Game.market.getAllOrders) return;
  readLook();
  for (const name in Game.rooms) {
    const known = record(name);
    if (!known || !known.undated) continue;
    delete known.undated; // first, so that a call that throws isn't repeated
    const { prices } = known;
    prices.day = { mineral: lastDay(prices.mineral), energy: lastDay(RESOURCE_ENERGY) };
    // Beside the prices, which begin without a day at every read.
    known.usual = prices.day.mineral ? prices.day.mineral.price : null;
  }
  // Last, so that one that throws costs no other price.
  if (Object.keys(Game.rooms).some((name) => (record(name) || {}).prices)) {
    readOffer('unlock', CPU_UNLOCK);
    readOffer('pixel', PIXEL);
  }
}

// What the check found goes into the record, with what stands and is being built now. `found` decides about buildings,
// `trade`, which may spend `free` credits, about deals for those that stand.
/** @param {Room} room */
function settle(room, known, found, trade = found, free = 0) {
  const site = industrySite(room);
  const lab = labStands(room);
  // Once terminal and lab stand they are paid for, and any gain is worth trading for.
  const standing = lab && Boolean(terminalOf(room));
  const builds = Boolean(found) && found.gained >= MIN_GAIN;
  known.yes = builds ? (known.yes || 0) + 1 : 0;
  known.build = builds ? Boolean(known.build) || known.yes >= CHECKS : Boolean(known.build) && (site || standing);
  // Trading has its own bar where energy is dear; what builds does not change.
  const deals = standing ? trade : found;
  const enough = builds || (Boolean(deals) && deals.gained >= MIN_GAIN) || !tight(room);
  const best = enough && (known.build || standing) ? deals : null;
  known.compound = best ? best.compound : null;
  known.mine = best ? best.mine : false;
  known.need = best ? best.need : 0;
  known.energy = best ? best.energy : 0;
  known.sell = best ? best.sell : [];
  known.buy = best ? best.buy : [];
  if (known.sale) known.sale.claim = best && best === trade ? Math.min(free, best.need) : 0;
}

// Whether extractor and terminal pay: the boost's gain and the sale's together, against what is missing of the two. The
// lab isn't in it: it follows only when the boost alone pays (settle).
/** @param {Room} room */
function settleSale(room, known, sale) {
  const before = known.sale || {};
  const missingCost = (terminalOf(room) ? 0 : CONSTRUCTION_COST[STRUCTURE_TERMINAL]) + (extractorStands(room) ? 0 : CONSTRUCTION_COST[STRUCTURE_EXTRACTOR]);
  const pays = sale.gain > 0 && sale.gain >= missingCost / SALE.payback;
  const yes = pays ? (before.yes || 0) + 1 : 0;
  // What is begun is finished, as for a boost. Nothing is begun while it has to wait; the checks that pay count on.
  const build = pays
    ? (Boolean(before.build) || (yes >= CHECKS && mayBuild(room))) && (industrySite(room) || !waits(room))
    : Boolean(before.build) && (industrySite(room) || !missingCost);
  known.sale = { ...sale, yes, build, saved: before.saved || 0, claim: before.claim || 0 };
}

/** @param {Room} room */
const extractorStands = (room) => room.find(FIND_MY_STRUCTURES).some((s) => s.structureType === STRUCTURE_EXTRACTOR);

/** @param {string} except */
const otherHomes = (except) => Object.values(Game.rooms || {}).filter((r) => r.name !== except && r.controller && r.controller.my);

// Whether something may be built here for a sale: not while enough other homes of ours have a terminal, or build one. Of two
// that decided at once, the first by name goes on.
/** @param {Room} room */
function mayBuild(room) {
  if (terminalOf(room)) return true;
  const isTerminal = (s) => s.structureType === STRUCTURE_TERMINAL;
  const building = (name) => Boolean(((record(name) || {}).sale || {}).build);
  const others = otherHomes(room.name).filter((r) => {
    if (terminalOf(r) || r.find(FIND_MY_CONSTRUCTION_SITES).some(isTerminal)) return true;
    return r.controller.level >= SALE_LEVEL && building(r.name) && (r.name < room.name || !building(room.name));
  });
  return others.length < SALE.homes;
}

// Whether a sale's buildings have to wait: they cost what a new room needs to grow, so not while one more room may be
// claimed or a home is young (#396). A home with a terminal trades as it did.
/** @param {Room} room */
function waits(room) {
  if (terminalOf(room)) return false;
  const homes = [room, ...otherHomes(room.name)];
  return remote.mayClaim(homes.length) || homes.some((home) => home.controller.level < GROWN_HOME);
}

/** @param {Room} room */
const industrySite = (room) =>
  room.find(FIND_MY_CONSTRUCTION_SITES).some((s) => s.structureType === STRUCTURE_EXTRACTOR || s.structureType === STRUCTURE_TERMINAL || s.structureType === STRUCTURE_LAB);

/** @param {Room} room */
const labStands = (room) => room.find(FIND_MY_STRUCTURES).some((s) => s.structureType === STRUCTURE_LAB);

// The median of the last windows, so that neither a poor nor a rich one decides alone. Of two, the higher.
/** @param {number[]} incomes */
const typical = (incomes) => [...incomes].sort((a, b) => a - b)[Math.floor(incomes.length / 2)];

// The income is the energy the upgraders use from one check to the next, after the event log: a boost adds progress, not
// energy. Builders take from the upgraders, so a window with a site of the boost doesn't count.
/** @param {Room} room */
function count(room, from) {
  for (const { event, data } of room.getEventLog()) if (event === EVENT_UPGRADE_CONTROLLER) from.used += /** @type {any} */ (data).energySpent;
}

/** @param {Room} room @param {boolean} spoiled */
function measure(room, known, spoiled) {
  const { from } = known;
  if (from && Game.time > from.time) {
    // A record of an older version has only `income`.
    const before = known.incomes || (known.income === undefined ? [] : [known.income]);
    known.incomes = [...before, from.used / (Game.time - from.time)].slice(-WINDOWS);
    known.income = typical(known.incomes);
  }
  if (spoiled) delete known.from;
  else known.from = { time: Game.time, used: 0 };
}

// Energy a hauler took to the terminal that the upgraders would have used.
/** @param {Room} room @param {number} amount */
function missed(room, amount) {
  const { from } = record(room.name);
  if (from) from.used += amount;
}

// The credits belong to the account, so the reserve is one over all homes: what sales of our mineral have set aside, up to
// the limit at today's price of energy.
function reserve() {
  if (!SALE.on) return { saved: 0, limit: 0 };
  let saved = 0;
  let limit = 0;
  for (const known of Object.values(Memory.market || {})) {
    if (!known || !known.sale) continue;
    saved += known.sale.saved || 0;
    limit = Math.max(limit, SALE.reserve * (known.sale.rate || 0));
  }
  return { saved: Math.min(saved, limit), limit };
}

// Free credits that the boosts of other homes count on.
/** @param {string} home */
function claimed(home) {
  if (!SALE.on) return 0;
  return sum(otherHomes(home), ({ name }) => ((record(name) || {}).sale || {}).claim || 0);
}

// Credits this home may spend on a compound.
/** @param {string} home */
const spendable = (home) => Math.max(0, Game.market.credits - reserve().saved - claimed(home));

// Credits a check may count as earned: only once sales have filled the reserve. Before that they are what the boost got
// for energy it sold, which its lot pays for.
/** @param {string} home */
function freeCredits(home) {
  const { saved, limit } = reserve();
  return limit > 0 && saved >= limit ? spendable(home) : 0;
}

/** @param {Room} room */
function run(room) {
  if (room.controller.level < FROM_LEVEL || !Game.market || !Game.market.getAllOrders) return;
  Memory.market = Memory.market || {};
  const known = (Memory.market[room.name] = Memory.market[room.name] || {});
  const site = industrySite(room);
  // Looked at every tick: a site can open and close between two checks. A `from` without `used` is of an older version.
  if (site || (known.from && known.from.used === undefined)) delete known.from;
  if (known.from) count(room, known.from);
  // Another room's check goes first, as long as it goes on.
  const busy = readAt === Game.time || (check && check.home !== room.name && check.time >= Game.time - 1);
  const low = Game.cpu && Game.cpu.bucket < LOW_BUCKET;
  if (!(Game.time < known.next) && !busy && !low) {
    known.next = Game.time + CHECK_TICKS; // first, so that a check that throws isn't repeated every tick
    measure(room, known, site);
    // Without an income nothing can gain.
    if (known.income === undefined) settle(room, known, null);
    else begin(room, known);
  }
  step(room, known);
  trade(room, known);
}

/** @param {Room} room */
function terminalOf(room) {
  return /** @type {StructureTerminal | undefined} */ (room.find(FIND_MY_STRUCTURES).find((s) => s.structureType === STRUCTURE_TERMINAL));
}

// How much of the compound to buy: up to a lot, counting what waits in the lab.
function missing(room, terminal, compound) {
  const lab = /** @type {StructureLab | undefined} */ (room.find(FIND_MY_STRUCTURES).find((s) => s.structureType === STRUCTURE_LAB));
  return LOT - (terminal.store[compound] || 0) - ((lab && lab.store[compound]) || 0);
}

// Credits still short for what is missing.
/** @param {string} home */
const short = (home, known, wanted) => Math.max(0, (known.need * wanted) / LOT - spendable(home));

// Whether the terminal holds enough of our mineral to sell it to somebody.
const mineralToSell = (known, terminal) => (known.sell || []).some((o) => o.resource !== RESOURCE_ENERGY && terminal.store[o.resource] >= Math.min(LEAST_DEAL, o.amount));

// One deal at a time: the terminal cools down after each. The boost goes first, then the sale of our mineral.
/** @param {Room} room */
function trade(room, known) {
  const sale = SALE.on && known.sale;
  if (!known.compound && !(sale && sale.orders.length)) return;
  const terminal = terminalOf(room);
  if (!terminal || terminal.cooldown > 0) return;
  if (known.compound && tradeBoost(room, known, terminal)) return;
  if (sale) sell(room, known, terminal);
}

// It buys once the credits pay for a batch, so that the first upgraders don't wait for a whole lot, and sells until then.
// True when the terminal's energy is spoken for.
/** @param {Room} room @param {StructureTerminal} terminal */
function tradeBoost(room, known, terminal) {
  const wanted = missing(room, terminal, known.compound);
  if (wanted < LEAST_DEAL) return false;
  if (short(room.name, known, Math.min(BATCH, wanted)) === 0) {
    // Without a deal it waits for energy: sold now, it would be missing for the way of the compound.
    (known.buy || []).some((o) => deal(room, terminal, known.buy, o, Math.min(wanted, Math.floor(spendable(room.name) / o.price))));
    return (known.buy || []).length > 0;
  }
  const credits = short(room.name, known, wanted);
  // No more energy than the missing credits take. Our mineral goes on to sell() when the boost doesn't need it.
  const forSale = (o) => (o.resource === RESOURCE_ENERGY ? Math.ceil(credits / o.price) : terminal.store[o.resource] || 0);
  return (known.sell || []).some((o) => deal(room, terminal, known.sell, o, forSale(o)));
}

// The best order for the mineral in the terminal that pays enough now: the day's price can be newer than the check.
/** @param {StructureTerminal} terminal */
const buyerFor = (known, terminal) =>
  known.sale.orders.find((o) => (terminal.store[o.resource] || 0) >= LEAST_DEAL && o.price > known.sale.rate * o.fee && !tooLow(o.price, known.usual));

// Units of the mineral for this order in one deal.
/** @param {StructureTerminal} terminal */
const portion = (terminal, o) => Math.min(SALE.most, terminal.store[o.resource] || 0, o.amount);

/** @param {Room} room @param {StructureTerminal} terminal */
function sell(room, known, terminal) {
  const order = buyerFor(known, terminal);
  if (order) deal(room, terminal, known.sale.orders, order, portion(terminal, order));
}

// A deal that was made, in the books: the boost and the sale may both list the order, and the credits of a sale fill the
// reserve first.
function book(known, list, order, amount) {
  const { sale } = known;
  if (order.resource !== RESOURCE_ENERGY && (known.sell === list || (sale && sale.orders === list))) {
    known.sold = (known.sold || 0) + amount;
    for (const other of [known.sell || [], sale ? sale.orders : []]) {
      const twin = other !== list && other.find((o) => o.id === order.id);
      if (twin && (twin.amount -= amount) <= 0) other.splice(other.indexOf(twin), 1);
    }
    if (SALE.on && sale && sale.orders === list) {
      const { saved, limit } = reserve();
      sale.saved = (sale.saved || 0) + Math.min(amount * order.price, Math.max(0, limit - saved));
    }
  }
  if (known.buy === list && sale) sale.claim = Math.max(0, (sale.claim || 0) - amount * order.price);
}

// Makes one deal over as much as the terminal's energy pays for. An order that fails is dropped until the next check,
// whatever the reason: ERR_NO_PATH when the rooms lost their connection, ERR_INVALID_ARGS when somebody took it.
// True when this tick's deal is done.
function deal(room, terminal, list, order, most) {
  const energy = terminal.store[RESOURCE_ENERGY] || 0;
  const own = order.resource === RESOURCE_ENERGY ? 1 : 0;
  const costs = (n) => own * n + Game.market.calcTransactionCost(n, room.name, order.room);
  let amount = Math.min(order.amount, most);
  if (costs(amount) > energy) amount = Math.floor((amount * energy) / costs(amount));
  while (amount > 0 && costs(amount) > energy) amount--;
  if (!(amount >= Math.min(LEAST_DEAL, order.amount))) return false;
  const result = Game.market.deal(order.id, amount, room.name);
  if (result === OK) {
    order.amount -= amount;
    book(record(room.name), list, order, amount);
  }
  if (result !== OK || order.amount <= 0) list.splice(list.indexOf(order), 1);
  return true;
}

// Energy the terminal should hold now: only for a deal or a sale that waits for it, never more than ENERGY_CAP.
/** @param {Room} room @param {StructureTerminal} terminal */
function energyWanted(room, terminal) {
  const known = record(room.name);
  if (!known || !Game.market) return 0;
  return (known.compound && energyForBoost(room, known, terminal)) || energyForSale(room, known, terminal);
}

// The fee of one deal over the mineral that lies there now.
/** @param {Room} room @param {StructureTerminal} terminal */
function energyForSale(room, known, terminal) {
  if (!SALE.on || !known.sale) return 0;
  const order = buyerFor(known, terminal);
  return order ? Math.min(ENERGY_CAP, fee({ amount: portion(terminal, order), room: order.room }, room.name)) : 0;
}

/** @param {Room} room @param {StructureTerminal} terminal */
function energyForBoost(room, known, terminal) {
  const wanted = missing(room, terminal, known.compound);
  if (wanted < LEAST_DEAL) return 0;
  const fees = (list) => sum(list, (o) => fee(o, room.name));
  const transfer = fees(known.buy || []);
  const credits = short(room.name, known, wanted);
  if (!credits) return Math.min(ENERGY_CAP, transfer);
  if (mineralToSell(known, terminal)) return Math.min(ENERGY_CAP, transfer + fees(known.sell.filter((o) => o.resource !== RESOURCE_ENERGY)));
  const buyer = (known.sell || []).find((o) => o.resource === RESOURCE_ENERGY);
  if (!buyer) return Math.min(ENERGY_CAP, transfer); // the mineral pays for all of it, a batch at a time
  const amount = Math.ceil(credits / buyer.price);
  return Math.min(ENERGY_CAP, amount + fee({ amount, room: buyer.room }, room.name) + transfer);
}

// The terminal's energy comes out of the upgraders' income, so it gets no more than the check counted with: what a lot
// costs, spread over the ticks it lasts. A load is followed by a rest as long as that load is worth.
/** @param {Room} room */
const mayBring = (room) => record(room.name).energy === 0 || !(Game.time < record(room.name).rest);
/** @param {Room} room @param {number} amount */
function brought(room, amount) {
  const known = record(room.name);
  // The fee of a sale has no lot to be spread over: it is only wanted once the mineral lies there.
  if (known.energy !== 0) known.rest = Game.time + Math.ceil((amount * lasts(room)) / known.energy);
}

/** @param {string} room */
const builds = (room) => Boolean(record(room) && record(room).build);
/** @param {string} room */
const mines = (room) => builds(room) && Boolean(record(room).mine);

// Whether extractor and terminal are to be built, or stand, for the sale of our mineral.
/** @param {Room} room */
function sells(room) {
  const { sale } = record(room.name) || {};
  return SALE.on && Boolean(sale && sale.build) && mayBuild(room);
}

// Whether our mineral is worth digging now, for a boost or for its own price.
/** @param {string} room */
function digs(room) {
  const known = record(room);
  return Boolean(known) && (Boolean(known.mine) || (SALE.on && Boolean(known.sale && known.sale.mine)));
}

// Whether the terminal of this room could trade with everybody the decision counts on.
/** @param {string} room */
function connected(room) {
  if (!Game.map.hasTerminalConnection) return true;
  const { sell = [], buy = [] } = record(room) || {};
  return [...sell, ...buy].every((o) => Game.map.hasTerminalConnection(room, o.room));
}

module.exports = { SALE, CHECK_TICKS, ENERGY_CAP, LOT, run, look, reading, missed, record, terminalOf, energyWanted, mayBring, brought, builds, mines, sells, digs, connected };
