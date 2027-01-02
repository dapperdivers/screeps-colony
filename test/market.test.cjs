const test = require('node:test');
const assert = require('node:assert/strict');
require('./fakes.cjs');
Object.assign(globalThis, {
  CONSTRUCTION_COST: { extractor: 5000, terminal: 100000 },
  ORDER_BUY: 'buy', ORDER_SELL: 'sell', CPU_UNLOCK: 'cpuUnlock', PIXEL: 'pixel', EVENT_UPGRADE_CONTROLLER: 4, FIND_MINERALS: 'minerals',
  STRUCTURE_LAB: 'lab', STRUCTURE_TERMINAL: 'terminal', STRUCTURE_EXTRACTOR: 'extractor',
  CREEP_LIFE_TIME: 1500, CONTROLLER_MAX_UPGRADE_PER_TICK: 15, LAB_BOOST_MINERAL: 30, ENERGY_DECAY: 1000,
  ERR_NOT_OWNER: -1, ERR_NO_PATH: -2, ERR_NOT_ENOUGH_RESOURCES: -6, ERR_INVALID_TARGET: -7, ERR_FULL: -8, ERR_INVALID_ARGS: -10, ERR_TIRED: -11,
  GCL_NOVICE: 3,
});
const economy = require('economy');
const market = require('market');
const remote = require('remote');
// Whether the home's spawn is short of time: not unless a test says so.
let short = false;
remote.shortOfTime = () => short;
// Asked at level 8 only: nothing waits at the controller unless a test says so.
Object.assign(economy, { dropSpot: () => null, pilesBeside: () => [], controllerPile: () => 0 });

const HOME = 'W1N1';
let ids = 0;
const order = (type, resourceType, price, amount = 1e6, roomName = 'W2N1') => ({ id: `o${++ids}`, type, resourceType, price, amount, roomName });
// At these prices a lot of GH costs 13,000 credits, which are 13,000 energy: 10 per unit, 8.67 per tick.
const GOOD = () => [order('sell', 'GH', 10), order('buy', 'energy', 1)];

// The market keeps a check in its module, so time goes on from test to test.
let clock = 100;

// A room and a market. Every unit costs `fee` energy to move. `asked` and `deals` tell what was called.
function world(orders, { level = 6, income = 50, credits = 0, terminal = null, lab = terminal && {}, sites = [], deposit = 0, fee = 0, result = 0 } = {}) {
  const w = { asked: [], deals: [], orders, result };
  const structures = [terminal && { id: 't', structureType: 'terminal', cooldown: 0, store: terminal }, lab && { id: 'l', structureType: 'lab', store: lab }].filter(Boolean);
  w.room = {
    name: HOME, controller: { my: true, level },
    find: (what) => ({ structures, sites: sites.map((structureType) => ({ structureType })), minerals: [{ mineralType: 'U', mineralAmount: deposit }] })[what] || [],
  };
  w.terminal = structures[0];
  globalThis.Memory = income === null ? {} : { market: { [HOME]: { income } } };
  clock = Math.max(clock, (globalThis.Game || {}).time || 0) + 10000;
  const start = clock;
  globalThis.Game = {
    time: start, map: {},
    market: {
      credits,
      getAllOrders: (filter, room) => (w.asked.push([filter.type, filter.resourceType, room]), w.orders.filter((o) => o.type === filter.type && o.resourceType === filter.resourceType)),
      calcTransactionCost: (amount) => Math.ceil(amount * fee),
      deal: (id, amount, room) => (w.deals.push([id, amount, room]), w.result),
    },
  };
  w.start = start;
  w.room.getEventLog = () => [];
  w.known = () => Memory.market[HOME];
  // Plays the next check of the market, until it has decided. It jumps over the ticks between, so nothing is measured
  // and the income stays.
  w.check = (times = 1) => {
    for (let i = 0; i < times; i++) {
      Game.time = Math.max(Game.time + 1, (Memory.market && w.known().next) || 0);
      if (Memory.market) delete (w.known() || {}).from;
      market.run(w.room);
      while (market.reading(HOME)) {
        Game.time++;
        market.run(w.room);
      }
    }
    return w.known();
  };
  return w;
}

test('three checks in a row that pay build, two do not', () => {
  const w = world(GOOD());
  assert.deepEqual([w.check().build, w.check().build, w.check().build], [false, false, true]);
  assert.equal(w.known().compound, 'GH');
  assert.equal(market.builds(HOME), true);
});

test('a check that does not pay starts the count again, and stops the building unless a site is open', () => {
  const after = (sites) => {
    const w = world(GOOD(), { sites });
    w.check(3);
    w.orders = [];
    return w.check();
  };
  assert.deepEqual([after([]).build, after([]).yes, after([]).compound], [false, 0, null]);
  assert.equal(after(['terminal']).build, true);
  assert.equal(after(['extension']).build, false);
  const w = world(GOOD());
  w.check(2);
  const { orders } = w;
  w.orders = [];
  w.check();
  w.orders = orders;
  assert.equal(w.check(2).build, false);
});

// At 37.5 energy per tick, GH gains 16.07 - 1.24 per unit of its price.
const at = (price, { income = 37.5, compound = 'GH', fee = 0, ...options } = {}) => {
  const w = world([order('sell', compound, price), order('buy', 'energy', 1)], { income, fee, ...options });
  w.check();
  return w;
};

test('the buildings need a gain of 4.4 per tick, trading for those that stand any gain at all', () => {
  const standing = { terminal: { energy: 0 }, lab: {} };
  const marginal = (options) => [at(10, options).known().yes, at(10, options).known().compound];
  assert.deepEqual(marginal(), [0, null]);
  assert.deepEqual(marginal(standing), [0, 'GH']);
  assert.equal(at(8).known().yes, 1);
  assert.equal(at(8, { income: 25 }).known().yes, 0);
  assert.deepEqual([at(30, { compound: 'XGH2O' }).known().yes, at(30, { compound: 'XGH2O', ...standing }).known().compound], [0, null]);
  assert.deepEqual([at(9.4).known().yes, at(9.5).known().yes], [1, 0]);
  // Each unit of energy sold costs the transfer too.
  assert.equal(at(8, { fee: 0.3 }).known().yes, 0);
});

test('at level 7, short of time, only a gain of 4.4 is worth trading for, and what is built stays the same', (t) => {
  t.after(() => (short = false));
  const standing = { terminal: { energy: 0 }, lab: {} };
  const decide = (price, level, isShort) => {
    short = isShort;
    const { compound, yes, build } = at(price, { level, ...standing }).known();
    return { compound, yes, build };
  };
  assert.deepEqual(decide(10, 7, true), { compound: null, yes: 0, build: false });
  assert.deepEqual(decide(10, 7, false), { compound: 'GH', yes: 0, build: false });
  assert.equal(decide(10, 6, true).compound, 'GH');
  assert.equal(decide(10, 8, true).compound, 'GH');
  assert.deepEqual(decide(8, 7, true), decide(8, 7, false));
  assert.equal(decide(8, 7, true).compound, 'GH');
});

test('what is in the terminal and the lab is still used up once trading stops at level 7', (t) => {
  t.after(() => (short = false));
  short = true;
  const w = at(10, { level: 7, credits: 1e6, terminal: { energy: 5000, GH: 500 }, lab: { GH: 300 } });
  assert.equal(w.known().compound, null);
  assert.equal(w.deals.length, 0);
  assert.equal(market.energyWanted(w.room, w.terminal), 0);
  const creep = { name: 'h', memory: {}, room: w.room, store: { energy: 0 }, pos: { getRangeTo: () => 1 }, moveTo: () => {} };
  const taken = [];
  creep.withdraw = (from, type) => (taken.push(type), 0);
  Game.getObjectById = () => null;
  creep.pos.findClosestByPath = () => null;
  w.room.find = ((find) => (what) => (what === FIND_MY_CREEPS ? [creep] : find(what)))(w.room.find);
  assert.equal(require('boost').carry(creep), true);
  assert.deepEqual(taken, ['GH']);
});

test('at level 8 a lot lasts longer, and what the controller leaves pays for it first', (t) => {
  const gains = (level, piles, compoundPrice = 20) => {
    t.mock.method(economy, 'pilesBeside', () => piles.map((amount) => ({ amount })));
    t.mock.method(economy, 'controllerPile', () => piles.reduce((a, b) => a + b, 0));
    const standing = { terminal: { energy: 0 }, lab: {} };
    return at(compoundPrice, { compound: 'XGH2O', income: 15, level, ...standing }).known();
  };
  // 26,000 energy: 17.3 per tick below level 8, which is more than the income, and 6 at level 8, where 15 WORK use 450
  // of the 1,300 in 1,500 ticks. (15 - 6) * 2 is more than 15.
  assert.equal(gains(7, [9000]).compound, null);
  assert.equal(gains(8, []).compound, 'XGH2O');
  // At 30, 9 per tick don't pay out of the income. Of 5,000 that wait, 5 per tick rot and 1.15 are to spare.
  assert.equal(gains(8, [], 30).compound, null);
  assert.equal(gains(8, [5000], 30).compound, 'XGH2O');
  // The terminal's next load comes when this one is used up: 450 of 26,000 energy are 75 ticks.
  gains(8, []);
  Game.time = 100;
  market.brought({ name: HOME, controller: { level: 8 } }, 450);
  assert.equal(Memory.market[HOME].rest, 175);
});

test('a marginal check does not count towards the three', () => {
  const w = world([order('sell', 'GH', 8), order('buy', 'energy', 1)], { income: 37.5 });
  w.check(2);
  const good = w.orders;
  w.orders = [order('sell', 'GH', 10), good[1]];
  assert.deepEqual([w.check().yes, w.known().build], [0, false]);
  w.orders = good;
  assert.equal(w.check(2).build, false);
  assert.equal(w.check().build, true);
});

test('without an income nothing pays', () => {
  const known = at(1, { income: null, terminal: { energy: 0 }, lab: {} }).known();
  assert.deepEqual([known.yes, known.build, known.compound], [0, false, null]);
});

// A market that is checked every 1,000 ticks, in a room whose upgraders use `w.rate` energy per tick, with `boost` times
// the progress.
function measured(options = {}) {
  const w = world([], { income: null, ...options });
  w.rate = 0;
  w.boost = 1;
  w.room.getEventLog = () => [{ event: 1, data: { energySpent: 999 } }, { event: EVENT_UPGRADE_CONTROLLER, data: { amount: w.rate * w.boost, energySpent: w.rate } }];
  w.tick = () => {
    Game.time++;
    market.run(w.room);
  };
  // Plays to the next check. The last one's reads are part of the window, so the result is rounded.
  w.after = (rate) => {
    w.rate = rate;
    const { next } = w.known();
    while (Game.time < next || market.reading(HOME)) w.tick();
    return Math.round(w.known().incomes.at(-1) * 10) / 10;
  };
  market.run(w.room);
  return w;
}

test('the income is the energy the upgraders use from one check to the next, at every level', () => {
  const w = measured();
  assert.equal(w.known().income, undefined);
  assert.equal(w.after(37.5), 37.5);
  assert.equal(Math.round(w.after(20)), 20);
  w.room.controller.level = 8;
  assert.equal(Math.round(w.after(15)), 15);
});

test('with a lab standing the income follows what the upgraders use, and boosting alone does not raise it', () => {
  const w = measured({ terminal: { energy: 0 } });
  assert.equal(w.after(30), 30);
  w.boost = 2;
  assert.equal(w.after(30), 30);
  assert.equal(Math.round(w.after(12)), 12);
});

test('the income is not measured while a site of the boost is open, however briefly', () => {
  const w = measured();
  w.after(30);
  const { find } = w.room;
  let extra = [];
  w.room.find = (what) => [...find(what), ...(what === 'sites' ? extra : [])];
  const open = [{ structureType: 'terminal' }];
  extra = open;
  assert.deepEqual([w.after(60), w.after(60)].map(Math.round), [30, 30]);
  extra = [];
  assert.equal(Math.round(w.after(60)), 30); // the window began while it was there
  assert.equal(Math.round(w.after(30)), 30);
  // Open for one tick in the middle of a window.
  extra = open;
  w.tick();
  extra = [];
  assert.equal(Math.round(w.after(90)), 30);
});

test('a measurement of the old shape is dropped and begun again', () => {
  const w = measured();
  w.after(30);
  w.known().from = { time: Game.time - 500, level: 6, progress: 5000 };
  w.tick();
  assert.equal(w.known().from, undefined);
  assert.equal(w.after(50), 30);
  assert.equal(w.after(50), 50);
});

test('energy taken to the terminal counts as used by the upgraders', () => {
  const w = measured();
  w.after(30);
  market.missed(w.room, 5000);
  assert.equal(w.after(30), 35);
});

test('of several compounds the one that gains most is taken, not the cheapest', () => {
  const w = world([order('sell', 'GH', 5), order('sell', 'GH2O', 12), order('sell', 'XGH2O', 31), order('buy', 'energy', 1)]);
  assert.equal(w.check(3).compound, 'GH2O');
});

test('a small order at a great price does not decide about a whole lot', () => {
  assert.equal(world([order('sell', 'GH', 0.01, 5), order('buy', 'energy', 1)]).check().yes, 0);
  assert.equal(world([order('sell', 'GH', 0.01, 5), order('sell', 'GH', 30), order('buy', 'energy', 1)]).check().yes, 0);
  assert.equal(world([order('sell', 'GH', 1), order('buy', 'energy', 100, 5)]).check().yes, 0);
  // An order with nothing active, and one that only tells what remains.
  assert.equal(world([{ ...order('sell', 'GH', 10, 0), remainingAmount: 5000 }, order('buy', 'energy', 1)]).check().yes, 0);
  assert.equal(world([{ ...order('sell', 'GH', 10, undefined), amount: undefined, remainingAmount: 5000 }, order('buy', 'energy', 1)]).check().yes, 1);
});

test('our mineral pays when that is cheaper than energy, and only while some is left', () => {
  const orders = () => [...GOOD(), order('buy', 'U', 5)];
  const w = world(orders(), { deposit: 50000 });
  const known = w.check(3);
  // 1,500 units bring 7,500 of the 13,000 credits, the rest comes from energy.
  assert.equal(known.mine, true);
  assert.deepEqual(known.sell.map((o) => [o.resource, o.amount]), [['U', 1500], ['energy', 5500]]);
  assert.equal(world(orders(), { deposit: 0 }).check(3).mine, false);
  // For less than its creeps cost it stays in the ground.
  assert.equal(world([...GOOD(), order('buy', 'U', 0.5)], { deposit: 50000 }).check(3).mine, false);
});

test('the market is asked once per resource in 1,000 ticks, and always for our room', () => {
  const w = world(GOOD());
  for (; Game.time < w.start + 1000; Game.time++) market.run(w.room);
  assert.deepEqual(w.asked.map(([type, resource]) => `${type} ${resource}`).sort(), ['buy U', 'buy energy', 'sell GH', 'sell GH2O', 'sell XGH2O']);
  assert.ok(w.asked.every(([, , room]) => room === HOME));
  for (let i = 0; i < 5; i++, Game.time++) market.run(w.room);
  assert.equal(w.asked.length, 10);
});

test('a read that throws is not repeated before the next check, and the last decision stays', () => {
  for (const at of [1, 3]) {
    const w = world(GOOD());
    w.check(3);
    const decided = JSON.stringify([w.known().yes, w.known().build, w.known().compound, w.known().sell, w.known().buy]);
    const { getAllOrders } = Game.market;
    let calls = 0;
    Game.market.getAllOrders = (filter, room) => {
      if (++calls === at) throw new Error('no market');
      return getAllOrders(filter, room);
    };
    delete w.known().from;
    Game.time = w.known().next;
    let thrown = 0;
    for (let i = 0; i < 20; i++, Game.time++) {
      try {
        market.run(w.room);
      } catch {
        thrown++;
      }
    }
    assert.deepEqual([calls, thrown, market.reading(HOME)], [at, 1, false]);
    assert.equal(JSON.stringify([w.known().yes, w.known().build, w.known().compound, w.known().sell, w.known().buy]), decided);
    assert.equal(w.check().yes, 4);
    assert.equal(calls, at + 5);
  }
});

test('no check starts with a bucket below 5,000, and one that began goes on', () => {
  const w = world(GOOD());
  Game.cpu = { bucket: 4999 };
  for (let i = 0; i < 10; i++, Game.time++) market.run(w.room);
  assert.deepEqual([w.asked, w.known().next], [[], undefined]);
  Game.cpu.bucket = 5000;
  market.run(w.room);
  Game.cpu.bucket = 0;
  for (let i = 0; i < 4; i++) {
    Game.time++;
    market.run(w.room);
  }
  assert.deepEqual([w.asked.length, w.known().yes], [5, 1]);
  delete Game.cpu;
});

test('two rooms never read in the same tick, and both decide', () => {
  for (const order of [[0, 1], [1, 0]]) {
    const w = world(GOOD(), { deposit: 50000 });
    const other = { ...w.room, name: 'W3N3' };
    const rooms = order.map((i) => [w.room, other][i]);
    Memory.market.W3N3 = { income: 50 };
    for (let i = 0; i < 12; i++, Game.time++) {
      const before = w.asked.length;
      for (const room of rooms) market.run(room);
      assert.ok(w.asked.length - before <= 1, `tick ${i}`);
    }
    assert.deepEqual([w.asked.length, Memory.market[HOME].yes, Memory.market.W3N3.yes], [10, 1, 1]);
  }
});

test('a check of a room that is gone does not block the other one', () => {
  const w = world(GOOD());
  market.run(w.room);
  const other = { ...w.room, name: 'W3N3' };
  Memory.market.W3N3 = { income: 50 };
  for (let i = 0; i < 8; i++) {
    Game.time++;
    market.run(other);
  }
  assert.equal(Memory.market.W3N3.yes, 1);
});

// What main did before the reads were spread over several ticks: everything at once, every order kept.
function reference(orders, { income, deposit, home, cost }) {
  const LOT = 1300;
  const held = (o) => o.amount ?? o.remainingAmount ?? 0;
  const fee = (amount, o) => cost(amount, o.roomName);
  const per = (o) => cost(1000, o.roomName) / 1000;
  const of = (type, resource) => orders.filter((o) => o.type === type && o.resourceType === resource && held(o) > 0 && o.price > 0);
  const take = (list, want) => {
    const taken = [];
    for (const o of list) {
      const amount = Math.min(held(o), want(o));
      if (amount > 0) taken.push({ id: o.id, resource: o.resourceType, price: o.price, amount, room: o.roomName, o });
    }
    return taken;
  };
  const upTo = (list, total) => take(list, (o) => {
    const part = Math.min(total, held(o));
    total -= part;
    return part;
  });
  const total = (list, get) => list.reduce((n, t) => n + get(t), 0);
  const gain = (o) => o.price / (1 + per(o));
  const energy = of('buy', 'energy').sort((a, b) => gain(b) - gain(a));
  const rate = energy.length ? gain(energy[0]) : 0;
  const sell = (credits) => {
    let left = credits;
    const taken = take(energy, (o) => {
      const amount = Math.min(held(o), Math.ceil(Math.max(0, left) / o.price));
      left -= amount * o.price;
      return amount;
    });
    return left > 1e-6 ? null : { sell: taken, energy: total(taken, (t) => t.amount + fee(t.amount, t.o)) };
  };
  const mineral = deposit
    ? of('buy', 'U').filter((o) => o.price > rate * per(o)).sort((a, b) => b.price - rate * per(b) - (a.price - rate * per(a)))
    : [];
  let best = null;
  for (const [compound, factor] of [['GH', 10 / 7], ['GH2O', 12 / 7], ['XGH2O', 2]]) {
    const price = (o) => o.price + rate * per(o);
    const offers = of('sell', compound).sort((a, b) => price(a) - price(b));
    if (total(offers, held) < LOT) continue;
    const buy = upTo(offers, LOT);
    const need = total(buy, (t) => t.amount * t.price);
    const ways = [];
    const alone = sell(need);
    if (alone) ways.push({ mine: false, ...alone });
    const ours = upTo(mineral, Math.min(1500, deposit));
    const rest = ours.length && sell(need - total(ours, (t) => t.amount * t.price));
    if (rest) ways.push({ mine: true, sell: [...ours, ...rest.sell], energy: 1100 + total(ours, (t) => fee(t.amount, t.o)) + rest.energy });
    if (!ways.length) continue;
    const [way] = ways.sort((a, b) => a.energy - b.energy);
    const paid = way.energy + total(buy, (t) => fee(t.amount, t.o));
    const gained = (income - paid / 1500) * factor - income;
    if (gained > 0 && (!best || gained > best.gained)) best = { gained, compound, mine: way.mine, need, energy: paid, sell: way.sell, buy };
  }
  const plain = (list) => list.map(({ o, ...t }) => t);
  return best
    ? { compound: best.compound, mine: best.mine, need: best.need, energy: best.energy, sell: plain(best.sell), buy: plain(best.buy) }
    : { compound: null, mine: false, need: 0, energy: 0, sell: [], buy: [] };
}

// Numbers that are the same in every run.
function seeded(seed) {
  return () => (seed = (seed * 48271) % 2147483647) / 2147483647;
}

test('with mixed books the check picks the same compound and orders as one that keeps every order', () => {
  const random = seeded(187);
  const upTo = (n) => Math.floor(random() * n);
  let found = 0;
  let mined = 0;
  for (let book = 0; book < 400; book++) {
    const many = book % 2 ? 300 : 12;
    const scale = [5, 200, 2000, 20000][upTo(4)];
    const orders = [];
    for (const [type, resource, typical] of [['buy', 'energy', 1], ['buy', 'U', 4], ['sell', 'GH', 9], ['sell', 'GH2O', 16], ['sell', 'XGH2O', 28]]) {
      for (let i = upTo(many); i > 0; i--) orders.push(order(type, resource, typical * (0.3 + upTo(1400) / 1000), upTo(scale), `W${upTo(40)}N1`));
    }
    const deposit = book % 3 ? 1 + upTo(3000) : 0;
    const income = 10 + upTo(80);
    const w = world(orders, { deposit, income, terminal: { energy: 0 } });
    w.terminal.cooldown = 1;
    const cost = (amount, room) => Math.ceil(amount * (1 - Math.exp(-Number(room.slice(1, -2)) / 30)));
    Game.market.calcTransactionCost = (amount, from, to) => cost(amount, to);
    const { compound, mine, need, energy, sell, buy } = w.check();
    const expected = reference(orders, { income, deposit, home: HOME, cost });
    assert.deepEqual({ compound, mine, need, energy, sell, buy }, expected, `book ${book}`);
    if (compound) found++;
    if (mine) mined++;
  }
  assert.ok(found > 100 && mined > 30, `${found} ${mined}`);
});

test('the work of a check does not grow with the size of the book', () => {
  for (const n of [500, 5000]) {
    const orders = [];
    for (const [type, resource, price] of [['buy', 'energy', 1], ['buy', 'U', 4], ['sell', 'GH', 9], ['sell', 'GH2O', 18], ['sell', 'XGH2O', 30]]) {
      for (let j = 0; j < n; j++) orders.push(order(type, resource, price * (0.5 + ((j * 7919) % 1000) / 1000), 500, `W${j % 60}N1`));
    }
    const w = world(orders, { deposit: 50000, income: 37 });
    let calls = 0;
    Game.market.calcTransactionCost = (amount) => (calls++, Math.ceil(amount * 0.2));
    let most = 0;
    for (let i = 0; i < 5; i++, Game.time++) {
      const before = w.asked.length;
      market.run(w.room);
      most = Math.max(most, w.asked.length - before);
    }
    assert.deepEqual([w.asked.length, most, w.known().yes], [5, 1, 1]);
    // Energy for a whole income, a lot of each compound, and the mineral of one creep.
    const kept = Math.ceil((37 * 1500) / 500) + 3 * 3 + 2;
    assert.ok(calls <= 60 + 6 * kept, `${n}: ${calls}`);
  }
});

test('without a market, without orders or below level 5 nothing is decided', () => {
  const below = world(GOOD(), { level: 4, income: null });
  market.run(below.room);
  assert.deepEqual([below.asked, Memory.market], [[], undefined]);
  for (const missing of [undefined, {}]) {
    const w = world([], { income: null });
    Game.market = missing;
    market.run(w.room);
    assert.equal(Memory.market, undefined);
    assert.equal(market.builds(HOME), false);
  }
  for (const nothing of [[], undefined, null]) {
    const w = world([]);
    Game.market.getAllOrders = () => nothing;
    assert.equal(w.check(4).build, false);
  }
});

test('the terminal is connected only when every partner of the deals is', () => {
  const w = world([order('sell', 'GH', 10, 1e6, 'W9N9'), order('buy', 'energy', 1)]);
  w.check(3);
  assert.equal(market.connected(HOME), true); // the simulator has no such method
  const joined = new Set(['W2N1']);
  Game.map.hasTerminalConnection = (from, to) => from === HOME && joined.has(to);
  assert.equal(market.connected(HOME), false);
  joined.add('W9N9');
  assert.equal(market.connected(HOME), true);
});

test('without credits energy is sold first, then the compound is bought', () => {
  const w = world(GOOD(), { terminal: { energy: 10000 } });
  w.check();
  const [gh, energy] = w.orders;
  assert.deepEqual(w.deals, [[energy.id, 10000, HOME]]);
  Object.assign(Game.market, { credits: 13000 });
  Game.time++;
  market.run(w.room);
  assert.deepEqual(w.deals[1], [gh.id, 1300, HOME]);
});

test('a batch is bought as soon as the credits pay for it, and its way is not sold', () => {
  const first = (credits, energy) => {
    const w = world(GOOD(), { terminal: { energy }, credits, fee: 0.2 });
    w.check();
    return w.deals.map(([id, amount]) => [w.orders.find((o) => o.id === id).type === 'sell' ? 'bought' : 'sold', amount]);
  };
  assert.deepEqual(first(2999, 6000), [['sold', 4999]]);
  assert.deepEqual(first(3000, 6000), [['bought', 300]]);
  assert.deepEqual(first(3000, 15), []); // it waits for energy
});

test('our mineral is sold before energy', () => {
  const w = world([...GOOD(), order('buy', 'U', 5)], { terminal: { energy: 5000, U: 300 }, deposit: 50000, fee: 0.1 });
  w.check();
  assert.deepEqual(w.deals, [[w.orders[2].id, 300, HOME]]);
});

test('a deal is never larger than the energy of the terminal pays for', () => {
  const w = world(GOOD(), { terminal: { energy: 1000 }, fee: 0.25 });
  w.check();
  assert.deepEqual(w.deals.map(([, amount]) => amount), [800]);
  const poor = world(GOOD(), { terminal: { energy: 90 } });
  poor.check();
  assert.deepEqual(poor.deals, []);
});

test('nothing is traded with a full reserve, a cooling terminal, or once it stops paying', () => {
  const full = world(GOOD(), { terminal: { energy: 9000, GH: 800 }, lab: { GH: 500 }, credits: 1e6 });
  full.check();
  const cooling = world(GOOD(), { terminal: { energy: 9000 }, credits: 1e6 });
  cooling.terminal.cooldown = 5;
  cooling.check();
  const dear = world([order('sell', 'GH', 90), order('buy', 'energy', 1)], { terminal: { energy: 9000 }, credits: 1e6 });
  dear.check();
  assert.deepEqual([full.deals, cooling.deals, dear.deals], [[], [], []]);
});

test('every return code of deal() leaves the tick in one piece, and a refused order waits for the next check', () => {
  for (const code of [ERR_NOT_OWNER, ERR_NO_PATH, ERR_NOT_ENOUGH_RESOURCES, ERR_FULL, ERR_INVALID_ARGS, ERR_TIRED]) {
    const w = world(GOOD(), { terminal: { energy: 9000 }, credits: 13000, result: code });
    w.check();
    for (let i = 0; i < 5; i++) {
      Game.time++;
      market.run(w.room);
    }
    assert.equal(w.deals.length, 1, String(code));
    w.check();
    assert.equal(w.deals.length, 2, String(code));
  }
  // OK with half the credits: what is left of the order stays for the next deal.
  const w = world(GOOD(), { terminal: { energy: 9000 }, credits: 6500 });
  w.check();
  assert.deepEqual(w.deals.map(([, amount]) => amount), [650]);
  assert.equal(w.known().buy[0].amount, 650);
});

test('the terminal wants energy only for a deal or a sale, and never more than 10,000', () => {
  const wants = (options, orders = GOOD()) => {
    const w = world(orders, options);
    w.check();
    return market.energyWanted(w.room, w.terminal);
  };
  assert.equal(wants({ terminal: { energy: 0 } }), 10000); // credits are short: energy is for sale
  assert.equal(wants({ terminal: { energy: 0 }, credits: 13000, fee: 0.1 }), 130); // enough: the way of the compound
  assert.equal(wants({ terminal: { energy: 0 }, credits: 12000, fee: 0.1 }), 1230); // 1,000 to sell, its way and that of the compound
  assert.equal(wants({ terminal: { energy: 0, GH: 1300 } }), 0);
  assert.equal(wants({ terminal: { energy: 0 } }, []), 0);
  // Our mineral alone pays: the way of the compound still takes energy, before more of it is dug.
  assert.equal(wants({ terminal: { energy: 0 }, credits: 5000, deposit: 50000, fee: 0.1 }, [order('sell', 'GH', 10), order('buy', 'U', 20)]), 130);
  const w = world([], { terminal: { energy: 0 } });
  assert.equal(market.energyWanted(w.room, w.terminal), 0); // no record at all
});

test('one poor window does not stop the building, a lasting fall does', () => {
  // At 9.15, GH pays at 38 and not at 28.
  const run = (incomes) => {
    const w = measured();
    w.orders = [order('sell', 'GH', 9.15), order('buy', 'energy', 1)];
    for (const income of incomes) w.after(income);
    return w.known();
  };
  assert.equal(run([38, 38, 28, 38, 38]).build, true);
  assert.equal(run([38, 38, 28]).build, true); // the third check in a row that pays
  assert.equal(run([38, 38, 28, 38]).build, true);
  assert.equal(run([38, 28, 28, 28]).build, false);
});

test('a real fall of the income stops the buying within three windows', () => {
  const w = measured({ terminal: { energy: 0 } });
  w.orders = [order('sell', 'GH', 9.15), order('buy', 'energy', 1)];
  for (const income of [38, 38, 38]) w.after(income);
  assert.equal(w.known().compound, 'GH');
  for (const income of [10, 10]) w.after(income);
  assert.equal(w.known().compound, null);
});

test('a record of an older version has one income, and the next window joins it', () => {
  const w = measured();
  w.after(30);
  delete w.known().incomes;
  w.known().income = 38;
  w.after(28);
  assert.deepEqual([w.known().incomes.length, w.known().income], [2, 38]);
});

// Prices for Memory.stats (#272).

// One tick as main.js runs it: run() for every room, then look().
function play(rooms, ticks = 1) {
  Game.rooms = Object.fromEntries(rooms.map((room) => [room.name, room]));
  for (let i = 0; i < ticks; i++) {
    Game.time++;
    for (const room of rooms) market.run(room);
    market.look();
  }
}
const pricesOf = (name = HOME) => ((Memory.market || {})[name] || {}).prices;

test('a check keeps what buyers pay, also below the cost of the transfer, and the mean price of a lot', () => {
  const w = world([order('sell', 'GH', 10), order('sell', 'GH2O', 16, 1000), order('buy', 'energy', 1), order('buy', 'U', 0.1)], { deposit: 50000, fee: 0.3 });
  const known = w.check();
  assert.deepEqual(known.prices, {
    at: Game.time, mineral: 'U', left: 50000,
    sell: { price: 0.1, amount: 10000, fee: 0.3, perEnergy: 0.077 },
    energy: { price: 1, amount: 10000, fee: 0.3, perEnergy: 0.769 },
    day: { mineral: null, energy: null }, // not looked at: check() does not call look()
    offers: { GH: 10 },
  });
  assert.equal(known.mine, false);
});

test('nobody buying gives null, and a home without a deposit has no mineral to sell', () => {
  const w = world([order('sell', 'GH', 10)], { deposit: 50000 });
  const { sell, energy, offers } = w.check().prices;
  assert.deepEqual([sell, energy, offers], [null, null, { GH: 10 }]);
  const bare = world(GOOD());
  bare.room.find = ((find) => (what) => (what === FIND_MINERALS ? [] : find(what)))(bare.room.find);
  const prices = bare.check().prices;
  assert.deepEqual([prices.mineral, prices.left, prices.sell], [null, 0, null]);
});

test('one tiny order at a high price does not set the mean', () => {
  const w = world([order('buy', 'U', 100, 5), order('buy', 'U', 2, 20000), order('buy', 'energy', 1, 4000), order('buy', 'energy', 0.5, 3000)], { deposit: 1000 });
  const { sell, energy } = w.check().prices;
  assert.deepEqual([sell.price, sell.amount], [2.049, 10000]);
  assert.deepEqual([energy.price, energy.amount], [0.786, 7000]);
});

test('a home at level 4 gets prices every 1,000 ticks from the two buy lists, one at level 3 reads nothing', () => {
  const w = world([order('buy', 'energy', 1), order('buy', 'U', 3)], { level: 3, income: null, deposit: 700 });
  play([w.room], 5);
  assert.deepEqual([w.asked, Memory.market], [[], undefined]);
  w.room.controller.level = 4;
  play([w.room]);
  assert.equal(pricesOf(), undefined); // one resource in a tick
  play([w.room]);
  const asked = () => w.asked.filter(([, resource]) => !['cpuUnlock', 'pixel'].includes(resource));
  assert.deepEqual(asked(), [['buy', 'energy', HOME], ['buy', 'U', HOME]]);
  const first = Game.time;
  assert.deepEqual(pricesOf(), {
    at: first, mineral: 'U', left: 700,
    sell: { price: 3, amount: 10000, fee: 0, perEnergy: 3 },
    energy: { price: 1, amount: 10000, fee: 0, perEnergy: 1 },
    day: { mineral: null, energy: null }, offers: {},
  });
  assert.deepEqual(Object.keys(w.known()).sort(), ['look', 'prices', 'usual']);
  play([w.room], 998);
  assert.equal(asked().length, 2);
  play([w.room], 2);
  assert.equal(asked().length, 4);
});

test('a home without an income is looked at from level 5 too, and one that reaches it starts its check at once', () => {
  const w = world([order('buy', 'energy', 1)], { level: 4, income: null });
  play([w.room], 3);
  assert.equal(pricesOf().energy.price, 1);
  w.room.controller.level = 5;
  play([w.room]);
  assert.equal(w.known().next, Game.time + market.CHECK_TICKS);
  assert.ok(w.known().from);
});

test('no look with a bucket below 5,000, and a check that starts in between goes first', () => {
  const w = world(GOOD(), { level: 4, income: null, deposit: 700 });
  Game.cpu = { bucket: 4999 };
  play([w.room], 3);
  assert.equal(w.asked.length, 0);
  Game.cpu.bucket = 5000;
  play([w.room]);
  const grown = { ...w.room, name: 'W3N3', controller: { my: true, level: 6 } };
  Memory.market.W3N3 = { income: 50 };
  const reads = [];
  for (let i = 0; i < 6; i++) {
    const before = w.asked.length;
    play([w.room, grown]);
    assert.ok(w.asked.length - before <= 1, `tick ${i}`);
    reads.push(w.asked.at(-1)[2]);
  }
  delete Game.cpu;
  assert.deepEqual(reads, ['W3N3', 'W3N3', 'W3N3', 'W3N3', 'W3N3', HOME]);
  assert.equal(pricesOf().at, Game.time);
  assert.equal(Memory.market.W3N3.yes, 1);
});

test('a look of a home before one in the middle of a check changes nothing about that check', () => {
  const run = (young) => {
    const w = world(GOOD(), { deposit: 50000 });
    const low = { ...w.room, name: 'W3N3', controller: { my: true, level: 4 } };
    play([w.room]); // the check has begun
    for (let i = 0; i < 4; i++) play(young ? [low, w.room] : [w.room]);
    const { yes, compound, sell, buy, next } = w.known();
    return { done: !market.reading(HOME), yes, compound, amounts: [sell.length, buy.length], next: next - w.start };
  };
  assert.deepEqual(run(true), run(false));
  assert.equal(run(true).done, true);
});

test('a look that throws is not repeated before the next one', () => {
  const w = world(GOOD(), { level: 4, income: null, deposit: 700 });
  let calls = 0;
  Game.market.getAllOrders = () => {
    calls++;
    throw new Error('no market');
  };
  assert.throws(() => play([w.room]), /no market/);
  play([w.room], 20);
  assert.equal(calls, 1);
});

test('of two mineral orders of equal worth the check keeps the same one, in the same place', () => {
  const w = world([...GOOD(), order('buy', 'U', 5, 500), order('buy', 'U', 5, 500)], { deposit: 50000 });
  const [first, second] = w.orders.slice(2);
  assert.deepEqual(w.check(3).sell.map((o) => o.id).slice(0, 2), [first.id, second.id]);
});

const entry = (daysAgo, avgPrice, volume = 100) => ({ date: new Date(Date.now() - daysAgo * 86400000).toISOString().slice(0, 10), avgPrice, volume });

test('the usual price is that of the last full day, and nothing when there is no history', () => {
  const dayWith = (getHistory) => {
    const w = world(GOOD(), { level: 4, income: null, deposit: 700 });
    if (getHistory) Game.market.getHistory = getHistory;
    play([w.room], 2);
    return pricesOf().day;
  };
  const history = [entry(1, 2.00049, 30), entry(0, 9), entry(3, 7), entry(2, 'x')];
  assert.deepEqual(dayWith(() => history), { mineral: { price: 2, volume: 30 }, energy: { price: 2, volume: 30 } });
  for (const none of [undefined, () => ({}), () => [], () => undefined, () => [entry(0, 3)]]) assert.deepEqual(dayWith(none), { mineral: null, energy: null });
});

test('getHistory throwing leaves the decision of the check and its prices, without a day, and is not asked again', () => {
  const w = world(GOOD());
  let calls = 0;
  Game.market.getHistory = () => {
    calls++;
    throw new Error('no history');
  };
  Game.rooms = { [HOME]: w.room };
  let thrown = 0;
  for (let i = 0; i < 20; i++) {
    Game.time++;
    market.run(w.room);
    try {
      market.look();
    } catch {
      thrown++;
    }
  }
  assert.deepEqual([calls, thrown, w.known().yes], [1, 1, 1]);
  assert.deepEqual(pricesOf().day, { mineral: null, energy: null });
});

test('the lowest price of a CPU unlock is read once in 1,000 ticks, also after a read that throws, and none is bought', () => {
  const w = world([...GOOD(), order('sell', 'cpuUnlock', 900, 1), order('sell', 'cpuUnlock', 800, 2), order('sell', 'cpuUnlock', 1, 0)], { level: 4, income: null, deposit: 700 });
  const reads = () => w.asked.filter(([, resource]) => resource === 'cpuUnlock').length;
  play([w.room], 100);
  assert.deepEqual([Memory.unlock.price, reads(), w.deals], [800, 1, []]);
  w.orders = [];
  play([w.room], 1000);
  assert.deepEqual([Memory.unlock.price, reads()], [null, 2]);
  Memory.unlock.price = 700;
  const { getAllOrders } = Game.market;
  let thrown = 0;
  Game.market.getAllOrders = (filter, room) => {
    if (filter.resourceType === 'cpuUnlock') throw new Error(`no market ${++thrown}`);
    return getAllOrders(filter, room);
  };
  const { next } = Memory.unlock;
  Game.time = next - 1;
  assert.throws(() => play([w.room], 5), /no market 1/);
  play([w.room], 100);
  assert.deepEqual([thrown, Memory.unlock.price], [1, 700]);
});

test('the lowest price of a pixel is read once in 1,000 ticks beside that of an unlock, and none is made or sold', () => {
  const w = world([...GOOD(), order('sell', 'pixel', 90, 1), order('sell', 'pixel', 80, 2), order('sell', 'pixel', 1, 0)], { level: 4, income: null, deposit: 700 });
  const reads = () => w.asked.filter(([, resource]) => resource === 'pixel').length;
  play([w.room], 100);
  assert.deepEqual([Memory.pixel.price, Memory.unlock.price, reads(), w.deals], [80, null, 1, []]);
  w.orders = [];
  play([w.room], 1000);
  assert.deepEqual([Memory.pixel.price, reads()], [null, 2]);
});

// The sale of our mineral by itself (#283). Energy brings 1 credit, digging a unit costs 0.733 energy.
const { SALE } = market;
const buyer = (price, amount = 1e6, room = 'W2N1') => order('buy', 'U', price, amount, room);
const ENERGY = () => order('buy', 'energy', 1);
const mined = (options) => ({ deposit: 50000, income: 25, ...options });

test('a good price for our mineral builds extractor and terminal after three checks, without a boost; a poor one nothing', () => {
  const w = world([ENERGY(), buyer(5)], mined());
  assert.deepEqual([w.check().sale.build, w.check().sale.build, w.check().sale.build], [false, false, true]);
  assert.deepEqual([w.known().compound, w.known().build, market.builds(HOME), market.sells(w.room), market.digs(HOME)], [null, false, false, true, true]);
  const poor = world([ENERGY(), buyer(2)], mined());
  assert.deepEqual([poor.check(3).sale.build, market.sells(poor.room)], [false, false]);
  const none = world([ENERGY()], mined());
  assert.deepEqual([none.check(3).sale.build, market.digs(HOME)], [false, false]);
});

test('a small deposit, or few units wanted, are worth less than the price says', () => {
  const gain = (options, amount) => world([ENERGY(), buyer(5, amount)], mined(options)).check().sale.gain;
  assert.ok(gain() > 2 * gain({ deposit: 10000 }));
  assert.ok(gain() > 2 * gain({}, 300));
  assert.equal(gain({ deposit: 0 }), 0);
});

test('boost and sale are added, and no unit counts for both', () => {
  // 15,000 units at 3 are worth 0.76 per tick, and what the boost gains is under 4.4: together they pay.
  const gh = (price, minerals = [buyer(3)], options = {}) => {
    const w = world([ENERGY(), ...minerals, order('sell', 'GH', price)], mined({ deposit: 15000, income: 37.5, ...options }));
    w.check(3);
    return w.known();
  };
  const alone = world([ENERGY(), buyer(3)], mined({ deposit: 15000 })).check();
  assert.deepEqual([alone.sale.gain, alone.sale.yes], [0.756, 0]);
  // A boost below 4.4 gets no lab, so what it would gain is not counted.
  const uncollected = gh(12.5);
  assert.deepEqual([uncollected.sale.gain, uncollected.sale.build, uncollected.build], [0.756, false, false]);
  // With a lab standing it is collected. The lot sells all that a digger brings in its life for the compound, so nothing
  // of it is added a second time: the boost costs 12.5 * 1,300 - 1,500 * 3 + 1,100 energy in 1,500 ticks.
  const both = gh(12.5, [buyer(3)], { lab: {} });
  assert.deepEqual([both.sale.gain, both.sale.build], [Math.round(((37.5 - 12850 / 1500) * (10 / 7) - 37.5) * 1000) / 1000, true]);
  // A boost that gains next to nothing doesn't hide a sale that pays by itself.
  const poor = gh(15, [buyer(4)], { deposit: 50000 });
  assert.deepEqual([poor.sale.gain, poor.sale.build], [3.267, true]);
});

const stock = (U, energy = 1000) => ({ U, energy });

test('without a compound the mineral is sold, at most 2,000 units a deal, while the price covers the energy', () => {
  const w = world([ENERGY(), buyer(3)], mined({ terminal: stock(5000), lab: null }));
  w.check();
  assert.deepEqual(w.deals[0].slice(1), [SALE.most, HOME]);
  assert.equal(w.known().sold, SALE.most * w.deals.length);
  // Of what lies there every unit is sold that brings more than its transfer, though digging for it doesn't pay.
  const low = world([ENERGY(), buyer(0.5)], mined({ terminal: stock(500), lab: null }));
  low.check();
  assert.equal(low.deals.length, 1);
  assert.equal(market.digs(HOME), false);
  const loss = world([ENERGY(), buyer(0.5)], mined({ terminal: stock(500), lab: null, fee: 1 }));
  loss.check();
  assert.equal(loss.deals.length, 0);
});

test('nothing is sold below 0.7 of the day before, also when that is known only after the check', () => {
  const w = world([ENERGY(), buyer(3)], mined({ terminal: stock(5000, 0), lab: null, fee: 0.1 }));
  w.check();
  assert.equal(w.deals.length, 0);
  w.terminal.store.energy = 1000;
  w.known().usual = 5;
  Game.time++;
  market.run(w.room);
  assert.deepEqual([w.deals.length, market.energyWanted(w.room, w.terminal)], [0, 0]);
  w.known().usual = 4;
  market.run(w.room);
  assert.equal(w.deals.length, 1);
  w.known().usual = 5;
  assert.deepEqual([w.check().sale.orders, w.known().sale.mine], [[], false]);
});

test('the terminal gets the fee of one deal over what lies there, and the pause of a boost is not touched', () => {
  const w = world([ENERGY(), buyer(3)], mined({ terminal: stock(0, 0), lab: null, fee: 0.1 }));
  w.check();
  assert.equal(market.energyWanted(w.room, w.terminal), 0);
  w.terminal.store.U = 800;
  assert.equal(market.energyWanted(w.room, w.terminal), 80);
  w.terminal.store.U = 5000;
  assert.equal(market.energyWanted(w.room, w.terminal), 200);
  assert.equal(market.mayBring(w.room), true);
  market.brought(w.room, 200);
  assert.equal(w.known().rest, undefined);
});

test('sales fill the reserve first, and only what is above it pays for a boost', () => {
  const w = world([ENERGY(), buyer(3), order('sell', 'GH', 30)], mined({ terminal: stock(5000), credits: 100 }));
  w.check();
  assert.equal(w.known().compound, null); // at its full price it doesn't pay
  assert.equal(w.known().sale.saved, SALE.reserve); // one deal of 2,000 units brings 6,000
  w.terminal.cooldown = 1; // so that nothing is bought before we look
  Game.market.credits = SALE.reserve + 45000;
  w.check();
  assert.equal(w.known().compound, 'GH');
  assert.equal(w.known().sale.claim, 39000);
  assert.deepEqual([w.known().yes, w.known().mine, w.known().sell], [0, false, []]); // nor does it build anything
  // It never spends the reserve.
  const poor = world([ENERGY(), buyer(3), order('sell', 'GH', 30)], mined({ terminal: { energy: 1000 }, credits: SALE.reserve + 45000 }));
  Object.assign(poor.known(), { sale: { orders: [], rate: 1, saved: SALE.reserve } });
  poor.check();
  assert.equal(poor.known().compound, 'GH');
  poor.deals.length = 0;
  Game.market.credits = SALE.reserve + 100;
  Game.time++;
  market.run(poor.room);
  assert.equal(poor.deals.length, 0);
});

test('two homes do not count the same free credits, and only one gets a terminal for a sale', () => {
  const w = world([ENERGY(), buyer(5), order('sell', 'GH', 30)], mined({ credits: SALE.reserve + 45000, terminal: { energy: 0 } }));
  const other = { name: 'W5N5', controller: { my: true, level: 6 }, find: () => [] };
  Game.rooms = { [HOME]: w.room, W5N5: other };
  Memory.market.W5N5 = { sale: { orders: [], rate: 1, saved: SALE.reserve, claim: 39000 } };
  assert.equal(w.check().compound, null);
  Memory.market.W5N5.sale.claim = 0;
  assert.equal(w.check().compound, 'GH');
  const second = world([ENERGY(), buyer(5)], mined());
  const terminal = { ...other, find: (what) => (what === 'structures' ? [{ structureType: 'terminal' }] : []) };
  Game.rooms = { [HOME]: second.room, W5N5: terminal };
  assert.equal(second.check(3).sale.build, false);
  Game.rooms.W5N5 = other;
  assert.equal(second.check().sale.build, true);
  Game.rooms.W5N5 = terminal;
  assert.equal(market.sells(second.room), false);
});

test('a buyer out of reach is left out and does not stop the terminal', () => {
  const w = world([ENERGY(), buyer(9, 1e6, 'W9N9'), buyer(5)], mined());
  Game.map.hasTerminalConnection = (from, to) => to !== 'W9N9';
  w.check(3);
  assert.deepEqual(w.known().sale.orders.map((o) => o.room), ['W2N1']);
  assert.deepEqual([w.known().sale.build, market.connected(HOME)], [true, true]);
});

test('a record from before the sale works on', () => {
  const w = world([ENERGY(), buyer(3)], mined({ terminal: stock(500), lab: null }));
  Object.assign(w.known(), { compound: null, build: false, mine: false, yes: 0, sell: [], buy: [], energy: 0, need: 0 });
  assert.equal(market.energyWanted(w.room, w.terminal), 0);
  assert.equal(market.sells(w.room), false);
  w.check();
  assert.equal(w.deals.length, 1);
});

test('with the switch off nothing is built, dug or sold for a sale, and the boost trades as before', (t) => {
  t.after(() => (SALE.on = true));
  const play = (on, orders, options) => {
    SALE.on = on;
    const w = world(orders, mined(options));
    w.check(3);
    return w;
  };
  const off = play(false, [ENERGY(), buyer(5)], { terminal: stock(5000), lab: null });
  assert.deepEqual([off.deals, off.known().sale, market.digs(HOME), market.sells(off.room)], [[], undefined, false, false]);
  // Also one that was on until now: its orders and its reserve are left alone.
  const w = play(true, [ENERGY(), buyer(5)], { terminal: { energy: 0 }, lab: null });
  SALE.on = false;
  w.terminal.store.U = 500;
  w.terminal.store.energy = 1000;
  Game.time++;
  market.run(w.room);
  assert.deepEqual([w.deals.length, market.energyWanted(w.room, w.terminal), market.digs(HOME), market.sells(w.room)], [0, 0, false, false]);
  const boost = () => [order('sell', 'GH', 8), ENERGY()];
  const decided = (on) => {
    const { compound, need, energy, build, yes, mine } = play(on, boost(), { income: 50, terminal: { energy: 0 } }).known();
    return { compound, need, energy, build, yes, mine };
  };
  assert.deepEqual(decided(false), decided(true));
});

// A world whose home sells well, with a claim allowed by the global level and another home at `level`.
function held({ gcl, level, ...options } = {}) {
  const w = world([ENERGY(), buyer(5)], mined(options));
  const other = { name: 'W5N5', controller: { my: true, level: level || 5 }, find: () => [] };
  Game.rooms = { [HOME]: w.room, W5N5: other };
  Game.gcl = /** @type {any} */ ({ level: gcl || 2 });
  w.other = other;
  return w;
}

test('nothing is begun for a sale while one more room may be claimed, or while a home is young', () => {
  for (const options of [{ gcl: 3 }, { level: 1 }, { level: 3 }]) {
    const w = held(options);
    assert.deepEqual([w.check(4).sale.build, w.known().sale.yes, market.sells(w.room)], [false, 4, false], JSON.stringify(options));
    // Afterwards it builds as it did, at the next check that pays.
    Game.gcl.level = 2;
    w.other.controller.level = 4;
    assert.equal(w.check().sale.build, true);
  }
  // A claim that has waited CLAIM_TICKS in vain is not coming.
  const w = held({ gcl: 3 });
  w.check(3);
  Memory.settle = { since: Game.time - 5000 };
  assert.equal(w.check().sale.build, true);
});

test('a terminal that is begun is finished, and a home that has one trades as before', () => {
  const sites = [];
  const w = held({ sites });
  const find = w.room.find;
  w.room.find = (what) => (what === 'sites' ? sites.map((structureType) => ({ structureType })) : find(what));
  assert.equal(w.check(3).sale.build, true);
  Game.gcl.level = 3;
  sites.push('terminal');
  assert.deepEqual([w.check().sale.build, market.sells(w.room)], [true, true]);
  // Decided, but nothing placed yet: that isn't begun.
  sites.length = 0;
  assert.equal(w.check().sale.build, false);
  const standing = held({ gcl: 3, level: 1, terminal: stock(0), lab: null });
  assert.equal(standing.check(3).sale.build, true);
});

// Live on 2027-01-02: L at 336.2, energy at 61.3 with 0.77 for the transfer of a unit, 36,148 units left.
const live = (options) => world([order('buy', 'energy', 61.3 * 1.77), buyer(336.2)], mined({ deposit: 36148, fee: 0.77, ...options }));

test('the buildings are decided by the lower of the price now and the last day\'s mean', () => {
  const now = live();
  assert.deepEqual([now.check(3).sale.gain.toFixed(1), now.known().sale.build], ['3.2', true]);
  const lasting = live();
  Object.assign(lasting.known(), { usual: 218.8 });
  const { gain, build, mine, orders } = lasting.check(3).sale;
  assert.deepEqual([gain.toFixed(2), build, mine, orders[0].price], ['1.66', false, true, 336.2]);
  // A usual price above today's changes nothing.
  const dear = live();
  Object.assign(dear.known(), { usual: 400 });
  assert.equal(dear.check(3).sale.gain, now.known().sale.gain);
  // A standing terminal sells as before.
  const standing = live({ terminal: stock(5000), lab: null });
  Object.assign(standing.known(), { usual: 218.8 });
  assert.equal(standing.check().sale.gain.toFixed(1), '3.2');
  assert.ok(standing.deals.length > 0);
});
