#!/usr/bin/env node
// Runs the colony in a real Screeps engine, one tick at a time. No Docker, no
// Steam key, no network. Usage: node sim/run.cjs [ticks] [--map seed] [--scenario raid]
// [--src dir] [--json file]
// --map runs a generated world (sim/map.cjs) instead of the default room.
// --scenario raid sends hostile creeps (sim/raid.cjs), and also fails if the colony doesn't beat them.
const fs = require('fs');
const path = require('path');
const raids = require('./raid.cjs');
const { ROOM, startColony, stopColony } = require('./world.cjs');

// The server replaces the global console, so the engine's messages go to a log file. The simulator keeps this one.
const console = globalThis.console;

const args = process.argv.slice(2);
const opt = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const ticks = /^\d+$/.test(args[0] || '') ? Number(args[0]) : 1500;
const src = path.resolve(opt('--src', path.join(__dirname, '..', 'src')));
const out = opt('--json', null);
const seed = opt('--map', null);
if (args.includes('--map') && (!seed || seed.startsWith('--'))) {
  console.error('--map needs a seed');
  process.exit(2);
}
const scenario = opt('--scenario', null);
if (args.includes('--scenario') && scenario !== 'raid') {
  console.error('the only scenario is: --scenario raid');
  process.exit(2);
}
if (scenario && ticks < raids.MIN_TICKS) {
  console.error(`--scenario raid needs at least ${raids.MIN_TICKS} ticks`);
  process.exit(2);
}

async function main() {
  // The raid changes the colony after the bot is added and before the server starts.
  const prepare = scenario ? (world, spawn) => raids.prepare(world, ROOM, spawn) : null;
  const { server, bot, errors, rooms } = await startColony({ src, seed, prepare });
  let deadTicks = 0;
  let maxDeadTicks = 0;
  let cpuMax = 0;
  let last = null;
  try {
    const raid = scenario ? raids.createRaid(server.world, ROOM) : null;
    const started = Date.now();
    const { createTracker } = require('./inspect.cjs');
    const { db, env } = server.common.storage;
    const read = () => db['rooms.objects'].find({ room: { $in: rooms } });
    let objs = await read(), prev = null;
    const tr = createTracker(objs), windows = [];
    for (let i = 1; i <= ticks; i++) {
      await server.tick();
      if (raid) await raid.tick(i);
      const busy = [...new Set(objs.filter((o) => o.type === 'creep').map((o) => o.room))];
      objs = await read();
      const logs = busy.length ? await env.hmget(env.keys.ROOM_EVENT_LOG, busy) : [];
      tr.tick(objs, logs.flatMap((l) => JSON.parse(l || '[]')));
      if (i % 1000 === 0) {
        const s = tr.summary(), cur = { harv: s.harvested, ...s.used }, d = {};
        for (const k in cur) d[k.slice(0, 4)] = +((cur[k] - (prev ? prev[k] : 0)) / 1000).toFixed(1);
        prev = cur;
        const h = objs.filter((o) => o.room === ROOM), of = (t) => h.filter((o) => o.type === t);
        const parts = (n, p) => of('creep').filter((o) => o.name.startsWith(n)).reduce((a, o) => a + o.body.filter((b) => b.type === p).length, 0);
        const sum = (t, k) => of(t).reduce((a, o) => a + k(o), 0);
        windows.push([of('controller')[0].level, ...Object.values(d), 'm' + parts('miner', 'work'), 'h' + parts('hauler', 'carry'), 'u' + parts('upgrader', 'work'), 'b' + parts('builder', 'work'), of('container').map((o) => Math.round((o.store.energy || 0) / 100)).join('/'), 's' + of('constructionSite').length, 'e' + of('extension').length, 'g' + sum('energy', (o) => o.energy)].join(' '));
      }
      if (i % 10 && i !== ticks) continue;
      const memory = JSON.parse((await bot.memory) || '{}');
      last = memory.stats || last;
      if (last) cpuMax = Math.max(cpuMax, last.cpu);
      deadTicks = last && last.creeps > 0 ? 0 : deadTicks + 10;
      maxDeadTicks = Math.max(maxDeadTicks, deadTicks);
      if (i % 250 === 0) console.log(`tick ${i}: ${JSON.stringify(last)}`);
    }
    const room = last && last.rooms[ROOM];
    const result = {
      ...(seed !== null && { seed }),
      ticks,
      seconds: Math.round((Date.now() - started) / 1000),
      rcl: room ? room.rcl : 0,
      progress: room ? room.progress : 0,
      creeps: last ? last.creeps : 0,
      cpuMax: Number(cpuMax.toFixed(2)),
      maxDeadTicks,
      errors: errors.length,
      // Hits of every container that stands at the end, to see whether repairs keep up. A new one has 250,000.
      windows: windows.join('|'),
      containers: (await server.world.roomObjects(ROOM)).filter((o) => o.type === 'container').map((o) => o.hits),
    };
    // Alive is not enough: a stuck colony keeps its first creep and never upgrades.
    result.pass = Boolean(room) && last.tick >= ticks - 20 && (result.rcl > 1 || result.progress > 0) && result.creeps >= 3 && maxDeadTicks < 50 && errors.length === 0;
    if (raid) {
      const { pass, ...raided } = raid.result();
      Object.assign(result, raided, { pass: result.pass && pass });
    }
    console.log(`RESULT ${JSON.stringify(result)}`);
    [...new Set(errors)].slice(0, 5).forEach((e) => console.log(e));
    if (out) fs.writeFileSync(out, JSON.stringify(result, null, 2) + '\n');
    return result.pass ? 0 : 1;
  } finally {
    stopColony(server);
  }
}

main().then((code) => process.exit(code), (err) => { console.error(err); process.exit(1); });
