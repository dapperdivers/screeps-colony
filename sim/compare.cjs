#!/usr/bin/env node
// Runs src/ from a git ref (default origin/main) and from the working tree through sim/run.cjs,
// for the same number of ticks, and prints both results side by side.
// Usage: node sim/compare.cjs [ref] [--ticks n] [--map seed] [--json file]
// Exits 1 if the working tree fails the simulator (including a run that does not finish), or its total controller
// energy is more than 5% below the ref. Exits 2 if the arguments are bad, the ref is unknown or its simulator run
// does not finish.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const TICKS = 1500; // same as `npm run sim`
const MAX_DROP = 0.05;

// Reads the command line without running git or the simulator. Throws on bad input, so main can exit 2.
function parseArgs(argv) {
  const opts = { ref: null, ticks: TICKS, jsonOut: null };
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
    } else if (a === '--ticks') {
      const v = value(i, '--ticks');
      if (!/^[1-9]\d*$/.test(v)) throw new Error(`--ticks must be a positive whole number, got "${v}"`);
      opts.ticks = Number(v);
      i++;
    } else if (a.startsWith('--')) {
      throw new Error(`unknown option: ${a} (use --ticks <n>, --map <seed> and --json <file>)`);
    } else if (opts.ref === null) {
      opts.ref = a;
    } else {
      throw new Error(`only one git ref can be given, got "${opts.ref}" and "${a}"`);
    }
  }
  if (opts.ref === null) opts.ref = 'origin/main';
  return opts;
}

// Energy needed to go from level n to n + 1 (CONTROLLER_LEVELS in the Screeps engine).
const LEVEL_COST = { 1: 200, 2: 45000, 3: 135000, 4: 405000, 5: 1215000, 6: 3645000, 7: 10935000 };

// Raw progress resets at each level, so score the energy of every level already reached plus progress.
function controllerEnergy(result) {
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

// Runs a command without blocking, so both sides can run at once. Never rejects: a failure shows in `status`.
function run(command, args, options) {
  return new Promise((resolve) => {
    execFile(command, args, options, (err, stdout, stderr) => {
      if (stderr) process.stderr.write(stderr);
      resolve({ status: err ? err.code : 0, stdout });
    });
  });
}

// Returns null if the run did not finish, for example because the colony code made run.cjs throw.
async function runSim(label, srcDir, jsonFile, ticks, spawn, map) {
  const sim = await spawn(
    process.execPath,
    ['-r', path.join(__dirname, 'nodelay.cjs'), path.join(__dirname, 'run.cjs'), String(ticks), '--src', srcDir, '--json', jsonFile, ...(map ? ['--map', map] : [])],
    { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  const resultLine = (sim.stdout || '').split('\n').find((l) => l.startsWith('RESULT '));
  if (!resultLine || !fs.existsSync(jsonFile)) {
    console.error(`${label}: the simulator did not finish (exit ${sim.status})`);
    return null;
  }
  console.log(`${label} ${resultLine}`);
  return JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
}

// Stands in for a working-tree run that did not finish, so it is reported as a failure.
const UNFINISHED = { ticks: 0, rcl: 0, progress: 0, creeps: 0, cpuMax: 0, pass: false };

function row(name, base, head, diff) {
  return `${name.padEnd(24)}${String(base).padStart(14)}${String(head).padStart(14)}${String(diff).padStart(14)}`;
}

async function main(argv, spawn = run) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    console.error(`${err.message}\nusage: npm run compare -- [ref] [--ticks n] [--map seed] [--json file]`);
    return 2;
  }
  const { ref, ticks, jsonOut, map } = opts;

  try {
    execFileSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd: ROOT, stdio: 'ignore' });
  } catch {
    console.error(`unknown git ref: ${ref} (fetch it first, e.g. git fetch origin main)`);
    return 2;
  }

  let base;
  let head;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'compare-'));
  try {
    const baseSrc = exportRef(ref, path.join(tmp, 'base'));
    [base, head] = await Promise.all([
      runSim(`base (${ref})`, baseSrc, path.join(tmp, 'base.json'), ticks, spawn, map),
      runSim('head (working tree)', path.join(ROOT, 'src'), path.join(tmp, 'head.json'), ticks, spawn, map),
    ]);
    if (!base) throw new Error(`cannot compare: the simulator run of ${ref} did not finish`);
    head = head || UNFINISHED;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  const v = verdict(base, head);

  const n = (x) => Number(x).toLocaleString('en-US');
  console.log('');
  console.log(`each side ran for ${ticks} ticks${map ? ` on map ${map}` : ''}`);
  console.log(row('', 'base', 'working tree', 'difference'));
  console.log(row('ticks', base.ticks, head.ticks, head.ticks - base.ticks));
  console.log(row('level (rcl)', base.rcl, head.rcl, head.rcl - base.rcl));
  console.log(row('controller progress', n(base.progress), n(head.progress), n(head.progress - base.progress)));
  console.log(row('total controller energy', n(v.baseEnergy), n(v.headEnergy), n(v.headEnergy - v.baseEnergy)));
  console.log(row('creeps', base.creeps, head.creeps, head.creeps - base.creeps));
  console.log(row('max CPU', base.cpuMax, head.cpuMax, (head.cpuMax - base.cpuMax).toFixed(2)));
  console.log(row('simulator pass', base.pass, head.pass, ''));
  console.log('');
  console.log(v.ok ? 'OK: no regression against the base' : `FAIL: ${v.reasons.join('; ')}`);

  if (jsonOut) {
    fs.writeFileSync(jsonOut, JSON.stringify({ ref, ...(map && { map }), ticks, base, head, baseEnergy: v.baseEnergy, headEnergy: v.headEnergy, drop: v.drop, ok: v.ok, reasons: v.reasons }, null, 2) + '\n');
  }
  return v.ok ? 0 : 1;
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

module.exports = { LEVEL_COST, MAX_DROP, TICKS, controllerEnergy, parseArgs, verdict, main };
