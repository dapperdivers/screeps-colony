const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { controllerEnergy, verdict, main } = require('../sim/compare.cjs');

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

test('a working tree run that does not finish is a failed result: table, JSON, exit 1', (t) => {
  const log = t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compare-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const out = path.join(dir, 'out.json');
  const jsonFiles = [];

  const code = main(['HEAD', '--json', out], fakeSim([result(2, 100, { ticks: 1500 }), null], jsonFiles));

  assert.equal(code, 1);
  assert.match(log.mock.calls.map((c) => c.arguments[0]).join('\n'), /simulator pass +true +false/);
  const { head, ok } = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(ok, false);
  assert.deepEqual(head, { ticks: 0, rcl: 0, progress: 0, creeps: 0, cpuMax: 0, pass: false });
  assert.equal(fs.existsSync(path.dirname(jsonFiles[0])), false);
});

test('a ref run that does not finish throws (exit 2) and leaves no temp directory', (t) => {
  t.mock.method(console, 'error', () => {});
  const jsonFiles = [];

  assert.throws(() => main(['HEAD'], fakeSim([null], jsonFiles)), /HEAD did not finish/);

  assert.equal(jsonFiles.length, 1);
  assert.equal(fs.existsSync(path.dirname(jsonFiles[0])), false);
});
