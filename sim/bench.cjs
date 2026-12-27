#!/usr/bin/env node
// Runs sim/run.cjs on several maps, as many at once as there are cores: three fixed seeds and one made from today's date (UTC),
// so there is always a map nobody has tuned for. Prints one RESULT line per map. Usage: node sim/bench.cjs [ticks]
// Exits 1, after all maps have run, if any of them fails.
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const TICKS = 20000;
const FIXED_SEEDS = ['1', '2', '3'];

const seeds = (date = new Date()) => [...FIXED_SEEDS, date.toISOString().slice(0, 10).replaceAll('-', '')];

// Each map gets its own process, so a crash on one cannot stop the others. Its output is
// printed in one piece when it ends, so maps running side by side don't mix.
function runMap(seed, ticks, start = spawn) {
  return new Promise((resolve) => {
    const sim = start(
      process.execPath,
      ['-r', path.join(__dirname, 'nodelay.cjs'), path.join(__dirname, 'run.cjs'), String(ticks), '--map', seed],
      { stdio: ['ignore', 'pipe', 'inherit'] },
    );
    let output = `map ${seed}\n`;
    sim.stdout.on('data', (chunk) => (output += chunk));
    sim.on('error', (err) => console.error(err.message));
    sim.on('close', (code) => {
      const line = output.split('\n').slice(0, -1).find((l) => l.startsWith('RESULT '));
      if (!line) output += `${output.endsWith('\n') ? '' : '\n'}RESULT ${JSON.stringify({ seed, ticks, pass: false, crashed: true })}\n`;
      process.stdout.write(output);
      resolve(Boolean(line) && JSON.parse(line.slice('RESULT '.length)).pass && code === 0);
    });
  });
}

async function main(ticks, maps = seeds(), start = spawn) {
  let failed = 0;
  const queue = [...maps];
  const worker = async () => {
    while (queue.length) if (!(await runMap(queue.shift(), ticks, start))) failed++;
  };
  await Promise.all(Array.from({ length: os.availableParallelism() }, worker));
  return failed ? 1 : 0;
}

if (require.main === module) {
  const ticks = /^\d+$/.test(process.argv[2] || '') ? Number(process.argv[2]) : TICKS;
  main(ticks).then((code) => (process.exitCode = code));
}

module.exports = { seeds, main };
