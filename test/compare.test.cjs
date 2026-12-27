const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { TICKS, controllerEnergy, parseArgs, verdict, main } = require('../sim/compare.cjs');

const result = (rcl, progress, extra = {}) => ({ rcl, progress, pass: true, creeps: 4, cpuMax: 5, ...extra });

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

test('a working tree run that does not finish is a failed result: table, JSON, exit 1', async (t) => {
  const log = t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compare-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const out = path.join(dir, 'out.json');
  const jsonFiles = [];

  const code = await main(['HEAD', '--json', out], fakeSim([result(2, 100, { ticks: 1500 }), null], jsonFiles));

  assert.equal(code, 1);
  assert.match(log.mock.calls.map((c) => c.arguments[0]).join('\n'), /simulator pass +true +false/);
  const { head, ok } = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(ok, false);
  assert.deepEqual(head, { ticks: 0, rcl: 0, progress: 0, creeps: 0, cpuMax: 0, pass: false });
  assert.equal(fs.existsSync(path.dirname(jsonFiles[0])), false);
});

test('a ref run that does not finish throws (exit 2) and leaves no temp directory', async (t) => {
  t.mock.method(console, 'error', () => {});
  const jsonFiles = [];

  await assert.rejects(() => main(['HEAD'], fakeSim([null, null], jsonFiles)), /HEAD did not finish/);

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
