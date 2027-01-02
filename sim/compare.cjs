#!/usr/bin/env node
// Runs src/ from a git ref (default origin/main) and from the working tree through sim/run.cjs,
// for the same number of ticks, and prints both results side by side.
// Usage: node sim/compare.cjs [ref] [--ticks n] [--map seed] [--wide | --no-wide] [--poor [--reserved | --lapse] [--split]] [--deep [--keepers]] [--contest tick] [--cores tick] [--raiders tick [--invaders pairs|names]] [--leftovers [walls]] [--level 2-8 [--stock GH|GH2O|XGH2O | --market GH=price[,...] [--book n] [--bare]]] [--gcl 2-8] [--from live|grown [--first-level 7|8] [--novice] [--beyond [--detour] [--vacated]] [--swamp] [--keepers] [--rough share] [--narrow]] [--starts 0,3,7] [--json file]
// Without --map it plays two maps, the default room and map 1 (which has neighbor rooms), and prints one table for each.
// With --map <seed> it plays only that map.
// A plain comparison (no --map, no lab.json, no option that sets a start or a map, --ticks of LIVE_FROM_TICKS or more) also
// plays both sides from the live-like start (LIVE), LIVE.ticks long, first in the queue. Its table is for reading only:
// it changes neither the verdict, the exit code nor --json, and a side that does not finish is only named (#305).
// With --level both sides start at that controller level (sim/level.cjs), and the energy is what the run itself gave.
// With --stock both sides start with that compound (sim/level.cjs). A ref that builds no terminal plays without it.
// With --market both sides trade with an NPC terminal from level 5 on, and --book adds worse orders; with --bare the colony has to build
// what it needs for that itself (sim/market.cjs).
// Both need --map.
// With --wide the generated maps have rooms to mine behind the neighbors (sim/map.cjs). The default room stays as it is.
// With --gcl both sides start with that global control level.
// With --from live both sides start from a colony like the real one (sim/live.cjs), warmed up by the ref's code on both
// sides. It needs --map and sets its own map and levels. --beyond adds its rooms further out, --detour leads to them round by the highway, and --swamp swamp at its home sources.
// --rough and --narrow change its terrain (sim/run.cjs). --from grown starts from
// three grown homes on the map of --from live --beyond. `"warmUp": "own"` in lab.json has each side play the warm-up with
// its own code, for a change that acts before the run starts (#317). --from live goes with --market.
// With --poor the map is as poor as the live room (sim/map.cjs). It needs --map. --reserved, with it, has the free
// neighbor reserved by another player. --lapse, with it, has that player reserve it only for a while (sim/world.cjs).
// --split, with it, cuts the free neighbor in two with walls.
// With --deep, beside --wide or --poor, there is a room to mine behind those too (sim/map.cjs).
// --first-level, with --from, starts the first home at level 7 or 8 (sim/live.cjs).
// With --contest a rival takes rooms from that tick on (sim/world.cjs). It needs --map; on a --poor map only the free one.
// With --cores invader cores take the neighbors from that tick on (sim/invaders.cjs). It needs --map.
// With --raiders a player's raiders walk into the neighbor rooms we mine from that tick on (sim/raiders.cjs). It needs
// --map, and goes without a scenario and without --cores.
// With --starts both sides are played once for each start (--late of sim/run.cjs), and compared by their means: one run
// is off by up to 1.2%. A side passes only if each of its starts does. Not with a siege or a duel.
// With --keepers, beside --poor --deep or --from live, there is a room of source keepers (sim/map.cjs).
// A lab.json in the repository root, which only a lab branch has, can set `level`, `stock`, `market`, `book`, `bare`, `wide`, `deep`, `poor`, `reserved`, `lapse`, `contest`, `split`, `keepers`, `cores`, `raiders`, `invaders`, `gcl`, `from`, `firstLevel`, `beyond`, `detour`, `vacated`, `swamp`, `rough`, `narrow`, `warmUp`, `starts` and `scenario`
// ("siege": both sides play sim/siege.cjs instead, for at least its ticks). The command line wins.
// On a lab branch or with a lab.json, a comparison of one map also plays the raid for both sides, for the lab's table.
// The raid changes neither the verdict nor the exit code.
// With `"alone": true` in lab.json only the working tree is played: `npm run lab` plays main once, on a branch of its own,
// and joins the two. It needs --map and is not for a duel. The JSON then has `baseEnergy: 0`, and it exits 0 or 1.
// A run that a signal of its own ended after it wrote its result is played once more, after all the others, if there is
// still time (RETRY_BY). Only the second run's own end counts. Not for duels.
// `"pack": [{ "name", "commit" }, ...]` in lab.json, which `npm run lab` writes, plays the src/ of each of those commits
// instead of the working tree's, side by side, and the ref too unless `alone`. One that does not finish leaves the others
// as they are. The results go into the notices of packNotices(), and the JSON holds the first variant against the ref.
// In the lab all runs still going STOP_AFTER the start are ended, and what is there is published: `ended` in the notice says
// why a side has no result, and the curve notice how far it came. Without a result of the variant or of the ref there is no
// JSON and the exit code is 2, so that the workflow counts the map as failed and not as a score of 0.
// ("duel", with `bot`, a key of BOTS in sim/versus.cjs, and `safe`, 20,000 by default: both sides play that bot in one
// world through sim/duel.cjs. It needs --map.)
// Exits 1 if the working tree fails the simulator (including a run that does not finish), or its total controller
// energy is more than 5% below the ref, on any map played. Exits 2 if the arguments are bad, the ref is unknown or its
// simulator run does not finish on any map. Runs go side by side, never more than MAX_PARALLEL or the number of cores.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, execFileSync } = require('child_process');

// Loaded when a duel is wanted: duel.cjs needs score.cjs, which needs this file.
const duelSim = () => require('./duel.cjs');
const { FROM_OUTSIDE, diedFrom, endedBy, progressOf, wroteResult } = require('./ending.cjs');
const { CURVE_STEP, checkBeyond, checkDetour, checkFirstLevel, checkKeepers, checkNovice, checkStart, checkSwamp, checkTerrain, checkVacated, marketLevel, checkPassage, checkRaidRoom, parseRaidEvery, parseFirstLevel, parsePassage, parseRough, readStart } = require('./live.cjs');
const { parseGcl, parseLevel, parseStock } = require('./level.cjs');
const { invaderGroups } = require('./raiders.cjs');
const { parseBare, parseBook, parseMarket, prices } = require('./market.cjs');
const { BOTS, download } = require('./versus.cjs');
const { RAID_TICKS } = require('./bench.cjs');
// As MAX_LATE of world.cjs, which loads the engine's mockup and so is not required here.
const MAX_LATE = 30;
const MAX_STARTS = 5;
const { MIN_TICKS: SIEGE_TICKS } = require('./siege.cjs');
const { MAX_BYTES, MAX_NOTICES, annotation } = require('../tools/notice.cjs');
const { REMOTE_KEYS } = require('./meter.cjs');

const ROOT = path.join(__dirname, '..');
const TICKS = 1500; // same as `npm run sim`
const MAX_DROP = 0.05;
const MAX_PARALLEL = 4;
// The jobs of Compare and the lab end after 45 minutes, and setup and the lab's own raid need the rest.
const RETRY_BY = 38 * 60 * 1000; // a run is played again only if it can be over this long after main() began
const STOP_AFTER = RETRY_BY; // in the lab: a job killed at minute 45 would publish nothing at all
const MAX_PACK = 4; // variants in one job
const RETRY_MARGIN = 1.2; // times what the crashed run took
const LAB_FILE = path.join(ROOT, 'lab.json');
const LAB_TITLE = 'Lab numbers'; // tools/lab.cjs finds the notice of a single map by it
const DEFAULT_MAPS = [null, '1']; // the default room (closed, no neighbors), then map 1 (with neighbor rooms)
// The start like the live colony (sim/live.json) with the third room and the rooms beyond, as the benchmark plays it.
const LIVE = { map: '1', from: 'live', gcl: 3, beyond: true, ticks: 10000 };
const LIVE_FROM_TICKS = 10000; // below this a comparison is a quick look, and this would be most of its time
const PLAIN = ['ref', 'ticks', 'jsonOut']; // the options that set no start and no map

function checkStarts(starts, name) {
  const late = (s) => Number.isInteger(s) && s >= 0 && s <= MAX_LATE;
  if (!(Array.isArray(starts) && starts.length >= 1 && starts.length <= MAX_STARTS && starts.every(late) && new Set(starts).size === starts.length)) {
    throw new Error(`${name} must be one to ${MAX_STARTS} different whole numbers from 0 to ${MAX_LATE}, got ${JSON.stringify(starts)}`);
  }
  return starts;
}

function checkPack(pack) {
  const good = (v) => v && typeof v === 'object' && /^[a-z0-9][a-z0-9-]{0,30}$/.test(v.name) && /^[0-9a-f]{40}$/.test(v.commit);
  if (!(Array.isArray(pack) && pack.length >= 1 && pack.length <= MAX_PACK && pack.every(good) && new Set(pack.map((v) => v.name)).size === pack.length)) {
    throw new Error(`pack in lab.json must be one to ${MAX_PACK} variants with different names, each { "name", "commit" }, got ${JSON.stringify(pack)}`);
  }
}

// `level`, `stock`, `market`, `book`, `bare`, `wide`, `deep`, `poor`, `reserved`, `lapse`, `contest`, `split`, `keepers`, `cores`, `raiders`, `invaders`, `gcl`, `starts` and `scenario` from the text of a lab.json. The Lab workflow reads its other keys, `ticks` and `maps`.
function parseLab(text) {
  let lab;
  try {
    lab = JSON.parse(text);
  } catch (err) {
    throw new Error(`lab.json is not JSON: ${err.message}`);
  }
  if (lab === null || typeof lab !== 'object' || Array.isArray(lab)) throw new Error('lab.json must hold an object');
  const { level, stock, market, book, bare, wide, deep, gcl, scenario, poor, reserved, lapse, contest, split, keepers, cores, raiders, invaders, bot, safe, starts, alone, from, firstLevel, beyond, detour, swamp, rough, narrow, passage, raidRoom, raidEvery, warmUp, pack, novice, leftovers, vacated } = lab;
  for (const [key, value] of [['level', level], ['gcl', gcl]]) {
    if (value !== undefined && !(Number.isInteger(value) && value >= 2 && value <= 8)) {
      throw new Error(`${key} in lab.json must be a whole number from 2 to 8, got ${JSON.stringify(value)}`);
    }
  }
  if (stock !== undefined) parseStock(stock, 8, 'stock in lab.json'); // the level can come from the command line
  if (market !== undefined) parseMarket(market, 8, 'market in lab.json');
  if (book !== undefined) {
    if (typeof book !== 'number') throw new Error(`book in lab.json must be a whole number from 1 up, got ${JSON.stringify(book)}`);
    parseBook(book, true, 'book in lab.json'); // the market can come from the command line
  }
  if (scenario !== undefined && scenario !== 'siege' && scenario !== 'duel') throw new Error(`scenario in lab.json can only be "siege" or "duel", got ${JSON.stringify(scenario)}`);
  if (scenario === 'duel') {
    if (typeof bot !== 'string' || !Object.hasOwn(BOTS, bot)) throw new Error(`bot in lab.json must be one of ${Object.keys(BOTS).join(', ')}, got ${JSON.stringify(bot)}`);
    if (safe !== undefined && !(Number.isInteger(safe) && safe >= 0)) throw new Error(`safe in lab.json must be a whole number from 0 up, got ${JSON.stringify(safe)}`);
  } else if (bot !== undefined || safe !== undefined) {
    throw new Error(`${bot !== undefined ? 'bot' : 'safe'} in lab.json needs "scenario": "duel"`);
  }
  if (wide !== undefined && typeof wide !== 'boolean') throw new Error(`wide in lab.json must be true or false, got ${JSON.stringify(wide)}`);
  if (deep !== undefined && typeof deep !== 'boolean') throw new Error(`deep in lab.json must be true or false, got ${JSON.stringify(deep)}`);
  if (bare !== undefined && typeof bare !== 'boolean') throw new Error(`bare in lab.json must be true or false, got ${JSON.stringify(bare)}`);
  if (keepers !== undefined && typeof keepers !== 'boolean') throw new Error(`keepers in lab.json must be true or false, got ${JSON.stringify(keepers)}`);
  if (poor !== undefined && typeof poor !== 'boolean') throw new Error(`poor in lab.json must be true or false, got ${JSON.stringify(poor)}`);
  if (reserved !== undefined && typeof reserved !== 'boolean') throw new Error(`reserved in lab.json must be true or false, got ${JSON.stringify(reserved)}`);
  if (lapse !== undefined && typeof lapse !== 'boolean') throw new Error(`lapse in lab.json must be true or false, got ${JSON.stringify(lapse)}`);
  if (contest !== undefined && !(Number.isInteger(contest) && contest >= 1)) throw new Error(`contest in lab.json must be a whole number from 1 up, got ${JSON.stringify(contest)}`);
  if (split !== undefined && typeof split !== 'boolean') throw new Error(`split in lab.json must be true or false, got ${JSON.stringify(split)}`);
  if (cores !== undefined && !(Number.isInteger(cores) && cores >= 1)) throw new Error(`cores in lab.json must be a whole number from 1 up, got ${JSON.stringify(cores)}`);
  if (raiders !== undefined && !(Number.isInteger(raiders) && raiders >= 1)) throw new Error(`raiders in lab.json must be a whole number from 1 up, got ${JSON.stringify(raiders)}`);
  if (invaders !== undefined) invaderGroups(invaders);
  if (from !== undefined) readStart(from);
  if (firstLevel !== undefined) {
    if (typeof firstLevel !== 'number') throw new Error(`firstLevel in lab.json must be a number, got ${JSON.stringify(firstLevel)}`);
    parseFirstLevel(firstLevel, 'firstLevel in lab.json');
  }
  if (beyond !== undefined && typeof beyond !== 'boolean') throw new Error(`beyond in lab.json must be true or false, got ${JSON.stringify(beyond)}`);
  if (detour !== undefined && typeof detour !== 'boolean') throw new Error(`detour in lab.json must be true or false, got ${JSON.stringify(detour)}`);
  if (novice !== undefined && typeof novice !== 'boolean') throw new Error(`novice in lab.json must be true or false, got ${JSON.stringify(novice)}`);
  if (vacated !== undefined && typeof vacated !== 'boolean') throw new Error(`vacated in lab.json must be true or false, got ${JSON.stringify(vacated)}`);
  if (leftovers !== undefined && typeof leftovers !== 'boolean' && leftovers !== 'walls') throw new Error(`leftovers in lab.json must be true, false or "walls", got ${JSON.stringify(leftovers)}`);
  if (swamp !== undefined && typeof swamp !== 'boolean') throw new Error(`swamp in lab.json must be true or false, got ${JSON.stringify(swamp)}`);
  if (rough !== undefined) {
    if (typeof rough !== 'number') throw new Error(`rough in lab.json must be a number, got ${JSON.stringify(rough)}`);
    parseRough(rough, 'rough in lab.json');
  }
  if (narrow !== undefined && typeof narrow !== 'boolean') throw new Error(`narrow in lab.json must be true or false, got ${JSON.stringify(narrow)}`);
  if (passage !== undefined) parsePassage(passage, 'passage in lab.json');
  if (raidEvery !== undefined && raidEvery !== 'once' && !(Number.isInteger(raidEvery) && raidEvery >= 1)) throw new Error(`raidEvery in lab.json must be "once" or a whole number from 1 up, got ${JSON.stringify(raidEvery)}`);
  if (raidRoom !== undefined && typeof raidRoom !== 'string') throw new Error(`raidRoom in lab.json must be a room name or "new", got ${JSON.stringify(raidRoom)}`);
  if (warmUp !== undefined && warmUp !== 'own') throw new Error(`warmUp in lab.json can only be "own", got ${JSON.stringify(warmUp)}`);
  if (starts !== undefined) checkStarts(starts, 'starts in lab.json');
  if (alone !== undefined && typeof alone !== 'boolean') throw new Error(`alone in lab.json must be true or false, got ${JSON.stringify(alone)}`);
  if (alone && scenario === 'duel') throw new Error('alone in lab.json cannot be combined with the duel: a rival does not play the same twice');
  if (pack !== undefined) {
    checkPack(pack);
    if (scenario) throw new Error(`pack in lab.json cannot be combined with the ${scenario}`);
  }
  return Object.fromEntries(Object.entries({ level, stock, market, book, bare, wide, deep, gcl, scenario, poor, reserved, lapse, contest, split, keepers, cores, raiders, invaders, bot, safe, starts, alone, from, firstLevel, beyond, detour, swamp, rough, narrow, passage, raidRoom, raidEvery, warmUp, pack, novice, leftovers, vacated }).filter(([, value]) => value !== undefined));
}

// Reads the command line without running git or the simulator. `labText` is the content of lab.json, or null without one.
// Throws on bad input, so main can exit 2.
function parseArgs(argv, labText = null) {
  const opts = { ref: null, ticks: TICKS, jsonOut: null, ...(labText !== null && parseLab(labText)) };
  const value = (i, name) => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) throw new Error(`${name} needs a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') {
      opts.jsonOut = value(i, '--json');
      i++;
    } else if (a === '--map') {
      opts.map = value(i, '--map');
      i++;
    } else if (a === '--level') {
      opts.level = parseLevel(argv[i + 1]);
      i++;
    } else if (a === '--stock') {
      opts.stock = value(i, '--stock');
      i++;
    } else if (a === '--market') {
      opts.market = value(i, '--market');
      i++;
    } else if (a === '--book') {
      opts.book = value(i, '--book');
      i++;
    } else if (a === '--from') {
      opts.from = value(i, '--from');
      i++;
    } else if (a === '--first-level') {
      opts.firstLevel = parseFirstLevel(value(i, '--first-level'));
      i++;
    } else if (a === '--beyond') {
      opts.beyond = true;
    } else if (a === '--novice') {
      opts.novice = true;
    } else if (a === '--vacated') {
      opts.vacated = true;
    } else if (a === '--leftovers') {
      opts.leftovers = argv[i + 1] === 'walls' ? argv[++i] : true;
    } else if (a === '--detour') {
      opts.detour = true;
    } else if (a === '--swamp') {
      opts.swamp = true;
    } else if (a === '--rough') {
      opts.rough = parseRough(value(i, '--rough'));
      i++;
    } else if (a === '--narrow') {
      opts.narrow = true;
    } else if (a === '--passage') {
      opts.passage = parsePassage(value(i, '--passage'));
      i++;
    } else if (a === '--raid-room') {
      opts.raidRoom = value(i, '--raid-room');
      i++;
    } else if (a === '--raid-every') {
      opts.raidEvery = parseRaidEvery(value(i, '--raid-every'));
      i++;
    } else if (a === '--gcl') {
      opts.gcl = parseGcl(argv[i + 1]);
      i++;
    } else if (a === '--wide' || a === '--no-wide') {
      opts.wide = a === '--wide';
    } else if (a === '--deep') {
      opts.deep = true;
    } else if (a === '--bare') {
      opts.bare = true;
    } else if (a === '--keepers') {
      opts.keepers = true;
    } else if (a === '--poor') {
      opts.poor = true;
    } else if (a === '--reserved') {
      opts.reserved = true;
    } else if (a === '--lapse') {
      opts.lapse = true;
    } else if (a === '--contest') {
      const v = value(i, '--contest');
      if (!/^[1-9]\d*$/.test(v)) throw new Error(`--contest must be a tick, a whole number from 1 up, got "${v}"`);
      opts.contest = Number(v);
      i++;
    } else if (a === '--cores') {
      const v = value(i, '--cores');
      if (!/^[1-9]\d*$/.test(v)) throw new Error(`--cores must be a tick, a whole number from 1 up, got "${v}"`);
      opts.cores = Number(v);
      i++;
    } else if (a === '--raiders') {
      const v = value(i, '--raiders');
      if (!/^[1-9]\d*$/.test(v)) throw new Error(`--raiders must be a tick, a whole number from 1 up, got "${v}"`);
      opts.raiders = Number(v);
      i++;
    } else if (a === '--invaders') {
      const v = value(i, '--invaders');
      invaderGroups(v);
      opts.invaders = v;
      i++;
    } else if (a === '--starts') {
      const v = value(i, '--starts');
      opts.starts = checkStarts(/^\d+(,\d+)*$/.test(v) ? v.split(',').map(Number) : v, '--starts');
      i++;
    } else if (a === '--split') {
      opts.split = true;
    } else if (a === '--ticks') {
      const v = value(i, '--ticks');
      if (!/^[1-9]\d*$/.test(v)) throw new Error(`--ticks must be a positive whole number, got "${v}"`);
      opts.ticks = Number(v);
      i++;
    } else if (a.startsWith('--')) {
      throw new Error(`unknown option: ${a} (use --ticks <n>, --map <seed>, --wide, --no-wide, --deep, --keepers, --poor, --reserved, --lapse, --contest <tick>, --split, --cores <tick>, --raiders <tick>, --invaders <pairs>, --leftovers [walls], --level <n>, --stock <compound>, --market <compound>=<price>, --book <n>, --bare, --gcl <n>, --from live or grown, --beyond, --detour, --vacated, --novice, --swamp, --rough <share>, --narrow, --passage <1|2>, --raid-room <room|new>, --raid-every <n|once>, --starts <n,n,...> and --json <file>)`);
    } else if (opts.ref === null) {
      opts.ref = a;
    } else {
      throw new Error(`only one git ref can be given, got "${opts.ref}" and "${a}"`);
    }
  }
  if (opts.ref === null) opts.ref = 'origin/main';
  if (opts.from) checkStart(opts);
  checkFirstLevel(opts);
  checkBeyond(opts);
  checkDetour(opts);
  checkSwamp(opts);
  checkNovice(opts);
  checkVacated(opts);
  checkTerrain(opts);
  checkPassage(opts);
  checkRaidRoom(opts);
  if (opts.warmUp && !opts.from) throw new Error('warmUp in lab.json needs "from": no other start has a warm-up that one side plays for both');
  if (opts.pack && !opts.map) throw new Error('pack in lab.json needs --map');
  if (opts.alone && !opts.map) throw new Error('alone in lab.json needs --map');
  if (opts.stock !== undefined) parseStock(opts.stock, opts.level);
  if (opts.market !== undefined) {
    parseMarket(opts.market, marketLevel(opts.from, opts.level, opts.firstLevel));
    if (opts.stock !== undefined) throw new Error('--market and --stock cannot be combined');
    if (!opts.map) throw new Error('--market needs --map: the default room has no neighbors');
  }
  if (opts.book !== undefined) opts.book = parseBook(opts.book, opts.market);
  if (opts.bare) parseBare(opts.market, opts.level);
  if (opts.deep && !opts.poor && !opts.wide) throw new Error('--deep needs --wide or --poor');
  if (opts.deep && !opts.map) throw new Error('--deep needs --map: the default room has no neighbors');
  checkKeepers(opts);
  if (opts.reserved && !opts.poor) throw new Error('--reserved needs --poor');
  if (opts.split && !opts.poor) throw new Error('--split needs --poor');
  if (opts.lapse && !opts.poor) throw new Error('--lapse needs --poor');
  if (opts.lapse && opts.reserved) throw new Error('--lapse cannot be combined with --reserved');
  if (opts.contest && !opts.map) throw new Error('--contest needs --map: the default room has no neighbors');
  if (opts.contest && opts.scenario) throw new Error(`the ${opts.scenario} sets its own enemies: it cannot be combined with contest`);
  if (opts.contest && (opts.reserved || opts.lapse)) throw new Error('--contest cannot be combined with --reserved or --lapse');
  if (opts.cores) {
    if (!opts.map) throw new Error('--cores needs --map: the default room has no neighbors');
    if (opts.scenario) throw new Error(`the ${opts.scenario} sets its own enemies: it cannot be combined with cores`);
  }
  if (opts.leftovers) {
    if (!opts.map) throw new Error('--leftovers needs --map: the default room has no neighbors');
    if (opts.poor || opts.scenario) throw new Error(`--leftovers cannot be combined with ${opts.poor ? '--poor' : `the ${opts.scenario}`}`);
  }
  if (opts.raiders) {
    if (!opts.map) throw new Error('--raiders needs --map: the default room has no neighbors');
    if (opts.scenario) throw new Error(`the ${opts.scenario} sets its own enemies: it cannot be combined with raiders`);
    if (opts.cores) throw new Error('--raiders cannot be combined with --cores');
  }
  if (opts.invaders && !opts.raiders) throw new Error('--invaders needs --raiders <tick>, which says when they come');
  if (opts.poor) {
    if (!opts.map) throw new Error('--poor needs --map: the default room has no neighbors');
    if (opts.wide || opts.scenario) throw new Error(`the poor map cannot be combined with ${opts.wide ? 'wide' : `the ${opts.scenario}`}`);
  }
  if (opts.scenario) {
    if (opts.level || opts.gcl) throw new Error(`the ${opts.scenario} sets its own start: it cannot be combined with level or gcl`);
    if (opts.scenario === 'duel') {
      if (opts.wide) throw new Error('the duel cannot be combined with wide');
      if (!opts.map) throw new Error('the duel needs --map');
      if (opts.safe === undefined) opts.safe = duelSim().SAFE_MODE;
    }
    if (opts.scenario === 'siege' && opts.ticks < SIEGE_TICKS) throw new Error(`the ${opts.scenario} needs at least ${SIEGE_TICKS} ticks, got ${opts.ticks}`);
  }
  if (opts.starts) {
    if (opts.scenario) throw new Error(`the ${opts.scenario} has one start: it cannot be combined with starts`);
    // Only the start at tick 0 is a run without starts.
    if (opts.starts.length === 1 && opts.starts[0] === 0) delete opts.starts;
  }
  return opts;
}

// Energy needed to go from level n to n + 1 (CONTROLLER_LEVELS in the Screeps engine).
const LEVEL_COST = { 1: 200, 2: 45000, 3: 135000, 4: 405000, 5: 1215000, 6: 3645000, 7: 10935000 };

// Raw progress resets at each level, so score the energy of every level already reached plus progress.
// A run with --level got the levels below for free, so only what it added counts.
function controllerEnergy(result) {
  // sim/run.cjs counts it over all rooms. sim/score.cjs only has the level and progress of one.
  if (typeof result.controllerEnergy === 'number') return result.controllerEnergy;
  if (result.level) return Math.round(result.controllerPerTick * result.ticks);
  let total = result.progress || 0;
  for (let level = 1; level < (result.rcl || 0); level++) total += LEVEL_COST[level] || 0;
  return total;
}

// Compares a head result with a base result. Both are sim/run.cjs results.
function verdict(base, head) {
  const baseEnergy = controllerEnergy(base);
  const headEnergy = controllerEnergy(head);
  const drop = baseEnergy > 0 ? (baseEnergy - headEnergy) / baseEnergy : 0;
  const reasons = [];
  if (!head.pass) reasons.push('the new code fails the simulator');
  if (drop > MAX_DROP) reasons.push(`total controller energy is ${(drop * 100).toFixed(1)}% lower than the base`);
  return { ok: reasons.length === 0, reasons, baseEnergy, headEnergy, drop };
}

// The mean parts of each role over several runs. A run without a role made none of it.
function meanParts(runs) {
  const roles = [...new Set(runs.flatMap((parts) => Object.keys(parts || {})))];
  return Object.fromEntries(roles.map((role) => [role, Number((runs.reduce((sum, parts) => sum + ((parts || {})[role] || 0), 0) / runs.length).toFixed(3))]));
}

// The share of remote haulers in all the parts the spawn made, 0 to 1. Undefined when the run didn't say or made none.
function haulerParts({ spawnParts }) {
  const all = Object.values(spawnParts || {}).reduce((a, b) => a + b, 0);
  return all > 0 ? Number(((spawnParts.remoteHauler || 0) / all).toFixed(2)) : undefined;
}

// The mean of each room's numbers over several runs, by default [ours, others', lost].
function meanHeld(runs, places = [0, 1, 2]) {
  const rooms = [...new Set(runs.flatMap((held) => Object.keys(held || {})))];
  // A start that claimed another room has another list: what it didn't follow counts as 0.
  return Object.fromEntries(rooms.sort().map((room) => [room, places.map((i) => Number((runs.reduce((sum, held) => sum + ((held || {})[room]?.[i] || 0), 0) / runs.length).toFixed(3)))]));
}

// [ticks ours, ticks others', times lost] summed over the rooms, or nothing where a run didn't say.
function heldTotals({ held } = {}) {
  if (!held) return {};
  const [heldOurs, heldOthers, roomsLost] = [0, 1, 2].map((i) => Number(Object.values(held).reduce((sum, room) => sum + room[i], 0).toFixed(3)));
  return { heldOurs, heldOthers, roomsLost };
}

// The ticks without our reservation and without a miner, by reason, summed over the remote rooms, or nothing where a run
// didn't say. In the notice as `lapsedTicks`, `closedNoMiner` and so on.
function remoteTotals({ remote } = {}) {
  if (!remote) return {};
  const sum = (key) => Number(Object.values(remote).reduce((all, row) => all + row[REMOTE_KEYS.indexOf(key)], 0).toFixed(3));
  return { lapsedTicks: sum('lapsed'), closedNoMiner: sum('closed'), unreservedNoMiner: sum('unreserved'), onWayNoMiner: sum('onWay'), neverOrdered: sum('none') };
}

// The runs of one side from several starts as one result. Its energy is the rounded mean, it passes only if every run
// does, `cpuMax` is the highest and `bucketMin` the lowest, and the other numbers are means. A level, its progress and the
// tick a rival came can't be averaged: they are left to the runs, as are lists.
function merge(runs) {
  const out = {};
  for (const [key, first] of Object.entries(runs[0])) {
    if (['rcl', 'progress', 'rivalFrom', 'late', 'pass'].includes(key)) continue;
    const values = runs.map((r) => r[key]);
    if (key === 'cpuMax') out[key] = Math.max(...values);
    else if (key === 'bucketMin') out[key] = Math.min(...values);
    else if (key === 'spawnParts') out[key] = meanParts(values);
    else if (key === 'spent' || key === 'decayedAt' || key === 'roleCost') out[key] = meanParts(values);
    else if (key === 'held') out[key] = meanHeld(values);
    else if (key === 'remote') out[key] = meanHeld(values, REMOTE_KEYS.map((_, i) => i));
    else if (typeof first === 'number') out[key] = Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(3));
    else if (typeof first !== 'object') out[key] = first;
  }
  out.controllerEnergy = Math.round(runs.reduce((sum, r) => sum + controllerEnergy(r), 0) / runs.length);
  out.pass = runs.every((r) => r.pass);
  return out;
}

// Writes the src/*.js files of a git ref into dir, so the simulator can load them like the working tree.
function exportRef(ref, dir) {
  const files = execFileSync('git', ['ls-tree', '--name-only', ref, 'src/'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n')
    .filter((f) => f.endsWith('.js'));
  fs.mkdirSync(dir, { recursive: true });
  for (const file of files) {
    const content = execFileSync('git', ['show', `${ref}:${file}`], { cwd: ROOT, maxBuffer: 16 * 1024 * 1024 });
    fs.writeFileSync(path.join(dir, path.basename(file)), content);
  }
  return dir;
}

// Runs a command without blocking, so both sides can run at once. Never rejects: a failure shows in `status`, or in
// `signal` for a process that died from one.
function run(command, args, options) {
  return new Promise((resolve) => {
    execFile(command, args, options, (err, stdout, stderr) => {
      if (stderr) process.stderr.write(stderr);
      resolve({ status: err ? err.code : 0, signal: err && err.signal, stdout });
    });
  });
}

// One side of the duel, in the shape of a sim/run.cjs result: only what a duel measures.
function duelResult({ ticks, closedTicks, closedBy, closedWhy, closedRaiders, fighterOrders, held, remoteRaids, sides: [ours] }) {
  const { energy, spawns, rooms, rcl, creeps, cpuMax, lost } = ours;
  return { ticks, controllerEnergy: energy, pass: spawns > 0, rooms, rcl, creeps, cpuMax, remoteRaids, closedTicks, closedBy, closedWhy, closedRaiders, fighterOrders, held, lost };
}

const howItEnded = ({ status, signal }) => (status === 'ABORT_ERR' ? 'stopped, because the time of the job was up' : signal ? `died from ${signal}` : `exit ${status}`);

// `result` is null if the duel did not finish, and `why` and `ended` say how it ended.
async function runDuel({ label, srcDir, jsonFile, map, safe, bot, theirs }, ticks, spawn) {
  const game = await spawn(process.execPath, duelSim().playArgs(srcDir, theirs, { ticks, map, safe }, jsonFile), { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (game.status || game.signal || !fs.existsSync(jsonFile)) {
    const why = game.signal ? diedFrom(game.signal, jsonFile) : howItEnded(game);
    console.error(`${label}: the duel did not finish (${why})`);
    return { result: null, why, ended: endedBy(game) };
  }
  const played = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
  console.log(`${label}:\n${duelSim().report(bot, played).join('\n')}`);
  return { result: duelResult(played) };
}

/** A RESULT line without `remote`. @param {string} line */
function withoutRemote(line) {
  const { remote, ...rest } = JSON.parse(line.slice('RESULT '.length));
  return `RESULT ${JSON.stringify(rest)}`;
}

// `result` is null if the run did not finish, for example because the colony code made run.cjs throw. `crash` is the
// signal of a run that crashed after it wrote its result, which is worth playing again.
async function runSim({ label, srcDir, jsonFile, map, level, stock, market, book, bare, wide, deep, poor, reserved, lapse, contest, split, keepers, cores, raiders, invaders, gcl, scenario, start, notices, from, firstLevel, beyond, detour, swamp, rough, narrow, passage, raidRoom, raidEvery, novice, leftovers, vacated, startSrc, live, ticks: own }, ticks, spawn) {
  const sim = await spawn(
    process.execPath,
    [path.join(__dirname, 'run.cjs'), String(own || ticks), '--src', srcDir, '--json', jsonFile, ...(map ? ['--map', map] : []), ...(map && wide ? ['--wide'] : []), ...(map && deep ? ['--deep'] : []), ...(map && poor ? ['--poor'] : []), ...(map && keepers ? ['--keepers'] : []), ...(map && reserved ? ['--reserved'] : []), ...(map && lapse ? ['--lapse'] : []), ...(map && contest ? ['--contest', String(contest)] : []), ...(map && split ? ['--split'] : []), ...(map && cores ? ['--cores', String(cores)] : []), ...(map && raiders ? ['--raiders', String(raiders)] : []), ...(map && raiders && invaders ? ['--invaders', invaders] : []), ...(map && raidRoom ? ['--raid-room', raidRoom] : []), ...(map && raidEvery ? ['--raid-every', String(raidEvery)] : []), ...(map && leftovers ? ['--leftovers', ...(leftovers === 'walls' ? ['walls'] : [])] : []), ...(level ? ['--level', String(level)] : []), ...(stock ? ['--stock', stock] : []), ...(market ? ['--market', market] : []), ...(book ? ['--book', String(book)] : []), ...(bare ? ['--bare'] : []), ...(gcl ? ['--gcl', String(gcl)] : []), ...(scenario ? ['--scenario', scenario] : []), ...(start ? ['--late', String(start)] : []), ...(from ? ['--from', from, ...(firstLevel ? ['--first-level', String(firstLevel)] : []), ...(beyond ? ['--beyond'] : []), ...(detour ? ['--detour'] : []), ...(swamp ? ['--swamp'] : []), ...(rough !== undefined ? ['--rough', String(rough)] : []), ...(narrow ? ['--narrow'] : []), ...(passage ? ['--passage', String(passage)] : []), ...(novice ? ['--novice'] : []), ...(vacated ? ['--vacated'] : []), '--start-src', startSrc] : [])],
    { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  const resultLine = (sim.stdout || '').split('\n').find((l) => l.startsWith('RESULT '));
  // A signal after the RESULT line is a crash in the shutdown: never a pass.
  if (sim.signal || !resultLine || !fs.existsSync(jsonFile)) {
    console.error(`${label}: the simulator did not finish (${howItEnded(sim)})`);
    // By the JSON file: in GitHub Actions sim/parent.cjs holds the RESULT line of a crashed run back.
    const crashed = sim.signal && !FROM_OUTSIDE.includes(sim.signal) && wroteResult(jsonFile);
    return { result: null, why: howItEnded(sim), ended: endedBy(sim), progress: progressOf(sim.stdout), ...(crashed && { crash: sim.signal }) };
  }
  // The rows per remote room of the start beyond would make the line too long for a notice.
  console.log(`${label} ${live ? withoutRemote(resultLine) : resultLine}`);
  // The arrivals of --raiders have no place in the RESULT line. tools/notice.cjs keeps these.
  const arrivals = sim.stdout.split('\n').filter((l) => l.startsWith('raider came: ')).map((l) => l.replace('raider came: ', () => `raider came: ${label}: `));
  arrivals.forEach((line) => console.log(line));
  const result = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
  // The Lab workflow publishes only notices that are written here, and a knight can't read its log.
  if (raiders && notices) notices([`${label}: ${result.seconds} seconds`, ...arrivals].join('\n'));
  return { result, progress: progressOf(sim.stdout) };
}

// Runs the jobs with at most min(MAX_PARALLEL, cores) at once. Returns the results in job order; a null is a run that
// did not finish. A run that crashed after its result goes to the end of the queue once, so it delays no first run.
// `began` is when main() did, by the clock `now`. `stopAfter` ms after that all runs are ended and none is started any more.
// A job whose run did not finish gets a `why` and, for programs, `ended`; `progress` is what a run told on its way.
async function runPool(jobs, ticks, spawn, now = Date.now, began = now(), stopAfter = Infinity) {
  const stop = new AbortController();
  const timer = Number.isFinite(stopAfter) ? setTimeout(() => stop.abort(), Math.max(0, stopAfter - (now() - began))) : undefined;
  const spawnUntil = (command, args, options) => spawn(command, args, { ...options, signal: stop.signal });
  const results = [];
  const queue = jobs.map((job, i) => ({ job, i }));
  const minutes = (ms) => `${Math.round(ms / 60000)} min`;
  const play = async ({ job, i, crashedRun }) => {
    if (stop.signal.aborted) {
      results[i] ??= null;
      job.why ??= 'not played, because the time of the job was up';
      job.ended ??= { kind: 'time', tick: 0 };
      console.error(`${job.label}: ${job.why}`);
      return;
    }
    if (job.scenario === 'duel') {
      const { result, ...how } = await runDuel(job, ticks, spawnUntil);
      results[i] = result;
      Object.assign(job, how);
      return;
    }
    const start = now();
    if (crashedRun) {
      if (start - began + RETRY_MARGIN * crashedRun.took > RETRY_BY) {
        console.error(`${job.label}: not played again: no time, ${minutes(start - began)} have gone and it took ${minutes(crashedRun.took)}`);
        return;
      }
      console.error(`${job.label}: played again, because it died from ${crashedRun.signal} after its result was written`);
      // Or a crash before the result would look like a run that wrote one.
      fs.rmSync(job.jsonFile, { force: true });
    }
    const { result, crash, why, ended, progress } = await runSim(job, ticks, spawnUntil);
    results[i] = result;
    Object.assign(job, { why, ended, progress });
    if (crashedRun) console.error(`${job.label}: played again, and ${result ? 'it finished' : 'it did not finish either'}`);
    else if (crash) queue.push({ job, i, crashedRun: { signal: crash, took: now() - start } });
  };
  const worker = async () => {
    while (queue.length) await play(queue.shift());
  };
  try {
    await Promise.all(Array.from({ length: Math.min(MAX_PARALLEL, os.availableParallelism()) }, worker));
  } finally {
    clearTimeout(timer);
  }
  return results;
}

// Stands in for a working-tree run that did not finish, so it is reported as a failure.
const UNFINISHED = { ticks: 0, rcl: 0, progress: 0, creeps: 0, cpuMax: 0, actionsPerTick: 0, movesPerTick: 0, cpuMean: 0, bucketMin: 0, lowBucketTicks: 0, remoteRaids: 0, closedTicks: 0, lateMinerTicks: 0, pass: false };

const mapLabel = (map) => (map ? `map ${map}` : 'the default room');

/** The ticks of home sources that nobody mined (sim/meter.cjs), over all homes. @param {Record<string, any>} [homes] */
function lossTotals(homes) {
  const rows = Object.values(homes || {}).filter((h) => h.unmined !== undefined);
  const sum = (key) => rows.reduce((n, h) => n + h[key], 0);
  return rows.length ? { unmined: sum('unmined'), mending: sum('mending') } : {};
}

// One map's numbers for `npm run lab`, as a notice on the job that played it: the Lab workflow's own result has only the
// energy. A side that did not finish is null, and `ended` says how it ended: { main, variant } of sim/ending.cjs. `pass`
// is there when the variant finished and its colony failed.
// `raid` is the two raid results, where they were played, and a side that did not finish has no number for it. A siege
// notice also says which scenario it was and whether main passed it.
// With starts, it lists them and each side's energy from each of them, in the same order.
function labNumbers({ map, base, head, raid = {}, scenario, bot, starts, runs, warmUp, ended }) {
  const numbers = ({ held, spawnBusy, spawnParts, actionsPerTick, movesPerTick, cpuMax, rivalFrom, cpuMean, bucketMin, lowBucketTicks, remoteRaids, closedTicks, closedBy, closedWhy, closedRaiders, fighterOrders, lost, lateMinerTicks, storage, storageStart, decayPerTick, coresKilled, coreTicks, raidersCame, raidersKilled, sinceRaid, compoundBought, compoundUsed, energyTraded, mineralSold, credits, cutTicks, minedPerTick, carryPerMined, keeperEnergy, keepersKilled, keeperLosses, keeperPerTick, minedHome, minedAway, homes, remote, spent, decayedAt, upgraderUse, roleCost, claimers, claimsRefused }, raided) => ({
    actionsPerTick,
    movesPerTick,
    cpuMean,
    cpuMax,
    bucketMin,
    lowBucketTicks,
    ...(rivalFrom !== undefined && { rivalFrom }),
    remoteRaids,
    closedTicks,
    ...(closedBy && { closedBy, lost }),
    ...(closedWhy && { closedWhy, closedRaiders, fighterOrders }),
    lateMinerTicks,
    // What the run itself put into the storage: a warm-up gives a new one a reserve.
    ...(Number.isFinite(storageStart) && { storageGain: storage - storageStart }),
    decayPerTick,
    spawnBusy,
    haulerParts: haulerParts({ spawnParts }),
    ...(coreTicks !== undefined && { coresKilled, coreTicks }),
    ...(raidersCame !== undefined && { raidersCame, raidersKilled }),
    ...(claimsRefused !== undefined && { claimers, claimsRefused }),
    ...(sinceRaid && { sinceRaid }),
    compoundBought,
    compoundUsed,
    energyTraded,
    ...(mineralSold !== undefined && { mineralSold, credits }),
    cutTicks,
    minedPerTick,
    carryPerMined,
    ...(keepersKilled !== undefined && { keeperEnergy, keepersKilled, keeperLosses }),
    ...(keeperPerTick && { keeperMined: keeperPerTick.mined, keeperCost: keeperPerTick.cost, keeperDecay: keeperPerTick.decayed }),
    minedHome,
    minedAway,
    ...lossTotals(homes),
    ...remoteTotals({ remote }),
    ...heldTotals({ held }),
    ...(spent && { spent, creepCost: spent.creeps }),
    ...(decayedAt && { decayedAt, decayAbroad: decayedAt.abroad }),
    upgraderUse,
    ...(roleCost && { roleCost }),
    ...(raided && Number.isFinite(raided.controllerEnergy) && { raidEnergy: raided.controllerEnergy }),
  });
  const lastOf = (own) => {
    const values = own.map(lastEnergy);
    return values.every(Number.isFinite) && { lastEnergy: Math.round(values.reduce((a, b) => a + b, 0) / values.length) };
  };
  const side = (result, raided, own) => ({
    ...numbers(result, raided),
    ...lastOf(own || [result]),
    ...(result.buildings && { buildings: result.buildings }),
    scores: (own || [result]).map(controllerEnergy),
    // Per run: what the claims cost and brought. A mean over rooms claimed at different ticks says nothing.
    ...(result.leftovers !== undefined && { claims: (own || [result]).map(({ claimers, dismantlers, roomsAt, roomSources, last2500 }) => ({ claimers, dismantlers, roomsAt, roomSources, last2500 })) }),
    // Per run too: the tick at which the newly claimed room that is raided had its first spawn, or null.
    ...(result.raidRoom === 'new' && { spawnsAt: (own || [result]).map((r) => Object.values(r.spawnsAt || {})[0] ?? null) }),
    // Per run: the raids on each home won during it, before its tower (#400).
    ...((own || [result]).some((r) => r.youngRaids) && { youngRaids: (own || [result]).map((r) => r.youngRaids || {}) }),
    ...(starts && own.some((r) => r.rivalFrom !== undefined) && { rivalFrom: own.map((r) => r.rivalFrom) }),
  });
  // Alone there is no main: tools/lab.cjs takes it from the notice of main's own branch.
  const main = base === UNFINISHED ? null : base && { ...side(base, raid.base, runs && runs.base), ...(scenario && { pass: base.pass }) };
  const variant = head === UNFINISHED ? null : side(head, raid.head, runs && runs.head);
  return { map, ...(warmUp && { warmUp }), ...(scenario && { scenario }), ...(bot && { bot }), ...(starts && { starts }), ...(base ? { main } : { alone: true }), variant, ...(variant && !head.pass && { pass: false }), ...(ended && { ended }) };
}

const labNotice = (s) => annotation(LAB_TITLE, JSON.stringify(labNumbers(s)));

const LAST = 20000; // ticks at the end of a longer run whose energy the lab table shows on its own
const CURVE_EVERY = 10000; // ticks between two entries of `energyAt` (sim/meter.cjs)

// The controller energy of a run's last 20,000 ticks, undefined where `energyAt` has no entry for the tick they begin at.
/** @param {any} result */
function lastEnergy({ ticks, energyAt, controllerEnergy: all }) {
  const before = energyAt && energyAt[(ticks - LAST) / CURVE_EVERY - 1];
  return Number.isFinite(before) && Number.isFinite(all) ? all - before : undefined;
}

const LAB_ROWS_TITLE = 'Lab rows'; // tools/lab.cjs prints them with `rows <name>`
const ROWS_BYTES = 4000; // as tools/notice.cjs: GitHub cuts a longer notice

// The rows at every `step`th place, and always the last, with the controller energy since the row shown before. Where a
// row in between has none (level 8), the sum has none either.
function thinRows(rows, step) {
  const kept = [];
  let sums = {};
  rows.forEach((row, i) => {
    for (const [room, { controller }] of Object.entries(row.homes)) sums[room] = sums[room] === null || controller === undefined ? null : (sums[room] || 0) + controller;
    if (i % step !== step - 1 && i !== rows.length - 1) return;
    const homes = Object.fromEntries(Object.entries(row.homes).map(([room, { controller: _, ...home }]) => [room, { ...home, ...(sums[room] !== null && { controller: sums[room] }) }]));
    kept.push({ ...row, homes });
    sums = {};
  });
  return kept;
}

// One side's rows as a notice of its own, short enough not to be cut: { map, side, left, roles, homes, rows }, a row being
// [tick, creeps, [number per role], [[level, energy, capacity, controller] or null per home]]. `left` rows are left out.
function rowsBody(map, side, rows, bytes = ROWS_BYTES) {
  const roles = [...new Set(rows.flatMap((r) => Object.keys(r.roles)))].sort();
  const homes = [...new Set(rows.flatMap((r) => Object.keys(r.homes)))].sort();
  for (let step = 1; ; step++) {
    const kept = thinRows(rows, step);
    const short = kept.map((r) => [r.tick, r.creeps, roles.map((role) => r.roles[role] || 0), homes.map((room) => {
      const h = r.homes[room];
      return h ? [h.level, h.energy, h.capacity, h.controller ?? null] : null;
    })]);
    const body = { map, side, left: rows.length - kept.length, roles, homes, rows: short };
    if (Buffer.byteLength(annotation(LAB_ROWS_TITLE, JSON.stringify(body))) <= bytes || kept.length === 1) return body;
  }
}

const rowsNotice = (map, side, rows) => annotation(LAB_ROWS_TITLE, JSON.stringify(rowsBody(map, side, rows)));

const LAB_REMOTE_TITLE = 'Lab remote'; // `rows <name>` prints it too

// Each remote room's numbers of both sides, the means over the starts: { map, main, variant }, a side being { room: numbers in the order of REMOTE_KEYS }.
function remoteBody(s) {
  const [main, variant] = [s.base?.remote, s.head?.remote];
  return main || variant ? { map: s.map, ...(main && { main }), ...(variant && { variant }) } : null;
}

function printRemote(s) {
  const body = remoteBody(s);
  if (body) console.log(annotation(LAB_REMOTE_TITLE, JSON.stringify(body)));
}

// The first start of a side.
const firstRun = (s, side) => (s.runs ? s.runs[side][0] : s[side]);

const LAB_CURVE_TITLE = 'Lab curve'; // tools/package.cjs reads payback and the last part from it

// The energy into controllers and into buildings after every CURVE_STEP ticks, the means over the starts, of each side
// that has them: { map, step, main, variant }, a side being { energy, built }. Apart from the numbers, which must not be cut.
// `stopped` lists the runs that did not finish, never among the others, which are read as whole runs:
// { side, start, step, energy, built } with the kind, signal or code and tick of its `ended`. `single` says that main and variant, where
// they are whole, are one run each and no mean.
function curveBody(s) {
  const side = (name) => {
    const runs = (s.runs ? s.runs[name] : [s[name]]).map((r) => r?.curve);
    if (!runs.length || !runs.every(Boolean)) return undefined;
    /** @param {string} key */
    const mean = (key) => runs[0][key].map((_, i) => Math.round(runs.reduce((sum, r) => sum + r[key][i], 0) / runs.length));
    return { energy: mean('energy'), ...(runs.every((r) => r.built) && { built: mean('built') }) };
  };
  const [main, variant] = [side('base'), side('head')];
  const body = (stopped) => ({ map: s.map, step: CURVE_STEP, ...(main && { main }), ...(variant && { variant }), ...(stopped?.length && { ...((s.runs?.head || [0]).length === 1 && { single: true }), stopped }) });
  if (!main && !variant && !s.stopped?.length) return null;
  // Short enough not to be cut, also as a line of a pack: with every second point, every fourth and so on.
  for (let every = 1; ; every *= 2) {
    const thin = (values) => values?.filter((_, i) => (i + 1) % every === 0);
    const found = body(s.stopped?.map(({ energy, built, ...run }) => ({ ...run, step: every * CURVE_STEP, energy: thin(energy), ...(built && { built: thin(built) }) })));
    if (!s.stopped?.length || every > 100 || Buffer.byteLength(annotation(LAB_CURVE_TITLE, JSON.stringify(found))) <= MAX_BYTES - 100) return found;
  }
}

/**
 * How the runs of a side without a result ended: { ended, stopped }, the first for the numbers, the second for the curve.
 * A crash says more than the clock, which can have stopped the other starts only because of it.
 * @param {any[]} jobs the side's runs @param {any[]} results in the same order @param {string} side @param {boolean} many
 */
function unfinished(jobs, results, side, many) {
  const open = jobs.filter((job, i) => !results[i] && job.ended);
  const job = open.find((j) => j.ended.kind !== 'time') || open[0];
  const stopped = open.filter((j) => j.progress?.length).map((j) => ({
    side, ...(many && { start: j.start }), ...j.ended, energy: j.progress.map((p) => p.energy), ...(j.progress.every((p) => 'built' in p) && { built: j.progress.map((p) => p.built) }),
  }));
  return { ended: job && { ...job.ended, ...(many && { start: job.start }) }, stopped };
}

function printCurve(s) {
  const body = curveBody(s);
  if (body) console.log(annotation(LAB_CURVE_TITLE, JSON.stringify(body)));
}

// A notice for each side that has rows, apart from the lab's numbers, which must never be cut.
function printRows(s, sides) {
  for (const [side, name] of sides) {
    const rows = firstRun(s, side)?.rows;
    if (rows?.length) console.log(rowsNotice(s.map, name, rows));
  }
}

const LAB_PACK_TITLE = 'Lab pack'; // tools/lab.cjs reads it, and refuses to pack commits whose compare.cjs lacks it
const RAIDERS_TITLE = 'Raiders';

/**
 * What the sides of a packed job say, in the at most 10 notices of a step. Each line is { name, title, body }, or
 * { missing: [[name, title], ...] } for what found no room: `body` is what the notice of that title holds when the side
 * is played alone, and `name` is null for main. The numbers come first, the rows give way first.
 * @param {{ name: string | null, numbers: any, curve: any, remote: any, raiders: string[], rows: any[] | undefined }[]} sides
 * @param {string} map
 */
function packNotices(map, sides) {
  const of = (title, get) => sides.map((s) => ({ name: s.name, title, body: get(s) })).filter(({ body }) => body);
  const fixed = [
    ...of(LAB_TITLE, (s) => s.numbers),
    ...of(LAB_CURVE_TITLE, (s) => s.curve),
    ...of(LAB_REMOTE_TITLE, (s) => s.remote),
    ...of(RAIDERS_TITLE, (s) => s.raiders.length && s.raiders.join('\n')),
  ];
  const rows = (bytes) => of(LAB_ROWS_TITLE, (s) => s.rows?.length && rowsBody(map, 'variant', s.rows, bytes));
  const text = (lines) => annotation(LAB_PACK_TITLE, lines.join('\n'));
  // Each entry goes into the first notice with room for it. Returns those that found none.
  const place = (entries, notices) => entries.filter((entry) => {
    const line = JSON.stringify(entry);
    const at = notices.find((lines) => Buffer.byteLength(text([...lines, line])) <= MAX_BYTES);
    if (at) at.push(line);
    else if (notices.length < MAX_NOTICES && Buffer.byteLength(text([line])) <= MAX_BYTES) notices.push([line]);
    else return true;
    return false;
  });
  // The wrapper of a line needs up to 100 bytes.
  for (let bytes = MAX_BYTES - 100; bytes > 500; bytes = Math.round(bytes * 0.8)) {
    const notices = [];
    if (!place([...fixed, ...rows(bytes)], notices).length) return notices.map(text);
  }
  // Something has to be left out: the longest note that can be needed keeps its place until the real one is known.
  const entries = [...fixed, ...rows(500)];
  const note = (left) => JSON.stringify({ missing: left.map(({ name, title }) => [name, title]) });
  const notices = [[note(entries)]];
  notices[0][0] = note(place(entries, notices));
  return notices.map(text);
}

/**
 * Several variants, and main unless it was not played: no verdict but each run's own.
 * @param {{ name: string | null, head: any, raid: any, runs: any, why?: string, ended?: any, stopped?: any[], raiders: string[] }[]} sides main has no name
 */
function reportPack(sides, { ref, ticks, jsonOut, map, starts, warmUp }) {
  if (warmUp) console.log('each side after its own warm-up');
  const told = sides.map(({ name, head, raid, runs, why, ended, stopped, raiders }) => {
    const s = { map, head: head || UNFINISHED, base: null, raid: { head: raid }, warmUp, stopped, ...(ended && { ended: { variant: ended } }), ...(starts && { starts, runs: { base: [], head: runs } }) };
    console.log(`${name || `main (${ref})`}: ${head ? `total controller energy ${controllerEnergy(head).toLocaleString('en-US')}, simulator pass ${head.pass}, raid ${raid ? `pass ${raid.pass}` : 'not played to its end'}` : `did not finish (${why})`}`);
    // A raid that was not played to its end has no `raid`: that is no pass, and nobody may take it for one.
    const numbers = { ...labNumbers(s), ...(head ? { pass: head.pass, ...(raid && { raid: raid.pass }) } : { why }) };
    return { name, numbers, curve: curveBody(s), remote: remoteBody(s), raiders, rows: firstRun(s, 'head')?.rows };
  });
  packNotices(map, told).forEach((line) => console.log(line));
  const main = sides.find((s) => !s.name);
  const variants = sides.filter((s) => s.name);
  if (main && !main.head) {
    console.error(`cannot compare: the simulator run of ${ref} did not finish`);
    return 2;
  }
  // The workflow's own result is about the first variant.
  const [{ head }] = variants;
  if (!head) return 2;
  if (jsonOut) {
    const v = main ? verdict(main.head, head) : { baseEnergy: 0, headEnergy: controllerEnergy(head) };
    fs.writeFileSync(jsonOut, JSON.stringify({ ref, map, ticks, variant: variants[0].name, head, ...v }, null, 2) + '\n');
  }
  return variants.every((s) => s.head && s.head.pass) ? 0 : 1;
}

// In the lab, a map where the variant or the ref has no result: what there is, and no JSON.
function reportUnfinished(s, { ref }) {
  const said = { ...s, base: s.alone ? null : s.base || UNFINISHED, head: s.head || UNFINISHED };
  console.log(labNotice(said));
  printRows(s, [['base', 'main'], ['head', 'variant']]);
  printCurve(s);
  printRemote(s);
  console.error(`cannot compare: ${[!s.alone && !s.base && `the simulator run of ${ref}`, !s.head && 'that of the working tree'].filter(Boolean).join(' and ')} did not finish`);
  return 2;
}

// One side only: no verdict against a base, and the run passes or not on its own.
function reportAlone(s, { ref, ticks, jsonOut }) {
  const head = s.head || UNFINISHED;
  const energy = controllerEnergy(head);
  console.log(`\nthe working tree alone ran for ${ticks} ticks on ${mapLabel(s.map)}${s.warmUp ? ', after its own warm-up' : ''}: total controller energy ${energy.toLocaleString('en-US')}, level ${head.rcl}, simulator pass ${head.pass}`);
  console.log(labNotice({ ...s, base: null, head }));
  printRows(s, [['head', 'variant']]);
  printCurve(s);
  printRemote(s);
  console.log(head.pass ? '\nOK: the simulator passes' : '\nFAIL: the new code fails the simulator');
  if (jsonOut) {
    // The Lab workflow divides by baseEnergy, so it is 0 and never missing.
    const out = { ref, map: s.map, ticks, alone: true, ...(s.scenario && { scenario: s.scenario }), ...(s.starts && { starts: s.starts, runs: { head: s.runs.head } }), head, baseEnergy: 0, headEnergy: energy, drop: 0, ok: head.pass, reasons: head.pass ? [] : ['the new code fails the simulator'] };
    fs.writeFileSync(jsonOut, JSON.stringify(out, null, 2) + '\n');
  }
  return head.pass ? 0 : 1;
}

function row(name, base, head, diff) {
  return `${name.padEnd(24)}${String(base).padStart(14)}${String(head).padStart(14)}${String(diff).padStart(14)}`;
}

// The table of the live-like start. A side that did not finish is null: it is named, and has `-` in every row.
function printLive(base, head, ref) {
  console.log('');
  console.log(`each side ran for ${LIVE.ticks} ticks on map ${LIVE.map} from ${LIVE.from} and beyond with gcl ${LIVE.gcl}, for reading only`);
  for (const [result, name] of [[base, `base (${ref})`], [head, 'head (working tree)']]) {
    if (!result) console.log(`${name} did not finish`);
  }
  console.log(row('', 'base', 'working tree', 'difference'));
  const shown = (x) => (x === undefined ? '-' : x.toLocaleString('en-US'));
  for (const [label, value] of [
    ['total controller energy', controllerEnergy],
    ['energy per tick, last 5k', (r) => r.lastPerTick],
    ['actions per tick', (r) => r.actionsPerTick],
    ['lowest bucket', (r) => r.bucketMin],
  ]) {
    const [a, b] = [base, head].map((r) => (r ? value(r) : undefined));
    console.log(row(label, shown(a), shown(b), shown(a === undefined || b === undefined ? undefined : Number((b - a).toFixed(3)))));
  }
}

async function main(argv, spawn = run, labFile = LAB_FILE, env = process.env, fetchBot = download, now = Date.now) {
  const began = now();
  let opts;
  let labText;
  try {
    labText = fs.existsSync(labFile) ? fs.readFileSync(labFile, 'utf8') : null;
    opts = parseArgs(argv, labText);
  } catch (err) {
    console.error(`${err.message}\nusage: npm run compare -- [ref] [--ticks n] [--map seed] [--wide | --no-wide] [--poor [--reserved | --lapse] [--split]] [--deep [--keepers]] [--contest tick] [--cores tick] [--raiders tick] [--leftovers [walls]] [--level 2-8 [--stock GH|GH2O|XGH2O | --market GH=price[,...] [--book n] [--bare]]] [--gcl 2-8] [--from live|grown [--first-level 7|8] [--novice] [--beyond [--detour] [--vacated]] [--swamp] [--keepers] [--rough share] [--narrow]] [--starts 0,3,7] [--json file]`);
    return 2;
  }
  const { ref, ticks, jsonOut, map, level, stock, wide, deep, poor, reserved, lapse, contest, split, keepers, cores, raiders, invaders, gcl, scenario, bot, safe, starts, market, book, bare, alone, from, firstLevel, beyond, detour, swamp, rough, narrow, passage, raidRoom, raidEvery, warmUp, pack, novice, leftovers, vacated } = opts;
  const lab = labText !== null || String(env.GITHUB_REF_NAME || '').startsWith('lab/');
  const raided = Boolean(map) && lab && !scenario; // only one map has a notice for the lab

  try {
    execFileSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd: ROOT, stdio: 'ignore' });
  } catch {
    console.error(`unknown git ref: ${ref} (fetch it first, e.g. git fetch origin main)`);
    return 2;
  }

  const maps = map ? [map] : DEFAULT_MAPS;
  const multi = maps.length > 1;
  const tag = (m) => (multi ? ` on ${mapLabel(m)}` : '');
  const plain = labText === null && ticks >= LIVE_FROM_TICKS && Object.keys(opts).every((key) => PLAIN.includes(key));
  let sides;
  let liveSides;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'compare-'));
  try {
    const baseSrc = alone && !from ? null : exportRef(ref, path.join(tmp, 'base'));
    const headSrc = path.join(ROOT, 'src');
    // Downloaded and built once: both sides play against the same copy.
    let theirs;
    if (scenario === 'duel') {
      try {
        theirs = await fetchBot(BOTS[bot], path.join(tmp, 'bot'));
      } catch (err) {
        throw new Error(`cannot compare: ${err.message}`);
      }
    }
    const duelled = scenario === 'duel' ? { bot, safe, theirs } : {};
    const played = [
      { side: 'base', name: `base (${ref})`, srcDir: baseSrc },
      ...(pack ? pack.map(({ name, commit }, i) => ({ side: `v${i}`, name, srcDir: exportRef(commit, path.join(tmp, `src-${i}`)) })) : [{ side: 'head', name: 'head (working tree)', srcDir: headSrc }]),
    ].slice(alone ? 1 : 0);
    const raiderLines = new Map(played.map(({ side }) => [side, []]));
    const saysRaiders = (side) => (text) => (pack ? raiderLines.get(side).push(text) : console.log(annotation(RAIDERS_TITLE, text)));
    const jobs = maps.flatMap((m, i) =>
      (starts || [0]).flatMap((start) =>
        played.map(({ side, name, srcDir }) => ({
          label: `${name}${tag(m)}${starts ? `, start ${start}` : ''}`,
          srcDir,
          jsonFile: path.join(tmp, `${side}-${i}${starts ? `-${start}` : ''}.json`),
          map: m, side, start, level, stock, market, book, bare, wide, deep, poor, reserved, lapse, contest, split, keepers, cores, raiders, invaders, leftovers, gcl, scenario, notices: lab && saysRaiders(side), ...duelled, raidRoom, raidEvery, ...(from && { from, firstLevel, beyond, detour, swamp, rough, narrow, passage, novice, vacated, startSrc: warmUp ? srcDir : baseSrc }),
        })),
      ),
    );
    // Like the Lab workflow's own raid, these ignore level, wide and gcl.
    if (raided) {
      for (const { side, srcDir } of played) {
        jobs.push({ label: `${side} raid`, side, raid: true, srcDir, jsonFile: path.join(tmp, `raid-${side}.json`), map, ticks: RAID_TICKS, scenario: 'raid' });
      }
    }
    // First in the queue: these are the longest runs.
    if (plain) {
      jobs.unshift(...played.map(({ side, name, srcDir }) => ({ ...LIVE, live: true, side, label: `${name} on map ${LIVE.map} ${LIVE.from}`, srcDir, jsonFile: path.join(tmp, `live-${side}.json`), startSrc: baseSrc })));
    }
    // Every run finishes before any verdict, so a base that did not finish gives exit 2 even if a head also failed.
    const results = await runPool(jobs, ticks, spawn, now, began, lab ? STOP_AFTER : undefined);
    // A whole run beside one that was stopped can be compared with it up to there, whatever start it has.
    if (lab && results.some((result) => !result)) {
      results.forEach((result, i) => {
        if (result && !result.curve && jobs[i].progress?.length) result.curve = { step: CURVE_STEP, energy: jobs[i].progress.map((p) => p.energy) };
      });
    }
    const stoppedOf = (side, name) => {
      const own = jobs.map((job, i) => ({ job, result: results[i] })).filter(({ job }) => !job.raid && !job.live && job.side === side);
      return unfinished(own.map(({ job }) => job), own.map(({ result }) => result), name, Boolean(starts));
    };
    const of = (side, m, start) => results[jobs.findIndex((j) => !j.raid && !j.live && j.side === side && j.map === m && j.start === start)];
    // Never the mean of the starts that did finish.
    const whole = (own) => (own.every(Boolean) ? (starts ? merge(own) : own[0]) : null);
    if (pack) {
      return reportPack(played.map(({ side, name }) => {
        const runs = (starts || [0]).map((start) => of(side, map, start));
        const why = jobs.find((j, i) => j.side === side && !j.raid && !results[i])?.why;
        return { name: side === 'base' ? null : name, head: whole(runs), raid: results[jobs.findIndex((j) => j.raid && j.side === side)], runs, why, ...stoppedOf(side, 'variant'), raiders: raiderLines.get(side) };
      }), { ref, ticks, jsonOut, map, starts, warmUp });
    }
    sides = maps.map((m) => {
      const runs = Object.fromEntries(['base', 'head'].map((side) => [side, (starts || [0]).map((start) => of(side, m, start))]));
      return { map: m, base: whole(runs.base), head: whole(runs.head), scenario, warmUp, ...(bot && { bot }), ...(starts && { starts, runs }) };
    });
    if (raided) {
      const raidOf = (side) => results[jobs.findIndex((j) => j.raid && j.side === side)];
      sides[0].raid = { base: raidOf('base'), head: raidOf('head') };
    }
    if (plain) liveSides = ['base', 'head'].map((side) => results[jobs.findIndex((j) => j.live && j.side === side)]);
    if (lab && !multi && (!sides[0].head || (!alone && !sides[0].base))) {
      const [main, variant] = [stoppedOf('base', 'main'), stoppedOf('head', 'variant')];
      return reportUnfinished({ ...sides[0], alone, ended: { ...(main.ended && { main: main.ended }), ...(variant.ended && { variant: variant.ended }) }, stopped: [...main.stopped, ...variant.stopped] }, { ref });
    }
    const missing = sides.filter((s) => !s.base && !alone).map((s) => mapLabel(s.map));
    if (missing.length) {
      throw new Error(`cannot compare: the simulator run of ${ref} did not finish${multi ? ` (${missing.join(', ')})` : ''}`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  if (alone) return reportAlone(sides[0], { ref, ticks, jsonOut });

  // A duel doesn't measure everything: what it leaves out shows as `-`.
  const n = (x) => (x === undefined ? '-' : Number(x).toLocaleString('en-US'));
  const raw = (x) => (x === undefined ? '-' : x);
  const less = (a, b, digits) => (a === undefined || b === undefined ? '-' : digits === undefined ? a - b : (a - b).toFixed(digits));
  const count = (a, b) => (a === undefined || b === undefined ? '-' : n(a - b));
  // The difference of two means would otherwise end in 0000000001.
  const diff = (a, b) => Number((a - b).toFixed(3));
  for (const s of sides) {
    s.head = s.head || UNFINISHED;
    s.v = verdict(s.base, s.head);
    const { base, head, v } = s;
    console.log('');
    console.log(`each side ran for ${ticks} ticks on ${mapLabel(s.map)}${s.map && wide ? ', wide' : ''}${s.map && poor ? ', poor' : ''}${s.map && deep ? ', deep' : ''}${s.map && keepers ? ', keepers' : ''}${s.map && reserved ? ', reserved' : ''}${s.map && lapse ? ', lapse' : ''}${s.map && contest ? `, contest from tick ${contest}` : ''}${s.map && split ? ', split' : ''}${s.map && cores ? `, cores from tick ${cores}` : ''}${s.map && raiders ? `, ${invaders ? `invaders ${invaders}` : 'raiders'} from tick ${raiders}` : ''}${level ? `, from level ${level}` : ''}${stock ? `, with ${stock} in the terminal` : ''}${market ? `, a market with ${market}` : ''}${book ? `, a book of ${book}` : ''}${gcl ? `, with gcl ${gcl}` : ''}${from ? `, from ${from}${firstLevel ? `, first home at level ${firstLevel}` : ''}${beyond ? ' and beyond' : ''}${detour ? ', detour' : ''}${vacated ? ', vacated' : ''}${swamp ? ', swamp' : ''}${rough !== undefined ? `, rough ${rough}` : ''}${narrow ? ', narrow' : ''}${passage ? `, passage ${passage}` : ''}${warmUp ? ', each side after its own warm-up' : ''}` : ''}${scenario === 'duel' ? `, a duel against ${bot} with ${safe} ticks of safe mode` : scenario ? `, the ${scenario}` : ''}`);
    console.log(row('', 'base', 'working tree', 'difference'));
    const times = starts && starts.length > 1 ? ` x${starts.length}` : '';
    console.log(row('ticks', `${base.ticks}${times}`, `${head.ticks}${times}`, head.ticks - base.ticks));
    if (starts) {
      starts.forEach((start, k) => {
        const [b, h] = [s.runs.base[k], s.runs.head[k] || UNFINISHED];
        console.log(row(`level (rcl), start ${start}`, b.rcl, h.rcl, h.rcl - b.rcl));
        console.log(row(`progress, start ${start}`, n(b.progress), n(h.progress), count(h.progress, b.progress)));
        console.log(row(`energy, start ${start}`, n(controllerEnergy(b)), n(controllerEnergy(h)), n(controllerEnergy(h) - controllerEnergy(b))));
        if (b.rivalFrom !== undefined) console.log(row(`rivalFrom, start ${start}`, raw(b.rivalFrom), raw(h.rivalFrom), less(h.rivalFrom ?? undefined, b.rivalFrom ?? undefined)));
      });
    } else {
      console.log(row('level (rcl)', base.rcl, head.rcl, head.rcl - base.rcl));
      console.log(row('controller progress', n(base.progress), n(head.progress), count(head.progress, base.progress)));
    }
    console.log(row('total controller energy', n(v.baseEnergy), n(v.headEnergy), n(v.headEnergy - v.baseEnergy)));
    console.log(row('rooms owned', base.rooms || 0, head.rooms || 0, diff(head.rooms || 0, base.rooms || 0)));
    console.log(row('creeps', base.creeps, head.creeps, diff(head.creeps, base.creeps)));
    console.log(row('max CPU', base.cpuMax, head.cpuMax, less(head.cpuMax, base.cpuMax, 2)));
    console.log(row('mean CPU', raw(base.cpuMean), raw(head.cpuMean), less(head.cpuMean, base.cpuMean, 2)));
    console.log(row('actions per tick', raw(base.actionsPerTick), raw(head.actionsPerTick), less(head.actionsPerTick, base.actionsPerTick, 3)));
    console.log(row('moves per tick', raw(base.movesPerTick), raw(head.movesPerTick), less(head.movesPerTick, base.movesPerTick, 3)));
    console.log(row('lowest bucket', n(base.bucketMin), n(head.bucketMin), count(head.bucketMin, base.bucketMin)));
    console.log(row('low bucket ticks', n(base.lowBucketTicks), n(head.lowBucketTicks), count(head.lowBucketTicks, base.lowBucketTicks)));
    console.log(row('neighbor raids', base.remoteRaids, head.remoteRaids, diff(head.remoteRaids, base.remoteRaids)));
    console.log(row('neighbor ticks closed', n(base.closedTicks), n(head.closedTicks), n(head.closedTicks - base.closedTicks)));
    console.log(row('late miner ticks', n(base.lateMinerTicks), n(head.lateMinerTicks), count(head.lateMinerTicks, base.lateMinerTicks)));
    console.log(row('spawn busy', raw(base.spawnBusy), raw(head.spawnBusy), less(head.spawnBusy, base.spawnBusy, 2)));
    const [haulers, headHaulers] = [haulerParts(base), haulerParts(head)];
    console.log(row('remote hauler parts', raw(haulers), raw(headHaulers), less(headHaulers, haulers, 2)));
    const [away, headAway] = [base, head].map((side) => ({ ...side, ...remoteTotals(side) }));
    for (const [label, key] of [['mined at home', 'minedHome'], ['mined away', 'minedAway'], ['ticks not reserved', 'lapsedTicks'], ['no miner: closed', 'closedNoMiner'], ['no miner: not reserved', 'unreservedNoMiner'], ['no miner: on its way', 'onWayNoMiner'], ['no miner: none ordered', 'neverOrdered']]) {
      if (away[key] === undefined && headAway[key] === undefined) continue;
      console.log(row(label, n(away[key]), n(headAway[key]), key.startsWith('mined') ? less(headAway[key], away[key], 2) : count(headAway[key], away[key])));
    }
    const [rooms, headRooms] = [heldTotals(base), heldTotals(head)];
    if (rooms.heldOurs !== undefined) {
      for (const [label, key] of [['neighbor ticks ours', 'heldOurs'], ['neighbor ticks others', 'heldOthers'], ['neighbor rooms lost', 'roomsLost']]) {
        console.log(row(label, n(rooms[key]), n(headRooms[key]), count(headRooms[key], rooms[key])));
      }
    }
    if (base.coreTicks !== undefined) {
      console.log(row('cores destroyed', base.coresKilled, raw(head.coresKilled), less(head.coresKilled, base.coresKilled)));
      console.log(row('neighbor ticks held by invaders', n(base.coreTicks), n(head.coreTicks), count(head.coreTicks, base.coreTicks)));
    }
    if (base.raidersCame !== undefined) {
      console.log(row('neighbor raiders came', base.raidersCame, raw(head.raidersCame), less(head.raidersCame, base.raidersCame)));
      console.log(row('neighbor raiders killed', base.raidersKilled, raw(head.raidersKilled), less(head.raidersKilled, base.raidersKilled)));
    }
    for (const [label, key] of [['compound bought', 'compoundBought'], ['compound used', 'compoundUsed'], ['energy traded', 'energyTraded'], ['mineral sold', 'mineralSold'], ['credits', 'credits'], ['ticks cut off', 'cutTicks']]) {
      if (base[key] === undefined && head[key] === undefined) continue;
      console.log(row(label, n(base[key]), n(head[key]), count(head[key], base[key])));
    }
    // Of the first start: a mean over several has no homes.
    const [homes, headHomes] = ['base', 'head'].map((side) => firstRun(s, side)?.homes || {});
    for (const room of Object.keys({ ...homes, ...headHomes }).sort()) {
      for (const key of ['level', 'capacity', 'energy', 'spawnBusy', 'at650', 'at800', 'full', 'less50']) {
        const [a, b] = [homes[room]?.[key], headHomes[room]?.[key]];
        console.log(row(`${room} ${key}`, raw(a), raw(b), less(b, a, ['spawnBusy', 'full', 'less50'].includes(key) ? 3 : undefined)));
      }
    }
    console.log(row('simulator pass', base.pass, head.pass, ''));
  }
  if (liveSides) printLive(liveSides[0], liveSides[1], ref);
  if (!multi) {
    console.log(labNotice(sides[0]));
    printRows(sides[0], [['base', 'main'], ['head', 'variant']]);
    printCurve(sides[0]);
    printRemote(sides[0]);
  }
  console.log('');
  const failed = sides.filter((s) => !s.v.ok);
  if (!multi) {
    console.log(failed.length ? `FAIL: ${sides[0].v.reasons.join('; ')}` : 'OK: no regression against the base');
  } else {
    console.log(
      failed.length
        ? `FAIL: ${failed.map((s) => `${mapLabel(s.map)}: ${s.v.reasons.join('; ')}`).join('; ')}`
        : `OK: no regression against the base on ${sides.map((s) => mapLabel(s.map)).join(' and ')}`,
    );
  }

  if (jsonOut) {
    // Without --map, the top level is the default room (as before) and map 1 is in its own object of the same shape.
    const entry = (s) => ({
      ref,
      ...(s.map && { map: s.map }),
      ...(s.map && wide && { wide }),
      ...(s.map && poor && { poor }),
      ...(s.map && deep && { deep }),
      ...(s.map && keepers && { keepers }),
      ...(s.map && reserved && { reserved }),
      ...(s.map && lapse && { lapse }),
      ...(s.map && contest && { contest }),
      ...(s.map && split && { split }),
      ...(s.map && cores && { cores }),
      ...(s.map && raiders && { raiders }),
      ...(s.map && invaders && { invaders }),
      ...(s.map && leftovers && { leftovers }),
      ...(level && { level }),
      ...(stock && { stock }),
      ...(market && { market: true, prices: prices(parseMarket(market, marketLevel(from, level, firstLevel))) }),
      ...(book && { book }),
      ...(bare && { bare }),
      ...(gcl && { gcl }),
      ...(from && { from }),
      ...(firstLevel && { firstLevel }),
      ...(beyond && { beyond }),
      ...(detour && { detour }),
      ...(swamp && { swamp }),
      ...(rough !== undefined && { rough }),
      ...(narrow && { narrow }),
      ...(passage && { passage }),
      ...(novice && { novice }),
      ...(vacated && { vacated }),
      ...(raidRoom && { raidRoom }),
      ...(raidEvery && { raidEvery }),
      ...(warmUp && { warmUp }),
      ...(scenario && { scenario }),
      ...(scenario === 'duel' && { bot, safe }),
      ...(starts && { starts }),
      ticks,
      base: s.base,
      head: s.head,
      ...(starts && { runs: s.runs }),
      baseEnergy: s.v.baseEnergy,
      headEnergy: s.v.headEnergy,
      drop: s.v.drop,
      ok: s.v.ok,
      reasons: s.v.reasons,
    });
    const out = multi ? { ...entry(sides[0]), map1: entry(sides[1]) } : entry(sides[0]);
    fs.writeFileSync(jsonOut, JSON.stringify(out, null, 2) + '\n');
  }
  return sides.every((s) => s.v.ok) ? 0 : 1;
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => (process.exitCode = code),
    (err) => {
      console.error(err.message);
      process.exitCode = 2;
    },
  );
}

module.exports = { duelResult, DEFAULT_MAPS, LAB_CURVE_TITLE, LAB_PACK_TITLE, LAB_REMOTE_TITLE, LAB_ROWS_TITLE, LAB_TITLE, LEVEL_COST, MAX_DROP, MAX_PACK, MAX_PARALLEL, RAIDERS_TITLE, STOP_AFTER, TICKS, controllerEnergy, labNotice, merge, meanHeld, packNotices, parseArgs, parseLab, rowsNotice, run, runPool, verdict, main };
