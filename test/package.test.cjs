const test = require('node:test');
const assert = require('node:assert/strict');
const { packageStep, findJobs, parseArgs, settings } = require('../tools/lab.cjs');
const { HOLD_WAITING, kindOf, lastRates, levelsOf, measured, nameOf, packageTable, partsOf, payback, plan, strategyWithout } = require('../tools/package.cjs');

const CODE = (rows) => `const LEVELS = ${JSON.stringify(rows)};\nconst at = (level) => LEVELS[level];\nmodule.exports = { LEVELS, at };\n`;
const BASE = { 1: { extensions: 0 }, 5: { extensions: 10 }, 6: { extensions: 10 } };
const OWN = { 1: { extensions: 0, links: [], store: '' }, 5: { extensions: 20, links: ['hub'], store: 'storage' }, 6: { extensions: 10, links: [], store: 'storage' } };

test('a part takes back what the package changes, to the base or to the value it names, and nothing else', () => {
  assert.deepEqual(partsOf(BASE, OWN, { links: { links: [] }, extensions: { extensions: null }, storage: { store: 'container' } }), {
    links: { 5: { links: [] } },
    extensions: { 5: { extensions: 10 } },
    storage: { 5: { store: 'container' }, 6: { store: 'container' } },
  });
  // Without names: what both tables have.
  assert.deepEqual(partsOf(BASE, OWN), { extensions: { 5: { extensions: 10 } } });
  assert.throws(() => partsOf(BASE, OWN, { links: { links: null } }), /needs a value/);
  assert.throws(() => partsOf(BASE, OWN, { roads: { roads: false } }), /names roads/);
  assert.throws(() => partsOf(BASE, OWN, { 'Two Links': { links: [] } }), /lower-case/);
  assert.throws(() => partsOf(BASE, BASE), /no parts/);
  const without = levelsOf(strategyWithout(CODE(OWN), { 5: { links: [] } }));
  assert.deepEqual(without, { ...OWN, 5: { ...OWN[5], links: [] } });
});

test('package takes a name and --wait, and its own keys do not play main again', () => {
  assert.deepEqual(parseArgs(['7', 'package', 'base']), { issue: '7', command: 'package', name: 'base', wait: false });
  assert.equal(parseArgs(['7', 'package', 'base', '--wait']).wait, true);
  for (const bad of [['7', 'package'], ['7', 'package', 'a-minus-b'], ['7', 'package', 'a-long'], ['7', 'package', 'a', 'b']]) assert.throws(() => parseArgs(bad));
  assert.deepEqual(settings({ from: 'live', parts: { a: {} }, package: 'abc', alone: true, main: 'x' }), settings({ from: 'live' }));
  assert.deepEqual(['a', 'a-minus-links', 'a-long', 'a-minus-links-long', 'ab', 'b'].map((name) => kindOf('a', name)), [
    { round: 1, part: null }, { round: 1, part: 'links' }, { round: 2, part: null }, { round: 2, part: 'links' }, null, null,
  ]);
});

const curve = (rate, from = 0, built = 0) => ({ energy: Array.from({ length: 20 }, (_, i) => (i + 1) * 1000 * rate - from), built: Array.from({ length: 20 }, (_, i) => (i + 1) * 1000 * built) });

test('payback is the first tick from which it stays ahead, or projected from the last rates, or never', () => {
  const side = (c) => ({ step: 1000, ...c });
  const main = side(curve(40));
  assert.deepEqual(payback(main, side(curve(50, 100000))), { at: 10000 });
  assert.deepEqual(payback(main, main), { at: 0 });
  // 200,000 behind after 20,000 ticks, and 10 a tick faster.
  assert.deepEqual(payback(main, side(curve(50, 400000))), { projected: 40000 });
  assert.deepEqual(payback(main, side(curve(40, 100))), {});
  // Ahead for a while is not enough.
  const falls = side(curve(50));
  falls.energy[19] = 0;
  assert.equal(payback(main, falls).at, undefined);
  assert.deepEqual(lastRates(side(curve(40, 0, 3))), { energy: 40, built: 3, span: 10000 });
});

const row = (name, rate, { from = 0, built = 0, state = 'done', pass = true, stale = false } = {}) => ({
  name, state, stale,
  ...(state === 'done' && { lab: { ticks: 20000, maps: [{ map: 1, pass, raid: true }], failed: [] }, curves: [{ map: 1, step: 1000, main: curve(40), variant: curve(rate, from, built) }] }),
});
const PARTS = ['links', 'roads', 'storage'];
const next = (rows, extra = {}) => plan({ issue: '7', name: 'base', parts: PARTS, rows, waiting: 0, others: false, ...extra });
const running = (name) => row(name, 0, { state: 'running' });
const minus = (part) => ({ part, round: 1 });
const long = (part) => ({ part, round: 2 });

test('the whole goes first, then the runs without a part, which wait for others', () => {
  assert.deepEqual(next([]).push, [{ part: null, round: 1 }]);
  assert.deepEqual(next([running('base')]).push, PARTS.map(minus));
  for (const extra of [{ others: true }, { waiting: HOLD_WAITING }]) {
    const { push, notes, done } = next([running('base')], extra);
    assert.deepEqual([push, done], [[], false]);
    assert.match(notes.join(), /held back: minus-links/);
  }
  // Another session goes on with what is missing.
  assert.deepEqual(next([running('base'), running('base-minus-links')]).push, ['roads', 'storage'].map(minus));
});

test('the best two of round 1 go on by the rate at the end, and the whole too while it is still building', () => {
  const rest = [row('base-minus-links', 45, { from: 500000 }), row('base-minus-roads', 44), row('base-minus-storage', 41)];
  assert.deepEqual(next([row('base', 43), ...rest]).push, ['links', 'roads'].map(long));
  assert.deepEqual(next([row('base', 30, { built: 8 }), ...rest]).push, ['links', 'roads', null].map(long));
  assert.deepEqual(next([row('base', 43), ...rest.slice(1), running('base-minus-links')]).push, []);
  const chosen = [row('base', 43), ...rest, running('base-minus-links-long')];
  assert.deepEqual(next(chosen).push, [long('roads')]);
  assert.equal(next([...chosen.slice(0, 4), row('base-minus-links-long', 45), row('base-minus-roads-long', 44)]).done, true);
});

test('runs whose answer no longer matters are stopped, and no others', () => {
  assert.deepEqual(next([row('base', 0, { state: 'cancelled' }), running('base-minus-links'), row('base-minus-roads', 44)]), {
    push: [], stop: ['base-minus-links'], notes: next([row('base', 0, { state: 'cancelled' })]).notes, done: true,
  });
  // The whole was pushed again: what is left of the older code stops, and is pushed afresh.
  const again = next([running('base'), { ...running('base-minus-links'), stale: true }, row('base-minus-roads', 44, { stale: true })]);
  assert.deepEqual([again.stop, again.push], [['base-minus-links'], PARTS.map(minus)]);
  assert.deepEqual(next([row('base', 43), running('base-minus-links'), row('base-minus-roads', 44), row('base-minus-storage', 41), running('base-long')]).stop, ['base-minus-links']);
});

test('a whole that was cancelled or stopped is not pushed again, and the note names the way that does it', () => {
  for (const state of ['cancelled', 'stopped']) {
    const { push, notes } = next([row('base', 0, { state })]);
    assert.deepEqual(push, []);
    assert.match(notes.join(), /`npm run lab -- 7 push base`/);
  }
  assert.doesNotMatch(next([row('base', 43, { pass: false })]).notes.join(), /npm run lab/);
  // What `push base` leaves has no fingerprint, so it is an old run: stopped if under way, and the whole goes again.
  const pushed = next([{ ...running('base'), stale: true }]);
  assert.deepEqual([pushed.stop, pushed.push], [['base'], [{ part: null, round: 1 }]]);
});

test('the table says what each part is worth, in the total and at the end', () => {
  const rows = [row('base', 43, { from: 100000, built: 8 }), row('base-minus-links', 41), row('base-minus-roads', 45, { from: 40000 }), running('base-minus-storage')];
  const text = packageTable({ name: 'base', parts: PARTS, rows });
  const line = (start) => text.split('\n').find((l) => l.startsWith(start)).split(/ {2,}/);
  assert.deepEqual(line('base '), ['base', '760,000', '800,000', '-5.0%', '43.0', '40.0', '8.0', '33,333 (projected)', 'still building']);
  assert.deepEqual(line('without links'), ['without links', '820,000', '800,000', '+2.5%', '41.0', '40.0', '0.0', '0', '-60,000', '+2.00']);
  const paid = (options) => packageTable({ name: 'base', parts: [], rows: [row('base', 39, options)] });
  assert.match(paid({ built: 8 }), / not yet +still building/);
  assert.match(paid({}), / never/);
  assert.match(text, /base-minus-storage: running/);
  assert.equal(measured(running('base')), null);
});

test('a look at a package pushes and stops through GitHub, and counts whole variants of other issues only', (t) => {
  t.mock.method(console, 'log', () => {});
  const calls = [];
  const github = (rows, branches = []) => ({
    rows: () => rows,
    jobs: () => ({ waiting: branches.length, running: 3, branches }),
    push: (opts, source, run) => calls.push(`push ${nameOf(opts.name, run.part, run.round)}`),
    stop: (issue, r) => calls.push(`stop ${issue} ${r.name}`),
  });
  const look = (...args) => {
    calls.length = 0;
    return { ...packageStep({ issue: '7', name: 'base' }, { parts: { links: {}, roads: {} }, print: 'p' }, github(...args)), calls: [...calls] };
  };
  assert.deepEqual(look([]).calls, ['push base']);
  assert.deepEqual(look([running('base')], ['lab/7/x', 'lab/8/x-minus-y', 'lab/8/x-long', 'lab/main/1-2', 'rt/8-x']).calls, ['push base-minus-links', 'push base-minus-roads']);
  const held = look([running('base')], ['lab/8/x']);
  assert.deepEqual(held.calls, []);
  assert.match(held.says, /held back: minus-links, minus-roads/);
  assert.deepEqual(look([row('base', 0, { state: 'cancelled' }), running('base-minus-links')]).calls, ['stop 7 base-minus-links']);
  assert.match(look([]).says, /3 running, 0 waiting/);
});

test('the branches of runs that have a job waiting are found', () => {
  const answers = {
    queued: { workflow_runs: [{ id: 1, head_branch: 'lab/8/x' }] },
    in_progress: { workflow_runs: [{ id: 2, head_branch: 'main' }] },
    1: { jobs: [{ status: 'queued' }, { status: 'in_progress' }] },
    2: { jobs: [{ status: 'in_progress' }, { status: 'completed' }] },
  };
  const api = (url) => JSON.stringify(answers[(/status=(\w+)/.exec(url) || /runs\/(\d+)\//.exec(url))[1]]);
  assert.deepEqual(findJobs(api), { waiting: 1, running: 2, branches: ['lab/8/x'] });
});
