#!/usr/bin/env node
// Plays an open-source bot and our src/ on the same generated map, each in its own world, and prints both side by side.
// Usage: node sim/versus.cjs <bot> [--ticks n] [--map seed] [--json file]
// Exits 0 when both sides finished, whoever won, 1 if a side did not finish, and 2 if the arguments are bad or the bot
// could not be downloaded.
// The bot's code is downloaded into a temp folder and removed again. Never commit it: TooAngel's license is the AGPL.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { controllerEnergy } = require('./compare.cjs');

const ROOT = path.join(__dirname, '..');
const TICKS = 1500; // same as `npm run sim`
const DOWNLOAD_TIMEOUT = 120000;

// `src` is the folder in the repository with the files to upload. The commit is pinned so that results stay comparable.
const BOTS = {
  tooangel: {
    url: 'https://github.com/TooAngel/screeps.git',
    commit: 'dc97bf4abcd314ceb993eefc5f1c191de37d765e',
    src: 'src',
  },
};

// Throws on bad input, so main can exit 2.
function parseArgs(argv) {
  const opts = { bot: null, ticks: TICKS, map: '1', jsonOut: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (['--ticks', '--map', '--json'].includes(a)) {
      const v = argv[++i];
      if (!v || v.startsWith('--')) throw new Error(`${a} needs a value`);
      if (a === '--map') opts.map = v;
      else if (a === '--json') opts.jsonOut = v;
      else if (/^[1-9]\d*$/.test(v)) opts.ticks = Number(v);
      else throw new Error(`--ticks must be a positive whole number, got "${v}"`);
    } else if (a.startsWith('--')) {
      throw new Error(`unknown option: ${a}`);
    } else if (opts.bot === null) {
      opts.bot = a;
    } else {
      throw new Error(`only one bot can be given, got "${opts.bot}" and "${a}"`);
    }
  }
  if (opts.bot === null) throw new Error('which bot?');
  if (!Object.hasOwn(BOTS, opts.bot)) throw new Error(`unknown bot: ${opts.bot}`);
  return opts;
}

// Runs a command without blocking. Rejects with its error output if it fails.
function run(command, args, options) {
  return new Promise((resolve, reject) => {
    execFile(command, args, options, (err, stdout, stderr) => (err ? reject(new Error(stderr.trim() || err.message)) : resolve(stdout)));
  });
}

// Fetches the pinned commit into dir. Git checks the content against the commit's hash. Returns the folder with the code.
async function download({ url, commit, src }, dir) {
  const git = (...args) => run('git', ['-C', dir, ...args], { timeout: DOWNLOAD_TIMEOUT, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  fs.mkdirSync(dir, { recursive: true });
  try {
    await git('init', '--quiet');
    await git('fetch', '--quiet', '--depth', '1', url, commit);
    await git('checkout', '--quiet', 'FETCH_HEAD');
  } catch (err) {
    throw new Error(`could not download ${url} at ${commit}: ${err.message}`);
  }
  if (!fs.existsSync(path.join(dir, src, 'main.js'))) throw new Error(`${url} at ${commit} has no ${src}/main.js`);
  return path.join(dir, src);
}

// Returns null if the side did not finish.
async function play(name, src, { ticks, map }, out) {
  try {
    await run(process.execPath, [path.join(__dirname, 'score.cjs'), src, String(ticks), map, out], { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 });
    return JSON.parse(fs.readFileSync(out, 'utf8'));
  } catch (err) {
    console.error(`${name} did not finish: ${err.message}`);
    return null;
  }
}

const n = (x) => Number(x).toLocaleString('en-US');

// The lines to print for two finished sides.
function report(bot, theirs, ours) {
  const row = (label, a, b, diff = '') => `${label.padEnd(24)}${String(a).padStart(14)}${String(b).padStart(14)}${String(diff).padStart(14)}`.trimEnd();
  const [theirEnergy, ourEnergy] = [theirs, ours].map(controllerEnergy);
  const lines = [
    `each side ran for ${ours.ticks} ticks on map ${ours.seed}`,
    row('', bot, 'our colony', 'difference'),
    row('level (rcl)', theirs.rcl, ours.rcl, ours.rcl - theirs.rcl),
    row('controller progress', n(theirs.progress), n(ours.progress), n(ours.progress - theirs.progress)),
    row('total controller energy', n(theirEnergy), n(ourEnergy), n(ourEnergy - theirEnergy)),
    row('creeps', theirs.creeps, ours.creeps, ours.creeps - theirs.creeps),
    row('max CPU', theirs.cpuMax, ours.cpuMax, (ours.cpuMax - theirs.cpuMax).toFixed(2)),
    row('errors', theirs.errors, ours.errors, ours.errors - theirs.errors),
    '',
    'total controller energy over time',
  ];
  // At most ten lines, and always the last one.
  const step = Math.ceil(ours.history.length / 10);
  ours.history.forEach((h, i) => {
    const last = i === ours.history.length - 1;
    if (last || (i + 1) % step === 0) lines.push(row(`tick ${h.tick}`, n(controllerEnergy(theirs.history[i])), n(controllerEnergy(h))));
  });
  for (const [name, side] of [[bot, theirs], ['our colony', ours]]) {
    if (!side.errors) continue;
    lines.push('', `errors of ${name}, the most frequent first`);
    for (const e of side.errorKinds.slice(0, 5)) lines.push(`${e.count}x, ticks ${e.first} to ${e.last}: ${e.error}`);
  }
  lines.push('', ourEnergy === theirEnergy ? 'DRAW' : `WINNER: ${ourEnergy > theirEnergy ? 'our colony' : bot}`);
  return lines;
}

async function main(argv, { fetchBot = download, playSide = play } = {}) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    console.error(`${err.message}\nusage: npm run versus -- <bot> [--ticks n] [--map seed] [--json file]\nbots: ${Object.keys(BOTS).join(', ')}`);
    return 2;
  }
  const { bot, jsonOut } = opts;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'versus-'));
  try {
    let src;
    try {
      src = await fetchBot(BOTS[bot], path.join(tmp, 'bot'));
    } catch (err) {
      console.error(err.message);
      return 2;
    }
    const [theirs, ours] = await Promise.all([
      playSide(bot, src, opts, path.join(tmp, 'theirs.json')),
      playSide('our colony', path.join(ROOT, 'src'), opts, path.join(tmp, 'ours.json')),
    ]);
    if (!theirs || !ours) return 1;
    console.log(report(bot, theirs, ours).join('\n'));
    if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify({ bot, commit: BOTS[bot].commit, theirs, ours }, null, 2) + '\n');
    return 0;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (require.main === module) main(process.argv.slice(2)).then((code) => (process.exitCode = code));

module.exports = { BOTS, download, main, parseArgs, report };
