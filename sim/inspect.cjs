#!/usr/bin/env node
// Runs the colony like run.cjs, reads the rooms' real state after every tick (never Memory) and reports where the
// energy went and what the creeps did. Usage: npm run inspect -- [ticks] [--map seed [--wide | --poor [--reserved | --lapse] [--split]] [--deep [--keepers]] [--contest tick] [--cores tick] [--raiders tick [--invaders pairs|names] [--raid-room name|new] [--raid-every n|once]]] [--level 2-8 [--stock GH|GH2O|XGH2O | --market GH=price[,...] [--book n] [--bare]]]
// [--gcl 2-8] [--from live|grown [--first-level 7|8] [--novice] [--beyond [--detour] [--vacated]] [--swamp] [--keepers] [--rough share] [--narrow]] [--every n]. --from, --beyond, --detour, --swamp, --rough, --narrow, --first-level and --gcl are those of sim/run.cjs; the
// warm-up of a start is not counted. With --every it also prints a line for each n ticks while it runs, before the report.
const path = require('path');
const live = require('./live.cjs');
const markets = require('./market.cjs');
const { addCores } = require('./invaders.cjs');
const { createRaiders, invaderGroups } = require('./raiders.cjs');
const { neighborsOf } = require('./map.cjs');
const { BODY_COST, SPAWN_CAPACITY, SPAWN_START, NEAR, EVENT, bodyCost, energyOf, isPool, roleOf, corpseEnergy, createSpending, spendingResult, roomReader } = require('./spent.cjs');
const { energyInto, rowLines, watchActions, watchRows } = require('./meter.cjs');
const { fillStock, parseStock, wantStock, parseGcl, parseLevel, setGcl, setLevel, warmUp } = require('./level.cjs');
const { ROOM, addRival, contestRooms, loadModules, startColony, stopColony } = require('./world.cjs');

// The server replaces the global console, so the engine's messages go to a log file. Keep this one for the report.
const console = globalThis.console;

const ACTIONS = [EVENT.attack, EVENT.attackController, EVENT.build, EVENT.harvest, EVENT.heal, EVENT.repair, EVENT.reserve, EVENT.upgrade, EVENT.transfer];

const at = (o) => `${o.room},${o.x},${o.y}`;
const range = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
/**
 * Follows a run. `objects` are the room objects before the first tick; then call `tick` with the objects and the
 * event log entries after each tick. With `running`, the colony already has creeps and stores: `stored` is then what it
 * holds more than at the start.
 */
function createTracker(objects, running = false, user = undefined) {
  // Ticks of upgraders near the home controller, and those of them without energy.
  const upgraders = { near: 0, dry: 0 };
  const controller = objects.find((o) => o.type === 'controller' && o.room === ROOM);
  const atController = (o) => Boolean(controller) && o.room === ROOM && range(o, controller) <= NEAR;
  const spending = createSpending(objects, { running, user });
  // `decayed` by where the pile lay (sim/spent.cjs).
  const decay = () => {
    const { spot, owned, abroad, elsewhere } = spending.decayedAt;
    return { decaySpot: spot, decayOwned: owned, decayAbroad: abroad, decayElsewhere: elsewhere };
  };
  const { totals } = spending;
  let before = new Map(objects.map((o) => [o._id, o]));
  const sources = new Map(); // id -> { source, harvested }
  const roles = {}; // role -> { working, moving, neither }
  const creeps = new Map(); // id -> { name, streak, longest }
  let ticks = 0;
  // Added up over the ticks: the share of the home spawns that were busy, and the upgraders' WORK parts.
  let busy = 0;
  let upgradeWork = 0;
  for (const o of objects) if (o.type === 'source') sources.set(o._id, { source: o, harvested: 0 });

  function tick(current, events) {
    ticks++;
    spending.tick(current, events);
    const acted = new Set();
    const upgraded = new Set();
    for (const { event, objectId, data } of events) {
      if (ACTIONS.includes(event)) acted.add(objectId);
      if (event === EVENT.harvest && sources.has(data.targetId)) sources.get(data.targetId).harvested += data.amount;
      else if (event === EVENT.upgrade) upgraded.add(objectId);
    }

    const spawns = current.filter((o) => o.type === 'spawn' && o.room === ROOM);
    if (spawns.length) busy += spawns.filter((o) => o.spawning).length / spawns.length;

    for (const o of current) {
      if (o.type !== 'creep' || o.spawning || (user !== undefined && o.user !== user)) continue;
      const old = before.get(o._id);
      const role = roleOf(o);
      if (role === 'upgrader') {
        upgradeWork += o.body.filter((p) => p.type === 'work').length;
        if (atController(o)) {
          upgraders.near++;
          if (old !== undefined && !energyOf(old) && !energyOf(o) && !upgraded.has(o._id)) upgraders.dry++;
        }
      }
      const share = (roles[role] = roles[role] || { working: 0, moving: 0, neither: 0 });
      const creep = creeps.get(o._id) || { name: o.name, streak: 0, longest: null };
      creeps.set(o._id, creep);
      // Picking up and dropping are not logged, but they change what the creep carries.
      const working = acted.has(o._id) || (old !== undefined && energyOf(old) !== energyOf(o));
      const moved = old !== undefined && (old.spawning || at(old) !== at(o));
      share[working ? 'working' : moved ? 'moving' : 'neither']++;
      creep.streak = working || moved ? 0 : creep.streak + 1;
      if (creep.streak > (creep.longest ? creep.longest.ticks : 0)) {
        creep.longest = { ticks: creep.streak, to: ticks, room: o.room, x: o.x, y: o.y };
      }
    }
    before = new Map(current.map((o) => [o._id, o]));
  }

  // Where the energy has gone since the start, with what was built and repaired as one.
  const spentSoFar = () => {
    const { controller: upgrade, creeps: cost, built, repaired, decayed, stored } = spending.used();
    return { controller: upgrade, creeps: cost, buildings: built + repaired, decayed, stored };
  };

  /** The run so far: what `between` takes. The sums count from the start, the rest is the state after the last tick. */
  function snapshot() {
    const objects = [...before.values()];
    const home = objects.filter((o) => o.room === ROOM);
    const count = (type) => home.filter((o) => o.type === type).length;
    const owned = home.find((o) => o.type === 'controller');
    const byRole = {};
    for (const o of objects) if (o.type === 'creep') byRole[roleOf(o)] = (byRole[roleOf(o)] || 0) + 1;
    return {
      ticks,
      mined: totals.harvested,
      ...spentSoFar(),
      busy,
      upgradeWork,
      ...decay(),
      ...upgraders,
      level: owned ? owned.level : 0,
      capacity: home.filter(isPool).reduce((sum, o) => sum + o.storeCapacityResource.energy, 0),
      extensions: count('extension'),
      sites: count('constructionSite'),
      roles: byRole,
    };
  }

  function summary() {
    const used = spentSoFar();
    const imbalance = totals.harvested - Object.values({ ...used, ...spending.lost }).reduce((a, b) => a + b, 0);
    return {
      ticks,
      running,
      harvested: totals.harvested,
      free: spending.freeAtStart + totals.free,
      made: totals.free,
      bodies: totals.bodies,
      recovered: totals.recovered,
      used,
      built: totals.built,
      repaired: totals.repaired,
      lost: { ...spending.lost },
      ...spendingResult(spending, ticks || 1),
      decay: decay(),
      upgraders: { ...upgraders },
      imbalance,
      sources: [...sources.values()]
        .filter((s) => s.source.room === ROOM || s.harvested > 0)
        // The most a source could give: one full load for every 300 ticks begun.
        .map((s) => ({ ...s, supply: s.source.energyCapacity * Math.ceil(ticks / 300) })),
      roles,
      stuck: [...creeps.values()].filter((c) => c.longest).sort((a, b) => b.longest.ticks - a.longest.ticks).slice(0, 3),
      objects: [...before.values()],
    };
  }

  return { tick, snapshot, summary };
}

// What adds up over a run, in the order of the columns.
const FLOWS = ['mined', 'controller', 'creeps', 'buildings', 'decayed', 'stored'];
// The parts of `decayed`: columns of their own, after the flows.
const DECAY = ['decaySpot', 'decayOwned', 'decayAbroad', 'decayElsewhere'];

/**
 * The window between two snapshots of one tracker; without `from`, from the start of the run. It is their difference,
 * so the windows of a run add up to its totals. `busy` and `upgradeWork` are averages over the window, and `dry` is the
 * share of the upgraders' ticks near the controller that had no energy, from 0 to 1.
 */
function between(from, to) {
  const since = (key) => to[key] - (from ? from[key] : 0);
  const length = since('ticks');
  return {
    ...to,
    ...Object.fromEntries([...FLOWS, ...DECAY, 'near'].map((key) => [key, since(key)])),
    end: to.ticks,
    ticks: length,
    busy: since('busy') / length,
    upgradeWork: since('upgradeWork') / length,
    dry: since('near') ? since('dry') / since('near') : 0,
  };
}

const WIDTHS = [6, 5, 8, 7, 7, 8, 8, 8, 8, 8, 8, 8, 8, 10, 9, 7, 10, 5];
const columns = (values) => values.map((value, i) => String(value).padStart(WIDTHS[i])).join(' ');
const WINDOW_HEADER = `${columns(['tick', 'level', 'capacity', 'mined/t', 'ctrl/t', 'creeps/t', 'build/t', 'decay/t', 'stored/t', 'spot/t', 'ours/t', 'abroad/t', 'else/t', 'spawn busy', 'upg WORK', 'upg dry', 'extensions', 'sites'])}  creeps`;

function windowLine(w) {
  const roles = Object.entries(w.roles).map(([role, n]) => `${role} ${n}`).join(', ');
  return `${columns([w.end, w.level, w.capacity, ...[...FLOWS, ...DECAY].map((key) => (w[key] / w.ticks).toFixed(2)),
    percent(w.busy, 1), w.upgradeWork.toFixed(1), percent(w.dry, 1), w.extensions, w.sites])}  ${roles || '-'}`;
}

const SYMBOLS = {
  source: 'S', controller: 'C', mineral: 'M', spawn: 'P', extension: 'E', tower: 'T', container: 'N', storage: 'O',
  link: 'L', rampart: 'R', constructedWall: 'W', road: '=', constructionSite: 'x', ruin: 'u', tombstone: 't', energy: '*',
};
// Where several things share a tile, the last one here is drawn.
const LAYERS = ['road', 'rampart', 'ruin', 'tombstone', 'energy', 'constructionSite', 'container', 'constructedWall', 'link', 'storage', 'tower', 'extension', 'spawn', 'mineral', 'controller', 'source', 'creep'];

/** The room as 50 lines of text. `terrain` is the engine's string of 2,500 digits (bit 1 wall, bit 2 swamp). */
function drawRoom(terrain, objects) {
  const tiles = Array.from(terrain, (t) => (Number(t) & 1 ? '#' : Number(t) & 2 ? '~' : '.'));
  const layer = (o) => LAYERS.indexOf(o.type);
  for (const o of objects.filter((o) => layer(o) >= 0).sort((a, b) => layer(a) - layer(b))) {
    tiles[o.y * 50 + o.x] = o.type === 'creep' ? String(o.name)[0].toLowerCase() : SYMBOLS[o.type];
  }
  return Array.from({ length: 50 }, (_, y) => tiles.slice(y * 50, y * 50 + 50).join(''));
}

const percent = (part, whole) => `${whole ? ((100 * part) / whole).toFixed(1) : '0.0'}%`;

function report(summary, terrain, errors = []) {
  const { ticks, running, harvested, free, made, bodies, recovered, used, imbalance } = summary;
  const row = (label, value) => `  ${label.padEnd(12)}${String(value).padStart(8)}  ${percent(value, harvested).padStart(6)}`;
  const { near, dry } = summary.upgraders;
  const lines = [`Ran ${ticks} ticks, ${errors.length} errors; upgraders within ${NEAR} of the controller: ${near} ticks, ${percent(dry, near)} of them without energy`];
  if (errors.length) lines.push(`  first: ${errors[0].split('\n')[0]}`);
  lines.push('Sources (harvested / could supply)');
  // The home room's sources get a line each and the others share one, so the report stays short.
  const gave = (label, list) => {
    const got = list.reduce((sum, s) => sum + s.harvested, 0);
    const supply = list.reduce((sum, s) => sum + s.supply, 0);
    lines.push(`  ${label}: ${got} / ${supply} (${percent(got, supply)})`);
  };
  for (const s of summary.sources.filter((s) => s.source.room === ROOM)) gave(`${ROOM} ${s.source.x},${s.source.y}`, [s]);
  const others = summary.sources.filter((s) => s.source.room !== ROOM);
  if (others.length) gave(`${others.length} in other rooms`, others);
  lines.push(
    'Energy in',
    row('harvested', harvested),
    `  free from spawn: ${free} (${running ? '' : `${SPAWN_START} at the start, then `}${made} made while under ${SPAWN_CAPACITY})`,
    // The per tick numbers share the heading: the report has no lines to spare.
    `Where it went (share of harvested); spent per tick: ${JSON.stringify(summary.spent)}, upgraderUse ${summary.upgraderUse ?? '-'}; creeps ordered and renewed by role: ${Object.entries(summary.roleCost).sort((a, b) => b[1] - a[1]).map(([role, n]) => `${role} ${n}`).join(', ')}`,
    row('controller', used.controller),
    row('creeps', used.creeps),
    `    = bodies ${bodies} - free ${free}${recovered ? ` - from corpses ${recovered}` : ''}`,
    `${row('buildings', used.buildings)} = built ${summary.built} + repaired ${summary.repaired}`,
    // On one line each, here and for the upgraders below: the report has no lines to spare.
    `${row('decayed', used.decayed)} = drop spots ${summary.decay.decaySpot} + rest of our rooms ${summary.decay.decayOwned} + sources abroad ${summary.decay.decayAbroad} + elsewhere ${summary.decay.decayElsewhere}`,
    row(running ? 'stored more' : 'still stored', used.stored),
    `  imbalance (harvested - sum): ${imbalance} (${percent(imbalance, harvested)})${Object.values(summary.lost).some(Boolean) ? `; not in it, lost on the way: links ${summary.lost.links}, towers firing and healing ${summary.lost.towers}, terminals (sent, sold and fees, less bought) ${summary.lost.terminals}` : ''}`,
    'Creeps, share of ticks   working  moving  neither',
  );
  const roles = Object.entries(summary.roles);
  if (roles.length > 6) {
    const rest = { working: 0, moving: 0, neither: 0 };
    for (const [, share] of roles.splice(5)) for (const key in rest) rest[key] += share[key];
    roles.push(['(other roles)', rest]);
  }
  for (const [role, { working, moving, neither }] of roles) {
    const total = working + moving + neither;
    lines.push(`  ${role.padEnd(21)}${[working, moving, neither].map((n) => percent(n, total).padStart(8)).join('')}`);
  }
  lines.push('Stood still longest without working');
  for (const { name, longest } of summary.stuck) {
    lines.push(`  ${name}: ${longest.ticks} ticks at ${longest.room} ${longest.x},${longest.y}, ticks ${longest.to - longest.ticks + 1}-${longest.to}`);
  }
  lines.push(
    `${ROOM} at the end: # wall ~ swamp S source C controller P spawn E extension x site`,
    '  * dropped energy, t tombstone, lower case: creep by the first letter of its role',
    ...drawRoom(terrain, summary.objects.filter((o) => o.room === ROOM)),
  );
  return lines.join('\n');
}

/**
 * The growth of Memory.stats.totals over the run beside what was measured here. `before` is missing when the run started
 * without a warm-up.
 */
function totalsLines(before, after, measured) {
  if (!after) return ['Memory.stats.totals: none'];
  const rooms = (t) => Object.values((t && t.rooms) || {});
  const grown = (read) => read(after) - (before ? read(before) : 0);
  const counted = {
    harvested: grown((t) => t.harvested.home + t.harvested.remote),
    spawnEnergy: grown((t) => t.spawnEnergy),
    spawnBusy: rooms(after).reduce((n, r) => n + r.spawnBusy, 0) - rooms(before).reduce((n, r) => n + r.spawnBusy, 0),
  };
  return [
    'Memory.stats.totals over the run: counted by the colony / measured here',
    ...Object.entries(counted).map(([key, value]) => `  ${key}: ${value} / ${measured[key]}`),
    `  lost: ${grown((t) => t.lost)}, errors: ${grown((t) => t.errors)}`,
  ];
}

async function main(args) {
  let ticks = 1500;
  let seed = null;
  let level = null;
  let wide = false;
  let deep = false;
  let keepers = false;
  let poor = false;
  let reserved = false;
  let lapse = false;
  let contest = null;
  let split = false;
  let cores = null;
  let raidersFrom = null;
  let invaders = null;
  let gcl = null;
  let stock = null;
  let market = null;
  let book = null;
  let bare = false;
  let every = null;
  let from = null;
  let beyond = false;
  let detour = false;
  let novice = false;
  let vacated = false;
  let swamp = false;
  let rough;
  let narrow = false;
  let passage;
  let raidRoom;
  let raidEvery;
  let firstLevel;
  try {
    for (let i = 0; i < args.length; i++) {
      if (/^[1-9]\d*$/.test(args[i])) ticks = Number(args[i]);
      else if (args[i] === '--map' && args[i + 1] && !args[i + 1].startsWith('--')) seed = args[++i];
      else if (args[i] === '--level') level = parseLevel(args[++i]);
      else if (args[i] === '--wide') wide = true;
      else if (args[i] === '--deep') deep = true;
      else if (args[i] === '--keepers') keepers = true;
      else if (args[i] === '--poor') poor = true;
      else if (args[i] === '--reserved') reserved = true;
      else if (args[i] === '--lapse') lapse = true;
      else if (args[i] === '--contest') {
        if (!/^[1-9]\d*$/.test(args[++i])) throw new Error('--contest needs a tick, a whole number from 1 up');
        contest = Number(args[i]);
      }
      else if (args[i] === '--split') split = true;
      else if (args[i] === '--cores') {
        if (!/^[1-9]\d*$/.test(args[++i])) throw new Error('--cores needs a tick, a whole number from 1 up');
        cores = Number(args[i]);
      }
      else if (args[i] === '--invaders') {
        invaders = args[++i];
        invaderGroups(invaders);
      } else if (args[i] === '--raiders') {
        if (!/^[1-9]\d*$/.test(args[++i])) throw new Error('--raiders needs a tick, a whole number from 1 up');
        raidersFrom = Number(args[i]);
      }
      else if (args[i] === '--gcl') gcl = parseGcl(args[++i]);
      else if (args[i] === '--from') from = args[++i] || '';
      else if (args[i] === '--first-level') firstLevel = live.parseFirstLevel(args[++i]);
      else if (args[i] === '--beyond') beyond = true;
      else if (args[i] === '--detour') detour = true;
      else if (args[i] === '--novice') novice = true;
      else if (args[i] === '--vacated') vacated = true;
      else if (args[i] === '--swamp') swamp = true;
      else if (args[i] === '--rough') rough = live.parseRough(args[++i]);
      else if (args[i] === '--narrow') narrow = true;
      else if (args[i] === '--passage') passage = live.parsePassage(args[++i]);
      else if (args[i] === '--raid-room') raidRoom = args[++i] || '';
      else if (args[i] === '--raid-every') raidEvery = live.parseRaidEvery(args[++i] || '');
      else if (args[i] === '--stock') stock = args[++i] || '';
      else if (args[i] === '--market') market = args[++i] || '';
      else if (args[i] === '--bare') bare = true;
      else if (args[i] === '--book') book = args[++i] || '';
      else if (args[i] === '--every') {
        if (!/^[1-9]\d*$/.test(args[++i])) throw new Error('--every needs a whole number of ticks, 1 or more');
        every = Number(args[i]);
      }
      else throw new Error(`can't use ${args[i]}`);
    }
    live.checkBeyond({ from, beyond });
    live.checkFirstLevel({ firstLevel, from });
    live.checkDetour({ detour, beyond, from });
    live.checkSwamp({ swamp, from });
    live.checkNovice({ novice, from });
    live.checkVacated({ vacated, beyond, from });
    live.checkTerrain({ rough, narrow, from });
    live.checkPassage({ passage, from });
    live.checkRaidRoom({ raidRoom, raidEvery, raiders: raidersFrom });
    if (from !== null) {
      const flags = Object.fromEntries(args.filter((a) => a.startsWith('--')).map((a) => [a.slice(2), true]));
      live.checkStart({ ...flags, from, map: seed, gcl: gcl ?? Infinity });
      gcl ??= live.gclOf(from);
    }
    if (stock !== null) parseStock(stock, level);
    if (market !== null) {
      market = markets.parseMarket(market, live.marketLevel(from, level, firstLevel));
      if (stock !== null) throw new Error('--market and --stock cannot be combined');
      if (seed === null) throw new Error('--market needs --map: the default room has no neighbors');
    }
    if (book !== null) book = markets.parseBook(book, market);
    if (bare) markets.parseBare(market, level);
    if (wide && seed === null) throw new Error('--wide needs --map: the default room has no neighbors');
    if (poor && seed === null) throw new Error('--poor needs --map: the default room has no neighbors');
    if (cores && seed === null) throw new Error('--cores needs --map: the default room has no neighbors');
    if (invaders && !raidersFrom) throw new Error('--invaders needs --raiders <tick>');
    if (raidersFrom && seed === null) throw new Error('--raiders needs --map: the default room has no neighbors');
    if (raidersFrom && cores) throw new Error('--raiders cannot be combined with --cores');
    if (poor && wide) throw new Error('--poor cannot be combined with --wide');
    if (deep && !wide && !poor) throw new Error('--deep needs --wide or --poor');
    live.checkKeepers({ keepers, poor, deep, split, from });
    if (reserved && !poor) throw new Error('--reserved needs --poor');
    if (split && !poor) throw new Error('--split needs --poor');
    if (lapse && !poor) throw new Error('--lapse needs --poor');
    if (lapse && reserved) throw new Error('--lapse cannot be combined with --reserved');
    if (contest && seed === null) throw new Error('--contest needs --map: the default room has no neighbors');
    if (contest && (reserved || lapse)) throw new Error('--contest cannot be combined with --reserved or --lapse');
  } catch (err) {
    console.error(`${err.message}\nUsage: npm run inspect -- [ticks] [--map seed [--wide | --poor [--reserved | --lapse] [--split]] [--deep [--keepers]] [--contest tick] [--cores tick] [--raiders tick [--invaders pairs|names]]] [--level 2-8 [--stock GH|GH2O|XGH2O | --market GH=price[,...] [--book n] [--bare]]] [--gcl 2-8] [--from live|grown [--first-level 7|8] [--novice] [--beyond [--detour] [--vacated]] [--swamp] [--keepers] [--rough share] [--narrow]] [--every n]`);
    return 2;
  }
  const src = path.join(__dirname, '..', 'src');
  const start = from && live.readStart(from, seed, firstLevel);
  const { server, bot, errors, rooms } = await startColony({ src, start, seed, wide, deep, poor, reserved, lapse, contest, split, keepers, beyond, detour, swamp, rough: live.roughOf(from, rough), narrow, passage, novice, worldSize: from && market ? markets.FAR.worldSize : null, prepare: level && ((world) => setLevel(world, ROOM, level)) });
  try {
    if (stock) await wantStock(server, bot, ROOM, stock);
    if (market && !start) await markets.wantMarket(server, bot, ROOM, level, { offers: market, bare });
    if (level) await warmUp(server, ROOM, level);
    if (stock) await fillStock(server, ROOM, stock, ticks, true);
    // Plays the warm-up of a start, which nothing here counts.
    if (start) await live.playStart(server, bot, start, loadModules(src), vacated ? live.vacatedRooms(start, detour) : []);
    if (market) await markets.openMarket(server, bot, { home: ROOM, neighbors: neighborsOf(rooms), level, offers: market, book: book || 0, own: true, poor, bare, far: Boolean(start) });
    if (gcl) await setGcl(server, bot, gcl);
    if (cores) await addCores(server, seed, neighborsOf(rooms), cores);
    if (contest && !poor) addRival(server, bot, contestRooms(rooms, gcl), contest);
    const raiders = raidersFrom && createRaiders(server.world, { home: ROOM, rooms, bot: bot.id, from: raidersFrom, invaders, only: raidRoom, every: raidEvery });
    const { db } = server.common.storage;
    const read = roomReader(server, rooms);
    let { objects } = await read();
    const tracker = createTracker(objects, level !== null || Boolean(start), bot.id);
    // Loaded here, because the server sets it up.
    const { config } = require('@screeps/driver');
    const charged = watchActions();
    const readRoles = async (list) => charged.creeps(list.filter((o) => o.type === 'creep' && o.user === bot.id), JSON.parse((await bot.memory) || '{}'));
    // The colony's running totals, to hold beside what this measures itself.
    const readTotals = async () => (JSON.parse((await bot.memory) || '{}').stats || {}).totals;
    const totalsBefore = await readTotals();
    const own = { spawnEnergy: 0, spawnBusy: 0 };
    let seen = new Set(objects.map((o) => o._id));
    await readRoles(objects);
    config.on('runnerLoopStage', (stage, result) => {
      if (stage === 'saveResultStart') charged.count(result && result.intentsList);
    });
    // As run.cjs: rows only with --gcl.
    const hourly = gcl ? watchRows(Object.fromEntries(objects.filter((o) => o.type === 'controller' && o.user === bot.id).map((o) => [o.room, energyInto(o.level, o.progress)]))) : null;
    let last = null; // the snapshot the next window starts at
    if (every) console.log(WINDOW_HEADER);
    for (let i = 1; i <= ticks; i++) {
      await server.tick();
      if (raiders) {
        await raiders.tick(i);
        raiders.read(JSON.parse((await bot.memory) || '{}'));
      }
      const now = await read();
      objects = now.objects;
      tracker.tick(objects, now.events);
      for (const o of objects) {
        if (o.user !== bot.id) continue;
        if (o.type === 'spawn' && o.spawning) own.spawnBusy++;
        if (o.type === 'creep' && !seen.has(o._id)) own.spawnEnergy += bodyCost(o.body.map((p) => p.type));
      }
      seen = new Set(objects.map((o) => o._id));
      if (i % 10 === 0) await readRoles(objects);
      if (hourly?.due(i)) hourly.read(i, JSON.parse((await bot.memory) || '{}'), objects.filter((o) => o.type === 'creep' && o.user === bot.id));
      if (every && (i % every === 0 || i === ticks)) {
        const now = tracker.snapshot();
        console.log(windowLine(between(last, now)));
        last = now;
      }
    }
    const [{ terrain }] = await db['rooms.terrain'].find({ room: ROOM });
    console.log(report(tracker.summary(), terrain, errors));
    // After the report, which is held to 80 lines.
    console.log(charged.lines(ticks).join('\n'));
    if (hourly) console.log(rowLines(hourly.rows).join('\n'));
    if (raiders) console.log(raiders.lines(ticks).join('\n') || 'raider came: none, no neighbor room was mined');
    console.log(totalsLines(totalsBefore, await readTotals(), { harvested: tracker.summary().harvested, ...own }).join('\n'));
    return 0;
  } finally {
    stopColony(server);
  }
}

module.exports = { BODY_COST, EVENT, createTracker, between, windowLine, WINDOW_HEADER, totalsLines, corpseEnergy, drawRoom, report };

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (err) => { console.error(err); process.exit(1); });
}
