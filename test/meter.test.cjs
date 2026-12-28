const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { execFileSync } = require('child_process');
const { countActions, watchRemote } = require('../sim/meter.cjs');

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

test('--wide without a map exits 2', () => {
  for (const script of ['run.cjs', 'inspect.cjs']) {
    assert.throws(
      () => execFileSync(process.execPath, [path.join(root, 'sim', script), '100', '--wide'], { cwd: root, stdio: 'pipe', encoding: 'utf8' }),
      (err) => err.status === 2 && /--wide needs --map/.test(err.stderr),
      script,
    );
  }
});

test('--poor without a map, or with --wide or a scenario, exits 2', () => {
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
    assert.throws(
      () => execFileSync(process.execPath, [path.join(root, 'sim', script), '100', ...args], { cwd: root, stdio: 'pipe', encoding: 'utf8' }),
      (err) => err.status === 2 && message.test(err.stderr),
    );
  }
});
