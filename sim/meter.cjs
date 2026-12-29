// Measures what a colony spends and what stops it: the actions it is charged for, its CPU, and invaders next door.

// Intents the engine doesn't charge for.
const FREE = ['say', 'pull'];

const fs = require('node:fs');
const path = require('node:path');
/**
 * The actions of one tick, counted like intentsCount in @screeps/driver/lib/runtime/make.js, which isn't exported. The
 * engine charges 0.2 CPU for each. A tick it skips, because the bucket is empty, has no list.
 * @param {Object<string, Object<string, any>>} [intentsList]
 * @param {string} [only] count the intents of this name alone
 */
function countActions(intentsList, only) {
  let count = 0;
  eachAction(intentsList, (id, name, n) => {
    if (!only || name === only) count += n;
  });
  return count;
}

/**
 * Calls `found` with the object id, name and number of every intent that the engine charges for.
 * @param {Object<string, Object<string, any>> | undefined} intentsList
 * @param {(id: string, name: string, n: number) => void} found
 */
function eachAction(intentsList, found) {
  for (const [id, intents] of Object.entries(intentsList || {})) {
    for (const [name, value] of Object.entries(intents)) {
      if (!FREE.includes(name)) found(id, name, Array.isArray(value) ? value.length : 1);
    }
  }
}

const TOP_ROLES = 5; // as many as `actionsByRole` of a RESULT line has: the Benchmark's notices have little room

/**
 * Who the actions are charged to. Intents name objects by id, so call `count` with every intentsList, and `creeps` with
 * the colony's creeps and Memory now and then: a creep that died keeps its role. Roles are looked up only at the end.
 * A creep without a role is `unknown`, and what is no creep (spawns, towers, links, the room) is `other`.
 */
function watchActions() {
  const byId = new Map(); // id -> { intent name: count }
  const roles = new Map(); // creep id -> role
  // { role: { intent name: count } }, for all of the run.
  const byRole = () => {
    const sums = {};
    for (const [id, actions] of byId) {
      const sum = (sums[roles.get(id) || 'other'] ||= {});
      for (const [name, n] of Object.entries(actions)) sum[name] = (sum[name] || 0) + n;
    }
    return sums;
  };
  const total = (actions) => Object.values(actions).reduce((a, b) => a + b, 0);
  const largest = () => Object.entries(byRole()).map(([role, actions]) => ({ role, total: total(actions), actions })).sort((a, b) => b.total - a.total);
  return {
    count(intentsList) {
      eachAction(intentsList, (id, name, n) => {
        const actions = byId.get(id) || {};
        byId.set(id, actions);
        actions[name] = (actions[name] || 0) + n;
      });
    },
    creeps(creeps, { creeps: memory = {} } = {}) {
      for (const { _id, name } of creeps) {
        const role = memory[name]?.role;
        if (role || !roles.has(_id)) roles.set(_id, role || 'unknown');
      }
    },
    /** Actions per tick of the five largest roles, largest first, without `other`. @param {number} ticks */
    top: (ticks) => Object.fromEntries(largest().filter(({ role }) => role !== 'other').slice(0, TOP_ROLES)
      .map((r) => [r.role, Number((r.total / ticks).toFixed(2))])),
    /** A table of every role's actions per tick, split by intent. @param {number} ticks */
    lines(ticks) {
      const rows = largest();
      const per = (n) => (n / ticks).toFixed(3);
      return [
        'Actions per tick by role',
        ...rows.map((r) => `  ${r.role.padEnd(16)}${per(r.total).padStart(8)}  ${Object.entries(r.actions).sort((a, b) => b[1] - a[1]).map(([name, n]) => `${name} ${per(n)}`).join(', ')}`),
        `  ${'actions per tick'.padEnd(16)}${per(rows.reduce((sum, r) => sum + r.total, 0)).padStart(8)}`,
      ];
    },
  };
}

const ACTION_CPU = 0.2; // what the engine charges for each action
// The bot's own JavaScript, per creep and tick. A guess that keeps the bucket the same on every machine: the live colony
// uses 0.267 CPU per creep (#48, 32 to 50 creeps), of which the 0.83 actions per creep of a run with two rooms are 0.167.
const CREEP_CPU = 0.1;
const BUCKET_SIZE = 10000;
const LOW_BUCKET = 5000; // a bucket below this counts in `lowBucketTicks`
const MIN_BUCKET = 1000; // a run whose bucket falls below this fails: the live server would cut its ticks

/** Whether the lowest bucket of a run is high enough to pass. @param {number} bucketMin */
const bucketOk = (bucketMin) => bucketMin >= MIN_BUCKET;

/**
 * The bucket after a tick: the limit comes in, and the actions and creeps go out, rounded up as the driver does.
 * @param {number} bucket before the tick @param {number} limit CPU per tick
 */
function nextBucket(bucket, limit, actions, creeps) {
  // toFixed, because 0.2 * 3 + 0.1 * 4 is a hair over 1.
  const used = Math.ceil(Number((ACTION_CPU * actions + CREEP_CPU * creeps).toFixed(6)));
  return Math.max(0, Math.min(BUCKET_SIZE, bucket + limit - used));
}

/**
 * Makes the bot's CPU bucket repeat. The driver charges it the time the code took, which depends on the machine, so after
 * every tick this sets it from the bot's actions and creeps. A tick that the engine cut because its time ran out keeps
 * the driver's value: an endless loop has no actions and would cost nothing. `afterTick` holds one function, so the one
 * before is kept. Call it once, before the server starts. Returns { cutTicks }, the ticks cut so far.
 */
async function addBucket(server, bot) {
  // Loaded here, because the server sets it up.
  const { config } = require('@screeps/driver');
  const { db } = server.common.storage;
  const { cpu: limit, cpuAvailable } = await db.users.findOne({ _id: bot.id });
  let bucket = cpuAvailable;
  let actions = 0;
  let cut = false;
  const seen = { cutTicks: 0 };
  config.on('runnerLoopStage', (stage, result) => {
    // A raider and a rival run too. A tick that the engine skipped has no name, and costs no actions.
    if (stage !== 'saveResultStart' || !result || result.username !== bot.username) return;
    actions += countActions(result.intentsList);
    // The engine words it in two ways, by where the time ran out.
    cut ||= /Script execution timed out|CPU time limit reached/.test(String(result.error));
  });
  const before = server.afterTick;
  server.afterTick = async () => {
    if (before) await before();
    if (cut) {
      seen.cutTicks++;
      bucket = Math.max(0, Math.min(BUCKET_SIZE, await bot.cpuAvailable));
    } else {
      // Counted by the database, which is much cheaper than reading the creeps.
      const creeps = await db['rooms.objects'].count({ $and: [{ user: bot.id }, { type: 'creep' }] });
      bucket = nextBucket(bucket, limit, actions, creeps);
    }
    await db.users.update({ _id: bot.id }, { $set: { cpuAvailable: bucket } });
    actions = 0;
    cut = false;
  };
  return seen;
}

/**
 * Follows `hostile` in Memory.remote[home][room], which the colony sets while a neighbor room is closed to it. Call
 * `read` with Memory after every tick. A raid is a room that closes. What is closed at the start is no new raid.
 */
function watchRemote(memory) {
  const closedIn = ({ remote } = {}) =>
    Object.entries(remote || {}).flatMap(([home, rooms]) =>
      Object.entries(rooms || {}).filter(([, record]) => record && record.hostile).map(([name]) => `${home}/${name}`));
  let before = closedIn(memory);
  const seen = { remoteRaids: 0, closedTicks: 0 };
  return {
    seen,
    read(now) {
      const closed = closedIn(now);
      seen.remoteRaids += closed.filter((name) => !before.includes(name)).length;
      seen.closedTicks += closed.length;
      before = closed;
    },
  };
}

/**
 * Splits the ticks watchRemote counts as closed by why: invaders (source keepers too), a player who hurt one of ours
 * or one who didn't. Call `read` with Memory, the armed creeps of others by room, as
 * `{ id, npc }`, and the game time. While nobody is there, the last reason goes on.
 */
function watchReasons() {
  const last = new Map();
  const seen = { invaders: 0, hurt: 0, unhurt: 0 };
  return {
    seen,
    read({ remote } = {}, armed = {}, time = 0) {
      for (const [home, rooms] of Object.entries(remote || {})) {
        for (const [name, record] of Object.entries(rooms || {})) {
          const key = `${home}/${name}`;
          if (!record || !record.hostile) {
            last.delete(key);
            continue;
          }
          const there = armed[name] || [];
          const hurtUs = (id) => (record.hurtBy || {})[id] > time;
          let reason = last.get(key) || 'unhurt';
          if (there.some((c) => c.npc)) reason = 'invaders';
          else if (there.length) reason = there.some((c) => hurtUs(c.id)) ? 'hurt' : 'unhurt';
          last.set(key, reason);
          seen[reason]++;
        }
      }
    },
  };
}

/**
 * How the rooms were held. Call `read` with their controllers, the game time and the ticks the sample stands for. `seen`
 * has per room [ticks ours, ticks others', times lost]. An owner holds a room, as does a reservation that still runs.
 * Lost is a room whose last holder was ours and whose next one is somebody else, with or without a gap in between.
 */
function watchHeld(rooms, ours) {
  const seen = Object.fromEntries([...rooms].sort().map((room) => [room, [0, 0, 0]]));
  const last = {};
  return {
    seen,
    read(controllers, now, ticks = 1) {
      for (const { room, user, reservation } of controllers) {
        const holder = user || (reservation && reservation.endTime > now ? reservation.user : null);
        if (!seen[room] || !holder) continue;
        const mine = holder === ours;
        seen[room][mine ? 0 : 1] += ticks;
        if (last[room] && !mine) seen[room][2]++;
        last[room] = mine;
      }
    },
  };
}

/**
 * Splits the ticks watchRemote counts as closed by where the fighters of that home are: one is in the room, one is alive
 * or spawning elsewhere, or there is none. Call `read` with Memory and our creeps.
 */
function watchFighters() {
  const seen = { there: 0, coming: 0, none: 0 };
  return {
    seen,
    read({ remote, creeps: memory = {} } = {}, creeps = []) {
      for (const [home, rooms] of Object.entries(remote || {})) {
        const fighters = creeps.filter((c) => memory[c.name]?.role === 'fighter' && memory[c.name].home === home);
        for (const [name, record] of Object.entries(rooms || {})) {
          if (!record || !record.hostile) continue;
          seen[fighters.some((c) => !c.spawning && c.room === name) ? 'there' : fighters.length ? 'coming' : 'none']++;
        }
      }
    },
  };
}

const MAX_FIGHTERS = 2; // as in src/fighter.js, like the two below and FIGHT_TICKS of src/remote.js
const FIGHT_TICKS = 200;
const RETRY_TICKS = 500; // the count of a src/ that keeps `foughtAt` starts again after this

/**
 * Loads `fighter.js` of the `src/` that is played, to ask it whether any body wins. `game.time` is its `Game.time`.
 * @param {string} srcDir
 */
function loadFighter(srcDir) {
  const constants = require('@screeps/common/lib/constants');
  const game = { time: 0 };
  const cache = {};
  const load = (name) => {
    if (cache[name]) return cache[name].exports;
    const module = (cache[name] = { exports: {} });
    const code = fs.readFileSync(path.join(srcDir, `${name}.js`), 'utf8');
    new Function('module', 'exports', 'require', 'Game', ...Object.keys(constants), `{\n${code}\n}`)(module, module.exports, load, game, ...Object.values(constants));
    return module.exports;
  };
  return { fighter: load('fighter'), game };
}

/**
 * Why a closed room has no fighter: the first of these that holds. `homes` are our rooms, `capacity` the energy capacity
 * of the record's home. In a duel there is one home, so "the other home keeps the room" doesn't come up.
 * @returns {'unhurt' | 'taken' | 'noWay' | 'noBody' | 'usedUp' | 'notSeen' | 'notOrdered'}
 */
function whyNone(rooms, record, { fighter, game }, capacity, time, homes = []) {
  const { threat, via } = record;
  if (threat && !threat.hurt) return 'unhurt';
  if (record.taken) return 'taken';
  const near = via && rooms[via];
  const shut = near && (near.hostile || !near.seen || (near.taken && near.claimed !== false && !homes.includes(via)));
  if (shut || !Object.values(record.sources || {}).some((s) => s.distance)) return 'noWay';
  // `null` is a crowd that nobody goes to. Without the key the enemy left, and the room waits to be looked at again.
  if (threat === undefined) return 'notSeen';
  game.time = time;
  const fresh = { threat, fighters: 0 };
  if (!threat || (!fighter.wanted(fresh, capacity) && !fighter.pairBody?.(fresh, capacity))) return 'noBody';
  if ((record.fighters || 0) >= MAX_FIGHTERS && !(time >= record.foughtAt + RETRY_TICKS)) return 'usedUp';
  return time > record.hostile + FIGHT_TICKS ? 'notSeen' : 'notOrdered';
}

/**
 * Splits the `none` ticks of watchFighters by why (whyNone), and counts the fighters ordered: alone, or in pairs against a
 * player or against invaders. Call `read` with Memory, our creeps, the energy capacity of a home by name and the time.
 */
function watchOrders(src) {
  const why = { unhurt: 0, taken: 0, noWay: 0, noBody: 0, usedUp: 0, notSeen: 0, notOrdered: 0 };
  const orders = { single: 0, pairsPlayer: 0, pairsInvader: 0 };
  const known = new Set();
  return {
    why,
    orders,
    read({ remote = {}, creeps: memory = {} } = {}, creeps = [], capacity = () => 0, time = 0) {
      for (const [name, { role, home, room, pair, second }] of Object.entries(memory)) {
        if (role !== 'fighter' || known.has(name)) continue;
        known.add(name);
        const record = remote[home]?.[room];
        if (!pair) orders.single++;
        else if (!second) orders[record?.hurtBy?.[record.threat?.id] ? 'pairsPlayer' : 'pairsInvader']++;
      }
      for (const [home, rooms] of Object.entries(remote)) {
        if (creeps.some((c) => memory[c.name]?.role === 'fighter' && memory[c.name].home === home)) continue;
        for (const record of Object.values(rooms || {})) {
          if (record?.hostile) why[whyNone(rooms, record, src, capacity(home), time, Object.keys(remote))]++;
        }
      }
    },
  };
}

/**
 * When things happened: the tick at which `home` reached each level, and the tick at which each further room was
 * claimed. Call `read` with the controllers the colony owns, in all rooms, and the ticks of the run so far. What the run
 * starts with, in `atStart`, is not listed, and a level or room lost and won again keeps its first tick.
 */
function watchGrowth(home, atStart) {
  const startLevel = atStart.find((c) => c.room === home)?.level || 0;
  const had = new Set(atStart.map((c) => c.room));
  const levelAt = {};
  const roomsAt = {};
  return {
    read(controllers, tick) {
      for (const { room, level } of controllers) {
        if (room === home) {
          for (let l = startLevel + 1; l <= level; l++) levelAt[l] ??= tick;
        } else if (!had.has(room)) roomsAt[room] ??= tick;
      }
    },
    // An empty one is left out: the Benchmark's notices have little room.
    result: () => ({ ...(Object.keys(levelAt).length && { levelAt }), ...(Object.keys(roomsAt).length && { roomsAt }) }),
  };
}

const CURVE_EVERY = 10000;
const CURVE_OVER = 20000; // a run no longer than this has no curve

/** Whether `energyAt` takes an entry at this tick of a run of `ticks`. @param {number} tick @param {number} ticks */
const onCurve = (tick, ticks) => ticks > CURVE_OVER && tick % CURVE_EVERY === 0;

const LATE_MARGIN = 50; // ticks a miner gets on top of its walk: it spawns beside the drop spot, not on it

/** Ticks a body needs for a tile of plain: an empty `CARRY` weighs nothing, and a `MOVE` takes 2 of fatigue a tick. */
function pace(body) {
  const move = body.filter((p) => p.type === 'move').length;
  const weight = body.filter((p) => p.type !== 'move' && p.type !== 'carry').length;
  return Math.max(1, Math.ceil(weight / (move || 1)));
}

/**
 * Ticks a body needs for the way to a source. `distance` is the mean of the way out and back, and a `WORK` is slow in
 * swamp on the way out too, so this goes by the cost of the path: `2 * distance` less its tiles.
 */
function wayTicks({ distance, path }, body) {
  const tiles = (path || []).reduce((n, [, digits]) => n + digits.length / 4, 0);
  return (tiles ? 2 * distance - tiles : distance) * pace(body);
}

/**
 * The mined, open neighbor sources that wait for a miner that should be there: one has a living `remoteMiner`, none of
 * its miners is beside it, and one of them has had longer than its way takes. `creeps` are the world's. A miner of a
 * room that was closed went home, so its time starts when the room opens again: `seen` keeps that between calls.
 */
function lateSources(memory, creeps, time, seen = { shut: new Set(), opened: {} }) {
  const byName = new Map(creeps.map((c) => [c.name, c]));
  const miners = {};
  for (const [name, { role, home, room, source }] of Object.entries(memory.creeps || {})) {
    const creep = byName.get(name);
    // A creep that is still spawning has no age.
    if (role !== 'remoteMiner' || !creep || creep.spawning || !creep.ageTime) continue;
    (miners[`${home} ${room} ${source}`] ||= []).push(creep);
  }
  let late = 0;
  for (const [key, own] of Object.entries(miners)) {
    const [home, room, id] = key.split(' ');
    const rooms = (memory.remote || {})[home] || {};
    const record = rooms[room];
    const source = record?.sources?.[id];
    const via = record?.via && rooms[record.via];
    const name = `${home}/${room}`;
    if (!record || record.taken || record.hostile || via?.hostile || (via?.taken && via.claimed !== false)) {
      seen.shut.add(name);
      continue;
    }
    if (seen.shut.delete(name)) seen.opened[name] = time;
    if (!source?.distance) continue;
    if (own.some((c) => c.room === room && Math.max(Math.abs(c.x - source.x), Math.abs(c.y - source.y)) <= 1)) continue;
    const since = (c) => Math.max(c.ageTime - 1500, seen.opened[name] || 0);
    if (own.some((c) => time - since(c) > wayTicks(source, c.body) + LATE_MARGIN)) late++;
  }
  return late;
}

/**
 * What the spawn of `home` is busy with. Call `read` with Memory and the colony's creeps, then `result` with the ticks
 * of the run, and `read` also with the number of spawns in `home`: `spawnBusy` is the share of their time, the mean over
 * them. A creep of home's counts its parts once, when first seen, and its renewals as they happen. `known` are the names ordered before the run.
 */
function watchSpawn(home, known) {
  const seen = new Set(known);
  const parts = {};
  const ages = {};
  let renewed = 0;
  let busy = 0;
  let samples = 0;
  return {
    read({ creeps: memory = {} } = {}, creeps = [], spawns = 1) {
      samples++;
      // A spawn makes one creep at a time.
      const making = creeps.filter((c) => c.spawning && c.room === home).length;
      busy += Math.min(making, spawns) / (spawns || 1);
      // Only renewing moves a creep's `ageTime` later, by floor(600 / parts) each time.
      for (const { name, room, body, ageTime } of creeps) {
        if (!ageTime) continue;
        if (ageTime > ages[name] && (memory[name]?.home || room) === home) renewed += (ageTime - ages[name]) / Math.floor(600 / body.length);
        ages[name] = ageTime;
      }
      for (const { name, room, body } of creeps) {
        if (seen.has(name)) continue;
        seen.add(name);
        const { role = 'unknown', home: from = room } = memory[name] || {};
        // A scout may have left home before the first sample, so its memory says more than its room.
        if (from === home) parts[role] = (parts[role] || 0) + body.length;
      }
    },
    result: (ticks) => ({
      spawnBusy: Number((busy / (samples || 1)).toFixed(2)),
      // Ticks the spawn renewed, which `spawnBusy` doesn't count.
      renewTicks: Math.round(renewed),
      // Per 1,000 ticks.
      spawnParts: Object.fromEntries(Object.entries(parts).map(([role, n]) => [role, Math.round((1000 * n) / ticks)]).filter(([, n]) => n > 0)),
    }),
  };
}

/**
 * Starts measuring. Call it after the server has started and after any warm-up, then `tick` after every tick with
 * Memory, and with `sample` for the ticks whose CPU goes into the mean. `home` is the room whose spawn is measured.
 * `neighbors` are its neighbor rooms, whose controllers are read every `every` ticks for `held`. The colony's own
 * controllers are read every 10th tick, in all rooms, for `levelAt` and `roomsAt`. With `byRole` the result also has
 * `actionsByRole`.
 */
async function startMeter(bot, server, home, { neighbors = [], every = 10, byRole = false } = {}) {
  // Loaded here, because the server sets it up.
  const { config } = require('@screeps/driver');
  const atStart = JSON.parse((await bot.memory) || '{}');
  const own = () => server.common.storage.db['rooms.objects'].find({ $and: [{ type: 'controller' }, { user: bot.id }] });
  const ownCreeps = () => server.common.storage.db['rooms.objects'].find({ $and: [{ type: 'creep' }, { user: bot.id }] });
  const charged = watchActions();
  // Those of a warm-up, which may die before the first sample.
  charged.creeps(await ownCreeps(), atStart);
  const growth = watchGrowth(home, await own());
  const remote = watchRemote(atStart);
  const held = watchHeld(neighbors, bot.id);
  const spawn = watchSpawn(home, Object.keys(atStart.creeps || {}));
  const cpu = [];
  let actions = 0;
  let moves = 0;
  let ticks = 0;
  let lateMinerTicks = 0;
  let lowBucketTicks = 0;
  const miners = { shut: new Set(), opened: {} };
  let bucketMin = await bot.cpuAvailable;
  config.on('runnerLoopStage', (stage, result) => {
    if (stage !== 'saveResultStart') return;
    actions += countActions(result && result.intentsList);
    moves += countActions(result && result.intentsList, 'move');
    charged.count(result && result.intentsList);
  });
  return {
    async tick(memory, sample) {
      ticks++;
      remote.read(memory);
      if (neighbors.length && ticks % every === 0) {
        const controllers = await server.common.storage.db['rooms.objects'].find({ $and: [{ type: 'controller' }, { room: { $in: neighbors } }] });
        held.read(controllers, await server.world.gameTime, every);
      }
      // Every 10th tick is enough, and counts for 10: reading all creeps on every tick would slow the benchmark.
      if (ticks % 10 === 0) {
        const creeps = await ownCreeps();
        charged.creeps(creeps, memory);
        const spawns = await server.common.storage.db['rooms.objects'].find({ $and: [{ type: 'spawn' }, { user: bot.id }, { room: home }] });
        spawn.read(memory, creeps, spawns.length);
        lateMinerTicks += 10 * lateSources(memory, creeps, await server.world.gameTime, miners);
        growth.read(await own(), ticks);
      }
      const bucket = await bot.cpuAvailable;
      bucketMin = Math.min(bucketMin, bucket);
      if (bucket < LOW_BUCKET) lowBucketTicks++;
      if (sample && memory.stats) cpu.push(memory.stats.cpu);
    },
    result: () => ({
      actionsPerTick: Number((actions / ticks).toFixed(3)),
      movesPerTick: Number((moves / ticks).toFixed(3)),
      ...(byRole && { actionsByRole: charged.top(ticks) }),
      cpuMean: Number((cpu.reduce((a, b) => a + b, 0) / (cpu.length || 1)).toFixed(2)),
      bucketMin: Math.floor(bucketMin),
      lowBucketTicks,
      ...remote.seen,
      ...(neighbors.length && { held: held.seen }),
      lateMinerTicks,
      ...spawn.result(ticks),
      ...growth.result(),
    }),
  };
}

module.exports = { CURVE_EVERY, loadFighter, addBucket, bucketOk, countActions, lateSources, nextBucket, onCurve, startMeter, watchActions, watchFighters, watchGrowth, watchHeld, watchOrders, watchReasons, watchRemote, watchSpawn };
