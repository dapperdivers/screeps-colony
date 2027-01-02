#!/usr/bin/env node
// Runs sim/run.cjs on several maps, as many at once as there are cores: three fixed seeds and one made from today's date (UTC),
// so there is always a map nobody has tuned for. After LIMIT_MS no further run starts and those running are stopped: each
// such run still gets its one RESULT line, with `"pass":false,"timedOut":true`, so that the scores that are ready get
// published (#201). The order is therefore by what matters, and the longest runs come first, so that no core stands idle
// at the end: LEVEL_SEED from level 1, LONG times as long as asked for, to see levels 5 and 6 and a second room come
// (`"long"`, #191). The map 1 run of the asked length is not played: its line is read off the long one (`"fromLong"`),
// unless that has no `energyAt` entry for those ticks.
// Then one that starts like the live colony, with LIVE_GCL and the made-up rooms beyond (`"from":"live","beyond":true`,
// sim/live.json, #299), second so that it is never the one cut off, the same without those rooms (#325), one from three
// grown homes (sim/grown.json, with GROWN_GCL: they claim a fourth room, #376), the same homes with the first one at FIRST_LEVEL
// and no fourth room (`"firstLevel"`, #388), and one from live as it is now, with TWO_ROOMS and no
// rooms beyond. These five are START_TICKS long whatever ticks are asked for (#309), and the lines of the last four are
// trimmed by START_DROP (the second keeps `roomsAt`). The live-like ones without the made-up rooms are also played on
// MORE_SEEDS, MORE_TICKS long, after the wide and the rich line, with lines of only LIVE_KEEP: one map alone swings by
// 3.6%, so when all three of a global level have ended, a line `live-like gcl <n>` has their mean at tick MORE_TICKS (#317). Then the runs with a second room: one wide run of LEVEL_SEED from
// WIDE_LEVEL with GCL, to judge a second room, and one of RICH_SEED the same way, where the spawn is what limits (#169;
// `"rich"`: the same map every day, whose neighbors offer more than the colony can use). These two play at most WIDE_TICKS
// and PAIR_TICKS (#309, #317, #321). Then today's map from level 1, DATE_TICKS long whatever ticks are asked for: the other fixed maps
// are not played from level 1 since #321, as Deploy plays maps 1 to 3 that way after every merge to src/. The short runs
// follow, by what they show, as the last ones are lost when the time runs out (#207, #244).
// First those that move, LEVEL_TICKS long: one of LEVEL_SEED poor from STOCK_LEVEL whose mineral a neighbor buys at SALE
// (`"sale"`, sim/market.cjs, #283), one from TOP_LEVEL that has to buy a boost at LEVEL_MARKET (`"market"`, #199, #225),
// the wide map of LEVEL_SEED from SPAWNS_LEVEL, and one from WIDE_LEVEL with a player's raiders in the neighbors (`"raiders"`,
// sim/raiders.cjs, #259), and of RICH_SEED from WIDE_LEVEL with GCL, where a rival comes for the neighbors of both homes
// from CONTEST_FROM (`"contest"`, #266), one run from each of RIVAL_STARTS (`"late"`, also 0), RIVAL_TICKS long whatever
// ticks are asked for: who holds a room after the rival's first tick is close to chance, so the mean of the three is the
// score (#305). Their lines are trimmed by CONTEST_DROP, as the notices are nearly full. Then those that hardly ever
// move: one from WIDE_LEVEL whose neighbors invader cores take (`"cores"`). Last the raid scenario (fixed at RAID_TICKS too) on each map, then on RAID_ONLY_SEEDS (#235), which no
// average counts: the raid's average stays maps 1 to 3. Prints one RESULT line per run.
// main() writes all of it through `out`, so that tests need not mock process.stdout, which the test runner reports with.
// When all have ended, it prints one line that starts with `benchmark seconds`: see summary().
// A scheduled run (GITHUB_EVENT_NAME is `schedule`) plays dailyQueue() instead: long lines with three rooms, as nothing
// there pays within the ticks above (#366). Each is marked `"daily":true`, and one line has their mean: see dailyMean().
// Usage: node sim/bench.cjs [ticks]
// Exits 1, after all runs have ended, if any of them fails or timed out.
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { parseMarket, prices } = require('./market.cjs');
const { marketLevel } = require('./live.cjs');
const { CURVE_EVERY, onCurve } = require('./meter.cjs');

const TICKS = 20000;
// The Benchmark job is stopped after 60 minutes, and its setup takes about 4 without the cache: don't go above 52.
const LIMIT_MS = 52 * 60 * 1000;
const GRACE_MS = 10000; // from SIGTERM to SIGKILL; longer than sim/parent.cjs gives its child
const LONG = 3; // the long line plays this many times the ticks
const RAID_TICKS = 2000;
// Level 6 without stock or market scored what level 5 does (#201), level 4 never moved alone (#207), level 7 is on the wide
// line from SPAWNS_LEVEL (#299), and the live-like lines have a home at level 5 (#321). With LEVEL_MARKET, as at level 8
// without a market the controller takes 15 per tick whatever the code does (#199).
const TOP_LEVEL = 8;
const LEVEL_MARKET = 'GH=9.15,XGH2O=18.57';
const LEVEL_TICKS = 5000;
const LEVEL_SEED = '1';
const WIDE_LEVEL = 4;
const SPAWNS_LEVEL = 7; // on the wide map of LEVEL_SEED, where one spawn is the limit and a second one pays (#195)
const GCL = 2;
// Of the passage line (#372): map, length, the tick the raider comes and the neighbor it comes to.
const PASSAGE_SEED = '3';
const PASSAGE_TICKS = 800;
const PASSAGE_RAIDERS = 200;
const PASSAGE_ROOM = 'W0S1';
const DEEP_LEVEL = 5; // of the raiders line on the poor map with rooms two further out (#236, #264)
const CONTEST_FROM = 1000; // the tick from which the rival of the contest line comes for the neighbors (#266)
const RIVAL_TICKS = 3000; // of each contest line
const RIVAL_STARTS = [0, 3, 7]; // --late of the three contest lines
// What a contest line has no place for: three of them must fit beside the other lines (tools/notice.cjs).
const CONTEST_DROP = ['containers', 'buildings', 'actionsByRole', 'spawnParts', 'scouted', 'homes', 'reservedAt', 'reservedShare', 'roomSources', 'carryPerMined', 'renewTicks', 'storage', 'storageStart', 'decayPerTick', 'progress'];
const CORES_FROM = 500; // the tick from which invader cores take the neighbors, on LEVEL_SEED from WIDE_LEVEL (#51)
const PAIR_SEED = '3';
const PAIR_FIGHT_TICKS = 1800;
const PAIR_FROM = 200;
const PAIR_KINDS = 'smallMelee,smallRanged+';
const RAIDERS_FROM = 1000; // the tick from which a player's raiders come into the neighbors, on LEVEL_SEED from WIDE_LEVEL (#259)
const RAIDER_TICKS = 10000; // long enough for all five bodies
const STOCK_LEVEL = 6;
const SALE = 'mineral=3.36'; // what a neighbor pays for the home's mineral on the sale line: the price of L in energy's (#283)
const LIVE_MARKET = 'GH=19,mineral=4.12'; // live's prices of 2027-01-02 with energy at 1, on the live line with three rooms (#396)
const FIXED_SEEDS = ['1', '2', '3'];
// Maps whose raid took the spawn while the first tower came too late (#235). Played last, and in no average: that stays
// maps 1 to 3, which Deploy plays as well.
const RAID_ONLY_SEEDS = ['8', '9', '10'];
const DATE_TICKS = 5000; // today's map from level 1: its score can't be compared from day to day anyway (#299, #321)
const WIDE_TICKS = 8000; // of the wide line at most: 10,000 until #321, as the benchmark was still above 3.95 long runs
const PAIR_TICKS = 10000; // of the rich line at most: 20,000 until #309
const START_TICKS = 10000; // of the lines that start like the live colony or from grown homes (#309; the first had 20,000)
const TWO_ROOMS = 2; // the global level of live as it is now
// What the grown line and the one with TWO_ROOMS have no place for in the notices, as with CONTEST_DROP: about 900 bytes are left.
const START_DROP = ['containers', 'buildings', 'actionsByRole', 'spawnParts', 'scouted', 'reservedAt', 'roomSources', 'roomsAt', 'spawnsAt', 'youngRaids', 'renewTicks', 'storage', 'storageStart', 'decayPerTick', 'progress', 'noMiner', 'held'];
const LIVE_DROP = START_DROP.filter((key) => key !== 'roomsAt'); // of the line with LIVE_GCL and no rooms beyond (#325)
const MORE_SEEDS = ['2', '3']; // the live-like lines beside map 1, for a mean of three maps (#317)
const MORE_TICKS = 4000; // of these: with 5,000 the four lines would take a quarter longer, and the benchmark may take 4.0 long runs (#321)
// What the live-like line of map 1 with LIVE_GCL has no place for, since four more lines came (#317).
const LONG_DROP = ['containers', 'buildings', 'scouted', 'storage', 'storageStart', 'decayPerTick', 'progress', 'renewTicks', 'spawnParts', 'actionsByRole', 'lateMinerTicks', 'cutTicks'];
// All that their lines say, and of each of `homes`: four of them must fit into the notices.
const LIVE_KEEP = ['seed', 'from', 'beyond', 'detour', 'rough', 'passage', 'raidRoom', 'raidersCame', 'sinceRaid', 'gcl', 'ticks', 'seconds', 'creeps', 'bucketMin', 'homes', 'minedHome', 'minedAway', 'levelAt', 'roomsAt', 'errors', 'controllerEnergy', 'lastPerTick', 'pass'];
const HOME_KEEP = ['level', 'energy', 'levelAt', 'unmined', 'mending'];
const GROWN_GCL = 4; // of the grown line: a fourth room, where the colony claims one (#376)
const FIRST_LEVEL = 7; // of the first of the grown homes on the line that shows what this level builds (#388)
const LIVE_GCL = 3; // the live-like line, with the third room and the rooms beyond (#294)
const DAILY_TICKS = 40000; // of the lines of a scheduled run (#366)
const DAILY_LAST = 10000; // the ticks at their end that the second mean is over
const RICH_SEED = '20261228'; // six neighbor sources; a fixed one, so that the live room's kind has a line every day (#148)

const seeds = (date = new Date()) => [...FIXED_SEEDS, date.toISOString().slice(0, 10).replaceAll('-', '')];

// The limit of a whole benchmark. `running` holds the simulators of the moment. When the time is up they get SIGTERM,
// which sim/parent.cjs passes on to its child (SIGKILL would leave that one running), and SIGKILL if still there
// `grace` ms later. `clear` ends the timers, so that the process can exit.
function deadline(limit, grace) {
  const clock = { expired: false, running: new Set() };
  let hard;
  const soft = setTimeout(() => {
    clock.expired = true;
    // kill() is false for a process that has ended by itself: its run was not stopped.
    for (const run of clock.running) run.stopped = run.sim.kill('SIGTERM') !== false;
    hard = setTimeout(() => clock.running.forEach((run) => run.sim.kill('SIGKILL')), grace);
  }, limit);
  clock.clear = () => {
    clearTimeout(soft);
    clearTimeout(hard);
  };
  return clock;
}

const only = (object, keys) => Object.fromEntries(Object.entries(object).filter(([key]) => keys.includes(key)));

/**
 * The lines with the mean of the live-like runs of each global level at tick MORE_TICKS, where the shorter ones end. The
 * number is that of the curve of sim/run.cjs, so it has the last tick, which `controllerEnergy` leaves out. A level gets
 * none when one of its runs is missing or was cut.
 */
function liveMeans(runs) {
  const seeds = [LEVEL_SEED, ...MORE_SEEDS];
  return [LIVE_GCL, TWO_ROOMS].flatMap((gcl) => {
    const energy = seeds.map((seed) => {
      const run = runs.find(({ job }) => job.from === 'live' && !job.beyond && !job.passage && job.gcl === gcl && job.seed === seed);
      return run && !run.cut && !run.result.crashed && run.curve ? run.curve.energy[MORE_TICKS / run.curve.step - 1] : undefined;
    });
    if (!energy.every(Number.isFinite)) return [];
    const mean = Math.round(energy.reduce((a, b) => a + b, 0) / energy.length);
    return [`live-like gcl ${gcl} at tick ${MORE_TICKS} without the made-up rooms: mean ${mean}; ${seeds.map((seed, i) => `map ${seed} ${energy[i]}`).join(', ')}`];
  });
}

// The lines of a scheduled run, whatever ticks are asked for: the live-like start with the detour on the three fixed
// maps. No grown one on the fourth core: with it the four did not end in 41 minutes on a runner, the three took 35 (#366).
const dailyQueue = () => FIXED_SEEDS.map((seed) => ({ seed, ticks: DAILY_TICKS, from: 'live', gcl: LIVE_GCL, beyond: true, detour: true, daily: true, drop: LONG_DROP }));

/**
 * The mean of the lines of a scheduled run: of `controllerEnergy`, and of the energy per tick of the last
 * DAILY_LAST ticks, read off the curve. A run that was stopped or crashed is left out, and the line says so. Empty
 * when no such run was planned.
 */
function dailyMean(runs) {
  const planned = FIXED_SEEDS.map((seed) => runs.find(({ job }) => job.daily && job.seed === seed)).filter(Boolean);
  if (!planned.length) return [];
  const done = [];
  const left = [];
  for (const { job, result, cut, curve } of planned) {
    const at = (ticks) => curve?.energy[ticks / curve.step - 1];
    const last = (at(job.ticks) - at(job.ticks - DAILY_LAST)) / DAILY_LAST;
    if (!cut && !result.crashed && Number.isFinite(result.controllerEnergy) && Number.isFinite(last)) done.push({ seed: job.seed, total: result.controllerEnergy, last });
    else left.push(`map ${job.seed} ${cut === 'neverStarted' ? 'not started' : cut ? 'stopped' : result.crashed ? 'crashed' : 'without a score'}`);
  }
  const head = `daily live-like gcl ${LIVE_GCL} detour at tick ${DAILY_TICKS}`;
  if (!done.length) return [`${head}: no mean, ${left.join(', ')}`];
  const row = (key, digits) => `mean ${(done.reduce((sum, run) => sum + run[key], 0) / done.length).toFixed(digits)}; ${done.map((run) => `map ${run.seed} ${run[key].toFixed(digits)}`).join(', ')}`;
  const of = left.length ? `mean of ${done.length} of ${planned.length} maps, ${left.join(', ')}` : `mean of ${done.length} maps`;
  return [`${head}: ${of}; controllerEnergy ${row('total', 0)}; per tick in the last ${DAILY_LAST} ${row('last', 2)}`];
}

// Each run gets its own process, so a crash on one cannot stop the others. Its output is
// printed in one piece when it ends, so runs living side by side don't mix. Resolves with whether it passed and the
// object of its RESULT line, its heading, the seconds it took and, if the time ran out on it, how (`cut`).
function runMap(job, start, clock, out) {
  const { seed, ticks, raid, level, wide, deep, poor, contest, cores, raiders, invaders, rich, long, gcl, market, sale, from, firstLevel, beyond, detour, late, trim, brief, daily, passage, raidRoom, drop = contest ? CONTEST_DROP : trim ? START_DROP : [] } = job;
  const args = [path.join(__dirname, 'run.cjs'), String(ticks), '--map', seed, ...(from ? ['--from', from] : []), ...(firstLevel ? ['--first-level', String(firstLevel)] : []), ...(beyond ? ['--beyond'] : []), ...(detour ? ['--detour'] : []), ...(raid ? ['--scenario', 'raid'] : []), ...(level ? ['--level', String(level)] : []), ...(market ? ['--market', market] : []), ...(wide ? ['--wide'] : []), ...(poor ? ['--poor'] : []), ...(deep ? ['--deep'] : []), ...(contest ? ['--contest', String(contest)] : []), ...(cores ? ['--cores', String(cores)] : []), ...(raiders ? ['--raiders', String(raiders)] : []), ...(invaders ? ['--invaders', invaders] : []), ...(raidRoom ? ['--raid-room', raidRoom] : []), ...(passage ? ['--passage', String(passage)] : []), ...(gcl ? ['--gcl', String(gcl)] : []), ...(late !== undefined ? ['--late', String(late)] : [])];
  // Only the daily lines and the live-like and grown lines of LEVEL_SEED keep `spent`: elsewhere counting it would cost time for nothing.
  if (!(daily || (from && seed === LEVEL_SEED && !brief))) args.push('--no-spent');
  const heading = `map ${seed}${from ? ` ${from}` : ''}${firstLevel ? ` first level ${firstLevel}` : ''}${beyond ? ' beyond' : ''}${detour ? ' detour' : ''}${raid ? ' raid' : ''}${level ? ` level ${level}` : ''}${sale ? ' sale' : market ? ' market' : ''}${wide ? ' wide' : ''}${poor ? ' poor' : ''}${deep ? ' deep' : ''}${contest ? ` contest ${contest}` : ''}${late !== undefined ? ` late ${late}` : ''}${cores ? ' cores' : ''}${raiders ? (invaders ? ' invaders' : ' raiders') : ''}${passage ? ` passage ${passage}` : ''}${rich ? ' rich' : ''}${daily ? ' daily' : ''}${long ? ' long' : ''}${gcl ? ` gcl ${gcl}` : ''}`;
  // The line of a run that has none of its own.
  const missing = (why) => ({ seed, ...(from && { from }), ...(firstLevel && { firstLevel }), ...(beyond && { beyond }), ...(detour && { detour }), ...(wide && { wide }), ...(poor && { poor }), ...(deep && { deep }), ...(contest && { contest }), ...(late !== undefined && { late }), ...(cores && { cores: true, coresFrom: cores }), ...(raiders && { raiders }), ...(invaders && { invaders }), ...(passage && { passage, raidRoom }), ...(rich && { rich }), ...(sale && { sale }), ...(long && { long }), ...(daily && { daily }), ...(level && { level }), ...(market && { market: true, prices: prices(parseMarket(market, level ?? marketLevel(from, level, firstLevel))) }), ...(gcl && { gcl }), ticks, ...(raid && { scenario: 'raid' }), pass: false, [why]: true });
  if (clock.expired) {
    const result = missing('timedOut');
    out(`${heading}\nRESULT ${JSON.stringify(result)}\n`);
    return Promise.resolve({ job, passed: false, result, heading, seconds: 0, cut: 'neverStarted' });
  }
  return new Promise((resolve) => {
    const sim = start(process.execPath, args, { stdio: ['ignore', 'pipe', 'inherit'] });
    const run = { sim, stopped: false };
    clock.running.add(run);
    let output = `${heading}\n`;
    const began = Date.now();
    sim.stdout.on('data', (chunk) => (output += chunk));
    sim.on('error', (err) => console.error(err.message));
    sim.on('close', (code) => {
      clock.running.delete(run);
      // A stopped run may have left half a RESULT line: it would be a second one.
      output = output.replace(/^RESULT [^\n]*$(?![\s\S])/m, '');
      // To the simulator it is a map like any other: only the bench knows that it doesn't count for an average.
      if (rich) output = output.replace(/^RESULT \{/m, 'RESULT {"rich":true,');
      if (sale) output = output.replace(/^RESULT \{/m, 'RESULT {"sale":true,');
      if (long) output = output.replace(/^RESULT \{/m, 'RESULT {"long":true,');
      if (daily) output = output.replace(/^RESULT \{/m, 'RESULT {"daily":true,');
      const line = output.split('\n').slice(0, -1).find((l) => l.startsWith('RESULT '));
      let result;
      // The curve of a run with --from is for liveMeans() only.
      const curve = output.match(/^CURVE (.*)\n/m);
      if (curve) output = output.replace(curve[0], '');
      if (line) {
        result = JSON.parse(line.slice('RESULT '.length));
        // The rows per remote room would not fit: the lines fill nearly all of the notices a step may have.
        delete result.remote;
        for (const key of drop) delete result[key];
        if (brief) {
          result = only(result, LIVE_KEEP);
          if (result.homes) result.homes = Object.fromEntries(Object.entries(result.homes).map(([room, home]) => [room, only(home, HOME_KEEP)]));
        }
        // sim/run.cjs leaves it out for a start at tick 0.
        if (late !== undefined) result.late = late;
        // Its score stays, but it is no pass.
        if (run.stopped) Object.assign(result, { pass: false, timedOut: true });
        output = output.replace(line, () => `RESULT ${JSON.stringify(result)}`);
      } else {
        result = missing(run.stopped ? 'timedOut' : 'crashed');
        output += `${output.endsWith('\n') ? '' : '\n'}RESULT ${JSON.stringify(result)}\n`;
      }
      out(output);
      const seconds = result.seconds ?? (Date.now() - began) / 1000; // a stopped or crashed run has no line of its own
      resolve({ job, passed: Boolean(result.pass) && code === 0, result, heading, seconds, ...(curve && { curve: JSON.parse(curve[1]) }), ...(run.stopped && { cut: 'stopped' }) });
    });
  });
}

/**
 * The line of the run of `ticks` ticks, read off the long run of the same map: its score then, and the level and rooms
 * it had. It passes when the long run does, and has no score when that one has none.
 */
function fromLong(long, passed, ticks) {
  const controllerEnergy = long.energyAt?.[ticks / CURVE_EVERY - 1];
  const upTo = (at = {}) => Object.fromEntries(Object.entries(at).filter(([, tick]) => tick <= ticks));
  const levelAt = upTo(long.levelAt);
  const roomsAt = upTo(long.roomsAt);
  return {
    seed: long.seed,
    ticks,
    fromLong: true,
    ...(controllerEnergy !== undefined && {
      controllerEnergy,
      rcl: Math.max(1, ...Object.keys(levelAt).map(Number)),
      ...(Object.keys(levelAt).length && { levelAt }),
      ...(Object.keys(roomsAt).length && { roomsAt }),
    }),
    pass: passed,
    ...(long.crashed && { crashed: true }),
    ...(long.timedOut && { timedOut: true }),
  };
}

/**
 * The line that shows how close the benchmark came to its limit (#207); tools/notice.cjs lets it through. The seconds of
 * the runs are summed over runs side by side, so it says how many those are: compare the time taken with the limit.
 */
function summary(runs, atOnce, limit, took) {
  const sum = runs.reduce((total, run) => total + run.seconds, 0);
  const cut = (how) => runs.filter((run) => run.cut === how).map((run) => run.heading).join(', ') || 'none';
  // The sum in long runs says how much work the benchmark is whatever the machine (#299). A long run that didn't end by
  // itself took no time that says anything.
  const long = runs.find((run) => run.result.long && !run.cut && !run.result.crashed && run.seconds > 0);
  const ratio = long ? `${(sum / long.seconds).toFixed(1)} times the long run` : 'no long run to compare with';
  return `benchmark seconds: ${Math.round(sum)} summed over all runs, ${atOnce} at once; limit ${limit / 1000}, took ${Math.round(took / 1000)}; never started: ${cut('neverStarted')}; stopped: ${cut('stopped')}; sum: ${ratio}`;
}

/** The lines of a run after a merge or by hand. */
function mergeQueue(ticks, maps, derive) {
  return [
    { seed: LEVEL_SEED, ticks: LONG * ticks, long: true },
    // Starts like the live colony (#299). Second, so that it is never the one cut off.
    // With a market for our mineral, so that the terminal a sale builds is paid for here (#396).
    { seed: LEVEL_SEED, ticks: START_TICKS, from: 'live', gcl: LIVE_GCL, beyond: true, detour: true, market: LIVE_MARKET, drop: LONG_DROP },
    // The same without the made-up rooms, as live is (#325).
    { seed: LEVEL_SEED, ticks: START_TICKS, from: 'live', gcl: LIVE_GCL, drop: LIVE_DROP },
    // The same colony when it has grown, when its first home then reaches level 7, and live as it is now.
    { seed: LEVEL_SEED, ticks: START_TICKS, from: 'grown', gcl: GROWN_GCL, trim: true },
    { seed: LEVEL_SEED, ticks: START_TICKS, from: 'grown', gcl: LIVE_GCL, firstLevel: FIRST_LEVEL, trim: true },
    { seed: LEVEL_SEED, ticks: START_TICKS, from: 'live', gcl: TWO_ROOMS, trim: true },
    { seed: LEVEL_SEED, ticks: Math.min(ticks, WIDE_TICKS), level: WIDE_LEVEL, wide: true, gcl: GCL },
    { seed: RICH_SEED, ticks: Math.min(ticks, PAIR_TICKS), level: WIDE_LEVEL, gcl: GCL, rich: true },
    // The live-like lines on two more maps, so that a mean can judge them.
    ...[LIVE_GCL, TWO_ROOMS].flatMap((gcl) => MORE_SEEDS.map((seed) => ({ seed, ticks: MORE_TICKS, from: 'live', gcl, brief: true }))),
    // Today's map, and map 1 where it can't be read off the long line. Deploy plays the fixed maps from level 1.
    ...maps.filter((seed) => (seed === LEVEL_SEED ? !derive : !FIXED_SEEDS.includes(seed))).map((seed) => ({ seed, ticks: seed === LEVEL_SEED ? ticks : DATE_TICKS })),
    // What moves, from here on short runs.
    { seed: LEVEL_SEED, ticks: LEVEL_TICKS, level: STOCK_LEVEL, poor: true, market: SALE, sale: true },
    { seed: LEVEL_SEED, ticks: LEVEL_TICKS, level: TOP_LEVEL, market: LEVEL_MARKET },
    { seed: LEVEL_SEED, ticks: LEVEL_TICKS, level: SPAWNS_LEVEL, wide: true },
    { seed: LEVEL_SEED, ticks: RAIDER_TICKS, level: WIDE_LEVEL, raiders: RAIDERS_FROM },
    { seed: LEVEL_SEED, ticks: RAIDER_TICKS, level: DEEP_LEVEL, poor: true, deep: true, gcl: GCL, raiders: RAIDERS_FROM },
    ...RIVAL_STARTS.map((late) => ({ seed: RICH_SEED, ticks: RIVAL_TICKS, level: WIDE_LEVEL, gcl: GCL, contest: CONTEST_FROM, late })),
    // A drop spot behind a way one tile wide, with a raider next door from tick 200: idle haulers must not block it (#372).
    { seed: PASSAGE_SEED, ticks: PASSAGE_TICKS, from: 'live', gcl: TWO_ROOMS, passage: 1, raiders: PASSAGE_RAIDERS, raidRoom: PASSAGE_ROOM, brief: true },
    // What hardly ever moves. First, a pair of invaders whose shooter is boosted (#373): read `closedTicks`.
    { seed: PAIR_SEED, ticks: PAIR_FIGHT_TICKS, level: WIDE_LEVEL, raiders: PAIR_FROM, invaders: PAIR_KINDS },
    { seed: LEVEL_SEED, ticks: LEVEL_TICKS, level: WIDE_LEVEL, cores: CORES_FROM },
    ...maps.map((seed) => ({ seed, ticks: RAID_TICKS, raid: true })),
    ...RAID_ONLY_SEEDS.map((seed) => ({ seed, ticks: RAID_TICKS, raid: true })),
  ];
}

/** What a run that GitHub started for `event` plays: only a scheduled one has a list of its own. */
const queueFor = (event, ticks, maps, derive) => (event === 'schedule' ? dailyQueue() : mergeQueue(ticks, maps, derive));

async function main(ticks, maps = seeds(), start = spawn, limit = LIMIT_MS, grace = GRACE_MS, out = (text) => process.stdout.write(text), event = undefined) {
  let failed = 0;
  // Whether the long run has an `energyAt` entry at `ticks`, so that its map needs no run of its own.
  const derive = maps.includes(LEVEL_SEED) && onCurve(ticks, LONG * ticks);
  const queue = queueFor(event, ticks, maps, derive);
  const clock = deadline(limit, grace);
  const began = Date.now();
  const atOnce = os.availableParallelism();
  const runs = [];
  const worker = async () => {
    while (queue.length) {
      const job = queue.shift();
      const run = await runMap(job, start, clock, out);
      const { passed, result } = run;
      runs.push(run);
      if (!passed) failed++;
      if (job.long && derive) out(`map ${job.seed}\nRESULT ${JSON.stringify(fromLong(result, passed, ticks))}\n`);
    }
  };
  await Promise.all(Array.from({ length: atOnce }, worker));
  clock.clear();
  for (const line of [...liveMeans(runs), ...dailyMean(runs)]) out(`${line}\n`);
  out(`${summary(runs, atOnce, limit, Date.now() - began)}\n`);
  return failed ? 1 : 0;
}

if (require.main === module) {
  const ticks = /^\d+$/.test(process.argv[2] || '') ? Number(process.argv[2]) : TICKS;
  main(ticks, undefined, undefined, undefined, undefined, undefined, process.env.GITHUB_EVENT_NAME).then((code) => (process.exitCode = code));
}

module.exports = { seeds, queueFor, main, LIMIT_MS, RAID_TICKS };
