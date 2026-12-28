#!/usr/bin/env node
// Runs sim/run.cjs on several maps, as many at once as there are cores: three fixed seeds and one made from today's date (UTC),
// so there is always a map nobody has tuned for. Each map runs the long colony first, then the raid scenario (fixed at
// RAID_TICKS, whatever ticks are asked for). Then come runs that start at each of LEVELS, on one map, LEVEL_TICKS long, and last the wide maps of the fixed
// seeds from level WIDE_LEVEL, as long. After the long runs of the maps comes one long wide run of LEVEL_SEED from WIDE_LEVEL with GCL, to judge a
// second room. Last come long runs from level 1 on the poor maps of the fixed seeds, and one more
// on the first of them with a rival who reserves the free neighbor from CONTEST_FROM (`"contest"`). Prints one RESULT line per run. Usage: node sim/bench.cjs [ticks]
// Exits 1, after all runs have finished, if any of them fails.
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const TICKS = 20000;
const RAID_TICKS = 2000;
const LEVELS = [4, 5, 6, 7, 8];
const LEVEL_TICKS = 5000;
const LEVEL_SEED = '1';
const WIDE_LEVEL = 4;
const GCL = 2;
const CONTEST_FROM = 6700; // the tick from which the rival of the contest line comes for the free neighbor
const FIXED_SEEDS = ['1', '2', '3'];

const seeds = (date = new Date()) => [...FIXED_SEEDS, date.toISOString().slice(0, 10).replaceAll('-', '')];

// Each run gets its own process, so a crash on one cannot stop the others. Its output is
// printed in one piece when it ends, so runs living side by side don't mix.
function runMap(job, start = spawn) {
  const { seed, ticks, raid, level, wide, poor, contest, gcl } = job;
  const args = [path.join(__dirname, 'run.cjs'), String(ticks), '--map', seed, ...(raid ? ['--scenario', 'raid'] : []), ...(level ? ['--level', String(level)] : []), ...(wide ? ['--wide'] : []), ...(poor ? ['--poor'] : []), ...(contest ? ['--contest', String(contest)] : []), ...(gcl ? ['--gcl', String(gcl)] : [])];
  return new Promise((resolve) => {
    const sim = start(process.execPath, args, { stdio: ['ignore', 'pipe', 'inherit'] });
    let output = `map ${seed}${raid ? ' raid' : ''}${level ? ` level ${level}` : ''}${wide ? ' wide' : ''}${poor ? ' poor' : ''}${contest ? ` contest ${contest}` : ''}${gcl ? ` gcl ${gcl}` : ''}\n`;
    sim.stdout.on('data', (chunk) => (output += chunk));
    sim.on('error', (err) => console.error(err.message));
    sim.on('close', (code) => {
      const line = output.split('\n').slice(0, -1).find((l) => l.startsWith('RESULT '));
      if (!line) {
        const crashed = { seed, ...(wide && { wide }), ...(poor && { poor }), ...(contest && { contest }), ...(level && { level }), ...(gcl && { gcl }), ticks, ...(raid && { scenario: 'raid' }), pass: false, crashed: true };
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
    ...maps.map((seed) => ({ seed, ticks })),
    { seed: LEVEL_SEED, ticks, level: WIDE_LEVEL, wide: true, gcl: GCL },
    ...maps.map((seed) => ({ seed, ticks: RAID_TICKS, raid: true })),
    ...LEVELS.map((level) => ({ seed: LEVEL_SEED, ticks: LEVEL_TICKS, level })),
    ...FIXED_SEEDS.map((seed) => ({ seed, ticks: LEVEL_TICKS, level: WIDE_LEVEL, wide: true })),
    ...FIXED_SEEDS.map((seed) => ({ seed, ticks, poor: true })),
    { seed: LEVEL_SEED, ticks, poor: true, contest: CONTEST_FROM },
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
