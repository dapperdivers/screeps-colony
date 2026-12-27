#!/usr/bin/env node
// Runs sim/run.cjs on several maps, one after another: three fixed seeds and one made from today's date (UTC),
// so there is always a map nobody has tuned for. Prints one RESULT line per map. Usage: node sim/bench.cjs [ticks]
// Exits 1, after all maps have run, if any of them fails.
const path = require('path');
const { spawn } = require('child_process');

const TICKS = 20000;
const FIXED_SEEDS = ['1', '2', '3'];

const seeds = (date = new Date()) => [...FIXED_SEEDS, date.toISOString().slice(0, 10).replaceAll('-', '')];

// Each map gets its own process, so a crash on one cannot stop the others. Output is passed through as it comes.
function runMap(seed, ticks, start = spawn) {
  return new Promise((resolve) => {
    const sim = start(
      process.execPath,
      ['-r', path.join(__dirname, 'nodelay.cjs'), path.join(__dirname, 'run.cjs'), String(ticks), '--map', seed],
      { stdio: ['ignore', 'pipe', 'inherit'] },
    );
    let tail = '';
    let result = null;
    sim.stdout.on('data', (chunk) => {
      process.stdout.write(chunk);
      const lines = (tail + chunk).split('\n');
      tail = lines.pop();
      const line = lines.find((l) => l.startsWith('RESULT '));
      if (line) result = JSON.parse(line.slice('RESULT '.length));
    });
    sim.on('error', (err) => console.error(err.message));
    sim.on('close', (code) => {
      if (!result) console.log(`${tail && '\n'}RESULT ${JSON.stringify({ seed, ticks, pass: false, crashed: true })}`);
      resolve(Boolean(result && result.pass) && code === 0);
    });
  });
}

async function main(ticks, maps = seeds(), start = spawn) {
  let failed = 0;
  for (const seed of maps) {
    console.log(`map ${seed}`);
    if (!(await runMap(seed, ticks, start))) failed++;
  }
  return failed ? 1 : 0;
}

if (require.main === module) {
  const ticks = /^\d+$/.test(process.argv[2] || '') ? Number(process.argv[2]) : TICKS;
  main(ticks).then((code) => (process.exitCode = code));
}

module.exports = { seeds, main };
