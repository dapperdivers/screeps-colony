const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DEFAULT_MAPS, LAB_TITLE, MAX_PARALLEL, TICKS, controllerEnergy, parseArgs, runPool, verdict, main } = require('../sim/compare.cjs');
const { notice } = require('../tools/notice.cjs');

const result = (rcl, progress, extra = {}) => ({ rcl, progress, pass: true, creeps: 4, cpuMax: 5, actionsPerTick: 20.5, cpuMean: 4.5, bucketMin: 9000, remoteRaids: 1, closedTicks: 200, ...extra });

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
  assert.deepEqual(head, { ticks: 0, rcl: 0, progress: 0, creeps: 0, cpuMax: 0, actionsPerTick: 0, cpuMean: 0, bucketMin: 0, remoteRaids: 0, closedTicks: 0, pass: false });
  assert.equal(fs.existsSync(path.dirname(jsonFiles[0])), false);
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
  const lines = await printed(t, ['HEAD', '--map', '1'], [result(2, 100), result(2, 100, { actionsPerTick: 21, bucketMin: 8000 })]);
  const scores = notice('Scores', lines.join('\n'));
  for (const name of [/^mean CPU +4\.5 +4\.5 +0\.00$/, /^actions per tick +20\.5 +21 +0\.500$/, /^lowest bucket +9,000 +8,000 +-1,000$/, /^neighbor raids +1 +1 +0$/, /^neighbor ticks closed +200 +200 +0$/]) {
    const line = lines.find((l) => name.test(l));
    assert.ok(line, String(name));
    assert.ok(scores.includes(line), line);
  }
});

test('one map prints a notice for the lab, several maps print none', async (t) => {
  const numbers = { actionsPerTick: 20.5, cpuMean: 4.5, remoteRaids: 1, closedTicks: 200 };
  const notices = (lines) => lines.filter((l) => l.startsWith('::')).map((l) => l.split(`::notice title=${LAB_TITLE}::`));
  const one = notices(await printed(t, ['HEAD', '--map', '1'], [result(2, 100), result(2, 100)]));
  assert.equal(one.length, 1);
  assert.deepEqual(JSON.parse(one[0][1]), { map: '1', main: numbers, variant: numbers });
  // A side that did not finish has no numbers. Zeros would look like a colony that costs nothing.
  const crashed = notices(await printed(t, ['HEAD', '--map', '1'], [result(2, 100), null]));
  assert.equal(JSON.parse(crashed[0][1]).variant, null);
  assert.deepEqual(notices(await printed(t, ['HEAD'], [1, 2, 3, 4].map(() => result(2, 100)))), []);
});
