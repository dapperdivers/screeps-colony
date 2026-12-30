const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { run } = require('./child.cjs');
const { connectStorage, copy, rememberPaths, saveInOrder } = require('../sim/server.cjs');
const Module = require('module');
const { MIN_TICKS } = require('../sim/raid.cjs');

// Runs a colony with this main.js through the real simulator.
function simulate(t, main, ticks) {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'colony-'));
  t.after(() => fs.rmSync(src, { recursive: true, force: true }));
  fs.writeFileSync(path.join(src, 'main.js'), main);
  const args = [path.join(__dirname, '..', 'sim', 'run.cjs'), String(ticks), '--src', src];
  return run(args).then(({ err, stdout }) => {
    const line = stdout.split('\n').find((l) => l.startsWith('RESULT '));
    return { code: err ? err.code : 0, stdout, result: line && JSON.parse(line.slice('RESULT '.length)) };
  });
}

test('intents are saved in the order the players were added, whoever finished first', async () => {
  const saved = [];
  const driver = { saveUserIntents: async (id, intents) => saved.push([id, intents]) };
  const queue = { whenAllDone: async () => {} };
  saveInOrder(driver, queue, async () => [{ _id: 'colony' }, { _id: 'npc' }, { _id: 'raider' }]);
  for (const [first, second] of [['raider', 'colony'], ['colony', 'raider']]) {
    await driver.saveUserIntents(first, `${first}'s`);
    await driver.saveUserIntents(second, `${second}'s`);
    assert.deepEqual(saved, []);
    await queue.whenAllDone();
    assert.deepEqual(saved.splice(0), [['colony', "colony's"], ['raider', "raider's"]]);
  }
  await queue.whenAllDone();
  assert.deepEqual(saved, [], 'nothing is saved twice');
});

test('copy gives what JSON over a socket would', () => {
  const original = { a: 1, gone: undefined, list: [1, undefined, NaN], nested: { b: 'x' } };
  const copied = copy(original);
  assert.deepEqual(copied, { a: 1, list: [1, null, null], nested: { b: 'x' } });
  assert.notEqual(copied.nested, original.nested);
  for (const value of [null, undefined, '', 'text', true, 0, 1.5]) assert.equal(copy(value), value);
});

test('copy matches a JSON round trip and shares nothing with the original', () => {
  const original = {
    nested: { list: [{ deep: { n: 1 } }, [2, [3]]] },
    holes: [1, undefined, () => 1, , 5],
    numbers: [NaN, Infinity, -Infinity, -0],
    zero: -0,
    date: new Date(0),
    nothing: null,
    empty: {},
    none: [],
    gone: undefined,
    method() {},
    own: { toJSON: () => ({ kept: [new Date(1)], lost: undefined }) },
  };
  const copied = copy(original);
  assert.deepStrictEqual(copied, JSON.parse(JSON.stringify(original)));
  copied.nested.list[0].deep.n = 2;
  copied.nested.list[1][1].push(4);
  copied.empty.added = true;
  assert.equal(original.nested.list[0].deep.n, 1);
  assert.deepEqual(original.nested.list[1], [2, [3]]);
  assert.deepEqual(original.empty, {});
});

test('a relative require is looked up once, a failed one again, and other names go to Node', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paths-'));
  const resolve = Module._resolveFilename;
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // Count what reaches Node. rememberPaths() has not run in this process, so it wraps the counter.
  const asked = [];
  Module._resolveFilename = function (request, ...rest) {
    asked.push(request);
    return resolve.call(this, request, ...rest);
  };
  t.after(() => (Module._resolveFilename = resolve));
  rememberPaths();
  const wrapped = Module._resolveFilename;
  rememberPaths();
  assert.equal(Module._resolveFilename, wrapped);

  const from = Module.createRequire(path.join(dir, 'main.js'));
  assert.throws(() => from.resolve('./late'), { code: 'MODULE_NOT_FOUND' });
  fs.writeFileSync(path.join(dir, 'late.js'), '');
  const found = path.join(fs.realpathSync(dir), 'late.js');
  assert.equal(from.resolve('./late'), found);
  assert.equal(from.resolve('./late'), found);
  assert.deepEqual(asked, ['./late', './late']);
  from.resolve('fs');
  from.resolve('fs');
  assert.deepEqual(asked.slice(2), ['fs', 'fs']);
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

test('the bot sees the bucket of its actions as Game.cpu.bucket, however long its code takes', async (t) => {
  // Every tick 120 actions, 24 CPU, so 4 more than the limit: 100 road sites made or removed, and 20 notifications. The
  // busy wait is time that the driver charges and the simulator doesn't.
  const main = `module.exports.loop = () => {
    console.log('ERROR bucket', Game.cpu.bucket);
    const room = Game.spawns.Spawn1.room;
    const sites = room.find(FIND_MY_CONSTRUCTION_SITES);
    if (sites.length) sites.forEach((site) => site.remove());
    else for (let i = 0; i < 100; i++) room.createConstructionSite(2 + (i % 40), 2 + Math.floor(i / 40), STRUCTURE_ROAD);
    for (let i = 0; i < 20; i++) Game.notify('n' + i);
    while (Game.cpu.getUsed() < 60);
  };`;
  const { stdout, result } = await simulate(t, main, 5);
  assert.deepEqual([...stdout.matchAll(/^ERROR bucket (\d+)$/gm)].map((m) => Number(m[1])), [10000, 9996, 9992, 9988, 9984]);
  assert.equal(result.bucketMin, 9980);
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

test('a run whose CPU bucket runs empty fails, and says so', async (t) => {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'colony-'));
  t.after(() => fs.rmSync(src, { recursive: true, force: true }));
  // Loses about 480 of the bucket a tick.
  fs.writeFileSync(path.join(src, 'main.js'), 'module.exports.loop = () => { for (;;); };');
  const args = [path.join(__dirname, '..', 'sim', 'run.cjs'), '30', '--src', src];
  const { err, stderr } = await run(args, { env: { ...process.env, GITHUB_ACTIONS: 'true' } });
  assert.equal(err.code, 1);
  // Not printed on a mismatch: GitHub would take the line for a real error.
  const line = stderr.split('\n').find((l) => l.startsWith('::error title=Simulator::'));
  assert.ok(line && line.includes('CPU bucket empty'), 'the bucket is not named');
});

test('a failing run says why in an error on stderr, in GitHub Actions only, and stdout is as before', async (t) => {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'colony-'));
  t.after(() => fs.rmSync(src, { recursive: true, force: true }));
  fs.writeFileSync(path.join(src, 'main.js'), 'module.exports.loop = () => {};');
  const args = [path.join(__dirname, '..', 'sim', 'run.cjs'), String(MIN_TICKS), '--scenario', 'raid', '--src', src];
  const env = { ...process.env, GITHUB_ACTIONS: 'true' };
  const local = { ...env };
  delete local.GITHUB_ACTIONS;
  const [ci, plain] = await Promise.all([run(args, { env }), run(args, { env: local })]);
  assert.equal(ci.err.code, 1);
  assert.equal(plain.err.code, 1);
  const stable = (out) => out.replace(/"(seconds|cpu\w*|bucket\w*)":[\d.]+/g, '"$1":0').replace(/^tick .*$/gm, '');
  assert.equal(stable(ci.stdout), stable(plain.stdout));
  assert.doesNotMatch(ci.stdout, /::error/);
  // Not printed on a mismatch: GitHub would take the line for a real error.
  const line = ci.stderr.split('\n').find((l) => l.startsWith('::error title=Simulator::'));
  assert.ok(line && line.includes(`::map default, scenario raid, ${MIN_TICKS} ticks: failed: `), 'no error line for the raid');
  assert.ok(['never upgraded', 'fewer than 3 creeps', 'dead for 50 ticks', 'scenario {'].every((why) => line.includes(why)), 'a reason is missing');
  assert.ok(!plain.stderr.includes('::error'), 'an error line without GITHUB_ACTIONS');
});

test('a run that crashes says why in an error on stderr too', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'no-colony-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const args = [path.join(__dirname, '..', 'sim', 'run.cjs'), '30', '--src', path.join(dir, 'missing')];
  const { err, stderr } = await run(args, { env: { ...process.env, GITHUB_ACTIONS: 'true' } });
  assert.equal(err.code, 1);
  // Not printed on a mismatch: GitHub would take the line for a real error.
  const line = stderr.split('\n').find((l) => l.startsWith('::error title=Simulator::'));
  assert.ok(line && line.includes('::map default, 30 ticks: the run crashed: Error: ENOENT'), 'no error line for the crash');
});
