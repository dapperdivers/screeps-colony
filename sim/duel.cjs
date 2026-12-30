#!/usr/bin/env node
// Puts our colony and an open-source bot into the same world, where they compete for the rooms between them and can
// attack each other. sim/versus.cjs compares two colonies that never meet; this is where they do.
// Usage: node sim/duel.cjs <bot> [--ticks n] [--map seed] [--safe n] [--src dir] [--json file]
// --src is the folder with our colony's code, src/ by default.
// --safe is how long safe mode protects both homes. New players get 20,000 ticks on the official server. A shorter one
// shows sooner what happens once it is gone.
// Exits 0 when the duel finished, whoever won, 1 if it did not finish, and 2 if the arguments are bad or the bot could
// not be downloaded.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { diedFrom } = require('./ending.cjs');
const { ErrorLog, isError } = require('./score.cjs');
const { addInvaders } = require('./invaders.cjs');
const { generateArena } = require('./map.cjs');
const { InProcessServer } = require('./server.cjs');
const { loadFighter, watchFighters, watchHeld, watchOrders, watchReasons, watchRemote } = require('./meter.cjs');
const { BOTS, download, parseArgs, run } = require('./versus.cjs');
const { buildMap, loadModules } = require('./world.cjs');

const SAMPLE = 250; // ticks between two entries in the history
const SAFE_MODE = 20000;
const ENERGY_EVERY = 5000; // ticks between two energy lines of the report
const INVADER_USER = '2'; // the game's own id for its invaders
const KEEPER_USER = '3'; // and for its source keepers

/**
 * Who owns or has reserved each room that has a controller: 'ours', 'theirs', 'invaders' or null.
 * @param {Array<Record<string, any>>} controllers
 * @param {string[]} ids the user ids of our colony and of the bot
 * @param {number} now the game time: the engine leaves a reservation that has run out in a room it no longer processes
 */
function control(controllers, [ours, theirs], now) {
  const who = (id) => (id === ours ? 'ours' : id === theirs ? 'theirs' : id === INVADER_USER ? 'invaders' : null);
  return controllers
    .map(({ room, user, level, reservation }) => {
      if (user && level > 0) return { room, owner: who(user) };
      return { room, reserver: reservation && reservation.endTime > now ? who(reservation.user) : null };
    })
    .sort((a, b) => a.room.localeCompare(b.room));
}

// The creeps of others that can still attack, by room, as watchReasons takes them.
function armedOthers(creeps, ours) {
  const rooms = {};
  for (const { _id, room, user, body } of creeps) {
    if (user === ours || !body.some((p) => p.hits > 0 && (p.type === 'attack' || p.type === 'ranged_attack'))) continue;
    (rooms[room] ||= []).push({ id: _id, npc: user === INVADER_USER || user === KEEPER_USER });
  }
  return rooms;
}

// What a side has in the world. `energy` is all it ever put into controllers, in any room.
async function state(db, id) {
  const [user, objects] = await Promise.all([db.users.findOne({ _id: id }), db['rooms.objects'].find({ user: id })]);
  const controllers = objects.filter((o) => o.type === 'controller' && o.level > 0);
  return {
    energy: Math.round(user.gcl) - 1, // addBot starts it at 1
    rooms: controllers.length,
    rcl: Math.max(0, ...controllers.map((c) => c.level)),
    spawns: objects.filter((o) => o.type === 'spawn').length,
    creeps: objects.filter((o) => o.type === 'creep').length,
  };
}

// Plays the bots in the two folders against each other. The first one gets the left home. One duel per process.
async function duel(dirs, { ticks, seed, safe }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'screeps-sim-'));
  const server = new InProcessServer({ path: dir, logdir: path.join(dir, 'logs') });
  try {
    await server.world.reset();
    const map = generateArena(seed);
    await buildMap(server.world, map);
    const { db, pubsub } = server.common.storage;
    const sides = [];
    for (const [i, { room, spawn }] of map.homes.entries()) {
      const side = { home: room, errors: new ErrorLog(), lost: 0, damage: 0, spawnLostAt: null, cpuMax: 0, history: [] };
      side.bot = await server.world.addBot({ username: `side${i + 1}`, room, ...spawn, cpu: 20, modules: loadModules(dirs[i]) });
      side.bot.on('console', (logs) => logs.filter(isError).forEach((l) => side.errors.add(side.tick, l)));
      await pubsub.subscribe(`user:${side.bot.id}/console`, (event) => {
        const { error } = JSON.parse(event);
        if (error) side.errors.add(side.tick, error);
      });
      await db['rooms.objects'].update({ room, type: 'controller' }, { $set: { safeMode: safe } });
      sides.push(side);
    }
    await addInvaders(server, seed);
    await server.start();

    const graves = new Set();
    // Only our colony's Memory: the neighbor rooms that are closed to it.
    const memory = async () => JSON.parse((await sides[0].bot.memory) || '{}');
    const remote = watchRemote(await memory());
    const reasons = watchReasons();
    const fighters = watchFighters();
    // A bot that isn't ours has no fighter.js to ask.
    const orders = fs.existsSync(path.join(dirs[0], 'fighter.js')) ? watchOrders(loadFighter(dirs[0])) : null;
    // Every room but the two homes: the colony mines the rooms behind its neighbors too.
    const held = watchHeld(Object.keys(map.rooms).filter((room) => !map.homes.some((h) => h.room === room)), sides[0].bot.id);
    const owners = new Map(); // object id -> user id, to know whom an attack hit
    const rooms = Object.keys(map.rooms);
    const { env } = server.common.storage;
    const started = Date.now();
    for (let tick = 1; tick <= ticks; tick++) {
      for (const side of sides) side.tick = tick;
      for (const o of await db['rooms.objects'].find({ user: { $in: sides.map((s) => s.bot.id) } })) owners.set(o._id, o.user);
      await server.tick();
      const now = await memory();
      remote.read(now);
      const creeps = await db['rooms.objects'].find({ type: 'creep' });
      const time = await server.world.gameTime;
      reasons.read(now, armedOthers(creeps, sides[0].bot.id), time);
      const ours = creeps.filter((c) => c.user === sides[0].bot.id);
      fighters.read(now, ours);
      // The energy capacity of our rooms: what their spawns and extensions hold.
      const capacity = {};
      for (const o of await db['rooms.objects'].find({ user: sides[0].bot.id })) {
        if (o.type === 'spawn' || o.type === 'extension') capacity[o.room] = (capacity[o.room] || 0) + (o.storeCapacityResource?.energy || 0);
      }
      orders?.read(now, ours, (room) => capacity[room] || 0, time);
      held.read(await db['rooms.objects'].find({ type: 'controller' }), time);
      // Damage one side did to the other.
      for (const log of await env.hmget(env.keys.ROOM_EVENT_LOG, rooms)) {
        for (const e of log ? JSON.parse(log) : []) {
          if (e.event !== 1) continue; // EVENT_ATTACK
          const [from, to] = [owners.get(e.objectId), owners.get(e.data.targetId)];
          const attacker = sides.find((s) => s.bot.id === from);
          if (attacker && to && to !== from) attacker.damage += e.data.damage;
        }
      }
      // Creeps that did not die of old age.
      for (const t of await db['rooms.objects'].find({ type: 'tombstone' })) {
        if (graves.has(t._id)) continue;
        graves.add(t._id);
        const side = sides.find((s) => s.bot.id === t.user);
        if (side && t.creepTicksToLive > 1) side.lost++;
      }
      for (const side of sides) {
        if (tick % 10 === 0) side.cpuMax = Math.max(side.cpuMax, (await side.bot.lastUsedCpu) || 0);
        if (tick % SAMPLE && tick !== ticks) continue;
        const now = await state(db, side.bot.id);
        if (now.spawns === 0 && side.spawnLostAt === null) side.spawnLostAt = tick;
        side.history.push({ tick, ...now });
      }
    }
    return {
      seed, ticks, safe,
      ...remote.seen,
      closedBy: reasons.seen,
      closedFighters: fighters.seen,
      ...(orders && { closedWhy: orders.why, closedRaiders: orders.raiders(), fighterOrders: orders.orders }),
      held: held.seen,
      control: control(await db['rooms.objects'].find({ type: 'controller' }), sides.map((s) => s.bot.id), await server.world.gameTime),
      seconds: Math.round((Date.now() - started) / 1000),
      sides: sides.map(({ home, errors, lost, damage, spawnLostAt, cpuMax, history }) => ({
        home, ...history[history.length - 1], lost, damage, spawnLostAt, cpuMax: Number(cpuMax.toFixed(2)),
        errors: errors.total, errorKinds: errors.list(), history,
      })),
    };
  } finally {
    server.removeAllListeners();
    server.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const n = (x) => Number(x).toLocaleString('en-US');

// Whoever still has a spawn beats whoever doesn't. Otherwise the energy put into controllers decides.
function winner(ours, theirs) {
  if ((ours.spawns > 0) !== (theirs.spawns > 0)) return ours.spawns > 0 ? 'ours' : 'theirs';
  if (ours.energy === theirs.energy) return null;
  return ours.energy > theirs.energy ? 'ours' : 'theirs';
}

const WHY = { unhurt: 'never hurt us', taken: 'taken', noWay: 'no way', crowd: 'too many', noBody: 'no body wins', usedUp: 'count used up', notSeen: 'not seen', notOrdered: 'wanted, not ordered' };

function report(bot, { ticks, seed, safe, closedTicks, closedBy, closedFighters, closedWhy, closedRaiders = [], fighterOrders, held = {}, control: rooms = [], sides: [ours, theirs] }) {
  const row = (label, a, b) => `${label.padEnd(26)}${String(a).padStart(14)}${String(b).padStart(14)}`;
  const lines = [
    `both in one world for ${ticks} ticks, map ${seed}, safe mode for the first ${safe}`,
    row('', bot, 'our colony'),
    row('controller energy', n(theirs.energy), n(ours.energy)),
    row('rooms owned', theirs.rooms, ours.rooms),
    row('highest level', theirs.rcl, ours.rcl),
    row('spawns', theirs.spawns, ours.spawns),
    row('first without a spawn at', theirs.spawnLostAt ?? 'never', ours.spawnLostAt ?? 'never'),
    row('creeps', theirs.creeps, ours.creeps),
    row('creeps that died early', theirs.lost, ours.lost),
    row('damage to the other side', n(theirs.damage), n(ours.damage)),
    row('max CPU', theirs.cpuMax, ours.cpuMax),
    row('errors', theirs.errors, ours.errors),
  ];
  for (const [i, { tick, energy }] of (ours.history || []).entries()) {
    if (tick % ENERGY_EVERY === 0) lines.push(row(`tick ${tick} energy`, n(theirs.history[i].energy), n(energy)));
  }
  // A home and a room of it count as one, so a second home can count the same room again.
  if (closedTicks !== undefined) lines.push(row('neighbor ticks closed', '-', n(closedTicks)));
  if (closedBy) {
    lines.push(row('neighbor ticks closed, invaders', '-', n(closedBy.invaders)));
    lines.push(row('neighbor ticks closed, a player who hurt us', '-', n(closedBy.hurt)));
    lines.push(row('neighbor ticks closed, a player who did not', '-', n(closedBy.unhurt)));
  }
  if (closedFighters) {
    lines.push(row('neighbor ticks closed, a fighter there', '-', n(closedFighters.there)));
    lines.push(row('neighbor ticks closed, a fighter elsewhere', '-', n(closedFighters.coming)));
    lines.push(row('neighbor ticks closed, no fighter', '-', n(closedFighters.none)));
  }
  if (closedWhy) for (const [key, label] of Object.entries(WHY)) lines.push(row(`neighbor ticks closed, no fighter: ${label}`, '-', n(closedWhy[key])));
  for (const [raider, count] of closedRaiders) lines.push(`neighbor ticks closed, no body wins: ${raider} (hits/damage/heal) for ${n(count)}`);
  if (fighterOrders) {
    const { single, pairsPlayer, pairsInvader } = fighterOrders;
    lines.push(`fighters ordered alone: ${n(single)}, pairs against a player: ${n(pairsPlayer)}, pairs against invaders: ${n(pairsInvader)}`);
  }
  for (const [room, [mine, others, lost]] of Object.entries(held)) {
    lines.push(`room ${room} reserved by our colony for ${n(mine)} ticks, by others for ${n(others)}, lost ${lost} times`);
  }
  const name = (side) => ({ ours: 'our colony', theirs: bot, invaders: 'invaders' })[side] || 'nobody';
  for (const { room, owner, reserver } of rooms) {
    lines.push(`room ${room} at the end: ${owner !== undefined ? `owned by ${name(owner)}` : `reserved by ${name(reserver)}`}`);
  }
  for (const [name, side] of [[bot, theirs], ['our colony', ours]]) {
    if (!side.errors) continue;
    lines.push('', `errors of ${name}, the most frequent first`);
    for (const e of side.errorKinds.slice(0, 5)) lines.push(`${e.count}x, ticks ${e.first} to ${e.last}: ${e.error}`);
  }
  const won = winner(ours, theirs);
  lines.push('', won ? `WINNER: ${won === 'ours' ? 'our colony' : bot}` : 'DRAW');
  return lines;
}

// Takes --safe out of the arguments; the rest are the same as for versus.
function parse(argv) {
  const rest = [...argv];
  let safe = SAFE_MODE;
  let src;
  const s = rest.indexOf('--src');
  if (s >= 0) {
    const [, v] = rest.splice(s, 2);
    if (!v || v.startsWith('--')) throw new Error('--src needs a value');
    src = path.resolve(v);
  }
  const i = rest.indexOf('--safe');
  if (i >= 0) {
    const [, v] = rest.splice(i, 2);
    if (!/^\d+$/.test(v || '')) throw new Error(`--safe must be a whole number, got "${v}"`);
    safe = Number(v);
  }
  return { ...parseArgs(rest), safe, ...(src && { src }) };
}

// The arguments of the process that plays one duel: our code in `src`, the bot's in `theirs`, the result goes to `out`.
const playArgs = (src, theirs, { ticks, map, safe }, out) => [__filename, '--play', src, theirs, ticks, map, safe, out].map(String);

async function main(argv) {
  let opts;
  try {
    opts = parse(argv);
  } catch (err) {
    console.error(`${err.message}\nusage: npm run duel -- <bot> [--ticks n] [--map seed] [--safe n] [--src dir] [--json file]\nbots: ${Object.keys(BOTS).join(', ')}`);
    return 2;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'duel-'));
  try {
    let theirs;
    try {
      theirs = await download(BOTS[opts.bot], path.join(tmp, 'bot'));
    } catch (err) {
      console.error(err.message);
      return 2;
    }
    const out = path.join(tmp, 'out.json');
    try {
      await run(process.execPath, playArgs(opts.src || path.join(__dirname, '..', 'src'), theirs, opts, out), { maxBuffer: 64 * 1024 * 1024 });
    } catch (err) {
      console.error(`the duel did not finish: ${err.signal ? `${diedFrom(err.signal, out)}\n` : ''}${err.message}`);
      return 1;
    }
    const result = JSON.parse(fs.readFileSync(out, 'utf8'));
    console.log(report(opts.bot, result).join('\n'));
    if (opts.jsonOut) fs.writeFileSync(opts.jsonOut, JSON.stringify({ bot: opts.bot, ...result }, null, 2) + '\n');
    return 0;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  if (argv[0] === '--play') {
    // The engine keeps the process alive and replaces the console, so a duel gets a process of its own.
    const [, a, b, ticks, seed, safe, out] = argv;
    const { error } = globalThis.console;
    duel([a, b].map((d) => path.resolve(d)), { ticks: Number(ticks), seed, safe: Number(safe) }).then(
      (result) => { fs.writeFileSync(out, JSON.stringify(result)); process.exit(0); },
      (err) => { error(err); process.exit(1); },
    );
  } else main(argv).then((code) => (process.exitCode = code));
}

module.exports = { SAFE_MODE, control, parse, playArgs, report, winner };
