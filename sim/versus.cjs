#!/usr/bin/env node
// Plays an open-source bot and our src/ on the same generated map, each in its own world, and prints both side by side.
// Usage: node sim/versus.cjs <bot> [--ticks n] [--map seed] [--json file]
// Exits 0 when both sides finished, whoever won, 1 if a side did not finish, and 2 if the arguments are bad or the bot
// could not be downloaded.
// The bot's code is downloaded into a temp folder and removed again. Never commit it: TooAngel's license is the AGPL.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { FROM_OUTSIDE, diedFrom, wroteResult } = require('./ending.cjs');

const ROOT = path.join(__dirname, '..');
const TICKS = 1500; // same as `npm run sim`
const DOWNLOAD_TIMEOUT = 120000;
const BUILD_TIMEOUT = 600000;

// `src` is the folder in the repository with the files to upload. The commit is pinned so that results stay comparable.
const BOTS = {
  tooangel: {
    url: 'https://github.com/TooAngel/screeps.git',
    commit: 'dc97bf4abcd314ceb993eefc5f1c191de37d765e',
    src: 'src',
  },
  // Built from source. Its lock file pins what the build uses, and no install scripts run.
  hivemind: {
    url: 'https://github.com/Mirroar/hivemind.git',
    commit: 'dcad7a76de39a40e41fbbbe030ea7520d544ce19',
    src: 'dist',
    copy: { 'settings.local.example.ts': 'src/settings.local.ts', 'relations.local.example.ts': 'src/relations.local.ts' },
    build: [
      ['npm', 'ci', '--ignore-scripts', '--no-audit', '--no-fund'],
      // The locked tslib is too old for current Node versions, in both places.
      ['npm', 'install', '--no-save', '--ignore-scripts', '--no-audit', '--no-fund', 'tslib@2.6.2'],
      ['rm', '-rf', 'node_modules/rollup-plugin-typescript2/node_modules/tslib'],
      ['node', 'scripts/prebuild.cjs'],
      ['node', 'node_modules/rollup/dist/bin/rollup', '-c'],
    ],
  },
  // Prebuilt npm packages, checked against the pinned hash.
  choreographer: {
    npm: 'screeps-bot-choreographer@1.0.1',
    integrity: 'sha512-Ss7PbD535eV9uWyiLmJuUYBTGl2ow8DBs7H7XZcrfk91ago0yP118O8Psx3pRLaA/vW6+7iRmH9yr5BUTIct6A==',
    src: 'package/dist',
  },
  quorum: {
    npm: 'screepsbot-quorum@2018.5.7-33485',
    integrity: 'sha512-L4yxJ066uQfShMOV0hlcuPMFVaQO3MbpBgPvpMPDVaIfRQVWtyb5Feb3D7T+3gfMBweZ+5T30kPi3kcMeSN98g==',
    src: 'package/dist',
  },
  kasamibot: {
    npm: 'screeps-bot-kasamibot@1.0.2',
    integrity: 'sha512-6Wfkwoqkoh8ty+VUasHgSx0krPoY8x5HScPKaNFtVCJtvYg2ZOrsFgFR/VaP/G0PGlJ3TghYxnaMXcu8kiWPIA==',
    src: 'package/dist',
  },
  overmind: {
    npm: 'screeps-bot-overmind@1.0.0',
    integrity: 'sha512-UgU7rye8MrFJu5y7kDC4p5u3Gp9yRameTo+muId4OatN735d6QO1uVTqdq4Vn8is7IaXFKKGfbQmhOv17mDTug==',
    src: 'package/src',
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

// Runs a command without blocking. Rejects with its error output if it fails, and `signal` if one stopped it.
function run(command, args, options) {
  return new Promise((resolve, reject) => {
    execFile(command, args, options, (err, stdout, stderr) => (err ? reject(Object.assign(new Error(stderr.trim() || err.message), { signal: err.signal })) : resolve(stdout)));
  });
}

// Fetches the pinned commit into dir. Git checks the content against the commit's hash. Returns the folder with the code.
async function downloadGit({ url, commit, src, copy = {}, build = [] }, dir) {
  const git = (...args) => run('git', ['-C', dir, ...args], { timeout: DOWNLOAD_TIMEOUT, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  fs.mkdirSync(dir, { recursive: true });
  try {
    await git('init', '--quiet');
    await git('fetch', '--quiet', '--depth', '1', url, commit);
    await git('checkout', '--quiet', 'FETCH_HEAD');
  } catch (err) {
    throw new Error(`could not download ${url} at ${commit}: ${err.message}`);
  }
  try {
    for (const [from, to] of Object.entries(copy)) fs.copyFileSync(path.join(dir, from), path.join(dir, to));
    for (const [command, ...args] of build) await run(command, args, { cwd: dir, timeout: BUILD_TIMEOUT, maxBuffer: 64 * 1024 * 1024 });
  } catch (err) {
    throw new Error(`could not build ${url} at ${commit}: ${err.message}`);
  }
  if (!fs.existsSync(path.join(dir, src, 'main.js'))) throw new Error(`${url} at ${commit} has no ${src}/main.js`);
  return path.join(dir, src);
}

// Throws unless the file has the pinned hash.
function verify(file, integrity) {
  const actual = `sha512-${crypto.createHash('sha512').update(fs.readFileSync(file)).digest('base64')}`;
  if (actual !== integrity) throw new Error(`${path.basename(file)} is not the pinned version: its hash is ${actual}`);
}

// Downloads and unpacks an npm package without installing it, so none of its scripts run.
async function downloadNpm({ npm, integrity, src }, dir) {
  fs.mkdirSync(dir, { recursive: true });
  try {
    await run('npm', ['pack', npm, '--silent', '--ignore-scripts'], { cwd: dir, timeout: DOWNLOAD_TIMEOUT });
    const file = path.join(dir, fs.readdirSync(dir).find((f) => f.endsWith('.tgz')));
    verify(file, integrity);
    await run('tar', ['-xzf', file, '-C', dir], { timeout: DOWNLOAD_TIMEOUT });
  } catch (err) {
    throw new Error(`could not download ${npm}: ${err.message}`);
  }
  return path.join(dir, src);
}

const download = (bot, dir) => (bot.npm ? downloadNpm(bot, dir) : downloadGit(bot, dir));

// Returns null if the side did not finish. A crash after the result was written, so in the shutdown, loses nothing.
async function play(name, src, { ticks, map }, out) {
  try {
    await run(process.execPath, [path.join(__dirname, 'score.cjs'), src, String(ticks), map, out], { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 });
    return JSON.parse(fs.readFileSync(out, 'utf8'));
  } catch (err) {
    if (err.signal && !FROM_OUTSIDE.includes(err.signal) && wroteResult(out)) {
      console.error(`${name}: ${diedFrom(err.signal, out)}; its result counts`);
      return JSON.parse(fs.readFileSync(out, 'utf8'));
    }
    console.error(`${name} did not finish: ${err.signal ? `${diedFrom(err.signal, out)}\n` : ''}${err.message}`);
    return null;
  }
}

const n = (x) => Number(x).toLocaleString('en-US');

// The lines to print for two finished sides.
function report(bot, theirs, ours) {
  const row = (label, a, b, diff = '') => `${label.padEnd(24)}${String(a).padStart(14)}${String(b).padStart(14)}${String(diff).padStart(14)}`.trimEnd();
  const [theirEnergy, ourEnergy] = [theirs.energy, ours.energy];
  const lines = [
    `each side ran for ${ours.ticks} ticks on map ${ours.seed}`,
    row('', bot, 'our colony', 'difference'),
    row('level (rcl)', theirs.rcl, ours.rcl, ours.rcl - theirs.rcl),
    row('controller progress', n(theirs.progress), n(ours.progress), n(ours.progress - theirs.progress)),
    row('total controller energy', n(theirEnergy), n(ourEnergy), n(ourEnergy - theirEnergy)),
    row('rooms owned', theirs.rooms, ours.rooms, ours.rooms - theirs.rooms),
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
    if (last || (i + 1) % step === 0) lines.push(row(`tick ${h.tick}`, n(theirs.history[i].energy), n(h.energy)));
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
    if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify({ bot, version: BOTS[bot].commit || BOTS[bot].npm, theirs, ours }, null, 2) + '\n');
    return 0;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (require.main === module) main(process.argv.slice(2)).then((code) => (process.exitCode = code));

module.exports = { BOTS, download, main, parseArgs, report, run, verify };
