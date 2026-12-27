#!/usr/bin/env node
// Runs sim/run.cjs on several maps, as many at once as there are cores: three fixed seeds and one made from today's date (UTC),
// so there is always a map nobody has tuned for. Each map runs the long colony first, then the raid scenario (fixed at
// RAID_TICKS, whatever ticks are asked for). Prints one RESULT line per run. Usage: node sim/bench.cjs [ticks]
// Exits 1, after all runs have finished, if any of them fails.
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const TICKS = 20000;
const RAID_TICKS = 2000;
const FIXED_SEEDS = ['1', '2', '3'];

const seeds = (date = new Date()) => [...FIXED_SEEDS, date.toISOString().slice(0, 10).replaceAll('-', '')];

// Each run gets its own process, so a crash on one cannot stop the others. Its output is
// printed in one piece when it ends, so runs living side by side don't mix.
function runMap(job, start = spawn) {
  const { seed, ticks, raid } = job;
  const args = [path.join(__dirname, 'run.cjs'), String(ticks), '--map', seed, ...(raid ? ['--scenario', 'raid'] : [])];
  return new Promise((resolve) => {
    const sim = start(process.execPath, args, { stdio: ['ignore', 'pipe', 'inherit'] });
    let output = `map ${seed}${raid ? ' raid' : ''}\n`;
    sim.stdout.on('data', (chunk) => (output += chunk));
    sim.on('error', (err) => console.error(err.message));
    sim.on('close', (code) => {
      const line = output.split('\n').slice(0, -1).find((l) => l.startsWith('RESULT '));
      if (!line) {
        const crashed = { seed, ticks, ...(raid && { scenario: 'raid' }), pass: false, crashed: true };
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

module.exports = { seeds, main, RAID_TICKS };
