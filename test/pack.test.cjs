// Several variants in one lab job: what sim/compare.cjs plays and says, and what tools/lab.cjs pushes and reads.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { LAB_PACK_TITLE, LAB_TITLE, STOP_AFTER, labNotice, main, packNotices, parseLab, rowsNotice, runPool } = require('../sim/compare.cjs');
const { LIMIT, cannotPack, capacity, commit, estimate, join, mainBranch, packRows, packSide, parsePack, parseRows, partOf, planJobs, planReplace, planStop, queueTable, simulators, spread, status, table, tooLong, withMain } = require('../tools/lab.cjs');
const { MAX_BYTES, MAX_NOTICES } = require('../tools/notice.cjs');

const HEAD = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: path.join(__dirname, '..'), encoding: 'utf8' }).trim();
const result = (controllerEnergy, extra = {}) => ({ ticks: 20000, rcl: 5, progress: 1, controllerEnergy, pass: true, creeps: 40, cpuMax: 15, actionsPerTick: 40.5, movesPerTick: 20, cpuMean: 12, bucketMin: 9000, lowBucketTicks: 0, remoteRaids: 3, closedTicks: 100, lateMinerTicks: 5, ...extra });
const packOf = (...names) => names.map((name) => ({ name, commit: HEAD }));
// The text of a workflow command, as GitHub shows it.
const textOf = (line) => line.slice(line.indexOf('::', 2) + 2).replace(/%0A/g, '\n').replace(/%0D/g, '\r').replace(/%25/g, '%');

// Plays compare with a simulator that answers by side ('base', 'v0', ...), start and raid. Null does not finish.
async function played(t, lab, answer) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const [out, labFile] = [path.join(dir, 'out.json'), path.join(dir, 'lab.json')];
  fs.writeFileSync(labFile, JSON.stringify(lab));
  const calls = [];
  const spawn = async (cmd, args) => {
    const at = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
    const file = path.basename(at('--json'), '.json');
    const raid = file.startsWith('raid-');
    const call = { side: raid ? file.slice(5) : file.split('-')[0], start: Number(at('--late') || 0), raid };
    calls.push(call);
    const run = answer(call);
    if (!run) return { status: 1, stdout: '' };
    fs.writeFileSync(at('--json'), JSON.stringify(run));
    return { status: 0, stdout: `RESULT ${JSON.stringify(run)}\n` };
  };
  const log = t.mock.method(console, 'log', () => {});
  const error = t.mock.method(console, 'error', () => {});
  const code = await main(['HEAD', '--map', '1', '--json', out], spawn, labFile, {});
  const lines = log.mock.calls.map((c) => c.arguments[0]);
  log.mock.restore();
  error.mock.restore();
  const notices = lines.filter((l) => l.startsWith('::'));
  return { code, calls, notices, entries: parsePack(notices.map(textOf)), json: fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : null };
}
const row = (names, extra = {}) => ({ name: names.join('_'), pack: names, state: 'done', ticks: 20000, maps: [1], ...extra });
const scoresOf = { base: 1000, v0: 1100, v1: 900, v2: 1003 };

test('a pack plays main, every variant and all their raids, and each row is what a branch of its own would say', async (t) => {
  const answer = ({ side, raid }) => result(raid ? 70 + scoresOf[side] : scoresOf[side], { remote: { W1N1: [1, 2, 3, 0, 0, 0, 0] } });
  const found = await played(t, { pack: packOf('a', 'b', 'c') }, answer);
  assert.equal(found.code, 0);
  assert.deepEqual(found.calls.map((c) => `${c.side}${c.raid ? ' raid' : ''}`).sort(), ['base', 'base raid', 'v0', 'v0 raid', 'v1', 'v1 raid', 'v2', 'v2 raid']);
  assert.ok(found.notices.every((l) => l.startsWith(`::notice title=${LAB_PACK_TITLE}::`)));
  // The workflow reads these.
  assert.deepEqual([found.json.baseEnergy, found.json.headEnergy, found.json.head.pass], [1000, 1100, true]);
  const rows = packRows(row(['a', 'b', 'c']), [found.entries]);
  assert.deepEqual(rows.map((r) => [r.name, r.lab.main, r.lab.average, r.lab.change, r.lab.healthy, r.lab.better]), [['a', 1000, 1100, 10, true, true], ['b', 1000, 900, -10, false, false], ['c', 1000, 1003, 0.3, true, true]]);
  // Digit for digit the table of three branches.
  const apart = ['v0', 'v1', 'v2'].map((side, i) => {
    const line = labNotice({ map: '1', base: answer({ side: 'base' }), head: answer({ side }), raid: { base: answer({ side: 'base', raid: true }), head: answer({ side, raid: true }) } });
    const { ...lab } = rows[i].lab;
    return { name: 'abc'[i], state: 'done', lab, numbers: [JSON.parse(textOf(line))] };
  });
  assert.equal(table(rows), table(apart));
});

test('variants alone from several starts have means, scores and no main of their own', async (t) => {
  const found = await played(t, { pack: packOf('a', 'b'), alone: true, starts: [0, 3] }, ({ side, start, raid }) => result(raid ? 70 : scoresOf[side] + start));
  assert.deepEqual(found.calls.filter((c) => c.side === 'base'), []);
  assert.equal(found.calls.length, 6);
  const shared = { state: 'done', ...packSide('b', [found.entries], { ticks: 20000, maps: [1] }) };
  const [a] = packRows(row(['a', 'b'], { alone: true, main: 'lab/main/x' }), [found.entries], shared);
  assert.deepEqual([a.lab.average, a.lab.main, a.numbers[0].variant.scores, a.numbers[0].main.scores], [1102, 902, [1100, 1103], [900, 903]]);
  // Main still plays: the variants' own numbers, and no change.
  const text = table(packRows(row(['a', 'b'], { alone: true, main: 'lab/main/x' }), [found.entries], { state: 'running' }));
  assert.match(text, /^a +20,000 x2 +- +1,102 +1,102 +- /m);
  assert.match(text, /a: no change shown, because main's run \(lab\/main\/x\) is still running/);
});

test('a variant that crashes says so, and the others are complete', async (t) => {
  // The first one is the one that the workflow's own result is about.
  for (const bad of ['v0', 'v1']) {
    const found = await played(t, { pack: packOf('a', 'b', 'c') }, ({ side }) => (side === bad ? null : result(scoresOf[side])));
    // The workflow's own result is about the first one: without it the map failed.
    assert.deepEqual([found.code, Boolean(found.json)], bad === 'v0' ? [2, false] : [1, true]);
    const rows = packRows(row(['a', 'b', 'c']), [found.entries]);
    const text = table(rows);
    const name = bad === 'v0' ? 'a' : 'b';
    assert.match(text, new RegExp(`^${name}: did not finish on map 1 \\(failed: exit 1\\)$`, 'm'));
    assert.equal(rows.filter((r) => r.lab && r.lab.main === 1000 && r.lab.healthy !== undefined).length, 2);
  }
});

test('a variant that crashes on one of two maps keeps the other, and is not healthy', async (t) => {
  const good = await played(t, { pack: packOf('a', 'b') }, ({ side }) => result(scoresOf[side]));
  const bad = await played(t, { pack: packOf('a', 'b') }, ({ side }) => (side === 'v0' ? null : result(scoresOf[side])));
  const [a, b] = packRows(row(['a', 'b'], { maps: [1, 2] }), [good.entries, bad.entries]);
  assert.deepEqual([a.lab.failed, a.lab.average, a.lab.healthy, b.lab.failed], [[2], 1100, false, []]);
  assert.match(table([a, b]), /a: did not finish on map 2 \(failed: exit 1\)/);
  // A job that was killed says nothing at all.
  assert.match(table(packRows(row(['a', 'b'], { maps: [1, 2] }), [good.entries, []])), /b: did not finish on map 2 \(its job has no result\)/);
});

test('main that crashes takes only the changes along', async (t) => {
  const found = await played(t, { pack: packOf('a', 'b') }, ({ side }) => (side === 'base' ? null : result(scoresOf[side])));
  assert.deepEqual([found.code, found.json], [2, null]);
  const rows = packRows(row(['a', 'b']), [found.entries]);
  assert.deepEqual(rows.map((r) => [r.lab.average, r.lab.main, r.lab.change, r.lab.healthy]), [[1100, undefined, undefined, undefined], [900, undefined, undefined, undefined]]);
  assert.match(table(rows), /a: no change shown, because main's run \(in the same job\)/);
});

test('a raid that was not played to its end is no pass', async (t) => {
  const found = await played(t, { pack: packOf('a', 'b') }, ({ side, raid }) => (raid && side === 'v0' ? null : result(scoresOf[side], raid && side === 'v1' ? { pass: false } : {})));
  const [a, b] = packRows(row(['a', 'b']), [found.entries]);
  assert.deepEqual([a.lab.healthy, a.lab.better, b.lab.healthy], [undefined, undefined, false]);
  assert.match(table([a, b]), /a: the raid was not played to its end on map 1/);
});

test('a bad pack exits before anything runs', () => {
  for (const pack of [[], packOf('a', 'a'), packOf('a', 'b', 'c', 'd', 'e'), [{ name: 'a' }], [{ name: 'A_b', commit: HEAD }], [{ name: 'a', commit: 'main' }], 'a']) {
    assert.throws(() => parseLab(JSON.stringify({ pack })), /pack in lab\.json/, JSON.stringify(pack));
  }
  assert.throws(() => parseLab(JSON.stringify({ pack: packOf('a'), scenario: 'siege' })), /siege/);
});

test('when the time is up, what runs is ended, what waits is not played, and the rest counts', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  t.mock.method(os, 'availableParallelism', () => 2);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stop-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const jobs = ['fast', 'slow', 'slow', 'late'].map((srcDir, i) => ({ label: srcDir, srcDir, jsonFile: path.join(dir, `${i}.json`) }));
  const spawn = (cmd, args, { signal }) => new Promise((resolve) => {
    if (args.includes('fast')) {
      fs.writeFileSync(args[args.indexOf('--json') + 1], '{"pass":true}');
      resolve({ status: 0, stdout: 'RESULT {"pass":true}\n' });
    } else signal.addEventListener('abort', () => resolve({ status: 'ABORT_ERR', signal: null, stdout: '' }));
  });
  assert.deepEqual(await runPool(jobs, 100, spawn, Date.now, Date.now(), 50), [{ pass: true }, null, null, null]);
  assert.equal(jobs[0].why, undefined);
  assert.match(jobs[1].why, /^stopped, because the time/);
  assert.match(jobs[3].why, /^not played, because the time/);
});

// As large as three rooms over 40,000 ticks make them: 46 rows, 13 roles, 14 remote rooms, 40 points of the curve.
const ROLES = ['attacker', 'builder', 'carrier', 'claimer', 'explorer', 'fighter', 'harvester', 'hauler', 'miner', 'remoteHauler', 'remoteMiner', 'reserver', 'upgrader'];
const ROOMS = ['E58S49', 'E57S49', 'W1S0'];
const large = (name, i) => {
  const rows = Array.from({ length: 46 }, (_, k) => ({ tick: 860 * (k + 1), creeps: 90 + (k % 9), roles: Object.fromEntries(ROLES.map((role, r) => [role, 10 + ((k + r) % 9)])), homes: Object.fromEntries(ROOMS.map((room) => [room, { level: 6, energy: 2300, capacity: 2300, controller: 25000 + k + i }])) }));
  const numbers = { ...Object.fromEntries(Array.from({ length: 36 }, (_, k) => [`someNumber${k}`, 12345.678])), buildings: Object.fromEntries(Array.from({ length: 12 }, (_, k) => [`structure${k}`, 40])), scores: [2670576 + i, 2670577, 2670578] };
  return {
    name,
    numbers: { map: '20261228', starts: [0, 3, 7], alone: true, variant: numbers, pass: true, raid: true },
    curve: { map: '20261228', step: 1000, variant: { energy: Array.from({ length: 40 }, (_, k) => 2000000 + 68000 * k), built: Array.from({ length: 40 }, (_, k) => 100000 + 6000 * k) } },
    remote: { map: '20261228', variant: Object.fromEntries(Array.from({ length: 14 }, (_, k) => [`E5${k}S49`, [2, 199999.667, 12345.333, 1234.667, 1234.333, 1234.667, 1234.333]])) },
    raiders: [],
    rows,
  };
};

test('four sides at their largest fit into the notices of a step, and only rows give way', () => {
  const sides = [null, 'a'.repeat(31), 'b'.repeat(31), 'c'.repeat(31)].map(large);
  const lines = packNotices('20261228', sides);
  assert.ok(lines.length <= MAX_NOTICES);
  assert.ok(lines.every((l) => Buffer.byteLength(l) <= MAX_BYTES));
  // GitHub may give them in any order.
  for (const order of [lines, [...lines].reverse()]) {
    const entries = parsePack(order.map(textOf));
    assert.equal(entries.length, 16);
    assert.ok(!entries.some((e) => e.missing));
    for (const side of sides) {
      const own = (title) => entries.find((e) => e.name === side.name && e.title === title).body;
      assert.deepEqual(own(LAB_TITLE), side.numbers);
      assert.deepEqual([own('Lab curve'), own('Lab remote')], [side.curve, side.remote]);
      const rows = own('Lab rows');
      assert.equal(rows.rows.length + rows.left, 46);
      assert.ok(rows.rows.length >= 12, `${rows.rows.length} rows`);
      assert.equal(parseRows([JSON.stringify(rows)]).length, 1);
    }
  }
  // Alone it says the same as before.
  assert.ok(Buffer.byteLength(rowsNotice('1', 'main', sides[0].rows)) <= 4000);
});

test('what finds no room is named, and never the numbers', () => {
  const raiders = Array.from({ length: 30 }, (_, k) => `raider came: ${k} ${'x'.repeat(80)}`);
  const lines = packNotices('1', [null, 'a', 'b', 'c'].map((name, i) => ({ ...large(name, i), raiders: [...raiders, ...raiders] })));
  assert.ok(lines.length <= MAX_NOTICES && lines.every((l) => Buffer.byteLength(l) <= MAX_BYTES));
  const entries = parsePack(lines.map(textOf));
  assert.equal(entries.filter((e) => e.title === LAB_TITLE).length, 4);
  const { missing } = entries.find((e) => e.missing);
  assert.ok(missing.length && missing.every(([, title]) => title !== LAB_TITLE));
  // Said or named, each exactly once.
  assert.equal(entries.filter((e) => e.title).length + missing.length, 20);
  assert.match(packSide('a', [entries], { ticks: 1, maps: [1] }).notes.join(), /no room in the notices for Raiders of map 1/);
});

test('a pack finds its map jobs by lab.json, as its notice lacks a map that failed', () => {
  const job = (id, name, conclusion = 'success') => ({ id, name, status: 'completed', conclusion, started_at: '2026-12-31T00:00:00Z' });
  const runs = [job(1, 'Plan'), job(2, 'Map 1'), job(3, 'Map 2', 'failure'), job(4, 'Lab result')];
  const ids = (notice, maps) => status(runs, () => notice, maps).jobs.map((j) => j?.id);
  assert.deepEqual(ids({ maps: [{ map: 1 }], failed: [2] }, [1, 2]), [2, 3]);
  assert.deepEqual(ids(null, [1, 2]), [2, 3]);
  // The notice of a map that failed says why.
  assert.deepEqual(ids({ maps: [{ map: 1 }], failed: [2] }), [2, 3]);
  assert.deepEqual(ids(null), []);
});

test('commits that could not share a job are refused, with the reason', () => {
  const item = (name, extra = {}) => ({ name, base: 'aaaaaaaaaa', ids: ['1', '2', '3', '4', '5'], lab: {}, packs: true, ...extra });
  assert.equal(cannotPack([item('a'), item('b', { lab: { ticks: 20000, starts: [0] } })]), null);
  for (const [other, why] of [
    [{ base: 'bbbbbbbbbb' }, /different commits of main \(aaaaaaaa and bbbbbbbb\)/],
    [{ ids: ['9', '2', '3', '4', '5'] }, /different simulators \(sim\)/],
    [{ lab: { ticks: 5000 } }, /different settings/],
    [{ lab: { alone: true } }, /different settings/],
    [{ lab: { scenario: 'siege' } }, /b is a siege/],
    [{ packs: false }, /simulator of b is from before.*take main in first/],
  ]) assert.match(cannotPack([item('a'), item('b', other)]), why);
});

test('variants are spread evenly over as few jobs as they need', () => {
  const sizes = (count, most) => spread(Array.from({ length: count }, (_, i) => i), most).map((g) => g.length);
  assert.deepEqual([sizes(6, 3), sizes(4, 3), sizes(5, 4), sizes(3, 3), sizes(1, 3), sizes(7, 3).sort()], [[3, 3], [2, 2], [3, 2], [3], [1], [2, 2, 3]]);
  assert.deepEqual(spread([1, 2, 3, 4, 5], 2).flat(), [1, 2, 3, 4, 5]);
});

test('the estimate covers the slowest jobs that were seen, and refuses what they say does not fit', () => {
  const live = (gcl, ticks, extra = {}) => ({ from: 'live', beyond: true, gcl, ticks, ...extra });
  // [lab.json, simulators, minutes of the slowest such job]
  for (const [lab, runs, seen] of [
    [live(3, 40000), 1, 35.2], [live(3, 40000), 2, 39], [live(3, 20000), 3, 21.8], [live(2, 20000), 1, 13.8], [live(2, 20000), 2, 18.2], [{ from: 'grown' , ticks: 10000 }, 3, 13.9], [live(2, 40000), 2, 25.1],
    [{ from: 'live', ticks: 40000 }, 3, 34.6], [{ from: 'grown', ticks: 20000 }, 2, 20.2], [{ level: 5, gcl: 2, wide: true, deep: true }, 2, 17],
    [{ level: 5, gcl: 3, wide: true, ticks: 40000 }, 2, 29.8], [{ level: 5, gcl: 2, poor: true, deep: true, ticks: 40000 }, 3, 19.5],
    [{ level: 5, gcl: 2, poor: true, deep: true, keepers: true, ticks: 40000 }, 3, 23.6], [{ level: 4, gcl: 2, contest: 1000, ticks: 12000 }, 3, 8.2],
  ]) {
    const { minutes, as } = estimate(lab, runs);
    assert.ok(as && minutes >= seen && minutes <= 1.9 * seen + 3, `${JSON.stringify(lab)}: ${minutes} for ${seen}`);
  }
  assert.deepEqual([simulators({}), simulators({ alone: true, starts: [0, 3, 7] }), simulators({ pack: packOf('a', 'b', 'c') })], [2, 3, 4]);
  // One start: three variants with main. Never more than four alone.
  assert.equal(capacity(live(2, 20000), false), 3);
  assert.equal(capacity({ alone: true, ticks: 1000 }, true), 4);
  assert.equal(capacity(live(3, 40000), false), 0);
  // What was never timed counts as the slowest.
  assert.deepEqual([estimate({ book: 1000 }).as, estimate({ book: 1000 }).minutes], [null, estimate(live(3, 20000)).minutes]);

  const starts = live(3, 40000, { starts: [0, 3, 7] });
  assert.equal(capacity(starts, true), 0);
  assert.match(tooLong(live(3, 90000), true), /Up to 44,000 ticks fit/);
  const { play, minutes } = estimate(live(3, 44000, { alone: true }));
  assert.ok(play <= STOP_AFTER / 60000 && minutes <= LIMIT);
});

// lab/7/farext: main beside it, and two of its three maps were stopped.
const FAREXT = { ticks: 40000, from: 'live', gcl: 3, beyond: true, detour: true, warmUp: 'own' };

test('a job whose runs the clock would stop is refused, and the variant alone fits', () => {
  assert.equal(planJobs(FAREXT, 1), null);
  assert.match(tooLong(FAREXT, false), /40 minutes, and all are ended after 38\. Put "alone": true into lab\.json/);
  assert.deepEqual(planJobs({ ...FAREXT, alone: true }, 1), { alone: true, parts: [null], groups: [[0]] });
});

test('starts that do not fit into one job are split, each part alone, and the variants after them', () => {
  const starts = [0, 3, 7];
  assert.deepEqual(planJobs({ ...FAREXT, starts }, 1), { alone: true, parts: [[0], [3], [7]], groups: [[0]] });
  assert.deepEqual(planJobs({ ...FAREXT, starts }, 2).groups, [[0], [1]]);
  // Asked for, so it is not split: each part would play main beside it.
  assert.equal(planJobs({ ...FAREXT, starts, alone: false }, 1), null);
  assert.match(tooLong({ ...FAREXT, starts, alone: false }, false), /"alone": true/);
  assert.deepEqual(planJobs({ ...FAREXT, ticks: 20000, starts }, 1).parts, [null]);
  assert.deepEqual(planJobs({ ...FAREXT, ticks: 33000, starts }, 1).parts, [[0, 3], [7]]);
  assert.equal(planJobs({ ...FAREXT, ticks: 90000, starts }, 1), null);
  assert.deepEqual(['far', 'far.s3', 'a_b.s0-3'].map(partOf), [null, [3], [0, 3]]);
  // A part shares main's run only with the same starts, and allStarts changes nothing about it.
  const of = (lab) => mainBranch('a'.repeat(40), { ...FAREXT, ...lab }, ['x']);
  assert.notEqual(of({ starts: [0] }), of({ starts: [3] }));
  assert.equal(of({ starts: [3], allStarts: starts }), of({ starts: [3] }));
});

test('the plain name means all parts, and a push with other starts replaces them', () => {
  const branches = ['far.s0', 'far.s3', 'far.s7', 'near'];
  assert.deepEqual(planStop('7', ['far'], branches), { stop: ['far.s0', 'far.s3', 'far.s7'] });
  const there = branches.map((name) => ({ name }));
  assert.deepEqual(planReplace('7', ['far'], ['far.s0', 'far.s3', 'far.s7'], there), { replaced: [] });
  assert.deepEqual(planReplace('7', ['far'], ['far.s0', 'far.s3'], there), { replaced: ['far.s7'] });
  assert.deepEqual(planReplace('7', ['far'], ['far'], there), { replaced: ['far.s0', 'far.s3', 'far.s7'] });
  assert.deepEqual(planReplace('7', ['near'], ['near.s0', 'near.s3'], there), { replaced: ['near'] });
  // A stopped part would look like one of today's.
  assert.deepEqual(planReplace('7', ['far'], ['far'], [{ name: 'far.s0', stopped: true }, { name: 'far.s3', stopped: true, replaced: true }]), { replaced: ['far.s0'] });
  assert.match(planReplace('7', ['a'], ['a.s0'], [{ name: 'a_b' }]).refuse, /lab\/7\/a_b already has a variant a/);
  assert.match(planReplace('7', ['a', 'c'], ['a_c'], [{ name: 'a' }]).refuse, /already has a variant a/);
});

test('stop needs the names of all variants of a job', () => {
  const branches = ['a_b_c', 'd', 'e'];
  assert.deepEqual(planStop('7', ['d'], branches), { stop: ['d'] });
  assert.deepEqual(planStop('7', ['c', 'a', 'b', 'e'], branches), { stop: ['a_b_c', 'e'] });
  assert.match(planStop('7', ['b', 'd'], branches).refuse, /nothing was stopped: a, c would go with it.*lab -- 7 stop b d a c$/);
  assert.match(planStop('7', ['x'], branches).refuse, /there is no lab\/7\/x/);
});

test('queue lists the jobs of all issues, the longest wait first, and reads what they play', () => {
  const now = Date.parse('2026-12-31T10:00:00Z');
  const at = (minutes) => new Date(now - minutes * 60000).toISOString();
  const runs = { queued: [{ id: 1, name: 'Lab', head_branch: 'lab/7/a_b', head_sha: 's1' }, { id: 3, name: 'Compare', head_branch: 'rt/9-x', head_sha: 's3' }], in_progress: [{ id: 1, name: 'Lab', head_branch: 'lab/7/a_b', head_sha: 's1' }, { id: 2, name: 'Lab', head_branch: 'lab/8/old', head_sha: 's2' }] };
  const jobs = {
    1: [{ name: 'Plan', status: 'completed' }, { name: 'Map 1', status: 'in_progress', created_at: at(20), started_at: at(5) }, { name: 'Map 2', status: 'queued', created_at: at(20) }],
    2: [{ name: 'Map 3', status: 'queued', created_at: at(31) }],
    3: [{ name: 'Compare with main', status: 'queued', created_at: at(2) }],
  };
  const api = (url) => {
    const run = /runs\/(\d+)\/jobs/.exec(url);
    return JSON.stringify(run ? { jobs: jobs[run[1]] } : { workflow_runs: runs[/status=(\w+)/.exec(url)[1]] });
  };
  const files = { s1: { pack: packOf('a', 'b') }, s2: { alone: true } };
  const lines = queueTable(api, (sha) => files[sha], now).split('\n').map((l) => l.trim().split(/ {2,}/));
  assert.deepEqual(lines, [
    ['1 jobs running, 3 waiting'], ['state', 'minutes', 'branch', 'map', 'simulators'],
    ['running', '5', 'lab/7/a_b', '1', '3'], ['waiting', '31', 'lab/8/old', '3', '1'], ['waiting', '20', 'lab/7/a_b', '2', '3'], ['waiting', '2', 'Compare: rt/9-x', 'Compare with main', '-'],
  ]);
  assert.equal(queueTable(() => '{"workflow_runs":[]}', () => ({}), now), '0 jobs running, 0 waiting: a push starts at once');
});

test('an old branch reads as before: no pack, and its raid is what the workflow said', () => {
  const lab = { ticks: 20000, failed: [], maps: [{ map: 1, main: 0, variant: 110, pass: true, raid: false, change: 0 }], average: 110 };
  const theirs = { state: 'done', lab: { ...lab, maps: [{ map: 1, variant: 100, pass: true, raid: true }] }, numbers: [{ map: '1', alone: true, variant: { scores: [100] } }] };
  assert.equal(join({ lab, numbers: [] }, theirs).lab.healthy, false);
  assert.deepEqual(withMain([{ map: '1', variant: 1 }], [{ map: '1', variant: 2 }]), [{ map: '1', variant: 1, main: 2 }]);
});

test('the commit of a pack has every variant as a parent, the tree of the first, and one merge base', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-git-'));
  const before = process.cwd();
  t.after(() => {
    process.chdir(before);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  process.chdir(dir);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  for (const [key, value] of [['GIT_AUTHOR_NAME', 't'], ['GIT_AUTHOR_EMAIL', 't@t'], ['GIT_COMMITTER_NAME', 't'], ['GIT_COMMITTER_EMAIL', 't@t']]) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => (old === undefined ? delete process.env[key] : (process.env[key] = old)));
  }
  git('init', '-q');
  const make = (text, ...from) => {
    if (from.length) git('checkout', '-q', '--detach', from[0]);
    fs.writeFileSync('code', text);
    git('add', '-A');
    git('commit', '-qm', text);
    return git('rev-parse', 'HEAD');
  };
  const base = make('base');
  const [a, b, c] = ['a', 'b', 'c'].map((text) => make(text, base));
  const sha = commit({ parent: a, others: [a, b, c], lab: { pack: [] }, subject: 'x' });
  assert.deepEqual(git('log', '-1', '--format=%P', sha).split(' '), [a, b, c]);
  assert.equal(git('show', `${sha}:code`), 'a');
  assert.equal(git('merge-base', base, sha), base);
});
