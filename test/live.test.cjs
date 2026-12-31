const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { run } = require('./child.cjs');
const { checkStart, lastPart, readStart, startModules, watchSites } = require('../sim/live.cjs');
const { generateLive } = require('../sim/map.cjs');
const { main: compare, parseArgs, parseLab } = require('../sim/compare.cjs');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const data = readStart('live');
const cleared = (t, dir) => t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

// Code that wants one more extension and a storage, where main wants neither.
function greedy(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-'));
  cleared(t, dir);
  for (const file of fs.readdirSync(SRC)) if (file.endsWith('.js')) fs.copyFileSync(path.join(SRC, file), path.join(dir, file));
  fs.appendFileSync(path.join(dir, 'strategy.js'), '\nObject.assign(LEVELS[5], { extensions: 11, poorExtensions: 11 });\n');
  fs.appendFileSync(path.join(dir, 'main.js'), `
const loop = module.exports.loop;
module.exports.loop = () => {
  const room = Game.rooms.W0N1;
  const site = room.find(FIND_MY_CONSTRUCTION_SITES).find((s) => s.structureType === STRUCTURE_STORAGE);
  // Taken away again, or the builders would be busy with it for all of the test.
  if (site) site.remove();
  for (let x = 5; x < 45 && !Memory.asked; x++) if (room.createConstructionSite(x, x, STRUCTURE_STORAGE) === OK) Memory.asked = true;
  loop();
};
`);
  return dir;
}

const out = ({ stdout }) => JSON.parse(stdout.split('\n').find((l) => l.startsWith('OUT ')).slice(4));

test('both sides start with the same buildings, creeps, energy and reservations, and what comes on top costs its energy', async (t) => {
  const child = path.join(__dirname, 'live.child.cjs');
  const [plain, other] = (await Promise.all([run([child, SRC]), run([child, greedy(t), '1500'])])).map(out);
  assert.deepEqual(other.start, plain.start);
  const things = (room, type) => plain.start[room].map((o) => JSON.parse(o)).filter((o) => o.type === type);
  for (const [room, { level, progress }] of Object.entries(data.homes)) {
    assert.equal(things(room, 'extension').length, 10, room);
    assert.equal(things(room, 'spawn').length, 1, room);
    for (const type of ['storage', 'link', 'constructionSite']) assert.equal(things(room, type).length, 0, `${room} ${type}`);
    assert.deepEqual([things(room, 'controller')[0].level, things(room, 'controller')[0].progress], [level, progress]);
    assert.ok(things(room, 'creep').length > 0);
  }
  for (const [room, { left }] of Object.entries(data.neighbors)) assert.equal(things(room, 'controller')[0].left, left, room);
  // Only the other code asks for a storage: it plays from tick 0 on, and nothing is finished for free any more.
  assert.equal(other.storageSite, true);
  assert.equal(other.storage, false);
  assert.equal(other.extensions, 11, 'the eleventh extension stands');
  assert.ok(other.built >= 3000, `an extension costs 3,000, and ${other.built} went into sites`);
  assert.deepEqual([...plain.errors, ...other.errors], []);
});

test('the map has the rooms of the file, and the seed draws them', () => {
  const map = generateLive('1', data);
  assert.deepEqual(Object.keys(map.rooms).sort(), [data.homes, data.neighbors, data.owned].flatMap(Object.keys).concat(data.empty).sort());
  assert.deepEqual(map, generateLive('1', data));
  assert.notDeepEqual(map, generateLive('2', data));
  for (const [room, { sources }] of Object.entries({ ...data.homes, ...data.neighbors, ...data.owned })) {
    assert.equal(map.rooms[room].objects.filter((o) => o.type === 'source').length, sources, room);
  }
  assert.deepEqual(map.homes.map((h) => h.room), Object.keys(data.homes));
  // Every exit leads into the other room.
  assert.equal(map.rooms.W0N1.terrain.slice(49 * 50), map.rooms.W0N0.terrain.slice(0, 50));
  assert.match(map.rooms.W0N1.terrain.slice(49 * 50), /0/);
});

test('--from needs a map and goes with nothing that sets another start', async () => {
  assert.throws(() => checkStart({ from: 'live' }), /--map/);
  assert.throws(() => checkStart({ from: 'dead', map: '1' }), /must be one of live/);
  for (const key of ['level', 'gcl', 'poor', 'wide', 'stock', 'scenario', 'contest', 'keepers']) assert.throws(() => checkStart({ from: 'live', map: '1', [key]: true }), new RegExp(key));
  assert.throws(() => parseLab('{"from":"dead"}'), /must be one of/);
  assert.throws(() => parseArgs(['--map', '1'], '{"from":"live","level":5}'), /level/);
  assert.equal(parseArgs(['--map', '1'], '{"from":"live","starts":[0,3]}').from, 'live');
  const cases = [['--from', 'live'], ['--from', '--map', '1'], ['--map', '1', '--from', 'live', '--level', '5'], ['--map', '1', '--from', 'live', '--scenario', 'raid'], ['--map', '1', '--start-src', 'src']];
  for (const { err, stdout } of await Promise.all(cases.map((args) => run([path.join(ROOT, 'sim', 'run.cjs'), ...args])))) {
    assert.equal(err && err.code, 2);
    assert.doesNotMatch(stdout, /RESULT/);
  }
});

const noLab = path.join(os.tmpdir(), 'no-lab.json');
async function played(t, argv, lab) {
  const calls = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-'));
  cleared(t, dir);
  if (lab) fs.writeFileSync(path.join(dir, 'lab.json'), JSON.stringify(lab));
  const lines = [];
  t.mock.method(console, 'log', (line) => lines.push(String(line)));
  t.mock.method(console, 'error', () => {});
  const result = { rcl: 5, progress: 0, pass: true, creeps: 4, cpuMax: 5, controllerEnergy: 900, ticks: 2000, curve: { step: 1000, energy: [400, 900], built: [0, 5] } };
  const spawn = async (_command, args) => {
    calls.push(args);
    fs.writeFileSync(args[args.indexOf('--json') + 1], JSON.stringify(result));
    return { status: 0, stdout: `RESULT ${JSON.stringify(result)}\n` };
  };
  await compare(argv, spawn, lab ? path.join(dir, 'lab.json') : noLab, {});
  return { calls, lines };
}

test("both sides warm up with the ref's code, also where the variant is played alone", async (t) => {
  const { calls, lines } = await played(t, ['HEAD', '--map', '1'], { from: 'live' });
  const runs = calls.filter((args) => args.includes('--from'));
  const value = (args, name) => args[args.indexOf(name) + 1];
  assert.equal(runs.length, 2);
  assert.equal(value(runs[0], '--start-src'), value(runs[0], '--src'));
  assert.equal(value(runs[1], '--start-src'), value(runs[0], '--src'));
  assert.equal(value(runs[1], '--src'), SRC);
  const curve = lines.find((l) => l.includes('title=Lab curve'));
  assert.deepEqual(JSON.parse(curve.slice(curve.indexOf('{'))), { map: '1', step: 1000, main: { energy: [400, 900], built: [0, 5] }, variant: { energy: [400, 900], built: [0, 5] } });
  t.mock.reset();
  const alone = (await played(t, ['HEAD', '--map', '1'], { from: 'live', alone: true, starts: [0, 3] })).calls.filter((args) => args.includes('--from'));
  assert.equal(alone.length, 2);
  for (const args of alone) assert.notEqual(value(args, '--start-src'), SRC);
});

test('without from, a run has exactly the arguments of before', async (t) => {
  const { calls, lines } = await played(t, ['HEAD', '--map', '1', '--level', '5', '--gcl', '2', '--poor', '--ticks', '2000']);
  for (const args of calls) {
    assert.deepEqual(args.filter((a, i) => !['--src', '--json'].includes(args[i - 1])).slice(1), ['2000', '--src', '--json', '--map', '1', '--poor', '--level', '5', '--gcl', '2']);
  }
  assert.equal(calls.length, 2);
  assert.equal(lines.length > 0, true);
});

test('the warm-up asks for the extensions of the file, and code without a strategy table is refused', () => {
  const { strategy } = startModules({ strategy: fs.readFileSync(path.join(SRC, 'strategy.js'), 'utf8') }, data);
  const module = { exports: {} };
  new Function('module', strategy)(module);
  for (const { level, extensions } of Object.values(data.homes)) assert.equal(module.exports.LEVELS[level].poorExtensions, extensions);
  assert.throws(() => startModules({}, data), /strategy/);
});

test('energy into sites counts what they gain and the rest of one that became a building, but not of one that is gone', async () => {
  const { seen, read } = watchSites();
  const site = (_id, progress) => ({ _id, progress, progressTotal: 100 });
  await read([site('a', 0), site('b', 0)], async () => false);
  await read([site('a', 90), site('b', 40)], async () => false);
  assert.equal(seen.built, 130);
  await read([], async ({ _id }) => _id === 'a');
  assert.equal(seen.built, 140);
  assert.deepEqual([lastPart(10000), lastPart(40000), lastPart(60000)], [5000, 20000, 20000]);
});
