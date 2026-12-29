const test = require('node:test');
const assert = require('node:assert/strict');
require('./fakes.cjs');
Object.assign(globalThis, {
  ORDER_BUY: 'buy', ORDER_SELL: 'sell', FIND_MINERALS: 'minerals',
  STRUCTURE_LAB: 'lab', STRUCTURE_TERMINAL: 'terminal', STRUCTURE_EXTRACTOR: 'extractor',
  ERR_NOT_OWNER: -1, ERR_NO_PATH: -2, ERR_NOT_ENOUGH_RESOURCES: -6, ERR_INVALID_TARGET: -7, ERR_FULL: -8, ERR_INVALID_ARGS: -10, ERR_TIRED: -11,
});
const market = require('market');

const HOME = 'W1N1';
let ids = 0;
const order = (type, resourceType, price, amount = 1e6, roomName = 'W2N1') => ({ id: `o${++ids}`, type, resourceType, price, amount, roomName });
// At these prices a lot of GH costs 13,000 credits, which are 13,000 energy: 10 per unit, 8.67 per tick.
const GOOD = () => [order('sell', 'GH', 10), order('buy', 'energy', 1)];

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
  globalThis.Game = {
    time: 100, map: {},
    market: {
      credits,
      getAllOrders: (filter, room) => (w.asked.push([filter.type, filter.resourceType, room]), w.orders.filter((o) => o.type === filter.type && o.resourceType === filter.resourceType)),
      calcTransactionCost: (amount) => Math.ceil(amount * fee),
      deal: (id, amount, room) => (w.deals.push([id, amount, room]), w.result),
    },
  };
  w.known = () => Memory.market[HOME];
  // The next check of the market.
  w.check = (times = 1) => {
    for (let i = 0; i < times; i++) {
      Game.time = (w.known && Memory.market && w.known().next) || Game.time;
      market.run(w.room);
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

// A market that is checked every 1,000 ticks, in a controller that gets `perTick` energy.
function measured(options = {}) {
  const w = world([], { income: null, ...options });
  Object.assign(w.room.controller, { progress: 5000 });
  w.after = (perTick) => {
    w.room.controller.progress += perTick * 1000;
    return w.check().income;
  };
  market.run(w.room);
  return w;
}

test('the income is the progress of the controller from one check to the next', () => {
  const w = measured();
  assert.equal(w.known().income, undefined);
  assert.deepEqual([w.after(37.5), w.after(20)], [37.5, 20]);
});

test('after a level-up and at level 8 the last income stays', () => {
  const w = measured();
  w.after(30);
  Object.assign(w.room.controller, { level: 7, progress: 100 });
  assert.equal(w.check().income, 30);
  assert.equal(w.after(40), 40);
  Object.assign(w.room.controller, { level: 8, progress: undefined });
  assert.deepEqual([w.check().income, w.check().income], [40, 40]);
});

test('the income is not measured while a lab stands or a site of the boost is open, however briefly', () => {
  const w = measured();
  w.after(30);
  const { find } = w.room;
  let extra = {};
  w.room.find = (what) => [...find(what), ...(extra[what] || [])];
  for (const spoil of [{ structures: [{ structureType: 'lab' }] }, { sites: [{ structureType: 'terminal' }] }]) {
    extra = spoil;
    assert.deepEqual([w.after(60), w.after(60)], [30, 30]);
    extra = {};
    assert.equal(w.after(60), 30); // the window began while it was there
    assert.equal(w.after(30), 30);
    // Open for one tick in the middle of a window.
    w.room.controller.progress += 90000;
    extra = spoil;
    Game.time++;
    market.run(w.room);
    extra = {};
    assert.equal(w.check().income, 30);
    assert.equal(w.after(30), 30);
  }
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
  // 800 units bring 4,000 of the 13,000 credits, the rest comes from energy.
  assert.equal(known.mine, true);
  assert.deepEqual(known.sell.map((o) => [o.resource, o.amount]), [['U', 800], ['energy', 9000]]);
  assert.equal(world(orders(), { deposit: 0 }).check(3).mine, false);
  // For less than its creep costs it stays in the ground.
  assert.equal(world([...GOOD(), order('buy', 'U', 0.5)], { deposit: 50000 }).check(3).mine, false);
});

test('the market is asked once per resource in 1,000 ticks, and always for our room', () => {
  const w = world(GOOD());
  for (; Game.time < 1100; Game.time++) market.run(w.room);
  assert.deepEqual(w.asked.map(([type, resource]) => `${type} ${resource}`).sort(), ['buy U', 'buy energy', 'sell GH', 'sell GH2O', 'sell XGH2O']);
  assert.ok(w.asked.every(([, , room]) => room === HOME));
  market.run(w.room);
  assert.equal(w.asked.length, 10);
});

test('a market that throws is not asked again before the next check', () => {
  const w = world(GOOD());
  let calls = 0;
  Game.market.getAllOrders = () => { calls++; throw new Error('no market'); };
  assert.throws(() => market.run(w.room));
  market.run(w.room);
  assert.equal(calls, 1);
  assert.equal(market.builds(HOME), false);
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
