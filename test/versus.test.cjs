const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { run } = require('./child.cjs');
const { BOTS, download, main, parseArgs, report } = require('../sim/versus.cjs');
const { notice } = require('../tools/notice.cjs');
const { ErrorLog, isError, ownedState } = require('../sim/score.cjs');
const { controllerEnergy } = require('../sim/compare.cjs');

const SIM = path.join(__dirname, '..', 'sim');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'versus-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function node(...args) {
  // sim/score.cjs writes its result to its last argument. run() finds the file of sim/run.cjs itself.
  const result = path.basename(args[0]) === 'score.cjs' ? args.at(-1) : undefined;
  const { err, stdout, stderr } = await run(args, { result });
  if (err) throw new Error(stderr || err.message);
  return stdout;
}

// Plays this main.js through sim/score.cjs.
async function play(t, code, ticks) {
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, 'main.js'), code);
  await node(path.join(SIM, 'score.cjs'), dir, String(ticks), '1', path.join(dir, 'out.json'));
  return JSON.parse(fs.readFileSync(path.join(dir, 'out.json'), 'utf8'));
}

const side = (rcl, progress, extra = {}) => ({
  seed: '1', ticks: 500, rcl, progress, energy: controllerEnergy({ rcl, progress }), rooms: 1, creeps: 3, cpuMax: 5, errors: 0, errorKinds: [],
  history: [{ tick: 250, rcl: 1, progress: 10, energy: 10, rooms: 1 }, { tick: 500, rcl, progress, energy: controllerEnergy({ rcl, progress }), rooms: 1 }], ...extra,
});

test('a bot is scored on every room it owns: a reservation and a foreign room add nothing', () => {
  const home = 'W1N1';
  const controllers = [
    { room: home, user: 'us', level: 2, progress: 100 },
    { room: 'W2N1', user: 'us', level: 1, progress: 40 },
    { room: 'W3N1', user: null, reservation: { user: 'us' } },
    { room: 'W4N1', user: 'them', level: 3, progress: 900 },
  ];
  const state = ownedState(controllers, 'us', home);
  assert.equal(state.rooms, 2);
  assert.equal(state.rcl, 2);
  assert.equal(state.progress, 100);
  assert.equal(state.energy, controllerEnergy({ rcl: 2, progress: 100 }) + controllerEnergy({ rcl: 1, progress: 40 }));
});

test('a lost start room scores 0 for its level, and the other rooms still count', () => {
  const controllers = [
    { room: 'W1N1', user: 'them', level: 4, progress: 5 },
    { room: 'W2N1', user: 'us', level: 2, progress: 70 },
  ];
  const state = ownedState(controllers, 'us', 'W1N1');
  assert.deepEqual(state, { rcl: 0, progress: 0, energy: controllerEnergy({ rcl: 2, progress: 70 }), rooms: 1 });
  assert.deepEqual(ownedState([], 'us', 'W1N1'), { rcl: 0, progress: 0, energy: 0, rooms: 0 });
});

test('scored from the world, our colony gets the same result as run.cjs on every map of the bench', async (t) => {
  const dir = tempDir(t);
  await Promise.all(['1', '2', '3'].map(async (seed) => {
    const [ran, scored] = [path.join(dir, `run-${seed}.json`), path.join(dir, `score-${seed}.json`)];
    await Promise.all([
      node(path.join(SIM, 'run.cjs'), '750', '--map', seed, '--json', ran),
      node(path.join(SIM, 'score.cjs'), path.join(SIM, '..', 'src'), '750', seed, scored),
    ]);
    const pick = ({ ticks, rcl, progress, creeps, errors }) => ({ ticks, rcl, progress, creeps, errors });
    const [a, b] = [ran, scored].map((f) => pick(JSON.parse(fs.readFileSync(f, 'utf8'))));
    assert.ok(a.rcl > 1 || a.progress > 0, `seed ${seed}: nothing to compare yet`);
    assert.deepEqual(b, a, `seed ${seed}`);
    // From level 1, the run says when it reached level 2, to 10 ticks. Too short for a curve or a second room.
    const { levelAt, roomsAt, energyAt } = JSON.parse(fs.readFileSync(ran, 'utf8'));
    if (a.rcl > 1) assert.ok(levelAt['2'] > 0 && levelAt['2'] <= 750 && levelAt['2'] % 10 === 0, `seed ${seed}: ${JSON.stringify(levelAt)}`);
    else assert.equal(levelAt, undefined, `seed ${seed}`);
    assert.deepEqual([roomsAt, energyAt], [undefined, undefined], `seed ${seed}`);
  }));
});

test('a bot is scored without Memory.stats, and errors it catches or throws are counted', async (t) => {
  const [caught, thrown] = await Promise.all([
    play(t, "module.exports.loop = () => { try { null.x; } catch (e) { console.log(Game.time + ' Brain Exception', e.stack); } };", 20),
    play(t, "module.exports.loop = () => { throw new TypeError('broken'); };", 20),
  ]);
  for (const result of [caught, thrown]) {
    assert.equal(result.rcl, 1);
    assert.equal(result.progress, 0);
    assert.equal(result.errors, 20);
    assert.equal(result.errorKinds.length, 1);
  }
  assert.match(caught.errorKinds[0].error, /^Brain Exception TypeError/);
  assert.match(thrown.errorKinds[0].error, /broken/);
});

test('only lines that report an error count as one', () => {
  for (const line of ['ERROR spawning: x', '12 Brain Exception TypeError: x', 'ReferenceError: a is not defined', 'Error: no']) assert.ok(isError(line), line);
  for (const line of ['12 W0N1 harvest returned ERR_BUSY', 'Setting misplacedSpawn', 'no errors']) assert.ok(!isError(line), line);
  const log = new ErrorLog();
  log.add(5, '5 Exception a\n at b\n at c');
  log.add(6, 'Error: other');
  log.add(9, '9 Exception a\n at b\n at d');
  assert.equal(log.total, 3);
  assert.deepEqual(log.list()[0], { error: 'Exception a | at b', count: 2, first: 5, last: 9 });
});

test('the HTML codes the engine puts in console lines are decoded, once', () => {
  const log = new ErrorLog();
  log.add(1, 'TypeError: reading &#x27;spawn&#x27; of &#x3C;x&#x3E; &#x26;#x27;');
  assert.equal(log.list()[0].error, "TypeError: reading 'spawn' of <x> &#x27;");
});

test('the arguments: a known bot, and the options of compare', () => {
  assert.deepEqual(parseArgs(['tooangel']), { bot: 'tooangel', ticks: 1500, map: '1', jsonOut: null });
  assert.deepEqual(parseArgs(['--ticks', '50', '--map', '7', 'tooangel', '--json', 'x.json']), { bot: 'tooangel', ticks: 50, map: '7', jsonOut: 'x.json' });
  for (const bad of [[], ['nobody'], ['constructor'], ['tooangel', 'tooangel'], ['tooangel', '--ticks', '0'], ['tooangel', '--ticks=5'], ['tooangel', '--map'], ['tooangel', '--map', '--json']]) {
    assert.throws(() => parseArgs(bad), JSON.stringify(bad));
  }
  for (const { commit } of Object.values(BOTS)) if (commit) assert.match(commit, /^[0-9a-f]{40}$/);
});

test('the pinned commit is downloaded, not the newest one', async (t) => {
  const repo = tempDir(t);
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
  git('init', '--quiet');
  git('config', 'uploadpack.allowAnySHA1InWant', 'true');
  fs.mkdirSync(path.join(repo, 'src'));
  const commits = ['old', 'new'].map((text) => {
    fs.writeFileSync(path.join(repo, 'src', 'main.js'), text);
    git('add', '.');
    git('commit', '--quiet', '-m', text);
    return git('rev-parse', 'HEAD');
  });
  const src = await download({ url: repo, commit: commits[0], src: 'src' }, path.join(tempDir(t), 'bot'));
  assert.equal(fs.readFileSync(path.join(src, 'main.js'), 'utf8'), 'old');
});

test('a failed download says so, exits 2, plays nothing and leaves no temp folder', async (t) => {
  const error = t.mock.method(console, 'error', () => {});
  let used;
  const fetchBot = (bot, dir) => {
    used = dir;
    return download({ ...bot, url: path.join(dir, 'missing') }, dir);
  };
  assert.equal(await main(['tooangel'], { fetchBot, playSide: () => assert.fail('it played') }), 2);
  assert.match(error.mock.calls[0].arguments[0], /could not download .*missing at dc97bf4/);
  assert.equal(fs.existsSync(path.dirname(used)), false);
});

test('both sides get the same map and ticks, and losing is not a failure', async (t) => {
  const log = t.mock.method(console, 'log', () => {});
  const played = [];
  const deps = {
    fetchBot: async () => '/bot/src',
    playSide: async (name, src, { ticks, map }) => {
      played.push([ticks, map]);
      return src === '/bot/src' ? side(2, 900) : side(2, 100);
    },
  };
  assert.equal(await main(['tooangel', '--ticks', '500', '--map', '7'], deps), 0);
  assert.deepEqual(played, [[500, '7'], [500, '7']]);
  assert.match(log.mock.calls[0].arguments[0], /total controller energy +1,100 +300 +-800\n[^]*WINNER: tooangel/);
  assert.equal(await main(['tooangel'], { ...deps, playSide: async () => null }), 1);
});

// sim/score.cjs dies from SIGSEGV where `patch` says, as the engine sometimes does in its shutdown.
for (const [when, patch, code, said] of [
  ['in the shutdown, after its result was written, counts', 'InProcessServer.prototype.stop', 0, /our colony: died from SIGSEGV after the result was written, so in the shutdown; its result counts/],
  ['before its result was written fails', 'InProcessServer.prototype.tick', 1, /our colony did not finish: died from SIGSEGV before the result was written/],
]) {
  test(`a score run that dies ${when}`, async (t) => {
    const log = t.mock.method(console, 'log', () => {});
    const error = t.mock.method(console, 'error', () => {});
    const dir = tempDir(t);
    fs.writeFileSync(path.join(dir, 'main.js'), 'module.exports.loop = () => {};');
    const preload = path.join(dir, 'crash.cjs');
    fs.writeFileSync(preload, `if (require('path').basename(process.argv[1] || '') === 'score.cjs') {
  const { InProcessServer } = require(${JSON.stringify(path.join(SIM, 'server.cjs'))});
  ${patch} = () => process.kill(process.pid, 'SIGSEGV');
}`);
    const before = process.env.NODE_OPTIONS;
    t.after(() => { if (before === undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS = before; });
    process.env.NODE_OPTIONS = `--require ${JSON.stringify(preload)}`;
    assert.equal(await main(['tooangel', '--ticks', '20'], { fetchBot: async () => dir }), code);
    assert.match(error.mock.calls.map((c) => c.arguments[0]).join('\n'), said);
    assert.equal(log.mock.callCount() > 0, code === 0);
  });
}

test('the rooms line reaches the notice', () => {
  const text = report('tooangel', side(1, 50), side(2, 100)).join('\n');
  assert.match(notice('Versus', text), /%0Arooms owned +\d/);
});

test('the report shows progress over time and the errors', () => {
  const errors = { errors: 2, errorKinds: [{ error: 'TypeError: x', count: 2, first: 3, last: 9 }] };
  const text = report('tooangel', side(1, 50, errors), side(2, 100)).join('\n');
  assert.match(text, /tick 250 +10 +10\ntick 500 +50 +300/);
  assert.match(text, /errors of tooangel.*\n2x, ticks 3 to 9: TypeError: x/);
  assert.match(text, /WINNER: our colony/);
  assert.match(report('tooangel', side(2, 1), side(2, 1)).join('\n'), /DRAW/);
});
