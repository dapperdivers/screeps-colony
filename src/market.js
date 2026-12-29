// Whether a boost for the upgraders is worth its price, and the deals that pay for it. The market can be read without a
// terminal, so the colony decides before it builds one. Memory.market[room] holds the decision:
// next: tick of the next check. yes: checks in a row that paid. build: the planner may place extractor, terminal and lab.
// compound: what to buy, or null. mine: whether our mineral pays for it. need, energy: credits and energy one lot costs.
// sell, buy: the orders. rest: tick from which the terminal may get more energy. income: energy per tick that reaches the
// controller without a boost. from: where the measurement of it began, { time, level, progress }.

const CHECK_TICKS = 1000; // getAllOrders is expensive
const FROM_LEVEL = 5; // one level before a terminal can be built
const CHECKS = 3; // that pay, in a row, before anything is built
// How much more a boosted upgrader of 7 WORK adds to the controller: the engine rounds its effect down.
const FACTOR = { GH: 10 / 7, GH2O: 12 / 7, XGH2O: 2 };
// Energy per tick that a boost must gain before anything is built for it: the buildings cost about 196,000 energy, and
// this pays them back within 45,000 ticks, half of level 6.
const MIN_GAIN = 4.4;
const LOT = 1300; // what one crew of upgraders needs in LOT_TICKS, and the reserve we keep
const LOT_TICKS = 1500;
const MINED = 800; // mineral that one creep (role.mineral.js) brings in its life
const MINER_COST = 800; // energy for that creep
const ENERGY_CAP = 10000; // energy the terminal holds at most
const LEAST_DEAL = 100; // units
const BATCH = 300; // units of the compound worth buying at once: more than one upgrader takes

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
const perUnit = (o, home) => Game.market.calcTransactionCost(1000, home, o.roomName) / 1000;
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

// What a lot of a compound costs in energy, with the cheapest way to get the credits for it. Null if the orders don't
// hold that much.
function price(offers, { mineral, energy, rate, amount, home }) {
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
  const alone = sellEnergy(energy, need, home);
  if (alone) ways.push({ mine: false, ...alone });
  let dug = amount;
  const ours = walk(mineral, (o) => {
    const part = Math.min(dug, held(o));
    dug -= part;
    return part;
  });
  if (ours.length) {
    const rest = sellEnergy(energy, need - sum(ours, (o) => o.amount * o.price), home);
    if (rest) ways.push({ mine: true, sell: [...ours, ...rest.sell], energy: MINER_COST + sum(ours, (o) => fee(o, home)) + rest.energy });
  }
  if (!ways.length) return null;
  const [best] = ways.sort((a, b) => a.energy - b.energy);
  return { ...best, buy, need, rate, energy: best.energy + transfer };
}

// Reads the market once per resource, always for this room: other orders may be out of its terminal's reach.
// Returns the compound that gains the most energy per tick for the controller, or null if none gains any. `income` is the
// energy that reaches it now. The compound is paid from that income, and boosted upgraders get no more energy than before,
// so a lot that costs `c` per tick leaves (income - c) * factor.
/** @param {Room} room @param {number | undefined} income */
function decide(room, income) {
  const home = room.name;
  const orders = (type, resourceType) => (Game.market.getAllOrders(/** @type {OrderFilter} */ ({ type, resourceType }), home) || []).filter((o) => held(o) > 0 && o.price > 0);
  const [deposit] = room.find(FIND_MINERALS);
  // Each unit of energy sold costs the transfer on top.
  const gain = (o) => o.price / (1 + perUnit(o, home));
  const energy = orders(ORDER_BUY, RESOURCE_ENERGY).sort((a, b) => gain(b) - gain(a));
  const rate = energy.length ? gain(energy[0]) : 0; // credits for one energy, to weigh a transfer against a price
  const mineral = deposit
    ? orders(ORDER_BUY, deposit.mineralType).filter((o) => o.price > rate * perUnit(o, home)).sort((a, b) => b.price - rate * perUnit(b, home) - (a.price - rate * perUnit(a, home)))
    : [];
  const amount = deposit ? Math.min(MINED, deposit.mineralAmount) : 0;
  let best = null;
  for (const [compound, factor] of Object.entries(FACTOR)) {
    const cost = (o) => o.price + rate * perUnit(o, home);
    const offers = orders(ORDER_SELL, compound).sort((a, b) => cost(a) - cost(b));
    const lot = price(offers, { mineral, energy, rate, amount, home });
    if (!lot) continue;
    const gained = (income - lot.energy / LOT_TICKS) * factor - income;
    if (gained > 0 && (!best || gained > best.gained)) best = { compound, gained, ...lot };
  }
  return best;
}

/** @param {Room} room */
const industrySite = (room) =>
  room.find(FIND_MY_CONSTRUCTION_SITES).some((s) => s.structureType === STRUCTURE_EXTRACTOR || s.structureType === STRUCTURE_TERMINAL || s.structureType === STRUCTURE_LAB);

/** @param {Room} room */
const labStands = (room) => room.find(FIND_MY_STRUCTURES).some((s) => s.structureType === STRUCTURE_LAB);

// The income is the controller's progress from one check to the next. A window in which a boost or its building took
// part doesn't count: boosted progress isn't energy, and builders take from the upgraders. Nor does one across a
// level-up, or at level 8, which has no progress. The last value stays then.
/** @param {Room} room @param {boolean} spoiled */
function measure(room, known, spoiled) {
  const { level, progress } = room.controller;
  const { from } = known;
  if (from && from.level === level && progress >= from.progress) known.income = (progress - from.progress) / (Game.time - from.time);
  if (spoiled) delete known.from;
  else known.from = { time: Game.time, level, progress };
}

/** @param {Room} room */
function run(room) {
  if (room.controller.level < FROM_LEVEL || !Game.market || !Game.market.getAllOrders) return;
  Memory.market = Memory.market || {};
  const known = (Memory.market[room.name] = Memory.market[room.name] || {});
  const site = industrySite(room);
  const lab = labStands(room);
  // Looked at every tick: a site can open and close between two checks.
  if (site || lab) delete known.from;
  if (!(Game.time < known.next)) {
    known.next = Game.time + CHECK_TICKS; // first, so that a check that throws isn't repeated every tick
    measure(room, known, site || lab);
    const found = decide(room, known.income);
    // Once terminal and lab stand they are paid for, and any gain is worth trading for.
    const standing = lab && Boolean(terminalOf(room));
    const builds = Boolean(found) && found.gained >= MIN_GAIN;
    known.yes = builds ? (known.yes || 0) + 1 : 0;
    known.build = builds ? Boolean(known.build) || known.yes >= CHECKS : Boolean(known.build) && (site || standing);
    const best = known.build || standing ? found : null;
    known.compound = best ? best.compound : null;
    known.mine = best ? best.mine : false;
    known.need = best ? best.need : 0;
    known.energy = best ? best.energy : 0;
    known.sell = best ? best.sell : [];
    known.buy = best ? best.buy : [];
  }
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
const short = (known, wanted) => Math.max(0, (known.need * wanted) / LOT - Game.market.credits);

// Whether the terminal holds enough of our mineral to sell it to somebody.
const mineralToSell = (known, terminal) => (known.sell || []).some((o) => o.resource !== RESOURCE_ENERGY && terminal.store[o.resource] >= Math.min(LEAST_DEAL, o.amount));

// One deal at a time: the terminal cools down after each. It buys once the credits pay for a batch, so that the first
// upgraders don't wait for a whole lot, and sells until then.
/** @param {Room} room */
function trade(room, known) {
  if (!known.compound) return;
  const terminal = terminalOf(room);
  if (!terminal || terminal.cooldown > 0) return;
  const wanted = missing(room, terminal, known.compound);
  if (wanted < LEAST_DEAL) return;
  if (short(known, Math.min(BATCH, wanted)) === 0) {
    // Without a deal it waits for energy: sold now, it would be missing for the way of the compound.
    (known.buy || []).some((o) => deal(room, terminal, known.buy, o, Math.min(wanted, Math.floor(Game.market.credits / o.price))));
    return;
  }
  const credits = short(known, wanted);
  // No more energy than the missing credits take. Our mineral is worth nothing else.
  const forSale = (o) => (o.resource === RESOURCE_ENERGY ? Math.ceil(credits / o.price) : terminal.store[o.resource] || 0);
  (known.sell || []).some((o) => deal(room, terminal, known.sell, o, forSale(o)));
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
  if (result === OK) order.amount -= amount;
  if (result !== OK || order.amount <= 0) list.splice(list.indexOf(order), 1);
  return true;
}

// Energy the terminal should hold now: only for a deal or a sale that waits for it, never more than ENERGY_CAP.
/** @param {Room} room @param {StructureTerminal} terminal */
function energyWanted(room, terminal) {
  const known = record(room.name);
  if (!known || !known.compound || !Game.market) return 0;
  const wanted = missing(room, terminal, known.compound);
  if (wanted < LEAST_DEAL) return 0;
  const fees = (list) => sum(list, (o) => fee(o, room.name));
  const transfer = fees(known.buy || []);
  const credits = short(known, wanted);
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
const mayBring = (room) => !(Game.time < record(room.name).rest);
/** @param {Room} room @param {number} amount */
function brought(room, amount) {
  const known = record(room.name);
  known.rest = Game.time + Math.ceil((amount * LOT_TICKS) / known.energy);
}

/** @param {string} room */
const builds = (room) => Boolean(record(room) && record(room).build);
/** @param {string} room */
const mines = (room) => builds(room) && Boolean(record(room).mine);

// Whether the terminal of this room could trade with everybody the decision counts on.
/** @param {string} room */
function connected(room) {
  if (!Game.map.hasTerminalConnection) return true;
  const { sell = [], buy = [] } = record(room) || {};
  return [...sell, ...buy].every((o) => Game.map.hasTerminalConnection(room, o.room));
}

module.exports = { CHECK_TICKS, ENERGY_CAP, LOT, run, record, terminalOf, energyWanted, mayBring, brought, builds, mines, connected };
