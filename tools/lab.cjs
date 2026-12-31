#!/usr/bin/env node
// Measures experiments in GitHub Actions instead of on a pull request's branch.
//   npm run lab -- <issue> push <name>   push the current commit as the variant lab/<issue>/<name>
//   npm run lab -- <issue>               one table of every variant of that issue
//   npm run lab -- <issue> --wait        the same, once all of them have finished
//   npm run lab -- <issue> rows <name>   the rows of a variant and of main, map by map (runs with `gcl` or `from`),
//                                        and what each remote room gave and lacked
//   npm run lab -- <issue> package <name> [--wait]
//                                        play a package of changes whole and without each of its parts, then the best
//                                        for longer (tools/package.cjs). Run it again to go on; with --wait it does so itself
//   npm run lab -- <issue> stop <name>   cancel the run of a variant that nobody needs any more
//   npm run lab -- <issue> clean         stop what still runs and delete the issue's lab branches
// The Lab workflow plays each variant against the commit of main it started from. Results are read from its notice,
// through api.github.com: job logs are out of a knight's reach.
// main is played once for all variants with the same base and settings: `push` adds `"alone": true` to the variant's
// lab.json, so that only the variant is played, and pushes main to lab/main/<base>-<hash>. The table joins the two.
const { createHash } = require('crypto');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { LAB_CURVE_TITLE, LAB_REMOTE_TITLE, LAB_ROWS_TITLE, LAB_TITLE, parseLab } = require('../sim/compare.cjs');
const packages = require('./package.cjs');
const { REMOTE_KEYS, topRaiders } = require('../sim/meter.cjs');

const REPO = process.env.LAB_REPO || 'dapperdivers/screeps-colony';
// Long enough for three starts: a job of the Lab workflow may take 45 minutes. It counts from when the first map job
// starts, because the queue before it can be longer than that. TOTAL_MS counts the queue too.
const WAIT_MS = 60 * 60 * 1000;
const TOTAL_MS = 3 * 60 * 60 * 1000;
const POLL_MS = 20 * 1000;
// Counting the jobs takes one request per workflow run, and the requests of an hour are shared by everybody.
const COUNT_MS = 5 * 60 * 1000;
// How long `clean` waits for the old runs to be cancelled before it deletes the branches anyway.
const PACKAGE_POLL_MS = 60 * 1000; // a package has many runs to ask for
const CANCEL_MS = 2 * 60 * 1000;
// `push` adds "alone" from this many starts on. With one start a job has only two long runs for its four places, and
// playing the variant alone did not make it a third shorter (#203), which is what main's own three jobs would cost.
const ALONE_FROM_STARTS = 2;
// What main is played with comes from the variant, so that both sides have the same simulator.
const SIM_PATHS = ['sim', 'tools', 'package.json', 'package-lock.json', '.nvmrc'];
const STOPPED = { ticks: 0, stopped: true }; // the Plan step refuses ticks below 100

const USAGE = 'usage: npm run lab -- <issue> [push <name> | rows <name> | package <name> [--wait] | stop <name> | clean | --wait]';

function parseArgs(argv) {
  const [issue, command, name, ...rest] = argv;
  if (!/^\d+$/.test(issue || '')) throw new Error(`the issue number comes first\n${USAGE}`);
  if (command === undefined || command === '--wait') {
    if (name !== undefined) throw new Error(USAGE);
    return { issue, command: 'show', wait: command === '--wait' };
  }
  if (command === 'clean' && name === undefined) return { issue, command };
  if (command === 'package' && (rest.length === 0 || (rest.length === 1 && rest[0] === '--wait'))) {
    if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(name || '') || name.includes(packages.MINUS) || name.endsWith(packages.LONG)) {
      throw new Error(`a package name is lower-case letters, digits and dashes, without ${packages.MINUS} or ${packages.LONG} at its end`);
    }
    return { issue, command, name, wait: rest.length === 1 };
  }
  if ((command === 'push' || command === 'stop' || command === 'rows') && rest.length === 0) {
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

// What sim/compare.cjs says about one map in its own notice, { map, main, variant }, or { map, alone, variant } where only
// one side was played, or null when it says nothing usable.
function parseNumbers(message) {
  try {
    const numbers = JSON.parse(message);
    // Alone, a `variant` of null says that the run did not finish.
    return numbers && (numbers.alone || (numbers.main && numbers.variant)) ? numbers : null;
  } catch {
    return null;
  }
}

// Halves away from zero, as jq's round does in the Lab workflow, and never -0.
const round = (value) => Math.sign(value) * Math.round(Math.abs(value)) || 0;
const pct = (a, b) => (b > 0 ? round(((a - b) / b) * 1000) / 10 : 0);

const UNDER_WAY = (state) => state === 'running' || String(state).startsWith('waiting');

// Why main's run can't be compared with, or null when it has a score on each of the maps. An unfinished run has a score
// of 0 in the workflow's notice and no numbers in its own: it must never count as a main of 0.
function mainMissing(main, maps) {
  if (!main) return 'missing';
  if (UNDER_WAY(main.state)) return 'still running';
  if (!main.lab) return `without a result (${main.state})`;
  const whole = (map) =>
    !(main.lab.failed || []).includes(map) &&
    main.lab.maps.some((m) => m.map === map) &&
    (main.numbers || []).some((m) => m && Number(m.map) === Number(map) && m.variant);
  const failed = [...new Set([...maps, ...(main.lab.failed || [])])].filter((map) => !whole(map));
  return failed.length ? `failed on map ${failed.join(', ')}` : null;
}

// A variant that was played alone and main's branch, each { lab, numbers }, as the { lab, numbers } of a run that played
// both, with the arithmetic of the Lab workflow. Without a whole main there is no main, change, healthy or better, and
// `why` says what is wrong.
function join(variant, main) {
  const why = mainMissing(main, variant.lab.maps.map((m) => m.map));
  const theirs = (map) => (why ? undefined : main.lab.maps.find((m) => m.map === map));
  const maps = variant.lab.maps.map(({ main: _main, change: _change, ...m }) => (why ? m : { ...m, main: theirs(m.map).variant, change: pct(m.variant, theirs(m.map).variant) }));
  const { main: _main, change: _change, healthy: _healthy, better: _better, ...lab } = { ...variant.lab, maps };
  if (!why) {
    if (maps.length) {
      lab.main = round(maps.reduce((sum, m) => sum + m.main, 0) / maps.length);
      lab.change = pct(lab.average, lab.main);
    }
    lab.healthy = !(lab.failed || []).length && maps.every((m) => m.pass && m.raid && m.change >= -5);
    lab.better = lab.healthy && (lab.average || 0) > (lab.main || 0);
  }
  const numbers = (variant.numbers || []).map((entry) => {
    if (!entry || !entry.variant) return null;
    const { alone: _alone, variant: own, ...rest } = entry;
    if (why) return { ...rest, main: {}, variant: own };
    const side = main.numbers.find((m) => m && Number(m.map) === Number(entry.map));
    if (!side) return null;
    return { ...rest, main: { ...side.variant, ...(entry.scenario && { pass: theirs(Number(entry.map)).pass }) }, variant: own };
  });
  return { lab, numbers, ...(why && { why }) };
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

// The columns of the market and of cut ticks, which a table has only when some variant has them: [head, key, has, mean]. A column is a sum over the maps, or
// a mean.
const EXTRA_COLUMNS = [
  ['compound bought', 'compoundBought', Number.isFinite],
  ['compound used', 'compoundUsed', Number.isFinite],
  ['energy traded', 'energyTraded', Number.isFinite],
  ['mineral sold', 'mineralSold', Number.isFinite],
  ['credits', 'credits', Number.isFinite],
  ['cut ticks', 'cutTicks', (value) => value > 0],
  ['mined/tick', 'minedPerTick', Number.isFinite, true],
  ['carry/mined', 'carryPerMined', Number.isFinite, true],
  ['mined home', 'minedHome', Number.isFinite, true],
  ['mined away', 'minedAway', Number.isFinite, true],
  ['not reserved', 'lapsedTicks', Number.isFinite],
  ['no miner: closed', 'closedNoMiner', Number.isFinite],
  ['no miner: not reserved', 'unreservedNoMiner', Number.isFinite],
  ['no miner: on its way', 'onWayNoMiner', Number.isFinite],
  ['no miner: none ordered', 'neverOrdered', Number.isFinite],
  ['keeper energy', 'keeperEnergy', Number.isFinite],
  ['keepers killed', 'keepersKilled', Number.isFinite],
  ['lost to keepers', 'keeperLosses', Number.isFinite],
];

// The energy of the last 20,000 ticks of a longer run, the mean over its maps, with main's in brackets. `-` stands for a
// main from before this number, or one that has not finished.
function lastCell({ lab, numbers = [] }) {
  const all = lab.maps.map(({ map }) => numbers.find((m) => m && Number(m.map) === Number(map)));
  const [variant, main] = ['variant', 'main'].map((side) => all.map((m) => m && m[side] && m[side].lastEnergy));
  const mean = (values) => (values.length && values.every(Number.isFinite) ? n(Math.round(total(values) / values.length)) : '-');
  return mean(variant) === '-' ? '-' : `${mean(variant)} (${mean(main)})`;
}

// With main's in brackets, as numberCells. A side that didn't tell on every map is `-`: a main from before the number.
function extraCells({ lab, numbers = [] }, columns) {
  const all = lab.maps.map(({ map }) => numbers.find((m) => m && Number(m.map) === Number(map)));
  return columns.map(([, key, , mean]) => {
    const [variant, main] = ['variant', 'main'].map((side) => all.map((m) => m && m[side] && m[side][key]));
    if (!all.length || !variant.every(Number.isFinite)) return '-';
    const show = (values) => (values.every(Number.isFinite) ? n(mean ? Number((total(values) / values.length).toFixed(2)) : Math.round(total(values))) : '-');
    return `${show(variant)} (${show(main)})`;
  });
}

// When the variant has paid for what it built, from the curves of its maps, or null for a run without them (tools/package.cjs
// does the sums). `-` stands for a main whose curve is not there yet.
function paysBack(row) {
  if (!(row.curves || []).some(Boolean)) return null;
  const { pay } = packages.measured(row) || {};
  if (!pay) return '-';
  if (pay.at !== undefined) return pay.at === 0 ? 'never behind' : `tick ${n(pay.at)}`;
  return `not within the run${pay.projected === undefined ? '' : ` (about tick ${n(pay.projected)})`}`;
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
  // Hits/damage/heal of each.
  const raiders = (side) => topRaiders(...all.map((m) => m[side].closedRaiders || [])).map(([raider, ticks]) => `${raider} ${ticks}`).join(', ') || 'none';
  const ordered = (key) => cell((s) => s.fighterOrders[key]);
  return `${text}; without a fighter: never hurt us ${why('unhurt')}, taken ${why('taken')}, no way ${why('noWay')}, too many ${why('crowd')}, no body wins ${why('noBody')}, count used up ${why('usedUp')}, not seen ${why('notSeen')}, wanted, not ordered ${why('notOrdered')}; fighters ordered alone ${ordered('single')}, pairs against a player ${ordered('pairsPlayer')}, against invaders ${ordered('pairsInvader')}; no body wins against ${raiders('variant')} (${raiders('main')})`;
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
  const long = done.some((r) => lastCell(r) !== '-');
  if (long) head.push('last 20,000');
  const pays = done.some((r) => paysBack(r) !== null);
  if (pays) head.push('pays back');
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
    return [name, `${n(lab.ticks)}${times(variant)}${kind(variant)}`, n(lab.main), ...maps.map(cell), n(lab.average), signed(lab.change), ...noiseCells(variant), lab.healthy === undefined ? '-' : lab.healthy ? 'yes' : 'NO', lab.better === undefined ? '-' : `${lab.better ? 'yes' : 'no'}${lowBucket(variant) ? ' (low bucket)' : ''}`, ...numberCells(variant), ...extraCells(variant, extra), ...(long ? [lastCell(variant)] : []), ...(pays ? [paysBack(variant) ?? '-'] : [])];
  });
  const widths = head.map((h, i) => Math.max(h.length, ...body.map((r) => r[i].length)));
  const line = (cells) => cells.map((c, i) => c.padEnd(widths[i])).join('  ').trimEnd();
  const out = done.length ? [line(head), ...body.map(line)] : [];
  if (done.length) out.push('In brackets: main. Actions and CPU are means over the maps, as is the energy of the raid; the bucket is the lowest of the maps; ticks with the bucket below 5,000, raids of neighbor rooms and the ticks these were closed are sums. Storage is the energy the run added to it, and decay what piles lose; both are means. Late miner ticks are per map. Core ticks are those in which invaders held a neighbor\'s reservation, a sum like the cores destroyed. Spawn busy is the share of ticks in which the home spawn made a creep, remote hauler parts their share of the body parts it made; both are means. Ticks ours and ticks others are those in which a neighbor was reserved (or owned) by us and by somebody else, and rooms lost how often one went from us to somebody else; all are sums over rooms and maps.');
  if (extra.some(([, key]) => key === 'minedPerTick')) out.push('Mined per tick is the energy all sources lose, carry per mined the CARRY parts of all living haulers per energy mined in a tick; both are means.');
  if (extra.some(([, key]) => key === 'lapsedTicks')) out.push('Mined home and away is the energy per tick our creeps took from sources, by the colony\'s own count, a mean. Not reserved is the ticks a remote room we mine was without our reservation, and no miner the ticks a source there had no miner beside it, by the first reason that fits: sums over rooms and maps. Per room: npm run lab -- <issue> rows <name>.');
  if (long) out.push('Last 20,000 is the controller energy of the last 20,000 ticks of a longer run, a mean.');
  if (pays) out.push('Pays back is the tick from which the total of the variant stays at or above main\'s, on the mean of the maps. About tick: if both go on at their last rates.');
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
  for (const r of done.filter((x) => x.why)) out.push(`${r.name}: no change shown, because main's run (${r.main}) is ${r.why}`);
  for (const r of rows.filter((x) => !x.lab)) out.push(`${r.name}: ${r.state}`);
  return out.join('\n');
}

const gh = (...args) => execFileSync('gh', ['api', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();

function variants(prefix) {
  const refs = JSON.parse(gh(`repos/${REPO}/git/matching-refs/heads/lab/${prefix}/`));
  return refs.map((r) => ({ name: r.ref.replace(`refs/heads/lab/${prefix}/`, ''), ref: r.ref, sha: r.object.sha }));
}

// The texts of a check run's annotations with that title.
function messages(id, title) {
  const notes = JSON.parse(gh(`repos/${REPO}/check-runs/${id}/annotations`));
  return notes.filter((a) => a.title === title).map((a) => a.message);
}

const message = (id, title) => messages(id, title)[0];

// The lab.json of a commit, {} without one. A commit never changes, so it is read once.
const labFiles = new Map();
function labFile(sha) {
  if (!labFiles.has(sha)) {
    let lab = {};
    try {
      lab = JSON.parse(Buffer.from(JSON.parse(gh(`repos/${REPO}/contents/lab.json?ref=${sha}`)).content, 'base64').toString('utf8')) || {};
    } catch (err) {
      if (!/404/.test(`${err.stderr || ''}${err.message}`) && !(err instanceof SyntaxError)) throw err;
    }
    labFiles.set(sha, lab);
  }
  return labFiles.get(sha);
}

const checkRuns = (sha) => JSON.parse(gh(`repos/${REPO}/commits/${sha}/check-runs?per_page=100`)).check_runs;

// The checks of a lab's own jobs. A push also gets the skipped one of the nightly sweep, which says nothing.
const labRuns = (runs) => runs.filter((r) => r.name === 'Plan' || r.name === 'Lab result' || r.name.startsWith('Map '));

// What the check runs of a variant's commit say: its state, the notice once it has finished, its map jobs for the
// numbers, and when those that run or ran had started. A queued check run has a `started_at` too, the time it was
// created, so it doesn't count.
function status(runs, notice) {
  const newest = labRuns(runs).sort((a, b) => b.id - a.id);
  const started = newest
    .filter((r) => r.name.startsWith('Map ') && (r.status === 'in_progress' || r.status === 'completed') && !['cancelled', 'skipped'].includes(r.conclusion))
    .map((r) => Date.parse(r.started_at))
    .filter(Number.isFinite);
  const cancelled = newest.some((r) => r.conclusion === 'cancelled');
  const run = newest.find((r) => r.name === 'Lab result');
  if (!run) {
    if (!newest.length) return { state: 'waiting for GitHub to start it', started };
    // After a Plan that passed come the maps and the result, even where GitHub has not made their checks yet.
    const over = newest.every((r) => r.status === 'completed') && newest.some((r) => r.conclusion !== 'success');
    if (over) return { state: cancelled ? 'cancelled' : 'finished without a result: read its check runs', started };
    return { state: 'running', started };
  }
  if (run.status !== 'completed') return { state: 'running', started };
  if (run.conclusion === 'cancelled') return { state: 'cancelled', started };
  const lab = notice(run.id);
  // The newest `Map <n>` check of each map: a job that ran again has several.
  const jobs = lab ? lab.maps.map(({ map }) => newest.find((r) => r.name === `Map ${map}`)) : [];
  const state = lab ? 'done' : cancelled ? 'cancelled' : 'finished without a result: read its check runs';
  return { state, lab, jobs, started };
}

function read(variant) {
  const { stopped, alone, main } = labFile(variant.sha);
  if (stopped) return { ...variant, state: 'stopped', started: [] };
  return { ...variant, ...status(checkRuns(variant.sha), (id) => parseNotice(message(id, 'Lab'))), ...(alone && { alone, main: String(main) }) };
}

// Read once, for the table, and not every time that --wait looks whether the variants have finished.
const withNumbers = (row) => ({ ...row, numbers: (row.jobs || []).map((job) => (job ? parseNumbers(message(job.id, LAB_TITLE)) : null)) });

// The variants of the issue, and the branches of main that they are compared with, each read once.
function readAll(issue, only = (/** @type {any} */ _variant) => true) {
  const rows = variants(issue).filter(only).map(read);
  const wanted = new Set(rows.filter((r) => r.alone).map((r) => r.main));
  const refs = wanted.size ? variants('main') : [];
  const mains = new Map(refs.map((v) => [`lab/main/${v.name}`, v]).filter(([branch]) => wanted.has(branch)).map(([branch, v]) => [branch, read(v)]));
  return { rows, mains };
}

function show({ rows, mains }) {
  const numbered = new Map([...mains].map(([branch, row]) => [branch, withNumbers(row)]));
  // Only a start (`from`) has a curve: the others cost no request.
  const curved = (row) => (row.lab && labFile(row.sha).from ? { curves: curvesOf(row, mains.get(row.main)) } : {});
  return table(rows.map((row) => ({ ...withNumbers(row), ...curved(row), ...(row.alone && row.lab && join(withNumbers(row), numbered.get(row.main))) })));
}

// The notices with the rows of a run's map jobs, parsed. A notice that can't be read is left out.
function parseRows(messages) {
  return messages.flatMap((text) => {
    try {
      const found = JSON.parse(text);
      return found && Array.isArray(found.rows) ? [found] : [];
    } catch {
      return [];
    }
  });
}

// One table per map and side: the numbers of each remote room, from the notices of printRemote in sim/compare.cjs.
function remoteTable(found) {
  const head = ['remote room', ...REMOTE_KEYS];
  const out = [];
  for (const { map, side, rooms } of [...found].sort((a, b) => a.map - b.map || a.side.localeCompare(b.side))) {
    const body = Object.entries(rooms).sort().map(([room, numbers]) => [room, ...numbers.map((value) => n(value))]);
    const widths = head.map((h, i) => Math.max(h.length, ...body.map((r) => r[i].length)));
    out.push(`map ${map}, ${side}: mined is energy, the others after it are ticks`, ...[head, ...body].map((cells) => cells.map((c, i) => c.padEnd(widths[i])).join('  ').trimEnd()), '');
  }
  return out.join('\n').trimEnd();
}

// The notices with the remote rooms of a run's map jobs, one entry per side. A notice that can't be read is left out.
function parseRemote(messages) {
  return messages.flatMap((text) => {
    try {
      const { map, main, variant } = JSON.parse(text);
      return Object.entries({ main, variant }).filter(([, rooms]) => rooms).map(([side, rooms]) => ({ map, side, rooms }));
    } catch {
      return [];
    }
  });
}

// One table per map and side: the creeps in all and by role, and per home level, energy/capacity and controller energy.
function rowsTable(found) {
  const out = [];
  for (const { map, side, left, roles, homes, rows } of [...found].sort((a, b) => a.map - b.map || a.side.localeCompare(b.side))) {
    const head = ['tick', 'creeps', ...roles, ...homes];
    const body = rows.map(([tick, creeps, counts, at]) => [String(tick), String(creeps), ...counts.map(String), ...at.map((h) => (h ? `L${h[0]} ${h[1]}/${h[2]} +${h[3] ?? '-'}` : '-'))]);
    const widths = head.map((h, i) => Math.max(h.length, ...body.map((r) => r[i].length)));
    const line = (cells) => cells.map((c, i) => c.padEnd(widths[i])).join('  ').trimEnd();
    out.push(`map ${map}, ${side}${left ? ` (${left} rows left out; controller energy is since the row above)` : ''}`, line(head), ...body.map(line), '');
  }
  return out.join('\n').trimEnd();
}

// What `rows <name>` prints: the variant's rows, and those of main's own branch where the variant was played alone.
function showRows(issue, name) {
  const variant = variants(issue).find((v) => v.name === name);
  if (!variant) throw new Error(`there is no lab/${issue}/${name}`);
  const texts = (row, title) => (row.jobs || []).flatMap((job) => (job ? messages(job.id, title) : []));
  const read1 = (row) => parseRows(texts(row, LAB_ROWS_TITLE));
  const remote1 = (row) => parseRemote(texts(row, LAB_REMOTE_TITLE));
  const row = read(variant);
  const found = read1(row);
  const remote = remote1(row);
  if (row.alone) {
    const main = variants('main').find((v) => `lab/main/${v.name}` === row.main);
    if (main) {
      const theirs = read(main);
      const asMain = (entry) => ({ ...entry, side: 'main' });
      found.push(...read1(theirs).map(asMain));
      remote.push(...remote1(theirs).map(asMain));
    }
  }
  if (!found.length && !remote.length) return `no rows for lab/${issue}/${name} (${row.state}): only runs with "gcl" or "from" have them, and those that mine remote rooms`;
  return [found.length && rowsTable(found), remote.length && remoteTable(remote)].filter(Boolean).join('\n\n');
}

// What `--wait` does next: 'finished' when there is nothing left to wait for, 'wait', or why it gives up. A finished
// variant is waited for while main's run is under way. `mains` maps a branch of main to its row, `began` is when the
// wait did.
function waitState(rows, mains, now, began) {
  const open = [];
  for (const row of rows) {
    const main = row.alone ? mains.get(row.main) : undefined;
    const own = UNDER_WAY(row.state);
    // A variant without a result has nothing to join, so main doesn't matter.
    const theirs = Boolean(main) && UNDER_WAY(main.state) && (own || row.state === 'done');
    if (own) open.push(row);
    if (theirs) open.push(main);
  }
  if (!open.length) return 'finished';
  if (now - began >= TOTAL_MS) return `gave up after ${TOTAL_MS / 3600000} hours`;
  const started = open.flatMap((row) => row.started || []);
  if (started.length && now - Math.min(...started) >= WAIT_MS) return `gave up ${WAIT_MS / 60000} minutes after the first map job started`;
  return 'wait';
}

// The jobs of every queued and running workflow run of the repository: that is who we wait behind.
function countJobs(api = gh) {
  const { waiting, running } = findJobs(api);
  return { waiting, running };
}

// The same, and `branches` of the workflow runs that have a job waiting.
function findJobs(api = gh) {
  const count = { waiting: 0, running: 0, branches: /** @type {string[]} */ ([]) };
  const runs = new Map(['queued', 'in_progress'].flatMap((state) => JSON.parse(api(`repos/${REPO}/actions/runs?status=${state}&per_page=100`)).workflow_runs.map((r) => [r.id, r.head_branch])));
  for (const [id, branch] of runs) {
    const before = count.waiting;
    for (const job of JSON.parse(api(`repos/${REPO}/actions/runs/${id}/jobs?per_page=100`)).jobs) {
      if (job.status === 'in_progress') count.running++;
      else if (job.status !== 'completed') count.waiting++;
    }
    if (count.waiting > before && branch) count.branches.push(branch);
  }
  return count;
}

function jobsLine() {
  try {
    const { waiting, running } = countJobs();
    return `jobs of the repository: ${running} running, ${waiting} waiting`;
  } catch (err) {
    return `could not count the running and waiting jobs: ${String(err.stderr || err.message).trim()}`;
  }
}

// Sorted, so that the same settings hash the same: the defaults of the Lab workflow filled in, without `alone` and what
// is left at its default.
function settings(lab) {
  const { alone: _alone, main: _main, package: _package, parts: _parts, ...rest } = lab;
  const all = { ...rest, ticks: rest.ticks ?? 20000, maps: [...new Set(rest.maps ?? [1, 2, 3])].sort((a, b) => a - b) };
  if (all.starts) all.starts = [...all.starts].sort((a, b) => a - b);
  if (String(all.starts) === '0') delete all.starts;
  return Object.fromEntries(Object.keys(all).sort().filter((key) => all[key] !== false).map((key) => [key, all[key]]));
}

// The branch of main for a base commit, the settings, and the git ids of SIM_PATHS in the variant.
function mainBranch(base, lab, ids) {
  const hash = createHash('sha256').update(JSON.stringify([settings(lab), ids])).digest('hex').slice(0, 10);
  return `lab/main/${base.slice(0, 8)}-${hash}`;
}

// Whether `push` plays only the variant. What lab.json says wins, so that both ways can be measured.
function playsAlone(lab) {
  if (lab.alone !== undefined) return lab.alone;
  return lab.scenario !== 'duel' && (settings(lab).starts?.length ?? 1) >= ALONE_FROM_STARTS;
}

// A commit on `parent` with its tree, `files` taken from `from` and `lab` as lab.json, made with an index of its own: the
// `texts` are files with a new content. The
// working tree and the local branch stay as they are. It has today's date, because the nightly sweep goes by it.
function commit({ parent, lab, from, files = [], texts = {}, subject }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-'));
  const env = { ...process.env, GIT_INDEX_FILE: path.join(dir, 'index') };
  delete env.GIT_AUTHOR_DATE;
  delete env.GIT_COMMITTER_DATE;
  const own = (args, input) => execFileSync('git', args, { encoding: 'utf8', env, input, stdio: ['pipe', 'pipe', 'inherit'] }).trim();
  try {
    own(['read-tree', parent]);
    for (const file of files) {
      own(['rm', '-r', '-f', '-q', '--cached', '--ignore-unmatch', '--', file]);
      const [mode, type, id] = own(['ls-tree', from, '--', file]).split(/\s+/);
      if (type === 'tree') own(['read-tree', `--prefix=${file}/`, id]);
      else if (type === 'blob') own(['update-index', '--add', '--cacheinfo', `${mode},${id},${file}`]);
    }
    for (const [file, text] of Object.entries({ ...texts, 'lab.json': `${JSON.stringify(lab)}\n` })) {
      own(['update-index', '--add', '--cacheinfo', `100644,${own(['hash-object', '-w', '--stdin'], text)},${file}`]);
    }
    return own(['commit-tree', own(['write-tree']), '-p', parent, '-m', subject]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Makes sure that main's branch is there and will have a result. A push to one that is under way would cancel it for
// everybody, so only one whose run is over without a whole result is started again.
function ensureMain(branch, make, maps) {
  const find = () => variants('main').find((v) => `lab/main/${v.name}` === branch);
  const there = find();
  let old = '';
  if (there) {
    const row = read(there);
    if (UNDER_WAY(row.state) || !mainMissing(withNumbers(row), maps)) return `main is shared: ${branch} (${row.state})`;
    old = there.sha;
  }
  try {
    git('push', `--force-with-lease=refs/heads/${branch}:${old}`, 'origin', `${make()}:refs/heads/${branch}`);
  } catch (err) {
    // Somebody else was faster, which is as good.
    if (!find() || find().sha === old) throw err;
    return `main is shared: ${branch}`;
  }
  return `${old ? 'started main again' : 'pushed main'} as ${branch}`;
}

function push({ issue, name }) {
  if (git('status', '--porcelain')) throw new Error('commit your changes first: only commits are measured');
  // Or the merge base can be an old one.
  git('fetch', '--quiet', 'origin', 'main');
  const head = git('rev-parse', 'HEAD');
  const lab = git('ls-tree', head, '--', 'lab.json') ? JSON.parse(git('show', `${head}:lab.json`)) : {};
  parseLab(JSON.stringify(lab));
  pushVariant({ issue, name, head, lab });
  console.log(jobsLine());
}

// Pushes a commit as a variant, and main's own branch where the variant is played alone. `texts` replace files of it.
function pushVariant({ issue, name, head, lab, texts }) {
  const branch = `lab/${issue}/${name}`;
  let sha = head;
  if (playsAlone(lab)) {
    const base = git('merge-base', 'origin/main', head);
    const main = mainBranch(base, lab, SIM_PATHS.map((file) => git('ls-tree', head, '--', file)));
    const make = () => commit({ parent: base, from: head, files: SIM_PATHS, lab: { ...settings(lab), alone: true }, subject: `chore(lab): main for ${main}` });
    console.log(ensureMain(main, make, settings(lab).maps));
    sha = commit({ parent: head, lab: { ...lab, alone: true, main }, texts, subject: `chore(lab): ${branch} alone` });
  }
  git('push', '--force', 'origin', `${sha}:refs/heads/${branch}`);
  console.log(`pushed ${git('rev-parse', '--short', head)} as ${branch}. See it with: npm run lab -- ${issue} --wait`);
}

// What `package <name>` measures: { head, base, lab, parts, code, print }, from HEAD if it changes src/, else from the
// branch that was pushed before, so that another session can go on. `print` is the same for the same package.
function packageSource(issue, name) {
  git('fetch', '--quiet', 'origin', 'main');
  let head = git('rev-parse', 'HEAD');
  if (!git('diff', '--name-only', git('merge-base', 'origin/main', head), head, '--', 'src')) {
    const pushed = variants(issue).find((v) => v.name === name);
    if (!pushed) throw new Error(`HEAD changes nothing in src/, and there is no lab/${issue}/${name} to go on with`);
    git('fetch', '--quiet', 'origin', pushed.ref);
    head = pushed.sha;
  } else if (git('status', '--porcelain')) throw new Error('commit your changes first: only commits are measured');
  const base = git('merge-base', 'origin/main', head);
  const { alone: _alone, main: _main, package: _package, stopped, parts: named, ...own } = git('ls-tree', head, '--', 'lab.json') ? JSON.parse(git('show', `${head}:lab.json`)) : {};
  if (stopped) throw new Error(`lab/${issue}/${name} was stopped: run this from the package's commit to push it again`);
  const lab = Object.keys(own).every((key) => ['ticks', 'maps', 'starts'].includes(key)) ? { ...packages.ROUND1, ...own } : own;
  parseLab(JSON.stringify(lab));
  if (lab.scenario) throw new Error('a package is not played as a siege or a duel');
  if (!lab.from) throw new Error('a package needs "from": "live" or "grown" in lab.json: other starts have no curve and give buildings away');
  const code = git('show', `${head}:src/strategy.js`);
  const parts = packages.partsOf(packages.levelsOf(git('show', `${base}:src/strategy.js`)), packages.levelsOf(code), named);
  for (const part of Object.keys(parts)) parseArgs([issue, 'push', packages.nameOf(name, part, 2)]); // or `stop` can't take it
  const ids = ['src', ...SIM_PATHS].map((file) => git('ls-tree', head, '--', file));
  return { head, lab, parts, named, code, print: packages.fingerprint(base, ids, settings(lab), parts) };
}

function pushPackage({ issue, name }, { head, lab, parts, named, code, print }, { part, round }) {
  pushVariant({
    issue, name: packages.nameOf(name, part, round), head,
    // Alone also from one start: the runs of a package share one main.
    lab: { ...lab, ...(round === 2 && packages.ROUND2), alone: true, package: print, ...(named && { parts: named }) },
    texts: part ? { 'src/strategy.js': packages.strategyWithout(code, parts[part]) } : {},
  });
}

// The curves of a run's maps, each with main's: its own where the run played both sides, else that of main's branch.
const withMain = (own, theirs) => own.map((curve) => curve && { ...curve, main: curve.main || theirs.find((c) => c && c.map === curve.map)?.variant });

// The curves of a run's map jobs, with main's from its own branch. A finished job never changes, so it is read once.
const curvesRead = new Map();
function curvesOf(row, main) {
  const own = (of) => ((of && of.jobs) || []).map((job) => {
    if (!job) return null;
    if (!curvesRead.has(job.id)) {
      const text = message(job.id, LAB_CURVE_TITLE);
      curvesRead.set(job.id, text ? JSON.parse(text) : null);
    }
    return curvesRead.get(job.id);
  });
  return withMain(own(row), own(main));
}

// Everything `package` asks GitHub for, so that a test can answer.
const GITHUB = {
  source: packageSource,
  rows({ issue, name }, print) {
    const { rows, mains } = readAll(issue, (v) => packages.kindOf(name, v.name) !== null);
    return rows.map((row) => ({ ...row, stale: labFile(row.sha).package !== print, curves: row.lab ? curvesOf(row, mains.get(row.main)) : [], mainState: mains.get(row.main)?.state }));
  },
  jobs: findJobs,
  push: pushPackage,
  stop: (issue, row) => pushStop(issue, row),
};

// One look at a package: pushes and stops what plan() says. Returns the table, and whether there is nothing left to do.
function packageStep(opts, source, io = GITHUB) {
  const { issue, name } = opts;
  const rows = io.rows(opts, source.print);
  const { waiting, running, branches } = io.jobs();
  // Whole variants of others: what they try first. Not their runs without a part, or their second round.
  const others = branches.some((b) => /^lab\/\d+\//.test(b) && !b.startsWith(`lab/${issue}/`) && !b.includes(packages.MINUS) && !b.endsWith(packages.LONG));
  const parts = Object.keys(source.parts);
  const next = packages.plan({ issue, name, parts, rows, waiting, others });
  for (const old of next.stop) {
    io.stop(issue, rows.find((row) => row.name === old));
    console.log(`stopped lab/${issue}/${old}: its answer no longer matters`);
  }
  for (const run of next.push) io.push(opts, source, run);
  // The table joins main's runs, so they have to be over too.
  const open = rows.some((row) => !row.stale && row.lab && UNDER_WAY(row.mainState));
  return { says: [`jobs of the repository: ${running} running, ${waiting} waiting`, ...next.notes].join('\n'), table: packages.packageTable({ name, parts, rows }), done: next.done && !open };
}

async function playPackage(opts) {
  const source = packageSource(opts.issue, opts.name);
  console.log(`parts of ${opts.name}: ${Object.keys(source.parts).join(', ')}`);
  const began = Date.now();
  let said = '';
  for (;;) {
    const step = packageStep(opts, source);
    if (step.says !== said) console.log(step.says);
    said = step.says;
    if (step.done || !opts.wait || Date.now() - began >= TOTAL_MS) {
      if (step.table) console.log(step.table);
      if (!step.done) console.log('not finished: the same command goes on from here');
      return;
    }
    await sleep(PACKAGE_POLL_MS);
  }
}

// Pushes a commit that the Plan step refuses: the workflow's concurrency group then cancels the old run.
function pushStop(issue, row) {
  git('fetch', '--quiet', 'origin', row.ref);
  const sha = commit({ parent: row.sha, lab: { ...STOPPED, ...(labFile(row.sha).package && { package: labFile(row.sha).package }) }, subject: `chore(lab): stop lab/${issue}/${row.name}` });
  git('push', `--force-with-lease=${row.ref}:${row.sha}`, 'origin', `${sha}:${row.ref}`);
  return sha;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function clean(issue) {
  const rows = variants(issue).map(read);
  const stopped = rows.filter((r) => UNDER_WAY(r.state)).map((r) => ({ ...r, stop: pushStop(issue, r) }));
  // The new run is created a little after the push, and without its branch it may never be.
  const until = Date.now() + CANCEL_MS;
  let left = stopped;
  while (left.length) {
    left = left.filter((r) => {
      const old = labRuns(checkRuns(r.sha));
      // An old commit without any check run has nothing to cancel once the new one has its own.
      return old.length ? !old.every((c) => c.status === 'completed') : !labRuns(checkRuns(r.stop)).length;
    });
    if (!left.length || Date.now() > until) break;
    await sleep(POLL_MS / 2);
  }
  for (const r of stopped) console.log(left.some((l) => l.name === r.name) ? `lab/${issue}/${r.name}: its run was not cancelled within ${CANCEL_MS / 60000} minutes and may still run` : `stopped lab/${issue}/${r.name}`);
  for (const r of rows) {
    gh('-X', 'DELETE', `repos/${REPO}/git/${r.ref}`);
    console.log(`deleted lab/${issue}/${r.name}`);
  }
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.command === 'push') {
    push(opts);
    return 0;
  }
  if (opts.command === 'package') {
    await playPackage(opts);
    return 0;
  }
  if (opts.command === 'rows') {
    console.log(showRows(opts.issue, opts.name));
    return 0;
  }
  if (opts.command === 'stop') {
    const variant = variants(opts.issue).find((v) => v.name === opts.name);
    if (!variant) throw new Error(`there is no lab/${opts.issue}/${opts.name}`);
    const row = read(variant);
    if (!UNDER_WAY(row.state)) {
      console.log(`lab/${opts.issue}/${opts.name} has nothing to stop: ${row.state}`);
      return 0;
    }
    pushStop(opts.issue, row);
    console.log(`stopped lab/${opts.issue}/${opts.name}: GitHub cancels its run`);
    return 0;
  }
  if (opts.command === 'clean') {
    await clean(opts.issue);
    return 0;
  }
  const began = Date.now();
  let counted = 0;
  let line = '';
  for (;;) {
    const all = readAll(opts.issue);
    if (!all.rows.length) {
      console.log(`no variants of issue ${opts.issue}. Push one with: npm run lab -- ${opts.issue} push <name>`);
      return 0;
    }
    const next = opts.wait ? waitState(all.rows, all.mains, Date.now(), began) : 'finished';
    if (next !== 'wait') {
      console.log(show(all));
      if (next !== 'finished') console.log(`--wait ${next}. Running it again goes on.`);
      return 0;
    }
    if (Date.now() - counted >= COUNT_MS) {
      counted = Date.now();
      const found = jobsLine();
      if (found !== line) console.log(found);
      line = found;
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

module.exports = { TOTAL_MS, WAIT_MS, countJobs, findJobs, packageStep, join, mainBranch, noise, parseArgs, parseNotice, parseNumbers, parseRemote, parseRows, playsAlone, remoteTable, rowsTable, settings, status, table, waitState, withMain };
