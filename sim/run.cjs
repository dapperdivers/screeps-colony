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
  const dirs = path.join(__dirname, '..', 'exp');
  const extra = ticks === 20000 && !process.env.EXP && src === path.join(__dirname, '..', 'src') && Promise.all(fs.readdirSync(dirs).map((d) => new Promise((done) => {
    const [name, map] = d.split('@');
    require('child_process').execFile(process.execPath, [__filename, '20000', '--src', path.join(dirs, d), ...(map ? ['--map', map] : [])], { env: { ...process.env, EXP: '1' } }, (e, out) => done(d + ' ' + ((out || '').split('\n').find((l) => l.startsWith('RESULT')) || e)));
  })));
  // The raid changes the colony after the bot is added and before the server starts.
  const prepare = scenario ? (world, spawn) => raids.prepare(world, ROOM, spawn) : null;
  const { server, bot, errors } = await startColony({ src, seed, prepare });
  let deadTicks = 0;
  let maxDeadTicks = 0;
  let cpuMax = 0;
  let last = null;
  const trail = [];
  try {
    const raid = scenario ? raids.createRaid(server.world, ROOM) : null;
    const started = Date.now();
    for (let i = 1; i <= ticks; i++) {
      await server.tick();
      if (raid) await raid.tick(i);
      if (i % 10 && i !== ticks) continue;
      const memory = JSON.parse((await bot.memory) || '{}');
      last = memory.stats || last;
      if (last) cpuMax = Math.max(cpuMax, last.cpu);
      deadTicks = last && last.creeps > 0 ? 0 : deadTicks + 10;
      maxDeadTicks = Math.max(maxDeadTicks, deadTicks);
      if (i % 1000 === 0 && last) trail.push(Object.values(last.rooms).map((r) => `${i / 1000}:${r.rcl}/${r.progress}/${r.capacity}/${last.creeps}`)[0]);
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
    };
    // Alive is not enough: a stuck colony keeps its first creep and never upgrades.
    result.trail = trail.join(' ');
    if (extra) result.extra = await extra;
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
