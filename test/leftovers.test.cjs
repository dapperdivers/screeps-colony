const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { run, runScript } = require('./child.cjs');
const { generateMap } = require('../sim/map.cjs');

const root = path.join(__dirname, '..');
const node = async (...args) => {
  const { err, stdout, stderr } = await run(args, { cwd: root, maxBuffer: 64 * 1024 * 1024 });
  return { code: err ? err.code : 0, stdout, stderr };
};

test('--leftovers without a map, or with --poor or --scenario, exits 2 and runs nothing', async () => {
  const cases = [[], ['ring', '--map', '1'], ['--map', '1', '--poor'], ['--map', '1', '--scenario', 'raid']];
  const results = await Promise.all(cases.map((args) => node(path.join('sim', 'run.cjs'), '2000', '--leftovers', ...args)));
  for (const [i, { code, stdout, stderr }] of results.entries()) {
    assert.equal(code, 2, cases[i].join(' '));
    assert.match(stderr, /--leftovers/);
    assert.doesNotMatch(stdout, /RESULT/);
  }
});

// A server keeps its process alive, so each start has one of its own.
const SCRIPT = (leftovers) => `
const { log } = console; // the server replaces it
const { startColony, stopColony } = require('./sim/world.cjs');
(async () => {
  const { server, leftovers, rooms } = await startColony({ src: 'src', seed: '1', wide: true, leftovers: ${JSON.stringify(leftovers)} });
  const theirs = [];
  const walls = [];
  for (const room of rooms) {
    for (const o of await server.world.roomObjects(room)) {
      if (o.user === 'rival') theirs.push([room, o.type, o.x, o.y]);
      if (o.type === 'constructedWall') walls.push([room, o.x, o.y, o.hits]);
    }
  }
  const result = JSON.stringify({ leftovers, theirs, walls });
  require('fs').writeFileSync(process.env.SIM_RESULT, result);
  stopColony(server);
  log(result);
  process.exit(0);
})();`;

// Which tiles can be walked to from the tile `start`.
function walk(terrain, blocked, start) {
  const seen = new Set([start]);
  for (const i of seen) {
    for (const dy of [-50, 0, 50]) {
      for (const dx of [-1, 0, 1]) {
        const next = i + dy + dx;
        if ((i % 50) + dx >= 0 && (i % 50) + dx < 50 && next >= 0 && next < 2500 && terrain[next] !== '1' && !blocked.has(next)) seen.add(next);
      }
    }
  }
  return seen;
}

test('compare and lab.json take leftovers as true or "walls", with a map only', () => {
  const { parseArgs, parseLab } = require('../sim/compare.cjs');
  assert.equal(parseArgs(['--map', '1', '--leftovers'], null).leftovers, true);
  assert.equal(parseArgs(['--leftovers', 'walls', '--map', '1'], null).leftovers, 'walls');
  assert.equal(parseArgs(['--map', '1'], '{"leftovers":"walls"}').leftovers, 'walls');
  assert.throws(() => parseLab('{"leftovers":"ring"}'), /leftovers in lab.json must be/);
  assert.throws(() => parseArgs(['--leftovers'], null), /--leftovers needs --map/);
  assert.throws(() => parseArgs(['--map', '1', '--poor', '--leftovers'], null), /--leftovers cannot be combined/);
});

test('--leftovers puts the same buildings into the rooms with two sources, and cuts nothing off', async () => {
  const [first, second, without, ringed] = (await Promise.all([true, true, false, 'walls'].map((on) => runScript(['-e', SCRIPT(on)], { cwd: root })))).map(({ stdout, stderr }) => {
    assert.equal(stderr, '');
    return JSON.parse(stdout);
  });
  assert.deepEqual(without, { leftovers: 0, theirs: [], walls: [] });
  assert.deepEqual(first, second);
  const map = generateMap('1', { wide: true });
  // With walls the same buildings, and no way from any exit to the tiles beside the controller.
  assert.deepEqual({ ...ringed, walls: [] }, first);
  for (const name of new Set(ringed.theirs.map(([room]) => room))) {
    const { terrain, objects } = map.rooms[name];
    const { x, y } = objects.find((o) => o.type === 'controller');
    const ring = ringed.walls.filter(([room]) => room === name);
    assert.ok(ring.length > 0 && ring.every(([, wx, wy, hits]) => Math.max(Math.abs(wx - x), Math.abs(wy - y)) === 2 && hits === 100000));
    const inside = walk(terrain, new Set(ring.map(([, wx, wy]) => wy * 50 + wx)), y * 50 + x);
    assert.ok([...inside].every((i) => Math.max(Math.abs((i % 50) - x), Math.abs(Math.floor(i / 50) - y)) < 2));
  }
  const sources = (name) => map.rooms[name].objects.filter((o) => o.type === 'source').length;
  const expected = Object.keys(map.rooms).filter((name) => name !== 'W0N1' && sources(name) === 2);
  assert.ok(expected.length > 0);
  assert.equal(first.leftovers, expected.length);
  assert.deepEqual([...new Set(first.theirs.map(([room]) => room))].sort(), expected.sort());
  assert.equal(first.theirs.length, 12 * expected.length);
  for (const name of expected) {
    const { terrain, objects } = map.rooms[name];
    const at = ({ x, y }) => y * 50 + x;
    const rocks = new Set(objects.map(at));
    const built = first.theirs.filter(([room]) => room === name).map(([, , x, y]) => at({ x, y }));
    const range = (a, x, y) => Math.max(Math.abs((a % 50) - x), Math.abs(Math.floor(a / 50) - y));
    for (const o of objects) assert.ok(built.every((i) => range(i, o.x, o.y) >= (o.type === 'controller' ? 4 : o.type === 'source' ? 3 : 1)));
    // Every tile that could be walked to from an exit still can, but for the ones built on.
    const exit = [...terrain].findIndex((value, i) => value !== '1' && (i < 50 || i >= 2450 || i % 50 === 0 || i % 50 === 49));
    const before = walk(terrain, rocks, exit);
    const after = walk(terrain, new Set([...rocks, ...built]), exit);
    assert.deepEqual([...before].filter((i) => !after.has(i)).sort(), built.filter((i) => before.has(i)).sort());
  }
});
