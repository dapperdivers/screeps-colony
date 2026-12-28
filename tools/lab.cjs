#!/usr/bin/env node
// Measures experiments in GitHub Actions instead of on a pull request's branch.
//   npm run lab -- <issue> push <name>   push the current commit as the variant lab/<issue>/<name>
//   npm run lab -- <issue>               one table of every variant of that issue
//   npm run lab -- <issue> --wait        the same, once all of them have finished
//   npm run lab -- <issue> clean         delete the issue's lab branches
// The Lab workflow plays each variant against the commit of main it started from. Results are read from its notice,
// through api.github.com: job logs are out of a knight's reach.
const { execFileSync } = require('child_process');

const REPO = process.env.LAB_REPO || 'dapperdivers/screeps-colony';
const WAIT_MS = 20 * 60 * 1000;
const POLL_MS = 20 * 1000;

const USAGE = 'usage: npm run lab -- <issue> [push <name> | clean | --wait]';

function parseArgs(argv) {
  const [issue, command, name, ...rest] = argv;
  if (!/^\d+$/.test(issue || '')) throw new Error(`the issue number comes first\n${USAGE}`);
  if (command === undefined || command === '--wait') {
    if (name !== undefined) throw new Error(USAGE);
    return { issue, command: 'show', wait: command === '--wait' };
  }
  if (command === 'clean' && name === undefined) return { issue, command };
  if (command === 'push' && rest.length === 0) {
    if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(name || '')) {
      throw new Error('a variant name is lower-case letters, digits and dashes, like "four-builders"');
    }
    return { issue, command, name };
  }
  throw new Error(USAGE);
}

// The JSON after "LAB " in the workflow's notice, or null when there is none.
function parseNotice(message) {
  const line = String(message || '').split('\n').find((l) => l.startsWith('LAB '));
  if (!line) return null;
  try {
    return JSON.parse(line.slice(4));
  } catch {
    return null;
  }
}

const n = (value) => (typeof value === 'number' ? value.toLocaleString('en-US') : '-');
const signed = (value) => (typeof value === 'number' ? `${value > 0 ? '+' : ''}${value}%` : '-');

// One line per variant, best first. `rows` are { name, state, lab }: lab is the parsed notice once it has finished.
function table(rows) {
  const maps = [...new Set(rows.flatMap((r) => (r.lab ? r.lab.maps.map((m) => m.map) : [])))].sort((a, b) => a - b);
  const done = rows.filter((r) => r.lab).sort((a, b) => (b.lab.average || 0) - (a.lab.average || 0));
  const head = ['variant', 'ticks', 'main', ...maps.map((m) => `map ${m}`), 'average', 'change', 'healthy', 'better'];
  const body = done.map(({ name, lab }) => {
    const by = Object.fromEntries(lab.maps.map((m) => [m.map, m]));
    const cell = (m) => (by[m] ? `${n(by[m].variant)}${by[m].pass && by[m].raid ? '' : ' !'}` : '-');
    return [name, n(lab.ticks), n(lab.main), ...maps.map(cell), n(lab.average), signed(lab.change), lab.healthy ? 'yes' : 'NO', lab.better ? 'yes' : 'no'];
  });
  const widths = head.map((h, i) => Math.max(h.length, ...body.map((r) => r[i].length)));
  const line = (cells) => cells.map((c, i) => c.padEnd(widths[i])).join('  ').trimEnd();
  const out = done.length ? [line(head), ...body.map(line)] : [];
  if (done.some((r) => r.lab.maps.some((m) => !(m.pass && m.raid)))) out.push('! = the simulator or the raid failed on that map');
  for (const r of rows.filter((x) => !x.lab)) out.push(`${r.name}: ${r.state}`);
  return out.join('\n');
}

const gh = (...args) => execFileSync('gh', ['api', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();

function variants(issue) {
  const refs = JSON.parse(gh(`repos/${REPO}/git/matching-refs/heads/lab/${issue}/`));
  return refs.map((r) => ({ name: r.ref.replace(`refs/heads/lab/${issue}/`, ''), ref: r.ref, sha: r.object.sha }));
}

function read(variant) {
  const runs = JSON.parse(gh(`repos/${REPO}/commits/${variant.sha}/check-runs?per_page=100`)).check_runs;
  const run = runs.filter((r) => r.name === 'Lab result').sort((a, b) => b.id - a.id)[0];
  if (!run) {
    const any = runs.some((r) => r.name === 'Plan' || r.name.startsWith('Map '));
    return { ...variant, state: any ? 'running' : 'waiting for GitHub to start it' };
  }
  if (run.status !== 'completed') return { ...variant, state: 'running' };
  const notes = JSON.parse(gh(`repos/${REPO}/check-runs/${run.id}/annotations`));
  const lab = parseNotice((notes.find((a) => a.title === 'Lab') || {}).message);
  return { ...variant, state: lab ? 'done' : 'finished without a result: read its check runs', lab };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.command === 'push') {
    if (git('status', '--porcelain')) throw new Error('commit your changes first: only commits are measured');
    const branch = `lab/${opts.issue}/${opts.name}`;
    git('push', '--force', 'origin', `HEAD:refs/heads/${branch}`);
    console.log(`pushed ${git('rev-parse', '--short', 'HEAD')} as ${branch}. See it with: npm run lab -- ${opts.issue} --wait`);
    return 0;
  }
  if (opts.command === 'clean') {
    for (const v of variants(opts.issue)) {
      gh('-X', 'DELETE', `repos/${REPO}/git/${v.ref}`);
      console.log(`deleted lab/${opts.issue}/${v.name}`);
    }
    return 0;
  }
  const until = Date.now() + WAIT_MS;
  for (;;) {
    const rows = variants(opts.issue).map(read);
    if (!rows.length) {
      console.log(`no variants of issue ${opts.issue}. Push one with: npm run lab -- ${opts.issue} push <name>`);
      return 0;
    }
    const waiting = rows.some((r) => r.state === 'running' || r.state.startsWith('waiting'));
    if (!opts.wait || !waiting || Date.now() > until) {
      console.log(table(rows));
      return 0;
    }
    await sleep(POLL_MS);
  }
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

module.exports = { parseArgs, parseNotice, table };
