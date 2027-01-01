const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { duelResult, DEFAULT_MAPS, LAB_TITLE, MAX_PARALLEL, TICKS, controllerEnergy, parseArgs, runPool, verdict, main } = require('../sim/compare.cjs');
const { notice } = require('../tools/notice.cjs');

const result = (rcl, progress, extra = {}) => ({ rcl, progress, pass: true, creeps: 4, cpuMax: 5, actionsPerTick: 20.5, movesPerTick: 9, cpuMean: 4.5, bucketMin: 9000, lowBucketTicks: 0, remoteRaids: 1, closedTicks: 200, lateMinerTicks: 30, ...extra });

test('energy is the progress plus the cost of every level already reached', () => {
  assert.equal(controllerEnergy(result(0, 0)), 0);
  assert.equal(controllerEnergy(result(1, 50)), 50);
  assert.equal(controllerEnergy(result(2, 100)), 200 + 100);
  assert.equal(controllerEnergy(result(3, 0)), 200 + 45000);
});

test('raw progress resets at a level change, but the energy keeps growing', () => {
  const justBefore = controllerEnergy(result(2, 44000));
  const justAfter = controllerEnergy(result(3, 0));
  assert.ok(justAfter > justBefore);
});

test('comparing a result with itself shows no difference and passes', () => {
  const r = result(3, 1000);
  const v = verdict(r, { ...r });
  assert.equal(v.ok, true);
  assert.equal(v.drop, 0);
  assert.deepEqual(v.reasons, []);
});

test('a higher level with less progress is an improvement, not a drop', () => {
  const v = verdict(result(2, 100), result(3, 0));
  assert.equal(v.ok, true);
  assert.ok(v.drop < 0);
});

test('a level change that loses energy is a regression across the level boundary', () => {
  // base: level 3 with no progress = 45200; head: level 2 with 40000 progress = 40200, an 11% drop
  const v = verdict(result(3, 0), result(2, 40000));
  assert.equal(v.ok, false);
  assert.match(v.reasons.join(), /11\.1% lower/);
});

test('a drop of 5% or less passes', () => {
  const v = verdict(result(2, 10000), result(2, 9600)); // 10200 vs 9800 is about 3.9%
  assert.equal(v.ok, true);
});

test('a drop of more than 5% fails', () => {
  const v = verdict(result(2, 10000), result(2, 9000)); // 10200 vs 9200 is about 9.8%
  assert.equal(v.ok, false);
});

test('a head that fails the simulator fails the comparison', () => {
  const v = verdict(result(2, 100), result(2, 200, { pass: false }));
  assert.equal(v.ok, false);
  assert.deepEqual(v.reasons, ['the new code fails the simulator']);
});

// Stands in for sim/run.cjs: a run with a result writes it like run.cjs does, one without exits 1 like a crash.
function fakeSim(results, jsonFiles) {
  return (cmd, args) => {
    const jsonFile = args[args.indexOf('--json') + 1];
    jsonFiles.push(jsonFile);
    const next = results.shift();
    if (!next) return { status: 1, stdout: '' };
    fs.writeFileSync(jsonFile, JSON.stringify(next));
    return { status: 0, stdout: `RESULT ${JSON.stringify(next)}\n` };
  };
}

test('from a level, only the energy of the run counts, so a loss is not hidden by the levels below', () => {
  const from5 = (controllerPerTick) => result(5, 100, { level: 5, ticks: 5000, controllerPerTick });
  const v = verdict(from5(10), from5(8));
  assert.deepEqual([v.baseEnergy, v.headEnergy, v.ok], [50000, 40000, false]);
});

test('--level goes to every run, and bad values exit 2 before anything runs', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  const seen = [];
  const sim = fakeSim(Array.from({ length: 4 }, () => result(5, 0, { level: 5, ticks: 1500, controllerPerTick: 9 })), []);
  const code = await main(['HEAD', '--level', '5'], (cmd, args) => {
    seen.push(args[args.indexOf('--level') + 1]);
    return sim(cmd, args);
  });
  assert.equal(code, 0);
  assert.deepEqual(seen, ['5', '5', '5', '5']);
  for (const bad of [[], ['0'], ['1'], ['9'], ['5.5'], ['five']]) {
    assert.equal(await main(['HEAD', '--level', ...bad], () => assert.fail('the simulator ran')), 2);
  }
});

test('a working tree run that does not finish is a failed result: table, JSON, exit 1', async (t) => {
  const log = t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compare-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const out = path.join(dir, 'out.json');
  const jsonFiles = [];

  const code = await main(['HEAD', '--map', '7', '--json', out], fakeSim([result(2, 100, { ticks: 1500 }), null], jsonFiles));

  assert.equal(code, 1);
  assert.match(log.mock.calls.map((c) => c.arguments[0]).join('\n'), /simulator pass +true +false/);
  const { head, ok } = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(ok, false);
  assert.deepEqual(head, { ticks: 0, rcl: 0, progress: 0, creeps: 0, cpuMax: 0, actionsPerTick: 0, movesPerTick: 0, cpuMean: 0, bucketMin: 0, lowBucketTicks: 0, remoteRaids: 0, closedTicks: 0, lateMinerTicks: 0, pass: false });
  assert.equal(fs.existsSync(path.dirname(jsonFiles[0])), false);
});

// A run.cjs that answers each side's runs in turn: 'good', 'after' or 'before' (a crash after or before the result was
// written). A crash prints nothing, as sim/parent.cjs holds the RESULT line back in GitHub Actions. Each run takes `ms`.
async function crashes(t, plan, { ms = 0, signal = 'SIGSEGV' } = {}) {
  const log = t.mock.method(console, 'log', () => {});
  const error = t.mock.method(console, 'error', () => {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compare-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const out = path.join(dir, 'out.json');
  let time = 0;
  const calls = [];
  const spawn = async (cmd, args) => {
    const jsonFile = args[args.indexOf('--json') + 1];
    const side = path.basename(jsonFile).split('-')[0];
    const how = plan[side].shift();
    assert.ok(how, `one run too many of ${side}`);
    calls.push(`${side} ${fs.existsSync(jsonFile) ? 'with a file' : how}`);
    time += ms;
    const run = result(2, 100, { ticks: 1500 });
    if (how !== 'before') fs.writeFileSync(jsonFile, JSON.stringify(run));
    return how === 'good' ? { status: 0, stdout: `RESULT ${JSON.stringify(run)}\n` } : { status: null, signal, stdout: '' };
  };
  t.mock.method(os, 'availableParallelism', () => 1);
  let code;
  let thrown;
  try {
    code = await main(['HEAD', '--map', '7', '--json', out], spawn, path.join(dir, 'lab.json'), {}, undefined, () => time);
  } catch (err) {
    thrown = err.message;
  }
  const said = error.mock.calls.map((c) => c.arguments[0]);
  const table = log.mock.calls.map((c) => c.arguments[0]).join('\n');
  const scores = notice('Scores', [...said, table].join('\n'));
  log.mock.restore();
  error.mock.restore();
  return { code, thrown, calls, said: said.join('\n'), scores, json: fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : null };
}

test('a run that crashes after its result is played again, after all first runs, and the second counts', async (t) => {
  for (const side of ['base', 'head']) {
    const plan = { base: ['good'], head: ['good'] };
    plan[side] = ['after', 'good'];
    const out = await crashes(t, plan);
    assert.equal(out.code, 0, side);
    // The second run comes last, and without the first one's file.
    assert.deepEqual(out.calls, [side === 'base' ? 'base after' : 'base good', side === 'base' ? 'head good' : 'head after', `${side} good`]);
    assert.equal(out.json.headEnergy, 300);
    assert.match(out.scores, /played again, because it died from SIGSEGV after its result was written/);
    assert.match(out.scores, /played again, and it finished/);
  }
});

test('a run that crashes twice has failed, and there is no third run', async (t) => {
  const head = await crashes(t, { base: ['good'], head: ['after', 'after'] });
  assert.equal(head.code, 1);
  assert.equal(head.calls.length, 3);
  assert.match(head.scores, /played again, and it did not finish either/);
  assert.match(head.said, /the simulator did not finish \(died from SIGSEGV\)/);
  const base = await crashes(t, { base: ['after', 'after'], head: ['good'] });
  assert.match(base.thrown, /HEAD did not finish/);
  assert.equal(base.calls.length, 3);
  // A crash of the second run before its result is not mistaken for one after it.
  const early = await crashes(t, { base: ['good'], head: ['after', 'before'] });
  assert.equal(early.code, 1);
  assert.equal(early.calls.length, 3);
});

test('a crash before the result, or a signal from outside, is not played again', async (t) => {
  const before = await crashes(t, { base: ['good'], head: ['before'] });
  assert.deepEqual([before.code, before.calls.length], [1, 2]);
  assert.doesNotMatch(before.said, /played again/);
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGKILL']) {
    const out = await crashes(t, { base: ['good'], head: ['after'] }, { signal });
    assert.deepEqual([out.code, out.calls.length], [1, 2], signal);
  }
});

test('a second run starts only if it can be over 38 minutes after the start', async (t) => {
  const minutes = 60 * 1000;
  // Two first runs of 11.875 minutes: 23.75 have gone, and 1.2 times 11.875 more is 38.
  const fits = await crashes(t, { base: ['good'], head: ['after', 'good'] }, { ms: 11.875 * minutes });
  assert.deepEqual([fits.code, fits.calls.length], [0, 3]);
  const late = await crashes(t, { base: ['good'], head: ['after'] }, { ms: 11.9 * minutes });
  assert.deepEqual([late.code, late.calls.length], [1, 2]);
  assert.match(late.scores, /not played again: no time, 24 min have gone and it took 12 min/);
});

test('a ref run that does not finish throws (exit 2) and leaves no temp directory', async (t) => {
  t.mock.method(console, 'error', () => {});
  const jsonFiles = [];

  await assert.rejects(() => main(['HEAD', '--map', '7'], fakeSim([null, null], jsonFiles)), /HEAD did not finish/);

  assert.equal(jsonFiles.length, 2);
  assert.equal(fs.existsSync(path.dirname(jsonFiles[0])), false);
});

test('the defaults are origin/main, 1,500 ticks and no JSON file', () => {
  assert.deepEqual(parseArgs([]), { ref: 'origin/main', ticks: 1500, jsonOut: null });
  assert.equal(TICKS, 1500);
});

test('--ticks sets the length of both runs, before or after the ref and --json', () => {
  assert.deepEqual(parseArgs(['origin/main', '--ticks', '5000']), { ref: 'origin/main', ticks: 5000, jsonOut: null });
  assert.deepEqual(parseArgs(['--ticks', '5000', 'HEAD']), { ref: 'HEAD', ticks: 5000, jsonOut: null });
  assert.deepEqual(parseArgs(['--json', 'out.json', '--ticks', '200', 'abc123']), {
    ref: 'abc123',
    ticks: 200,
    jsonOut: 'out.json',
  });
  assert.deepEqual(parseArgs(['--ticks', '7', '--json', 'out.json']), { ref: 'origin/main', ticks: 7, jsonOut: 'out.json' });
});

test('--ticks rejects a missing, zero, negative, fractional, exponent or non-numeric value', () => {
  for (const bad of [['--ticks'], ['--ticks', '--json', 'x.json'], ['--ticks', '0'], ['--ticks', '-5'],
    ['--ticks', '1.5'], ['--ticks', '1e3'], ['--ticks', 'abc'], ['--ticks', ''], ['--ticks', '5000 ']]) {
    assert.throws(() => parseArgs(bad), /--ticks/, JSON.stringify(bad));
  }
});

test('an unknown option is an error, not a silent 1,500-tick run', () => {
  assert.throws(() => parseArgs(['--ticks=5000']), /unknown option: --ticks=5000/);
  assert.throws(() => parseArgs(['--tick', '5000']), /unknown option: --tick/);
});

test('--json needs a file name and only one git ref may be given', () => {
  assert.throws(() => parseArgs(['--json']), /--json needs a value/);
  assert.throws(() => parseArgs(['--json', '--ticks', '5']), /--json needs a value/);
  assert.throws(() => parseArgs(['HEAD', 'main']), /only one git ref/);
});

test('bad arguments exit 2 without running git or the simulator', async (t) => {
  const log = t.mock.method(console, 'error', () => {});
  const calls = [];
  const spawn = (...args) => {
    calls.push(args);
    return { status: 1, stdout: '' };
  };
  assert.equal(await main(['--ticks', '0'], spawn), 2);
  assert.equal(await main(['--ticks=5000'], spawn), 2);
  assert.equal(calls.length, 0);
  assert.match(log.mock.calls.map((c) => c.arguments[0]).join('\n'), /usage: npm run compare/);
});

test('--map gives both sides the same seed, and is not read as the ref', async (t) => {
  t.mock.method(console, 'log', () => {});
  const maps = [];
  const sim = fakeSim([result(2, 100, { ticks: 1500 }), result(2, 100, { ticks: 1500 })], []);

  const code = await main(['--map', '7', 'HEAD'], (cmd, args) => {
    maps.push(args[args.indexOf('--map') + 1]);
    return sim(cmd, args);
  });

  assert.equal(code, 0);
  assert.deepEqual(maps, ['7', '7']);
});

test('--map without a seed exits 2 and runs nothing', async (t) => {
  t.mock.method(console, 'error', () => {});
  assert.equal(await main(['HEAD', '--map'], () => assert.fail('the simulator ran')), 2);
});

test('without --map it plays the default room and map 1, and the JSON keeps the default room at the top with map 1 in map1', async (t) => {
  const log = t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compare-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const out = path.join(dir, 'out.json');
  const maps = [];
  const sim = fakeSim(
    [result(2, 100, { ticks: 1500 }), result(2, 100, { ticks: 1500 }), result(2, 10000), result(2, 10000)],
    [],
  );

  const code = await main(['HEAD', '--json', out], (cmd, args) => {
    maps.push(args.includes('--map') ? args[args.indexOf('--map') + 1] : null);
    return sim(cmd, args);
  });

  assert.equal(code, 0);
  assert.deepEqual(maps, [null, null, '1', '1']);
  const text = log.mock.calls.map((c) => c.arguments[0]).join('\n');
  assert.match(text, /each side ran for 1500 ticks on the default room/);
  assert.match(text, /each side ran for 1500 ticks on map 1/);
  assert.equal(log.mock.calls.at(-1).arguments[0], 'OK: no regression against the base on the default room and map 1');
  const json = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(json.map, undefined);
  assert.equal(json.ok, true);
  assert.equal(json.map1.map, '1');
  assert.equal(json.map1.ok, true);
  assert.equal(json.map1.ticks, 1500);
});

test('a drop of more than 5% on map 1 alone gives exit 1, and the last line names map 1', async (t) => {
  const log = t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compare-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const out = path.join(dir, 'out.json');
  const sim = fakeSim(
    [result(2, 100, { ticks: 1500 }), result(2, 100, { ticks: 1500 }), result(2, 10000), result(2, 9000)],
    [],
  );

  const code = await main(['HEAD', '--json', out], sim);

  assert.equal(code, 1);
  assert.match(log.mock.calls.at(-1).arguments[0], /^FAIL: map 1: total controller energy is 9\.8% lower/);
  const json = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(json.ok, true);
  assert.equal(json.map1.ok, false);
});

test('a map 1 base that does not finish gives exit 2, even when a head run also failed', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  const sim = fakeSim([result(2, 100, { ticks: 1500 }), null, null, result(2, 100, { pass: false })], []);

  await assert.rejects(() => main(['HEAD'], sim), /HEAD did not finish \(map 1\)/);
});

test('DEFAULT_MAPS is the default room and map 1', () => {
  assert.deepEqual(DEFAULT_MAPS, [null, '1']);
});

test('runs at most min(4, cores) at once', async (t) => {
  t.mock.method(console, 'error', () => {});
  const jobs = Array.from({ length: 8 }, (_, i) => ({
    label: `job ${i}`,
    srcDir: 'src',
    jsonFile: path.join(os.tmpdir(), `compare-missing-${i}.json`),
    map: null,
  }));
  const peakWith = async (cores) => {
    t.mock.method(os, 'availableParallelism', () => cores);
    let active = 0;
    let peak = 0;
    const spawn = async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setImmediate(resolve));
      active--;
      return { status: 1, stdout: '' };
    };
    const results = await runPool(jobs, 100, spawn);
    assert.equal(results.length, jobs.length);
    assert.ok(results.every((r) => r === null));
    return peak;
  };

  assert.equal(await peakWith(2), 2);
  assert.equal(await peakWith(16), MAX_PARALLEL);
});

test('lab.json sets the level and the wide map, and the command line wins', () => {
  const lab = JSON.stringify({ ticks: 5000, maps: [1], level: 5, wide: true });
  // `ticks` and `maps` belong to the Lab workflow, which passes them on the command line.
  assert.deepEqual(parseArgs([], lab), { ref: 'origin/main', ticks: 1500, jsonOut: null, level: 5, wide: true });
  const won = parseArgs(['--level', '7', '--no-wide'], lab);
  assert.deepEqual([won.level, won.wide], [7, false]);
  assert.equal(parseArgs(['--wide'], '{"wide":false}').wide, true);
  assert.deepEqual(parseArgs([], '{}'), parseArgs([]));
});

test('a bad lab.json exits 2 and runs nothing, even when the command line sets the same option', async (t) => {
  const error = t.mock.method(console, 'error', () => {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compare-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'lab.json');
  const bad = ['{', '[]', 'null', '{"level":1}', '{"level":9}', '{"level":5.5}', '{"level":"5"}', '{"level":null}', '{"wide":1}', '{"wide":"true"}'];
  for (const text of bad) {
    fs.writeFileSync(file, text);
    assert.equal(await main(['HEAD', '--level', '5', '--wide'], () => assert.fail('the simulator ran'), file), 2, text);
    assert.match(error.mock.calls.at(-1).arguments[0], /lab\.json/, text);
  }
});

test('what lab.json asks for reaches the runs, but the default room is never wide', async (t) => {
  const log = t.mock.method(console, 'log', () => {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compare-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'lab.json');
  fs.writeFileSync(file, '{"level":5,"wide":true}');
  const seen = [];
  const from5 = () => result(5, 0, { level: 5, ticks: 1500, controllerPerTick: 9 });
  const sim = fakeSim([from5(), from5(), from5(), from5()], []);
  const code = await main(['HEAD'], (cmd, args) => {
    seen.push([args.includes('--map'), args.includes('--wide'), args[args.indexOf('--level') + 1]]);
    return sim(cmd, args);
  }, file);
  assert.equal(code, 0);
  assert.deepEqual(seen, [[false, false, '5'], [false, false, '5'], [true, true, '5'], [true, true, '5']]);
  const text = log.mock.calls.map((c) => c.arguments[0]).join('\n');
  assert.match(text, /on the default room, from level 5\n/);
  assert.match(text, /on map 1, wide, from level 5\n/);
});

// The table and the lab's notice, printed by a comparison of two results.
async function printed(t, argv, results) {
  const log = t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  await main(argv, fakeSim(results, []));
  const lines = log.mock.calls.map((c) => c.arguments[0]).join('\n').split('\n');
  log.mock.restore();
  return lines;
}

test('the CPU and raid numbers have rows, and the Scores notice keeps them', async (t) => {
  const lines = await printed(t, ['HEAD', '--map', '1'], [result(2, 100), result(2, 100, { actionsPerTick: 21, bucketMin: 8000, lowBucketTicks: 1200 })]);
  const scores = notice('Scores', lines.join('\n'));
  for (const name of [/^mean CPU +4\.5 +4\.5 +0\.00$/, /^actions per tick +20\.5 +21 +0\.500$/, /^moves per tick +9 +9 +0\.000$/, /^lowest bucket +9,000 +8,000 +-1,000$/, /^low bucket ticks +0 +1,200 +1,200$/, /^neighbor raids +1 +1 +0$/, /^neighbor ticks closed +200 +200 +0$/]) {
    const line = lines.find((l) => name.test(l));
    assert.ok(line, String(name));
    assert.ok(scores.includes(line), line);
  }
});

test('one map prints a notice for the lab, several maps print none', async (t) => {
  const numbers = { actionsPerTick: 20.5, movesPerTick: 9, cpuMean: 4.5, cpuMax: 5, bucketMin: 9000, lowBucketTicks: 0, remoteRaids: 1, closedTicks: 200, lateMinerTicks: 30 };
  const notices = (lines) => lines.filter((l) => l.startsWith('::')).map((l) => l.split(`::notice title=${LAB_TITLE}::`));
  const one = notices(await printed(t, ['HEAD', '--map', '1'], [result(2, 100), result(2, 100)]));
  assert.equal(one.length, 1);
  // One start has its score too: the lab's table may join this notice with another.
  const side = { ...numbers, scores: [300] };
  assert.deepEqual(JSON.parse(one[0][1]), { map: '1', main: side, variant: side });
  // A side that did not finish has no numbers. Zeros would look like a colony that costs nothing.
  const crashed = notices(await printed(t, ['HEAD', '--map', '1'], [result(2, 100), null]));
  assert.equal(JSON.parse(crashed[0][1]).variant, null);
  assert.deepEqual(notices(await printed(t, ['HEAD'], [1, 2, 3, 4].map(() => result(2, 100)))), []);
});

test('alone plays only the working tree and its raid, says so in the notice, and never leaves out the base energy', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alone-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const out = path.join(dir, 'out.json');
  for (const [head, code, energy] of [[result(2, 100), 0, 300], [null, 2, 0]]) {
    const found = await asked(t, ['HEAD', '--map', '1', '--json', out], [head, result(2, 100)], '{"alone":true}');
    assert.equal(found.code, code);
    // The variant and its raid, nothing of main.
    assert.equal(found.runs.length, 2);
    assert.equal(found.notice.alone, true);
    assert.equal('main' in found.notice, false);
    assert.equal(found.notice.variant && found.notice.variant.scores[0], head ? energy : null);
    // Without a result there is no file, or the workflow would take the 0 for a score.
    const json = fs.existsSync(out) && JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.deepEqual(json && [json.baseEnergy, json.headEnergy, json.head.pass], head && [0, energy, true] || false);
    assert.deepEqual(found.notice.ended, head ? undefined : { variant: { kind: 'exit', code: 1, tick: 0 } });
    fs.rmSync(out, { force: true });
  }
  assert.throws(() => parseArgs([], '{"alone":true}'), /alone.*--map/);
  assert.throws(() => parseArgs(['--map', '1'], '{"alone":true,"scenario":"duel","bot":"tooangel"}'), /duel/);
  assert.throws(() => parseArgs(['--map', '1'], '{"alone":1}'), /true or false/);
});

test('the notice has the decay, and what the run added to the storage', async (t) => {
  const kept = (storage, decayPerTick) => result(4, 100, { level: 4, controllerPerTick: 1, storage, storageStart: 50000, decayPerTick });
  const lines = await printed(t, ['HEAD', '--map', '1'], [kept(50000, 6.1), kept(47500, 4.2)]);
  const { main, variant } = JSON.parse(lines.find((l) => l.startsWith('::')).split(`::notice title=${LAB_TITLE}::`)[1]);
  assert.deepEqual([main.storageGain, main.decayPerTick], [0, 6.1]);
  assert.deepEqual([variant.storageGain, variant.decayPerTick], [-2500, 4.2]);
});

test('the notice has the energy of the last 20,000 ticks of a longer run, and the buildings', async (t) => {
  const long = (energy, ticks = 40000) => result(4, 100, { ticks, controllerEnergy: energy, energyAt: [1000, 3000, 6000, energy], buildings: { spawn: 1, link: 2 } });
  const lines = await printed(t, ['HEAD', '--map', '1'], [long(10000), long(12000, 20000)]);
  const { main, variant } = JSON.parse(lines.find((l) => l.startsWith('::')).split(`::notice title=${LAB_TITLE}::`)[1]);
  assert.deepEqual([main.lastEnergy, main.buildings], [7000, { spawn: 1, link: 2 }]);
  assert.equal(variant.lastEnergy, undefined);
});

test('the energy of a run with two rooms counts both, and one room gives the same total as level and progress', () => {
  // Two rooms: the home room's level and progress say less than all the energy.
  assert.equal(controllerEnergy(result(3, 0, { controllerEnergy: 90000, rooms: 2 })), 90000);
  assert.equal(controllerEnergy(result(3, 1000)), 46200);
  assert.equal(controllerEnergy(result(3, 1000, { controllerEnergy: 46200 })), 46200);
  const v = verdict(result(3, 1000, { controllerEnergy: 46200 }), result(3, 0, { controllerEnergy: 60000, rooms: 2 }));
  assert.deepEqual([v.ok, v.headEnergy], [true, 60000]);
});

// What the simulator was asked to run, and what was printed.
async function asked(t, argv, results, lab, env = {}) {
  const log = t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compare-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'lab.json');
  if (lab !== null) fs.writeFileSync(file, lab);
  const runs = [];
  const sim = fakeSim(results, []);
  const code = await main(argv, (cmd, args) => {
    const jsonAt = args.indexOf('--json');
    const rest = args.slice(1).filter((_, i) => i + 1 !== jsonAt && i + 1 !== jsonAt + 1);
    runs.push(rest.filter((a, i) => a !== '--src' && rest[i - 1] !== '--src').join(' '));
    return sim(cmd, args);
  }, file, env);
  const text = log.mock.calls.map((c) => c.arguments[0]).join('\n');
  log.mock.restore();
  const found = text.split('\n').find((l) => l.startsWith('::'));
  return { code, runs, text, notice: found && JSON.parse(found.split(`::notice title=${LAB_TITLE}::`)[1]) };
}

const energy = (n, extra = {}) => result(3, 0, { controllerEnergy: n, ...extra });

test('on a lab branch or with a lab.json, one map also plays the raid for both sides, only as a number', async (t) => {
  for (const [lab, env] of [['{}', {}], [null, { GITHUB_REF_NAME: 'lab/90/a' }]]) {
    // The head's raid is far worse and fails: the verdict and the exit code stay.
    const out = await asked(t, ['HEAD', '--map', '2', '--ticks', '20000'], [energy(100), energy(100), energy(9000), energy(10, { pass: false })], lab, env);
    assert.equal(out.code, 0);
    assert.deepEqual(out.runs.slice(2), ['2000 --map 2 --scenario raid', '2000 --map 2 --scenario raid']);
    assert.deepEqual([out.notice.main.raidEnergy, out.notice.variant.raidEnergy], [9000, 10]);
  }
  const crashed = await asked(t, ['HEAD', '--map', '2'], [energy(100), energy(100), energy(9000), null], '{}');
  assert.equal(crashed.code, 0);
  assert.deepEqual([crashed.notice.main.raidEnergy, 'raidEnergy' in crashed.notice.variant], [9000, false]);
});

test('Compare and Deploy play no raid', async (t) => {
  const two = () => [energy(100), energy(100)];
  assert.equal((await asked(t, ['HEAD', '--map', '2'], two(), null, { GITHUB_REF_NAME: '93/merge' })).runs.length, 2);
  assert.equal((await asked(t, ['HEAD'], [...two(), ...two()], '{}')).runs.length, 4);
});

test('"gcl" in lab.json and --gcl reach both sides, and the command line wins', async (t) => {
  const out = await asked(t, ['HEAD', '--map', '1'], [1, 2, 3, 4].map(() => energy(100, { rooms: 2 })), '{"gcl":3,"level":4,"wide":true}');
  assert.deepEqual(out.runs.slice(0, 2), ['1500 --map 1 --wide --level 4 --gcl 3', '1500 --map 1 --wide --level 4 --gcl 3']);
  // The raid ignores all three.
  assert.deepEqual(out.runs.slice(2), ['2000 --map 1 --scenario raid', '2000 --map 1 --scenario raid']);
  assert.match(out.text, /from level 4, with gcl 3\n/);
  assert.match(out.text, /^rooms owned +2 +2 +0$/m);
  assert.equal(parseArgs(['--gcl', '5'], '{"gcl":3}').gcl, 5);
  assert.equal(parseArgs(['--gcl', '8']).gcl, 8);
});

test('a bad --gcl or "gcl" exits 2 with the usage line and runs nothing', async (t) => {
  const error = t.mock.method(console, 'error', () => {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compare-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'lab.json');
  const none = () => assert.fail('the simulator ran');
  for (const bad of ['1', '9', '2.5', 'abc']) {
    assert.equal(await main(['HEAD', '--gcl', bad], none, file), 2, bad);
    assert.match(error.mock.calls.at(-1).arguments[0], /--gcl needs.*\nusage: /, bad);
  }
  for (const bad of ['1', '9', '2.5', '"abc"', '"2"', 'null']) {
    fs.writeFileSync(file, `{"gcl":${bad}}`);
    assert.equal(await main(['HEAD'], none, file), 2, bad);
    assert.match(error.mock.calls.at(-1).arguments[0], /gcl in lab\.json.*\nusage: /, bad);
  }
});

test('"scenario": "siege" plays the siege for both sides and no raid, and the notice says how main did', async (t) => {
  const out = await asked(t, ['HEAD', '--map', '1', '--ticks', '10000'], [energy(100, { pass: false }), energy(100, { pass: false })], '{"scenario":"siege","wide":true}');
  assert.deepEqual(out.runs, ['10000 --map 1 --wide --scenario siege', '10000 --map 1 --wide --scenario siege']);
  assert.equal(out.code, 1);
  assert.deepEqual([out.notice.scenario, out.notice.main.pass], ['siege', false]);
});

test('a siege that is too short, has a level or gcl, or another scenario exits 2 and runs nothing', async (t) => {
  const error = t.mock.method(console, 'error', () => {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compare-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'lab.json');
  const cases = [
    ['{"scenario":"siege"}', '9999'],
    ['{"scenario":"siege","level":4}', '10000'],
    ['{"scenario":"siege","gcl":2}', '10000'],
    ['{"scenario":"raid"}', '10000'],
    ['{"scenario":null}', '10000'],
  ];
  for (const [text, ticks] of cases) {
    fs.writeFileSync(file, text);
    assert.equal(await main(['HEAD', '--ticks', ticks], () => assert.fail('the simulator ran'), file), 2, text);
    assert.match(error.mock.calls.at(-1).arguments[0], /siege/, text);
  }
});

test('--poor and "poor" in lab.json need a map, and go with neither wide nor the siege', () => {
  assert.equal(parseArgs(['--map', '1', '--poor']).poor, true);
  assert.equal(parseArgs(['--map', '1'], '{"poor":true}').poor, true);
  assert.throws(() => parseArgs(['--poor']), /--poor needs --map/);
  assert.throws(() => parseArgs([], '{"poor":true}'), /--poor needs --map/);
  assert.throws(() => parseArgs(['--map', '1', '--poor', '--wide']), /cannot be combined with wide/);
  assert.throws(() => parseArgs(['--map', '1', '--ticks', '10000'], '{"poor":true,"scenario":"siege"}'), /cannot be combined with the siege/);
  assert.throws(() => parseArgs(['--map', '1'], '{"poor":1}'), /poor in lab\.json/);
});

test('--split and "split" in lab.json need the poor map', () => {
  assert.equal(parseArgs(['--map', '1', '--poor', '--split']).split, true);
  assert.equal(parseArgs(['--map', '1'], '{"poor":true,"split":true}').split, true);
  assert.throws(() => parseArgs(['--map', '1', '--split']), /--split needs --poor/);
  assert.throws(() => parseArgs(['--map', '1'], '{"split":1}'), /split in lab\.json/);
});

test('--lapse and "lapse" in lab.json need the poor map, and go without reserved', () => {
  assert.equal(parseArgs(['--map', '1', '--poor', '--lapse']).lapse, true);
  assert.equal(parseArgs(['--map', '1'], '{"poor":true,"lapse":true}').lapse, true);
  assert.throws(() => parseArgs(['--map', '1', '--lapse']), /--lapse needs --poor/);
  assert.throws(() => parseArgs(['--map', '1', '--poor', '--reserved', '--lapse']), /cannot be combined with --reserved/);
  assert.throws(() => parseArgs(['--map', '1'], '{"lapse":1}'), /lapse in lab\.json/);
});

test('--reserved and "reserved" in lab.json need the poor map', () => {
  assert.equal(parseArgs(['--map', '1', '--poor', '--reserved']).reserved, true);
  assert.equal(parseArgs(['--map', '1'], '{"poor":true,"reserved":true}').reserved, true);
  assert.throws(() => parseArgs(['--map', '1', '--reserved']), /--reserved needs --poor/);
  assert.throws(() => parseArgs(['--map', '1'], '{"reserved":1}'), /reserved in lab\.json/);
});

test('--contest and "contest" in lab.json take a tick, need a map, and go without reserved and lapse', () => {
  assert.equal(parseArgs(['--map', '1', '--poor', '--contest', '6700']).contest, 6700);
  assert.equal(parseArgs(['--map', '1'], '{"poor":true,"contest":7500}').contest, 7500);
  assert.equal(parseArgs(['--map', '1', '--contest', '6700']).contest, 6700);
  assert.equal(parseArgs(['--map', '1'], '{"contest":1000,"level":3}').contest, 1000);
  assert.throws(() => parseArgs(['--contest', '6700']), /--contest needs --map/);
  assert.throws(() => parseArgs(['--map', '1', '--ticks', '10000'], '{"contest":5,"scenario":"siege"}'), /cannot be combined with contest/);
  assert.throws(() => parseArgs(['--map', '1', '--poor', '--contest', '0']), /--contest must be a tick/);
  assert.throws(() => parseArgs(['--map', '1', '--poor', '--lapse', '--contest', '1']), /cannot be combined/);
  assert.throws(() => parseArgs(['--map', '1', '--poor', '--reserved', '--contest', '1']), /cannot be combined/);
  assert.throws(() => parseArgs(['--map', '1'], '{"contest":true}'), /contest in lab\.json/);
});

test('--stock and "stock" in lab.json take a compound for upgraders, from level 6 on', async (t) => {
  assert.equal(parseArgs(['--map', '1', '--level', '6', '--stock', 'GH']).stock, 'GH');
  assert.equal(parseArgs(['--map', '1'], '{"level":7,"stock":"XGH2O"}').stock, 'XGH2O');
  assert.equal(parseArgs(['--level', '6'], '{"stock":"GH2O"}').stock, 'GH2O');
  assert.throws(() => parseArgs(['--map', '1', '--level', '5', '--stock', 'GH']), /--stock needs a level from 6/);
  assert.throws(() => parseArgs(['--map', '1'], '{"stock":"GH"}'), /--stock needs a level from 6/);
  assert.throws(() => parseArgs(['--level', '6', '--stock', 'KH']), /--stock must be one of GH, GH2O, XGH2O/);
  assert.throws(() => parseArgs(['--level', '6', '--stock']), /--stock needs a value/);
  assert.throws(() => parseArgs(['--map', '1'], '{"level":6,"stock":true}'), /stock in lab\.json must be one of/);
  const lines = await printed(t, ['HEAD', '--map', '1', '--level', '6', '--stock', 'GH'], [result(6, 100), result(6, 100)]);
  assert.ok(lines.some((l) => l.includes('from level 6, with GH in the terminal')));
});

test('--cores and "cores" in lab.json take a tick, need a map, and go without a scenario', async (t) => {
  assert.equal(parseArgs(['--map', '1', '--level', '4', '--cores', '500']).cores, 500);
  assert.equal(parseArgs(['--map', '1'], '{"level":4,"cores":500}').cores, 500);
  assert.throws(() => parseArgs(['--cores', '500']), /--cores needs --map/);
  assert.throws(() => parseArgs(['--map', '1', '--cores', '0']), /--cores must be a tick/);
  assert.throws(() => parseArgs(['--map', '1'], '{"cores":true}'), /cores in lab\.json/);
  assert.throws(() => parseArgs(['--map', '1', '--ticks', '10000'], '{"cores":500,"scenario":"siege"}'), /cannot be combined with cores/);
  const lines = await printed(t, ['HEAD', '--map', '1', '--cores', '500'], [result(2, 100, { coresKilled: 0, coreTicks: 900 }), result(2, 100, { coresKilled: 4, coreTicks: 300 })]);
  const { main, variant } = JSON.parse(lines.find((l) => l.startsWith('::')).split(`::notice title=${LAB_TITLE}::`)[1]);
  assert.deepEqual([main.coresKilled, main.coreTicks, variant.coresKilled, variant.coreTicks], [0, 900, 4, 300]);
  assert.ok(lines.some((l) => /^neighbor ticks held by invaders\s+900\s+300/.test(l)));
});

test('--raiders and "raiders" in lab.json take a tick, need a map, and go without a scenario and cores', async (t) => {
  assert.equal(parseArgs(['--map', '1', '--level', '4', '--raiders', '1000']).raiders, 1000);
  assert.equal(parseArgs(['--map', '1'], '{"level":4,"raiders":1000}').raiders, 1000);
  assert.throws(() => parseArgs(['--raiders', '500']), /--raiders needs --map/);
  assert.throws(() => parseArgs(['--map', '1', '--raiders', '0']), /--raiders must be a tick/);
  assert.throws(() => parseArgs(['--map', '1'], '{"raiders":true}'), /raiders in lab\.json/);
  assert.throws(() => parseArgs(['--map', '1', '--ticks', '10000'], '{"raiders":500,"scenario":"siege"}'), /cannot be combined with raiders/);
  assert.throws(() => parseArgs(['--map', '1', '--cores', '5', '--raiders', '5']), /cannot be combined with --cores/);
  const came = (killed) => ({ raiders: 500, raidersCame: 7, raidersKilled: killed });
  const lines = await printed(t, ['HEAD', '--map', '1', '--raiders', '500'], [result(2, 100, came(0)), result(2, 100, came(3))]);
  const { main, variant } = JSON.parse(lines.find((l) => l.startsWith('::')).split(`::notice title=${LAB_TITLE}::`)[1]);
  assert.deepEqual([main.raidersCame, main.raidersKilled, variant.raidersKilled], [7, 0, 3]);
  assert.ok(lines.some((l) => /^neighbor raiders killed\s+0\s+3/.test(l)));
  // On a lab branch they are a notice too.
  const arrival = 'raider came: head on map 1: tick 500, room W0N1';
  assert.match(notice('Scores', arrival), /raider came: head on map 1/);
});

test('--invaders and "invaders" in lab.json name the game\'s bodies, and need --raiders', () => {
  assert.equal(parseArgs(['--map', '1', '--raiders', '200', '--invaders', 'pairs']).invaders, 'pairs');
  assert.equal(parseArgs(['--map', '1'], '{"raiders":200,"invaders":"smallMelee,smallRanged+"}').invaders, 'smallMelee,smallRanged+');
  assert.throws(() => parseArgs(['--map', '1', '--invaders', 'pairs']), /--invaders needs --raiders/);
  assert.throws(() => parseArgs(['--map', '1', '--raiders', '200', '--invaders', 'smallMele']), /--invaders needs "pairs" or names/);
  assert.throws(() => parseArgs(['--map', '1'], '{"raiders":200,"invaders":true}'), /--invaders needs/);
});

test('--invaders reaches the simulator runs of both sides', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  const started = [];
  const sim = fakeSim([result(2, 100), result(2, 100)], []);
  await main(['HEAD', '--map', '1', '--raiders', '200', '--invaders', 'pairs'], (cmd, args) => {
    started.push(args[args.indexOf('--invaders') + 1]);
    return sim(cmd, args);
  });
  assert.deepEqual(started, ['pairs', 'pairs']);
});

test('one side of a duel keeps the raiders that no body beats', () => {
  const closedRaiders = [['shooter 900/30/24', 5]];
  assert.deepEqual(duelResult({ ticks: 10, closedWhy: {}, closedRaiders, sides: [{ energy: 1, spawns: 1 }] }).closedRaiders, closedRaiders);
});

test('the lab notice of a contest map says when the rival got the room', async (t) => {
  const lines = await printed(t, ['HEAD', '--map', '1', '--poor', '--contest', '6700'], [result(2, 100, { rivalFrom: 6700 }), result(2, 100, { rivalFrom: null })]);
  const { main, variant } = JSON.parse(lines.find((l) => l.startsWith('::')).split(`::notice title=${LAB_TITLE}::`)[1]);
  assert.deepEqual([main.rivalFrom, variant.rivalFrom], [6700, null]);
});

test('how the rooms were held is summed over them, printed and put into the lab notice, and left out where a run did not say', async (t) => {
  const lines = await printed(t, ['HEAD', '--map', '1', '--contest', '1000'], [result(2, 100, { held: { A: [10, 5, 1], B: [20, 0, 0] } }), result(2, 100, { held: { A: [15, 0, 0], B: [20, 0, 0] } })]);
  const { main, variant } = JSON.parse(lines.find((l) => l.startsWith('::')).split(`::notice title=${LAB_TITLE}::`)[1]);
  assert.deepEqual([main.heldOurs, main.heldOthers, main.roomsLost, variant.heldOurs, variant.roomsLost], [30, 5, 1, 35, 0]);
  assert.ok(lines.some((l) => /^neighbor rooms lost\s+1\s+0\s+-1$/.test(l)));
  const without = await printed(t, ['HEAD', '--map', '1'], [result(2, 100), result(2, 100)]);
  assert.doesNotMatch(without.join('\n'), /neighbor rooms lost|heldOurs/);
});

const DUEL = '{ "scenario": "duel", "bot": "hivemind" }';

test('lab.json can ask for a duel against a known bot, with 20,000 ticks of safe mode by default', () => {
  const opts = parseArgs(['--map', '1', '--ticks', '20000'], DUEL);
  assert.equal(opts.scenario, 'duel');
  assert.equal(opts.bot, 'hivemind');
  assert.equal(opts.safe, 20000);
  assert.equal(parseArgs(['--map', '1'], '{ "scenario": "duel", "bot": "quorum", "safe": 0 }').safe, 0);
});

test('a duel needs a known bot and a map, and sets its own start', () => {
  for (const bot of ['nobody', 'toString', undefined, 1]) {
    assert.throws(() => parseArgs(['--map', '1'], JSON.stringify({ scenario: 'duel', bot })), /bot in lab\.json must be one of/);
  }
  for (const extra of [{ level: 4 }, { gcl: 2 }, { wide: true }, { poor: true }, { reserved: true }, { lapse: true }, { contest: 5 }, { split: true }]) {
    assert.throws(() => parseArgs(['--map', '1'], JSON.stringify({ scenario: 'duel', bot: 'hivemind', ...extra })), /duel|poor/, JSON.stringify(extra));
  }
  assert.throws(() => parseArgs(['--map', '1'], '{ "scenario": "duel", "bot": "hivemind", "safe": -1 }'), /safe in lab\.json/);
  assert.throws(() => parseArgs([], DUEL), /needs --map/);
  assert.throws(() => parseArgs([], '{ "bot": "hivemind" }'), /bot in lab\.json needs/);
  assert.throws(() => parseArgs([], '{ "safe": 5 }'), /safe in lab\.json needs/);
});

test('a duel downloads the bot once, plays both sides against it and prints no number it did not measure', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compare-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const labFile = path.join(dir, 'lab.json');
  fs.writeFileSync(labFile, DUEL);
  const lines = [];
  t.mock.method(console, 'log', (...args) => lines.push(args.join(' ')));
  t.mock.method(console, 'error', () => {});
  const side = (energy, spawns) => ({ energy, spawns, rooms: 1, rcl: 3, creeps: 8, lost: 0, damage: 0, cpuMax: 5, errors: 0, errorKinds: [], history: [] });
  const bots = [];
  const spawn = async (cmd, args) => {
    const [, mode, , theirs, , map, safe, out] = args;
    assert.deepEqual([mode, theirs, map, safe], ['--play', 'bot-src', '1', '20000']);
    fs.writeFileSync(out, JSON.stringify({ ticks: 500, seed: map, safe: 20000, closedTicks: 7, closedBy: { invaders: 1, hurt: 2, unhurt: 4 }, held: { W1N1: [300, 20, 1] }, remoteRaids: 1, control: [], sides: [side(100, 1), side(200, 1)] }));
    return { status: 0, stdout: '' };
  };
  const fetchBot = async (bot) => (bots.push(bot), 'bot-src');
  assert.equal(await main(['HEAD', '--map', '1', '--ticks', '500'], spawn, labFile, {}, fetchBot), 0);
  assert.equal(bots.length, 1);
  assert.doesNotMatch(lines.join('\n'), /NaN|undefined/);
  const notice = lines.find((l) => l.startsWith(`::notice title=${LAB_TITLE}::`));
  const numbers = JSON.parse(notice.split('::')[2]);
  assert.equal(numbers.bot, 'hivemind');
  assert.equal(numbers.main.pass, true);
  assert.equal(numbers.variant.closedTicks, 7);
  assert.deepEqual([numbers.main.closedBy, numbers.main.lost], [{ invaders: 1, hurt: 2, unhurt: 4 }, 0]);
  assert.deepEqual([numbers.main.heldOurs, numbers.main.heldOthers, numbers.main.roomsLost], [300, 20, 1]);

  const fails = async () => { throw new Error('no network'); };
  await assert.rejects(() => main(['HEAD', '--map', '1'], spawn, labFile, {}, fails), /no network/);
});

// A run.cjs that answers by side, map and start, so that the order of the runs doesn't matter. A null does not finish.
function startsSim(answer, calls = []) {
  return async (cmd, args) => {
    const at = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
    const jsonFile = at('--json');
    const call = { side: path.basename(jsonFile).split('-')[0], map: at('--map'), start: Number(at('--late') || 0), scenario: at('--scenario') };
    calls.push(call);
    const run = answer(call);
    if (!run) return { status: 1, stdout: '' };
    fs.writeFileSync(jsonFile, JSON.stringify(run));
    return { status: 0, stdout: `RESULT ${JSON.stringify(run)}` };
  };
}

const scored = (controllerEnergy, extra = {}) => result(3, controllerEnergy, { controllerEnergy, ...extra });

test('starts come from lab.json or --starts, and [0] is a run without them', () => {
  assert.deepEqual(parseArgs([], '{"starts":[0,3,7]}').starts, [0, 3, 7]);
  assert.deepEqual(parseArgs(['--starts', '1,30'], '{"starts":[0,3,7]}').starts, [1, 30]);
  assert.equal(parseArgs(['--starts', '0']).starts, undefined);
  assert.equal(parseArgs([], '{"starts":[0]}').starts, undefined);
  for (const bad of ['31', '1,1', '0,1,2,3,4,5', '-1', '1.5', 'a', '1,']) assert.throws(() => parseArgs(['--starts', bad]), /--starts/, bad);
  for (const bad of ['[]', '[31]', '[1,1]', '3', '["3"]']) assert.throws(() => parseArgs([], `{"starts":${bad}}`), /starts in lab\.json/, bad);
  assert.throws(() => parseArgs(['--starts', '0,3', '--ticks', '10000'], '{"scenario":"siege"}'), /starts/);
  assert.throws(() => parseArgs(['--map', '1'], '{"scenario":"duel","bot":"hivemind","starts":[0]}'), /starts/);
});

test('each side is played from every start, and the means are compared', async (t) => {
  const log = t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compare-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const out = path.join(dir, 'out.json');
  const calls = [];
  const sim = startsSim(({ side, start }) => scored((side === 'base' ? 1000 : 2000) + start, { cpuMax: start, bucketMin: 100 - start, creeps: start }), calls);

  const code = await main(['HEAD', '--map', '7', '--starts', '0,3,7', '--json', out], sim, path.join(dir, 'lab.json'), { GITHUB_REF_NAME: 'lab/1/a' });

  assert.equal(code, 0);
  assert.deepEqual(calls.filter((c) => c.scenario).map((c) => c.side), ['raid', 'raid']);
  assert.deepEqual(calls.slice(-2).map((c) => c.scenario), ['raid', 'raid']);
  assert.equal(calls.length, 8);
  const json = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.deepEqual([json.starts, json.baseEnergy, json.headEnergy], [[0, 3, 7], 1003, 2003]);
  assert.deepEqual([json.head.cpuMax, json.head.bucketMin, json.head.creeps, json.head.rcl], [7, 93, 3.333, undefined]);
  const text = log.mock.calls.map((c) => c.arguments[0]).join('\n');
  assert.match(text, /ticks +\S+ x3/);
  assert.match(text, /level \(rcl\), start 7/);
  const notice = text.split('\n').find((l) => l.includes(`title=${LAB_TITLE}::`));
  assert.ok(Buffer.byteLength(notice) < 4000);
  const numbers = JSON.parse(notice.split('::').at(-1));
  assert.deepEqual([numbers.starts, numbers.main.scores, numbers.variant.scores], [[0, 3, 7], [1000, 1003, 1007], [2000, 2003, 2007]]);
});

test('one start of the head that fails or does not finish fails the whole head', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  const args = ['HEAD', '--map', '7', '--starts', '0,3'];
  const failing = startsSim(({ side, start }) => scored(1000, { pass: !(side === 'head' && start === 3) }));
  assert.equal(await main(args, failing), 1);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compare-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const out = path.join(dir, 'out.json');
  assert.equal(await main([...args, '--json', out], startsSim(({ side, start }) => (side === 'head' && start === 3 ? null : scored(1000)))), 1);
  assert.equal(JSON.parse(fs.readFileSync(out, 'utf8')).headEnergy, 0);
  await assert.rejects(() => main(args, startsSim(({ side, start }) => (side === 'base' && start === 3 ? null : scored(1000)))), /did not finish/);
});

test('the spawn has two rows and two numbers in the lab notice, and a side that did not say shows -', async (t) => {
  const busy = result(2, 100, { spawnBusy: 0.8, spawnParts: { remoteHauler: 90, miner: 30, upgrader: 130 } });
  const lines = await printed(t, ['HEAD', '--map', '1'], [result(2, 100), busy]);
  assert.ok(lines.some((l) => /^spawn busy +- +0\.8 +-$/.test(l)));
  assert.ok(lines.some((l) => /^remote hauler parts +- +0\.36 +-$/.test(l)));
  const { main, variant } = JSON.parse(lines.find((l) => l.startsWith('::')).split(`::notice title=${LAB_TITLE}::`)[1]);
  assert.deepEqual([variant.spawnBusy, variant.haulerParts, variant.spawnParts], [0.8, 0.36, undefined]);
  assert.deepEqual(['spawnBusy' in main, 'haulerParts' in main], [false, false]);
});

test('several starts average the parts of each role, and a role one of them lacks counts as 0 there', async (t) => {
  const json = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'compare-test-')), 'out.json');
  t.after(() => fs.rmSync(path.dirname(json), { recursive: true, force: true }));
  t.mock.method(console, 'log', () => {});
  const sim = startsSim(({ start }) => scored(1000, { spawnParts: start ? { miner: 20 } : { miner: 10, scout: 3 } }), []);
  await main(['HEAD', '--map', '1', '--starts', '0,3', '--json', json], sim);
  assert.deepEqual(JSON.parse(fs.readFileSync(json, 'utf8')).head.spawnParts, { miner: 15, scout: 1.5 });
});

test('a duel that dies from a signal fails, with its result written or not, and says which', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compare-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const labFile = path.join(dir, 'lab.json');
  fs.writeFileSync(labFile, DUEL);
  t.mock.method(console, 'log', () => {});
  const error = t.mock.method(console, 'error', () => {});
  for (const [written, when] of [[true, 'after the result was written, so in the shutdown'], [false, 'before the result was written']]) {
    const spawn = async (cmd, args) => {
      if (written) fs.writeFileSync(args.at(-1), JSON.stringify({ ticks: 500, seed: '1', safe: 0, control: [], sides: [{ history: [], errorKinds: [] }, { history: [], errorKinds: [] }] }));
      return { status: null, signal: 'SIGSEGV', stdout: '' };
    };
    assert.equal(await main(['HEAD', '--map', '1'], spawn, labFile, {}, async () => 'bot-src'), 2);
    assert.ok(error.mock.calls.some((c) => c.arguments[0].includes(`the duel did not finish (died from SIGSEGV ${when})`)), when);
  }
});

test('keepers in lab.json needs a deep poor map, and reaches the runs', async (t) => {
  t.mock.method(console, 'log', () => {});
  assert.throws(() => parseArgs(['--map', '1'], '{"keepers":true,"poor":true}'), /--keepers needs --poor and --deep/);
  assert.throws(() => parseArgs([], '{"keepers":1}'), /keepers in lab.json must be true or false/);
  assert.equal(parseArgs(['--map', '1', '--poor', '--deep', '--keepers']).keepers, true);
  const seen = [];
  await main(['HEAD', '--map', '1', '--poor', '--deep', '--keepers'], (cmd, args) => {
    seen.push(args.includes('--keepers'));
    return fakeSim([result(2, 100)], [])(cmd, args);
  });
  assert.deepEqual(seen, [true, true]);
});

// Both sides of a plain comparison, where `live(side)` is the result from the live-like start, or null for no result.
async function withLive(t, live, argv = ['--ticks', '10000'], lab) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compare-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const labFile = path.join(dir, 'lab.json');
  if (lab) fs.writeFileSync(labFile, lab);
  const json = path.join(dir, 'out.json');
  const calls = [];
  const log = t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  const spawn = async (cmd, args) => {
    calls.push(args.slice(1));
    const side = args[args.indexOf('--src') + 1].endsWith('base') ? 'base' : 'head';
    const answer = args.includes('--from') && !lab ? live(side) : scored(1000);
    if (!answer) return { status: 1, stdout: '' };
    fs.writeFileSync(args[args.indexOf('--json') + 1], JSON.stringify(answer));
    return { status: 0, stdout: 'RESULT {"remote":{"W0N2":[1,2]},"pass":true}\n' };
  };
  const code = await main(['HEAD', ...argv, '--json', json], spawn, labFile, {});
  const text = log.mock.calls.map((c) => c.arguments.join(' ')).join('\n');
  log.mock.restore();
  return { code, calls, text, json: fs.existsSync(json) ? fs.readFileSync(json, 'utf8') : null };
}

const liveScore = (energy) => scored(energy, { lastPerTick: energy / 1000, actionsPerTick: 30, bucketMin: 8000 });

test('a plain comparison also plays the live-like start, first, and shows it for reading only', async (t) => {
  const { code, calls, text } = await withLive(t, (side) => liveScore(side === 'base' ? 2000 : 3000));
  assert.equal(code, 0);
  assert.equal(calls.length, 6);
  for (const args of calls.slice(0, 2)) {
    assert.equal(args[0], '10000');
    assert.deepEqual(args.slice(args.indexOf('--map'), args.indexOf('--map') + 2), ['--map', '1']);
    for (const flag of ['--from', '--beyond', '--start-src']) assert.ok(args.includes(flag), flag);
    assert.equal(args[args.indexOf('--gcl') + 1], '3');
    // Both sides are warmed up by the base's code.
    assert.ok(args[args.indexOf('--start-src') + 1].endsWith('base'));
  }
  assert.ok(calls.slice(2).every((args) => !args.includes('--from')));
  const heading = 'on map 1 from live and beyond with gcl 3, for reading only';
  assert.ok(text.indexOf(heading) > text.indexOf('each side ran for 10000 ticks on map 1\n'));
  assert.match(text, /energy per tick, last 5k +2 +3 +1\n/);
  // The notices get the heading and each row, and no line with the rows per remote room.
  const shown = decodeURIComponent(notice('Scores', text));
  for (const part of [/for reading only/, /total controller energy +2,000 +3,000/, /energy per tick, last 5k +2 +3/, /actions per tick +30 +30/, /lowest bucket +8,000 +8,000/]) assert.match(shown, part);
  assert.ok(text.split('\n').filter((l) => l.includes('live RESULT')).every((l) => !l.includes('remote')));
});

test('the live-like start changes neither the exit code nor the JSON, whatever it scores', async (t) => {
  const same = await withLive(t, () => liveScore(2000));
  for (const live of [(side) => liveScore(side === 'base' ? 2000 : 90000), (side) => liveScore(side === 'base' ? 90000 : 1), (side) => (side === 'base' ? liveScore(2000) : null), (side) => (side === 'head' ? liveScore(2000) : null), () => null]) {
    const got = await withLive(t, live);
    assert.equal(got.code, same.code);
    // Each call exports the base into a folder of its own, but the JSON names none.
    assert.equal(got.json, same.json);
  }
});

test('a side that does not finish from the live-like start is named, and the other shown', async (t) => {
  const { text } = await withLive(t, (side) => (side === 'base' ? null : liveScore(3000)));
  assert.match(text, /\nbase \(HEAD\) did not finish\n/);
  assert.doesNotMatch(text, /head \(working tree\) did not finish/);
  assert.match(text, /energy per tick, last 5k +- +3 +-/);
});

test('no live-like start with a map, a lab.json, an option that sets a start, or under 10,000 ticks', async (t) => {
  for (const [argv, lab] of [[['--ticks', '9999']], [[]], [['--ticks', '10000', '--map', '1']], [['--ticks', '10000', '--level', '4']], [['--ticks', '10000', '--gcl', '2']], [['--ticks', '10000', '--no-wide']], [['--ticks', '10000'], '{}']]) {
    const { calls, text } = await withLive(t, () => liveScore(1), argv, lab);
    assert.ok(calls.every((args) => !args.includes('--from')), argv.join(' '));
    assert.doesNotMatch(text, /for reading only/);
  }
});
