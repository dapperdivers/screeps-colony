const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('child_process');
const { createHash } = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { run, runScript } = require('./child.cjs');
const { checkBucket, checkDetour, checkFirstLevel, claimResult, checkHome, checkKeepers, checkStart, checkSwamp, checkTerrain, gclOf, lastPart, mapOf, marketLevel, parseFirstLevel, parseRough, readStart, roughOf, startModules, vacate, vacatedRooms, watchSites } = require('../sim/live.cjs');
const { FAR } = require('../sim/market.cjs');
const { watchGrowth } = require('../sim/meter.cjs');
const { generateLive } = require('../sim/map.cjs');
const { roomsAround } = require('../sim/meter.cjs');
const { main: compare, parseArgs, parseLab } = require('../sim/compare.cjs');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const data = readStart('live');
const cleared = (t, dir) => t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const grown = readStart('grown');

// A copy of src/ to change.
function copied(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-'));
  cleared(t, dir);
  for (const file of fs.readdirSync(SRC)) if (file.endsWith('.js')) fs.copyFileSync(path.join(SRC, file), path.join(dir, file));
  return dir;
}

// Code that wants one more extension and a storage, where main wants neither.
function greedy(t) {
  const dir = copied(t);
  fs.appendFileSync(path.join(dir, 'strategy.js'), '\nObject.assign(LEVELS[6], { sharedExtensions: 11, sharedPoorExtensions: 11 });\n');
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
  const [plain, other] = (await Promise.all([runScript([child, SRC]), runScript([child, greedy(t), '1500'])])).map(out);
  assert.deepEqual(other.start, plain.start);
  const things = (room, type) => plain.start[room].map((o) => JSON.parse(o)).filter((o) => o.type === type);
  for (const [room, { level, progress }] of Object.entries(data.homes)) {
    assert.equal(things(room, 'extension').length, 10, room);
    assert.equal(things(room, 'spawn').length, 1, room);
    for (const type of ['storage', 'link', 'terminal', 'lab', 'extractor', 'constructionSite']) assert.equal(things(room, type).length, 0, `${room} ${type}`);
    assert.deepEqual([things(room, 'controller')[0].level, things(room, 'controller')[0].progress], [level, progress]);
    assert.ok(things(room, 'creep').length > 0);
    // The containers beside a source are as old as live's, the others keep what the warm-up left.
    const near = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) <= 1;
    const old = things(room, 'container').filter((c) => things(room, 'source').some((s) => near(c, s)));
    assert.ok(old.length > 0, room);
    for (const c of old) assert.equal(c.hits, 152500, room);
  }
  for (const [room, { left }] of Object.entries(data.neighbors)) assert.equal(things(room, 'controller')[0].left, left, room);
  // Only the other code asks for a storage: it plays from tick 0 on, and nothing is finished for free any more.
  assert.equal(other.storageSite, true);
  assert.equal(other.storage, false);
  assert.equal(other.extensions, 11, 'the eleventh extension stands');
  assert.ok(other.built >= 3000, `an extension costs 3,000, and ${other.built} went into sites`);
  assert.deepEqual([...plain.errors, ...other.errors], []);
  // Where the energy rotted over both homes: the parts add up to the whole, and per tick to it as rounded.
  const { total, at, perTick } = other.decay;
  const sum = (parts) => Object.values(parts).reduce((a, b) => a + b, 0);
  assert.ok(total > 0);
  assert.equal(sum(at), total);
  assert.ok(Math.abs(sum(perTick.decayedAt) - perTick.spent.decayed) <= 0.025, JSON.stringify(perTick));
});

test('the grown start has three homes with what its file says, also where the planner wants more extensions than the table, and hands over the switch', async (t) => {
  const dir = copied(t);
  // The planner's own idea of a row, past the columns that the warm-up pins.
  fs.appendFileSync(path.join(dir, 'strategy.js'), '\nconst own = module.exports.of;\nmodule.exports.of = (room) => Object.fromEntries(Object.entries(own(room)).map(([key, value]) => [key, /extensions$/i.test(key) ? 26 : value]));\n');
  const { start, errors, cramped, later } = out(await runScript([path.join(__dirname, 'live.child.cjs'), dir, '20', 'grown']));
  // Set at tick 0, and the code under test keeps it.
  for (const state of [cramped, later]) assert.deepEqual([state.on > 0, Object.keys(state.done).sort()], [true, Object.keys(grown.homes).sort()]);
  const things = (room, type) => start[room].map((o) => JSON.parse(o)).filter((o) => o.type === type);
  for (const [room, { level, progress, extensions, buildings }] of Object.entries(grown.homes)) {
    assert.deepEqual([things(room, 'controller')[0].level, things(room, 'controller')[0].progress], [level, progress], room);
    assert.equal(things(room, 'extension').length, extensions, room);
    // W1S0 has no spawn on the map: the colony's own code puts it there.
    assert.equal(things(room, 'spawn').length, 1, room);
    for (const [type, count] of Object.entries(buildings)) assert.ok(things(room, type).length >= count, `${room} ${type}`);
    assert.equal(things(room, 'constructionSite').length, 0, room);
    assert.ok(things(room, 'creep').length > 0, room);
    // Its own file has no `containerHits`, though it takes the map of the start that has: none is aged to it.
    assert.ok(things(room, 'container').every((c) => c.hits !== 152500), room);
  }
  assert.equal(grown.containerHits, undefined);
  for (const [room, { left }] of Object.entries(grown.neighbors)) assert.equal(things(room, 'controller')[0].left, left, room);
  assert.deepEqual(errors, []);
});

test('the grown start works for code without the switch', async (t) => {
  const dir = copied(t);
  // Code from before the switch never reads the key: here it goes by another one, which nothing sets.
  for (const file of fs.readdirSync(dir)) fs.writeFileSync(path.join(dir, file), fs.readFileSync(path.join(dir, file), 'utf8').replaceAll('Memory.cramped', 'Memory.unheard'));
  const { start, errors } = out(await runScript([path.join(__dirname, 'live.child.cjs'), dir, '20', 'grown']));
  for (const [room, { extensions }] of Object.entries(grown.homes)) {
    const things = start[room].map((o) => JSON.parse(o));
    assert.equal(things.filter((o) => o.type === 'extension').length, extensions, room);
    assert.ok(things.some((o) => o.type === 'creep'), room);
  }
  assert.deepEqual(errors, []);
});

test('a start is refused where a home lacks a building or creeps, or the bucket is low', () => {
  const buildings = { tower: 1, container: 3 };
  assert.doesNotThrow(() => checkHome('W1S0', { others: { tower: 1, container: 4 }, buildings, creeps: 5 }));
  assert.throws(() => checkHome('W1S0', { others: { container: 2 }, buildings, creeps: 5 }), /W1S0 has 0 tower, not 1 and 2 container, not 3/);
  assert.throws(() => checkHome('W1S0', { others: { tower: 1, container: 3 }, buildings, creeps: 0 }), /no creeps/);
  assert.doesNotThrow(() => checkBucket(grown.bucket, grown.bucket));
  assert.throws(() => checkBucket(grown.bucket - 1, grown.bucket), /holds 4999, not 5000/);
});

test('a home that gets to the next level in the warm-up is set back at once', async () => {
  const { held, errors } = out(await runScript([path.join(__dirname, 'live.child.cjs'), SRC, '0', 'rise']));
  const [first, second] = Object.values(data.homes);
  // The other home keeps what it has.
  assert.deepEqual(held, [[first.level, first.progress + 7], [second.level, second.progress]]);
  assert.deepEqual(errors, []);
});

// Taken from 71a9c90. Compare plays both sides with the new sim/, so it can't show a map that has changed.
const MAPS = {
  1: '78c96a1f3938c53afa12ca5c3bf43242194e34e618ef973b363493e140d2f853',
  2: '08195469341499ffe5dc59399afb5e890436ce02f27ddf9eb94128da9515ef80',
  3: 'f02ccb2de71896397c7aa218160cfb98088481db3ce1332b53bcbad869fe367f',
};

test('without --beyond the maps are tile for tile those from before it', () => {
  for (const [seed, hash] of Object.entries(MAPS)) assert.equal(createHash('sha256').update(JSON.stringify(generateLive(seed, data))).digest('hex'), hash, `map ${seed}`);
});

// Taken from 75ce4e6: the maps of --from live --beyond.
const BEYOND = {
  1: '8a4315814ddf558b1daa3412ea8543614b4134e524479d687d1522479b7f8b1d',
  2: '438198e3d7d226cd004cfedae65bdb374bbefea4219b7cc528f4d9476b2b9152',
  3: 'd2ce1faf9f56ebeb71c7ea08dec79c2bb72316289bad947ff6cb57060f94dc59',
};

test('--from live --beyond has the maps it had', () => {
  const drawn = mapOf(data, true);
  for (const [seed, hash] of Object.entries(BEYOND)) assert.equal(createHash('sha256').update(JSON.stringify(generateLive(seed, drawn.data, { beyond: drawn.beyond }))).digest('hex'), hash, `map ${seed}`);
  assert.deepEqual(mapOf(data), { data, beyond: false });
});

// Taken from 1b885b5: the maps of the benchmark's line with --beyond --detour and its swamp.
const DETOUR = {
  1: '44dd36255a0a28f63ed3452cb351b87a80e74c2098e9e326bc2a3dd832bda155',
  2: '2ed6b5ccb5f89a9dab24953e76a7a6a4cd46086097bd46c98313879f9f95b752',
  3: 'e99e38795f028df5fd0d28ed9b07f57dd3dda0fea411c21cbaa4707f1a74f21a',
};

test('--from live --beyond --detour has the maps it had', () => {
  const drawn = mapOf(data, true, true);
  for (const [seed, hash] of Object.entries(DETOUR)) assert.equal(createHash('sha256').update(JSON.stringify(generateLive(seed, drawn.data, { beyond: drawn.beyond, rough: roughOf('live') }))).digest('hex'), hash, `map ${seed}`);
});

test('the grown start has the maps of --from live --beyond --detour, tile for tile, with its swamp', () => {
  assert.equal(roughOf('grown'), data.rough);
  const [own, live] = [mapOf(grown), mapOf(data, true, true)];
  assert.deepEqual(own, live);
  for (const seed of ['1', '2', '3']) assert.deepEqual(generateLive(seed, own.data, { beyond: own.beyond, rough: roughOf('grown') }), generateLive(seed, live.data, { beyond: live.beyond, rough: roughOf('live') }), `map ${seed}`);
});

test('--beyond adds rooms with their sources and only the exits of the file, and changes nothing else', () => {
  for (const seed of ['1', '2', '3']) {
    const [plain, map] = [generateLive(seed, data), generateLive(seed, data, { beyond: true })];
    const terrains = Object.fromEntries(Object.entries(map.rooms).map(([room, { terrain }]) => [room, terrain]));
    const exits = (room) => roomsAround(terrains, room).beside.sort();
    for (const [room, { sources }] of Object.entries(data.beyond)) {
      assert.equal(map.rooms[room].objects.filter((o) => o.type === 'source').length, sources, room);
      assert.equal(map.rooms[room].objects.filter((o) => o.type === 'controller' && !o.taken).length, 1, room);
    }
    assert.deepEqual(exits('W1S1'), ['W0S1', 'W1S0', 'W2S1']);
    assert.deepEqual(exits('W1S0'), ['W1S1'], 'not into W0S0, which it touches');
    assert.deepEqual(exits('W2S1'), ['W1S1']);
    for (const [room, old] of Object.entries(plain.rooms)) {
      const now = map.rooms[room];
      assert.deepEqual(now.objects, old.objects);
      const changed = [...now.terrain].flatMap((tile, i) => (tile === old.terrain[i] ? [] : [i % 50]));
      if (room === 'W0S1') assert.ok(changed.length >= 5 && changed.every((x) => x === 0), 'an opening in its left side');
      else assert.deepEqual(changed, [], room);
    }
  }
});

test('swamp rings the home sources and leaves the spawn, the walls and every other room alone', () => {
  const far = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
  for (const seed of ['1', '2', '3']) {
    const [plain, map] = [generateLive(seed, data), generateLive(seed, data, { swamp: true })];
    assert.deepEqual(map.homes, plain.homes);
    for (const [room, old] of Object.entries(plain.rooms)) {
      const now = map.rooms[room];
      assert.deepEqual(now.objects, old.objects, room);
      const spawn = map.homes.find((h) => h.room === room)?.spawn;
      if (!spawn) {
        assert.equal(now.terrain, old.terrain, room);
        continue;
      }
      const sources = now.objects.filter((o) => o.type === 'source');
      let swamped = 0;
      for (let i = 0; i < 2500; i++) {
        const at = { x: i % 50, y: Math.floor(i / 50) };
        const ring = sources.some((s) => far(s, at) >= 3 && far(s, at) <= 6) && far(spawn, at) >= 5;
        assert.equal(now.terrain[i], ring && old.terrain[i] === '0' ? '2' : old.terrain[i], `${seed} ${room} ${at.x},${at.y}`);
        if (now.terrain[i] !== old.terrain[i]) swamped++;
      }
      assert.ok(swamped > 0, room);
    }
  }
});

test('--swamp goes with --from live only, and lab.json takes true or false', async () => {
  assert.doesNotThrow(() => checkSwamp({ swamp: true, from: 'live' }));
  assert.doesNotThrow(() => checkSwamp({ from: 'grown' }));
  for (const from of [null, undefined, 'grown']) assert.throws(() => checkSwamp({ swamp: true, from }), /--swamp needs --from live/);
  assert.equal(parseArgs(['--map', '1'], '{"from":"live","swamp":true}').swamp, true);
  assert.equal(parseArgs(['--map', '1', '--from', 'live', '--swamp'], null).swamp, true);
  assert.throws(() => parseArgs(['--map', '1', '--swamp'], null), /--swamp needs --from live/);
  assert.throws(() => parseArgs(['--map', '1'], '{"from":"grown","swamp":true}'), /--swamp needs/);
  assert.throws(() => parseLab('{"from":"live","swamp":1}'), /swamp in lab.json must be true or false/);
  const cases = [['--map', '1', '--swamp'], ['--map', '1', '--from', 'grown', '--swamp']];
  for (const tool of ['run.cjs', 'inspect.cjs']) {
    for (const { err } of await Promise.all(cases.map((args) => run([path.join(ROOT, 'sim', tool), ...args])))) {
      assert.equal(err && err.code, 2, tool);
      assert.match(err.stderr || err.message, /--swamp needs --from live/, tool);
    }
  }
});

test('--novice goes with --from only, and lab.json takes true or false', async () => {
  assert.equal(parseArgs(['--map', '1'], '{"from":"grown","gcl":4,"novice":true}').novice, true);
  assert.equal(parseArgs(['--map', '1', '--from', 'live', '--novice'], null).novice, true);
  assert.throws(() => parseArgs(['--map', '1', '--novice'], null), /--novice needs --from/);
  assert.throws(() => parseLab('{"from":"live","novice":1}'), /novice in lab.json must be true or false/);
  for (const tool of ['run.cjs', 'inspect.cjs']) {
    const { err } = await run([path.join(ROOT, 'sim', tool), '--map', '1', '--novice']);
    assert.equal(err && err.code, 2, tool);
    assert.match(err.stderr || err.message, /--novice needs --from/, tool);
  }
});

test('the refused claims are the claimers that brought no room and are gone', () => {
  assert.deepEqual(claimResult({ seen: 3, alive: 0, claimed: 0 }), { claimers: 3, claimsRefused: 3 });
  assert.deepEqual(claimResult({ seen: 2, alive: 1, claimed: 1 }), { claimers: 2, claimsRefused: 0 });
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
  assert.throws(() => checkStart({ from: 'dead', map: '1' }), /must be one of live, grown/);
  for (const key of ['level', 'poor', 'wide', 'stock', 'scenario', 'contest']) assert.throws(() => checkStart({ from: 'live', map: '1', [key]: true }), new RegExp(key));
  assert.throws(() => parseLab('{"from":"dead"}'), /must be one of/);
  assert.throws(() => parseArgs(['--map', '1'], '{"from":"live","level":5}'), /level/);
  assert.equal(parseArgs(['--map', '1'], '{"from":"live","starts":[0,3]}').from, 'live');
  // A higher global level goes with it, and --beyond only with it.
  assert.doesNotThrow(() => checkStart({ from: 'live', map: '1', gcl: 3, beyond: true }));
  const { gcl, beyond } = parseArgs(['--map', '1'], '{"from":"live","gcl":3,"beyond":true}');
  assert.deepEqual([gcl, beyond], [3, true]);
  assert.equal(parseArgs(['--map', '1', '--from', 'live', '--beyond'], null).beyond, true);
  assert.throws(() => parseArgs(['--map', '1', '--beyond'], null), /--beyond needs --from/);
  assert.throws(() => parseLab('{"beyond":1}'), /beyond/);
  // The grown start always has these rooms and its three homes.
  assert.equal(parseArgs(['--map', '1'], '{"from":"grown"}').from, 'grown');
  assert.throws(() => parseArgs(['--map', '1'], '{"from":"grown","beyond":true}'), /--beyond cannot be combined with --from grown/);
  assert.throws(() => parseArgs(['--map', '1'], '{"from":"grown","gcl":2}'), /needs --gcl 3 or more/);
  assert.throws(() => parseArgs(['--map', '1'], '{"from":"grown","wide":true}'), /wide/);
  assert.equal(parseArgs(['--map', '1', '--from', 'grown', '--gcl', '3'], null).gcl, 3);
  assert.deepEqual([gclOf('grown'), gclOf('live'), gclOf(null)], [3, null, null]);
  const cases = [['--map', '1', '--beyond'], ['--from', 'live'], ['--from', '--map', '1'], ['--map', '1', '--from', 'live', '--level', '5'], ['--map', '1', '--from', 'live', '--scenario', 'raid'], ['--map', '1', '--start-src', 'src'], ['--map', '1', '--from', 'grown', '--beyond'], ['--map', '1', '--from', 'grown', '--gcl', '2']];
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

test('"warmUp": "own" hands each side its own code for the warm-up, and says so', async (t) => {
  const value = (args, name) => args[args.indexOf(name) + 1];
  const { calls, lines } = await played(t, ['HEAD', '--map', '1'], { from: 'live', warmUp: 'own' });
  const runs = calls.filter((args) => args.includes('--from'));
  assert.equal(runs.length, 2);
  for (const args of runs) assert.equal(value(args, '--start-src'), value(args, '--src'));
  assert.notEqual(value(runs[0], '--src'), value(runs[1], '--src'));
  assert.ok(lines.some((l) => l.startsWith('each side ran for') && l.endsWith(', from live, each side after its own warm-up')));
  assert.ok(lines.some((l) => l.includes('title=Lab numbers') && l.includes('"warmUp":"own"')));
  t.mock.reset();
  // Several variants in one job: each its own.
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
  const pack = ['a', 'b'].map((name) => ({ name, commit }));
  const packed = (await played(t, ['HEAD', '--map', '1'], { from: 'live', warmUp: 'own', pack })).calls.filter((args) => args.includes('--from'));
  assert.equal(new Set(packed.map((args) => value(args, '--start-src'))).size, 3);
  for (const args of packed) assert.equal(value(args, '--start-src'), value(args, '--src'));
});

test('warmUp takes only "own", and needs from', () => {
  for (const bad of ['"base"', 'true', 'false', '""', 'null']) assert.throws(() => parseLab(`{"from":"live","warmUp":${bad}}`), /warmUp/, bad);
  assert.throws(() => parseArgs(['--map', '1'], '{"warmUp":"own"}'), /needs "from"/);
  assert.equal(parseArgs(['--map', '1'], '{"from":"grown","warmUp":"own"}').warmUp, 'own');
});

test('the live start goes with a market, by the level of its first home, and with nothing else that sets a start', async () => {
  const market = 'GH=20.563,mineral=0.292';
  assert.equal(parseArgs(['--map', '1'], JSON.stringify({ from: 'live', market })).market, market);
  assert.equal(marketLevel('live'), 6);
  assert.equal(marketLevel(null, 7), 7);
  assert.throws(() => checkStart({ from: 'grown', map: '1', market }), /market/);
  for (const key of ['level', 'stock', 'book', 'scenario', 'wide', 'deep', 'poor', 'reserved', 'lapse', 'contest', 'split', 'cores', 'raiders', 'leftovers']) {
    for (const from of key === 'raiders' ? ['grown'] : ['live', 'grown']) assert.throws(() => checkStart({ from, map: '1', market: from === 'live' && market, [key]: true }), new RegExp(key), `${from} ${key}`);
  }
  const bad = [['--market', 'GH=0'], ['--market', 'GH=1', '--book', '10'], ['--market', 'GH=1', '--bare']];
  for (const { err, stdout } of await Promise.all(bad.map((args) => run([path.join(ROOT, 'sim', 'run.cjs'), '--map', '1', '--from', 'live', ...args])))) {
    assert.equal(err && err.code, 2);
    assert.doesNotMatch(stdout, /RESULT/);
  }
});

test("the fees of the live start's market are those of #48, for both homes, and nothing is written into Memory", async () => {
  const out = JSON.parse((await runScript([path.join(__dirname, 'market.child.cjs')])).stdout.split('\n').find((l) => l.startsWith('OUT ')).slice(4));
  assert.deepEqual(out.errors, []);
  for (const home of ['W0N1', 'W0N0']) {
    assert.ok(Math.abs(out.fees[home].goods - 0.33) < 0.003, `${home} ${out.fees[home].goods}`);
    assert.ok(Math.abs(out.fees[home].mineral - 0.717) < 0.003, `${home} ${out.fees[home].mineral}`);
  }
  assert.equal(out.onlyTheMap, true, 'the far rooms are not in the world');
  assert.deepEqual(out.terminals, [FAR.goods, FAR.mineral].sort());
  assert.deepEqual(out.orders, { 'market-GH': FAR.goods, 'market-energy': FAR.goods, 'market-mineral': FAR.mineral });
  assert.deepEqual(out.market, { W0N1: { income: 12, next: 777 } });
});

test('the levels of the other homes of the start are noted, and a home claimed later is not one of them', () => {
  const growth = watchGrowth('A', [{ room: 'A', level: 5 }, { room: 'B', level: 4 }]);
  growth.read([{ room: 'A', level: 5 }, { room: 'B', level: 4 }], 10);
  assert.deepEqual(growth.others, {});
  growth.read([{ room: 'A', level: 6 }, { room: 'B', level: 5 }, { room: 'C', level: 1 }], 20);
  growth.read([{ room: 'A', level: 6 }, { room: 'B', level: 6 }, { room: 'C', level: 2 }], 30);
  assert.deepEqual(growth.others, { B: { 5: 20, 6: 30 } });
  assert.deepEqual(growth.result(), { levelAt: { 6: 20 }, roomsAt: { C: 20 } });
});

test('gcl and beyond reach both sides', async (t) => {
  const { calls } = await played(t, ['HEAD', '--map', '1'], { from: 'live', gcl: 3, beyond: true });
  const runs = calls.filter((args) => args.includes('--from'));
  assert.equal(runs.length, 2);
  for (const args of runs) assert.deepEqual([args.includes('--beyond'), args[args.indexOf('--gcl') + 1]], [true, '3']);
  // The raid is a colony from level 1.
  for (const args of calls.filter((a) => a.includes('--scenario'))) assert.equal(args.includes('--beyond'), false);
});

test('the grown start reaches both sides, without --beyond or --gcl', async (t) => {
  const { calls } = await played(t, ['HEAD', '--map', '1'], { from: 'grown' });
  const runs = calls.filter((args) => args.includes('--from'));
  assert.equal(runs.length, 2);
  for (const args of runs) assert.deepEqual([args[args.indexOf('--from') + 1], args.includes('--beyond'), args.includes('--gcl')], ['grown', false, false]);
});

test('--first-level changes the first home alone, and in a copy', () => {
  for (const [name, file] of [['live', data], ['grown', grown]]) {
    const before = JSON.stringify(file);
    for (const [level, progress] of [[7, 100000], [8, 0]]) {
      const start = readStart(name, '1', level);
      const [[first, home], ...rest] = Object.entries(start.homes);
      assert.deepEqual(home, { ...file.homes[first], level, progress });
      assert.deepEqual([first, ...rest.map(([room]) => room)], Object.keys(file.homes));
      assert.deepEqual(Object.fromEntries(rest), Object.fromEntries(Object.entries(file.homes).slice(1)));
      assert.deepEqual({ ...start, homes: null }, { ...file, homes: null });
    }
    assert.equal(JSON.stringify(readStart(name)), before);
  }
  assert.deepEqual([marketLevel('live', undefined, 7), marketLevel('live', undefined, 8), marketLevel('live')], [7, 8, 6]);
});

test('--first-level takes 7 or 8 and goes with --from only', async () => {
  assert.equal(parseArgs(['--map', '1', '--from', 'live', '--first-level', '8'], null).firstLevel, 8);
  assert.equal(parseArgs(['--map', '1'], '{"from":"grown","firstLevel":7}').firstLevel, 7);
  for (const value of ['6', '9', '', undefined, 'x', '7.0']) assert.throws(() => parseFirstLevel(value), /--first-level must be 7 or 8/, String(value));
  assert.throws(() => checkFirstLevel({ firstLevel: 7, from: null }), /--first-level needs --from/);
  assert.throws(() => parseArgs(['--map', '1'], '{"firstLevel":7}'), /--first-level needs --from/);
  assert.throws(() => parseLab('{"from":"live","firstLevel":"7"}'), /firstLevel in lab.json must be a number/);
  assert.throws(() => parseLab('{"from":"live","firstLevel":6}'), /firstLevel in lab.json must be 7 or 8/);
  await Promise.all(['run.cjs', 'compare.cjs', 'inspect.cjs'].map(async (tool) => {
    const { err, stderr } = await run([path.join(ROOT, 'sim', tool), '--map', '1', '--first-level', '7']);
    assert.equal(err && err.code, 2, tool);
    assert.match(stderr, /--first-level needs --from/, tool);
  }));
});

test('the first level reaches both sides, and the heading says so', async (t) => {
  const { calls, lines } = await played(t, ['HEAD', '--map', '1'], { from: 'grown', gcl: 3, firstLevel: 7 });
  const runs = calls.filter((args) => args.includes('--from'));
  assert.equal(runs.length, 2);
  for (const args of runs) assert.equal(args[args.indexOf('--first-level') + 1], '7');
  assert.ok(lines.some((l) => l.startsWith('each side ran for') && l.endsWith(', from grown, first home at level 7')));
});

test('a first home at level 7 starts with the extensions of the file and one spawn, though the warm-up had a site for a second', async () => {
  const { start, errors, second } = out(await runScript([path.join(__dirname, 'live.child.cjs'), SRC, '0', 'seven']));
  const things = (room, type) => start[room].map((o) => JSON.parse(o)).filter((o) => o.type === type);
  assert.deepEqual(second, { before: 1, after: 0 });
  const [controller] = things('W0N1', 'controller');
  assert.deepEqual([controller.level, controller.progress], [7, 100000]);
  assert.deepEqual([things('W0N1', 'spawn').length, things('W0N1', 'extension').length], [1, data.homes.W0N1.extensions]);
  assert.equal(things('W0N0', 'controller')[0].level, data.homes.W0N0.level);
  assert.deepEqual(errors, []);
});

test('swamp reaches both sides, and the heading says so', async (t) => {
  const { calls, lines } = await played(t, ['HEAD', '--map', '1'], { from: 'live', swamp: true });
  const runs = calls.filter((args) => args.includes('--from'));
  assert.equal(runs.length, 2);
  for (const args of runs) assert.ok(args.includes('--swamp'));
  assert.ok(lines.some((l) => l.startsWith('each side ran for') && l.endsWith(', from live, swamp')));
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

test('the warm-up pins every column of extensions, also one that a later version of the table adds', () => {
  const homes = { homes: { a: { level: 4, extensions: 7 }, b: { level: 5, extensions: 8 }, c: { level: 6, extensions: 9 } } };
  const { strategy } = startModules({ strategy: 'module.exports = { LEVELS: { 4: { extensions: 1, crowdedExtensions: 26, crowdedPoorExtensions: 20, minerWork: 5 }, 5: { extensions: 2 }, 6: { extensions: 3, crowdedExtensions: 26 } } };' }, homes);
  const module = { exports: {} };
  new Function('module', strategy)(module);
  const of = { 4: 7, 5: 8, 6: 9 };
  assert.deepEqual(module.exports.LEVELS, {
    4: { extensions: of[4], crowdedExtensions: of[4], crowdedPoorExtensions: of[4], minerWork: 5 },
    5: { extensions: of[5] },
    6: { extensions: of[6], crowdedExtensions: of[6] },
  });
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

const KEEPER_SEEDS = [...Array.from({ length: 30 }, (_, i) => String(i + 1)), '20261228'];

test('--keepers changes W2N1, adds W3N1 and leaves every other room byte for byte, with and without --beyond', () => {
  for (const beyond of [false, true]) {
    for (const seed of KEEPER_SEEDS) {
      const [plain, map] = [generateLive(seed, data, { beyond }), generateLive(seed, data, { beyond, keepers: true })];
      assert.equal(map.keepers, 'W2N1');
      assert.equal(plain.keepers, undefined);
      assert.deepEqual(Object.keys(map.rooms).filter((room) => !plain.rooms[room]), ['W3N1'], seed);
      const changed = Object.keys(plain.rooms).filter((room) => JSON.stringify(plain.rooms[room]) !== JSON.stringify(map.rooms[room]));
      assert.deepEqual(changed, ['W2N1'], `${seed} ${beyond}`);
      assert.deepEqual([map.spawn, map.homes], [plain.spawn, plain.homes]);
    }
  }
});

// The tiles a creep reaches from `start`, with a search of its own.
function reached({ terrain, objects }, start) {
  const taken = new Set(objects.map(({ x, y }) => y * 50 + x));
  const seen = new Set([start]);
  for (const at of seen) {
    for (const [dx, dy] of [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]]) {
      const [x, y] = [(at % 50) + dx, Math.floor(at / 50) + dy];
      if (x >= 0 && y >= 0 && x < 50 && y < 50 && terrain[y * 50 + x] !== '1' && !taken.has(y * 50 + x)) seen.add(y * 50 + x);
    }
  }
  return seen;
}

test('the keeper room of --from live has three sources, four lairs, no controller and exits to W1N1 and W3N1 only', () => {
  for (const seed of KEEPER_SEEDS) {
    const map = generateLive(seed, data, { keepers: true });
    const room = map.rooms.W2N1;
    assert.deepEqual(room.objects.map((o) => o.type).sort(), [...new Array(4).fill('keeperLair'), 'mineral', ...new Array(3).fill('source')], seed);
    const terrains = Object.fromEntries(Object.entries(map.rooms).map(([name, { terrain }]) => [name, terrain]));
    assert.deepEqual(roomsAround(terrains, 'W2N1').beside.sort(), ['W1N1', 'W3N1'], seed);
    // Both exits, and the same tiles on both sides of each.
    const column = (name, x) => Array.from({ length: 50 }, (_, y) => map.rooms[name].terrain[y * 50 + x]).join('');
    assert.equal(column('W2N1', 49), column('W1N1', 0), seed);
    assert.equal(column('W2N1', 0), column('W3N1', 49), seed);
    assert.match(column('W2N1', 0), /0/, seed);
    for (const line of [room.terrain.slice(0, 50), room.terrain.slice(49 * 50)]) assert.equal(line, '1'.repeat(50), seed);
    assert.deepEqual(map.rooms.W3N1.objects, []);
    const exit = (x) => Array.from({ length: 50 }, (_, y) => y * 50 + x).find((at) => room.terrain[at] !== '1');
    const walk = reached(room, exit(49));
    assert.ok(walk.has(exit(0)), seed);
    for (const { x, y } of room.objects.filter((o) => o.type === 'source')) {
      assert.ok([...walk].some((at) => Math.max(Math.abs((at % 50) - x), Math.abs(Math.floor(at / 50) - y)) === 1), seed);
    }
  }
});

test('--keepers goes with --from live, or --poor --deep, and not with --from grown', async () => {
  assert.doesNotThrow(() => checkKeepers({ keepers: true, from: 'live' }));
  assert.doesNotThrow(() => checkKeepers({ keepers: true, poor: true, deep: true }));
  assert.throws(() => checkKeepers({ keepers: true }), /--keepers needs --poor and --deep, or --from live/);
  assert.throws(() => checkKeepers({ keepers: true, poor: true, deep: true, split: true }), /--split/);
  assert.throws(() => checkStart({ from: 'grown', map: '1', keepers: true }), /--keepers cannot be combined with --from grown/);
  assert.doesNotThrow(() => checkStart({ from: 'live', map: '1', gcl: 3, beyond: true, keepers: true }));
  assert.equal(parseArgs(['--map', '1'], '{"from":"live","gcl":2,"keepers":true}').keepers, true);
  assert.equal(parseArgs(['--map', '1', '--from', 'live', '--keepers', '--beyond', '--swamp'], null).keepers, true);
  assert.throws(() => parseArgs(['--map', '1'], '{"from":"grown","keepers":true}'), /--from grown/);
  for (const script of ['run.cjs', 'inspect.cjs']) {
    const { err, stderr } = await run([path.join(ROOT, 'sim', script), '10', '--map', '1', '--from', 'grown', '--keepers']);
    assert.equal(err && err.code, 2, script);
    assert.match(stderr, /--keepers cannot be combined with --from grown/, script);
  }
});

test('keepers reaches both sides of a live-like start, and not the raid', async (t) => {
  const { calls } = await played(t, ['HEAD', '--map', '1'], { from: 'live', gcl: 2, keepers: true });
  const runs = calls.filter((args) => args.includes('--from'));
  assert.equal(runs.length, 2);
  for (const args of runs) assert.ok(args.includes('--keepers'));
  for (const args of calls.filter((a) => a.includes('--scenario'))) assert.equal(args.includes('--keepers'), false);
});

const draw = (seed, options) => generateLive(seed, data, { beyond: true, keepers: true, ...options });
const count = (terrain, tile) => [...terrain].filter((t) => t === tile).length;

test('--rough makes that share of the open tiles swamp and leaves walls, exits, objects and the spawn alone', () => {
  for (const seed of ['1', '2', '3']) {
    const plain = draw(seed);
    for (const share of [0.12, 0.18, 0.25, 0.5]) {
      const map = draw(seed, { rough: share });
      assert.deepEqual(map.homes, plain.homes);
      for (const [room, old] of Object.entries(plain.rooms)) {
        const now = map.rooms[room];
        const open = 2500 - count(old.terrain, '1');
        const got = count(now.terrain, '2') / open;
        assert.ok(Math.abs(got - Math.max(share, count(old.terrain, '2') / open)) <= 0.01, `${seed} ${room} ${share}: ${got}`);
        assert.deepEqual(now.objects, old.objects, room);
        const spawn = plain.homes.find((h) => h.room === room)?.spawn;
        const taken = new Set([...old.objects, ...(spawn ? [spawn] : [])].map(({ x, y }) => y * 50 + x));
        for (let i = 0; i < 2500; i++) {
          if (now.terrain[i] === old.terrain[i]) continue;
          const [x, y] = [i % 50, Math.floor(i / 50)];
          assert.deepEqual([old.terrain[i], now.terrain[i], taken.has(i), x % 49 === 0 || y % 49 === 0], ['0', '2', false, false], `${seed} ${room} ${x},${y}`);
        }
      }
    }
  }
});

test('--narrow leaves one free tile at each neighbor controller, reachable like every object and exit, and changes no other room', () => {
  for (const seed of ['1', '2', '3']) {
    const plain = draw(seed);
    const map = draw(seed, { narrow: true });
    for (const [room, old] of Object.entries(plain.rooms)) {
      const now = map.rooms[room];
      assert.deepEqual(now.objects, old.objects, room);
      if (!(room in data.neighbors)) {
        assert.equal(now.terrain, old.terrain, room);
        continue;
      }
      const taken = new Set(now.objects.map(({ x, y }) => `${x},${y}`));
      const wall = (x, y) => now.terrain[y * 50 + x] === '1';
      const beside = ({ x, y }) => [-1, 0, 1].flatMap((dx) => [-1, 0, 1].map((dy) => [x + dx, y + dy]))
        .filter(([a, b]) => (a !== x || b !== y) && a >= 0 && b >= 0 && a < 50 && b < 50);
      const controller = now.objects.find((o) => o.type === 'controller');
      const free = beside(controller).filter(([x, y]) => !wall(x, y) && !taken.has(`${x},${y}`));
      assert.equal(free.length, 1, `${seed} ${room}`);
      const exits = [];
      for (let i = 0; i < 2500; i++) if ((i % 50 % 49 === 0 || Math.floor(i / 50) % 49 === 0) && now.terrain[i] !== '1') exits.push([i % 50, Math.floor(i / 50)]);
      const seen = new Set([String(exits[0])]);
      const queue = [exits[0]];
      for (let head = 0; head < queue.length; head++) {
        for (const [x, y] of beside({ x: queue[head][0], y: queue[head][1] })) {
          if (seen.has(`${x},${y}`) || wall(x, y) || taken.has(`${x},${y}`)) continue;
          seen.add(`${x},${y}`);
          queue.push([x, y]);
        }
      }
      for (const tile of [free[0], ...exits]) assert.ok(seen.has(String(tile)), `${seed} ${room} ${tile}`);
      for (const o of now.objects) if (o !== controller) assert.ok(beside(o).some((t) => seen.has(String(t))), `${seed} ${room} ${o.type}`);
    }
  }
});

test('--rough and --narrow need --from live, and rough is a share from 0 to 0.5', () => {
  assert.doesNotThrow(() => checkTerrain({ rough: 0.25, narrow: true, from: 'live' }));
  assert.doesNotThrow(() => checkTerrain({ from: 'grown' }));
  for (const from of [null, undefined, 'grown']) {
    assert.throws(() => checkTerrain({ rough: 0, from }), /--rough needs --from live/);
    assert.throws(() => checkTerrain({ narrow: true, from }), /--narrow needs --from live/);
  }
  for (const [value, share] of [['0', 0], ['0.25', 0.25], ['.5', 0.5]]) assert.equal(parseRough(value), share);
  for (const value of ['-0.1', '0.6', '1', '25', '', 'x', undefined]) assert.throws(() => parseRough(value), /from 0 to 0.5/);
  for (const args of [['--rough', '0.2'], ['--narrow']]) {
    assert.throws(() => parseArgs(['--map', '1', ...args]), /needs --from live/);
    assert.throws(() => parseArgs(['--map', '1', '--from', 'grown', ...args]), /needs --from live/);
  }
  assert.deepEqual([parseLab('{"rough":0.2,"narrow":true}').rough, parseLab('{"narrow":true}').narrow], [0.2, true]);
  assert.throws(() => parseLab('{"rough":"0.2"}'), /rough in lab.json/);
  assert.throws(() => parseLab('{"rough":2}'), /rough in lab.json/);
  assert.throws(() => parseLab('{"narrow":1}'), /narrow in lab.json/);
});

test("the file's rough is the default of --from live, --rough wins over it, 0 turns it off, and grown takes none", () => {
  assert.equal(roughOf('live'), data.rough ?? 0);
  assert.equal(roughOf('live', 0), 0);
  assert.equal(roughOf('live', 0.3), 0.3);
  assert.equal(roughOf(null), 0);
  assert.deepEqual(draw('1', {}), generateLive('1', { ...data, rough: 0.25 }, { beyond: true, keepers: true }));
});

test('--rough and --narrow reach both sides, also --rough 0', async (t) => {
  const { calls, lines } = await played(t, ['HEAD', '--map', '1', '--rough', '0', '--narrow'], { from: 'live' });
  const runs = calls.filter((args) => args.includes('--from'));
  assert.equal(runs.length, 2);
  for (const args of runs) assert.deepEqual([args[args.indexOf('--rough') + 1], args.includes('--narrow')], ['0', true]);
  assert.ok(lines.some((l) => l.startsWith('each side ran for') && l.endsWith(', from live, rough 0, narrow')));
});

test('--detour leads to the rooms of --beyond by the highway south of them, and changes no room but those and the highway', () => {
  for (const seed of ['1', '2', '3']) {
    const plain = generateLive(seed, data);
    const drawn = mapOf(data, true, true);
    const map = generateLive(seed, drawn.data, { beyond: drawn.beyond });
    assert.deepEqual(Object.keys(map.rooms).filter((room) => !plain.rooms[room]).sort(), Object.keys(data.detour).sort());
    for (const [room, old] of Object.entries(plain.rooms)) if (room !== 'W0S2') assert.deepEqual(map.rooms[room], old, `${seed} ${room}`);
    // W0S1 has no way west, W1S1 none east: the exit tiles of that border are walls on both sides.
    const edge = (room, x) => Array.from({ length: 50 }, (_, y) => map.rooms[room].terrain[y * 50 + x]);
    assert.ok(edge('W0S1', 0).every((tile) => tile === '1') && edge('W1S1', 49).every((tile) => tile === '1'), seed);
    assert.ok(edge('W0S2', 0).includes('0') && edge('W1S2', 49).includes('0'), seed);
    for (const [room, { sources }] of Object.entries(data.detour)) assert.equal(map.rooms[room].objects.filter((o) => o.type === 'source').length, sources, room);
  }
  assert.deepEqual(mapOf(data, true), { data, beyond: true });
  assert.deepEqual(mapOf(grown, true, true), mapOf(grown));
});

test('--detour needs --from live and --beyond', () => {
  assert.doesNotThrow(() => checkDetour({ detour: true, beyond: true, from: 'live' }));
  assert.doesNotThrow(() => checkDetour({ from: 'grown' }));
  for (const opts of [{ from: 'live' }, { from: 'grown', beyond: true }, { beyond: true }]) assert.throws(() => checkDetour({ detour: true, ...opts }), /--detour needs --from live and --beyond/);
  assert.throws(() => parseArgs(['--map', '1', '--from', 'live', '--detour']), /--detour needs/);
  assert.equal(parseArgs(['--map', '1', '--from', 'live', '--beyond', '--detour'], null).detour, true);
  assert.equal(parseLab('{"detour":true}').detour, true);
  assert.throws(() => parseLab('{"detour":1}'), /detour in lab.json/);
});

test('--detour reaches both sides, and not the raid', async (t) => {
  const { calls, lines } = await played(t, ['HEAD', '--map', '1'], { from: 'live', gcl: 3, beyond: true, detour: true });
  const runs = calls.filter((args) => args.includes('--from'));
  assert.equal(runs.length, 2);
  for (const args of runs) assert.deepEqual([args.includes('--beyond'), args.includes('--detour')], [true, true]);
  for (const args of calls.filter((a) => a.includes('--scenario'))) assert.equal(args.includes('--detour'), false);
  assert.ok(lines.some((l) => l.startsWith('each side ran for') && l.endsWith(', from live and beyond, detour')));
});

test('--vacated goes with --from live --beyond only, and lab.json takes true or false', async () => {
  assert.equal(parseArgs(['--map', '1', '--from', 'live', '--gcl', '3', '--beyond', '--vacated'], null).vacated, true);
  assert.equal(parseLab('{"vacated":true}').vacated, true);
  assert.throws(() => parseArgs(['--map', '1', '--from', 'live', '--gcl', '3', '--vacated'], null), /--vacated needs --from live and --beyond/);
  assert.throws(() => parseLab('{"vacated":1}'), /vacated in lab.json must be true or false/);
  for (const tool of ['run.cjs', 'inspect.cjs']) {
    const { err } = await run([path.join(ROOT, 'sim', tool), '--map', '1', '--vacated']);
    assert.equal(err && err.code, 2, tool);
    assert.match(err.stderr || err.message, /--vacated needs --from live and --beyond/, tool);
  }
});

test('--vacated gives the rooms beyond with two sources an old owner, and stops without a look at one', () => {
  assert.deepEqual(vacatedRooms(data), ['W1S0', 'W2S1']);
  assert.deepEqual(vacatedRooms(data, true), ['W1S0', 'W2S1']);
  const memory = { scouting: { W1S0: { seen: 2990, sources: 2, made: 2990, way: ['W0N0'], distance: 90 } } };
  vacate(memory, ['W1S0'], 5000);
  assert.deepEqual(memory.scouting.W1S0, { seen: 2000, sources: 2, owner: 'Rival', level: 3 });
  assert.throws(() => vacate(memory, ['W2S1'], 3000), /no record of W2S1/);
});
