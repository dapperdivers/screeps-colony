#!/usr/bin/env node
// Runs sim/run.cjs on several maps, as many at once as there are cores: three fixed seeds and one made from today's date (UTC),
// so there is always a map nobody has tuned for. The longest runs come first, so that no core stands idle at the end:
// LEVEL_SEED from level 1, LONG times as long as asked for, to see levels 5 and 6 and a second room come (`"long"`, #191).
// Then the runs as long as asked for: one wide run of LEVEL_SEED from WIDE_LEVEL with GCL, to judge a second room, and one of
// RICH_SEED the same way, where the spawn is what limits (#169), then the maps from level 1, the market line (the slowest short run, so it starts early: one from STOCK_LEVEL that has to buy STOCK at MARKET with a book of BOOK, `"market"`, sim/market.cjs), then the poor maps of the fixed seeds, the same again with
// the free neighbor reserved by the other player (`"reserved"`), and one more
// on the first of them with a rival who reserves the free neighbor from CONTEST_FROM (`"contest"`), and RICH_SEED, the same map every day, whose neighbors offer more than the
// colony can use (`"rich"`). Then LEVEL_SEED poor from WIDE_LEVEL with GCL, TWO_POOR_TICKS long. The short runs follow: the wide map of LEVEL_SEED from SPAWNS_LEVEL, the wide maps of the fixed seeds from level
// WIDE_LEVEL and runs that start at each of LEVELS on one map, LEVEL_TICKS long, one from STOCK_LEVEL with a terminal full of STOCK (`"stock"`), one from WIDE_LEVEL whose neighbors invader cores take (`"cores"`), then the raid scenario on each map (fixed
// at RAID_TICKS, whatever ticks are asked for). Prints one RESULT line per run. Usage: node sim/bench.cjs [ticks]
// Exits 1, after all runs have finished, if any of them fails.
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { parseMarket, prices } = require('./market.cjs');

const TICKS = 20000;
const LONG = 3; // the long line plays this many times the ticks
const RAID_TICKS = 2000;
const LEVELS = [4, 5, 6, 7, 8];
const LEVEL_TICKS = 5000;
const LEVEL_SEED = '1';
const WIDE_LEVEL = 4;
const SPAWNS_LEVEL = 7; // on the wide map of LEVEL_SEED, where one spawn is the limit and a second one pays (#195)
const GCL = 2;
const TWO_POOR_TICKS = 8000; // a second room on a poor map, where a creep once walked out of it (#139)
const CONTEST_FROM = 6700; // the tick from which the rival of the contest line comes for the free neighbor
const CORES_FROM = 500; // the tick from which invader cores take the neighbors, on LEVEL_SEED from WIDE_LEVEL (#51)
const STOCK_LEVEL = 6;
const STOCK = 'GH'; // the cheapest compound that boosts upgraders (#181)
const MARKET = 'GH=9.15'; // the price the market line sells the compound at (#188)
const BOOK = 1000; // worse orders per resource there: more slow the simulator down
const FIXED_SEEDS = ['1', '2', '3'];
const RICH_SEED = '20261228'; // six neighbor sources; a fixed one, so that the live room's kind has a line every day (#148)

const seeds = (date = new Date()) => [...FIXED_SEEDS, date.toISOString().slice(0, 10).replaceAll('-', '')];

// Each run gets its own process, so a crash on one cannot stop the others. Its output is
// printed in one piece when it ends, so runs living side by side don't mix.
function runMap(job, start = spawn) {
  const { seed, ticks, raid, level, wide, poor, reserved, contest, cores, rich, long, gcl, stock, market, book } = job;
  const args = [path.join(__dirname, 'run.cjs'), String(ticks), '--map', seed, ...(raid ? ['--scenario', 'raid'] : []), ...(level ? ['--level', String(level)] : []), ...(stock ? ['--stock', stock] : []), ...(market ? ['--market', market] : []), ...(book ? ['--book', String(book)] : []), ...(wide ? ['--wide'] : []), ...(poor ? ['--poor'] : []), ...(reserved ? ['--reserved'] : []), ...(contest ? ['--contest', String(contest)] : []), ...(cores ? ['--cores', String(cores)] : []), ...(gcl ? ['--gcl', String(gcl)] : [])];
  return new Promise((resolve) => {
    const sim = start(process.execPath, args, { stdio: ['ignore', 'pipe', 'inherit'] });
    let output = `map ${seed}${raid ? ' raid' : ''}${level ? ` level ${level}` : ''}${stock ? ` stock ${stock}` : ''}${market ? ' market' : ''}${wide ? ' wide' : ''}${poor ? ' poor' : ''}${reserved ? ' reserved' : ''}${contest ? ` contest ${contest}` : ''}${cores ? ' cores' : ''}${rich ? ' rich' : ''}${long ? ' long' : ''}${gcl ? ` gcl ${gcl}` : ''}\n`;
    sim.stdout.on('data', (chunk) => (output += chunk));
    sim.on('error', (err) => console.error(err.message));
    sim.on('close', (code) => {
      // To the simulator it is a map like any other: only the bench knows that it doesn't count for an average.
      if (rich) output = output.replace(/^RESULT \{/m, 'RESULT {"rich":true,');
      if (long) output = output.replace(/^RESULT \{/m, 'RESULT {"long":true,');
      const line = output.split('\n').slice(0, -1).find((l) => l.startsWith('RESULT '));
      if (!line) {
        const crashed = { seed, ...(wide && { wide }), ...(poor && { poor }), ...(reserved && { reserved }), ...(contest && { contest }), ...(cores && { cores: true, coresFrom: cores }), ...(rich && { rich }), ...(long && { long }), ...(level && { level }), ...(stock && { stock }), ...(market && { market: true, prices: prices(parseMarket(market, level)) }), ...(book && { book }), ...(gcl && { gcl }), ticks, ...(raid && { scenario: 'raid' }), pass: false, crashed: true };
        output += `${output.endsWith('\n') ? '' : '\n'}RESULT ${JSON.stringify(crashed)}\n`;
      }
      process.stdout.write(output);
      resolve(Boolean(line) && JSON.parse(line.slice('RESULT '.length)).pass && code === 0);
    });
  });
}

async function main(ticks, maps = seeds(), start = spawn) {
  let failed = 0;
  const queue = [
    { seed: LEVEL_SEED, ticks: LONG * ticks, long: true },
    { seed: LEVEL_SEED, ticks, level: WIDE_LEVEL, wide: true, gcl: GCL },
    { seed: RICH_SEED, ticks, level: WIDE_LEVEL, gcl: GCL, rich: true },
    ...maps.map((seed) => ({ seed, ticks })),
    { seed: LEVEL_SEED, ticks: LEVEL_TICKS, level: STOCK_LEVEL, market: MARKET, book: BOOK },
    ...FIXED_SEEDS.map((seed) => ({ seed, ticks, poor: true })),
    ...FIXED_SEEDS.map((seed) => ({ seed, ticks, poor: true, reserved: true })),
    { seed: LEVEL_SEED, ticks, poor: true, contest: CONTEST_FROM },
    { seed: RICH_SEED, ticks, rich: true },
    { seed: LEVEL_SEED, ticks: TWO_POOR_TICKS, level: WIDE_LEVEL, poor: true, gcl: GCL },
    { seed: LEVEL_SEED, ticks: LEVEL_TICKS, level: SPAWNS_LEVEL, wide: true },
    ...FIXED_SEEDS.map((seed) => ({ seed, ticks: LEVEL_TICKS, level: WIDE_LEVEL, wide: true })),
    ...LEVELS.map((level) => ({ seed: LEVEL_SEED, ticks: LEVEL_TICKS, level })),
    { seed: LEVEL_SEED, ticks: LEVEL_TICKS, level: STOCK_LEVEL, stock: STOCK },
    { seed: LEVEL_SEED, ticks: LEVEL_TICKS, level: WIDE_LEVEL, cores: CORES_FROM },
    ...maps.map((seed) => ({ seed, ticks: RAID_TICKS, raid: true })),
  ];
  const worker = async () => {
    while (queue.length) if (!(await runMap(queue.shift(), start))) failed++;
  };
  await Promise.all(Array.from({ length: os.availableParallelism() }, worker));
  return failed ? 1 : 0;
}

if (require.main === module) {
  const ticks = /^\d+$/.test(process.argv[2] || '') ? Number(process.argv[2]) : TICKS;
  main(ticks).then((code) => (process.exitCode = code));
}

module.exports = { seeds, main, LEVELS, LEVEL_TICKS, RAID_TICKS };
