// Plays the live-like start for test/live.test.cjs and prints what stands at tick 0, and then what the code under test
// builds. Usage: node test/live.child.cjs <dir of the code under test> [ticks]. The warm-up is short: the start is the same
// for both sides at any length. With `rise` as the third argument the second home gets to the next
// level in tick RISE of the warm-up and the first some progress: `held` is the level and progress of both one tick later.
// With `seven` the first home is at level 7, and a site of a second spawn is there in tick RISE: `second` counts it then and one tick later.
// With `grown` it is the start with three grown homes, and the code under test plays the warm-up too: `cramped` is
// Memory.cramped as the code under test finds it at tick 0, `later` after `ticks` ticks of its own.
const fs = require('fs');
const path = require('path');
const { playStart, readStart, siteMeter, snapshot } = require('../sim/live.cjs');
const { standing } = require('../sim/level.cjs');
const { createSpending, spendingResult, roomReader } = require('../sim/spent.cjs');
const { loadModules, startColony, stopColony } = require('../sim/world.cjs');

const { console } = globalThis;
const RISE = 100;
const SRC = path.join(__dirname, '..', 'src');

async function main(dir, ticks, mode) {
  const rise = mode === 'rise';
  const grown = mode === 'grown';
  const seven = mode === 'seven';
  const start = { ...readStart(grown ? 'grown' : 'live', null, seven ? 7 : undefined), warmUp: 700 };
  const { server, bot, errors, rooms } = await startColony({ src: grown ? dir : SRC, seed: '1', start });
  const controller = async (room) => (await server.world.roomObjects(room)).find((o) => o.type === 'controller');
  const out = {};
  const tick = server.tick.bind(server);
  let played = 0;
  if (rise) {
    server.tick = async () => {
      if (++played === RISE + 1) out.held = await Promise.all(Object.keys(start.homes).map(async (room) => (({ level, progress }) => [level, progress])(await controller(room))));
      await tick();
      if (played !== RISE) return;
      const { db } = server.common.storage;
      const [first, second] = await Promise.all(Object.keys(start.homes).map(controller));
      await db['rooms.objects'].update({ _id: first._id }, { $set: { progress: first.progress + 7 } });
      await db['rooms.objects'].update({ _id: second._id }, { $set: { level: second.level + 1, progress: 3 } });
    };
  }
  if (seven) {
    const count = async () => (await server.world.roomObjects('W0N1')).filter((o) => o.type === 'constructionSite' && o.structureType === 'spawn').length;
    server.tick = async () => {
      if (++played === RISE + 1) out.second.after = await count();
      await tick();
      if (played !== RISE) return;
      const { x, y } = (await server.world.roomObjects('W0N1')).find((o) => o.type === 'spawn');
      await server.common.storage.db['rooms.objects'].insert({ type: 'constructionSite', structureType: 'spawn', name: 'Second', room: 'W0N1', x: x + 2, y, user: bot.id, progress: 0, progressTotal: 15000 });
      out.second = { before: await count() };
    };
  }
  try {
    await playStart(server, bot, start, loadModules(dir));
    const cramped = async () => JSON.parse((await bot.memory) || '{}').cramped;
    if (grown) out.cramped = await cramped();
    Object.assign(out, { start: await snapshot(server, bot, rooms), sites: 0, built: 0, extensions: 10 });
    const built = siteMeter(server, bot);
    // Where the energy of these ticks goes, with both homes (#325).
    const read = roomReader(server, rooms);
    const spending = createSpending((await read()).objects, { running: true, user: bot.id });
    let ran = 0;
    for (let i = 1; i <= ticks && (grown || out.extensions === 10); i++) {
      await server.tick();
      const { objects: all, events } = await read();
      spending.tick(all, events);
      ran++;
      out.built = await built();
      const objects = await server.world.roomObjects('W0N1');
      out.sites = Math.max(out.sites, objects.filter((o) => o.type === 'constructionSite').length);
      out.storageSite ||= objects.some((o) => o.structureType === 'storage');
      out.extensions = standing(objects).buildings.extension;
    }
    if (grown) out.later = await cramped();
    if (ran) out.decay = { total: spending.used().decayed, at: spending.decayedAt, perTick: spendingResult(spending, ran) };
    out.storage = Boolean(standing(await server.world.roomObjects('W0N1')).buildings.storage);
    const result = JSON.stringify({ ...out, errors });
    fs.writeFileSync(process.env.SIM_RESULT, result);
    console.log(`OUT ${result}`);
  } finally {
    stopColony(server);
  }
}

main(process.argv[2], Number(process.argv[3] || 0), process.argv[4]).then(() => process.exit(0), (err) => {
  console.error(err);
  process.exit(1);
});
