#!/usr/bin/env node
// Runs the colony in a real Screeps engine, one tick at a time. No Docker, no
// Steam key, no network. Usage: node sim/run.cjs [ticks] [--map seed] [--scenario raid]
// [--src dir] [--json file]
// --map runs a generated world (sim/map.cjs) instead of the default room.
// --scenario raid sends hostile creeps (sim/raid.cjs), and also fails if the colony doesn't beat them.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { TerrainMatrix } = require('screeps-server-mockup');
const { HOME: ROOM, generateMap } = require('./map.cjs');
const raids = require('./raid.cjs');
const { InProcessServer } = require('./server.cjs');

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

function loadModules(dir) {
  const modules = {};
  for (const f of fs.readdirSync(dir)) {
    if (f.endsWith('.js')) modules[path.basename(f, '.js')] = fs.readFileSync(path.join(dir, f), 'utf8');
  }
  return modules;
}

// One closed room with two sources and some walls: small, fast and the same every run.
async function buildRoom(world, room) {
  const terrain = new TerrainMatrix();
  for (let i = 0; i < 50; i++) {
    for (const [x, y] of [[i, 0], [i, 49], [0, i], [49, i]]) terrain.set(x, y, 'wall');
  }
  for (let y = 18; y <= 30; y++) terrain.set(18, y, 'wall');
  for (let x = 28; x <= 38; x++) terrain.set(x, 20, 'swamp');
  await world.addRoom(room);
  await world.setTerrain(room, terrain);
  await world.addRoomObject(room, 'controller', 35, 35, { level: 0 });
  for (const [x, y] of [[10, 25], [36, 12]]) {
    await world.addRoomObject(room, 'source', x, y, { energy: 3000, energyCapacity: 3000, ticksToRegeneration: 300 });
  }
}

// The home room and its neighbors, as generated from the seed.
async function buildMap(world, map) {
  for (const [room, { terrain, objects }] of Object.entries(map.rooms)) {
    await world.addRoom(room);
    await world.setTerrain(room, TerrainMatrix.unserialize(terrain));
    for (const { type, x, y } of objects) {
      // A source in a room nobody owns holds half as much.
      const energy = room === ROOM ? 3000 : 1500;
      const attributes = {
        source: { energy, energyCapacity: energy, ticksToRegeneration: 300 },
        controller: { level: 0 },
        mineral: { mineralType: 'H', density: 3, mineralAmount: 70000 },
      }[type];
      await world.addRoomObject(room, type, x, y, attributes);
    }
  }
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'screeps-sim-'));
  const server = new InProcessServer({ path: dir, logdir: path.join(dir, 'logs') });
  const errors = [];
  let deadTicks = 0;
  let maxDeadTicks = 0;
  let cpuMax = 0;
  let last = null;
  try {
    await server.world.reset();
    const map = seed === null ? null : generateMap(seed);
    if (map) await buildMap(server.world, map);
    else await buildRoom(server.world, ROOM);
    const spawn = map ? map.spawn : { x: 25, y: 25 };
    // 20 CPU: what an account without a CPU unlock gets on the official server.
    const bot = await server.world.addBot({ username: 'colony', room: ROOM, ...spawn, cpu: 20, modules: loadModules(src) });
    bot.on('console', (logs) => logs.filter((l) => l.startsWith('ERROR')).forEach((l) => errors.push(l)));
    if (scenario) await raids.prepare(server.world, ROOM, spawn);
    const raid = scenario ? raids.createRaid(server.world, ROOM) : null;
    await server.start();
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
    server.removeAllListeners();
    server.stop();
  }
}

main().then((code) => process.exit(code), (err) => { console.error(err); process.exit(1); });
