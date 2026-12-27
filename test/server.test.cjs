const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { connectStorage, copy } = require('../sim/server.cjs');

// Runs a colony with this main.js through the real simulator.
function simulate(t, main, ticks) {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'colony-'));
  t.after(() => fs.rmSync(src, { recursive: true, force: true }));
  fs.writeFileSync(path.join(src, 'main.js'), main);
  return new Promise((resolve) => {
    const args = [path.join(__dirname, '..', 'sim', 'run.cjs'), String(ticks), '--src', src];
    execFile(process.execPath, args, { timeout: 120000 }, (err, stdout) => {
      const line = stdout.split('\n').find((l) => l.startsWith('RESULT '));
      resolve({ code: err ? err.code : 0, stdout, result: line && JSON.parse(line.slice('RESULT '.length)) });
    });
  });
}

test('copy gives what JSON over a socket would', () => {
  const original = { a: 1, gone: undefined, list: [1, undefined, NaN], nested: { b: 'x' } };
  const copied = copy(original);
  assert.deepEqual(copied, { a: 1, list: [1, null, null], nested: { b: 'x' } });
  assert.notEqual(copied.nested, original.nested);
  for (const value of [null, undefined, '', 'text', true, 0, 1.5]) assert.equal(copy(value), value);
});

test('a storage request copies both ways, and an error rejects', async () => {
  const stored = { energy: 1 };
  const storage = { db: {}, queue: {}, env: {}, pubsub: {} };
  let received;
  connectStorage(storage, {
    dbRequest(collection, method, args, cb) {
      received = { collection, method, args };
      cb(null, stored);
    },
    dbUpdate(collection, query, update, params, cb) {
      assert.equal(params, null);
      cb('no such thing');
    },
  });
  const query = { room: 'W0N1' };
  const found = await storage.db['rooms.objects'].find(query);
  assert.deepEqual(received, { collection: 'rooms.objects', method: 'find', args: [query] });
  assert.notEqual(received.args[0], query);
  found.energy = 2;
  assert.equal(stored.energy, 1);
  await assert.rejects(Promise.resolve(storage.db.users.update({}, {})), (err) => err === 'no such thing');
});

test('a colony that throws every tick fails its run', async (t) => {
  const { code, result } = await simulate(t, "module.exports.loop = () => { throw new Error('broken'); };", 30);
  assert.equal(code, 1);
  assert.equal(result.pass, false);
});

test('a colony that loops forever is stopped by the CPU limit and fails its run', async (t) => {
  const main = `module.exports.loop = () => {
    console.log('ERROR cpu', Game.cpu.limit, Game.cpu.tickLimit, Game.cpu.bucket);
    for (;;);
  };`;
  const { code, result, stdout } = await simulate(t, main, 5);
  assert.equal(code, 1);
  assert.equal(result.pass, false);
  const cpu = [...stdout.matchAll(/^ERROR cpu (\d+) (\d+) (\d+)$/gm)].map((m) => m.slice(1).map(Number));
  assert.equal(cpu.length, 5);
  assert.deepEqual(cpu[0], [20, 500, 10000]);
  // Each tick runs into the 500 CPU ceiling and gets 20 back, so the bucket pays for the rest.
  for (let i = 1; i < cpu.length; i++) assert.ok(cpu[i - 1][2] - cpu[i][2] >= 450, `bucket went ${cpu[i - 1][2]} -> ${cpu[i][2]}`);
});
