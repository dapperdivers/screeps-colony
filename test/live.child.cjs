// Plays the live-like start for test/live.test.cjs and prints what stands at tick 0, and then what the code under test
// builds. Usage: node test/live.child.cjs <dir of the code under test> [ticks]. The warm-up is short: the start is the same
// for both sides at any length. With `rise` as the third argument the second home gets to the next
// level in tick RISE of the warm-up and the first some progress: `held` is the level and progress of both one tick later.
const path = require('path');
const { playStart, readStart, siteMeter, snapshot } = require('../sim/live.cjs');
const { standing } = require('../sim/level.cjs');
const { loadModules, startColony, stopColony } = require('../sim/world.cjs');

const { console } = globalThis;
const RISE = 100;
const SRC = path.join(__dirname, '..', 'src');

async function main(dir, ticks, rise) {
  const start = { ...readStart('live'), warmUp: 700 };
  const { server, bot, errors, rooms } = await startColony({ src: SRC, seed: '1', start });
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
  try {
    await playStart(server, bot, start, loadModules(dir));
    Object.assign(out, { start: await snapshot(server, bot, rooms), sites: 0, built: 0, extensions: 10 });
    const built = siteMeter(server, bot);
    for (let i = 1; i <= ticks && out.extensions === 10; i++) {
      await server.tick();
      out.built = await built();
      const objects = await server.world.roomObjects('W0N1');
      out.sites = Math.max(out.sites, objects.filter((o) => o.type === 'constructionSite').length);
      out.storageSite ||= objects.some((o) => o.structureType === 'storage');
      out.extensions = standing(objects).buildings.extension;
    }
    out.storage = Boolean(standing(await server.world.roomObjects('W0N1')).buildings.storage);
    console.log(`OUT ${JSON.stringify({ ...out, errors })}`);
  } finally {
    stopColony(server);
  }
}

main(process.argv[2], Number(process.argv[3] || 0), process.argv[4] === 'rise').then(() => process.exit(0), (err) => {
  console.error(err);
  process.exit(1);
});
