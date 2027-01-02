#!/usr/bin/env node
// Runs the colony in a real Screeps engine, one tick at a time. No Docker, no
// Steam key, no network. Usage: node sim/run.cjs [ticks] [--map seed [--wide | --poor [--reserved | --lapse] [--split]] [--deep [--keepers]] [--contest tick] [--cores tick] [--raiders tick [--invaders pairs|names] [--raid-room name|new] [--raid-every n|once]]] [--level 2-8 [--stock GH|GH2O|XGH2O | --market GH=price[,...] [--book n] [--bare]]] [--gcl 2-8]
// [--leftovers [walls]] [--late 0-30] [--from live|grown [--first-level 7|8] [--novice] [--beyond [--detour] [--vacated]] [--swamp] [--rough share] [--narrow] [--passage 1|2] [--start-src dir]] [--scenario raid|siege|wipe|wipe-creeps|wipe-late|wipe-creeps-late|wipe-second] [--src dir] [--json file] [--no-spent]
// RESULT has `spent`, the energy per tick by where it went, and `upgraderUse`, the share of the upgraders' WORK that
// upgraded, and `decayedAt`, where `spent.decayed` lay (sim/spent.cjs); the --json file has `roleCost` too. --no-spent
// leaves all four out.
// --map runs a generated world (sim/map.cjs) instead of the default room.
// --wide gives the rooms behind the neighbors a controller and sources too. Without it they are empty.
// --deep, with --wide or --poor, adds a room to mine behind those (sim/map.cjs).
// --keepers, with --poor --deep, puts a room of source keepers behind the free neighbor, on a side that is closed without it.
// With --from live it makes W2N1 one instead, with a second exit to a new empty room (sim/live.json). RESULT then has
// `keeperPerTick`: energy per tick mined there, spent on the bodies of creeps that work there, and decayed there.
// --poor makes the map as poor as the live room: one free neighbor source and a neighbor another player owns.
// --reserved, with --poor, also has that player reserve the free neighbor.
// --contest, with --poor, has it own that room too, and reserve the free one from that tick on whenever we don't hold it.
// --contest, with --map and without --poor, has a rival take any neighbor we don't hold from that tick of the run on, and
// one reserver of ours die every 1,500 ticks (sim/world.cjs). Not with --scenario.
// --lapse, with --poor, has it own the room behind the free one, and reserve the free one from tick 5,000 to 6,600.
// --split, with --poor, cuts the free neighbor in two with walls.
// --leftovers, with --map, leaves another player's spawn, tower and extensions in each room with two sources that nobody
// owns (sim/world.cjs). Not with --poor or --scenario. `--leftovers walls` also closes off the controller there with a ring
// of walls. RESULT gets `claimers`, with walls `dismantlers`, and `last2500`, the energy per tick of the last 2,500 ticks.
// --cores, with --map, puts an invader core into one neighbor after the other from that tick of the run on, one every 500 ticks.
// --raiders, with --map, has another player's raiders walk into a neighbor room we mine from that tick of the run on, the
// next 1,500 ticks after the last (sim/raiders.cjs). Not with --scenario or --cores. With --invaders the game's own
// invaders come instead: `pairs`, or names of sim/siege.cjs's bodies, `+` for boosted.
// --level starts at that controller level, after a warm-up that <ticks> doesn't include (sim/level.cjs).
// --stock, from level 6 on, starts the run with a terminal and a lab, and that compound in the terminal (sim/level.cjs).
// --market, with --map and from level 5 on, gives a neighbor room an NPC terminal that sells those compounds and buys
// energy, and --book adds worse orders (sim/market.cjs). Not with --stock.
// `mineral=<price>` there has it buy the home's mineral, and --bare, with --market from level 6 on, starts the run without
// extractor, terminal and lab.
// --gcl starts with that global control level, so the colony may own more than one room. It is set after the warm-up.
// --late has the bot do nothing in the first <n> ticks of the game: the same code from another start (sim/world.cjs).
// Not with --scenario. With --level those ticks are the first of the warm-up.
// --from live, with --map, starts from a colony like the real one (sim/live.cjs, sim/live.json): two homes at levels 6 and 5
// that hold their neighbors. grown: three homes at levels 6, 5 and 4 on the map of live with --beyond (sim/grown.json).
// Not with --level, --scenario or another kind of map. live goes with --market: nothing is given, and the fees are as on live
// (sim/market.cjs). --beyond adds made-up rooms further out, --detour leads to them round by the highway, and --swamp, with --from live only, swamp 3 to 6 tiles from
// each home source (sim/map.cjs). --rough, with --from live only, makes that share of each room's open tiles swamp (0 to 0.5;
// without it `rough` of sim/live.json, and 0 turns that off), and --narrow leaves one free tile at each neighbor's
// controller. --novice, with --from, puts every room into a novice area, and RESULT gets `claimers` and `claimsRefused`.
// --vacated, with --from live --beyond, has the bot's records say after the warm-up that the rooms beyond with two sources
// were owned 3,000 ticks ago, while the game has them free.
// --first-level, with --from, starts the first home at level 7 or 8 instead, with the extensions it has in the file.
// --passage, with --from live and map 1 or 3, leaves a way 1 or 2 tiles wide to a drop spot. --raid-room
// sends the raiders to that room only, and RESULT gets `sinceRaid`, per home the energy per tick into its controller from
// the --raiders tick on and the longest stall (sim/stall.cjs). --raid-room new sends them into a room claimed in the run
// that has no spawn yet, 200 ticks after our first harvest there; RESULT always has `spawnsAt`, the tick each further
// room's first spawn stood. --raid-every sets the ticks from one group to the next, or `once`. --start-src is the code that plays
// its warm-up, so that two versions of the code get the same start; the default is --src.
// --scenario raid sends hostile creeps (sim/raid.cjs), and also fails if the colony doesn't beat them.
// --scenario siege does so six times, each stronger than the last (sim/siege.cjs).
// --scenario wipe removes the spawn and extensions, wipe-creeps all creeps, wipe-late the spawn and extensions of a
// level 4 colony after the warm-up, wipe-creeps-late all creeps in all rooms of a level 6 one (sim/wipe.cjs). All also fail if the colony isn't upgrading again in time.
// --scenario wipe-second, with --map, plays level 4, --gcl 2 and --wide, removes the spawn, extensions and creeps of the
// second room after its first spawn stood, and fails unless a spawn stands there again in time.
const fs = require('fs');
const path = require('path');
const { failure, superviseChild, wantsParent } = require('./parent.cjs');

const args = process.argv.slice(2);
// In GitHub Actions this process only watches a second one, which does the run: decided before the engine is loaded.
if (wantsParent(process.env)) {
  superviseChild(__filename, args);
  return;
}
const levels = require('./level.cjs');
const live = require('./live.cjs');
const { createSpending, spendingResult, keeperResult, roomReader } = require('./spent.cjs');
const markets = require('./market.cjs');
const { addCores } = require('./invaders.cjs');
const { createRaiders, invaderGroups } = require('./raiders.cjs');
const { createStall } = require('./stall.cjs');
const { neighborsOf } = require('./map.cjs');
const { bucketOk, lastPerTick, onCurve, rowLines, startMeter } = require('./meter.cjs');
const raids = require('./raid.cjs');
const sieges = require('./siege.cjs');
const wipes = require('./wipe.cjs');
const { MAX_LATE, ROOM, addRival, contestRooms, loadModules, startColony, stopColony } = require('./world.cjs');

// The server replaces the global console, so the engine's messages go to a log file. The simulator keeps this one.
const console = globalThis.console;

const opt = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const ticks = /^\d+$/.test(args[0] || '') ? Number(args[0]) : 1500;
const src = path.resolve(opt('--src', path.join(__dirname, '..', 'src')));
const out = opt('--json', null);
const seed = opt('--map', null);
if (args.includes('--map') && (!seed || seed.startsWith('--'))) {
  console.error('--map needs a seed');
  process.exit(2);
}
let wide = args.includes('--wide');
if (wide && seed === null) {
  console.error('--wide needs --map: the default room has no neighbors');
  process.exit(2);
}
const poor = args.includes('--poor');
const reserved = args.includes('--reserved');
if (reserved && !poor) {
  console.error('--reserved needs --poor');
  process.exit(2);
}
const split = args.includes('--split');
if (split && !poor) {
  console.error('--split needs --poor');
  process.exit(2);
}
const lapse = args.includes('--lapse');
if (lapse && (!poor || reserved)) {
  console.error(reserved ? '--lapse cannot be combined with --reserved' : '--lapse needs --poor');
  process.exit(2);
}
const contest = args.includes('--contest') ? Number(opt('--contest')) : null;
if (contest !== null && (!(Number.isInteger(contest) && contest >= 1) || seed === null || reserved || lapse || args.includes('--scenario'))) {
  console.error(!(Number.isInteger(contest) && contest >= 1) ? '--contest needs a tick, a whole number from 1 up' : seed === null ? '--contest needs --map: the default room has no neighbors' : `--contest cannot be combined with ${reserved || lapse ? '--reserved or --lapse' : '--scenario'}`);
  process.exit(2);
}
if (poor && (seed === null || wide || args.includes('--scenario'))) {
  console.error(seed === null ? '--poor needs --map: the default room has no neighbors' : `--poor cannot be combined with ${wide ? '--wide' : '--scenario'}`);
  process.exit(2);
}
const deep = args.includes('--deep');
if (deep && !wide && !poor) {
  console.error('--deep needs --wide or --poor');
  process.exit(2);
}
const keepers = args.includes('--keepers');
try {
  live.checkKeepers({ keepers, poor, deep, split, from: args.includes('--from') ? opt('--from') : null });
} catch (err) {
  console.error(err.message);
  process.exit(2);
}
const LAST_CLAIM = 2500; // ticks at the end whose energy per tick is `last2500` with --leftovers: what a second room is worth shows late
const leftoversOf = args.includes('--leftovers') ? args[args.indexOf('--leftovers') + 1] : undefined;
const leftovers = leftoversOf === 'walls' ? 'walls' : args.includes('--leftovers');
if (leftovers === true && leftoversOf !== undefined && !leftoversOf.startsWith('--')) {
  console.error(`--leftovers takes nothing or "walls", got ${leftoversOf}`);
  process.exit(2);
}
if (leftovers && (seed === null || poor || args.includes('--scenario'))) {
  console.error(seed === null ? '--leftovers needs --map: the default room has no neighbors' : `--leftovers cannot be combined with ${poor ? '--poor' : '--scenario'}`);
  process.exit(2);
}
const coresFrom = args.includes('--cores') ? opt('--cores', '') : null;
if (coresFrom !== null && (!/^[1-9]\d*$/.test(coresFrom || '') || seed === null || args.includes('--scenario'))) {
  console.error(!/^[1-9]\d*$/.test(coresFrom || '') ? '--cores needs a tick, a whole number from 1 up' : seed === null ? '--cores needs --map: the default room has no neighbors' : '--cores cannot be combined with --scenario');
  process.exit(2);
}
const raidersFrom = args.includes('--raiders') ? opt('--raiders', '') : null;
if (raidersFrom !== null && (!/^[1-9]\d*$/.test(raidersFrom || '') || seed === null || args.includes('--scenario') || coresFrom !== null)) {
  console.error(!/^[1-9]\d*$/.test(raidersFrom || '') ? '--raiders needs a tick, a whole number from 1 up' : seed === null ? '--raiders needs --map: the default room has no neighbors' : `--raiders cannot be combined with ${coresFrom !== null ? '--cores' : '--scenario'}`);
  process.exit(2);
}
const invaders = args.includes('--invaders') ? opt('--invaders', '') : null;
if (invaders !== null) {
  try {
    if (raidersFrom === null) throw new Error('--invaders needs --raiders <tick>');
    invaderGroups(invaders);
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
}
let from = null;
const beyond = args.includes('--beyond');
const detour = args.includes('--detour');
const swamp = args.includes('--swamp');
const narrow = args.includes('--narrow');
const novice = args.includes('--novice');
const vacated = args.includes('--vacated');
try {
  live.checkNovice({ novice, from: args.includes('--from') ? opt('--from') : null });
  live.checkVacated({ vacated, beyond: args.includes('--beyond'), from: args.includes('--from') ? opt('--from') : null });
} catch (err) {
  console.error(err.message);
  process.exit(2);
}
let passage;
let raidRoom;
let raidEvery;
let firstLevel;
try {
  if (args.includes('--first-level')) firstLevel = live.parseFirstLevel(opt('--first-level'));
  live.checkFirstLevel({ firstLevel, from: args.includes('--from') ? opt('--from') : null });
  if (args.includes('--passage')) passage = live.parsePassage(opt('--passage', ''));
  if (args.includes('--raid-room')) raidRoom = opt('--raid-room', '');
  if (args.includes('--raid-every')) raidEvery = live.parseRaidEvery(opt('--raid-every', ''));
  live.checkRaidRoom({ raidRoom, raidEvery, raiders: raidersFrom });
  live.checkPassage({ passage, from: args.includes('--from') ? opt('--from') : null });
} catch (err) {
  console.error(err.message);
  process.exit(2);
}
let rough;
const startSrc = path.resolve(opt('--start-src', src));
if (args.includes('--from') || args.includes('--start-src') || beyond || detour || swamp || narrow || args.includes('--rough')) {
  try {
    if (args.includes('--rough')) rough = live.parseRough(opt('--rough'));
    from = opt('--from');
    live.checkBeyond({ from, beyond });
    live.checkDetour({ detour, beyond, from });
    live.checkSwamp({ swamp, from });
    live.checkTerrain({ rough, narrow, from });
    const flags = Object.fromEntries(args.filter((a) => a.startsWith('--')).map((a) => [a.slice(2), true]));
    live.checkStart({ ...flags, from, map: seed, gcl: Number(opt('--gcl', Infinity)) });
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
}
const start = from && live.readStart(from, seed, firstLevel);
rough = live.roughOf(from, rough);
let level = null;
if (args.includes('--level')) {
  try {
    level = levels.parseLevel(opt('--level'));
    if (args.includes('--scenario')) throw new Error('--level and --scenario cannot be combined: a scenario sets its own level');
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
}
let stock = null;
if (args.includes('--stock')) {
  try {
    stock = levels.parseStock(opt('--stock'), level);
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
}
let market = null;
let book = 0;
const bare = args.includes('--bare');
if (args.includes('--market') || args.includes('--book') || bare) {
  try {
    if (args.includes('--market')) {
      market = markets.parseMarket(opt('--market'), live.marketLevel(from, level, firstLevel));
      if (args.includes('--stock')) throw new Error('--market and --stock cannot be combined');
      if (seed === null) throw new Error('--market needs --map: the default room has no neighbors');
    }
    if (args.includes('--book')) book = markets.parseBook(opt('--book'), market);
    if (bare) markets.parseBare(market, level);
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
}
let gcl = live.gclOf(from);
if (args.includes('--gcl')) {
  try {
    gcl = levels.parseGcl(opt('--gcl'));
    if (args.includes('--scenario')) throw new Error('--gcl and --scenario cannot be combined: a scenario sets its own start');
  } catch (err) {
    console.error(`${err.message}\nusage: node sim/run.cjs [ticks] [--map seed [--wide | --poor [--reserved | --lapse] [--split]] [--deep [--keepers]] [--contest tick] [--cores tick] [--raiders tick]] [--level 2-8 [--stock GH|GH2O|XGH2O | --market GH=price[,...] [--book n] [--bare]]] [--gcl 2-8] [--leftovers [walls]] [--late 0-30] [--scenario name] [--src dir] [--json file]`);
    process.exit(2);
  }
}
let late = 0;
if (args.includes('--late')) {
  const value = opt('--late', '');
  if (!/^\d+$/.test(value) || Number(value) > MAX_LATE) {
    console.error(`--late needs a whole number of ticks from 0 to ${MAX_LATE}: a colony that starts 50 ticks late fails the check "dead for 50 ticks"`);
    process.exit(2);
  }
  if (args.includes('--scenario')) {
    console.error('--late and --scenario cannot be combined: a scenario sets its own start');
    process.exit(2);
  }
  late = Number(value);
}
const scenario = opt('--scenario', null);
const wipe = (name) => {
  const { ticks: minTicks, level, gcl, wide } = wipes.SCENARIOS[name];
  const prepare = level ? (world) => levels.setLevel(world, ROOM, level) : wipes.prepare;
  return { minTicks, level, gcl, wide, prepare, create: (world, { rooms }) => wipes.createWipe(world, ROOM, name, rooms) };
};
const SCENARIOS = {
  raid: { minTicks: raids.MIN_TICKS, prepare: raids.prepare, create: (world) => raids.createRaid(world, ROOM) },
  // The siege starts like the raid.
  siege: { minTicks: sieges.MIN_TICKS, prepare: raids.prepare, create: (world, run) => sieges.createSiege(world, ROOM, run) },
  wipe: wipe('wipe'),
  'wipe-creeps': wipe('wipe-creeps'),
  'wipe-late': wipe('wipe-late'),
  'wipe-creeps-late': wipe('wipe-creeps-late'),
  'wipe-second': wipe('wipe-second'),
};
if (args.includes('--scenario') && !Object.hasOwn(SCENARIOS, scenario || '')) {
  console.error(`the scenarios are: ${Object.keys(SCENARIOS).map((name) => `--scenario ${name}`).join(', ')}`);
  process.exit(2);
}
const chosen = scenario ? SCENARIOS[scenario] : null;
if (chosen && chosen.gcl) {
  if (seed === null) {
    console.error(`--scenario ${scenario} needs --map: the default room has no neighbors to claim`);
    process.exit(2);
  }
  gcl = chosen.gcl;
  wide = chosen.wide;
}
if (chosen && ticks < chosen.minTicks) {
  console.error(`--scenario ${scenario} needs at least ${chosen.minTicks} ticks`);
  process.exit(2);
}

// Knights can't read job logs, so a failed run in GitHub Actions says why in an error annotation. On stderr: Deploy
// reads only the RESULT line of stdout.
function reportFailure(why) {
  if (process.env.GITHUB_ACTIONS) process.stderr.write(failure(args, why));
}

// The rooms Memory.scouting holds as seen, counted by their steps from the nearest home.
function scoutedBySteps(record) {
  const count = {};
  for (const { seen, steps } of Object.values(record)) if (seen) count[steps] = (count[steps] || 0) + 1;
  return count;
}

async function main() {
  // A scenario or a level changes the colony after the bot is added and before the server starts.
  let prepare = null;
  if (chosen) prepare = (world, spawn) => chosen.prepare(world, ROOM, spawn);
  if (level) prepare = (world) => levels.setLevel(world, ROOM, level);
  const { server, bot, errors, bucket, rival: poorRival, rooms, leftovers: left, keepers: keeperRoom } = await startColony({ src: start ? startSrc : src, start, seed, prepare, wide, deep, poor, reserved, lapse, contest, split, keepers, late, leftovers, beyond, detour, swamp, rough, narrow, passage, novice, worldSize: from && market ? markets.FAR.worldSize : null });
  let deadTicks = 0;
  let maxDeadTicks = 0;
  let cpuMax = 0;
  let last = null;
  try {
    const warmed = level || (chosen && chosen.level); // the level the warm-up is played at
    if (stock) await levels.wantStock(server, bot, ROOM, stock);
    if (market && !start) await markets.wantMarket(server, bot, ROOM, level, { offers: market, bare });
    if (warmed) await levels.warmUp(server, ROOM, warmed);
    if (stock) await levels.fillStock(server, ROOM, stock, ticks, levels.isOwn(src));
    if (start) await live.playStart(server, bot, start, loadModules(src), vacated ? live.vacatedRooms(start, detour) : []);
    // After the warm-up of a start, which has no orders to read.
    if (market) {
      await markets.openMarket(server, bot, { home: ROOM, neighbors: neighborsOf(rooms), level, offers: market, book, own: levels.isOwn(src), poor, bare, far: Boolean(start) });
    }
    const compoundAtStart = market || stock ? await markets.compoundInRooms(server, rooms) : 0;
    const before = start ? start.warmUp : warmed ? levels.WARM_UP : 0; // ticks the game has played when the run starts
    if (gcl) await levels.setGcl(server, bot, gcl);
    const cores = coresFrom && (await addCores(server, seed, neighborsOf(rooms), Number(coresFrom)));
    // The rival of a poor map is there from the start (sim/world.cjs); this one, like the cores, comes after the warm-up.
    const rival = contest !== null && !poor ? addRival(server, bot, contestRooms(rooms, gcl), contest) : poorRival;
    const storageStart = levels.standing(await server.world.roomObjects(ROOM)).storage; // what the warm-up gave for free
    let scouting = null; // Memory.scouting, as last seen (#114)
    let decay = 0; // summed over the samples that have the home room
    let decaySamples = 0;
    const energyAtStart = await levels.energySpent(server, bot);
    let energyScored = energyAtStart; // before the last tick, which Memory.stats and so the score leave out
    let energyBeforeLast = energyAtStart; // when the last RECENT ticks begin
    let energyBeforeClaims = energyAtStart; // and when the last LAST_CLAIM ticks do, for --leftovers
    const energyAt = []; // controllerEnergy as it would be for a run that ends there
    const claimers = new Set(); // names of the claimers seen, for --novice and --leftovers
    const dismantlers = new Set(); // and of the dismantlers, for --leftovers walls
    let claimersAlive = 0;
    const played = chosen ? chosen.create(server.world, { rooms, bot: bot.id, log: (line) => console.log(line) }) : null;
    const raiders = raidersFrom && createRaiders(server.world, { home: ROOM, rooms, bot: bot.id, from: Number(raidersFrom), invaders, only: raidRoom, every: raidEvery });
    if (raidRoom && raidRoom !== 'new' && !rooms.includes(raidRoom)) throw new Error(`--raid-room ${raidRoom}: the map has no such room`);
    const stall = raidRoom && raidRoom !== 'new' && createStall(server, Object.keys(start ? start.homes : { [ROOM]: 1 }), Number(raidersFrom));
    const meter = await startMeter(bot, server, ROOM, { neighbors: neighborsOf(rooms), every: contest === null ? 10 : 1, byRole: Boolean(gcl || start), rows: Boolean(gcl || start), homeLevels: Boolean(start), keepers: keeperRoom, ...(raiders && { orders: src }) });
    const curve = start && { step: live.CURVE_STEP, energy: [], built: [] }; // after every step, from the start on
    const builtSoFar = start && live.siteMeter(server, bot);
    let built = 0;
    const started = Date.now();
    const cutBefore = bucket.cutTicks; // the warm-up's don't count
    // Where the energy goes. It reads every room each tick, so the benchmark turns it off for lines that drop the fields.
    let spending = null;
    let readRooms = null;
    if (!args.includes('--no-spent')) {
      readRooms = roomReader(server, rooms);
      spending = createSpending((await readRooms()).objects, { running: Boolean(warmed || start), user: bot.id });
    }
    for (let i = 1; i <= ticks; i++) {
      // Before the tick, as controllerEnergy leaves out the last one: a shorter run has the same number.
      if (i === ticks) energyScored = await levels.energySpent(server, bot);
      if (onCurve(i, ticks)) energyAt.push(Math.round((await levels.energySpent(server, bot)) - energyAtStart));
      await server.tick();
      if (spending) {
        const { objects: now, events } = await readRooms();
        spending.tick(now, events);
      }
      if (start) {
        built = await builtSoFar();
        if (i % curve.step === 0) {
          curve.energy.push(Math.round((await levels.energySpent(server, bot)) - energyAtStart));
          curve.built.push(built);
        }
      }
      // For a run that is stopped before its end: sim/compare.cjs publishes how far it came.
      if (i % live.CURVE_STEP === 0) console.log(`PROGRESS ${JSON.stringify({ tick: i, energy: Math.round((await levels.energySpent(server, bot)) - energyAtStart), ...(start && { built }) })}`);
      if (played) await played.tick(i);
      if (raiders) await raiders.tick(i);
      if (stall) await stall.tick(i);
      if (leftovers && i === ticks - LAST_CLAIM) energyBeforeClaims = await levels.energySpent(server, bot);
      if (i === ticks - levels.RECENT) energyBeforeLast = await levels.energySpent(server, bot);
      const memory = JSON.parse((await bot.memory) || '{}');
      const sample = i % 10 === 0 || i === ticks;
      await meter.tick(memory, sample);
      // Every tick: the entry of a dead creep is gone from Memory soon.
      if (spending && keeperRoom) spending.note(memory.creeps);
      scouting = memory.scouting || scouting;
      if (novice || leftovers) {
        const now = Object.entries(memory.creeps || {}).filter(([, creep]) => creep.role === 'claimer').map(([name, creep]) => `${name} ${creep.room}`);
        now.forEach((name) => claimers.add(name));
        claimersAlive = now.length;
        for (const [name, creep] of Object.entries(memory.creeps || {})) if (creep.role === 'dismantler') dismantlers.add(name);
      }
      if (raiders) raiders.read(memory);
      if (!sample) continue;
      last = memory.stats || last;
      const counts = last && last.rooms && last.rooms[ROOM];
      if (counts && Number.isFinite(counts.decay)) {
        decay += counts.decay;
        decaySamples++;
      }
      if (last) cpuMax = Math.max(cpuMax, last.cpu);
      deadTicks = last && last.creeps > 0 ? 0 : deadTicks + 10;
      maxDeadTicks = Math.max(maxDeadTicks, deadTicks);
      if (i % 250 === 0) console.log(`tick ${i}: ${JSON.stringify(last)}`);
    }
    const room = last && last.rooms[ROOM];
    const energyAtEnd = await levels.energySpent(server, bot);
    const objects = await server.world.roomObjects(ROOM);
    let owned = 0; // a reserved controller has no user
    for (const name of rooms) {
      owned += (await server.world.roomObjects(name)).filter((o) => o.type === 'controller' && o.user === bot.id).length;
    }
    const trade = market ? await markets.deals(server, bot) : null;
    const compoundUsed = market || stock ? compoundAtStart + (trade ? trade.compoundBought : 0) - (await markets.compoundInRooms(server, rooms)) : null;
    const result = {
      ...(seed !== null && { seed }),
      ...(wide && { wide }),
      ...(deep && { deep }),
      ...(poor && { poor }),
      ...(keepers && { keepers }),
      ...(reserved && { reserved }),
      ...(lapse && { lapse }),
      ...(rival && { contest, ...rival }),
      ...(split && { split }),
      ...(leftovers && { leftovers: left, ...(leftovers === 'walls' && { walls: true, dismantlers: dismantlers.size }), claimers: claimers.size, ...(ticks > LAST_CLAIM && { last2500: Number(((energyScored - energyBeforeClaims) / LAST_CLAIM).toFixed(2)) }) }),
      ...(cores && { cores: true, coresFrom: Number(coresFrom), ...cores.result() }),
      ...(raiders && (({ pass, ...came }) => came)(raiders.result())),
      ...(raidRoom && { raidRoom, ...(stall && { sinceRaid: stall.result() }) }),
      ...(raidEvery && { raidEvery }),
      ...(invaders && { invaders }),
      ...(from && { from, ...(firstLevel && { firstLevel }), built, ...(beyond && { beyond }), ...(detour && { detour }), ...(swamp && { swamp }), ...(rough && { rough }), ...(narrow && { narrow }), ...(passage && { passage }), ...(vacated && { vacated }) }),
      ...(level && { level }),
      ...(stock && { stock }),
      ...(market && { market: true, prices: markets.prices(market) }),
      ...(book && { book }),
      ...(bare && { bare }),
      ...(gcl && { gcl }),
      ...(scouting && { scouted: scoutedBySteps(scouting) }),
      ...(late && { late }),
      ticks,
      seconds: Math.round((Date.now() - started) / 1000),
      rcl: room ? room.rcl : 0,
      progress: room ? room.progress : 0,
      creeps: last ? last.creeps : 0,
      cpuMax: Number(cpuMax.toFixed(2)),
      ...meter.result(energyScored - energyAtStart),
      maxDeadTicks,
      errors: errors.length,
      cutTicks: bucket.cutTicks - cutBefore,
      ...trade,
      ...(compoundUsed !== null && { compoundUsed }),
      // Hits of every container that stands at the end, to see whether repairs keep up. A new one has 250,000.
      containers: objects.filter((o) => o.type === 'container').map((o) => o.hits),
      controllerPerTick: Number(((energyAtEnd - energyAtStart) / ticks).toFixed(3)),
      ...levels.standing(objects),
      storageStart,
      // Energy that piles in the home room and the neighbors it can see lose per tick, the mean over the samples.
      decayPerTick: Number((decaySamples ? decay / decaySamples : 0).toFixed(3)),
      // All energy into the colony's controllers during the run, whichever room, and the rooms it owns at the end.
      controllerEnergy: Math.round(energyScored - energyAtStart),
      ...(curve && lastPerTick(curve)),
      ...(energyAt.length && { energyAt }),
      rooms: owned,
      ...(novice && { novice, ...live.claimResult({ seen: claimers.size, alive: claimersAlive, claimed: owned - Object.keys(start.homes).length }) }),
    };
    // `roleCost` is only for the file: the RESULT line has little room.
    const { roleCost, ...spent } = spending ? spendingResult(spending, ticks) : {};
    Object.assign(result, spent);
    if (spending && keeperRoom) result.keeperPerTick = keeperResult(spending, keeperRoom, result.keeperEnergy, ticks);
    // Alive is not enough: a stuck colony keeps its first creep and never upgrades. Each check is named for what is
    // wrong when it is false.
    const checks = {
      'no home room': Boolean(room),
      'stats stopped': Boolean(last) && last.tick >= before + ticks - 20,
      'never upgraded': result.rcl > 1 || result.progress > 0,
      'fewer than 3 creeps': result.creeps >= 3,
      'dead for 50 ticks': maxDeadTicks < 50,
      'CPU bucket empty': bucketOk(result.bucketMin),
      errors: errors.length === 0,
      'tick cut off': result.cutTicks === 0,
    };
    // A colony that starts above level 1 has not proved anything by its level.
    if (level || start) checks['no upgrading at the end'] = energyAtEnd > energyBeforeLast;
    result.pass = Object.values(checks).every(Boolean);
    const failed = Object.keys(checks).filter((name) => !checks[name]);
    if (played) {
      const { pass, ...outcome } = played.result();
      Object.assign(result, outcome, { pass: result.pass && pass });
      if (!pass) failed.push(`scenario ${JSON.stringify(outcome)}`);
    }
    if (raiders) {
      if (!raiders.result().pass) {
        result.pass = false;
        const why = raidRoom === 'new' ? 'no newly claimed room without a spawn was mined' : 'no neighbor room was mined';
        failed.push(`no raider came: ${why}`);
        console.log(`raider came: none, ${why}`);
      }
      raiders.lines(ticks).forEach((line) => console.log(line));
    }
    // Lines of their own, and only in the file: a RESULT line with them would not fit into a notice.
    const rows = meter.rows();
    rowLines(rows).forEach((line) => console.log(line));
    // For sim/bench.cjs, which compares runs of different lengths at one tick.
    if (curve) console.log(`CURVE ${JSON.stringify(curve)}`);
    console.log(`RESULT ${JSON.stringify(result)}`);
    [...new Set(errors)].slice(0, 5).forEach((e) => console.log(e));
    if (out) fs.writeFileSync(out, JSON.stringify({ ...result, ...(rows.length && { rows }), ...(roleCost && { roleCost }), ...(curve && { curve }) }, null, 2) + '\n');
    if (!result.pass) reportFailure(`failed: ${failed.join(', ')}${errors.length ? `. First error: ${errors[0]}` : ''}`);
    return result.pass ? 0 : 1;
  } finally {
    stopColony(server);
  }
}

main().then((code) => process.exit(code), (err) => {
  console.error(err);
  reportFailure(`the run crashed: ${(err && err.stack) || err}`);
  process.exit(1);
});
