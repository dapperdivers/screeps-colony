#!/usr/bin/env node
// Runs sim/run.cjs on several maps, as many at once as there are cores: three fixed seeds and one made from today's date (UTC),
// so there is always a map nobody has tuned for. After LIMIT_MS no further run starts and those running are stopped: each
// such run still gets its one RESULT line, with `"pass":false,"timedOut":true`, so that the scores that are ready get
// published (#201). The order is therefore by what matters, and the longest runs come first, so that no core stands idle
// at the end: LEVEL_SEED from level 1, LONG times as long as asked for, to see levels 5 and 6 and a second room come
// (`"long"`, #191). The map 1 run of the asked length is not played: its line is read off the long one (`"fromLong"`),
// unless that has no `energyAt` entry for those ticks.
// Then the runs as long as asked for: one wide run of LEVEL_SEED from WIDE_LEVEL with GCL, to judge a second room, one of
// RICH_SEED the same way, where the spawn is what limits (#169; `"rich"`: the same map every day, whose neighbors offer
// more than the colony can use), one wide run of LEVEL_SEED from WIDE_LEVEL, the deep poor map of DEEP_SEED from
// DEEP_LEVEL with GCL (`"deep"`, #236), then the maps from level 1 and the poor maps of POOR_SEEDS. The short runs follow,
// by what they show, as the last ones are lost when the time runs out (#207, #244). First those that move, LEVEL_TICKS
// long: one from STOCK_LEVEL that has to buy STOCK at MARKET with a book of BOOK (`"market"`, sim/market.cjs), runs that
// start at each of LEVELS on one map, from MARKET_LEVEL on with a market too, at LEVEL_MARKET (#199, #225), the other wide
// maps of the fixed seeds and the wide map of LEVEL_SEED from SPAWNS_LEVEL, and one from WIDE_LEVEL with a player's
// raiders in the neighbors (`"raiders"`, sim/raiders.cjs, #259). Then those that hardly ever move: LEVEL_SEED
// poor from WIDE_LEVEL with GCL (TWO_POOR_TICKS), the poor maps of RESERVED_SEEDS with the free neighbor reserved by the
// other player (`"reserved"`) and one more on LEVEL_SEED with a rival who reserves the free neighbor from CONTEST_FROM
// (`"contest"`), both RIVAL_TICKS long whatever ticks are asked for, one from STOCK_LEVEL with a terminal full of STOCK
// (`"stock"`) and one from WIDE_LEVEL whose neighbors invader cores take (`"cores"`). Last the raid scenario (fixed at
// RAID_TICKS too) on each map, then on RAID_ONLY_SEEDS (#235), which no average counts: the raid's average stays maps 1
// to 3. Prints one RESULT line per run.
// main() writes all of it through `out`, so that tests need not mock process.stdout, which the test runner reports with.
// When all have ended, it prints one line that starts with `benchmark seconds`: see summary().
// Usage: node sim/bench.cjs [ticks]
// Exits 1, after all runs have ended, if any of them fails or timed out.
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { parseMarket, prices } = require('./market.cjs');
const { CURVE_EVERY, onCurve } = require('./meter.cjs');

const TICKS = 20000;
// The Benchmark job is stopped after 60 minutes, and its setup takes about 4 without the cache: don't go above 52.
const LIMIT_MS = 50 * 60 * 1000;
const GRACE_MS = 10000; // from SIGTERM to SIGKILL; longer than sim/parent.cjs gives its child
const LONG = 3; // the long line plays this many times the ticks
const RAID_TICKS = 2000;
const LEVELS = [5, 7, 8]; // level 6 without stock or market scored what level 5 does (#201), level 4 never moved alone (#207)
// Of LEVELS, from here on with LEVEL_MARKET: a nearly empty lab goes first from level 7 (#225), and at level 8 without a
// market the controller takes 15 per tick whatever the code does (#199).
const MARKET_LEVEL = 7;
const LEVEL_MARKET = 'GH=9.15,XGH2O=18.57';
const LEVEL_TICKS = 5000;
const LEVEL_SEED = '1';
const WIDE_LEVEL = 4;
const SPAWNS_LEVEL = 7; // on the wide map of LEVEL_SEED, where one spawn is the limit and a second one pays (#195)
const GCL = 2;
const DEEP_SEED = '2'; // poor, with rooms two further out, for a second room behind a young home's neighbors (#236)
const DEEP_LEVEL = 5;
const TWO_POOR_TICKS = 8000; // a second room on a poor map, where a creep once walked out of it (#139)
const CONTEST_FROM = 6700; // the tick from which the rival of the contest line comes for the free neighbor
const RIVAL_TICKS = 10000; // the reserved and the contest line; 20,000 cost twice as much and they never moved (#244)
const CORES_FROM = 500; // the tick from which invader cores take the neighbors, on LEVEL_SEED from WIDE_LEVEL (#51)
const RAIDERS_FROM = 1000; // the tick from which a player's raiders come into the neighbors, on LEVEL_SEED from WIDE_LEVEL (#259)
const RAIDER_TICKS = 10000; // long enough for all five bodies
const STOCK_LEVEL = 6;
const STOCK = 'GH'; // the cheapest compound that boosts upgraders (#181)
const MARKET = 'GH=9.15'; // the price the market line sells the compound at (#188)
const BOOK = 1000; // worse orders per resource there: more slow the simulator down
const FIXED_SEEDS = ['1', '2', '3'];
const POOR_SEEDS = ['1']; // poor map 3 never moved alone (#207), poor map 2 only ever with map 1 (#244)
const RESERVED_SEEDS = ['1']; // the reserved poor maps only ever moved together (#201, #207)
// Maps whose raid took the spawn while the first tower came too late (#235). Played last, and in no average: that stays
// maps 1 to 3, which Deploy plays as well.
const RAID_ONLY_SEEDS = ['8', '9', '10'];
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

// Each run gets its own process, so a crash on one cannot stop the others. Its output is
// printed in one piece when it ends, so runs living side by side don't mix. Resolves with whether it passed and the
// object of its RESULT line, its heading, the seconds it took and, if the time ran out on it, how (`cut`).
function runMap(job, start, clock, out) {
  const { seed, ticks, raid, level, wide, deep, poor, reserved, contest, cores, raiders, rich, long, gcl, stock, market, book } = job;
  const args = [path.join(__dirname, 'run.cjs'), String(ticks), '--map', seed, ...(raid ? ['--scenario', 'raid'] : []), ...(level ? ['--level', String(level)] : []), ...(stock ? ['--stock', stock] : []), ...(market ? ['--market', market] : []), ...(book ? ['--book', String(book)] : []), ...(wide ? ['--wide'] : []), ...(poor ? ['--poor'] : []), ...(deep ? ['--deep'] : []), ...(reserved ? ['--reserved'] : []), ...(contest ? ['--contest', String(contest)] : []), ...(cores ? ['--cores', String(cores)] : []), ...(raiders ? ['--raiders', String(raiders)] : []), ...(gcl ? ['--gcl', String(gcl)] : [])];
  const heading = `map ${seed}${raid ? ' raid' : ''}${level ? ` level ${level}` : ''}${stock ? ` stock ${stock}` : ''}${market ? ' market' : ''}${wide ? ' wide' : ''}${poor ? ' poor' : ''}${deep ? ' deep' : ''}${reserved ? ' reserved' : ''}${contest ? ` contest ${contest}` : ''}${cores ? ' cores' : ''}${raiders ? ' raiders' : ''}${rich ? ' rich' : ''}${long ? ' long' : ''}${gcl ? ` gcl ${gcl}` : ''}`;
  // The line of a run that has none of its own.
  const missing = (why) => ({ seed, ...(wide && { wide }), ...(poor && { poor }), ...(deep && { deep }), ...(reserved && { reserved }), ...(contest && { contest }), ...(cores && { cores: true, coresFrom: cores }), ...(raiders && { raiders }), ...(rich && { rich }), ...(long && { long }), ...(level && { level }), ...(stock && { stock }), ...(market && { market: true, prices: prices(parseMarket(market, level)) }), ...(book && { book }), ...(gcl && { gcl }), ticks, ...(raid && { scenario: 'raid' }), pass: false, [why]: true });
  if (clock.expired) {
    const result = missing('timedOut');
    out(`${heading}\nRESULT ${JSON.stringify(result)}\n`);
    return Promise.resolve({ passed: false, result, heading, seconds: 0, cut: 'neverStarted' });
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
      if (long) output = output.replace(/^RESULT \{/m, 'RESULT {"long":true,');
      const line = output.split('\n').slice(0, -1).find((l) => l.startsWith('RESULT '));
      let result;
      if (line) {
        result = JSON.parse(line.slice('RESULT '.length));
        if (run.stopped) {
          // Its score stays, but it is no pass.
          Object.assign(result, { pass: false, timedOut: true });
          output = output.replace(line, () => `RESULT ${JSON.stringify(result)}`);
        }
      } else {
        result = missing(run.stopped ? 'timedOut' : 'crashed');
        output += `${output.endsWith('\n') ? '' : '\n'}RESULT ${JSON.stringify(result)}\n`;
      }
      out(output);
      const seconds = result.seconds ?? (Date.now() - began) / 1000; // a stopped or crashed run has no line of its own
      resolve({ passed: Boolean(result.pass) && code === 0, result, heading, seconds, ...(run.stopped && { cut: 'stopped' }) });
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
  return `benchmark seconds: ${Math.round(sum)} summed over all runs, ${atOnce} at once; limit ${limit / 1000}, took ${Math.round(took / 1000)}; never started: ${cut('neverStarted')}; stopped: ${cut('stopped')}`;
}

async function main(ticks, maps = seeds(), start = spawn, limit = LIMIT_MS, grace = GRACE_MS, out = (text) => process.stdout.write(text)) {
  let failed = 0;
  // Whether the long run has an `energyAt` entry at `ticks`, so that its map needs no run of its own.
  const derive = maps.includes(LEVEL_SEED) && onCurve(ticks, LONG * ticks);
  const queue = [
    { seed: LEVEL_SEED, ticks: LONG * ticks, long: true },
    { seed: LEVEL_SEED, ticks, level: WIDE_LEVEL, wide: true, gcl: GCL },
    { seed: RICH_SEED, ticks, level: WIDE_LEVEL, gcl: GCL, rich: true },
    { seed: LEVEL_SEED, ticks, level: WIDE_LEVEL, wide: true },
    { seed: DEEP_SEED, ticks, level: DEEP_LEVEL, poor: true, deep: true, gcl: GCL },
    ...maps.filter((seed) => !(derive && seed === LEVEL_SEED)).map((seed) => ({ seed, ticks })),
    ...POOR_SEEDS.map((seed) => ({ seed, ticks, poor: true })),
    // What moves, from here on short runs.
    { seed: LEVEL_SEED, ticks: LEVEL_TICKS, level: STOCK_LEVEL, market: MARKET, book: BOOK },
    ...LEVELS.map((level) => ({ seed: LEVEL_SEED, ticks: LEVEL_TICKS, level, ...(level >= MARKET_LEVEL && { market: LEVEL_MARKET }) })),
    ...FIXED_SEEDS.filter((seed) => seed !== LEVEL_SEED).map((seed) => ({ seed, ticks: LEVEL_TICKS, level: WIDE_LEVEL, wide: true })),
    { seed: LEVEL_SEED, ticks: LEVEL_TICKS, level: SPAWNS_LEVEL, wide: true },
    { seed: LEVEL_SEED, ticks: RAIDER_TICKS, level: WIDE_LEVEL, raiders: RAIDERS_FROM },
    { seed: LEVEL_SEED, ticks: RAIDER_TICKS, level: DEEP_LEVEL, poor: true, deep: true, gcl: GCL, raiders: RAIDERS_FROM },
    // What hardly ever moves.
    { seed: LEVEL_SEED, ticks: TWO_POOR_TICKS, level: WIDE_LEVEL, poor: true, gcl: GCL },
    ...RESERVED_SEEDS.map((seed) => ({ seed, ticks: RIVAL_TICKS, poor: true, reserved: true })),
    { seed: LEVEL_SEED, ticks: RIVAL_TICKS, poor: true, contest: CONTEST_FROM },
    { seed: LEVEL_SEED, ticks: LEVEL_TICKS, level: STOCK_LEVEL, stock: STOCK },
    { seed: LEVEL_SEED, ticks: LEVEL_TICKS, level: WIDE_LEVEL, cores: CORES_FROM },
    ...maps.map((seed) => ({ seed, ticks: RAID_TICKS, raid: true })),
    ...RAID_ONLY_SEEDS.map((seed) => ({ seed, ticks: RAID_TICKS, raid: true })),
  ];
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
  out(`${summary(runs, atOnce, limit, Date.now() - began)}\n`);
  return failed ? 1 : 0;
}

if (require.main === module) {
  const ticks = /^\d+$/.test(process.argv[2] || '') ? Number(process.argv[2]) : TICKS;
  main(ticks).then((code) => (process.exitCode = code));
}

module.exports = { seeds, main, LEVELS, LEVEL_TICKS, LIMIT_MS, RAID_TICKS };
