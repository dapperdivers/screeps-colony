const test = require('node:test');
const assert = require('node:assert/strict');
const { WAIT_MS, noise, parseArgs, parseNotice, parseNumbers, table } = require('../tools/lab.cjs');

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
});

test('bad arguments are errors, not guesses', () => {
  assert.throws(() => parseArgs([]), /issue number/);
  assert.throws(() => parseArgs(['push', 'a']), /issue number/);
  assert.throws(() => parseArgs(['37', 'push']), /variant name/);
  assert.throws(() => parseArgs(['37', 'push', 'Has/Slash']), /variant name/);
  assert.throws(() => parseArgs(['37', 'push', 'a', 'b']), /usage/);
  assert.throws(() => parseArgs(['37', 'measure']), /usage/);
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
    closedWhy: { unhurt: n, taken: n + 1, noWay: n + 2, noBody: n + 3, usedUp: n + 4, notSeen: n + 5, notOrdered: n + 6 },
    fighterOrders: { single: n + 7, pairsPlayer: n + 8, pairsInvader: n + 9 },
  });
  const duel = (map, variant = side(20)) => ({ map, scenario: 'duel', bot: 'hivemind', main: side(10), variant });
  const line = (numbers) => table([{ name: 'a', lab: lab(200, 1), numbers }]).split('\n').find((l) => l.startsWith('a, closed ticks by reason'));
  assert.ok(line([duel(1), duel(2)]).endsWith(
    'creeps that died early 8 (8); without a fighter: never hurt us 40 (20), taken 42 (22), no way 44 (24), no body wins 46 (26), count used up 48 (28), not seen 50 (30), wanted, not ordered 52 (32); fighters ordered alone 54 (34), pairs against a player 56 (36), against invaders 58 (38)',
  ));
  // A result from before the reasons still has its line.
  const { closedWhy, fighterOrders, ...old } = side(20);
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
