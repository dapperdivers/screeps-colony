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
function nextBucket(bucket, limit, actions, creeps, saved = 0) {
  // toFixed, because 0.2 * 3 + 0.1 * 4 is a hair over 1.
  const used = Math.ceil(Number((ACTION_CPU * actions + CREEP_CPU * creeps).toFixed(6)));
  return Math.max(0, Math.min(BUCKET_SIZE, bucket + limit - Math.max(0, used - saved)));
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
  // Lab only: `const SAVED_CPU = n` in the code under test makes every tick n CPU cheaper, as if its JavaScript were faster.
  let saved = 0;
  let ticks = 0;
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
      if (ticks++ % 50 === 0) {
        const code = await db['users.code'].findOne({ $and: [{ user: bot.id }, { activeWorld: true }] }) || await db['users.code'].findOne({ user: bot.id });
        saved = Number(JSON.stringify(code?.modules ?? '').match(/SAVED_CPU = (\d+)/)?.[1] ?? 0);
        if (ticks % 1000 === 1) console.log(`saved cpu ${saved}`);
      }
      bucket = nextBucket(bucket, limit, actions, creeps, saved);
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
 * `add` follows one more room from the next `read` on. With `tick`, the ticks of the run so far, `reservedAt` has the
 * first one at which we reserved each room.
 */
function watchHeld(rooms, ours) {
  const seen = Object.fromEntries([...rooms].sort().map((room) => [room, [0, 0, 0]]));
  const reservedAt = {};
  const last = {};
  return {
    seen,
    reservedAt,
    add(room) {
      seen[room] ||= [0, 0, 0];
    },
    read(controllers, now, ticks = 1, tick = undefined) {
      for (const { room, user, reservation } of controllers) {
        const holder = user || (reservation && reservation.endTime > now ? reservation.user : null);
        if (!seen[room] || !holder) continue;
        const mine = holder === ours;
        seen[room][mine ? 0 : 1] += ticks;
        if (mine && !user && tick !== undefined) reservedAt[room] ??= tick;
        if (last[room] && !mine) seen[room][2]++;
        last[room] = mine;
      }
    },
  };
}

/**
 * The energy mined, as what the sources lose from one tick to the next. Call `read` with every source after every tick.
 * What is mined in the tick a source fills up again is missed: one of 300. `mined` is by room.
 */
function watchMined() {
  const last = new Map(); // source id -> { energy, capacity }
  /** @type {Record<string, number>} */
  const mined = {};
  return {
    mined,
    total: () => Object.values(mined).reduce((a, b) => a + b, 0),
    read(sources) {
      for (const { _id, room, energy, energyCapacity: capacity } of sources) {
        const before = last.get(_id);
        last.set(_id, { energy, capacity });
        // A reservation that ended takes energy away too.
        if (before && before.energy > energy && before.capacity <= capacity) mined[room] = (mined[room] || 0) + before.energy - energy;
      }
    },
  };
}

const KEEPERS = '3'; // the user id of the source keepers in the engine
const NEAR_KEEPER = 4; // tiles: a keeper reaches 3, and its prey may have taken a step

/**
 * Who dies in a room of source keepers. Call `read` with the creeps in it, those of ours in every room and the game time
 * after every tick. A keeper that is gone before its time was killed: the engine lets it live 1,500 ticks. Ours are lost
 * when they are gone before their time, last seen near a keeper.
 */
function watchKeepers(ours) {
  let before = [];
  const seen = { keepersKilled: 0, keeperLosses: 0 };
  return {
    seen,
    read(creeps, own, time) {
      const names = new Set(creeps.filter((c) => c.user === KEEPERS).map((c) => c.name));
      const alive = new Set(own.map((c) => c._id));
      const guards = before.filter((c) => c.user === KEEPERS);
      seen.keepersKilled += guards.filter((c) => !names.has(c.name) && c.ageTime > time + 1).length;
      const near = (c) => guards.some((g) => Math.max(Math.abs(g.x - c.x), Math.abs(g.y - c.y)) <= NEAR_KEEPER);
      seen.keeperLosses += before.filter((c) => c.user === ours && !alive.has(c._id) && c.ageTime > time + 1 && near(c)).length;
      before = creeps;
    },
  };
}

/** What is kept of a row of `Memory.stats.totals.remote`, in the order of `remote` in a RESULT line. */
const REMOTE_KEYS = ['sources', 'mined', 'lapsed', 'closed', 'unreserved', 'onWay', 'none'];

/**
 * How much the colony's own totals of energy and remote rooms (src/totals.js) grow. Call `read` with Memory after every
 * tick; `atStart` is Memory before the first. A row that begins later counts from 0, one with a new `since` started again,
 * and one that goes keeps what it had. The result is empty for a colony that has no such totals.
 */
function watchTotals(atStart) {
  const seen = new Map(); // room or 'harvested' -> { since, last, sum }
  let rows = false;
  const add = (key, since, now, fresh) => {
    const old = seen.get(key);
    const from = old && old.since === since ? old.last : now.map((n) => (fresh ? n : 0));
    seen.set(key, { since, last: now, sum: now.map((n, i) => (old ? old.sum[i] : 0) + n - from[i]) });
  };
  const read = ({ stats } = {}, fresh = false) => {
    const { since, harvested, remote } = stats?.totals || {};
    if (harvested) add('harvested', since, [harvested.home, harvested.remote], fresh);
    if (!remote) return;
    rows = true;
    for (const [room, row] of Object.entries(remote)) {
      add(room, row.since, REMOTE_KEYS.slice(1).map((key) => row[key]), fresh);
      seen.get(room).sources = row.sources;
    }
  };
  read(atStart, true);
  return {
    read: (memory) => read(memory),
    /** @param {number} ticks */
    result(ticks) {
      const { sum } = seen.get('harvested') || {};
      const per = (n) => Number((n / ticks).toFixed(2));
      const remote = [...seen].filter(([key, row]) => key !== 'harvested' && row.sum.some(Boolean)).sort();
      return {
        ...(sum && { minedHome: per(sum[0]), minedAway: per(sum[1]) }),
        ...(rows && { remote: Object.fromEntries(remote.map(([room, row]) => [room, [row.sources, ...row.sum]])) }),
      };
    },
  };
}

const HAULS = ['hauler', 'remoteHauler', 'carrier'];

/** The CARRY parts of all creeps that haul. @param {{ name: string, body: { type: string }[] }[]} creeps */
function carryOf(creeps, { creeps: memory = {} } = {}) {
  const hauls = creeps.filter(({ name }) => HAULS.includes(memory[name]?.role));
  return hauls.reduce((n, { body }) => n + body.filter((p) => p.type === 'carry').length, 0);
}

const ROOM_SIZE = 50;

/** The place of a room in the world, east and south counting up. */
function roomPlace(name) {
  const [, we, x, ns, y] = /^([WE])(\d+)([NS])(\d+)$/.exec(name);
  return [we === 'W' ? -x - 1 : Number(x), ns === 'N' ? -y - 1 : Number(y)];
}

/**
 * The rooms of `terrains` ({ name: terrain }) that `room` has an exit to: a tile of the shared edge that is no wall on
 * either side. Two rooms can touch without a way between them.
 */
function exitsOf(terrains, room) {
  const [x, y] = roomPlace(room);
  const open = (name, tx, ty) => !(Number(terrains[name][ty * ROOM_SIZE + tx]) & 1);
  const end = ROOM_SIZE - 1;
  return Object.keys(terrains).filter((name) => {
    const [ox, oy] = roomPlace(name);
    const [dx, dy] = [ox - x, oy - y];
    if (Math.abs(dx) + Math.abs(dy) !== 1) return false;
    for (let i = 0; i < ROOM_SIZE; i++) {
      const [mine, theirs] = dx ? [[dx > 0 ? end : 0, i], [dx > 0 ? 0 : end, i]] : [[i, dy > 0 ? end : 0], [i, dy > 0 ? 0 : end]];
      if (terrains[room] && open(room, ...mine) && open(name, ...theirs)) return true;
    }
    return false;
  });
}

/** The rooms with an exit to `home` (`beside`), and those with an exit to one of these (`behind`). */
function roomsAround(terrains, home) {
  const beside = exitsOf(terrains, home);
  const behind = [...new Set(beside.flatMap((room) => exitsOf(terrains, room)))].filter((room) => room !== home && !beside.includes(room));
  return { beside, behind };
}

/** All the energy a controller has had since level 1: the cost of its levels and its progress. */
function energyInto(level, progress = 0) {
  const { CONTROLLER_LEVELS } = require('@screeps/common/lib/constants');
  let sum = progress || 0;
  for (let l = 1; l < level; l++) sum += CONTROLLER_LEVELS[l];
  return sum;
}

const TOP_LEVEL = 8; // its controller shows no progress
const SMALL_SPAWN = 650; // the capacities an entry of `homes` notes the tick of; `full` and `less50` count from the first
const LARGE_SPAWN = 800;

/**
 * One entry per home. `add` a room when it is ours first, with the energy its controller had then, as energyInto counts
 * it. Call `update` with `Memory.stats.rooms` after every tick, and `sample` every few ticks with Memory, our creeps,
 * the number of spawns by room and the ticks of the run so far. `full` and `less50` are the shares of the samples with a
 * capacity of 650 or more in which spawn and extensions were full, and held exactly 50 less.
 */
function watchHomes(known) {
  const homes = new Map();
  return {
    homes,
    add(room, start = 0) {
      if (!homes.has(room)) homes.set(room, { spawn: watchSpawn(room, known), start, total: start, samples: 0, full: 0, less50: 0 });
    },
    update(rooms = {}) {
      for (const [room, home] of homes) {
        const row = rooms[room];
        if (!row) continue;
        Object.assign(home, { level: row.rcl, capacity: row.capacity, total: energyInto(row.rcl, row.progress) });
      }
    },
    sample(memory, creeps, spawns, tick) {
      for (const [room, home] of homes) {
        home.spawn.read(memory, creeps, spawns[room] || 0);
        const row = memory.stats?.rooms?.[room];
        if (!row) continue;
        if (row.capacity >= SMALL_SPAWN) {
          home.at650 ??= tick;
          home.samples++;
          if (row.energy >= row.capacity) home.full++;
          if (row.energy === row.capacity - 50) home.less50++;
        }
        if (row.capacity >= LARGE_SPAWN) home.at800 ??= tick;
      }
    },
    /** `colony` is all the energy of the run: a home at level 8 gets what the others didn't, if it is the only one. */
    result(colony) {
      const all = [...homes.values()];
      const top = all.filter((h) => h.level === TOP_LEVEL);
      const others = all.filter((h) => h.level !== TOP_LEVEL).reduce((sum, h) => sum + h.total - h.start, 0);
      const energy = (home) => {
        if (home.level !== TOP_LEVEL) return home.total - home.start;
        return top.length === 1 && colony !== undefined ? Math.round(colony - others) : undefined;
      };
      const share = (n, of) => Number((n / of).toFixed(3));
      return Object.fromEntries([...homes].map(([room, home]) => [room, {
        level: home.level,
        capacity: home.capacity,
        ...(energy(home) !== undefined && { energy: energy(home) }),
        spawnBusy: home.spawn.result(1).spawnBusy,
        ...(home.at650 !== undefined && { at650: home.at650 }),
        ...(home.at800 !== undefined && { at800: home.at800 }),
        ...(home.samples && { full: share(home.full, home.samples), less50: share(home.less50, home.samples) }),
      }]));
    },
  };
}

/**
 * Where the energy of the sources in our homes is not mined. Call `read` after every tick with the tick's intents, the
 * sources as they were before it, the homes, and `miners`, the id of the source of each of our miners by creep id. A
 * source that had energy and nobody harvested counts in its room: in `mending` where its miner repaired, else in
 * `unmined`. Each such tick is 10 energy that a miner of 5 WORK did not take. An empty source loses nothing.
 */
function watchLosses() {
  const seen = new Map(); // room -> { unmined, mending }
  return {
    of: (room) => seen.get(room) || { unmined: 0, mending: 0 },
    read(intents, sources, homes, miners) {
      const harvested = new Set();
      const mended = new Set();
      for (const [id, { harvest, repair }] of Object.entries(intents || {})) {
        if (harvest) harvested.add(harvest.id);
        if (repair && miners.has(id)) mended.add(miners.get(id));
      }
      for (const { _id, room, energy } of sources) {
        if (!homes.has(room) || !(energy > 0)) continue;
        const row = seen.get(room) || { unmined: 0, mending: 0 };
        seen.set(room, row);
        if (!harvested.has(_id)) row[mended.has(_id) ? 'mending' : 'unmined']++;
      }
    },
  };
}

const ROW_EVERY = 860; // about an hour of the official server, at 4.2 seconds a tick

/**
 * Rows like those of the live report (#48), one every ROW_EVERY ticks. Call `read` after every tick with the ticks of the
 * run so far, Memory and our creeps (needed only on the ticks `due` says). `start` has what energyInto counts for the
 * controllers we have at the start, by room. `controller` is the energy since the last row, left out at level 8, which
 * shows no progress.
 */
function watchRows(start = {}) {
  const before = { ...start };
  const rows = [];
  const due = (tick) => tick % ROW_EVERY === 0;
  return {
    rows,
    due,
    read(tick, memory, creeps = []) {
      if (!due(tick)) return;
      const roles = {};
      for (const { name } of creeps) {
        const role = memory.creeps?.[name]?.role || 'unknown';
        roles[role] = (roles[role] || 0) + 1;
      }
      const homes = {};
      for (const [room, { rcl, progress, energy, capacity }] of Object.entries(memory.stats?.rooms || {}).sort()) {
        const total = energyInto(rcl, progress);
        homes[room] = { level: rcl, energy, capacity, ...(rcl < TOP_LEVEL && { controller: total - (before[room] || 0) }) };
        before[room] = total;
      }
      rows.push({ tick, creeps: creeps.length, roles, homes });
    },
  };
}

/** The rows as lines of text. No line may look like a score to tools/notice.cjs, or the benchmark publishes it. */
function rowLines(rows) {
  return rows.map(({ tick, creeps, roles, homes }) => [
    `row ${tick}: creeps ${creeps} (${Object.entries(roles).sort().map(([role, n]) => `${role} ${n}`).join(', ')})`,
    ...Object.entries(homes).map(([room, h]) => `${room} L${h.level} ${h.energy}/${h.capacity} +${h.controller ?? '-'}`),
  ].join(' | '));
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
 * of the record's home. A room of ours counts as taken only while it isn't in the posture `defend` in `stats`, the rows
 * of Memory.stats.rooms: without a tower that shoots, a fighter is ordered for it (#252). In a duel there is one home, so "the other home keeps the room" doesn't come up.
 * `crowd` is more armed creeps than anybody goes to, so no bigger body would help there.
 * @returns {'unhurt' | 'taken' | 'noWay' | 'crowd' | 'noBody' | 'usedUp' | 'notSeen' | 'notOrdered'}
 */
function whyNone(rooms, record, { fighter, game }, capacity, time, homes = [], name = '', stats = {}) {
  const { threat, via } = record;
  if (threat && !threat.hurt) return 'unhurt';
  if (record.taken && !(homes.includes(name) && stats[name]?.posture === 'defend')) return 'taken';
  const near = via && rooms[via];
  const shut = near && (near.hostile || !near.seen || (near.taken && near.claimed !== false && !homes.includes(via)));
  if (shut || !Object.values(record.sources || {}).some((s) => s.distance)) return 'noWay';
  // Without the key the enemy left, and the room waits to be looked at again.
  if (threat === undefined) return 'notSeen';
  if (!threat) return 'crowd';
  game.time = time;
  // The whole record: whom a body is for can depend on more than the threat.
  const fresh = { ...record, fighters: 0 };
  if (!fighter.wanted(fresh, capacity) && !fighter.pairBody?.(fresh, capacity)) return 'noBody';
  if ((record.fighters || 0) >= MAX_FIGHTERS && !(time >= record.foughtAt + RETRY_TICKS)) return 'usedUp';
  return time > record.hostile + FIGHT_TICKS ? 'notSeen' : 'notOrdered';
}

/**
 * The raider in a room that no body beats, as `melee` or `shooter` and its `hits/damage/heal`. Of two, the first that
 * a fighter loses to alone.
 */
function unbeaten(record, { fighter, game }, capacity, time) {
  game.time = time;
  const { melee, shooter, ...threat } = record.threat;
  const kinds = Object.entries({ melee, shooter }).filter(([, enemy]) => enemy);
  const [kind, { hits, damage, heal }] = kinds.find(([key, enemy]) => !fighter.wanted({ ...record, fighters: 0, threat: { ...threat, [key]: enemy } }, capacity)) || kinds[0];
  return `${kind} ${hits}/${damage}/${heal}`;
}

const MOST_RAIDERS = 3; // of those nobody beats, in a report

/** The most frequent raiders of all these lists of `[raider, ticks]`, the most frequent first. */
function topRaiders(...lists) {
  const sum = new Map();
  for (const [raider, ticks] of lists.flat()) sum.set(raider, (sum.get(raider) || 0) + ticks);
  return [...sum].sort((a, b) => b[1] - a[1]).slice(0, MOST_RAIDERS);
}

/**
 * Splits the `none` ticks of watchFighters by why (whyNone), counts the raiders that no body beats, and counts the fighters ordered: alone, or in pairs against a
 * player or against invaders. Call `read` with Memory, our creeps, the energy capacity of a home by name and the time.
 */
function watchOrders(src) {
  const why = { unhurt: 0, taken: 0, noWay: 0, crowd: 0, noBody: 0, usedUp: 0, notSeen: 0, notOrdered: 0 };
  const orders = { single: 0, pairsPlayer: 0, pairsInvader: 0 };
  const known = new Set();
  const raiders = new Map();
  return {
    why,
    orders,
    raiders: () => topRaiders([...raiders]),
    read({ remote = {}, creeps: memory = {}, stats } = {}, creeps = [], capacity = () => 0, time = 0) {
      for (const [name, { role, home, room, pair, second }] of Object.entries(memory)) {
        if (role !== 'fighter' || known.has(name)) continue;
        known.add(name);
        const record = remote[home]?.[room];
        if (!pair) orders.single++;
        else if (!second) orders[record?.hurtBy?.[record.threat?.id] ? 'pairsPlayer' : 'pairsInvader']++;
      }
      for (const [home, rooms] of Object.entries(remote)) {
        if (creeps.some((c) => memory[c.name]?.role === 'fighter' && memory[c.name].home === home)) continue;
        for (const [name, record] of Object.entries(rooms || {})) {
          if (!record?.hostile) continue;
          const reason = whyNone(rooms, record, src, capacity(home), time, Object.keys(remote), name, stats?.rooms);
          why[reason]++;
          if (reason !== 'noBody') continue;
          const raider = unbeaten(record, src, capacity(home), time);
          raiders.set(raider, (raiders.get(raider) || 0) + 1);
        }
      }
    },
  };
}

/**
 * When things happened: the tick at which `home` reached each level, and the tick at which each further room was
 * claimed. Call `read` with the controllers the colony owns, in all rooms, and the ticks of the run so far. What the run
 * starts with, in `atStart`, is not listed, and a level or room lost and won again keeps its first tick.
 * `spawnsAt` is the tick at which each of those further rooms had its first spawn; `spawns` is how many each room has.
 * `others` has the levels each other home of the start reached, by room, and only those that reached one.
 */
function watchGrowth(home, atStart) {
  const startLevel = atStart.find((c) => c.room === home)?.level || 0;
  const had = new Set(atStart.map((c) => c.room));
  const levelAt = {};
  const roomsAt = {};
  const spawnsAt = {};
  const others = {};
  return {
    others,
    read(controllers, tick, spawns = {}) {
      for (const { room, level } of controllers) {
        if (room === home) {
          for (let l = startLevel + 1; l <= level; l++) levelAt[l] ??= tick;
        } else if (!had.has(room)) {
          roomsAt[room] ??= tick;
          if (spawns[room]) spawnsAt[room] ??= tick;
        } else for (let l = atStart.find((c) => c.room === room).level + 1; l <= level; l++) (others[room] ??= {})[l] ??= tick;
      }
    },
    // An empty one is left out: the Benchmark's notices have little room.
    result: () => ({ ...(Object.keys(levelAt).length && { levelAt }), ...(Object.keys(roomsAt).length && { roomsAt }), ...(Object.keys(spawnsAt).length && { spawnsAt }) }),
  };
}

/**
 * The raids on homes won during the run (#400): while armed hostiles are in one without a tower that can shoot, `ticks`
 * counts, and `died` how many of its creeps died before their time. `at` is the first such tick, and `safeModeAt` the one
 * in which its safe mode went on. Call `read` once per tick and room with what is in that room, all creeps of ours
 * (only needed when `armed` says so), Memory's creeps, the game's time and the ticks of the run.
 * @param {string} user ours
 */
function watchYoung(user) {
  const seen = {};
  const known = {}; // by room: creep id -> ageTime, while it is raided
  const armed = (objects) =>
    objects.some((o) => o.type === 'creep' && o.user !== user && (o.body || []).some((p) => p.hits > 0 && (p.type === 'attack' || p.type === 'ranged_attack'))) &&
    !objects.some((o) => o.type === 'tower' && o.user === user && (o.store?.energy || 0) >= 10);
  return {
    /** Whether the creeps of the colony are needed for this room. */
    raided: (room, objects) => armed(objects) || Boolean(known[room]),
    read(room, objects, ours, memory, time, tick) {
      const entry = () => (seen[room] ??= { ticks: 0, died: 0 });
      const controller = objects.find((o) => o.type === 'controller');
      if (controller?.safeMode > time) entry().safeModeAt ??= tick;
      const now = armed(objects);
      if (!now && !known[room]) return;
      const alive = new Map(ours.map((c) => [c._id, c]));
      for (const [id, age] of known[room] || []) if (!alive.has(id) && !(age <= time + 2)) entry().died++;
      if (!now) return void delete known[room];
      entry().ticks++;
      entry().at ??= tick;
      known[room] = new Map(ours.filter((c) => c.room === room || memory[c.name]?.base === room).map((c) => [c._id, c.ageTime]));
    },
    result: () => (Object.keys(seen).length ? { youngRaids: seen } : {}),
  };
}

/** `roomSources` of a result: how many sources each room of `roomsAt` has in the world, left out without one. */
function sourcesOf(roomsAt, sources) {
  return roomsAt ? { roomSources: Object.fromEntries(Object.keys(roomsAt).map((room) => [room, sources.filter((s) => s.room === room).length])) } : {};
}

/** `reservedAt` of a result: the rooms that never were ours, left out when empty. */
function reserved({ reservedAt }, homes) {
  const rooms = Object.entries(reservedAt).filter(([room]) => !homes.has(room)).sort();
  return rooms.length ? { reservedAt: Object.fromEntries(rooms) } : {};
}

/** `reservedShare`: the share of the run in which we reserved each room that never was ours, left out when empty. */
function shareOf(seen, homes, ticks) {
  const rooms = Object.entries(seen).filter(([room, [ours]]) => ours > 0 && !homes.has(room)).sort();
  return rooms.length ? { reservedShare: Object.fromEntries(rooms.map(([room, [ours]]) => [room, Number((ours / ticks).toFixed(2))])) } : {};
}

const CURVE_EVERY = 10000;
const CURVE_OVER = 20000; // a run no longer than this has no curve

/** Whether `energyAt` takes an entry at this tick of a run of `ticks`. @param {number} tick @param {number} ticks */
const onCurve = (tick, ticks) => ticks > CURVE_OVER && tick % CURVE_EVERY === 0;

const LAST_TICKS = 5000; // what `lastPerTick` is measured over

/**
 * { lastPerTick }, the energy into the controllers per tick of the last LAST_TICKS of a curve `{ step, energy }`, which
 * holds the energy since the start after every step. Empty when the curve is shorter than that.
 * @param {{ step: number, energy: number[] }} curve
 */
function lastPerTick({ step, energy }) {
  const steps = LAST_TICKS / step;
  if (energy.length < steps) return {};
  const before = energy.length > steps ? energy[energy.length - 1 - steps] : 0;
  return { lastPerTick: Number(((energy.at(-1) - before) / LAST_TICKS).toFixed(3)) };
}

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
 * `actionsByRole`. With more than one home the result has `homes`, `reservedAt`, and `held` also for the rooms behind
 * `home` and those around the other homes. `keepers` is the room of source keepers, if there is one. With `rows`, `rows()` has a row every 860 ticks.
 * With `homeLevels` an entry of `homes` has `levelAt` too, where that home had been ours from the start and reached a level.
 */
async function startMeter(bot, server, home, { neighbors = [], every = 10, byRole = false, rows = false, homeLevels = false, orders = null, keepers = null } = {}) {
  // Loaded here, because the server sets it up.
  const { config } = require('@screeps/driver');
  const atStart = JSON.parse((await bot.memory) || '{}');
  const allControllers = () => server.common.storage.db['rooms.objects'].find({ $and: [{ type: 'controller' }] });
  const mine = (controllers) => controllers.filter((c) => c.user === bot.id);
  const ownCreeps = () => server.common.storage.db['rooms.objects'].find({ $and: [{ type: 'creep' }, { user: bot.id }] });
  const charged = watchActions();
  // Those of a warm-up, which may die before the first sample.
  charged.creeps(await ownCreeps(), atStart);
  const first = await allControllers();
  const growth = watchGrowth(home, mine(first));
  // Read once: which rooms have a controller, and where the exits are.
  const claimable = new Set(first.map((c) => c.room));
  const terrains = neighbors.length
    ? Object.fromEntries((await server.common.storage.db['rooms.terrain'].find({})).map((t) => [t.room, t.terrain]))
    : {};
  const remote = watchRemote(atStart);
  const held = watchHeld(neighbors, bot.id);
  const young = watchYoung(bot.id);
  const known = Object.keys(atStart.creeps || {});
  const spawn = watchSpawn(home, known);
  const totals = watchTotals(atStart);
  const startEnergy = Object.fromEntries(mine(first).map((c) => [c.room, energyInto(c.level, c.progress)]));
  const homes = watchHomes(known);
  homes.add(home, startEnergy[home]);
  const hourly = rows ? watchRows(startEnergy) : null;
  // Why closed rooms have no fighter, where `orders` is the src/ that is played. One without a fighter.js has none.
  const why = orders && fs.existsSync(path.join(orders, 'fighter.js')) ? watchOrders(loadFighter(orders)) : null;
  // A room we own, now or ever, has no place in `held`. With a second home, the rooms behind the first come in too.
  const follow = (controllers) => {
    const news = mine(controllers).filter((c) => !homes.homes.has(c.room));
    if (!news.length) return;
    for (const { room } of news) homes.add(room, startEnergy[room]);
    if (!neighbors.length) return;
    for (const room of homes.homes.keys()) {
      const { beside, behind } = roomsAround(terrains, room);
      for (const near of [...(room === home ? [] : beside), ...behind]) if (claimable.has(near)) held.add(near);
    }
  };
  follow(first);
  const energy = watchMined();
  const losses = watchLosses();
  const names = new Map(); // creep id -> name, of those whose intents said `repair`
  let intents = []; // the bot's since the last tick()
  const allSources = () => server.common.storage.db['rooms.objects'].find({ $and: [{ type: 'source' }] });
  const sourcesAtStart = await allSources();
  energy.read(sourcesAtStart);
  let sourcesBefore = sourcesAtStart;
  // Every room with a controller that isn't ours, from the first tick on: `held` gets some only with a second home.
  const shares = watchHeld([...claimable], bot.id);
  let carry = 0;
  let carrySamples = 0;
  const guards = keepers ? watchKeepers(bot.id) : null;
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
    if (result && result.intentsList) intents.push(result.intentsList);
  });
  return {
    async tick(memory, sample) {
      ticks++;
      const sources = await allSources();
      energy.read(sources);
      // Others' intents are in it too: they harvest none of our home sources.
      const all = Object.assign({}, ...intents);
      intents = [];
      const repairers = Object.keys(all).filter((id) => all[id].repair);
      if (repairers.some((id) => !names.has(id))) for (const { _id, name } of await ownCreeps()) names.set(_id, name);
      const minersNow = new Map();
      for (const id of repairers) {
        const { role, source } = memory.creeps?.[names.get(id)] || {};
        if (role === 'miner') minersNow.set(id, source);
      }
      losses.read(all, sourcesBefore, homes.homes, minersNow);
      sourcesBefore = sources;
      if (guards) {
        const there = await server.common.storage.db['rooms.objects'].find({ $and: [{ type: 'creep' }, { room: keepers }] });
        guards.read(there, await ownCreeps(), await server.world.gameTime);
      }
      remote.read(memory);
      totals.read(memory);
      if (why) {
        // The energy capacity of our rooms: what their spawns and extensions hold.
        const capacity = {};
        for (const o of await server.common.storage.db['rooms.objects'].find({ user: bot.id })) {
          if (o.type === 'spawn' || o.type === 'extension') capacity[o.room] = (capacity[o.room] || 0) + (o.storeCapacityResource?.energy || 0);
        }
        why.read(memory, await ownCreeps(), (room) => capacity[room] || 0, await server.world.gameTime);
      }
      homes.update(memory.stats?.rooms);
      for (const room of Object.keys(growth.result().roomsAt || {})) {
        const objects = await server.common.storage.db['rooms.objects'].find({ $and: [{ room }] });
        young.read(room, objects, young.raided(room, objects) ? await ownCreeps() : [], memory.creeps || {}, await server.world.gameTime, ticks);
      }
      // One read for `held`, `homes` and `levelAt`.
      let controllers = null;
      if (ticks % every === 0 || ticks % 10 === 0) {
        controllers = await allControllers();
        follow(controllers);
      }
      if (neighbors.length && ticks % every === 0) held.read(controllers, await server.world.gameTime, every, ticks);
      if (ticks % 10 === 0) shares.read(controllers, await server.world.gameTime, 10);
      // A row's tick is a 10th one too.
      // Every 10th tick is enough, and counts for 10: reading all creeps on every tick would slow the benchmark.
      if (ticks % 10 === 0) {
        const creeps = await ownCreeps();
        charged.creeps(creeps, memory);
        carry += carryOf(creeps, memory);
        carrySamples++;
        const spawns = {};
        for (const { room } of await server.common.storage.db['rooms.objects'].find({ $and: [{ type: 'spawn' }, { user: bot.id }] })) spawns[room] = (spawns[room] || 0) + 1;
        spawn.read(memory, creeps, spawns[home] || 0);
        homes.sample(memory, creeps, spawns, ticks);
        hourly?.read(ticks, memory, creeps);
        lateMinerTicks += 10 * lateSources(memory, creeps, await server.world.gameTime, miners);
        growth.read(mine(controllers), ticks, spawns);
      }
      const bucket = await bot.cpuAvailable;
      bucketMin = Math.min(bucketMin, bucket);
      if (bucket < LOW_BUCKET) lowBucketTicks++;
      if (sample && memory.stats) cpu.push(memory.stats.cpu);
    },
    rows: () => (hourly ? hourly.rows : []),
    /** @param {number} [colonyEnergy] all the energy of the run into controllers, for a home at level 8 */
    result: (colonyEnergy) => ({
      actionsPerTick: Number((actions / ticks).toFixed(3)),
      movesPerTick: Number((moves / ticks).toFixed(3)),
      ...(byRole && { actionsByRole: charged.top(ticks) }),
      cpuMean: Number((cpu.reduce((a, b) => a + b, 0) / (cpu.length || 1)).toFixed(2)),
      bucketMin: Math.floor(bucketMin),
      lowBucketTicks,
      ...remote.seen,
      ...(why && { closedWhy: why.why, closedRaiders: why.raiders() }),
      ...(neighbors.length && { held: Object.fromEntries(Object.entries(held.seen).filter(([room]) => !homes.homes.has(room)).sort()) }),
      ...(homes.homes.size > 1 && {
        homes: Object.fromEntries(Object.entries(homes.result(colonyEnergy)).map(([room, entry]) =>
          [room, { ...entry, ...losses.of(room), ...(homeLevels && growth.others[room] && { levelAt: growth.others[room] }) }])),
        ...reserved(held, homes.homes),
      }),
      lateMinerTicks,
      minedPerTick: Number((energy.total() / ticks).toFixed(2)),
      // The CARRY parts of all haulers that live, the mean, per energy mined in a tick.
      ...(energy.total() > 0 && carrySamples && { carryPerMined: Number((carry / carrySamples / (energy.total() / ticks)).toFixed(2)) }),
      ...(guards && { keeperEnergy: energy.mined[keepers] || 0, ...guards.seen }),
      ...shareOf(shares.seen, homes.homes, ticks),
      ...spawn.result(ticks),
      ...totals.result(ticks),
      ...growth.result(),
      ...young.result(),
      ...sourcesOf(growth.result().roomsAt, sourcesAtStart),
    }),
  };
}

module.exports = { REMOTE_KEYS, watchTotals, watchYoung, carryOf, watchKeepers, watchMined, CURVE_EVERY, ROW_EVERY, roomPlace, energyInto, loadFighter, addBucket, bucketOk, countActions, lastPerTick, lateSources, nextBucket, onCurve, rowLines, roomsAround, startMeter, topRaiders, watchActions, watchFighters, watchGrowth, watchHeld, watchHomes, watchLosses, watchOrders, watchReasons, watchRemote, watchRows, watchSpawn, whyNone };
