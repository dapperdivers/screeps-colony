// A lab run without a result: what sim/compare.cjs says about it and how the table of tools/lab.cjs reads it (#358).
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { LAB_CURVE_TITLE, LAB_TITLE, main, run, runPool } = require('../sim/compare.cjs');
const { endedBy, endedText } = require('../sim/ending.cjs');
const { besideMain, join, joinParts, packRows, parseEnded, parseNumbers, parsePack, partRows, table, withMain, withoutUnfinished } = require('../tools/lab.cjs');

const HEAD = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: path.join(__dirname, '..'), encoding: 'utf8' }).trim();
const result = (controllerEnergy, extra = {}) => ({ ticks: 4000, rcl: 5, progress: 1, controllerEnergy, pass: true, creeps: 40, cpuMax: 15, actionsPerTick: 40, movesPerTick: 20, cpuMean: 12, bucketMin: 9000, lowBucketTicks: 0, remoteRaids: 3, closedTicks: 100, lateMinerTicks: 5, ...extra });
const textOf = (line) => line.slice(line.indexOf('::', 2) + 2).replace(/%0A/g, '\n').replace(/%25/g, '%');
// What run.cjs prints on its way: `rate` of energy per tick, up to that tick.
const progress = (tick, rate) => Array.from({ length: Math.floor(tick / 1000) }, (_, i) => `tick ${(i + 1) * 1000}: {}\nPROGRESS ${JSON.stringify({ tick: (i + 1) * 1000, energy: (i + 1) * 1000 * rate, built: 10 * i })}\n`).join('');
// The ways to end: by the clock, by a crash, by an exit without a result, and a colony that failed, which has a result.
const WAYS = {
  time: { status: 'ABORT_ERR', stdout: `${progress(2000, 2)}tick 2250: {}\n` },
  crash: { status: null, signal: 'SIGSEGV', stdout: progress(3000, 2) },
  exit: { status: 1, stdout: '' },
};
const TEXTS = { time: 'stopped: time', crash: 'crashed: SIGSEGV', exit: 'failed: exit 1' };

// Plays compare as the lab does. `how` gives a key of WAYS, or a result, by side, start and raid.
async function played(t, lab, how) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stopped-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const [out, labFile] = [path.join(dir, 'out.json'), path.join(dir, 'lab.json')];
  fs.writeFileSync(labFile, JSON.stringify(lab));
  const spawn = async (cmd, args) => {
    const at = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
    const file = path.basename(at('--json'), '.json');
    const raid = file.startsWith('raid-');
    const answer = raid ? result(70) : how({ side: file.split('-')[0], start: Number(at('--late') || 0) });
    if (typeof answer === 'string') return WAYS[answer];
    fs.writeFileSync(at('--json'), JSON.stringify(answer));
    return { status: 0, stdout: `${progress(4000, 1)}RESULT ${JSON.stringify(answer)}\n` };
  };
  const log = t.mock.method(console, 'log', () => {});
  const error = t.mock.method(console, 'error', () => {});
  const code = await main(['HEAD', '--map', '1', '--ticks', '4000', '--json', out], spawn, labFile, {});
  const notices = log.mock.calls.map((c) => c.arguments[0]).filter((l) => l.startsWith('::'));
  log.mock.restore();
  error.mock.restore();
  const of = (title) => notices.filter((l) => l.startsWith(`::notice title=${title}::`)).map(textOf)[0];
  return { code, json: fs.existsSync(out), numbers: of(LAB_TITLE), curve: of(LAB_CURVE_TITLE) && JSON.parse(of(LAB_CURVE_TITLE)), entries: parsePack(notices.map(textOf)) };
}

// The row that `npm run lab` makes of one map's job, with the Lab workflow's own notice. Without a file the map failed.
function rowOf(found, extra = {}) {
  const own = JSON.parse(found.numbers);
  const mean = (side) => (side ? side.scores.reduce((a, b) => a + b, 0) / side.scores.length : 0);
  const maps = found.json ? [{ map: 1, main: mean(own.main), variant: mean(own.variant), pass: own.pass !== false, raid: true, change: 0 }] : [];
  const lab = { ticks: 4000, failed: found.json ? [] : [1], maps, ...(maps.length && { main: maps[0].main, average: maps[0].variant, change: 0 }), healthy: found.json, better: false };
  const row = withoutUnfinished({ name: 'far', state: 'done', lab, numbers: [parseNumbers(found.numbers)], ended: [parseEnded(found.numbers)], curves: [found.curve || null], ...extra });
  // Alone, main comes from a branch of its own.
  return own.alone ? besideMain(row, { state: 'done', lab: { ...lab, failed: [], maps: [{ map: 1, variant: 4000, pass: true, raid: true }] }, numbers: [{ map: '1', alone: true, variant: { scores: own.starts ? [4000, 4000] : [4000] } }] }) : row;
}
const line = (text, name = 'far') => text.split('\n').find((l) => new RegExp(`^${name} +4,000`).test(l));

test('the clock, a crash and a colony that failed are three texts, for a pair, alone and several starts', async (t) => {
  for (const lab of [{}, { alone: true }, { alone: true, starts: [0, 3] }, { starts: [0, 3] }]) {
    const seen = new Set();
    for (const way of Object.keys(WAYS)) {
      const found = await played(t, lab, ({ side, start }) => (side === 'head' && start === (lab.starts ? 3 : 0) ? way : result(4000)));
      // No file and 2: the workflow then lists the map under `failed`.
      assert.deepEqual([found.code, found.json], [2, false]);
      const { ended, variant } = JSON.parse(found.numbers);
      assert.deepEqual([variant, ended.variant.kind, ended.variant.start], [null, way, lab.starts && 3]);
      const text = line(table([rowOf(found)]));
      assert.ok(text.includes(TEXTS[way]), text);
      assert.match(text, / NO +no /);
      seen.add(TEXTS[way]);
    }
    const failed = await played(t, lab, ({ side }) => result(4000, side === 'head' ? { pass: false } : {}));
    assert.equal(failed.json, true);
    const { pass, ended } = JSON.parse(failed.numbers);
    assert.deepEqual([pass, ended], [false, undefined]);
    const text = line(table([rowOf(failed)]));
    assert.match(text, /4,000 !/);
    assert.ok(![...seen].some((other) => text.includes(other)));
    assert.equal(seen.size, 3);
  }
});

test('the same in a pack, where the others keep their scores', async (t) => {
  for (const way of Object.keys(WAYS)) {
    for (const starts of [undefined, [0, 3]]) {
      const pack = ['a', 'b'].map((name) => ({ name, commit: HEAD }));
      const found = await played(t, { pack, ...(starts && { starts }) }, ({ side, start }) => (side === 'v1' && start === (starts ? 3 : 0) ? way : result(side === 'base' ? 4000 : 4400)));
      const rows = packRows({ name: 'a_b', pack: ['a', 'b'], state: 'done', ticks: 4000, maps: [1] }, [found.entries]);
      const text = table(rows);
      assert.match(line(text, 'a'), /4,400 .*\+10%/);
      assert.ok(text.includes(`b: did not finish on map 1 (${TEXTS[way]})`), text);
      if (way === 'time') assert.match(text, /^b, map 1(, start 3)?: stopped: time, last seen at tick 2,250, energy 4,000 at tick 2,000.*Not a score$/m);
    }
  }
});

test('a stopped run has its last tick and curve, apart from whole ones, and both sides at the last tick they share', async (t) => {
  const curve = { step: 1000, energy: [900, 1900, 3000, 4000], built: [1, 2, 3, 4] };
  const found = await played(t, { from: 'live' }, ({ side }) => (side === 'head' ? 'time' : result(4000, { curve })));
  assert.deepEqual(found.curve, { map: '1', step: 1000, main: { energy: curve.energy, built: curve.built }, single: true, stopped: [{ side: 'variant', kind: 'time', tick: 2250, step: 1000, energy: [2000, 4000], built: [0, 10] }] });
  const text = table([rowOf(found)]);
  assert.match(text, /^far, map 1: stopped: time, last seen at tick 2,250, energy 4,000 at tick 2,000; at tick 2,000, the last that both sides have, 4,000 \(main 1,900\)\. Not a score$/m);
  // Main stopped: what the variant has is not lost, and it is no score either.
  const other = await played(t, {}, ({ side }) => (side === 'base' ? 'time' : result(4000)));
  assert.deepEqual([other.code, other.json, other.curve.main], [2, false, undefined]);
  const theirs = table([rowOf(other)]);
  assert.match(line(theirs), /main stopped: time +- +- /);
  assert.match(theirs, /^far, map 1: main stopped: time, .*at tick 2,000, the last that both sides have, 2,000 \(main 4,000\)\. Not a score$/m);
});

test('a stopped run goes into no mean and is never better, whatever the workflow said about it', async (t) => {
  const found = await played(t, {}, ({ side }) => (side === 'head' ? 'time' : result(4000)));
  // As the workflow has it for a compare.cjs from before: 0 in the average.
  const maps = [{ map: 1, main: 4000, variant: 0, pass: false, raid: true, change: -100 }, { map: 2, main: 4000, variant: 5000, pass: true, raid: true, change: 25 }];
  const lab = { ticks: 4000, failed: [], maps, main: 4000, average: 2500, change: -37.5, healthy: false, better: true };
  for (const notice of [found.numbers, JSON.stringify({ map: '1', main: { scores: [4000] }, variant: null })]) {
    const row = withoutUnfinished({ name: 'far', lab, ended: [parseEnded(notice), null], numbers: [] });
    assert.deepEqual([row.lab.average, row.lab.main, row.lab.change, row.lab.better, row.lab.healthy, row.lab.failed], [5000, 4000, 25, false, false, [1]]);
    assert.ok(line(table([row])).includes(notice === found.numbers ? 'stopped: time' : 'did not finish (no reason recorded)'));
  }
});

test('a run that was not started, and one of several starts where another crashed', async (t) => {
  assert.equal(endedText(endedBy(WAYS.time)), 'stopped: time');
  assert.deepEqual(endedBy({ status: 0, stdout: 'tick 250: {}\n' }), { kind: 'exit', code: 0, tick: 250 });
  // SIGTERM can come from anywhere: only the abort is the clock.
  assert.equal(endedText(endedBy({ status: null, signal: 'SIGTERM' })), 'crashed: SIGTERM');
  const found = await played(t, { alone: true, starts: [0, 3, 7] }, ({ start }) => ({ 0: 'time', 3: 'crash', 7: result(4000) })[start]);
  assert.deepEqual(JSON.parse(found.numbers).ended, { variant: { kind: 'crash', signal: 'SIGSEGV', tick: 3000, start: 3 } });
  assert.deepEqual(found.curve.stopped.map((s) => [s.start, s.tick]), [[0, 2250], [3, 3000]]);
  // Each start with its own reason.
  const text = table([rowOf(found)]);
  assert.match(text, /^far, map 1, start 0: stopped: time, last seen at tick 2,250/m);
  assert.match(text, /^far, map 1, start 3: crashed: SIGSEGV, last seen at tick 3,000/m);
});

test('a real process that the clock ends hands over what it had printed', async (t) => {
  t.mock.method(console, 'error', () => {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stopped-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const script = path.join(dir, 'slow.cjs');
  fs.writeFileSync(script, `process.stdout.write(${JSON.stringify(progress(2000, 2))}); setInterval(() => {}, 1000);`);
  const jobs = Array.from({ length: 1 }, () => /** @type {any} */ ({ label: 'slow', srcDir: dir, jsonFile: path.join(dir, 'out.json') }));
  assert.deepEqual(await runPool(jobs, 100, (cmd, args, options) => run(cmd, [script], options), Date.now, Date.now(), 1500), [null]);
  assert.deepEqual(jobs[0].ended, { kind: 'time', tick: 2000 });
  assert.deepEqual(jobs[0].progress.map((p) => p.energy), [2000, 4000]);
});

test('a long stopped curve is thinned until it fits into its notice', async (t) => {
  WAYS.long = { status: 'ABORT_ERR', stdout: progress(99000, 31700.5) };
  t.after(() => delete WAYS.long);
  const found = await played(t, { from: 'live', alone: true, starts: [0, 3, 7] }, () => 'long');
  const [first] = found.curve.stopped;
  assert.ok(Buffer.byteLength(JSON.stringify(found.curve)) <= 3900 && first.step > 1000);
  assert.equal(first.energy[0], first.step * 31700.5);
});

// One part of a split run, as its own job tells it.
const part = (starts, scores, extra = {}) => ({
  name: 'far', part: starts, allStarts: [0, 3, 7], alone: true, main: `m${starts}`, state: 'done',
  lab: { ticks: 40000, failed: [], maps: [{ map: 1, main: 0, variant: Math.round(scores.reduce((a, b) => a + b, 0) / scores.length), pass: true, raid: true, change: 0 }], average: 1 },
  numbers: [{ map: '1', alone: true, ...(String(starts) !== '0' && { starts }), variant: { scores, cpuMax: 10 + starts[0], bucketMin: 9000 - starts[0], actionsPerTick: scores[0] / 100, spent: { creeps: starts[0] } } }],
  ended: [null], curves: [null], ...extra,
});

test('the parts of a split run are one row, as if one job had played all starts', () => {
  const [first, second] = [part([0], [1000]), part([3, 7], [1300, 1600])];
  const mains = { m0: part([0], [1000]), 'm3,7': part([3, 7], [1000, 1000]) };
  // In whatever order the branches come.
  const [row] = partRows([second, first], (branch) => mains[branch]);
  assert.deepEqual([row.lab.average, row.lab.main, row.lab.change, row.lab.healthy, row.lab.better], [1300, 1000, 30, true, true]);
  const { variant } = row.numbers[0];
  assert.deepEqual(variant, { scores: [1000, 1300, 1600], cpuMax: 13, bucketMin: 8997, actionsPerTick: 12, spent: { creeps: 2 } });
  const text = table([row]);
  assert.match(text, /^far +40,000 x3 +1,000 +1,300 +1,300 +\+30% +17\.32% +no +yes +yes/m);
  // A raid lost in one part is lost.
  const lost = structuredClone(second);
  lost.lab.maps[0].raid = false;
  assert.deepEqual(partRows([first, lost], (branch) => mains[branch])[0].lab.healthy, false);
  // The same arithmetic as one job with main.
  const whole = part([0, 3, 7], [1000, 1300, 1600]);
  const main3 = part([0, 3, 7], [1000, 1000, 1000]);
  assert.deepEqual(row.lab, join({ ...whole, lab: { ...whole.lab, average: 1300 } }, main3).lab);
});

test('a part that was stopped leaves its map without a score, and says which start', () => {
  const mains = { m0: part([0], [1000]), m3: part([3], [1000]), m7: part([7], [1000]) };
  const curve = { map: '1', step: 1000, single: true, stopped: [{ side: 'variant', start: 3, kind: 'time', tick: 31250, step: 1000, energy: [50, 70] }] };
  const open = part([3], [0], { lab: { ticks: 40000, failed: [1], maps: [] }, numbers: [null], ended: [{ map: 1, variant: { kind: 'time', tick: 31250, start: 3 } }], curves: [curve] });
  mains.m3.curves = [{ map: '1', step: 1000, variant: { energy: [40, 60, 80], built: [0, 0, 0] } }];
  const [row] = partRows([part([0], [1000]), open, part([7], [1600])], (branch) => mains[branch]);
  assert.deepEqual([row.lab.maps, row.lab.average, row.lab.better, row.lab.failed], [[], undefined, false, [1]]);
  const text = table([row]);
  assert.match(text, /^far +40,000 .*stopped: time \(start 3\)/m);
  assert.match(text, /^far, map 1, start 3: stopped: time, last seen at tick 31,250, energy 70 at tick 2,000; at tick 2,000, the last that both sides have, 70 \(main 60\)\. Not a score$/m);
  // A part of main's that was stopped leaves no change, and a part that still plays leaves the whole running.
  mains.m3 = { ...open, curves: [null] };
  const [alone] = partRows([0, 3, 7].map((s) => part([s], [1000])), (branch) => mains[branch]);
  assert.deepEqual([alone.lab.average, alone.lab.change, alone.why], [1000, undefined, 'failed on map 1 (stopped: time)']);
  assert.equal(joinParts([part([0], [1]), { part: [3], state: 'running' }]).state, 'running');
  assert.deepEqual(joinParts([part([0], [1]), { part: [3], state: 'cancelled' }]), { state: 'start 3 cancelled; start 7 not pushed' });
});

test('the curves of the parts are a mean over all starts, with main beside them', () => {
  const curve = (...energy) => [{ map: '1', step: 1000, variant: { energy, built: energy } }];
  const joined = joinParts([part([0], [1], { curves: curve(10, 40) }), part([3, 7], [1, 1], { curves: curve(40, 100) })]);
  assert.deepEqual(joined.curves[0].variant, { energy: [30, 80], built: [30, 80] });
  assert.deepEqual(withMain(joined.curves, joined.curves)[0].main, joined.curves[0].variant);
});
