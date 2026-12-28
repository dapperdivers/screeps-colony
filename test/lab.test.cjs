const test = require('node:test');
const assert = require('node:assert/strict');
const { parseArgs, parseNotice, parseNumbers, table } = require('../tools/lab.cjs');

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
  assert.match(out[0], /^variant\s+ticks\s+main\s+map 1\s+map 2\s+average\s+change\s+healthy\s+better\s+raid energy\s+actions\/tick\s+mean CPU\s+raids\s+closed ticks\s+storage\s+decay\/tick\s+late miner ticks$/);
  assert.match(out[1], /^fast\s+20,000\s+100,000\s+120,010\s+119,990\s+120,000\s+\+20%\s+yes\s+yes\s+-\s+-\s+-\s+-\s+-\s+-\s+-\s+-$/);
  assert.match(out[2], /^slow .* -10%\s+NO\s+no\s+-\s+-\s+-\s+-\s+-\s+-\s+-\s+-$/);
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
  assert.match(table([row]).split('\n')[1], /yes\s+yes\s+-\s+30\.5 \(20\)\s+12\.5 \(10\)\s+3 \(4\)\s+900 \(3,000\)\s+-\s+-\s+-$/);
});

test('late miner ticks are listed for each map, with main in brackets', () => {
  const late = (map, variant, main) => {
    const m = numbers(map, 30, 12, 0, 0);
    return { ...m, main: { ...m.main, lateMinerTicks: main }, variant: { ...m.variant, lateMinerTicks: variant } };
  };
  const row = { name: 'a', state: 'done', lab: lab(120000, 20), numbers: [late(1, 0, 40), late(2, 90, 1300)] };
  assert.match(table([row]).split('\n')[1], /0\/90 \(40\/1300\)$/);
});

test('without a usable notice from every map, the numbers are left out and the rest still prints', () => {
  const broken = { map: '2', main: {}, variant: {} };
  for (const missing of [undefined, [], [null, null], [numbers(1, 30, 12, 0, 0), null], [numbers(1, 30, 12, 0, 0), broken]]) {
    const row = { name: 'a', state: 'done', lab: lab(120000, 20), numbers: missing };
    assert.match(table([row]).split('\n')[1], /^a\s+20,000\s.*yes\s+yes\s+-\s+-\s+-\s+-\s+-\s+-\s+-\s+-$/);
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
  assert.match(table([row]).split('\n')[1], /0 \(3,000\)\s+1,000 \(0\)\s+4\.5 \(6\)\s+-$/);
  assert.match(table([{ ...row, numbers: [with101(1, 3000, 4), numbers(2, 30, 12, 0, 0)] }]).split('\n')[1], /0 \(3,000\)\s+-\s+-\s+-$/);
});

test('a duel names the bot in the ticks column, and the maps where main lost its spawn too', () => {
  const duel = (map, pass) => ({ map, scenario: 'duel', bot: 'hivemind', main: { pass, closedTicks: 5, remoteRaids: 1 }, variant: { closedTicks: 2, remoteRaids: 1 } });
  const out = table([{ name: 'a', lab: lab(200, 1), numbers: [duel(1, false), duel(2, true)] }]);
  assert.match(out, /duel hivemind/);
  assert.match(out, /a: main lost its spawn too on map 1$/m);
  assert.doesNotMatch(out, /NaN|undefined/);
});
