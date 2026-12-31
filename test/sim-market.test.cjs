// sim/market.cjs: the market of --market and --book, what a run reports of it, and the check for a tick cut off (#188).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { run } = require('./child.cjs');
require('./fakes.cjs');
Object.assign(globalThis, {
  CONSTRUCTION_COST: { extractor: 5000, terminal: 100000 }, CREEP_LIFE_TIME: 1500,
  ORDER_BUY: 'buy', ORDER_SELL: 'sell', FIND_MINERALS: 'minerals',
  STRUCTURE_LAB: 'lab', STRUCTURE_TERMINAL: 'terminal', STRUCTURE_EXTRACTOR: 'extractor',
});
const market = require('market');
const { parseArgs } = require('../sim/compare.cjs');
const { bookOrders, bookRooms, compoundIn, parseBare, parseBook, parseMarket, traded } = require('../sim/market.cjs');
const { table } = require('../tools/lab.cjs');
const { notice } = require('../tools/notice.cjs');

const root = path.join(__dirname, '..');

test('--market takes compounds with their prices from level 5 on, --book a whole number with a market', () => {
  assert.deepEqual(parseMarket('GH=9.15,XGH2O=18.57', 5), [{ compound: 'GH', price: 9.15 }, { compound: 'XGH2O', price: 18.57 }]);
  for (const value of [undefined, '', 'GH', 'GH=', 'GH=0', 'GH=-1', 'GH=x', 'GH=1=2', 'KH=1', 'energy=1', 'GH=1,GH=2', 'GH=0.0001']) {
    assert.throws(() => parseMarket(value, 6), /--market/, String(value));
  }
  for (const level of [null, undefined, 4]) assert.throws(() => parseMarket('GH=1', level), /level from 5/);
  assert.equal(parseBook('1000', true), 1000);
  for (const value of [undefined, '0', '-1', '1.5', 'x', true]) assert.throws(() => parseBook(value, true), /--book/, String(value));
  assert.throws(() => parseBook('10', null), /--book needs --market/);
  assert.deepEqual(parseMarket('mineral=3.36', 6), [{ compound: 'mineral', price: 3.36 }]);
  assert.equal(parseBare(true, 6), true);
  assert.throws(() => parseBare(null, 6), /--bare needs --market/);
  assert.throws(() => parseBare(true, 5), /--bare needs a level from 6/);
  assert.equal(parseArgs(['--map', '1'], '{ "level": 6, "market": "GH=9.15,mineral=3.36", "bare": true }').bare, true);
});

test('run and inspect exit 2 on a wrong market or book', async () => {
  const level = ['--map', '1', '--level', '6'];
  const wrong = [
    [...level, '--market', 'GH=0'],
    [...level, '--market', 'GH=1', '--stock', 'GH'],
    ['--level', '6', '--market', 'GH=1'],
    ['--map', '1', '--level', '4', '--market', 'GH=1'],
    [...level, '--book', '10'],
    [...level, '--market', 'GH=1', '--book', '0'],
  ];
  const cases = ['run.cjs', 'inspect.cjs'].flatMap((script) => wrong.map((args) => [path.join('sim', script), ...args]));
  const results = await Promise.all(cases.map((args) => run(args, { cwd: root })));
  for (const [i, { err, stdout, stderr }] of results.entries()) {
    assert.equal(err && err.code, 2, cases[i].join(' '));
    assert.match(stderr, /--(market|book)/);
    assert.doesNotMatch(stdout, /RESULT/);
  }
});

test('compare and lab.json take a market and a book, and throw on wrong values', () => {
  const level = ['--map', '1', '--level', '6'];
  const args = parseArgs([...level, '--market', 'GH=9.15', '--book', '1000']);
  assert.deepEqual([args.market, args.book], ['GH=9.15', 1000]);
  const lab = parseArgs(['--map', '1'], '{"level":6,"market":"GH=9.15","book":10}');
  assert.deepEqual([lab.market, lab.book], ['GH=9.15', 10]);
  assert.throws(() => parseArgs(['--level', '6', '--market', 'GH=1']), /--market needs --map/);
  assert.throws(() => parseArgs(['--map', '1', '--market', 'GH=1']), /level from 5/);
  assert.throws(() => parseArgs([...level, '--market', 'GH=1', '--stock', 'GH']), /cannot be combined/);
  assert.throws(() => parseArgs([...level, '--book', '1']), /--book needs --market/);
  assert.throws(() => parseArgs([...level, '--market']), /--market needs a value/);
  assert.throws(() => parseArgs(['--map', '1'], '{"level":6,"market":{"GH":1}}'), /market in lab\.json/);
  assert.throws(() => parseArgs(['--map', '1'], '{"level":6,"market":"KH=1"}'), /market in lab\.json/);
  assert.throws(() => parseArgs(['--map', '1'], '{"level":6,"market":"GH=1","book":"10"}'), /book in lab\.json/);
});

// What src/market.js decides at level 6 from these orders, held as the engine hands them over: prices in credits.
function decision(orders) {
  globalThis.Memory = { market: { W0N1: { income: 38.1 } } };
  const structures = [{ structureType: 'terminal', cooldown: 1, store: {} }, { structureType: 'lab', store: {} }];
  const room = {
    name: 'W0N1',
    controller: { my: true, level: 6 },
    find: (what) => ({ structures, sites: [], minerals: [{ mineralType: 'U', mineralAmount: 100000 }] })[what] || [],
    getEventLog: () => [],
  };
  globalThis.Game = {
    time: 100,
    map: {},
    market: {
      credits: 0,
      getAllOrders: ({ type, resourceType }) => orders
        .filter((o) => o.type === type && o.resourceType === resourceType)
        .map((o) => ({ ...o, id: o._id, price: o.price / 1000 })),
      calcTransactionCost: (amount, from, to) => Math.ceil(amount * (1 - Math.exp(-(to === 'W1N1' ? 1 : 3) / 30))),
      deal: () => -1,
    },
  };
  // The check reads one resource a tick.
  for (let i = 0; i < 10; i++, Game.time++) market.run(room);
  const { compound, mine, sell, buy, need, energy } = Memory.market.W0N1;
  return { compound, mine, sell, buy, need, energy };
}

test('the book is the same every time, no two orders alike, and changes nothing that the colony decides', () => {
  const offers = parseMarket('GH=9.15', 6);
  const rooms = bookRooms('W0N1', 5);
  assert.ok(rooms.length > 20 && !rooms.includes('W0N1') && new Set(rooms).size === rooms.length);
  const book = bookOrders(1000, offers, 'U', rooms);
  assert.deepEqual(book, bookOrders(1000, offers, 'U', rooms));
  assert.equal(book.length, 5000);
  assert.equal(new Set(book.map((o) => o._id)).size, 5000);
  assert.equal(new Set(book.map((o) => `${o.resourceType} ${o.price} ${o.roomName}`)).size, 5000);
  const good = [
    { _id: 'gh', type: 'sell', resourceType: 'GH', price: 9150, amount: 1e8, roomName: 'W1N1' },
    { _id: 'energy', type: 'buy', resourceType: 'energy', price: 1000, amount: 1e8, roomName: 'W1N1' },
  ];
  const without = decision(good);
  assert.equal(without.compound, 'GH');
  assert.deepEqual(decision([...good, ...book]), without);
});

test('the compound of the colony counts stores and piles, not an NPC terminal', () => {
  const objects = [
    { type: 'terminal', store: { GH: 1000000 } },
    { type: 'terminal', user: 'us', store: { GH: 100, energy: 5 } },
    { type: 'lab', user: 'us', store: { XGH2O: 30 } },
    { type: 'creep', user: 'us', store: { GH: 7 } },
    { type: 'tombstone', store: { GH2O: 2 } },
    { type: 'ruin', store: { GH: 3 } },
    { type: 'energy', resourceType: 'GH', GH: 4 },
    { type: 'energy', resourceType: 'energy', energy: 50 },
  ];
  assert.equal(compoundIn(objects), 146);
});

test('the deals give the compound bought, and the energy sold with the cost of each transfer', () => {
  const transactions = [
    { sender: 'us', resourceType: 'energy', amount: 1000, from: 'W0N1', to: 'W1N1' },
    { recipient: 'us', resourceType: 'GH', amount: 300, from: 'W1N1', to: 'W0N1' },
    { sender: 'other', recipient: undefined, resourceType: 'energy', amount: 9999, from: 'W2N1', to: 'W1N1' },
  ];
  assert.deepEqual(traded(transactions, 'us', (from, to, amount) => amount / 100), { compoundBought: 300, energyTraded: 1000 + 10 + 3, mineralSold: 0 });
});

test('the lab table has the market columns and cut ticks only when a variant has them, and notices keep the rows', () => {
  const lab = { ticks: 5000, maps: [{ map: 1, variant: 1, pass: true, raid: true }], main: 1, average: 1, change: 0, healthy: true };
  const row = (side) => ({ name: 'a', state: 'done', lab, numbers: [{ map: 1, main: side, variant: side }] });
  assert.doesNotMatch(table([row({ cutTicks: 0 })]), /compound bought|cut ticks/);
  const out = table([row({ cutTicks: 2, compoundBought: 955, compoundUsed: 630, energyTraded: 10761 })]);
  assert.match(out.split('\n')[0], /compound bought\s+compound used\s+energy traded\s+cut ticks/);
  assert.match(out.split('\n')[1], /955 \(955\)\s+630 \(630\)\s+10,761 \(10,761\)\s+2 \(2\)/);
  for (const label of ['compound bought', 'compound used', 'energy traded', 'ticks cut off']) {
    assert.match(notice('Scores', `${label}   1   2`), new RegExp(label));
  }
});

// The colony, which in one tick of the run never ends.
test('a run in which a tick is cut off does not pass, and says why', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cut-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const file of fs.readdirSync(path.join(root, 'src'))) {
    if (file.endsWith('.js')) fs.copyFileSync(path.join(root, 'src', file), path.join(dir, file === 'main.js' ? 'colony.js' : file));
  }
  fs.writeFileSync(path.join(dir, 'main.js'), "const colony = require('colony');\nmodule.exports.loop = () => { if (Game.time === 1000) for (;;); colony.loop(); };\n");
  const { err, stdout, stderr } = await run([path.join('sim', 'run.cjs'), '1500', '--src', dir], { cwd: root, env: { ...process.env, GITHUB_ACTIONS: 'true' } });
  const result = JSON.parse(stdout.split('\n').find((l) => l.startsWith('RESULT ')).slice('RESULT '.length));
  assert.deepEqual([err && err.code, result.pass, result.cutTicks, result.errors], [1, false, 1, 0]);
  assert.match(stderr, /failed: tick cut off/);
});
