const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { run } = require('./child.cjs');
const { countActions, lateSources, watchReasons, watchRemote } = require('../sim/meter.cjs');

const root = path.join(__dirname, '..');

test('every intent counts once, each entry of a list counts, and say and pull are free', () => {
  const intents = {
    creep1: { move: { direction: 1 }, harvest: { id: 'a' }, say: { message: 'hi' }, pull: { id: 'b' } },
    room: { createConstructionSite: [{ x: 1 }, { x: 2 }, { x: 3 }] },
  };
  assert.equal(countActions(intents), 5);
  // A tick that the engine skipped, because the bucket was empty.
  assert.equal(countActions(undefined), 0);
});

test('a raid is a room that closes, and every closed room counts in every tick', () => {
  const memory = (a, b) => ({ remote: { W0N1: { W0N2: { hostile: a }, E0N1: { hostile: b }, W1N1: null } } });
  const watch = watchRemote(memory(5, undefined)); // closed before the run, so no new raid
  for (const [a, b] of [[6, undefined], [undefined, undefined], [undefined, 8], [9, 9], [9, 10], [undefined, undefined], [12, undefined]]) watch.read(memory(a, b));
  assert.deepEqual(watch.seen, { remoteRaids: 3, closedTicks: 7 });
});

test('a colony without Memory.remote has no raids', () => {
  const watch = watchRemote({});
  watch.read({ stats: {} });
  assert.deepEqual(watch.seen, { remoteRaids: 0, closedTicks: 0 });
});

test('a source waits for a late miner: one older than its way, with none beside it', () => {
  const memory = (extra = {}) => ({
    creeps: { a: { role: 'remoteMiner', home: 'H', room: 'E', source: 's' }, b: { role: 'remoteMiner', home: 'H', room: 'E', source: 's' } },
    remote: { H: { E: { sources: { s: { x: 10, y: 10, distance: 60 } }, ...extra } } },
  });
  const body = (work, move, carry = 0) => [['work', work], ['move', move], ['carry', carry]].flatMap(([type, n]) => new Array(n).fill({ type }));
  // Alive for `age` ticks at tick 5000.
  const miner = (name, x, room, age, parts = body(3, 2, 8)) => ({ name, x, y: 10, room, ageTime: 5000 + 1500 - age, body: parts });
  const late = (creeps, extra) => lateSources(memory(extra), creeps, 5000);
  // 2 ticks a tile for 3 WORK on 2 MOVE, and 50 to spare.
  assert.equal(late([miner('a', 0, 'E', 170)]), 0);
  assert.equal(late([miner('a', 0, 'E', 171)]), 1);
  assert.equal(late([miner('a', 9, 'H', 171)]), 1, 'at the same place in another room');
  assert.equal(late([miner('a', 9, 'E', 900)]), 0, 'beside it');
  assert.equal(late([miner('a', 9, 'E', 900), miner('b', 0, 'E', 900)]), 0, 'a relief miner waits');
  assert.equal(late([miner('a', 0, 'E', 300, body(5, 1))]), 0, 'few MOVE is slow, not late');
  assert.equal(late([miner('a', 0, 'E', 900)], { hostile: 1 }), 0, 'closed');
  assert.equal(late([miner('a', 0, 'E', 900)], { taken: true }), 0, 'closed');
  assert.equal(late([{ ...miner('a', 0, 'E', 900), spawning: true }]), 0);
  assert.equal(late([]), 0, 'nobody lives');
});

const waiting = (record) => ({
  creeps: { a: { role: 'remoteMiner', home: 'H', room: 'E', source: 's' } },
  remote: { H: { E: { sources: { s: { x: 10, y: 10, distance: 60, ...record.source } }, ...record.room } } },
});
// Born at tick 4000, with 3 WORK on 2 MOVE, far from its source.
const slow = [{ name: 'a', x: 0, y: 10, room: 'E', ageTime: 5500, body: ['work', 'work', 'work', 'move', 'move'].map((type) => ({ type })) }];

test('the way of a miner goes by the cost of the path, not by the mean of the way out and back', () => {
  // 40 tiles at a distance of 60 cost 80: swamp. 2 ticks each, and 50 to spare.
  const memory = waiting({ source: { path: [['H', '0000'.repeat(10)], ['E', '0000'.repeat(30)]] } });
  assert.equal(lateSources(memory, slow, 4210), 0);
  assert.equal(lateSources(memory, slow, 4211), 1);
});

test('a miner of a room that was closed has its whole way again from the tick the room opens', () => {
  const seen = { shut: new Set(), opened: {} };
  assert.equal(lateSources(waiting({ room: { hostile: 4500 } }), slow, 4500, seen), 0);
  const open = waiting({});
  assert.equal(lateSources(open, slow, 5000, seen), 0);
  assert.equal(lateSources(open, slow, 5170, seen), 0);
  assert.equal(lateSources(open, slow, 5171, seen), 1);
});

// Runs a simulator that must refuse its arguments. run() rejects when it crashes, so that the signal is named.
async function refuses(script, args, message) {
  const { err, stderr } = await run([path.join(root, 'sim', script), '100', ...args], { cwd: root });
  assert.equal(err && err.code, 2, script);
  assert.match(stderr, message, script);
}

test('--wide without a map exits 2', async () => {
  for (const script of ['run.cjs', 'inspect.cjs']) {
    await refuses(script, ['--wide'], /--wide needs --map/);
  }
});

test('--poor without a map, or with --wide or a scenario, exits 2', async () => {
  for (const [script, args, message] of [
    ['run.cjs', ['--poor'], /--poor needs --map/],
    ['run.cjs', ['--map', '1', '--poor', '--wide'], /--poor cannot be combined with --wide/],
    ['run.cjs', ['--map', '1', '--poor', '--scenario', 'raid'], /--poor cannot be combined with --scenario/],
    ['run.cjs', ['--map', '1', '--reserved'], /--reserved needs --poor/],
    ['inspect.cjs', ['--map', '1', '--reserved'], /--reserved needs --poor/],
    ['inspect.cjs', ['--poor'], /--poor needs --map/],
    ['run.cjs', ['--map', '1', '--split'], /--split needs --poor/],
    ['inspect.cjs', ['--map', '1', '--split'], /--split needs --poor/],
    ['run.cjs', ['--map', '1', '--lapse'], /--lapse needs --poor/],
    ['run.cjs', ['--map', '1', '--poor', '--reserved', '--lapse'], /--lapse cannot be combined with --reserved/],
    ['inspect.cjs', ['--map', '1', '--lapse'], /--lapse needs --poor/],
    ['inspect.cjs', ['--map', '1', '--poor', '--reserved', '--lapse'], /--lapse cannot be combined with --reserved/],
    ['run.cjs', ['--map', '1', '--contest', '6700'], /--contest needs --poor/],
    ['run.cjs', ['--map', '1', '--poor', '--contest', 'x'], /--contest needs a tick/],
    ['inspect.cjs', ['--map', '1', '--poor', '--lapse', '--contest', '5'], /--contest cannot be combined/],
    ['inspect.cjs', ['--map', '1', '--poor', '--wide'], /--poor cannot be combined with --wide/],
  ]) {
    await refuses(script, args, message);
  }
});

test('closed ticks are split by why, add up, and the reason goes on while nobody is there', () => {
  const closed = (record) => ({ remote: { HOME: { EAST: { hostile: 1, ...record } } } });
  const reasons = watchReasons();
  const remote = watchRemote({});
  const read = (memory, armed, time = 10) => {
    reasons.read(memory, { EAST: armed }, time);
    remote.read(memory);
  };
  read(closed(), [{ id: 'i', npc: true }, { id: 'p' }]);
  read(closed(), []);
  read(closed({ hurtBy: { p: 100 } }), [{ id: 'p' }]);
  read(closed(), []);
  read(closed({ hurtBy: { p: 5 } }), [{ id: 'p' }]);
  read({ remote: { HOME: { EAST: {} } } }, [{ id: 'p' }]);
  read(closed(), []);
  assert.deepEqual(reasons.seen, { invaders: 2, hurt: 2, unhurt: 2 });
  assert.equal(remote.seen.closedTicks, 6);
});
