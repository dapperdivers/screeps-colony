#!/usr/bin/env node
// Measures experiments in GitHub Actions instead of on a pull request's branch.
//   npm run lab -- <issue> push <name>   push the current commit as the variant lab/<issue>/<name>
//   npm run lab -- <issue>               one table of every variant of that issue
//   npm run lab -- <issue> --wait        the same, once all of them have finished
//   npm run lab -- <issue> clean         delete the issue's lab branches
// The Lab workflow plays each variant against the commit of main it started from. Results are read from its notice,
// through api.github.com: job logs are out of a knight's reach.
const { execFileSync } = require('child_process');
const { LAB_TITLE } = require('../sim/compare.cjs');

const REPO = process.env.LAB_REPO || 'dapperdivers/screeps-colony';
// Long enough for three starts and a queue: a job of the Lab workflow may take 45 minutes.
const WAIT_MS = 60 * 60 * 1000;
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

// What sim/compare.cjs says about one map in its own notice, { map, main, variant }, or null when it says nothing usable.
function parseNumbers(message) {
  try {
    const numbers = JSON.parse(message);
    return numbers && numbers.main && numbers.variant ? numbers : null;
  } catch {
    return null;
  }
}

const n = (value) => (typeof value === 'number' ? value.toLocaleString('en-US') : '-');
const signed = (value) => (typeof value === 'number' ? `${value > 0 ? '+' : ''}${value}%` : '-');

// CPU, the bucket, raids, the raid's energy, storage, decay and the spawn of a variant over its maps, with main's in brackets. Only when every map told them: a mean or a sum over
// some of the maps would look like the others.
function numberCells({ lab, numbers = [] }) {
  const all = lab.maps.map(({ map }) => numbers.find((m) => m && Number(m.map) === Number(map)));
  const cell = (key, combine, show = n) => {
    const [variant, main] = ['variant', 'main'].map((side) => all.map((m) => m && m[side][key]));
    if (!all.length || ![...variant, ...main].every(Number.isFinite)) return '-';
    return `${show(combine(variant))} (${show(combine(main))})`;
  };
  const sum = (values) => values.reduce((a, b) => a + b, 0);
  const mean = (values) => Number((sum(values) / values.length).toFixed(2));
  const energy = (values) => Math.round(sum(values) / values.length);
  // Means over several starts have fractions: none are shown for ticks, and one digit for raids.
  const ticks = (values) => Math.round(sum(values));
  const raids = (values) => Number(sum(values).toFixed(1));
  const lowest = (values) => Math.min(...values);
  return [cell('raidEnergy', energy), cell('actionsPerTick', mean), cell('movesPerTick', mean), cell('cpuMean', mean), cell('bucketMin', lowest), cell('lowBucketTicks', ticks), cell('remoteRaids', raids), cell('closedTicks', ticks), cell('storageGain', energy), cell('decayPerTick', mean), cell('lateMinerTicks', (values) => values.map(Math.round).join('/'), String), cell('coresKilled', raids), cell('coreTicks', ticks), cell('spawnBusy', mean), cell('haulerParts', mean), cell('heldOurs', ticks), cell('heldOthers', ticks), cell('roomsLost', raids)];
}

const total = (values) => values.reduce((a, b) => a + b, 0);

// The columns of the market and of cut ticks, which a table has only when some variant has them: [head, key, has].
const EXTRA_COLUMNS = [
  ['compound bought', 'compoundBought', Number.isFinite],
  ['compound used', 'compoundUsed', Number.isFinite],
  ['energy traded', 'energyTraded', Number.isFinite],
  ['cut ticks', 'cutTicks', (value) => value > 0],
];

// Sums over the maps, with main's in brackets, as numberCells.
function extraCells({ lab, numbers = [] }, columns) {
  const all = lab.maps.map(({ map }) => numbers.find((m) => m && Number(m.map) === Number(map)));
  return columns.map(([, key]) => {
    const [variant, main] = ['variant', 'main'].map((side) => all.map((m) => m && m[side] && m[side][key]));
    if (!all.length || ![...variant, ...main].every(Number.isFinite)) return '-';
    return `${n(Math.round(total(variant)))} (${n(Math.round(total(main)))})`;
  });
}

// How far apart the runs of one side are: the sample variance.
const variance = (values) => total(values.map((v) => (v - total(values) / values.length) ** 2)) / (values.length - 1);

// The standard error of a variant's change in percent, from the scores of each start, and whether the change is more than
// twice that. Not paired: a start number means nothing across two versions of the code. Null with one start, or without
// the scores of every map.
function noise({ lab, numbers = [] }) {
  if (!lab.maps.length || (lab.failed || []).length) return null;
  const maps = lab.maps.map(({ map }) => numbers.find((m) => m && Number(m.map) === Number(map)));
  const whole = (side) => side && Array.isArray(side.scores) && side.scores.length > 1 && side.scores.every(Number.isFinite);
  if (!maps.every((m) => m && whole(m.main) && whole(m.variant))) return null;
  const mean = (side) => total(maps.map((m) => total(m[side].scores) / m[side].scores.length));
  const [main, variant] = [mean('main'), mean('variant')];
  if (!(main > 0)) return null;
  const error = (100 * Math.sqrt(total(maps.map((m) => (variance(m.main.scores) + variance(m.variant.scores)) / m.main.scores.length)))) / main;
  const change = (100 * (variant - main)) / main;
  return { error, clear: change !== 0 && Math.abs(change) > 2 * error };
}

// ` x3` for a variant played from three starts, so that nobody compares its mean with a single run, and ` from 3` for
// one played from a single start other than 0.
function times({ numbers = [] }) {
  const { starts } = numbers.find((m) => m && Array.isArray(m.starts)) || {};
  if (!starts) return '';
  return starts.length > 1 ? ` x${starts.length}` : ` from ${starts[0]}`;
}

// Why the rooms of a duel were closed and how many creeps died early, summed over the maps, with main's in brackets.
// Null unless every map told both sides.
function closedCells({ lab, numbers = [] }) {
  const all = lab.maps.map(({ map }) => numbers.find((m) => m && Number(m.map) === Number(map)));
  if (!all.length || !all.every((m) => m && m.main.closedBy && m.variant && m.variant.closedBy)) return null;
  const sum = (side, get) => total(all.map((m) => get(m[side])));
  const cell = (get) => `${n(sum('variant', get))} (${n(sum('main', get))})`;
  const text = `invaders ${cell((s) => s.closedBy.invaders)}, a player who hurt us ${cell((s) => s.closedBy.hurt)}, one who did not ${cell((s) => s.closedBy.unhurt)}, creeps that died early ${cell((s) => s.lost)}`;
  if (!all.every((m) => m.main.closedWhy && m.variant.closedWhy)) return text;
  const why = (key) => cell((s) => s.closedWhy[key]);
  const ordered = (key) => cell((s) => s.fighterOrders[key]);
  return `${text}; without a fighter: never hurt us ${why('unhurt')}, taken ${why('taken')}, no way ${why('noWay')}, no body wins ${why('noBody')}, count used up ${why('usedUp')}, not seen ${why('notSeen')}, wanted, not ordered ${why('notOrdered')}; fighters ordered alone ${ordered('single')}, pairs against a player ${ordered('pairsPlayer')}, against invaders ${ordered('pairsInvader')}`;
}

// Whether the bucket of the variant fell below 5,000 on a map where main's never did. By map, not by the sums, and a
// number that a map didn't tell says nothing.
function lowBucket({ numbers = [] }) {
  return numbers.some((m) => m && m.main.lowBucketTicks === 0 && m.variant && m.variant.lowBucketTicks > 0);
}

// One line per variant, best first. `rows` are { name, state, lab, numbers }: lab is the parsed notice once it has
// finished, and numbers those of its maps, where there are any.
function table(rows) {
  const maps = [...new Set(rows.flatMap((r) => (r.lab ? r.lab.maps.map((m) => m.map) : [])))].sort((a, b) => a - b);
  const done = rows.filter((r) => r.lab).sort((a, b) => (b.lab.average || 0) - (a.lab.average || 0));
  const head = ['variant', 'ticks', 'main', ...maps.map((m) => `map ${m}`), 'average', 'change', 'error', 'clear', 'healthy', 'better', 'raid energy', 'actions/tick', 'moves/tick', 'mean CPU', 'bucket min', 'low bucket ticks', 'raids', 'closed ticks', 'storage', 'decay/tick', 'late miner ticks', 'cores killed', 'core ticks', 'spawn busy', 'remote hauler parts', 'ticks ours', 'ticks others', 'rooms lost'];
  const extra = EXTRA_COLUMNS.filter(([, key, has]) => done.some(({ numbers = [] }) => numbers.some((m) => m && [m.main, m.variant].some((side) => side && has(side[key])))));
  head.push(...extra.map(([title]) => title));
  const siege = ({ numbers = [] }) => numbers.some((m) => m && m.scenario === 'siege');
  const duel = ({ numbers = [] }) => numbers.find((m) => m && m.scenario === 'duel');
  const kind = (variant) => (siege(variant) ? ' siege' : duel(variant) ? ` duel ${duel(variant).bot}` : '');
  const body = done.map((variant) => {
    const { name, lab } = variant;
    const by = Object.fromEntries(lab.maps.map((m) => [m.map, m]));
    const noiseCells = (v) => {
      const found = noise(v);
      return found ? [`${found.error.toFixed(2)}%`, found.clear ? 'yes' : 'no'] : ['-', '-'];
    };
    const cell = (m) => (by[m] ? `${n(by[m].variant)}${by[m].pass && by[m].raid ? '' : ' !'}` : '-');
    return [name, `${n(lab.ticks)}${times(variant)}${kind(variant)}`, n(lab.main), ...maps.map(cell), n(lab.average), signed(lab.change), ...noiseCells(variant), lab.healthy ? 'yes' : 'NO', `${lab.better ? 'yes' : 'no'}${lowBucket(variant) ? ' (low bucket)' : ''}`, ...numberCells(variant), ...extraCells(variant, extra)];
  });
  const widths = head.map((h, i) => Math.max(h.length, ...body.map((r) => r[i].length)));
  const line = (cells) => cells.map((c, i) => c.padEnd(widths[i])).join('  ').trimEnd();
  const out = done.length ? [line(head), ...body.map(line)] : [];
  if (done.length) out.push('In brackets: main. Actions and CPU are means over the maps, as is the energy of the raid; the bucket is the lowest of the maps; ticks with the bucket below 5,000, raids of neighbor rooms and the ticks these were closed are sums. Storage is the energy the run added to it, and decay what piles lose; both are means. Late miner ticks are per map. Core ticks are those in which invaders held a neighbor\'s reservation, a sum like the cores destroyed. Spawn busy is the share of ticks in which the home spawn made a creep, remote hauler parts their share of the body parts it made; both are means. Ticks ours and ticks others are those in which a neighbor was reserved (or owned) by us and by somebody else, and rooms lost how often one went from us to somebody else; all are sums over rooms and maps.');
  if (done.some(lowBucket)) out.push('(low bucket): on some map the bucket fell below 5,000 with the variant and never with main. A warning, whatever the score says.');
  if (done.some(noise)) out.push('Several starts: scores are means. error is the standard error of the change, and clear says that the change is more than twice as large.');
  if (done.some((r) => r.lab.maps.some((m) => !(m.pass && m.raid)))) out.push('! = the simulator or the raid failed on that map');
  for (const r of done.filter(siege)) {
    const failed = r.numbers.filter((m) => m && m.main.pass === false).map((m) => m.map);
    if (failed.length) out.push(`${r.name}: main failed the siege too on map ${failed.join(', ')}`);
  }
  for (const r of done.filter(duel)) {
    const lost = r.numbers.filter((m) => m && m.main.pass === false).map((m) => m.map);
    if (lost.length) out.push(`${r.name}: main lost its spawn too on map ${lost.join(', ')}`);
  }
  for (const r of done.filter(duel)) {
    const cells = closedCells(r);
    if (cells) out.push(`${r.name}, closed ticks by reason: ${cells}`);
  }
  if (done.some(duel)) out.push('Closed ticks of a duel count each home and room: a second home counts the same room again.');
  for (const r of rows.filter((x) => !x.lab)) out.push(`${r.name}: ${r.state}`);
  return out.join('\n');
}

const gh = (...args) => execFileSync('gh', ['api', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();

function variants(issue) {
  const refs = JSON.parse(gh(`repos/${REPO}/git/matching-refs/heads/lab/${issue}/`));
  return refs.map((r) => ({ name: r.ref.replace(`refs/heads/lab/${issue}/`, ''), ref: r.ref, sha: r.object.sha }));
}

// The text of a check run's annotation with that title.
function message(id, title) {
  const notes = JSON.parse(gh(`repos/${REPO}/check-runs/${id}/annotations`));
  return (notes.find((a) => a.title === title) || {}).message;
}

function read(variant) {
  const runs = JSON.parse(gh(`repos/${REPO}/commits/${variant.sha}/check-runs?per_page=100`)).check_runs;
  const newest = [...runs].sort((a, b) => b.id - a.id);
  const run = newest.find((r) => r.name === 'Lab result');
  if (!run) {
    const any = runs.some((r) => r.name === 'Plan' || r.name.startsWith('Map '));
    return { ...variant, state: any ? 'running' : 'waiting for GitHub to start it' };
  }
  if (run.status !== 'completed') return { ...variant, state: 'running' };
  const lab = parseNotice(message(run.id, 'Lab'));
  // The newest `Map <n>` check of each map: a job that ran again has several.
  const jobs = lab ? lab.maps.map(({ map }) => newest.find((r) => r.name === `Map ${map}`)) : [];
  return { ...variant, state: lab ? 'done' : 'finished without a result: read its check runs', lab, jobs };
}

// Read once, for the table, and not every time that --wait looks whether the variants have finished.
const withNumbers = (row) => ({ ...row, numbers: (row.jobs || []).map((job) => (job ? parseNumbers(message(job.id, LAB_TITLE)) : null)) });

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
      console.log(table(rows.map(withNumbers)));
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

module.exports = { WAIT_MS, noise, parseArgs, parseNotice, parseNumbers, table };
