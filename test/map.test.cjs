const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const { HOME, generateMap } = require('../sim/map.cjs');
const { seeds, main } = require('../sim/bench.cjs');

const SEEDS = Array.from({ length: 50 }, (_, i) => String(i + 1));
const NEIGHBORS = { W0N2: [0, -1], E0N1: [1, 0], W0N0: [0, 1], W1N1: [-1, 0] };

const wall = (room, x, y) => room.terrain[y * 50 + x] === '1';
const onEdge = (x, y) => x === 0 || y === 0 || x === 49 || y === 49;

function openEdges(room) {
  const tiles = [];
  for (let y = 0; y < 50; y++) {
    for (let x = 0; x < 50; x++) if (onEdge(x, y) && !wall(room, x, y)) tiles.push([x, y]);
  }
  return tiles;
}

// Its own search, so it does not trust the generator's check.
function walkable(room, spawn) {
  const taken = new Set([...room.objects, spawn].map((o) => `${o.x},${o.y}`));
  const seen = new Set([`${spawn.x},${spawn.y}`]);
  const queue = [[spawn.x, spawn.y]];
  while (queue.length) {
    const [x, y] = queue.pop();
    for (const dx of [-1, 0, 1]) {
      for (const dy of [-1, 0, 1]) {
        const [nx, ny] = [x + dx, y + dy];
        const key = `${nx},${ny}`;
        if (nx < 0 || ny < 0 || nx > 49 || ny > 49 || seen.has(key) || taken.has(key) || wall(room, nx, ny)) continue;
        seen.add(key);
        queue.push([nx, ny]);
      }
    }
  }
  return seen;
}

test('the same seed gives the same world, different seeds give different terrain', () => {
  assert.deepEqual(generateMap('7'), generateMap(7));
  const terrain = new Set(SEEDS.map((s) => generateMap(s).rooms[HOME].terrain));
  assert.equal(terrain.size, SEEDS.length);
});

test('on 50 seeds the spawn reaches both sources, the controller and the exits', () => {
  for (const seed of SEEDS) {
    const { spawn, rooms } = generateMap(seed);
    const home = rooms[HOME];
    assert.deepEqual(home.objects.map((o) => o.type).sort(), ['controller', 'mineral', 'source', 'source'], seed);
    const seen = walkable(home, spawn);
    for (const o of home.objects) {
      const next = [-1, 0, 1].some((dx) => [-1, 0, 1].some((dy) => seen.has(`${o.x + dx},${o.y + dy}`)));
      assert.ok(next, `seed ${seed}: ${o.type} is out of reach`);
    }
    const exits = openEdges(home);
    assert.ok(exits.length > 0, seed);
    assert.ok(exits.every(([x, y]) => seen.has(`${x},${y}`)), `seed ${seed}: an exit is out of reach`);
  }
});

test('exits lead to at least two neighbors with sources, and match on both sides', () => {
  for (const seed of SEEDS) {
    const { rooms } = generateMap(seed);
    const neighbors = Object.keys(rooms).filter((name) => name !== HOME);
    assert.ok(neighbors.length >= 2, seed);
    let matched = 0;
    for (const name of neighbors) {
      const [dx, dy] = NEIGHBORS[name];
      assert.ok(rooms[name].objects.some((o) => o.type === 'source'), seed);
      // The far side of each shared edge is the same position in the other room.
      const shared = openEdges(rooms[HOME]).filter(([x, y]) => (dx ? x === (dx > 0 ? 49 : 0) : y === (dy > 0 ? 49 : 0)));
      const facing = openEdges(rooms[name]);
      assert.deepEqual(facing, shared.map(([x, y]) => [x - 49 * dx, y - 49 * dy]), `seed ${seed}: ${name}`);
      matched += shared.length;
    }
    assert.equal(matched, openEdges(rooms[HOME]).length, `seed ${seed}: an exit leads nowhere`);
  }
});

test('the bench seeds are three fixed ones and one from the UTC date', () => {
  assert.deepEqual(seeds(new Date('2026-12-27T23:30:00-05:00')), ['1', '2', '3', '20261228']);
});

test('a map that crashes still gets a RESULT line, and the others run', async (t) => {
  const log = t.mock.method(console, 'log', () => {});
  t.mock.method(process.stdout, 'write', () => true);
  const started = [];
  const fakeSpawn = (cmd, args) => {
    const seed = args[args.indexOf('--map') + 1];
    started.push(seed);
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter() });
    setImmediate(() => {
      if (seed !== 'bad') child.stdout.emit('data', `RESULT {"seed":"${seed}","pass":true}\n`);
      child.emit('close', seed === 'bad' ? 1 : 0);
    });
    return child;
  };

  assert.equal(await main(100, ['bad', 'good'], fakeSpawn), 1);
  assert.deepEqual(started, ['bad', 'good']);
  assert.ok(log.mock.calls.some((c) => c.arguments[0] === 'RESULT {"seed":"bad","ticks":100,"pass":false,"crashed":true}'));
  assert.equal(await main(100, ['good'], fakeSpawn), 0);
});
