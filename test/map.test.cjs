const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const { createHash } = require('crypto');
const { EventEmitter } = require('events');
const { HOME, generateMap } = require('../sim/map.cjs');
const { addContest, addLapse, lapseLeft, rivalTakes } = require('../sim/world.cjs');
const { seeds, queueFor, main, LIMIT_MS, RAID_TICKS } = require('../sim/bench.cjs');

const SEEDS = Array.from({ length: 50 }, (_, i) => String(i + 1));
const NEIGHBORS = { W0N2: [0, -1], E0N1: [1, 0], W0N0: [0, 1], W1N1: [-1, 0] };
const OUTER = { W0N2: 'W0N3', E0N1: 'E1N1', W0N0: 'W0S0', W1N1: 'W2N1' };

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

test('every neighbor has a mineral in rock that a creep can reach from the exit', () => {
  for (const seed of SEEDS) {
    const { rooms } = generateMap(seed);
    for (const [name, room] of Object.entries(rooms)) {
      if (!NEIGHBORS[name]) continue;
      const minerals = room.objects.filter((o) => o.type === 'mineral');
      assert.equal(minerals.length, 1, `seed ${seed}: ${name}`);
      const [{ x, y }] = minerals;
      assert.ok(wall(room, x, y), `seed ${seed}: ${name}`);
      assert.equal(room.objects.filter((o) => o.x === x && o.y === y).length, 1);
      const [ex, ey] = openEdges(room)[0];
      const seen = walkable(room, { x: ex, y: ey });
      assert.ok([-1, 0, 1].some((dx) => [-1, 0, 1].some((dy) => seen.has(`${x + dx},${y + dy}`))), `seed ${seed}: ${name}`);
    }
  }
});

// Tiles on the side of a neighbor room that faces away from home, or towards it.
const onSide = (name, away) => ([x, y]) => {
  const [dx, dy] = NEIGHBORS[name];
  const far = (away ? 1 : -1) * (dx || dy) > 0 ? 49 : 0;
  return (dx ? x : y) === far;
};

// The world as it was before the neighbors got their outer exits (#70): without the rooms behind them, and with rock
// where the exits are.
function withoutOuter({ spawn, rooms }) {
  const kept = Object.entries(rooms).filter(([name]) => name === HOME || NEIGHBORS[name]);
  return { spawn, rooms: Object.fromEntries(kept.map(([name, room]) => {
    if (name === HOME) return [name, room];
    const tiles = [...room.terrain];
    for (const [x, y] of openEdges(room).filter(onSide(name, true))) tiles[y * 50 + x] = '1';
    return [name, { ...room, terrain: tiles.join('') }];
  })) };
}

// A different world would make every earlier score useless. If this has to change, say so in the pull request.
test('the bench maps stay the same: terrain, spawn and everything but the neighbors\' minerals and outer exits', () => {
  const hash = (seed) => {
    const { spawn, rooms } = withoutOuter(generateMap(seed));
    const kept = Object.entries(rooms).map(([name, { terrain, objects }]) => [name, terrain, objects.filter((o) => name === HOME || o.type !== 'mineral')]);
    return createHash('sha256').update(JSON.stringify([spawn, kept])).digest('hex').slice(0, 16);
  };
  assert.deepEqual(['1', '2', '3'].map(hash), ['a0203f13cc1fa864', '52b3eec36391da5a', 'eacfe44b33b598c8']);
});

// The same world with nothing left out, taken before --wide was added (#76).
test('without --wide nothing at all changes in the bench maps', () => {
  const hash = (seed) => createHash('sha256').update(JSON.stringify(generateMap(seed))).digest('hex').slice(0, 16);
  assert.deepEqual(['1', '2', '3'].map(hash), ['5d910451183ca964', 'f1341c42c289c2b5', '6f276766eb8c214c']);
});

const FAR = { W0N2: 'W0N4', E0N1: 'E2N1', W0N0: 'W0S1', W1N1: 'W3N1' };

test('a wide map keeps the home room and the neighbors, and adds a room to mine and an empty one behind each', () => {
  for (const seed of SEEDS) {
    const [{ spawn, rooms }, wide] = [generateMap(seed), generateMap(seed, { wide: true })];
    assert.deepEqual(wide, generateMap(seed, { wide: true }));
    assert.deepEqual(wide.spawn, spawn);
    const neighbors = Object.keys(rooms).filter((name) => NEIGHBORS[name]);
    for (const name of [HOME, ...neighbors]) assert.deepEqual(wide.rooms[name], rooms[name], `seed ${seed}: ${name}`);
    assert.deepEqual(Object.keys(wide.rooms).sort(), [...Object.keys(rooms), ...neighbors.map((name) => FAR[name])].sort());
    for (const name of neighbors) {
      const types = wide.rooms[OUTER[name]].objects.map((o) => o.type);
      assert.ok([1, 2].includes(types.filter((type) => type === 'source').length), `seed ${seed}: ${name}`);
      assert.deepEqual(types.filter((type) => type !== 'source'), ['controller', 'mineral']);
      const far = wide.rooms[FAR[name]];
      assert.deepEqual(far.objects, []);
      assert.ok(openEdges(far).length >= 4);
    }
  }
});

// Walks over the borders like a creep, with a search of its own. Returns the tiles reached in each room.
function reach(seed, { spawn, rooms }) {
  const step = (name, dx, dy) => {
  const [, we, x, ns, y] = name.match(/^([WE])(\d+)([NS])(\d+)$/);
  const nx = (we === 'E' ? Number(x) : -1 - x) + dx;
  const ny = (ns === 'S' ? Number(y) : -1 - y) + dy;
  return `${nx >= 0 ? `E${nx}` : `W${-1 - nx}`}${ny >= 0 ? `S${ny}` : `N${-1 - ny}`}`;
  };
  const reached = {}; // room -> the tiles a creep can stand on
  const queue = [[HOME, spawn.x, spawn.y]];
  while (queue.length) {
    const [name, x, y] = queue.pop();
    if (reached[name] && reached[name].has(`${x},${y}`)) continue;
    const seen = walkable(rooms[name], { x, y });
    reached[name] = new Set([...(reached[name] || []), ...seen]);
    for (const [ex, ey] of openEdges(rooms[name]).filter(([ex, ey]) => seen.has(`${ex},${ey}`))) {
      const [dx, dy] = [ex === 0 ? -1 : ex === 49 ? 1 : 0, ey === 0 ? -1 : ey === 49 ? 1 : 0];
      const next = step(name, dx, dy);
      assert.ok(rooms[next], `seed ${seed}: ${name} opens to ${next}`);
      assert.ok(!wall(rooms[next], ex - 49 * dx, ey - 49 * dy), `seed ${seed}: ${name} and ${next} do not match`);
      queue.push([next, ex - 49 * dx, ey - 49 * dy]);
    }
  }
  return reached;
}

test('on a wide map every source and controller, and every empty room, can be reached from the spawn', () => {
  for (const seed of SEEDS) {
    const map = generateMap(seed, { wide: true });
    const { rooms } = map;
    const reached = reach(seed, map);
    assert.deepEqual(Object.keys(reached).sort(), Object.keys(rooms).sort(), seed);
    for (const [name, { objects }] of Object.entries(rooms)) {
      for (const { type, x, y } of objects) {
        const near = [-1, 0, 1].some((dx) => [-1, 0, 1].some((dy) => reached[name].has(`${x + dx},${y + dy}`)));
        assert.ok(near, `seed ${seed}: ${type} in ${name}`);
      }
    }
  }
});

test('every neighbor has one exit to an empty room behind it that nobody owns', () => {
  for (const seed of SEEDS) {
    const { rooms } = generateMap(seed);
    const neighbors = Object.keys(rooms).filter((name) => NEIGHBORS[name]);
    assert.deepEqual(Object.keys(rooms).sort(), [HOME, ...neighbors, ...neighbors.map((name) => OUTER[name])].sort());
    for (const name of neighbors) {
      const [dx, dy] = NEIGHBORS[name];
      const gate = openEdges(rooms[name]).filter(onSide(name, true));
      assert.ok(gate.length >= 4 && gate.length <= 11, `seed ${seed}: ${name}`);
      const [first, last] = [gate[0], gate[gate.length - 1]];
      assert.equal(Math.max(last[0] - first[0], last[1] - first[1]), gate.length - 1, 'one opening');
      const outer = rooms[OUTER[name]];
      assert.deepEqual(outer.objects, []);
      assert.deepEqual(openEdges(outer), gate.map(([x, y]) => [x - 49 * dx, y - 49 * dy]));
      assert.ok([...outer.terrain].every((tile, i) => tile === '0' || onEdge(i % 50, Math.floor(i / 50))));
      const [ex, ey] = openEdges(rooms[name]).find(onSide(name, false));
      const seen = walkable(rooms[name], { x: ex, y: ey });
      assert.ok(gate.every(([x, y]) => seen.has(`${x},${y}`) && seen.has(`${x - dx},${y - dy}`)), `seed ${seed}: ${name}`);
    }
  }
});

test('exits lead to at least two neighbors with sources, and match on both sides', () => {
  for (const seed of SEEDS) {
    const { rooms } = generateMap(seed);
    const neighbors = Object.keys(rooms).filter((name) => NEIGHBORS[name]);
    assert.ok(neighbors.length >= 2, seed);
    let matched = 0;
    for (const name of neighbors) {
      const [dx, dy] = NEIGHBORS[name];
      assert.ok(rooms[name].objects.some((o) => o.type === 'source'), seed);
      // The far side of each shared edge is the same position in the other room.
      const shared = openEdges(rooms[HOME]).filter(([x, y]) => (dx ? x === (dx > 0 ? 49 : 0) : y === (dy > 0 ? 49 : 0)));
      const facing = openEdges(rooms[name]).filter(onSide(name, false));
      assert.deepEqual(facing, shared.map(([x, y]) => [x - 49 * dx, y - 49 * dy]), `seed ${seed}: ${name}`);
      matched += shared.length;
    }
    assert.equal(matched, openEdges(rooms[HOME]).length, `seed ${seed}: an exit leads nowhere`);
  }
});

test('the bench seeds are three fixed ones and one from the UTC date', () => {
  assert.deepEqual(seeds(new Date('2026-12-27T23:30:00-05:00')), ['1', '2', '3', '20261228']);
});

// The output of main() for the tests that don't read it. Never mock process.stdout: the test runner reports through it.
const quiet = () => {};

test('a map that crashes still gets a RESULT line, and the others run', async (t) => {
  const out = t.mock.fn();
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

  assert.equal(await main(100, ['bad', 'good'], fakeSpawn, undefined, undefined, out), 1);
  // The long run comes first, then the live-like ones, the grown ones, live with two rooms, the runs with GCL, live on maps 2 and 3 with three rooms and with two, then the maps that aren't fixed, the sale, level 8 on map 1, the wide map 1 from level 7, the player's raiders on map 1 and on deep poor map 1, the rich map with a rival, the passage on map 3, then (what hardly moves) the invaders, the cores, the raids and the raids on maps 8, 9 and 10.
  assert.deepEqual(started, ['1', '1', '1', '1', '1', '1', '1', '20261228', '2', '3', '2', '3', 'bad', 'good', '1', '1', '1', '1', '1', '20261228', '20261228', '20261228', '3', '3', '1', 'bad', 'good', '8', '9', '10']);
  const printed = out.mock.calls.map((c) => String(c.arguments[0])).join('');
  assert.ok(printed.includes('\nRESULT {"seed":"bad","ticks":5000,"pass":false,"crashed":true}\n'));
  assert.ok(printed.includes('\nRESULT {"seed":"bad","ticks":2000,"scenario":"raid","pass":false,"crashed":true}\n'));
  assert.equal(await main(100, ['good'], fakeSpawn, undefined, undefined, out), 0);
});

test('the run with a rival has its own heading, and says so when it crashes', async (t) => {
  const out = t.mock.fn();
  const fakeSpawn = (cmd, args) => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter() });
    setImmediate(() => {
      if (!args.includes('--contest')) child.stdout.emit('data', 'RESULT {"pass":true}\n');
      child.emit('close', 0);
    });
    return child;
  };
  assert.equal(await main(100, ['1'], fakeSpawn, undefined, undefined, out), 1);
  const printed = out.mock.calls.map((c) => String(c.arguments[0])).join('');
  for (const late of [0, 3, 7]) assert.ok(printed.includes(contestLine(late, 'crashed')), `late ${late}`);
});

const contestLine = (late, why) => `map 20261228 level 4 contest 1000 late ${late} gcl 2\nRESULT {"seed":"20261228","contest":1000,"late":${late},"level":4,"gcl":2,"ticks":3000,"pass":false,"${why}":true}\n`;

test('the three contest lines say their start when they are stopped or never start', async (t) => {
  const contest = (args) => args.includes('--contest');
  const printed = async (atOnce, hangs) => {
    t.mock.method(os, 'availableParallelism', () => atOnce);
    const out = t.mock.fn();
    await main(100, ['1'], fakeSim({ hangs }).start, 50, 10, out);
    return out.mock.calls.map((c) => String(c.arguments[0])).join('');
  };
  const stopped = await printed(4, contest);
  for (const late of [0, 3, 7]) assert.ok(stopped.includes(contestLine(late, 'timedOut')), `stopped, late ${late}`);
  assert.match(stopped, /stopped: map 20261228 level 4 contest 1000 late 0 gcl 2, map [^;]* late 3 gcl 2, map [^;]* late 7 gcl 2;/);
  // The one core is still on the long run when the time is up.
  const never = await printed(1, (args) => args[0] === '300');
  for (const late of [0, 3, 7]) {
    assert.ok(never.includes(contestLine(late, 'timedOut')), `never started, late ${late}`);
    assert.match(never, new RegExp(`never started: [^;]*contest 1000 late ${late} gcl 2`));
  }
});

test('a contest line says its start, also 0, and is trimmed to what the notices have room for', async (t) => {
  const out = t.mock.fn();
  // As sim/run.cjs, which leaves `late` out for a start at tick 0.
  const line = (args) => `RESULT ${JSON.stringify({ held: { W0N0: [1, 2, 0] }, controllerEnergy: 5, containers: [1], homes: {}, progress: 7, pass: true, ...(args.includes('--late') && args.at(-1) !== '0' && { late: Number(args.at(-1)) }) })}\n`;
  await main(100, ['1'], fakeSim({ line }).start, undefined, undefined, out);
  const results = resultsOf(out);
  const contest = results.filter((r) => 'late' in r);
  assert.deepEqual(contest.map((r) => r.late).sort(), [0, 3, 7]);
  for (const r of contest) assert.deepEqual(Object.keys(r).sort(), ['controllerEnergy', 'held', 'late', 'pass']);
  assert.ok(results.some((r) => 'homes' in r && 'containers' in r));
});

test('a wide run has its own heading, and says it was wide when it crashes', async (t) => {
  const out = t.mock.fn();
  const fakeSpawn = (cmd, args) => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter() });
    setImmediate(() => {
      if (!(args.includes('--wide') && args.includes('7'))) child.stdout.emit('data', 'RESULT {"pass":true}\n');
      child.emit('close', 0);
    });
    return child;
  };
  assert.equal(await main(100, ['1'], fakeSpawn, undefined, undefined, out), 1);
  const printed = out.mock.calls.map((c) => String(c.arguments[0])).join('');
  assert.ok(printed.includes('map 1 level 7 wide\nRESULT {"seed":"1","wide":true,"level":7,"ticks":5000,"pass":false,"crashed":true}\n'));
});

test('the run with invader cores has its own heading, and says so when it crashes', async (t) => {
  const out = t.mock.fn();
  const fakeSpawn = (cmd, args) => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter() });
    setImmediate(() => {
      if (!args.includes('--cores')) child.stdout.emit('data', 'RESULT {"pass":true}\n');
      child.emit('close', 0);
    });
    return child;
  };
  assert.equal(await main(100, ['1'], fakeSpawn, undefined, undefined, out), 1);
  const printed = out.mock.calls.map((c) => String(c.arguments[0])).join('');
  assert.ok(printed.includes('map 1 level 4 cores\nRESULT {"seed":"1","cores":true,"coresFrom":500,"level":4,"ticks":5000,"pass":false,"crashed":true}\n'));
});

test('the run with a player\'s raiders has its own heading, and says so when it crashes', async (t) => {
  const out = t.mock.fn();
  const fakeSpawn = (cmd, args) => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter() });
    setImmediate(() => {
      if (!args.includes('--raiders')) child.stdout.emit('data', 'RESULT {"pass":true}\n');
      child.emit('close', 0);
    });
    return child;
  };
  assert.equal(await main(100, ['1'], fakeSpawn, undefined, undefined, out), 1);
  const printed = out.mock.calls.map((c) => String(c.arguments[0])).join('');
  assert.ok(printed.includes('map 1 level 4 raiders\nRESULT {"seed":"1","raiders":1000,"level":4,"ticks":10000,"pass":false,"crashed":true}\n'));
});

test('the run with a market has its own heading, and says so when it crashes', async (t) => {
  const out = t.mock.fn();
  const fakeSpawn = (cmd, args) => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter() });
    setImmediate(() => {
      if (!args.includes('--market')) child.stdout.emit('data', 'RESULT {"pass":true}\n');
      child.emit('close', 0);
    });
    return child;
  };
  assert.equal(await main(100, ['1'], fakeSpawn, undefined, undefined, out), 1);
  const printed = out.mock.calls.map((c) => String(c.arguments[0])).join('');
  assert.ok(printed.includes('map 1 level 8 market\nRESULT {"seed":"1","level":8,"market":true,"prices":{"GH":9.15,"XGH2O":18.57},"ticks":5000,"pass":false,"crashed":true}\n'));
});

test('the bench runs the long runs first, then the raid on every map at a fixed length, what moves before what hardly does, and the raids last', async (t) => {
  const runs = [];
  const fakeSpawn = (cmd, args) => {
    // Which lines count `spent` is a test of its own below.
    runs.push(args.slice(1).filter((arg) => arg !== '--no-spent'));
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter() });
    setImmediate(() => {
      child.stdout.emit('data', 'RESULT {"pass":true}\n');
      child.emit('close', 0);
    });
    return child;
  };

  assert.equal(RAID_TICKS, 2000);
  assert.equal(await main(20000, ['1', '2'], fakeSpawn, undefined, undefined, quiet), 0);
  assert.deepEqual(runs, [
    // The long line: map 1 from level 1, three times as long, without --gcl. It takes longest, so it starts first.
    ['60000', '--map', '1'],
    // Starts like the live colony, with the third room, with the made-up rooms and without.
    ['10000', '--map', '1', '--from', 'live', '--beyond', '--detour', '--market', 'GH=19,mineral=4.12', '--gcl', '3'],
    ['10000', '--map', '1', '--from', 'live', '--gcl', '3'],
    // Three grown homes, and live as it is now.
    ['10000', '--map', '1', '--from', 'grown', '--gcl', '4'],
    // The same with the first home at level 7.
    ['10000', '--map', '1', '--from', 'grown', '--first-level', '7', '--gcl', '3'],
    ['10000', '--map', '1', '--from', 'live', '--gcl', '2'],
    ['8000', '--map', '1', '--level', '4', '--wide', '--gcl', '2'],
    ['10000', '--map', '20261228', '--level', '4', '--gcl', '2'],
    // The live-like lines on two more maps, for a mean of three.
    ...['3', '2'].flatMap((gcl) => ['2', '3'].map((seed) => ['4000', '--map', seed, '--from', 'live', '--gcl', gcl])),
    // Map 1 from level 1 is read off the long line, and Deploy plays maps 2 and 3 that way.
    ['5000', '--map', '1', '--level', '6', '--market', 'mineral=3.36', '--poor'],
    ['5000', '--map', '1', '--level', '8', '--market', 'GH=9.15,XGH2O=18.57'],
    ['5000', '--map', '1', '--level', '7', '--wide'],
    ['10000', '--map', '1', '--level', '4', '--raiders', '1000'],
    ['10000', '--map', '1', '--level', '5', '--poor', '--deep', '--raiders', '1000', '--gcl', '2'],
    ...['0', '3', '7'].map((late) => ['3000', '--map', '20261228', '--level', '4', '--contest', '1000', '--gcl', '2', '--late', late]),
    // A way one tile wide to a drop spot, with a raider next door (#372).
    ['800', '--map', '3', '--from', 'live', '--raiders', '200', '--raid-room', 'W0S1', '--passage', '1', '--gcl', '2'],
    // A pair of invaders with a boosted shooter (#373).
    ['1800', '--map', '3', '--level', '4', '--raiders', '200', '--invaders', 'smallMelee,smallRanged+'],
    ['5000', '--map', '1', '--level', '4', '--cores', '500'],
    ...['1', '2', '8', '9', '10'].map((seed) => ['2000', '--map', seed, '--scenario', 'raid']),
  ]);
});

test('a line has the energy mined at home and away, but not the rows per remote room, which the notices have no place for', async (t) => {
  const out = t.mock.fn();
  const { start } = fakeSim({ line: () => 'RESULT {"seed":"1","minedAway":13,"remote":{"W0N2":[1,9,0,0,0,0,0]},"pass":true}\n' });
  await main(100, ['1'], start, undefined, undefined, out);
  const results = resultsOf(out).filter((r) => !r.fromLong);
  assert.ok(results.length > 1);
  assert.ok(results.every((r) => r.minedAway === 13 && !('remote' in r)));
});

test('the contest line has a length of its own, whatever ticks are asked for', async () => {
  const { sims, start } = fakeSim();
  await main(100, ['1'], start, undefined, undefined, quiet);
  assert.deepEqual(sims.filter(({ args }) => args.includes('--contest')).map(({ args }) => args[0]), ['3000', '3000', '3000']);
});

// A simulator that ends at once, with `line(args)` as its output, or, for `hangs(args)`, only when it is killed: by
// `dies`, after printing `partial`.
function fakeSim({ line = () => 'RESULT {"pass":true}\n', hangs = () => false, partial = () => '', dies = 'SIGTERM' } = {}) {
  const sims = [];
  const start = (cmd, args) => {
    const sim = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), args: args.slice(1).filter((arg) => arg !== '--no-spent'), all: args.slice(1), signals: [] });
    sim.kill = (signal) => {
      sim.signals.push(signal);
      if (signal === dies) setImmediate(() => sim.emit('close', null));
      return true;
    };
    sims.push(sim);
    setImmediate(() => {
      if (hangs(sim.args)) return sim.stdout.emit('data', partial(sim.args));
      sim.stdout.emit('data', line(sim.args));
      sim.emit('close', 0);
    });
    return sim;
  };
  return { sims, start };
}

const resultsOf = (out) => {
  const lines = out.mock.calls.map((c) => String(c.arguments[0])).join('').split('\n');
  return lines.filter((l) => l.startsWith('RESULT ')).map((l) => JSON.parse(l.slice(7)));
};

test('past the limit no run starts, the running ones are stopped, and every planned run has one RESULT line', async (t) => {
  t.mock.method(os, 'availableParallelism', () => 3);
  const out = t.mock.fn();
  // The long run has printed its RESULT, the next half of one, the third nothing.
  const partial = (args) => (args[0] === '60000' ? 'RESULT {"seed":"1","pass":true,"energyAt":[5,7]}\n' : args.includes('--wide') ? 'tick 250: {}\nRESULT {"se' : '');
  const { sims, start } = fakeSim({ hangs: () => true, partial });

  assert.equal(await main(20000, ['1', '2'], start, 20, 10000, out), 1);
  assert.equal(sims.length, 3);
  assert.deepEqual(sims.map((sim) => sim.signals), [['SIGTERM'], ['SIGTERM'], ['SIGTERM']]);
  const results = resultsOf(out);
  // 28 runs and the line read off the long one.
  assert.equal(results.length, 29);
  assert.ok(results.every((r) => r.pass === false && r.timedOut === true && !r.crashed));
  assert.deepEqual(results[0], { long: true, seed: '1', pass: false, energyAt: [5, 7], timedOut: true });
  assert.deepEqual(results.find((r) => r.fromLong), { seed: '1', ticks: 20000, fromLong: true, controllerEnergy: 7, rcl: 1, pass: false, timedOut: true });
  assert.deepEqual(results.filter((r) => r.sale).map((r) => [r.seed, r.poor, r.level, r.market]), [['1', true, 6, true]]);
  assert.deepEqual(results.find((r) => r.from === 'live' && r.gcl === 3 && r.seed === '1'), { seed: '1', from: 'live', beyond: true, detour: true, market: true, prices: { GH: 19, mineral: 4.12 }, gcl: 3, ticks: 10000, pass: false, timedOut: true });
});

test('a long run that never ends gives a timedOut fromLong line without a score, and what is still there gets SIGKILL', async (t) => {
  t.mock.method(os, 'availableParallelism', () => 2);
  const out = t.mock.fn();
  const { sims, start } = fakeSim({ hangs: (args) => args[0] === '60000', dies: 'SIGKILL' });

  assert.equal(await main(20000, ['1'], start, 200, 20, out), 1);
  assert.deepEqual(sims[0].signals, ['SIGTERM', 'SIGKILL']);
  assert.ok(sims.slice(1).every((sim) => sim.signals.length === 0));
  assert.deepEqual(resultsOf(out).find((r) => r.fromLong), { seed: '1', ticks: 20000, fromLong: true, pass: false, timedOut: true });
});

test('the limit is 52 minutes, and its timer does not outlast the runs', async (t) => {
  assert.equal(LIMIT_MS, 52 * 60 * 1000);
  const set = t.mock.method(global, 'setTimeout');
  const cleared = t.mock.method(global, 'clearTimeout');
  const { sims, start } = fakeSim();
  assert.equal(await main(100, ['1'], start, undefined, undefined, quiet), 0);
  assert.ok(sims.every((sim) => sim.signals.length === 0));
  const call = set.mock.calls.find((c) => c.arguments[1] === LIMIT_MS);
  assert.ok(cleared.mock.calls.some((c) => c.arguments[0] === call.result));
});

test('the map 1 line has the score and level of the long run at those ticks', async (t) => {
  const out = t.mock.fn();
  const long = { seed: '1', pass: true, rcl: 6, energyAt: [11, 22, 33], levelAt: { 2: 200, 3: 900, 4: 20000, 5: 20010 }, roomsAt: { W1N0: 30000 } };
  const { sims, start } = fakeSim({ line: (args) => `RESULT ${JSON.stringify(args[0] === '60000' ? long : { pass: true })}\n` });

  assert.equal(await main(20000, ['1'], start, undefined, undefined, out), 0);
  assert.ok(!sims.some((sim) => sim.args.join(' ') === '20000 --map 1'));
  const printed = out.mock.calls.map((c) => String(c.arguments[0])).join('');
  assert.ok(printed.includes('map 1\nRESULT {"seed":"1","ticks":20000,"fromLong":true,"controllerEnergy":22,"rcl":4,"levelAt":{"2":200,"3":900,"4":20000},"pass":true}\n'));
});

test('the map 1 line is a crashed line when the long run crashed', async (t) => {
  const out = t.mock.fn();
  const { start } = fakeSim({ line: (args) => (args[0] === '60000' ? '' : 'RESULT {"pass":true}\n') });

  assert.equal(await main(20000, ['1'], start, undefined, undefined, out), 1);
  assert.deepEqual(resultsOf(out).find((r) => r.fromLong), { seed: '1', ticks: 20000, fromLong: true, pass: false, crashed: true });
});

test('map 1 is played when the long run can have no energyAt entry for its ticks', async (t) => {
  // Not a whole 10,000, or a long run too short for a curve.
  for (const ticks of [15000, 100]) {
    const { sims, start } = fakeSim();
    assert.equal(await main(ticks, ['1'], start, undefined, undefined, quiet), 0);
    assert.equal(sims.filter((sim) => sim.args.join(' ') === `${ticks} --map 1`).length, 1);
    // The run with a second room plays as many, 10,000 at most.
    assert.ok(sims.some((sim) => sim.args.join(' ') === `${Math.min(ticks, 8000)} --map 1 --level 4 --wide --gcl 2`));
  }
});

test('the long line has its own heading and mark, three times the ticks, also when it crashes', async (t) => {
  for (const crashes of [false, true]) {
    const out = t.mock.fn();
    const fakeSpawn = (cmd, args) => {
      const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter() });
      setImmediate(() => {
        if (!crashes) child.stdout.emit('data', 'RESULT {"pass":true}\n');
        child.emit('close', 0);
      });
      return child;
    };
    assert.equal(await main(100, ['2'], fakeSpawn, undefined, undefined, out), crashes ? 1 : 0);
    const printed = out.mock.calls.map((c) => String(c.arguments[0])).join('');
        assert.ok(printed.includes(crashes ? 'map 1 long\nRESULT {"seed":"1","long":true,"ticks":300,"pass":false,"crashed":true}\n' : 'map 1 long\nRESULT {"long":true,"pass":true}\n'));
    assert.equal(printed.match(/"long":true/g).length, 1);
  }
});

test('the rich map is marked in its RESULT line, also when it crashes, and today\'s run of the same map is not', async (t) => {
  for (const crashes of [false, true]) {
    const out = t.mock.fn();
    const fakeSpawn = (cmd, args) => {
      const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter() });
      setImmediate(() => {
        if (!crashes) child.stdout.emit('data', `RESULT {"seed":"${args[args.indexOf('--map') + 1]}","pass":true}\n`);
        child.emit('close', 0);
      });
      return child;
    };
    assert.equal(await main(100, ['20261228'], fakeSpawn, undefined, undefined, out), crashes ? 1 : 0);
    const printed = out.mock.calls.map((c) => String(c.arguments[0])).join('');
        const rest = crashes ? '"ticks":5000,"pass":false,"crashed":true' : '"pass":true';
    assert.ok(printed.includes(`map 20261228\nRESULT {"seed":"20261228",${rest}}\n`));
    // One rich line, the one from level 4 with GCL.
    assert.equal(printed.match(/"rich":true/g).length, 1);
    assert.ok(printed.includes('map 20261228 level 4 rich gcl 2\nRESULT {'));
  }
});

test('the run with GCL has its own heading, and says so when it crashes', async (t) => {
  const out = t.mock.fn();
  const fakeSpawn = (cmd, args) => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter() });
    setImmediate(() => {
      if (!args.includes('--gcl')) child.stdout.emit('data', 'RESULT {"pass":true}\n');
      child.emit('close', 0);
    });
    return child;
  };
  assert.equal(await main(100, ['1'], fakeSpawn, undefined, undefined, out), 1);
  const printed = out.mock.calls.map((c) => String(c.arguments[0])).join('');
  assert.ok(printed.includes('map 1 level 4 wide gcl 2\nRESULT {"seed":"1","wide":true,"level":4,"gcl":2,"ticks":100,"pass":false,"crashed":true}\n'));
});

test('the bench counts spent only for the live-like and grown lines of map 1', async () => {
  const { sims, start } = fakeSim({ line: () => 'RESULT {"pass":true}\n' });
  await main(20000, seeds(), start, LIMIT_MS, 10, () => {});
  assert.deepEqual(sims.filter((sim) => !sim.all.includes('--no-spent')).map((sim) => sim.args.slice(0, 5).join(' ')),
    ['10000 --map 1 --from live', '10000 --map 1 --from live', '10000 --map 1 --from grown', '10000 --map 1 --from grown', '10000 --map 1 --from live']);
});

test('a failed raid makes the bench exit 1, after every run has finished', async (t) => {
  const out = t.mock.fn();
  let finished = 0;
  const fakeSpawn = (cmd, args) => {
    const raid = args.includes('raid');
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter() });
    setImmediate(() => {
      child.stdout.emit('data', `RESULT {"pass":${!raid}}\n`);
      child.emit('close', raid ? 1 : 0);
      finished++;
    });
    return child;
  };

  assert.equal(await main(20000, ['1', '2', '3'], fakeSpawn, undefined, undefined, out), 1);
  assert.equal(finished, 29);
  const printed = out.mock.calls.map((c) => String(c.arguments[0])).join('');
  assert.equal(printed.match(/map \d+( live( beyond detour( market)?| raiders passage 1)? gcl [23]| grown gcl 4| grown first level 7 gcl 3| raid| poor| level \d sale poor| level \d poor deep( raiders)? gcl \d| rich| long| level \d( wide| poor| rich)?( contest \d+ late \d+)?( gcl \d)?( market)?( cores)?( raiders| invaders)?)?\n/g).length, 30); // one more: map 1, read off the long line
  assert.ok(printed.includes('map 1 raid\n'));
});

test('the queue has none of the lines that never moved alone', async (t) => {
  const { sims, start } = fakeSim();
  assert.equal(await main(20000, seeds(), start, undefined, undefined, quiet), 0);
  const runs = sims.map((sim) => sim.args.join(' '));
  // The rich map with one room, the poor maps with one room, map 1 from levels 4 and 7, and the wide maps with one room
  // from level 4 (#299).
  for (const gone of ['20000 --map 1 --poor', '20000 --map 2 --poor', '20000 --map 20261228', '20000 --map 3 --poor', '5000 --map 1 --level 4', '20000 --map 1 --level 4 --wide', '5000 --map 2 --level 4 --wide', '5000 --map 3 --level 4 --wide']) assert.ok(!runs.includes(gone), gone);
  assert.ok(!runs.some((run) => run.startsWith('5000 --map 1 --level 7 --market')));
  // What Deploy or another line shows: maps 2 and 3 from level 1, the deep poor map 2, the market from level 6 and
  // level 5 (#321).
  for (const gone of [/^\d+ --map [23]$/, /--map 2 .*--deep/, /--book|--market GH=9\.15$/, /^\d+ --map 1 --level 5$/]) assert.ok(!runs.some((run) => gone.test(run)), String(gone));
  // Today's map from level 1 is short, but it and the raids of the fixed maps stay.
  const today = seeds().at(-1);
  for (const run of [`5000 --map ${today}`, `2000 --map ${today} --scenario raid`, '2000 --map 2 --scenario raid', '2000 --map 3 --scenario raid']) assert.ok(runs.includes(run), run);
});

test('the summary line comes once, last, and names the runs never started and those stopped', async (t) => {
  t.mock.method(os, 'availableParallelism', () => 2);
  const out = t.mock.fn();
  // The long run hangs without a line; the other core plays six runs that have their seconds, then hangs on the next.
  const { sims, start } = fakeSim({ line: () => 'RESULT {"pass":true,"seconds":1000}\n', hangs: (args) => args[0] === '60000' || args.includes('20261228') });

  assert.equal(await main(20000, ['1'], start, 100, 1000, out), 1);
  assert.equal(sims.length, 8);
  const printed = out.mock.calls.map((c) => String(c.arguments[0]));
  const lines = printed.join('').split('\n');
  assert.equal(lines.filter((l) => l.startsWith('benchmark seconds')).length, 1);
  assert.equal(printed.at(-1), `${lines.at(-2)}\n`);
  const [, sum, never, stopped] = /^benchmark seconds: (\d+) summed over all runs, 2 at once; limit 0\.1, took \d+; never started: (.*); stopped: (.*); sum: no long run to compare with$/.exec(lines.at(-2));
  // The line read off the long run adds nothing; the two stopped runs add the moment they ran.
  assert.ok(sum >= 6000 && sum <= 6002, sum);
  assert.equal(stopped, 'map 1 long, map 20261228 level 4 rich gcl 2');
  assert.ok(never.startsWith('map 2 live gcl 3, map 3 live gcl 3, map 2 live gcl 2, map 3 live gcl 2, map 1 level 6 sale poor, ') && never.endsWith(', map 1 level 4 cores, map 1 raid, map 8 raid, map 9 raid, map 10 raid'), never);
  // Still one RESULT line per planned run, and the one read off the long run.
  assert.equal(never.split(', ').length + 8 + 1, resultsOf(out).length);
});

test('the summary line says none when every run ended in time', async (t) => {
  const out = t.mock.fn();
  // With its seconds: a fake run takes no real time, and a long run of 0 seconds is none to compare with.
  const { start } = fakeSim({ line: () => 'RESULT {"pass":true,"seconds":1}\n' });
  assert.equal(await main(100, ['1'], start, undefined, undefined, out), 0);
  assert.match(out.mock.calls.at(-1).arguments[0], /^benchmark seconds: \d+ summed over all runs, \d+ at once; limit 3120, took \d+; never started: none; stopped: none; sum: [\d.]+ times the long run\n$/);
});

test('the summary line gives the sum in long runs, unless the long run crashed or was stopped', async (t) => {
  t.mock.method(os, 'availableParallelism', () => 1);
  const summaryOf = async (options, limit) => {
    const out = t.mock.fn();
    await main(100, ['1'], fakeSim(options).start, limit, 10, out);
    return out.mock.calls.at(-1).arguments[0].trim().split('; sum: ')[1];
  };
  // Every run takes 100 seconds and the long one 400: 19 short ones and that.
  const line = (args) => `RESULT {"pass":true,"seconds":${args[0] === '300' ? 400 : 100}}\n`;
  const { sims, start } = fakeSim({ line });
  await main(100, ['1'], start, undefined, undefined, quiet);
  const sum = 400 + 100 * (sims.length - 1);
  assert.equal(await summaryOf({ line }), `${(sum / 400).toFixed(1)} times the long run`);
  assert.equal(await summaryOf({ line: (args) => (args[0] === '300' ? '' : line(args)) }), 'no long run to compare with');
  assert.equal(await summaryOf({ line, hangs: (args) => args[0] === '300' }, 20), 'no long run to compare with');
});

test('the live-like line has its own heading, and says what it is when it crashes, is stopped or never starts', async (t) => {
  t.mock.method(os, 'availableParallelism', () => 1);
  const live = (args) => args.includes('--beyond');
  const missing = (why) => `map 1 live beyond detour market gcl 3\nRESULT {"seed":"1","from":"live","beyond":true,"detour":true,"market":true,"prices":{"GH":19,"mineral":4.12},"gcl":3,"ticks":10000,"pass":false,"${why}":true}\n`;
  const printed = async (options, limit) => {
    const out = t.mock.fn();
    await main(100, ['1'], fakeSim(options).start, limit, 10, out);
    return out.mock.calls.map((c) => String(c.arguments[0])).join('');
  };
  assert.ok((await printed({ line: (args) => (live(args) ? '' : 'RESULT {"pass":true}\n') })).includes(missing('crashed')));
  assert.ok((await printed({ hangs: live }, 20)).includes(missing('timedOut')));
  // The long run is still going when the time is up.
  assert.ok((await printed({ hangs: (args) => args[0] === '300' }, 20)).includes(missing('timedOut')));
});

test('the lines from three grown homes and from live with two rooms say what they are, also when they crash or are stopped', async (t) => {
  t.mock.method(os, 'availableParallelism', () => 1);
  const printed = async (options, limit) => {
    const out = t.mock.fn();
    await main(100, ['1'], fakeSim(options).start, limit, 10, out);
    return out.mock.calls.map((c) => String(c.arguments[0])).join('');
  };
  const crashed = await printed({ line: (args) => (args.includes('--from') ? '' : 'RESULT {"pass":true}\n') });
  const never = await printed({ hangs: (args) => args[0] === '300' }, 20);
  for (const [text, why] of [[crashed, 'crashed'], [never, 'timedOut']]) {
    assert.ok(text.includes(`map 1 grown gcl 4\nRESULT {"seed":"1","from":"grown","gcl":4,"ticks":10000,"pass":false,"${why}":true}\n`), why);
    assert.ok(text.includes(`map 1 grown first level 7 gcl 3\nRESULT {"seed":"1","from":"grown","firstLevel":7,"gcl":3,"ticks":10000,"pass":false,"${why}":true}\n`), why);
    assert.ok(text.includes(`map 1 live gcl 2\nRESULT {"seed":"1","from":"live","gcl":2,"ticks":10000,"pass":false,"${why}":true}\n`), why);
  }
});

test('the two new lines are trimmed, and keep what they are read for', async (t) => {
  const kept = { controllerEnergy: 5, lastPerTick: 6, bucketMin: 7, actionsPerTick: 8, creeps: 9, spawnBusy: 0.5, minedHome: 1, minedAway: 2, homes: {}, reservedShare: {}, pass: true };
  const out = t.mock.fn();
  const line = (args) => `RESULT ${JSON.stringify({ from: args.includes('--from') ? args[args.indexOf('--from') + 1] : '', gcl: Number(args.at(-1)), held: {}, containers: [1], actionsByRole: {}, spawnParts: {}, buildings: {}, ...kept })}\n`;
  await main(100, ['1'], fakeSim({ line }).start, undefined, undefined, out);
  const [first, plain, grown, seven, two, ...more] = resultsOf(out).filter((r) => r.from);
  assert.equal(more.length, 5);
  assert.deepEqual(first.held, {});
  // Without the made-up rooms it is trimmed as the two others, but says when it claimed its rooms.
  assert.deepEqual(Object.keys(plain).filter((key) => !(key in two)), []);
  for (const r of [grown, seven, two]) {
    const { from: _from, gcl: _gcl, ...rest } = r;
    assert.deepEqual(rest, kept);
  }
});

// What sim/run.cjs prints with --from: a curve, and a RESULT line. The energy per 1,000 ticks tells the runs apart.
const liveLine = (args) => {
  if (!args.includes('--from')) return 'RESULT {"pass":true}\n';
  const [ticks, seed, gcl] = [Number(args[0]), args[2], Number(args.at(-1))];
  // With the made-up rooms a run takes in twice as much, so that a mean with it would show.
  const energy = Array.from({ length: ticks / 1000 }, (_, i) => (i + 1) * (1000 * gcl + Number(seed)) * (args.includes('--beyond') ? 2 : 1));
  const home = { level: 6, capacity: 800, energy: 9, spawnBusy: 0.5, levelAt: { 6: 7000 } };
  return `CURVE ${JSON.stringify({ step: 1000, energy, built: energy })}\nRESULT ${JSON.stringify({ seed, from: args[4], ...(args.includes('--beyond') && { beyond: true }), gcl, ticks, held: {}, spawnParts: {}, levelAt: { 6: 7000 }, homes: { W0N1: home }, controllerEnergy: 1, pass: true })}\n`;
};
const liveMeansOf = (out) => out.mock.calls.map((c) => String(c.arguments[0])).join('').split('\n').filter((l) => l.startsWith('live-like'));

test('the live-like lines of maps 2 and 3 are short, and the mean of the three maps is taken at the tick where they end', async (t) => {
  const out = t.mock.fn();
  await main(100, ['1'], fakeSim({ line: liveLine }).start, undefined, undefined, out);
  assert.deepEqual(liveMeansOf(out), [
    'live-like gcl 3 at tick 4000 without the made-up rooms: mean 12008; map 1 12004, map 2 12008, map 3 12012',
    'live-like gcl 2 at tick 4000 without the made-up rooms: mean 8008; map 1 8004, map 2 8008, map 3 8012',
  ]);
  const text = out.mock.calls.map((c) => String(c.arguments[0])).join('');
  assert.doesNotMatch(text, /CURVE/);
  const lines = resultsOf(out).filter((r) => r.from === 'live');
  assert.equal(lines.length, 8);
  for (const r of lines) assert.deepEqual([r.levelAt, r.homes.W0N1.levelAt], [{ 6: 7000 }, { 6: 7000 }]);
  const brief = lines.filter((r) => r.seed !== '1');
  assert.ok(brief.every((r) => !r.beyond));
  assert.deepEqual(brief[0], { seed: '2', from: 'live', gcl: 3, ticks: 4000, levelAt: { 6: 7000 }, homes: { W0N1: { level: 6, energy: 9, levelAt: { 6: 7000 } } }, controllerEnergy: 1, pass: true });
  assert.equal(lines.find((r) => r.seed === '1').homes.W0N1.capacity, 800);
});

test('there is no mean where one of the three maps crashed or was cut off', async (t) => {
  t.mock.method(os, 'availableParallelism', () => 40);
  const poor = (args) => args.includes('--from') && args[2] === '3' && args.at(-1) === '3';
  const crashed = t.mock.fn();
  await main(100, ['1'], fakeSim({ line: (args) => (poor(args) ? '' : liveLine(args)) }).start, undefined, undefined, crashed);
  const stopped = t.mock.fn();
  await main(100, ['1'], fakeSim({ line: liveLine, hangs: poor, partial: liveLine }).start, 50, 10, stopped);
  for (const out of [crashed, stopped]) assert.deepEqual(liveMeansOf(out).map((l) => l.slice(0, 15)), ['live-like gcl 2']);
});

test('a poor map is the same for the same seed', () => {
  for (const seed of SEEDS) assert.deepEqual(generateMap(seed, { poor: true }), generateMap(seed, { poor: true }));
  assert.equal(new Set(SEEDS.map((seed) => generateMap(seed, { poor: true }).rooms[HOME].terrain)).size, SEEDS.length);
});

test('a poor map has a taken neighbor with two sources, a free one with one, and a room to mine behind that', () => {
  for (const seed of SEEDS) {
    const { rooms } = generateMap(seed, { poor: true });
    const neighbors = Object.keys(rooms).filter((name) => NEIGHBORS[name]);
    assert.equal(neighbors.length, 2, seed);
    const count = (name, type) => rooms[name].objects.filter((o) => o.type === type).length;
    const taken = neighbors.filter((name) => rooms[name].objects.some((o) => o.taken));
    assert.equal(taken.length, 1, seed);
    const [rival] = taken;
    const [free] = neighbors.filter((name) => name !== rival);
    assert.deepEqual([count(rival, 'source'), count(rival, 'controller'), count(free, 'source'), count(free, 'controller')], [2, 1, 1, 1], seed);
    assert.deepEqual(rooms[OUTER[rival]].objects, [], seed);
    assert.ok([1, 2].includes(count(OUTER[free], 'source')), seed);
    assert.equal(count(OUTER[free], 'controller'), 1, seed);
    assert.deepEqual(rooms[FAR[free]].objects, [], seed);
    assert.deepEqual(Object.keys(rooms).sort(), [HOME, rival, free, OUTER[rival], OUTER[free], FAR[free]].sort(), seed);
  }
});

test("on a poor map every source and controller outside the rival's room can be reached from the spawn", () => {
  for (const seed of SEEDS) {
    const map = generateMap(seed, { poor: true });
    const reached = reach(seed, map);
    for (const [name, { objects }] of Object.entries(map.rooms)) {
      if (objects.some((o) => o.taken)) continue;
      for (const { type, x, y } of objects.filter((o) => o.type !== 'mineral')) {
        const near = [-1, 0, 1].some((dx) => [-1, 0, 1].some((dy) => reached[name]?.has(`${x + dx},${y + dy}`)));
        assert.ok(near, `seed ${seed}: ${type} in ${name}`);
      }
    }
  }
});

test('a lapse map is the poor map with the far room taken, and names the free neighbor', () => {
  for (const seed of SEEDS) {
    const poor = generateMap(seed, { poor: true });
    const { lapse, ...map } = generateMap(seed, { poor: true, lapse: true });
    assert.equal(map.rooms[lapse].objects.filter((o) => o.type === 'source').length, 1, seed);
    const far = map.rooms[OUTER[lapse]].objects.find((o) => o.type === 'controller');
    assert.equal(far.taken, true, seed);
    delete far.taken;
    assert.deepEqual(map, poor, seed);
  }
});

test('the rival reserves the free neighbor of a lapse map from tick 5,000 until tick 6,600', async () => {
  assert.deepEqual([4999, 5000, 5799, 5800].map(lapseLeft), [null, 1, 800, null]);
  let time = 100;
  const set = [];
  let others = 0;
  const server = {
    afterTick: async () => others++,
    common: { storage: { db: { 'rooms.objects': { update: async (query, { $set }) => set.push($set.reservation.endTime - time) } } } },
    world: { get gameTime() { return Promise.resolve(time); } },
  };
  addLapse(server, 'W0N2');
  for (let tick = 1; tick <= 6000; tick++, time++) await server.afterTick();
  assert.equal(others, 6000);
  assert.deepEqual([set.length, set[0], set.at(-1)], [800, 1, 800]);
});

test('a contest map is the poor map with the far room taken, and names the free neighbor', () => {
  for (const seed of SEEDS) {
    const { contest, ...map } = generateMap(seed, { poor: true, contest: 6700 });
    const { lapse, ...lapsed } = generateMap(seed, { poor: true, lapse: true });
    assert.equal(contest, lapse, seed);
    assert.deepEqual(map, lapsed, seed);
  }
});

test('the rival takes a room nobody holds, renews its own, and leaves ours', () => {
  assert.equal(rivalTakes(undefined, 100), true);
  assert.equal(rivalTakes({ user: 'us', endTime: 100 }, 100), true);
  assert.equal(rivalTakes({ user: 'us', endTime: 101 }, 100), false);
  assert.equal(rivalTakes({ user: 'rival', endTime: 5000 }, 100), true);
});

test('the rival of a contest map looks every tick from its start, and tells when it got the room', async () => {
  let time = 100;
  const controller = { reservation: { user: 'us', endTime: 115 } };
  const db = { find: async () => [controller], update: async (query, { $set }) => Object.assign(controller, $set) };
  const server = { common: { storage: { db: { 'rooms.objects': db } } }, world: { get gameTime() { return Promise.resolve(time); } } };
  const contest = addContest(server, 'W0N2', 10);
  for (let tick = 1; tick <= 14; tick++, time++) await server.afterTick();
  assert.equal(contest.rivalFrom, null); // ours runs until time 115, which is tick 16
  for (let tick = 15; tick <= 20; tick++, time++) await server.afterTick();
  assert.equal(contest.rivalFrom, 16);
  assert.deepEqual(controller.reservation, { user: 'rival', endTime: time - 1 + 5000 });
});

test('a reserved poor map is the poor map with the free neighbor reserved', () => {
  for (const seed of SEEDS) {
    const [poor, reserved] = [generateMap(seed, { poor: true }), generateMap(seed, { poor: true, reserved: true })];
    const marked = Object.entries(reserved.rooms).filter(([, room]) => room.objects.some((o) => o.reserved));
    assert.equal(marked.length, 1, seed);
    const [name, room] = marked[0];
    assert.equal(room.objects.filter((o) => o.type === 'source').length, 1, `seed ${seed}: ${name}`);
    for (const object of room.objects) delete object.reserved;
    assert.deepEqual(reserved, poor, seed);
  }
});

// The parts of a room's edge towards `side` that a creep can walk between without leaving the room: one set of the
// edge's positions per part.
function entrances(room, side) {
  const edge = { W0N2: (i) => [i, 49], E0N1: (i) => [0, i], W0N0: (i) => [i, 0], W1N1: (i) => [49, i] }[side];
  const parts = [];
  for (let i = 0; i < 50; i++) {
    const [x, y] = edge(i);
    if (wall(room, x, y) || parts.some((part) => part.seen.has(`${x},${y}`))) continue;
    parts.push({ seen: walkable(room, { x, y }) });
  }
  return parts;
}

test('a split map cuts the free neighbor in two, and changes nothing else', () => {
  for (const seed of SEEDS.slice(0, 30)) {
    const plain = generateMap(seed, { poor: true });
    const split = generateMap(seed, { poor: true, split: true });
    const near = Object.keys(NEIGHBORS).find((n) => plain.rooms[n] && !plain.rooms[n].objects.some((o) => o.taken));
    assert.equal(entrances(plain.rooms[near], near).length, 1, seed);
    assert.equal(entrances(split.rooms[near], near).length, 2, seed);
    for (const [name, room] of Object.entries(split.rooms)) {
      assert.deepEqual(room.objects, plain.rooms[name].objects, seed);
      if (name !== HOME && name !== near) assert.equal(room.terrain, plain.rooms[name].terrain, `${seed} ${name}`);
    }
  }
});

test('maps without split are the same as before it, tile for tile', () => {
  const all = [];
  for (const seed of SEEDS.slice(0, 7)) {
    for (const opts of [{}, { wide: true }, { poor: true }, { poor: true, reserved: true }, { poor: true, lapse: true }]) {
      all.push(generateMap(seed, opts));
    }
  }
  // Taken from main at 8d5b00b.
  assert.equal(createHash('sha256').update(JSON.stringify(all)).digest('hex'), '386c3e76617a7c472558c5755f7e19a8c20b2c1ecaa0d3d6a615987f920aa7ac');
});

test('a deep map adds rooms to mine behind the far one, and nothing moves without the flag', () => {
  const sources = (room) => room.objects.filter((o) => o.type === 'source').length;
  for (const seed of ['1', '2', '3']) {
    const plain = generateMap(seed, { poor: true });
    const deep = generateMap(seed, { poor: true, deep: true });
    const added = Object.keys(deep.rooms).filter((name) => !plain.rooms[name]);
    assert.equal(added.length, 1); // `last`
    const changed = Object.keys(plain.rooms).filter((name) => JSON.stringify(plain.rooms[name]) !== JSON.stringify(deep.rooms[name]));
    assert.equal(changed.length, 1); // `far`, empty without the flag
    assert.equal(plain.rooms[changed[0]].objects.length, 0);
    assert.equal(sources(deep.rooms[changed[0]]), 1);
    assert.ok([1, 2].includes(sources(deep.rooms[added[0]])));
    assert.ok(deep.rooms[added[0]].objects.some((o) => o.type === 'controller'));

    const wide = generateMap(seed, { wide: true });
    const further = generateMap(seed, { wide: true, deep: true });
    assert.ok(Object.keys(further.rooms).length > Object.keys(wide.rooms).length);
    for (const name of Object.keys(further.rooms).filter((n) => !wide.rooms[n])) assert.ok(sources(further.rooms[name]) >= 1);
  }
});

test('a keeper room changes one exit of the free neighbor, has a lair near each source, and is not there without the flag', () => {
  const range = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
  for (const seed of ['1', '2', '3', '4', '5', '6', '7', '8', '20261228']) {
    const deep = generateMap(seed, { poor: true, deep: true });
    const map = generateMap(seed, { poor: true, deep: true, keepers: true });
    assert.deepEqual(Object.keys(map.rooms).filter((name) => !deep.rooms[name]), [map.keepers], seed);
    const [near, ...others] = Object.keys(deep.rooms).filter((name) => JSON.stringify(deep.rooms[name]) !== JSON.stringify(map.rooms[name]));
    assert.deepEqual(others, [], seed);
    assert.deepEqual(map.rooms[near].objects, deep.rooms[near].objects, seed);
    const changed = [...map.rooms[near].terrain].flatMap((tile, i) => (tile === deep.rooms[near].terrain[i] ? [] : [i]));
    // All in one row or column at the edge, open now.
    assert.ok(changed.length >= 4 && [(i) => i % 50, (i) => Math.floor(i / 50)].some((line) => new Set(changed.map(line)).size === 1), seed);
    assert.ok(changed.every((i) => map.rooms[near].terrain[i] === '0' && [0, 49].some((edge) => i % 50 === edge || Math.floor(i / 50) === edge)), seed);

    const { objects, terrain } = map.rooms[map.keepers];
    assert.deepEqual(objects.map((o) => o.type).sort(), [...new Array(4).fill('keeperLair'), 'mineral', ...new Array(3).fill('source')], seed);
    const lairs = objects.filter((o) => o.type === 'keeperLair');
    for (const own of objects.filter((o) => o.type !== 'keeperLair')) assert.equal(lairs.filter((l) => range(l, own) <= 5).length, 1, seed);
    assert.ok(lairs.every((l) => terrain[l.y * 50 + l.x] === '1'), seed);
    assert.equal([...terrain].filter((tile, i) => tile !== '1' && [0, 49].some((edge) => i % 50 === edge || Math.floor(i / 50) === edge)).length, changed.length, seed);
  }
});

// Taken from fb51165: setting K, which --from live --keepers leaves as it was.
test('the maps of --poor --deep --keepers are byte for byte as before', () => {
  const hashes = {
    1: 'c68856bccda8cee6f16ac6345314ba367b4c05bc20b86e19525901066524e426',
    2: '705292e7775e5d3b852d4f32e7a20e8a18c7471ddffc10556d2909ea24dd3fdc',
    3: 'dfeb3197b13f1755677b01866de8c09cd948955247ec7da7d3955a85e9526474',
  };
  for (const [seed, hash] of Object.entries(hashes)) assert.equal(createHash('sha256').update(JSON.stringify(generateMap(seed, { poor: true, deep: true, keepers: true }))).digest('hex'), hash, `map ${seed}`);
});

const DAILY = ['1', '2', '3'].map((seed) => `40000 --map ${seed} --from live --beyond --detour --gcl 3`);
// A scheduled run with fake simulators. `energy(seed)` is what a curve has after each 1,000 ticks; `hang` and `crash`
// are the seeds of live-like runs that are stopped by the clock, after their lines, or end without one.
async function daily(t, { hang = [], crash = [] } = {}) {
  t.mock.method(os, 'availableParallelism', () => 4);
  const out = t.mock.fn();
  const seedOf = (args) => args[args.indexOf('--map') + 1];
  const energy = (seed) => Array.from({ length: 40 }, (_, i) => (i < 30 ? i + 1 : 30 + (i - 29) * Number(seed) * 10) * 1000);
  const lines = (args) => `CURVE ${JSON.stringify({ step: 1000, energy: energy(seedOf(args)) })}\nRESULT {"seed":"${seedOf(args)}","controllerEnergy":${seedOf(args)}00000,"pass":true}\n`;
  const live = (args, seeds) => args.includes('live') && seeds.includes(seedOf(args));
  const { sims, start } = fakeSim({ line: (args) => (live(args, crash) ? '' : lines(args)), hangs: (args) => live(args, hang), partial: lines });
  const code = await main(20000, ['1', '2'], start, hang.length ? 100 : undefined, 1000, out, 'schedule');
  const printed = out.mock.calls.map((c) => String(c.arguments[0])).join('');
  return { code, sims, out, printed, mean: printed.split('\n').filter((l) => l.startsWith('daily live-like gcl ')) };
}

test('a scheduled run plays the long lines, marked daily, and counts spent on each', async (t) => {
  const { code, sims, out, printed } = await daily(t);
  assert.equal(code, 0);
  assert.deepEqual(sims.map((sim) => sim.args.join(' ')), DAILY);
  assert.ok(sims.every((sim) => !sim.all.includes('--no-spent')));
  assert.ok(resultsOf(out).length === DAILY.length && resultsOf(out).every((r) => r.daily === true));
  assert.ok(printed.includes('map 2 live beyond detour daily gcl 3\nRESULT {"daily":true,'));
  assert.ok(!printed.includes('CURVE'));
});

test('only a scheduled run has another list: a push, a manual run and none at all play the same', () => {
  const queue = (event) => queueFor(event, 20000, ['1', '2'], true);
  for (const event of ['push', 'workflow_dispatch']) assert.deepEqual(queue(event), queue(undefined));
  assert.equal(queue(undefined).length, 28);
  assert.ok(queue(undefined).every((job) => !job.daily));
  assert.equal(queue('schedule').length, DAILY.length);
});

test('the mean of the daily lines has the total and the last 10,000 ticks', async (t) => {
  const { mean } = await daily(t);
  assert.deepEqual(mean, ['daily live-like gcl 3 detour at tick 40000: mean of 3 maps; controllerEnergy mean 200000; map 1 100000, map 2 200000, map 3 300000; per tick in the last 10000 mean 20.00; map 1 10.00, map 2 20.00, map 3 30.00']);
});

test('a daily run that was stopped, also after its RESULT line, is timedOut and left out of the mean', async (t) => {
  const { code, out, mean } = await daily(t, { hang: ['2'] });
  assert.equal(code, 1);
  assert.equal(resultsOf(out).find((r) => r.seed === '2').timedOut, true);
  assert.deepEqual(mean, ['daily live-like gcl 3 detour at tick 40000: mean of 2 of 3 maps, map 2 stopped; controllerEnergy mean 200000; map 1 100000, map 3 300000; per tick in the last 10000 mean 20.00; map 1 10.00, map 3 30.00']);
});

test('a daily run that crashed is left out of the mean, which says so', async (t) => {
  const { code, mean } = await daily(t, { crash: ['3'] });
  assert.equal(code, 1);
  assert.match(mean[0], /: mean of 2 of 3 maps, map 3 crashed; controllerEnergy mean 150000; /);
});

test('with no daily run left there is no mean, and the line says so', async (t) => {
  const { mean } = await daily(t, { crash: ['1', '2', '3'] });
  assert.deepEqual(mean, ['daily live-like gcl 3 detour at tick 40000: no mean, map 1 crashed, map 2 crashed, map 3 crashed']);
});
