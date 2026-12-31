#!/usr/bin/env node
// Plays one bot on a generated map and scores it from the world itself, because other bots don't write our Memory.stats.
// Usage: node sim/score.cjs <dir with the bot's *.js> <ticks> <seed> <result file>
// sim/versus.cjs starts one of these per side: the engine allows one server per process.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { addInvaders } = require('./invaders.cjs');
const { HOME, generateMap } = require('./map.cjs');
const { InProcessServer } = require('./server.cjs');
const { buildMap, loadModules } = require('./world.cjs');
const { controllerEnergy } = require('./compare.cjs');

const SAMPLE = 250; // ticks between two entries in the history

// What the bot owns, from the controllers of all rooms at one moment. A room it only reserves has no user, so it does not
// count. The start room's level and progress are 0 if the bot has lost it; the energy and rooms count every owned room.
function ownedState(controllers, userId, home = HOME) {
  const owned = controllers.filter((c) => c.user === userId);
  const start = owned.find((c) => c.room === home);
  return {
    rcl: start ? start.level : 0,
    progress: (start && start.progress) || 0,
    energy: owned.reduce((sum, c) => sum + controllerEnergy({ rcl: c.level, progress: c.progress }), 0),
    rooms: owned.length,
  };
}

// Other bots catch their own exceptions and print them, so an error is whatever looks like one in the console.
const isError = (line) => /^ERROR\b|\b[A-Z]?\w*Error\b|\bException\b/.test(line);

// The engine writes special characters in console lines as HTML codes like &#x27;, for the web client.
const decode = (text) => text.replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)));

// Counts errors by their first two lines (the message and where it was thrown), without the tick number.
class ErrorLog {
  constructor() {
    this.kinds = new Map();
  }

  add(tick, text) {
    const kind = decode(text).replace(/^\d+\s+/, '').split('\n').slice(0, 2).map((l) => l.trim()).join(' | ').slice(0, 300);
    const seen = this.kinds.get(kind) || { count: 0, first: tick };
    this.kinds.set(kind, { ...seen, count: seen.count + 1, last: tick });
  }

  get total() {
    return [...this.kinds.values()].reduce((sum, { count }) => sum + count, 0);
  }

  // The most frequent first.
  list() {
    return [...this.kinds].map(([error, seen]) => ({ error, ...seen })).sort((a, b) => b.count - a.count);
  }
}

// With `out`, the result is written there before the server stops: a crash in the shutdown then loses nothing.
async function score(src, ticks, seed, out) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'screeps-sim-'));
  const server = new InProcessServer({ path: dir, logdir: path.join(dir, 'logs') });
  const errors = new ErrorLog();
  const history = [];
  let cpuMax = 0;
  let tick = 0;
  try {
    await server.world.reset();
    const map = generateMap(seed);
    await buildMap(server.world, map);
    // The same start as in run.cjs.
    const bot = await server.world.addBot({ username: 'colony', room: HOME, ...map.spawn, cpu: 20, modules: loadModules(src) });
    bot.on('console', (logs) => logs.filter(isError).forEach((l) => errors.add(tick, l)));
    // What the bot did not catch arrives as `error`, which the mockup's console event leaves out.
    await server.common.storage.pubsub.subscribe(`user:${bot.id}/console`, (event) => {
      const { error } = JSON.parse(event);
      if (error) errors.add(tick, error);
    });
    await addInvaders(server, seed);
    await server.start();
    const started = Date.now();
    const { db } = server.common.storage;
    const creepNames = async () => (await db['rooms.objects'].find({ type: 'creep', user: bot.id })).map((c) => c.name);
    for (tick = 1; tick <= ticks; tick++) {
      let sample = null;
      // Taken before the tick runs: this is what the bot sees in it, and what our Memory.stats reports for it.
      if (tick % SAMPLE === 0 || tick === ticks) {
        const controllers = await db['rooms.objects'].find({ type: 'controller' });
        sample = { ...ownedState(controllers, bot.id), names: await creepNames() };
      }
      await server.tick();
      if (sample) {
        // The bot also sees a creep it orders in this tick, so count those from before it and after it.
        const { names, ...state } = sample;
        history.push({ tick, ...state, creeps: new Set([...names, ...(await creepNames())]).size });
      }
      if (tick % 10 === 0 || tick === ticks) cpuMax = Math.max(cpuMax, (await bot.lastUsedCpu) || 0);
    }
    const { rcl, progress, energy, rooms, creeps } = history[history.length - 1];
    const result = {
      seed,
      ticks,
      seconds: Math.round((Date.now() - started) / 1000),
      rcl,
      progress,
      energy,
      rooms,
      creeps,
      cpuMax: Number(cpuMax.toFixed(2)),
      errors: errors.total,
      errorKinds: errors.list(),
      history,
    };
    if (out) fs.writeFileSync(out, JSON.stringify(result));
    return result;
  } finally {
    server.removeAllListeners();
    server.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

if (require.main === module) {
  const [src, ticks, seed, out] = process.argv.slice(2);
  const { error } = globalThis.console; // the server replaces the console
  score(path.resolve(src), Number(ticks), seed, out).then(
    () => process.exit(0),
    (err) => {
      error(err);
      process.exit(1);
    },
  );
}

module.exports = { ErrorLog, SAMPLE, isError, ownedState, score };
