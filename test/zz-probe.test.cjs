// Throwaway: fails on purpose, and measures the CPU limit test on a loaded runner.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { annotation } = require('../tools/notice.cjs');
const { run } = require('./child.cjs');

const sim = async (main, ticks) => {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-'));
  fs.writeFileSync(path.join(src, 'main.js'), main);
  return run([path.join(__dirname, '..', 'sim', 'run.cjs'), String(ticks), '--src', src]);
};
const LOOP = "module.exports.loop = () => { console.log('ERROR cpu', Game.cpu.bucket); for (;;); };";

test('CPU limit test on a loaded runner', async () => {
  const measure = async (runs) => {
    const rows = [];
    for (let i = 0; i < runs; i++) {
      const started = Date.now();
      const { stdout } = await sim(LOOP, 5);
      const bucket = [...stdout.matchAll(/^ERROR cpu (\d+)$/gm)].map((m) => Number(m[1]));
      rows.push(`${bucket.slice(1).map((b, j) => bucket[j] - b).join(' ')} (${bucket.length} ticks, ${Math.round((Date.now() - started) / 100) / 10} s)`);
    }
    return rows;
  };
  const cores = os.cpus().length;
  const idle = await measure(3);
  const load = Array.from({ length: cores * 2 }, () => spawn(process.execPath, ['-e', 'for (;;);'], { stdio: 'ignore' }));
  let loaded;
  try {
    loaded = await measure(20);
  } finally {
    load.forEach((p) => p.kill('SIGKILL'));
  }
  console.log(`\n${annotation('CPU probe', [`${cores} cores, bucket paid per tick`, 'idle:', ...idle, `${cores * 2} busy loops:`, ...loaded].join('\n'))}`);
});

test('fails on purpose', () => assert.equal(1, 2, '100% on purpose'));
test('parent', async (t) => { await t.test('subtest fails on purpose', () => { throw new Error('on purpose'); }); });
test('a simulator run that fails on purpose', async () => {
  const { err, stderr } = await sim("module.exports.loop = () => { throw new Error('on purpose'); };", 30);
  console.log(stderr.split('\n').filter((l) => l.startsWith('::error')).join('\n'));
  assert.ok(err);
});
