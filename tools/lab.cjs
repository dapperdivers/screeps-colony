#!/usr/bin/env node
// Measures experiments in GitHub Actions instead of on a pull request's branch.
//   npm run lab -- <issue> push <name>   push the current commit as the variant lab/<issue>/<name>
//   npm run lab -- <issue> push a=<commit> b=<commit> ...   push several commits as the variants a, b, ...: as many
//                                        of them play in one job as fit into it, the rest on further branches
//   npm run lab -- <issue>               one table of every variant of that issue
//   npm run lab -- <issue> --wait        the same, once all of them have finished
//   npm run lab -- <issue> rows <name>   the rows of a variant and of main, map by map (runs with `gcl` or `from`),
//                                        and what each remote room gave and lacked
//   npm run lab -- <issue> package <name> [--wait]
//                                        play a package of changes whole and without each of its parts, then the best
//                                        for longer (tools/package.cjs). Run it again to go on; with --wait it does so itself
//   npm run lab -- <issue> stop <name> ...   cancel the run of variants that nobody needs any more
//   npm run lab -- queue                 what runs and waits in the whole repository, with the simulators of each job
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
const { LAB_CURVE_TITLE, LAB_PACK_TITLE, LAB_REMOTE_TITLE, LAB_ROWS_TITLE, LAB_TITLE, MAX_PACK, MAX_PARALLEL, RAIDERS_TITLE, STOP_AFTER, parseLab } = require('../sim/compare.cjs');
const packages = require('./package.cjs');
const { endedText } = require('../sim/ending.cjs');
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

// Between the names of a branch with several variants. No variant name has it.
const JOINT = '_';
// Before the starts of one part of a split run, `far.s3` or `far.s0-3`. No variant name has a dot either.
const PART = '.s';

// The minutes of a map job. PER_1000 is what 1,000 ticks of one run take beside no other: the slowest of the 284 Lab runs
// up to 2026-12-31 10:00 UTC, less SETUP without the install, divided by SLOWER for the runs beside it. The three with
// `from` are the slowest of the 332 after that, up to 2027-01-01 09:30 UTC; the grown start had no run over 10,000 ticks
// there, so a longer one is extrapolated. A setting that isn't here counts as the slowest. SLOWER is how much longer that many runs side by side take than one.
const STOP = STOP_AFTER / 60000; // sim/compare.cjs ends all runs of a job after this many minutes
const LIMIT = 45; // and the workflow kills the whole job
const INSTALL = 3; // npm ci, where the cache of node_modules is missing
const SETUP = 1.5; // checkout, the raids
const SLOWER = [0, 1, 1.15, 1.4, 1.6];
const WARM_UP = 3000; // ticks played before a `from` start, which its PER_1000 counts too
const PER_1000 = {
  'from grown': 0.74,
  'from live, gcl 3 or more': 0.8,
  'from live': 0.67,
  'wide and deep': 0.67,
  wide: 0.62,
  'poor with keepers': 0.5,
  poor: 0.41,
  'level 4 with contest or raiders': 0.42,
  normal: 0.63, // without one job of 27 minutes, map 1 of b4b320b5: the same map took 6 to 16 in the others
};
// What changes nothing about the time, or is in the name of a setting.
const TIMED = ['ticks', 'maps', 'starts', 'allStarts', 'alone', 'main', 'pack', 'package', 'parts', 'from', 'firstLevel', 'beyond', 'detour', 'swamp', 'rough', 'narrow', 'warmUp', 'gcl', 'level', 'wide', 'deep', 'poor', 'keepers', 'contest', 'raiders', 'invaders', 'passage', 'raidRoom', 'raidEvery', 'novice', 'leftovers', 'vacated', 'market', 'bare', 'reserved', 'lapse', 'split'];

const USAGE = 'usage: npm run lab -- <issue> [push <name> | push <name>=<commit> ... | rows <name> | package <name> [--wait] | stop <name> ... | clean | --wait], or npm run lab -- queue';
const NAME = /^[a-z0-9][a-z0-9-]{0,30}$/;

function parseArgs(argv) {
  if (argv[0] === 'queue' && argv.length === 1) return { command: 'queue' };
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
  const checkNames = (names) => {
    for (const own of names) if (!NAME.test(own || '')) throw new Error('a variant name is lower-case letters, digits and dashes, like "four-builders"');
    const twice = names.find((own, i) => names.indexOf(own) !== i);
    if (twice) throw new Error(`the name ${twice} is there twice`);
  };
  if (command === 'push' && (name || '').includes('=')) {
    const items = [name, ...rest].map((arg) => ({ name: arg.split('=')[0], ref: arg.slice(arg.indexOf('=') + 1) }));
    if (items.some(({ ref }, i) => ![name, ...rest][i].includes('=') || !ref || ref.startsWith('-'))) throw new Error(`several variants are pushed as <name>=<commit>\n${USAGE}`);
    checkNames(items.map((item) => item.name));
    return { issue, command, items };
  }
  if (command === 'stop' && name !== undefined) {
    checkNames([name, ...rest]);
    return { issue, command, names: [name, ...rest] };
  }
  if ((command === 'push' || command === 'rows') && rest.length === 0) {
    checkNames([name]);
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

/**
 * How the sides of a map's run ended that have no result, { map, main, variant } as `ended` of sim/compare.cjs, or null.
 * A notice from before that only says that there was no variant.
 * @param {string | undefined} message @returns {any}
 */
function parseEnded(message) {
  try {
    const { map, variant, ended } = JSON.parse(message || '');
    return ended ? { map, ...ended } : variant === null ? { map, variant: {} } : null;
  } catch {
    return null;
  }
}

const mapOf = (list, map) => (list || []).find((m) => m && Number(m.map) === Number(map));

/**
 * A row without the maps where a side did not finish: the workflow gives them a score of 0 where they are not in `failed`,
 * and that goes into no mean.
 * @param {any} row with `lab` and `ended`
 */
function withoutUnfinished(row) {
  const gone = row.lab ? row.lab.maps.filter(({ map }) => mapOf(row.ended, map)) : [];
  if (!gone.length) return row;
  const { main: _main, average: _average, change: _change, ...lab } = row.lab;
  const maps = lab.maps.filter((m) => !gone.includes(m));
  const mean = (key) => round(maps.reduce((sum, m) => sum + m[key], 0) / maps.length);
  const means = maps.length ? { main: mean('main'), average: mean('variant') } : {};
  return { ...row, lab: { ...lab, maps, failed: [...(lab.failed || []), ...gone.map((m) => m.map)], ...means, ...(maps.length && { change: pct(means.average, means.main) }), healthy: false, better: false } };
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
  const why = (map) => (mapOf(main.ended, map)?.variant ? ` (${endedText(mapOf(main.ended, map).variant)})` : '');
  return failed.length ? `failed on map ${failed.map((map) => `${map}${why(map)}`).join(', ')}` : null;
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
    // Without a raid played to its end nobody knows whether the variant is healthy, unless something else says no.
    const sound = !(lab.failed || []).length && maps.every((m) => m.pass && m.raid !== false && m.change >= -5);
    if (!sound || maps.every((m) => m.raid)) {
      lab.healthy = sound;
      lab.better = lab.healthy && (lab.average || 0) > (lab.main || 0);
    }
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
  ['keeper mined/tick', 'keeperMined', Number.isFinite, true],
  ['keeper cost/tick', 'keeperCost', Number.isFinite, true],
  ['keeper decay/tick', 'keeperDecay', Number.isFinite, true],
  ['creep cost/tick', 'creepCost', Number.isFinite, true],
  ['upgrader use', 'upgraderUse', Number.isFinite, true],
  ['claimers', 'claimers', Number.isFinite],
  ['claims refused', 'claimsRefused', Number.isFinite],
  ['decayed abroad/tick', 'decayAbroad', Number.isFinite, true],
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
  // Of other starts only a job with a run that did not finish has curves, and those say nothing about buildings.
  if (!(row.curves || []).some((c) => c?.variant?.built)) return null;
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

// When the raided new room got its first spawn (`"raidRoom": "new"`), map by map and start by start, with main's in brackets. Null for other runs.
function spawnCells({ lab, numbers = [] }) {
  const all = lab.maps.map(({ map }) => mapOf(numbers, map));
  if (!all.some((m) => m?.variant?.spawnsAt)) return null;
  const show = (side) => side?.spawnsAt?.map((tick) => (tick === null ? 'never' : n(tick))).join('/') || '-';
  return lab.maps.map(({ map }, i) => `map ${map} ${show(all[i]?.variant)} (${show(all[i]?.main)})`).join(', ');
}

// The raids on homes won during the run, before their tower (#400): map by map and start by start, with main's in brackets. Null without one.
function youngCells({ lab, numbers = [] }) {
  const all = lab.maps.map(({ map }) => mapOf(numbers, map));
  if (!all.some((m) => m?.variant?.youngRaids || m?.main?.youngRaids)) return null;
  const one = ({ at, ticks, died, safeModeAt }) => `${at === undefined ? 'no raid' : `tick ${n(at)}, ${n(ticks)} long, ${died} died`}, ${safeModeAt === undefined ? 'no safe mode' : `safe mode at ${n(safeModeAt)}`}`;
  const show = (side) => side?.youngRaids?.map((rooms) => Object.values(rooms).map(one).join(' and ') || 'no raid').join(' / ') || '-';
  return lab.maps.map(({ map }, i) => `map ${map}: ${show(all[i]?.variant)} (${show(all[i]?.main)})`).join('; ');
}

// Whether the bucket of the variant fell below 5,000 on a map where main's never did. By map, not by the sums, and a
// number that a map didn't tell says nothing.
function lowBucket({ numbers = [] }) {
  return numbers.some((m) => m && m.main.lowBucketTicks === 0 && m.variant && m.variant.lowBucketTicks > 0);
}

/** Why a map of a row has no score, for its cell. @param {any} row @param {number} map */
function reasonOf({ lab, ended }, map) {
  const { main, variant } = mapOf(ended, map) || {};
  const from = (side) => (side.start === undefined ? '' : ` (start ${side.start})`);
  if (variant) return `${endedText(variant)}${from(variant)}`;
  if (main) return `main ${endedText(main)}${from(main)}`;
  return (lab.failed || []).includes(map) ? 'did not finish' : '-';
}

/** How far the runs came that did not finish, and where the other side was at the last tick that both have. @param {any} row */
function stoppedLines({ name, ended = [], curves = [] }) {
  return ended.filter(Boolean).flatMap((entry) => {
    const curve = mapOf(curves, entry.map) || {};
    // A whole side is a mean over its starts, so it is beside a run only where there is one.
    const other = (side, start) => (curve.stopped || []).find((s) => s.side === side && s.start === start) || (curve.drawn || []).find((s) => s.side === side && s.start === start) || (curve.single && curve[side] ? { ...curve[side], step: curve.step } : null);
    const known = curve.stopped || [];
    const silent = ['variant', 'main'].filter((side) => entry[side]?.tick && !known.some((s) => s.side === side)).map((side) => ({ side, ...entry[side], energy: [], step: 1 }));
    return [...known, ...silent].map((run) => {
      const { side, start, tick, step, energy } = run;
      const at = (own, when) => own.energy[when / own.step - 1];
      const last = energy.length * step;
      const beside = other(side === 'main' ? 'variant' : 'main', start);
      let both = beside ? Math.min(last, beside.energy.length * beside.step) : 0;
      if (beside) while (both > 0 && (both % step || both % beside.step)) both -= Math.min(step, beside.step);
      const pair = both > 0 && [at({ energy, step }, both), at(beside, both)];
      const [own, theirs] = pair ? (side === 'main' ? [pair[1], pair[0]] : pair) : [];
      return `${name}, map ${entry.map}${start === undefined ? '' : `, start ${start}`}: ${side === 'main' ? 'main ' : ''}${endedText(run)}, last seen at tick ${n(tick)}${energy.length ? `, energy ${n(energy.at(-1))} at tick ${n(last)}` : ''}${pair ? `; at tick ${n(both)}, the last that both sides have, ${n(own)} (main ${n(theirs)})` : ''}. Not a score`;
    });
  });
}

// One line per variant, best first. `rows` are { name, state, lab, numbers }: lab is the parsed notice once it has
// finished, and numbers those of its maps, where there are any.
function table(rows) {
  const maps = [...new Set(rows.flatMap((r) => (r.lab ? [...r.lab.maps.map((m) => m.map), ...(r.lab.failed || [])] : [])))].sort((a, b) => a - b);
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
  const own = ({ numbers = [] }) => (numbers.some((m) => m && m.warmUp) ? ' own warm-up' : '');
  const kind = (variant) => (siege(variant) ? ' siege' : duel(variant) ? ` duel ${duel(variant).bot}` : '');
  const body = done.map((variant) => {
    const { name, lab } = variant;
    const by = Object.fromEntries(lab.maps.map((m) => [m.map, m]));
    const noiseCells = (v) => {
      const found = noise(v);
      return found ? [`${found.error.toFixed(2)}%`, found.clear ? 'yes' : 'no'] : ['-', '-'];
    };
    const cell = (m) => (by[m] ? `${n(by[m].variant)}${by[m].pass && by[m].raid !== false ? '' : ' !'}` : reasonOf(variant, m));
    return [name, `${n(lab.ticks)}${times(variant)}${kind(variant)}${own(variant)}`, n(lab.main), ...maps.map(cell), n(lab.average), signed(lab.change), ...noiseCells(variant), lab.healthy === undefined ? '-' : lab.healthy ? 'yes' : 'NO', lab.better === undefined ? '-' : `${lab.better ? 'yes' : 'no'}${lowBucket(variant) ? ' (low bucket)' : ''}`, ...numberCells(variant), ...extraCells(variant, extra), ...(long ? [lastCell(variant)] : []), ...(pays ? [paysBack(variant) ?? '-'] : [])];
  });
  const widths = head.map((h, i) => Math.max(h.length, ...body.map((r) => r[i].length)));
  const line = (cells) => cells.map((c, i) => c.padEnd(widths[i])).join('  ').trimEnd();
  const out = done.length ? [line(head), ...body.map(line)] : [];
  if (done.length) out.push('In brackets: main. Actions and CPU are means over the maps, as is the energy of the raid; the bucket is the lowest of the maps; ticks with the bucket below 5,000, raids of neighbor rooms and the ticks these were closed are sums. Storage is the energy the run added to it, and decay what piles lose; both are means. Late miner ticks are per map. Core ticks are those in which invaders held a neighbor\'s reservation, a sum like the cores destroyed. Spawn busy is the share of ticks in which the home spawn made a creep, remote hauler parts their share of the body parts it made; both are means. Ticks ours and ticks others are those in which a neighbor was reserved (or owned) by us and by somebody else, and rooms lost how often one went from us to somebody else; all are sums over rooms and maps.');
  if (extra.some(([, key]) => key === 'minedPerTick')) out.push('Mined per tick is the energy all sources lose, carry per mined the CARRY parts of all living haulers per energy mined in a tick; both are means.');
  if (extra.some(([, key]) => key === 'lapsedTicks')) out.push('Mined home and away is the energy per tick our creeps took from sources, by the colony\'s own count, a mean. Not reserved is the ticks a remote room we mine was without our reservation, and no miner the ticks a source there had no miner beside it, by the first reason that fits: sums over rooms and maps. Per room: npm run lab -- <issue> rows <name>.');
  if (extra.some(([, key]) => key === 'creepCost')) out.push('Creep cost per tick is the energy of bodies and renewals less the free energy of the spawns and what dead creeps gave back, upgrader use the share of the upgraders\' WORK that upgraded, all homes; both are means.');
  if (long) out.push('Last 20,000 is the controller energy of the last 20,000 ticks of a longer run, a mean.');
  if (pays) out.push('Pays back is the tick from which the total of the variant stays at or above main\'s, on the mean of the maps. About tick: if both go on at their last rates.');
  if (done.some(lowBucket)) out.push('(low bucket): on some map the bucket fell below 5,000 with the variant and never with main. A warning, whatever the score says.');
  if (done.some(noise)) out.push('Several starts: scores are means. error is the standard error of the change, and clear says that the change is more than twice as large.');
  if (done.some((r) => r.lab.maps.some((m) => !(m.pass && m.raid !== false)))) out.push('! = the simulator or the raid failed on that map');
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
  for (const r of done) {
    const cells = spawnCells(r);
    if (cells) out.push(`${r.name}, tick of the raided new room's first spawn: ${cells}`);
    const raids = youngCells(r);
    if (raids) out.push(`${r.name}, raids on a new home before its tower: ${raids}`);
  }
  for (const r of rows) out.push(...stoppedLines(r));
  for (const r of done.filter((x) => x.why)) out.push(`${r.name}: no change shown, because main's run (${r.main}) is ${r.why}`);
  for (const r of done) for (const note of r.notes || []) out.push(`${r.name}: ${note}`);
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
// numbers, and when those that run or ran had started. `maps` are those of lab.json, for a branch with several variants: its
// notice says nothing about a map where the first one failed, and there may be none. A queued check run has a `started_at` too, the time it was
// created, so it doesn't count.
function status(runs, notice, maps) {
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
  const jobs = lab || maps ? (maps || [...lab.maps.map((m) => m.map), ...(lab.failed || [])]).map((map) => newest.find((r) => r.name === `Map ${map}`)) : [];
  const state = lab ? 'done' : cancelled ? 'cancelled' : 'finished without a result: read its check runs';
  return { state, lab, jobs, started };
}

function read(variant) {
  const file = labFile(variant.sha);
  const { stopped, alone, main, replaced, allStarts } = file;
  const names = namesOf(variant.name);
  const part = partOf(variant.name);
  const own = { ...variant, ...(names.length > 1 && { pack: names }), ...(part && { part, allStarts }), ...(replaced && { replaced }) };
  if (stopped) return { ...own, state: 'stopped', started: [] };
  const maps = own.pack && settings(file).maps;
  return { ...own, ...status(checkRuns(variant.sha), (id) => parseNotice(message(id, 'Lab')), maps), ...(own.pack && { ticks: settings(file).ticks, maps }), ...(alone && { alone, main: String(main) }) };
}

// The variants of a branch: several where one job plays them all.
const namesOf = (branch) => branch.split(PART)[0].split(JOINT);

/** The starts of a branch that is one part of a split run, or null. @param {string} branch */
const partOf = (branch) => (branch.includes(PART) ? branch.split(PART)[1].split('-').map(Number) : null);

/** The name of a branch without lab/<issue>/. @param {string[]} names @param {number[] | null} part */
const branchName = (names, part) => `${names.join(JOINT)}${part ? `${PART}${part.join('-')}` : ''}`;

// The lines of a job's `Lab pack` notices, in whatever order these came. A line that can't be read is left out.
function parsePack(messages) {
  return messages.flatMap((text) => text.split('\n')).flatMap((line) => {
    try {
      const entry = JSON.parse(line);
      return entry && (entry.title || entry.missing) ? [entry] : [];
    } catch {
      return [];
    }
  });
}

const bodyOf = (entries, name, title) => entries.find((e) => e.title === title && e.name === name)?.body;

/**
 * One side of a packed branch as the row of a run played alone: { state, lab, numbers, curves, notes }, with the
 * arithmetic of the Lab workflow. A map where the run did not finish is in `failed`, and the others count.
 * @param {string | null} name null for main
 * @param {any[][]} found the entries of each map's job, as parsePack gives them
 * @param {{ ticks: number, maps: number[] }} run
 */
function packSide(name, found, { ticks, maps }) {
  const numbers = found.map((entries) => bodyOf(entries, name, LAB_TITLE) || null);
  const good = maps.flatMap((map, i) => {
    const own = numbers[i];
    if (!own || !own.variant) return [];
    const { scores } = own.variant;
    return [{ map, variant: Math.round(total(scores) / scores.length), pass: own.pass === true, ...(own.raid !== undefined && { raid: own.raid }) }];
  });
  const failed = maps.filter((map) => !good.some((m) => m.map === map));
  const reason = (own) => (own ? endedText(own.ended?.variant || own) : 'its job has no result');
  const lost = `did not finish on map ${failed.map((map) => `${map} (${reason(numbers[maps.indexOf(map)])})`).join(', ')}`;
  // `why` is all that a pack from before `ended` says.
  const ended = numbers.map((own, i) => (own && !own.variant ? { map: maps[i], variant: own.ended?.variant || { why: own.why } } : null));
  const curves = found.map((entries) => bodyOf(entries, name, LAB_CURVE_TITLE) || null);
  if (!good.length) return { state: lost, failed, numbers, ended, curves };
  const unraided = good.filter((m) => m.raid === undefined).map((m) => m.map);
  const gone = maps.flatMap((map, i) => found[i].flatMap((e) => e.missing || []).filter(([own]) => own === name).map(([, title]) => `${title} of map ${map}`));
  const notes = [failed.length && lost, unraided.length && `the raid was not played to its end on map ${unraided.join(', ')}`, gone.length && `no room in the notices for ${gone.join(', ')}`].filter(Boolean);
  return {
    state: 'done',
    lab: { ticks, failed, maps: good, average: round(total(good.map((m) => m.variant)) / good.length) },
    numbers,
    ended,
    curves,
    ...(notes.length && { notes }),
  };
}

/** A side with main's: its scores, its curves, and how main's runs ended. @param {any} own @param {any} [main] */
function besideMain(own, main) {
  const curves = withMain(own.curves || [], main?.curves || []);
  const told = (own.ended || []).filter(Boolean);
  const theirs = (main?.ended || []).filter((m) => m?.variant);
  const ended = [
    ...told.map((entry) => ({ ...entry, ...(mapOf(theirs, entry.map) && { main: mapOf(theirs, entry.map).variant }) })),
    ...theirs.filter(({ map }) => !mapOf(told, map)).map(({ map, variant }) => ({ map, main: variant })),
  ];
  return { ...own, ended, ...(own.lab && join(own, main)), curves: curves.some(Boolean) ? curves : undefined };
}

/**
 * A packed branch as one row per variant, each joined with main: the one in the same job, or `shared`, that of main's branch.
 * @param {any} row @param {any[][]} found as for packSide @param {any} [shared] with `curves`
 */
function packRows(row, found, shared) {
  const main = row.alone ? shared : packSide(null, found, row);
  return packApart(row, found).map((own) => besideMain({ ...own, main: row.alone ? row.main : 'in the same job' }, main));
}

// The same before main is joined.
const packApart = (row, found) => row.pack.map((name) => ({ ...row, name, notes: undefined, lab: undefined, ...packSide(name, found, row) }));

// The entries of a packed branch's jobs, one list per map.
const packFound = (row) => row.jobs.map((job) => (job ? parsePack(messages(job.id, LAB_PACK_TITLE)) : []));

// Read once, for the table, and not every time that --wait looks whether the variants have finished.
function withNumbers(row) {
  const told = (row.jobs || []).map((job) => (job ? message(job.id, LAB_TITLE) : undefined));
  return withoutUnfinished({ ...row, numbers: told.map(parseNumbers), ended: told.map(parseEnded) });
}

const NUMBER_OBJECTS = ['spent', 'decayedAt', 'roleCost'];

/** The numbers of one side from several jobs as one, by the rules of merge() in sim/compare.cjs. @param {any[]} sides @param {number[]} counts the starts of each */
function mergeNumbers(sides, counts) {
  const all = total(counts);
  const mean = (values) => Number((values.reduce((sum, value, i) => sum + value * counts[i], 0) / all).toFixed(3));
  const out = /** @type {any} */ ({});
  for (const key of Object.keys(sides[0])) {
    const values = sides.map((side) => side[key]);
    if (values.every(Number.isFinite)) out[key] = key === 'cpuMax' ? Math.max(...values) : key === 'bucketMin' ? Math.min(...values) : mean(values);
    else if (NUMBER_OBJECTS.includes(key) && values.every(Boolean)) out[key] = Object.fromEntries([...new Set(values.flatMap(Object.keys))].map((own) => [own, mean(values.map((value) => value[own] || 0))]));
  }
  return out;
}

/**
 * One side of a split run as if one job had played all its starts: { state, lab, numbers, ended, curves, notes }. A map
 * where a part has no result has no score: never the mean of the starts that are left.
 * @param {any[]} parts each with its starts as `part`, and with `numbers`, `ended` and `curves` once it has finished
 */
function joinParts(parts) {
  const sorted = [...parts].sort((a, b) => a.part[0] - b.part[0]);
  const starts = sorted.flatMap((p) => p.part);
  const named = (list) => `start ${list.join(', ')}`;
  const lost = (sorted[0].allStarts || []).filter((start) => !starts.includes(start));
  if (sorted.some((p) => UNDER_WAY(p.state))) return { state: 'running' };
  if (sorted.every((p) => p.state === 'stopped')) return { state: 'stopped' };
  // A pack's side without any result has no `lab`, but says on which maps.
  const silent = sorted.filter((p) => !p.lab && !p.failed);
  if (silent.length || lost.length) return { state: [...silent.map((p) => `${named(p.part)} ${p.state}`), ...(lost.length ? [`${named(lost)} not pushed`] : [])].join('; ') };
  const maps = [...new Set(sorted.flatMap((p) => [...(p.lab?.maps || []).map((m) => m.map), ...(p.lab?.failed || p.failed || [])]))].sort((a, b) => a - b);
  const counts = sorted.map((p) => p.part.length);
  const good = [];
  const numbers = [];
  const ended = [];
  const curves = [];
  for (const map of maps) {
    const own = sorted.map((p) => mapOf(p.lab?.maps, map));
    const told = sorted.map((p) => mapOf(p.numbers, map));
    const whole = own.every(Boolean) && told.every((m) => m?.variant?.scores);
    const open = sorted.map((p, i) => ({ p, i })).filter(({ i }) => !own[i] || !told[i]?.variant?.scores);
    // The start, also where a part with only start 0 does not name it, or its job says nothing at all.
    const reasons = open.map(({ p }) => ({ start: p.part[0], ...(mapOf(p.ended, map)?.variant || {}) }));
    numbers.push(whole ? { ...told[0], starts, pass: undefined, variant: { ...mergeNumbers(told.map((m) => m.variant), counts), scores: told.flatMap((m) => m.variant.scores) } } : null);
    ended.push(whole ? null : { map, variant: reasons.find((r) => r.kind && r.kind !== 'time') || reasons[0] });
    if (whole) {
      const { scores } = /** @type {any} */ (numbers.at(-1)).variant;
      good.push({ map, variant: Math.round(total(scores) / scores.length), pass: own.every((m) => m.pass), ...(own.every((m) => m.raid !== undefined) && { raid: own.every((m) => m.raid) }) });
    }
    const drawn = sorted.map((p) => mapOf(p.curves, map));
    const stopped = drawn.flatMap((c, i) => (c?.stopped || []).map((s) => ({ start: sorted[i].part[0], ...s })));
    // Each start by itself, to set beside one of the other side that was stopped.
    const alone = drawn.flatMap((c, i) => (c?.variant && sorted[i].part.length === 1 ? [{ side: 'variant', start: sorted[i].part[0], step: c.step, ...c.variant }] : []));
    const lines = whole && drawn.every((c) => c?.variant?.built && c.variant.energy.length === drawn[0].variant.energy.length) ? drawn.map((c) => c.variant) : null;
    const mean = (key) => lines?.[0][key].map((_, k) => Math.round(total(lines.map((line, i) => line[key][k] * counts[i])) / total(counts)));
    curves.push(alone.length || lines || stopped.length ? { map, step: drawn.find(Boolean).step, ...(lines && { variant: { energy: mean('energy'), built: mean('built') } }), ...(alone.length && { drawn: alone }), ...(stopped.length && { stopped }) } : null);
  }
  const { ticks } = sorted[0].lab || sorted[0];
  const notes = sorted.flatMap((p) => (p.notes || []).map((note) => `${named(p.part)}: ${note}`));
  return {
    state: 'done',
    lab: { ticks, failed: maps.filter((map) => !good.some((m) => m.map === map)), maps: good, ...(good.length && { average: round(total(good.map((m) => m.variant)) / good.length) }) },
    numbers: numbers.map((m) => m && JSON.parse(JSON.stringify(m))), ended, curves,
    ...(notes.length && { notes }),
  };
}

/** Rows of parts as one row per variant, joined with main's parts. @param {any[]} rows not joined @param {(branch: string) => any} mainOf main's row with its numbers */
function partRows(rows, mainOf) {
  return [...new Set(rows.map((row) => row.name))].map((name) => {
    const parts = rows.filter((row) => row.name === name);
    const mains = parts.map((row) => ({ ...mainOf(row.main), part: row.part }));
    const main = mains.every((m) => m.state) ? joinParts(mains) : undefined;
    const own = { ...parts[0], lab: undefined, numbers: undefined, ended: undefined, curves: undefined, notes: undefined, ...joinParts(parts), name, main: parts.map((row) => row.main).join(', ') };
    return besideMain(own, main);
  });
}

// The variants of the issue, and the branches of main that they are compared with, each read once.
function readAll(issue, only = (/** @type {any} */ _variant) => true) {
  const rows = variants(issue).filter(only).map(read);
  const wanted = new Set(rows.filter((r) => r.alone).map((r) => r.main));
  const refs = wanted.size ? variants('main') : [];
  const mains = new Map(refs.map((v) => [`lab/main/${v.name}`, v]).filter(([branch]) => wanted.has(branch)).map(([branch, v]) => [branch, read(v)]));
  return { rows, mains };
}

function show({ rows, mains }) {
  // Only a start (`from`) has a curve, and a run that did not finish: the others cost no request.
  const curved = (row) => {
    const full = withNumbers(row);
    return row.jobs?.length && (labFile(row.sha).from || full.ended.some(Boolean)) ? { ...full, curves: curvesOf(row) } : full;
  };
  const read1 = new Map();
  const mainOf = (branch) => {
    if (!read1.has(branch)) read1.set(branch, mains.has(branch) ? curved(mains.get(branch)) : undefined);
    return read1.get(branch);
  };
  // One per variant of the branch, without main's.
  const apart = (row) => {
    if (!row.pack) return [{ ...curved(row), name: namesOf(row.name)[0] }];
    const found = row.jobs ? packFound(row) : [];
    if (found.some((entries) => entries.length)) return packApart(row, found);
    return row.pack.map((name) => ({ ...row, name, lab: undefined, state: row.lab ? 'finished without a result: read its map jobs' : row.state }));
  };
  const whole = (row) => {
    if (!row.pack) return row.alone ? [besideMain(curved(row), mainOf(row.main))] : [curved(row)];
    const found = row.jobs ? packFound(row) : [];
    return found.some((entries) => entries.length) ? packRows(row, found, mainOf(row.main)) : apart(row);
  };
  const parts = rows.filter((row) => row.part && !row.replaced);
  const all = [...rows.filter((row) => !row.part).flatMap(whole), ...partRows(parts.flatMap(apart), mainOf)];
  // A stopped variant that was pushed again is not of interest.
  return table(all.filter((row) => row.state !== 'stopped' || !all.some((other) => other !== row && other.name === row.name)));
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

// What `rows <name>` prints, for each part of a split run.
function showRows(issue, name) {
  const all = variants(issue).filter((v) => namesOf(v.name).includes(name));
  const live = all.filter((v) => !labFile(v.sha).stopped);
  if (!all.length) throw new Error(`there is no lab/${issue}/${name}`);
  const parts = live.filter((v) => partOf(v.name)).sort((a, b) => (partOf(a.name) || [])[0] - (partOf(b.name) || [])[0]);
  if (parts.length) return parts.map((v) => `start ${(partOf(v.name) || []).join(', ')}\n${rowsOf(issue, name, v)}`).join('\n\n');
  return rowsOf(issue, name, live[0] || all[0]);
}

// A variant's rows, and those of main's own branch where the variant was played alone.
function rowsOf(issue, name, variant) {
  const packs = new Map();
  const texts = (row, title, own = name) => {
    if (!row.pack) return (row.jobs || []).flatMap((job) => (job ? messages(job.id, title) : []));
    if (!packs.has(row)) packs.set(row, row.jobs ? packFound(row) : []);
    return packs.get(row).map((entries) => bodyOf(entries, own, title)).filter(Boolean).map((body) => (typeof body === 'string' ? body : JSON.stringify(body)));
  };
  const read1 = (row, own) => parseRows(texts(row, LAB_ROWS_TITLE, own));
  const remote1 = (row, own) => parseRemote(texts(row, LAB_REMOTE_TITLE, own));
  const row = read(variant);
  const found = read1(row);
  const remote = remote1(row);
  const asMain = (entry) => ({ ...entry, side: 'main' });
  if (row.pack && !row.alone) {
    found.push(...read1(row, null).map(asMain));
    remote.push(...remote1(row, null).map(asMain));
  }
  if (row.alone) {
    const main = variants('main').find((v) => `lab/main/${v.name}` === row.main);
    if (main) {
      const theirs = read(main);
      found.push(...read1(theirs).map(asMain));
      remote.push(...remote1(theirs).map(asMain));
    }
  }
  if (!found.length && !remote.length && !packs.get(row)?.flat().length) return `no rows for lab/${issue}/${name} (${row.state}): only runs with "gcl" or "from" have them, and those that mine remote rooms`;
  // A packed job has no notices of their own for these.
  const raiders = row.pack ? texts(row, RAIDERS_TITLE) : [];
  const gone = (packs.get(row) || []).flatMap((entries, i) => entries.flatMap((e) => e.missing || []).filter(([own]) => own === name || own === null).map(([own, title]) => `no room in the notices of map ${row.maps[i]} for ${title} of ${own || 'main'}`));
  return [found.length && rowsTable(found), remote.length && remoteTable(remote), raiders.join('\n'), gone.join('\n')].filter(Boolean).join('\n\n');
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

/** The simulators a map job plays, without the raids. @param {any} lab its lab.json */
const simulators = (lab) => (lab.starts?.length || 1) * ((lab.pack?.length || 1) + (lab.alone ? 0 : 1));

/**
 * All that runs and waits in the repository, one line per job: those of the lab with branch, map and simulators.
 * @param {(...args: string[]) => string} api @param {(sha: string) => any} file the lab.json of a commit @param {number} now
 */
function queueTable(api = gh, file = labFile, now = Date.now()) {
  const runs = new Map(['queued', 'in_progress'].flatMap((state) => JSON.parse(api(`repos/${REPO}/actions/runs?status=${state}&per_page=100`)).workflow_runs.map((r) => [r.id, r])));
  const jobs = [...runs.values()].flatMap((run) => JSON.parse(api(`repos/${REPO}/actions/runs/${run.id}/jobs?per_page=100`)).jobs
    .filter((job) => job.status !== 'completed')
    .map((job) => {
      const running = job.status === 'in_progress';
      const since = Date.parse(running ? job.started_at : job.created_at || run.created_at);
      const map = /^Map (\d+)$/.exec(job.name);
      const lab = String(run.head_branch).startsWith('lab/') && map;
      return { running, minutes: Number.isFinite(since) ? Math.max(0, Math.round((now - since) / 60000)) : null, cells: [lab ? run.head_branch : `${run.name}: ${run.head_branch}`, lab ? map[0].slice(4) : job.name, lab ? String(simulators(file(run.head_sha))) : '-'] };
    }));
  const count = jobs.filter((job) => job.running).length;
  const first = `${count} jobs running, ${jobs.length - count} waiting`;
  if (!jobs.length) return `${first}: a push starts at once`;
  const sorted = jobs.sort((a, b) => Number(b.running) - Number(a.running) || b.minutes - a.minutes);
  const rows = [['state', 'minutes', 'branch', 'map', 'simulators'], ...sorted.map(({ running, minutes, cells }) => [running ? 'running' : 'waiting', minutes === null ? '-' : String(minutes), ...cells])];
  const widths = rows[0].map((_, i) => Math.max(...rows.map((cells) => cells[i].length)));
  return [first, ...rows.map((cells) => cells.map((c, i) => c.padEnd(widths[i])).join('  ').trimEnd())].join('\n');
}

// Which entry of PER_1000 a lab.json is, or null for one that was never timed.
function timedAs(lab) {
  if (Object.keys(lab).some((key) => !TIMED.includes(key) && lab[key] !== false)) return null;
  if (lab.from === 'grown') return 'from grown';
  if (lab.from) return lab.gcl >= 3 ? 'from live, gcl 3 or more' : 'from live';
  if (lab.wide) return lab.deep ? 'wide and deep' : 'wide';
  if (lab.poor) return lab.keepers ? 'poor with keepers' : 'poor';
  if (lab.contest || lab.raiders) return 'level 4 with contest or raiders';
  return lab.gcl || lab.level || lab.market ? null : 'normal';
}

/**
 * The minutes a map job may take at worst, `play` of them for the runs themselves: { minutes, play, as }.
 * @param {any} lab @param {number} [runs] its simulators
 */
function estimate(lab, runs = simulators(lab)) {
  const as = timedAs(lab);
  const each = as ? PER_1000[as] : Math.max(...Object.values(PER_1000));
  // More runs than places wait for one: as if they came in full rounds.
  const slower = Math.floor(runs / MAX_PARALLEL) * SLOWER[MAX_PARALLEL] + SLOWER[runs % MAX_PARALLEL];
  const play = ((settings(lab).ticks + (lab.from || !as ? WARM_UP : 0)) / 1000) * each * slower;
  return { minutes: Math.round(INSTALL + SETUP + play), play, as };
}

/** Whether the runs end before they are stopped, and the job before it is killed. @param {any} lab @param {number} [runs] */
function fits(lab, runs) {
  const { minutes, play } = estimate(lab, runs);
  return play <= STOP && minutes <= LIMIT;
}

/**
 * How many variants one job can take, 0 if not even one. With main in the job three, so that all play at once.
 * @param {any} lab without `pack` @param {boolean} alone
 */
function capacity(lab, alone) {
  let count = alone ? MAX_PACK : MAX_PACK - 1;
  while (count && !fits({ ...lab, alone }, (lab.starts?.length || 1) * (count + (alone ? 0 : 1)))) count--;
  return count;
}

/** Why a job is too long and what would fit. @param {any} lab @param {boolean} alone */
function tooLong(lab, alone) {
  const own = { ...lab, starts: settings(lab).starts || [0], alone };
  const says = `the runs of a map job could take ${Math.ceil(estimate(own).play)} minutes, and all are ended after ${STOP}`;
  if (!alone && lab.scenario !== 'duel' && planJobs({ ...lab, alone: true }, 1)) return `${says}. Put "alone": true into lab.json: main then plays in a job of its own`;
  const one = alone ? { ...own, starts: [0] } : own;
  const none = estimate({ ...one, ticks: 0 }).play;
  const ticks = Math.floor((settings(lab).ticks * (STOP - none)) / (estimate(one).play - none) / 1000) * 1000;
  return `${says}. Up to ${n(ticks)} ticks fit`;
}

/**
 * How `push` spreads that many variants over jobs: { alone, parts, groups }, or null when not even one run fits. `parts`
 * are the starts of each job, [null] where a job plays all of them, and `groups` the places of the variants that share
 * one. Only what is played alone is split, and the starts before the variants. Decided once from the lab.json that was
 * asked for: a part with one start would play main beside it.
 * @param {any} lab without `pack` @param {number} count
 */
function planJobs(lab, count) {
  const alone = playsAlone(lab);
  const places = Array.from({ length: count }, (_, i) => i);
  const most = capacity(lab, alone);
  if (most) return { alone, parts: [null], groups: spread(places, most) };
  const { starts = [0] } = settings(lab);
  if (!alone) return null;
  for (let size = starts.length - 1; size; size--) {
    const parts = spread(starts, size);
    const room = Math.min(...parts.map((part) => capacity({ ...lab, starts: part }, alone)));
    if (room) return { alone, parts, groups: spread(places, room) };
  }
  return null;
}

/** The items in as few groups of at most `most` as they need, as even as they can be. */
function spread(items, most) {
  const count = Math.ceil(items.length / most);
  return Array.from({ length: count }, (_, i) => items.slice(Math.round((i * items.length) / count), Math.round(((i + 1) * items.length) / count)));
}

/**
 * Why these commits can't be played in one job, or null. They share main's run, its simulator and one lab.json.
 * @param {{ name: string, base: string, ids: string[], lab: any, packs: boolean }[]} items `packs`: its compare.cjs can do it
 */
function cannotPack(items) {
  const [first] = items;
  const { name: old } = items.find((item) => !item.packs) || {};
  if (old) return `the simulator of ${old} is from before several variants could play in one job, and would play only the first: take main in first, or push each alone`;
  for (const { name, base, ids, lab } of items) {
    if (lab.scenario) return `${name} is a ${lab.scenario}: push it alone`;
    if (base !== first.base) return `${first.name} and ${name} start from different commits of main (${first.base.slice(0, 8)} and ${base.slice(0, 8)}): take main in, or push them apart`;
    if (String(ids) !== String(first.ids)) return `${first.name} and ${name} have different simulators (${SIM_PATHS.filter((_, i) => ids[i] !== first.ids[i]).join(', ')}): push them apart`;
    if (JSON.stringify([settings(lab), playsAlone(lab), lab.warmUp]) !== JSON.stringify([settings(first.lab), playsAlone(first.lab), first.lab.warmUp])) return `${first.name} and ${name} have different settings in lab.json: push them apart`;
  }
  return null;
}

/** What stop does with these names: { stop: branches } or { refuse: why }. @param {string} issue @param {string[]} names @param {string[]} branches */
function planStop(issue, names, branches) {
  const missing = names.find((name) => !branches.some((branch) => namesOf(branch).includes(name)));
  if (missing) return { refuse: `there is no lab/${issue}/${missing}` };
  const stop = branches.filter((branch) => namesOf(branch).some((name) => names.includes(name)));
  const all = [...new Set([...names, ...stop.flatMap(namesOf)])];
  const others = all.filter((name) => !names.includes(name));
  if (others.length) return { refuse: `nothing was stopped: ${others.join(', ')} would go with it, as one job plays them all. To stop them too: npm run lab -- ${issue} stop ${all.join(' ')}` };
  return { stop };
}

// Sorted, so that the same settings hash the same: the defaults of the Lab workflow filled in, without `alone` and what
// is left at its default. Nor `warmUp`: main plays its own warm-up either way, so both share its run.
function settings(lab) {
  const { alone: _alone, main: _main, package: _package, parts: _parts, pack: _pack, warmUp: _warmUp, allStarts: _allStarts, ...rest } = lab;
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

// A commit on `parent`, and on the `others` beside it, with the tree of the first, `files` taken from `from` and `lab` as lab.json, made with an index of its own: the
// `texts` are files with a new content. The
// working tree and the local branch stay as they are. It has today's date, because the nightly sweep goes by it.
function commit({ parent, others = [], lab, from, files = [], texts = {}, subject }) {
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
    return own(['commit-tree', own(['write-tree']), ...[...new Set([parent, ...others])].flatMap((id) => ['-p', id]), '-m', subject]);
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

// What `push` has to know about a commit.
function itemOf({ name, ref }) {
  const head = git('rev-parse', '--verify', `${ref}^{commit}`);
  const lab = git('ls-tree', head, '--', 'lab.json') ? JSON.parse(git('show', `${head}:lab.json`)) : {};
  if (lab.pack) throw new Error(`${name} is the commit of a branch with several variants: push the commits they were made of`);
  parseLab(JSON.stringify(lab));
  return { name, head, lab, base: git('merge-base', 'origin/main', head), ids: SIM_PATHS.map((file) => git('ls-tree', head, '--', file)), packs: git('show', `${head}:sim/compare.cjs`).includes('LAB_PACK_TITLE') };
}

function push({ issue, name, items: asked }) {
  if (name && git('status', '--porcelain')) throw new Error('commit your changes first: only commits are measured');
  // Or the merge base can be an old one.
  git('fetch', '--quiet', 'origin', 'main');
  const items = (asked || [{ name, ref: 'HEAD' }]).map(itemOf);
  const why = items.length > 1 && cannotPack(items);
  if (why) throw new Error(why);
  const { lab } = items[0];
  const plan = planJobs(lab, items.length);
  if (!plan) throw new Error(tooLong(lab, playsAlone(lab)));
  const { alone, parts } = plan;
  const groups = plan.groups.map((group) => group.map((i) => items[i]));
  const branches = groups.flatMap((group) => parts.map((part) => branchName(group.map((item) => item.name), part)));
  const { refuse, replaced = [] } = planReplace(issue, items.map((item) => item.name), branches, variants(issue).map((old) => ({ name: old.name, stopped: Boolean(labFile(old.sha).stopped), replaced: Boolean(labFile(old.sha).replaced) })));
  if (refuse) throw new Error(refuse);
  // Or the table would put old parts beside the new ones.
  for (const old of variants(issue).filter((v) => replaced.includes(v.name))) {
    pushStop(issue, old, { replaced: true });
    console.log(`lab/${issue}/${old.name} makes way: the same variant is pushed with other starts`);
  }
  let started = 0;
  for (const group of groups) {
    for (const part of parts) {
      // `allStarts` tells the table which parts there must be.
      const own = part ? { ...lab, starts: part, allStarts: parts.flat(), alone } : lab;
      const { minutes, as } = estimate({ ...own, alone, pack: group });
      const made = group.length > 1 ? pushPack({ issue, part, items: group.map((item) => ({ ...item, lab: own })) }) : pushVariant({ issue, ...group[0], part, lab: own });
      started += made ? 2 : 1;
      console.log(`up to ${minutes} minutes for each map job${as ? '' : ', counted as the slowest setting: this one was never timed'}`);
    }
  }
  const { maps } = settings(lab);
  if (parts[0]) console.log(`the starts don't fit into one job: one branch each for ${parts.map((part) => part.join(' and ')).join(', ')}. The table shows them as one, under the plain name`);
  console.log(`started ${started * maps.length} map jobs, main's own included`);
  console.log(jobsLine());
}

/**
 * Which branches of the issue go when these are pushed: { replaced }, or { refuse } where a name is taken. A push to the
 * same branch starts it again. Another branch with the same variant could not be told apart in the table, so it goes if
 * one of the two is a part, and if it has no variant that isn't pushed again. A stopped part goes too: nobody can tell
 * from it that its starts are no longer asked for.
 * @param {string} issue @param {string[]} names @param {string[]} branches the new ones
 * @param {{ name: string, stopped?: boolean, replaced?: boolean }[]} there
 */
function planReplace(issue, names, branches, there) {
  const twice = there.filter((old) => !old.replaced && !branches.includes(old.name) && namesOf(old.name).some((own) => names.includes(own)));
  const split = branches.some(partOf);
  const gone = (old) => namesOf(old.name).every((own) => names.includes(own));
  const taken = twice.find((old) => !old.stopped && (!(split || partOf(old.name)) || !gone(old)));
  if (taken) return { refuse: `lab/${issue}/${taken.name} already has a variant ${namesOf(taken.name).find((own) => names.includes(own))}: take another name` };
  return { replaced: twice.filter((old) => gone(old) && (!old.stopped || partOf(old.name))).map((old) => old.name) };
}

// Main's own branch for variants that are played alone: its name, and whether this started its run.
function pushMain({ base, head, lab, ids }) {
  const main = mainBranch(base, lab, ids);
  const make = () => commit({ parent: base, from: head, files: SIM_PATHS, lab: { ...settings(lab), alone: true }, subject: `chore(lab): main for ${main}` });
  const says = ensureMain(main, make, settings(lab).maps);
  console.log(says);
  return { main, started: !says.startsWith('main is shared') };
}

// Pushes several commits as one branch. They are its parents, so the job's checkout has them all, and the tree is the first's.
// Returns whether that started a run of main's own.
function pushPack({ issue, items, part = null }) {
  const [first] = items;
  const branch = `lab/${issue}/${branchName(items.map((item) => item.name), part)}`;
  const shared = playsAlone(first.lab) ? pushMain(first) : null;
  const lab = { ...first.lab, ...(shared && { alone: true, main: shared.main }), pack: items.map(({ name, head }) => ({ name, commit: head })) };
  const sha = commit({ parent: first.head, others: items.map((item) => item.head), lab, subject: `chore(lab): ${branch}` });
  git('push', '--force', 'origin', `${sha}:refs/heads/${branch}`);
  console.log(`pushed ${items.map((item) => item.name).join(', ')} as ${branch}, ${items.length} variants in each map job. See them with: npm run lab -- ${issue} --wait`);
  return Boolean(shared?.started);
}

// Pushes a commit as a variant, and main's own branch where the variant is played alone. `texts` replace files of it.
// Returns whether that started a run of main's own.
function pushVariant({ issue, name, head, lab, texts, part = null }) {
  const branch = `lab/${issue}/${branchName([name], part)}`;
  let sha = head;
  let started = false;
  if (playsAlone(lab)) {
    const base = git('merge-base', 'origin/main', head);
    const { main, started: own } = pushMain({ base, head, lab, ids: SIM_PATHS.map((file) => git('ls-tree', head, '--', file)) });
    started = own;
    sha = commit({ parent: head, lab: { ...lab, alone: true, main }, texts, subject: `chore(lab): ${branch} alone` });
  }
  git('push', '--force', 'origin', `${sha}:refs/heads/${branch}`);
  console.log(`pushed ${git('rev-parse', '--short', head)} as ${branch}. See it with: npm run lab -- ${issue} --wait`);
  return started;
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
  return { head, lab, parts, named, code, print: packages.fingerprint(base, ids, { ...settings(lab), ...(lab.warmUp && { warmUp: lab.warmUp }) }, parts) };
}

function pushPackage({ issue, name }, { head, lab, parts, named, code, print }, { part, round }) {
  pushVariant({
    issue, name: packages.nameOf(name, part, round), head,
    // Alone also from one start: the runs of a package share one main.
    lab: { ...lab, ...(round === 2 && packages.ROUND2), alone: true, package: print, ...(named && { parts: named }) },
    texts: part ? { 'src/strategy.js': packages.strategyWithout(code, parts[part]) } : {},
  });
}

// The curves of a run's maps, each with main's: its own where the run played both sides, else that of main's branch, also
// where main's run did not finish.
const withMain = (own, theirs) => own.map((curve) => {
  const other = curve && !curve.main && mapOf(theirs, curve.map);
  const both = (key) => [...(curve?.[key] || []), ...((other && other[key]) || []).map((s) => ({ ...s, side: 'main' }))];
  const [stopped, drawn] = [both('stopped'), both('drawn')];
  return curve && { ...curve, ...((curve.single || (other && other.single)) && { single: true }), ...(drawn.length && { drawn }), main: curve.main || (other ? other.variant : undefined), ...(stopped.length && { stopped }) };
});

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
function pushStop(issue, row, extra = {}) {
  git('fetch', '--quiet', 'origin', row.ref);
  const sha = commit({ parent: row.sha, lab: { ...STOPPED, ...extra, ...(labFile(row.sha).package && { package: labFile(row.sha).package }) }, subject: `chore(lab): stop lab/${issue}/${row.name}` });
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
  if (opts.command === 'queue') {
    console.log(queueTable());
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
    const all = variants(opts.issue);
    const { stop, refuse } = planStop(opts.issue, opts.names, all.map((v) => v.name));
    if (!stop) throw new Error(refuse);
    for (const branch of stop) {
      const row = read(all.find((v) => v.name === branch));
      if (!UNDER_WAY(row.state)) {
        console.log(`lab/${opts.issue}/${branch} has nothing to stop: ${row.state}`);
        continue;
      }
      pushStop(opts.issue, row);
      console.log(`stopped lab/${opts.issue}/${branch}: GitHub cancels its run`);
    }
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

module.exports = { LIMIT, SIM_PATHS, TOTAL_MS, cannotPack, capacity, commit, estimate, partOf, planJobs, planReplace, packRows, packSide, parsePack, planStop, queueTable, simulators, spread, tooLong, WAIT_MS, countJobs, findJobs, packageStep, besideMain, join, joinParts, mainBranch, parseEnded, partRows, withoutUnfinished, noise, parseArgs, parseNotice, parseNumbers, parseRemote, parseRows, playsAlone, remoteTable, rowsTable, settings, status, table, waitState, withMain };
