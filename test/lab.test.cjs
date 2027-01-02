const test = require('node:test');
const assert = require('node:assert/strict');
const { TOTAL_MS, WAIT_MS, countJobs, estimate, join, mainBranch, noise, parseArgs, parseNotice, parseNumbers, parseRemote, playsAlone, remoteTable, settings, status, table, waitState, withMain } = require('../tools/lab.cjs');
const { labNotice } = require('../sim/compare.cjs');

const lab = (average, change, extra = {}) => ({
  ticks: 20000,
  main: 100000,
  average,
  change,
  healthy: true,
  better: average > 100000,
  maps: [
    { map: 1, main: 100000, variant: average + 10, pass: true, raid: true },
    { map: 2, main: 100000, variant: average - 10, pass: true, raid: true },
  ],
  ...extra,
});

test('the issue number comes first, then the command', () => {
  assert.deepEqual(parseArgs(['37']), { issue: '37', command: 'show', wait: false });
  assert.deepEqual(parseArgs(['37', '--wait']), { issue: '37', command: 'show', wait: true });
  assert.deepEqual(parseArgs(['37', 'push', 'four-builders']), { issue: '37', command: 'push', name: 'four-builders' });
  assert.deepEqual(parseArgs(['37', 'clean']), { issue: '37', command: 'clean' });
  assert.deepEqual(parseArgs(['37', 'stop', 'a']), { issue: '37', command: 'stop', names: ['a'] });
  assert.deepEqual(parseArgs(['37', 'stop', 'a', 'b']), { issue: '37', command: 'stop', names: ['a', 'b'] });
  assert.deepEqual(parseArgs(['37', 'push', 'a=try-a', 'b=HEAD~1']), { issue: '37', command: 'push', items: [{ name: 'a', ref: 'try-a' }, { name: 'b', ref: 'HEAD~1' }] });
  assert.deepEqual(parseArgs(['queue']), { command: 'queue' });
});

test('bad arguments are errors, not guesses', () => {
  assert.throws(() => parseArgs([]), /issue number/);
  assert.throws(() => parseArgs(['push', 'a']), /issue number/);
  assert.throws(() => parseArgs(['37', 'push']), /variant name/);
  assert.throws(() => parseArgs(['37', 'push', 'Has/Slash']), /variant name/);
  assert.throws(() => parseArgs(['37', 'push', 'a', 'b']), /usage/);
  assert.throws(() => parseArgs(['37', 'measure']), /usage/);
  assert.throws(() => parseArgs(['37', 'push', 'a=x', 'b']), /<name>=<commit>/);
  assert.throws(() => parseArgs(['37', 'push', 'a=', 'b=y']), /<name>=<commit>/);
  assert.throws(() => parseArgs(['37', 'push', 'a=x', 'a=y']), /a is there twice/);
  // The names of a pack are joined by it.
  assert.throws(() => parseArgs(['37', 'push', 'a_b=x']), /variant name/);
  assert.throws(() => parseArgs(['queue', 'a']), /issue number/);
});

test('the result is the JSON after LAB in the notice', () => {
  assert.deepEqual(parseNotice('map 1: main 1, variant 2\nLAB {"average":2}'), { average: 2 });
  assert.equal(parseNotice('no result here'), null);
  assert.equal(parseNotice('LAB {broken'), null);
  assert.equal(parseNotice(undefined), null);
});

test('variants are listed best first, unfinished ones below', () => {
  const out = table([
    { name: 'slow', state: 'done', lab: lab(90000, -10, { healthy: false }) },
    { name: 'pending', state: 'running' },
    { name: 'fast', state: 'done', lab: lab(120000, 20) },
  ]).split('\n');
  assert.match(out[0], /^variant\s+ticks\s+main\s+map 1\s+map 2\s+average\s+change\s+error\s+clear\s+healthy\s+better\s+raid energy\s+actions\/tick\s+moves\/tick\s+mean CPU\s+bucket min\s+low bucket ticks\s+raids\s+closed ticks\s+storage\s+decay\/tick\s+late miner ticks\s+cores killed\s+core ticks\s+spawn busy\s+remote hauler parts\s+ticks ours\s+ticks others\s+rooms lost$/);
  assert.match(out[1], /^fast\s+20,000\s+100,000\s+120,010\s+119,990\s+120,000\s+\+20%\s+-\s+-\s+yes\s+yes\s+-\s+-\s+-\s+-\s+-\s+-\s+-\s+-\s+-\s+-\s+-\s+-\s+-\s+-\s+-(\s+-){3}$/);
  assert.match(out[2], /^slow .* -10%\s+-\s+-\s+NO\s+no\s+-\s+-\s+-\s+-\s+-\s+-\s+-\s+-\s+-\s+-\s+-\s+-\s+-\s+-\s+-(\s+-){3}$/);
  assert.match(out[3], /^In brackets: main/);
  assert.equal(out[4], 'pending: running');
});

test('a map where the simulator or the raid failed is marked', () => {
  const bad = lab(120000, 20);
  bad.maps[1].raid = false;
  const out = table([{ name: 'risky', state: 'done', lab: bad }]);
  assert.match(out, /119,990 !/);
  assert.match(out, /the simulator or the raid failed/);
});

const numbers = (map, actionsPerTick, cpuMean, remoteRaids, closedTicks) => {
  const main = { actionsPerTick: 20, cpuMean: 10, remoteRaids: 2, closedTicks: 1500 };
  return { map: String(map), main, variant: { actionsPerTick, cpuMean, remoteRaids, closedTicks } };
};

test('CPU is the mean over the maps, raids and closed ticks are the sum, and main is in brackets', () => {
  const row = { name: 'a', state: 'done', lab: lab(120000, 20), numbers: [numbers(1, 30, 12, 0, 0), numbers(2, 31, 13, 3, 900)] };
  assert.match(table([row]).split('\n')[1], /yes\s+yes\s+-\s+30\.5 \(20\)\s+-\s+12\.5 \(10\)\s+-\s+-\s+3 \(4\)\s+900 \(3,000\)(\s+-){10}$/);
});

test('the bucket is the lowest over the maps and its low ticks are the sum, and older notices show -', () => {
  const low = (map, bucketMin, lowBucketTicks) => {
    const m = numbers(map, 30, 12, 0, 0);
    return { ...m, main: { ...m.main, bucketMin: 9000, lowBucketTicks: 0 }, variant: { ...m.variant, bucketMin, lowBucketTicks } };
  };
  const row = { name: 'a', state: 'done', lab: lab(120000, 20), numbers: [low(1, 4000, 300), low(2, 8000, 20)] };
  assert.match(table([row]).split('\n')[1], /12 \(10\)\s+4,000 \(9,000\)\s+320 \(0\)\s+0 \(4\)/);
  assert.match(table([{ ...row, numbers: [low(1, 4000, 300), numbers(2, 30, 12, 0, 0)] }]).split('\n')[1], /12 \(10\)\s+-\s+-\s+0 \(4\)/);
});

test('late miner ticks are listed for each map, with main in brackets', () => {
  const late = (map, variant, main) => {
    const m = numbers(map, 30, 12, 0, 0);
    return { ...m, main: { ...m.main, lateMinerTicks: main }, variant: { ...m.variant, lateMinerTicks: variant } };
  };
  const row = { name: 'a', state: 'done', lab: lab(120000, 20), numbers: [late(1, 0, 40), late(2, 90, 1300)] };
  assert.match(table([row]).split('\n')[1], /0\/90 \(40\/1300\)(\s+-){7}$/);
});

test('without a usable notice from every map, the numbers are left out and the rest still prints', () => {
  const broken = { map: '2', main: {}, variant: {} };
  for (const missing of [undefined, [], [null, null], [numbers(1, 30, 12, 0, 0), null], [numbers(1, 30, 12, 0, 0), broken]]) {
    const row = { name: 'a', state: 'done', lab: lab(120000, 20), numbers: missing };
    assert.match(table([row]).split('\n')[1], /^a\s+20,000\s.*yes\s+yes(\s+-){18}$/);
  }
});

test('the numbers of a map are the JSON of its notice, if both sides are in it', () => {
  const good = numbers(1, 30, 12, 0, 0);
  assert.deepEqual(parseNumbers(JSON.stringify(good)), good);
  for (const bad of [undefined, '', '{broken', 'null', '7', JSON.stringify({ ...good, variant: null })]) assert.equal(parseNumbers(bad), null);
});

const raided = (map, variant, main, extra = {}) => {
  const m = numbers(map, 30, 12, 0, 0);
  return { ...m, ...extra, main: { ...m.main, raidEnergy: main, ...(extra.scenario && { pass: true }) }, variant: { ...m.variant, raidEnergy: variant } };
};

test('the raid energy is the mean over the maps, with main in brackets', () => {
  const row = { name: 'a', state: 'done', lab: lab(120000, 20), numbers: [raided(1, 9000, 10000), raided(2, 7001, 8000)] };
  assert.match(table([row]).split('\n')[1], /yes\s+yes\s+8,001 \(9,000\)\s+30 \(20\)/);
  // A side whose raid did not finish leaves the number out, and keeps the others.
  const half = { ...row, numbers: [raided(1, 9000, 10000), numbers(2, 30, 12, 0, 0)] };
  assert.match(table([half]).split('\n')[1], /yes\s+yes\s+-\s+30 \(20\)/);
});

test('a siege says so in the ticks column, and names the maps where main failed it too', () => {
  const m = [numbers(1, 30, 12, 0, 0), numbers(2, 30, 12, 0, 0)].map((x) => ({ ...x, scenario: 'siege', main: { ...x.main, pass: true } }));
  const row = { name: 'a', state: 'done', lab: lab(120000, 20, { ticks: 10000 }), numbers: m };
  assert.match(table([row]).split('\n')[1], /^a\s+10,000 siege\s/);
  assert.doesNotMatch(table([row]), /failed the siege/);
  m[1].main.pass = false;
  assert.match(table([row]), /^a: main failed the siege too on map 2$/m);
});

test('storage and decay are means with main in brackets, and older notices without them still print', () => {
  const with101 = (map, storageGain, decayPerTick) => {
    const m = numbers(map, 30, 12, 0, 0);
    return { ...m, main: { ...m.main, storageGain: 0, decayPerTick: 6 }, variant: { ...m.variant, storageGain, decayPerTick } };
  };
  const row = { name: 'a', state: 'done', lab: lab(120000, 20), numbers: [with101(1, 3000, 4), with101(2, -1000, 5)] };
  assert.match(table([row]).split('\n')[1], /0 \(3,000\)\s+1,000 \(0\)\s+4\.5 \(6\)\s+-\s+-\s+-\s+-\s+-(\s+-){3}$/);
  assert.match(table([{ ...row, numbers: [with101(1, 3000, 4), numbers(2, 30, 12, 0, 0)] }]).split('\n')[1], /0 \(3,000\)\s+-\s+-\s+-\s+-\s+-\s+-\s+-(\s+-){3}$/);
});

test('the last 20,000 ticks of a longer run are a column, also while main does not tell its own', () => {
  const late = (map, variant, main) => {
    const m = numbers(map, 30, 12, 0, 0);
    return { ...m, main: { ...m.main, ...(main && { lastEnergy: main }) }, variant: { ...m.variant, lastEnergy: variant } };
  };
  const row = (mains) => ({ name: 'a', state: 'done', lab: lab(120000, 20), numbers: [late(1, 5000, mains[0]), late(2, 6000, mains[1])] });
  assert.match(table([row([4000, 4500])]), /last 20,000\na .*\s5,500 \(4,250\)\n/);
  assert.match(table([row([4000])]), /\s5,500 \(-\)\n/);
  assert.doesNotMatch(table([{ ...row([]), numbers: [numbers(1, 30, 12, 0, 0), numbers(2, 30, 12, 0, 0)] }]), /last 20,000/);
});

test('pays back is a column where runs have curves, for a main played beside the variant and for one played alone', () => {
  const side = (rate, from = 0) => ({ energy: Array.from({ length: 20 }, (_, i) => (i + 1) * 1000 * rate - from), built: new Array(20).fill(0) });
  const curve = (map, variant, main = side(40)) => ({ map, step: 1000, ...(main && { main }), variant });
  const row = (name, curves) => ({ name, state: 'done', lab: lab(120000, 20), numbers: [numbers(1, 30, 12, 0, 0), numbers(2, 30, 12, 0, 0)], ...(curves && { curves }) });
  const cell = (variants, main) => table([row('a', variants.map((v, i) => curve(i + 1, v, main)))]).split('\n')[1];
  assert.match(cell([side(50, 100000), side(50, 100000)]), / tick 10,000$/);
  assert.match(cell([side(50), side(40)]), / never behind$/);
  // One map alone is paid back, the mean of both is not.
  assert.match(cell([side(50, 100000), side(50, 700000)]), / not within the run \(about tick 40,000\)$/);
  assert.match(cell([side(39), side(40)]), / not within the run$/);
  // Ahead for a while, and behind again.
  const falls = side(50);
  falls.energy[19] = 0;
  assert.match(cell([falls, falls]), / not within the run$/);
  // Played alone: main's curve is that of its own branch, and `-` until that is there.
  const alone = [1, 2].map((map) => curve(map, side(50, 100000), null));
  const mains = [1, 2].map((map) => curve(map, side(40), null));
  assert.match(table([row('a', withMain(alone, mains))]).split('\n')[1], / tick 10,000$/);
  assert.match(table([row('a', withMain(alone, []))]).split('\n')[1], / -$/);
  // A run that played both sides keeps its own main.
  assert.deepEqual(withMain([curve(1, side(50))], [])[0].main, side(40));
  // Beside a run without a curve, and in a table of such runs only.
  assert.match(table([row('a', [curve(1, side(50)), curve(2, side(50))]), row('b')]), /^b .* -$/m);
  assert.doesNotMatch(table([row('b')]), /pays back/i);
});

test('the tick of the first spawn in a raided new room is told map by map, and not for other runs', () => {
  const raided = (map, variant, main) => ({ map, main: { spawnsAt: main }, variant: { spawnsAt: variant } });
  const out = table([{ name: 'a', lab: lab(200, 1), numbers: [raided(1, [2100], [2396]), raided(2, [null], undefined)] }]);
  assert.match(out, /^a, tick of the raided new room's first spawn: map 1 2,100 \(2,396\), map 2 never \(-\)$/m);
  assert.doesNotMatch(table([{ name: 'a', lab: lab(200, 1), numbers: [] }]), /first spawn/);
});

test('the raids on a new home before its tower are told map by map and start by start', () => {
  const main = { youngRaids: [{ R: { at: 6200, ticks: 1600, died: 21, safeModeAt: 6600 } }, {}] };
  const variant = { youngRaids: [{ R: { at: 6200, ticks: 300, died: 2 } }, { R: { ticks: 0, died: 0, safeModeAt: 5 } }] };
  const out = table([{ name: 'a', lab: lab(200, 1), numbers: [{ map: 1, main, variant }] }]);
  assert.match(out, /^a, raids on a new home before its tower: map 1: tick 6,200, 300 long, 2 died, no safe mode \/ no raid, safe mode at 5 \(tick 6,200, 1,600 long, 21 died, safe mode at 6,600 \/ no raid\)/m);
  assert.doesNotMatch(table([{ name: 'a', lab: lab(200, 1), numbers: [] }]), /before its tower/);
});

test('a duel names the bot in the ticks column, and the maps where main lost its spawn too', () => {
  const duel = (map, pass) => ({ map, scenario: 'duel', bot: 'hivemind', main: { pass, closedTicks: 5, remoteRaids: 1 }, variant: { closedTicks: 2, remoteRaids: 1 } });
  const out = table([{ name: 'a', lab: lab(200, 1), numbers: [duel(1, false), duel(2, true)] }]);
  assert.match(out, /duel hivemind/);
  assert.match(out, /a: main lost its spawn too on map 1$/m);
  assert.doesNotMatch(out, /NaN|undefined/);
});

test('a duel says why the rooms of both sides were closed and how many creeps died early, over all maps', () => {
  const side = (hurt, lost) => ({ closedBy: { invaders: 1000, hurt, unhurt: 3 }, lost });
  const duel = (map) => ({ map, scenario: 'duel', bot: 'overmind', main: side(10, 4), variant: side(20, 5) });
  const out = table([{ name: 'a', lab: lab(200, 1), numbers: [duel(1), duel(2)] }]);
  const count = lab(200, 1).maps.length;
  assert.equal(count, 2);
  assert.match(out, /^a, closed ticks by reason: invaders 2,000 \(2,000\), a player who hurt us 40 \(20\), one who did not 6 \(6\), creeps that died early 10 \(8\)$/m);
});

test('a duel says why closed rooms had no fighter and which were ordered, when both sides told', () => {
  const side = (n) => ({
    closedBy: { invaders: 1, hurt: 2, unhurt: 3 },
    lost: 4,
    closedWhy: { unhurt: n, taken: n + 1, noWay: n + 2, noBody: n + 3, crowd: 1, usedUp: n + 4, notSeen: n + 5, notOrdered: n + 6 },
    closedRaiders: [[`shooter ${n}00/30/24`, n], ['melee 700/60/0', 1]],
    fighterOrders: { single: n + 7, pairsPlayer: n + 8, pairsInvader: n + 9 },
  });
  const duel = (map, variant = side(20)) => ({ map, scenario: 'duel', bot: 'hivemind', main: side(10), variant });
  const line = (numbers) => table([{ name: 'a', lab: lab(200, 1), numbers }]).split('\n').find((l) => l.startsWith('a, closed ticks by reason'));
  assert.ok(line([duel(1), duel(2)]).endsWith(
    'creeps that died early 8 (8); without a fighter: never hurt us 40 (20), taken 42 (22), no way 44 (24), too many 2 (2), no body wins 46 (26), count used up 48 (28), not seen 50 (30), wanted, not ordered 52 (32); fighters ordered alone 54 (34), pairs against a player 56 (36), against invaders 58 (38); no body wins against shooter 2000/30/24 40, melee 700/60/0 2 (shooter 1000/30/24 20, melee 700/60/0 2)',
  ));
  // A result from before the reasons still has its line.
  const { closedWhy, closedRaiders, fighterOrders, ...old } = side(20);
  assert.ok(line([duel(1), duel(2, old)]).endsWith('creeps that died early 8 (8)'));
});

// The scores of starts 0, 3 and 7 on maps 1, 2 and 3 (#142).
const STARTS = {
  '1cb9eab': [[550021, 564334, 544527], [513976, 514752, 507882], [385971, 387791, 385130]],
  '0201301': [[567105, 558980, 561748], [520413, 512389, 511044], [397180, 396535, 394568]],
  '66004a5': [[554796, 563557, 561590], [514806, 513700, 511044], [397180, 396274, 390236]],
};

function started(name, main, variant) {
  const mean = (values) => Math.round(values.reduce((a, b) => a + b, 0) / values.length);
  const maps = main.map((scores, i) => ({ map: i + 1, main: mean(scores), variant: mean(variant[i]), pass: true, raid: true }));
  const [before, after] = ['main', 'variant'].map((side) => mean(maps.map((m) => m[side])));
  const numbers = main.map((scores, i) => ({ map: String(i + 1), starts: [0, 3, 7], main: { scores }, variant: { scores: variant[i] } }));
  const change = Math.round(((after - before) / before) * 1000) / 10;
  return { name, state: 'done', lab: { ticks: 20000, main: before, average: after, change, healthy: true, better: after > before, maps, failed: [] }, numbers };
}

test('error and clear come from the spread of the starts', () => {
  const gain = started('gain', STARTS['1cb9eab'], STARTS['0201301']);
  const loss = started('loss', STARTS['0201301'], STARTS['66004a5']);
  assert.equal(noise(gain).error.toFixed(2), '0.51');
  assert.equal(noise(gain).clear, true);
  assert.equal(noise(loss).error.toFixed(2), '0.36');
  assert.equal(noise(loss).clear, false);
  assert.match(table([gain]).split('\n')[1], /^gain\s+20,000 x3\s.*\+1\.5%\s+0\.51%\s+yes\s+yes/);
  assert.match(table([loss]).split('\n')[1], /-0\.4%\s+0\.36%\s+no\s+yes/);
  // A loss can be clear too, and no change never is.
  assert.equal(noise(started('a', STARTS['0201301'], STARTS['1cb9eab'])).clear, true);
  assert.equal(noise(started('a', [[5, 5]], [[5, 5]])).clear, false);
});

test('one start, or a map without its scores, leaves error and clear empty', () => {
  const one = started('a', [[10]], [[20]]);
  one.numbers[0].starts = [3];
  const missing = started('a', STARTS['1cb9eab'], STARTS['0201301']);
  missing.numbers[1] = null;
  const failed = started('a', STARTS['1cb9eab'], STARTS['0201301']);
  failed.lab.failed = [4];
  for (const row of [one, missing, failed]) assert.equal(noise(row), null);
  assert.match(table([one]).split('\n')[1], /^a\s+20,000 from 3\s+10\s.*\+100%\s+-\s+-\s+yes/);
});

test('--wait outlasts a job of the Lab workflow', () => {
  assert.ok(WAIT_MS >= 60 * 60 * 1000);
});

test('means over several starts are rounded in the table', () => {
  const row = started('a', [[1, 2]], [[1, 2]]);
  const side = { remoteRaids: 17.333, closedTicks: 915.666, lateMinerTicks: 113.333 };
  Object.assign(row.numbers[0].main, side);
  Object.assign(row.numbers[0].variant, side);
  assert.match(table([row]).split('\n')[1], /17\.3 \(17\.3\)\s+916 \(916\)\s.*113 \(113\)\s+-\s+-\s+-\s+-(\s+-){3}$/);
});

test('the spawn columns are means over the maps, with main in brackets, and - where a map did not say', () => {
  const spawn = (map, busy, haulers) => {
    const m = numbers(map, 30, 12, 0, 0);
    Object.assign(m.main, { spawnBusy: 0.5, haulerParts: 0.3 });
    Object.assign(m.variant, { spawnBusy: busy, haulerParts: haulers });
    return m;
  };
  const row = { name: 'a', state: 'done', lab: lab(120000, 20), numbers: [spawn(1, 0.7, 0.4), spawn(2, 0.9, 0.5)] };
  assert.match(table([row]).split('\n')[1], /0\.8 \(0\.5\)\s+0\.45 \(0\.3\)(\s+-){3}$/);
  assert.match(table([{ ...row, numbers: [spawn(1, 0.7, 0.4), numbers(2, 30, 12, 0, 0)] }]).split('\n')[1], /(\s+-){5}$/);
});

test('moves per tick is the mean over the maps, right after actions per tick', () => {
  const moving = (map, variant, main) => {
    const m = numbers(map, 30, 12, 0, 0);
    return { ...m, main: { ...m.main, movesPerTick: main }, variant: { ...m.variant, movesPerTick: variant } };
  };
  const row = { name: 'a', state: 'done', lab: lab(120000, 20), numbers: [moving(1, 15, 8), moving(2, 17, 10)] };
  assert.match(table([row]).split('\n')[1], /30 \(20\)\s+16 \(9\)\s+12 \(10\)/);
});

test('better is marked when on some map the bucket was low with the variant and never with main', () => {
  const low = (map, variant, main) => {
    const m = numbers(map, 30, 12, 0, 0);
    return { ...m, main: { ...m.main, lowBucketTicks: main }, variant: { ...m.variant, lowBucketTicks: variant } };
  };
  const of = (numbers, extra) => table([{ name: 'a', state: 'done', lab: lab(120000, 20, extra), numbers }]);
  // Map by map: the sums are 10 and 500.
  const marked = of([low(1, 10, 0), low(2, 0, 500)]);
  assert.match(marked.split('\n')[1], /yes\s+yes \(low bucket\)\s/);
  assert.match(marked, /^\(low bucket\): /m);
  assert.match(of([low(1, 10, 0)], { better: false }).split('\n')[1], /yes\s+no \(low bucket\)\s/);
  for (const fine of [[low(1, 0, 0), low(2, 900, 500)], [low(1, undefined, 0), low(2, 5, undefined)], [null], []]) {
    assert.doesNotMatch(of(fine), /low bucket\)/);
  }
});

test('ticks ours and others and rooms lost are sums over the maps, with main in brackets, and - where a map lacks them', () => {
  const held = (map, ours, lost) => {
    const m = numbers(map, 30, 12, 0, 0);
    Object.assign(m.main, { heldOurs: 1000, heldOthers: 500, roomsLost: 2 });
    Object.assign(m.variant, { heldOurs: ours, heldOthers: 100, roomsLost: lost });
    return m;
  };
  const row = { name: 'a', state: 'done', lab: lab(120000, 20), numbers: [held(1, 3000, 0), held(2, 4000, 1)] };
  assert.match(table([row]).split('\n')[1], /7,000 \(2,000\)\s+200 \(1,000\)\s+1 \(4\)$/);
  assert.match(table([{ ...row, numbers: [held(1, 3000, 0), numbers(2, 30, 12, 0, 0)] }]).split('\n')[1], /(\s+-){3}$/);
});

const IDS = ['040000 tree aaaa\tsim', '040000 tree bbbb\ttools'];
const BASE = '1234567890abcdef';
const branch = (lab, base = BASE, ids = IDS) => mainBranch(base, lab, ids);

test('the ticks column says when each side played its own warm-up', () => {
  const lab = { ticks: 5000, maps: [{ map: 1, variant: 1, pass: true, raid: true }], main: 1, average: 1, change: 0, healthy: true };
  const row = (extra) => ({ name: 'a', state: 'done', lab, numbers: [{ map: 1, ...extra, main: {}, variant: {} }] });
  assert.match(table([row({ warmUp: 'own' })]).split('\n')[1], /5,000 own warm-up/);
  assert.doesNotMatch(table([row({})]), /own warm-up/);
});

test('variants with the same base and settings share one branch of main', () => {
  const shared = branch({ starts: [0, 3, 7], wide: true });
  assert.match(shared, /^lab\/main\/12345678-[0-9a-f]{10}$/);
  // The defaults filled in, the order of maps and starts, and `alone` make no difference.
  assert.equal(branch({ wide: true, starts: [7, 0, 3], maps: [3, 1, 2], ticks: 20000, alone: true }), shared);
  assert.equal(branch({ wide: false, starts: [0] }), branch({}));
  assert.deepEqual(settings({ maps: [2, 1], alone: false }), { maps: [1, 2], ticks: 20000 });
  // main plays its own warm-up either way.
  assert.equal(branch({ from: 'live', warmUp: 'own' }), branch({ from: 'live' }));
});

test('another base, level, wide, list of starts or simulator gets its own branch of main', () => {
  const all = [branch({}), branch({}, 'fedcba0987654321'), branch({ level: 4 }), branch({ wide: true }), branch({ starts: [0, 3, 7] }), branch({ starts: [3] }), branch({ ticks: 5000 }), branch({}, BASE, ['040000 tree cccc\tsim', IDS[1]])];
  assert.equal(new Set(all).size, all.length);
});

test('a duel never plays alone, and lab.json wins over the rule', () => {
  assert.equal(playsAlone({ scenario: 'duel', bot: 'hivemind' }), false);
  assert.equal(playsAlone({ scenario: 'duel', bot: 'hivemind', starts: [0, 3, 7] }), false);
  assert.equal(playsAlone({ starts: [0, 3, 7] }), true);
  // With one start a job is not much shorter alone, and main would cost three more.
  assert.equal(playsAlone({}), false);
  assert.equal(playsAlone({ starts: [3] }), false);
  assert.equal(playsAlone({ starts: [0, 3, 7], alone: false }), false);
  assert.equal(playsAlone({ alone: true }), true);
});

// The same scores as the two ways of playing tell them: one joint run, or the variant and main each alone, with the
// arithmetic of the Lab workflow's jq (halves away from zero). `scores` are [main, variant] per map.
function bothWays(scores, { starts, scenario, mainPass = true } = {}) {
  const jq = (x) => Math.sign(x) * Math.round(Math.abs(x)) || 0;
  const pct = (a, b) => (b > 0 ? jq(((a - b) / b) * 1000) / 10 : 0);
  const mean = (values) => jq(values.reduce((a, b) => a + b, 0) / values.length);
  const side = (score) => ({ actionsPerTick: 20, lowBucketTicks: 0, raidEnergy: score, scores: starts ? [score - 100, score, score + 100] : [score] });
  const notice = (rows) => {
    const maps = rows.map(([main, variant], i) => ({ map: i + 1, main, variant, pass: true, raid: true, change: pct(variant, main) }));
    const [main, average] = [mean(maps.map((m) => m.main)), mean(maps.map((m) => m.variant))];
    const healthy = maps.every((m) => m.change >= -5);
    return { variant: 'lab/1/a', base: '12345678', ticks: 20000, failed: [], maps, main, average, change: pct(average, main), healthy, better: healthy && average > main };
  };
  const extra = { ...(starts && { starts }), ...(scenario && { scenario }) };
  const numbersOf = (make) => scores.map((pair, i) => ({ map: String(i + 1), ...extra, ...make(pair) }));
  const joint = { lab: notice(scores), numbers: numbersOf(([main, variant]) => ({ main: { ...side(main), ...(scenario && { pass: mainPass }) }, variant: side(variant) })) };
  const alone = (column) => {
    const lab = notice(scores.map((pair) => [0, pair[column]]));
    if (column === 0 && !mainPass) for (const m of lab.maps) m.pass = false;
    return { state: 'done', lab, numbers: numbersOf((pair) => ({ alone: true, variant: side(pair[column]) })) };
  };
  return { joint, variant: alone(1), main: alone(0) };
}

test('separate notices joined equal what a joint run says', () => {
  const cases = [
    [[[550021, 567105], [513976, 520413], [385971, 397180]], { starts: [0, 3, 7] }],
    // -5.04% is still healthy, -5.06% is not, and a negative half is rounded away from zero.
    [[[100000, 94960], [100000, 110000]]],
    [[[100000, 94940], [100000, 110000]]],
    [[[2000, 1999], [2000, 1999]]],
    [[[100000, 100000]]],
    [[[100000, 120000]], { scenario: 'siege', mainPass: false }],
  ];
  for (const [scores, extra] of cases) {
    const { joint, variant, main } = bothWays(scores, extra);
    const found = join(variant, main);
    assert.deepEqual(found, joint, JSON.stringify(scores));
    const out = (row) => table([{ name: 'a', ...row }]);
    assert.equal(out(found), out(joint));
  }
  assert.equal(join(...Object.values(bothWays([[100000, 94960], [100000, 110000]])).slice(1)).lab.healthy, true);
  const low = bothWays([[100000, 94940], [100000, 110000]]);
  const found = join(low.variant, low.main);
  assert.deepEqual([found.lab.maps[0].change, found.lab.healthy, found.lab.better], [-5.1, false, false]);
  const half = bothWays([[2000, 1999]]);
  assert.equal(join(half.variant, half.main).lab.change, -0.1);
  const siege = bothWays([[100000, 120000]], { scenario: 'siege', mainPass: false });
  assert.match(table([{ name: 'a', ...join(siege.variant, siege.main) }]), /main failed the siege too on map 1/);
});

test('a variant played alone is healthy only when every map passed, and its raid too', () => {
  for (const flag of ['pass', 'raid']) {
    const { variant, main } = bothWays([[100000, 110000], [100000, 110000]]);
    assert.equal(join(variant, main).lab.healthy, true);
    variant.lab.maps[1][flag] = false;
    assert.equal(join(variant, main).lab.healthy, false, flag);
  }
});

test('with main missing, under way or failed there is no change and no yes', () => {
  const { variant, main } = bothWays([[100000, 120000], [100000, 130000]]);
  const unfinished = structuredClone(main);
  // What the workflow says of a run that did not finish: an ordinary map with a score of 0, and no numbers.
  unfinished.lab.maps[1].variant = 0;
  unfinished.numbers[1].variant = null;
  const crashed = structuredClone(main);
  crashed.lab.maps.splice(1, 1);
  crashed.lab.failed = [2];
  const cases = [
    [undefined, /is missing$/m],
    [{ state: 'running' }, /is still running$/m],
    [{ state: 'waiting for GitHub to start it' }, /is still running$/m],
    [{ state: 'cancelled' }, /is without a result \(cancelled\)$/m],
    [unfinished, /is failed on map 2$/m],
    [crashed, /is failed on map 2$/m],
  ];
  for (const [other, why] of cases) {
    const found = join(variant, other);
    assert.deepEqual([found.lab.main, found.lab.change, found.lab.healthy, found.lab.better], [undefined, undefined, undefined, undefined]);
    const out = table([{ name: 'a', main: 'lab/main/x', ...found }]);
    assert.match(out.split('\n')[1], /^a\s+20,000\s+-\s+120,000\s+130,000\s+125,000\s+-\s+-\s+-\s+-\s+-(\s+-)+$/);
    assert.doesNotMatch(out.split('\n')[1], /yes|%/);
    assert.match(out, why);
  }
});

test('an alone notice is kept, also when its run did not finish', () => {
  for (const notice of [{ map: '1', alone: true, variant: { actionsPerTick: 1 } }, { map: '1', alone: true, variant: null }]) assert.deepEqual(parseNumbers(JSON.stringify(notice)), notice);
});

const check = (name, state, conclusion = null, started = 0, id = 1) => ({ id, name, status: state, conclusion, started_at: new Date(started).toISOString() });
const sweep = check('Delete old lab branches', 'completed', 'skipped');

test('the state of a lab comes from its own checks, and a queued job has not started', () => {
  const of = (...runs) => status([sweep, ...runs], () => null);
  assert.equal(of().state, 'waiting for GitHub to start it');
  assert.deepEqual(of(check('Plan', 'queued')), { state: 'running', started: [] });
  assert.equal(of(check('Plan', 'completed', 'success')).state, 'running');
  assert.equal(of(check('Plan', 'completed', 'cancelled')).state, 'cancelled');
  assert.equal(of(check('Plan', 'completed', 'failure')).state, 'finished without a result: read its check runs');
  assert.equal(of(check('Plan', 'completed', 'success'), check('Lab result', 'completed', 'cancelled', 0, 2)).state, 'cancelled');
  const maps = of(check('Map 1', 'queued', null, 5), check('Map 2', 'in_progress', null, 6), check('Map 3', 'completed', 'success', 7), check('Map ${{ matrix.map }}', 'completed', 'cancelled', 8));
  assert.deepEqual(maps.started.sort(), [6, 7]);
});

test('--wait counts from the first map job of what is not finished, and three hours in all', () => {
  const none = new Map();
  const running = (...started) => ({ state: 'running', started });
  const done = { state: 'done', started: [0] };
  const now = 10 * WAIT_MS;
  assert.equal(waitState([done], none, now, now), 'finished');
  // The queue doesn't count: nothing has started.
  assert.equal(waitState([running()], none, now + TOTAL_MS - 1, now), 'wait');
  assert.match(waitState([running()], none, now + TOTAL_MS, now), /3 hours/);
  // An old variant of the same issue does not end the wait.
  assert.equal(waitState([done, running(now)], none, now + WAIT_MS - 1, now), 'wait');
  assert.match(waitState([done, running(now)], none, now + WAIT_MS, now), /60 minutes/);
  // A finished variant waits for main, and not for one that is missing or failed.
  const alone = { ...done, alone: true, main: 'm' };
  assert.equal(waitState([alone], new Map([['m', running(now)]]), now, now), 'wait');
  assert.match(waitState([alone], new Map([['m', running(now)]]), now + WAIT_MS, now), /60 minutes/);
  assert.equal(waitState([alone], none, now, now), 'finished');
  assert.equal(waitState([alone], new Map([['m', done]]), now, now), 'finished');
  // A variant that ended without a result has nothing to join, so main is not waited for.
  for (const state of ['cancelled', 'finished without a result: read its check runs', 'stopped']) {
    assert.equal(waitState([{ ...alone, state }], new Map([['m', running(now)]]), now, now), 'finished', state);
  }
  // A finished main started long ago says nothing about the wait.
  assert.equal(waitState([{ ...running(), alone: true, main: 'm' }], new Map([['m', done]]), now, now), 'wait');
});

test('the waiting and running jobs are those of every queued and running workflow run', () => {
  const api = (url) => {
    if (url.includes('status=queued')) return JSON.stringify({ workflow_runs: [{ id: 1 }, { id: 2 }] });
    if (url.includes('status=in_progress')) return JSON.stringify({ workflow_runs: [{ id: 2 }] });
    return JSON.stringify({ jobs: url.includes('/1/') ? [{ status: 'queued' }, { status: 'completed' }] : [{ status: 'in_progress' }, { status: 'waiting' }] });
  };
  assert.deepEqual(countJobs(api), { waiting: 2, running: 1 });
});

test('the table has what the remote rooms lacked, also beside a main without it, and rows lists it per room', () => {
  const lab = { ticks: 1000, maps: [{ map: 1, main: 100, variant: 100, pass: true, raid: true }], main: 100, average: 100, change: 0, healthy: true, better: false };
  const remote = { W0N2: [1, 9000, 20, 0, 5, 7, 0], W1N1: [2, 4000, 0, 3, 0, 0, 1] };
  const side = (more) => ({ controllerEnergy: 100, ticks: 1000, pass: true, ...more });
  const line = labNotice({ map: '1', base: side({}), head: side({ minedHome: 40, minedAway: 13, remote }), raid: {} });
  const numbers = parseNumbers(line.slice(line.indexOf('{')));
  const [head, row] = table([{ name: 'a', state: 'done', lab, numbers: [numbers] }]).split('\n');
  const cell = (title) => row.slice(head.indexOf(title)).split('  ')[0];
  assert.equal(cell('mined home'), '40 (-)');
  assert.equal(cell('mined away'), '13 (-)');
  assert.equal(cell('not reserved'), '20 (-)');
  assert.deepEqual(['closed', 'not reserved', 'on its way', 'none ordered'].map((why) => cell(`no miner: ${why}`)), ['3 (-)', '5 (-)', '7 (-)', '1 (-)']);

  const found = parseRemote([JSON.stringify({ map: '1', variant: remote }), 'cut off {']);
  assert.deepEqual(found, [{ map: '1', side: 'variant', rooms: remote }]);
  const lines = remoteTable(found).split('\n');
  assert.match(lines[1], /^remote room +sources +mined +lapsed +closed +unreserved +onWay +none$/);
  assert.match(lines[2], /^W0N2 +1 +9,000 +20 +0 +5 +7 +0$/);
});

test('a start with another first level never shares a run of main, and its time is known', () => {
  const labs = [{ from: 'grown', gcl: 3 }, { from: 'grown', gcl: 3, firstLevel: 7 }, { from: 'grown', gcl: 3, firstLevel: 8 }];
  assert.equal(new Set(labs.map((lab) => mainBranch('a'.repeat(40), lab, ['x']))).size, labs.length);
  for (const lab of labs) assert.equal(estimate({ ...lab, ticks: 20000 }).as, 'from grown');
});

test("two values of rough, and narrow, never share a run of main", () => {
  const names = [{ from: 'live' }, { from: 'live', rough: 0.12 }, { from: 'live', rough: 0.25 }, { from: 'live', narrow: true }]
    .map((lab) => mainBranch('a'.repeat(40), lab, ['x']));
  assert.equal(new Set(names).size, names.length);
});
