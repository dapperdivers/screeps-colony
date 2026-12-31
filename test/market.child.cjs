// Opens the market of --from live in a small world for test/live.test.cjs and prints the fees that the colony's own code sees,
// and what is in the world and in Memory.
const { FAR, openMarket, parseMarket } = require('../sim/market.cjs');
const { readStart } = require('../sim/live.cjs');
const { startColony, stopColony } = require('../sim/world.cjs');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { console } = globalThis;

async function main() {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'market-'));
  fs.writeFileSync(path.join(src, 'main.js'), `module.exports.loop = () => {
    const per = (home, to) => Game.market.calcTransactionCost(1000, home, to) / 1000;
    Memory.fees = {};
    for (const home of ['W0N1', 'W0N0']) Memory.fees[home] = { goods: per(home, '${FAR.goods}'), mineral: per(home, '${FAR.mineral}') };
  };`);
  // What the start pins its extensions in.
  fs.writeFileSync(path.join(src, 'strategy.js'), 'module.exports = { LEVELS: { 4: {}, 5: {} } };');
  const { server, bot, errors, rooms } = await startColony({ src, start: readStart('live'), seed: '1', worldSize: FAR.worldSize });
  try {
    const { db, env } = server.common.storage;
    await env.set(env.keys.MEMORY + bot.id, JSON.stringify({ market: { W0N1: { income: 12, next: 777 } } }));
    await openMarket(server, bot, { home: 'W0N1', neighbors: ['W1N1'], level: null, offers: parseMarket('GH=20.563,mineral=0.292', 5), own: true, far: true });
    for (let i = 0; i < 3; i++) await server.tick();
    const { fees, market } = JSON.parse(await bot.memory);
    const all = (await db.rooms.find({})).map((r) => r._id).sort();
    const orders = Object.fromEntries((await db['market.orders'].find({})).map((o) => [o._id, o.roomName]));
    const terminals = (await db['rooms.objects'].find({ type: 'terminal' })).map((o) => o.room).sort();
    const result = JSON.stringify({ fees, market, orders, terminals, onlyTheMap: String(all) === String([...rooms].sort()), errors });
    fs.writeFileSync(process.env.SIM_RESULT, result);
    console.log(`OUT ${result}`);
  } finally {
    stopColony(server);
    fs.rmSync(src, { recursive: true, force: true });
  }
}

main().then(() => process.exit(0), (err) => {
  console.error(err);
  process.exit(1);
});
