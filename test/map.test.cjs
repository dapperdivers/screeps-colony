const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('crypto');
const { EventEmitter } = require('events');
const { HOME, generateMap } = require('../sim/map.cjs');
const { addContest, addLapse, lapseLeft, rivalTakes } = require('../sim/world.cjs');
const { seeds, main, RAID_TICKS } = require('../sim/bench.cjs');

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

test('a map that crashes still gets a RESULT line, and the others run', async (t) => {
  const write = t.mock.method(process.stdout, 'write', () => true);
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
  // The long run comes first, then the runs with GCL, the wide map 1 and the rich map, then the maps, the market, three poor ones, the same three reserved, the contest and the rich map, poor map 1 with GCL, the wide map 1 from level 7, three wide ones, five levels on map 1, one more with a stock, the cores and the raids.
  assert.deepEqual(started, ['1', '1', '20261228', 'bad', 'good', '1', '1', '2', '3', '1', '2', '3', '1', '20261228', '1', '1', '1', '2', '3', '1', '1', '1', '1', '1', '1', '1', 'bad', 'good']);
  const printed = write.mock.calls.map((c) => String(c.arguments[0])).join('');
  assert.ok(printed.includes('\nRESULT {"seed":"bad","ticks":100,"pass":false,"crashed":true}\n'));
  assert.ok(printed.includes('\nRESULT {"seed":"bad","ticks":2000,"scenario":"raid","pass":false,"crashed":true}\n'));
  assert.equal(await main(100, ['good'], fakeSpawn), 0);
});

test('a reserved poor run has its own heading, and says so when it crashes', async (t) => {
  const write = t.mock.method(process.stdout, 'write', () => true);
  const fakeSpawn = (cmd, args) => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter() });
    setImmediate(() => {
      if (!args.includes('--reserved')) child.stdout.emit('data', 'RESULT {"pass":true}\n');
      child.emit('close', 0);
    });
    return child;
  };
  assert.equal(await main(100, ['1'], fakeSpawn), 1);
  const printed = write.mock.calls.map((c) => String(c.arguments[0])).join('');
  assert.ok(printed.includes('map 2 poor reserved\nRESULT {"seed":"2","poor":true,"reserved":true,"ticks":100,"pass":false,"crashed":true}\n'));
});

test('a level run that crashes says which level it was', async (t) => {
  const write = t.mock.method(process.stdout, 'write', () => true);
  const fakeSpawn = (cmd, args) => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter() });
    setImmediate(() => {
      if (!args.includes('6')) child.stdout.emit('data', 'RESULT {"pass":true}\n');
      child.emit('close', 0);
    });
    return child;
  };
  assert.equal(await main(100, ['1'], fakeSpawn), 1);
  const printed = write.mock.calls.map((c) => String(c.arguments[0])).join('');
  assert.ok(printed.includes('map 1 level 6\nRESULT {"seed":"1","level":6,"ticks":5000,"pass":false,"crashed":true}\n'));
});

test('a wide run has its own heading, and says it was wide when it crashes', async (t) => {
  const write = t.mock.method(process.stdout, 'write', () => true);
  const fakeSpawn = (cmd, args) => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter() });
    setImmediate(() => {
      if (!(args.includes('--wide') && args.includes('2'))) child.stdout.emit('data', 'RESULT {"pass":true}\n');
      child.emit('close', 0);
    });
    return child;
  };
  assert.equal(await main(100, ['1'], fakeSpawn), 1);
  const printed = write.mock.calls.map((c) => String(c.arguments[0])).join('');
  assert.ok(printed.includes('map 2 level 4 wide\nRESULT {"seed":"2","wide":true,"level":4,"ticks":5000,"pass":false,"crashed":true}\n'));
});

test('the run with invader cores has its own heading, and says so when it crashes', async (t) => {
  const write = t.mock.method(process.stdout, 'write', () => true);
  const fakeSpawn = (cmd, args) => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter() });
    setImmediate(() => {
      if (!args.includes('--cores')) child.stdout.emit('data', 'RESULT {"pass":true}\n');
      child.emit('close', 0);
    });
    return child;
  };
  assert.equal(await main(100, ['1'], fakeSpawn), 1);
  const printed = write.mock.calls.map((c) => String(c.arguments[0])).join('');
  assert.ok(printed.includes('map 1 level 4 cores\nRESULT {"seed":"1","cores":true,"coresFrom":500,"level":4,"ticks":5000,"pass":false,"crashed":true}\n'));
});

test('the run with a stock has its own heading, and says so when it crashes', async (t) => {
  const write = t.mock.method(process.stdout, 'write', () => true);
  const fakeSpawn = (cmd, args) => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter() });
    setImmediate(() => {
      if (!args.includes('--stock')) child.stdout.emit('data', 'RESULT {"pass":true}\n');
      child.emit('close', 0);
    });
    return child;
  };
  assert.equal(await main(100, ['1'], fakeSpawn), 1);
  const printed = write.mock.calls.map((c) => String(c.arguments[0])).join('');
  assert.ok(printed.includes('map 1 level 6 stock GH\nRESULT {"seed":"1","level":6,"stock":"GH","ticks":5000,"pass":false,"crashed":true}\n'));
});

test('the run with a market has its own heading, and says so when it crashes', async (t) => {
  const write = t.mock.method(process.stdout, 'write', () => true);
  const fakeSpawn = (cmd, args) => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter() });
    setImmediate(() => {
      if (!args.includes('--market')) child.stdout.emit('data', 'RESULT {"pass":true}\n');
      child.emit('close', 0);
    });
    return child;
  };
  assert.equal(await main(100, ['1'], fakeSpawn), 1);
  const printed = write.mock.calls.map((c) => String(c.arguments[0])).join('');
  assert.ok(printed.includes('map 1 level 6 market\nRESULT {"seed":"1","level":6,"market":true,"prices":{"GH":9.15},"book":1000,"ticks":5000,"pass":false,"crashed":true}\n'));
});

test('the bench runs the long runs first and the raid on every map last, at a fixed length', async (t) => {
  t.mock.method(process.stdout, 'write', () => true);
  const runs = [];
  const fakeSpawn = (cmd, args) => {
    runs.push(args.slice(1));
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter() });
    setImmediate(() => {
      child.stdout.emit('data', 'RESULT {"pass":true}\n');
      child.emit('close', 0);
    });
    return child;
  };

  assert.equal(RAID_TICKS, 2000);
  assert.equal(await main(20000, ['1', '2'], fakeSpawn), 0);
  assert.equal(runs.length, 28);
  assert.deepEqual(runs[2], ['20000', '--map', '20261228', '--level', '4', '--gcl', '2']);
  assert.deepEqual(runs[13], ['20000', '--map', '20261228']);
  assert.deepEqual(runs[14], ['8000', '--map', '1', '--level', '4', '--poor', '--gcl', '2']);
  // The long line: map 1 from level 1, three times as long, without --gcl. It takes longest, so it starts first.
  assert.deepEqual(runs[0], ['60000', '--map', '1']);
  // Of the runs as long as asked for, the one with GCL on the wide map 1 from level 4 takes longest.
  assert.deepEqual(runs[1], ['20000', '--map', '1', '--level', '4', '--wide', '--gcl', '2']);
  assert.equal(runs.filter((args) => args.includes('--gcl')).length, 3);
  assert.deepEqual(runs.slice(3, 5), [['20000', '--map', '1'], ['20000', '--map', '2']]);
  assert.deepEqual(runs.slice(9, 12), ['1', '2', '3'].map((seed) => ['20000', '--map', seed, '--poor', '--reserved']));
  assert.deepEqual(runs[12], ['20000', '--map', '1', '--poor', '--contest', '6700']);
  // The poor and wide maps are the fixed seeds, whatever maps the other runs got.
  assert.deepEqual(runs.slice(6, 9), ['1', '2', '3'].map((seed) => ['20000', '--map', seed, '--poor']));
  assert.deepEqual(runs[15], ['5000', '--map', '1', '--level', '7', '--wide']);
  assert.deepEqual(runs.slice(16, 19), ['1', '2', '3'].map((seed) => ['5000', '--map', seed, '--level', '4', '--wide']));
  assert.deepEqual(runs.slice(19, 24), ['4', '5', '6', '7', '8'].map((level) => ['5000', '--map', '1', '--level', level]));
  assert.deepEqual(runs[24], ['5000', '--map', '1', '--level', '6', '--stock', 'GH']);
  assert.deepEqual(runs[5], ['5000', '--map', '1', '--level', '6', '--market', 'GH=9.15', '--book', '1000']);
  assert.deepEqual(runs[25], ['5000', '--map', '1', '--level', '4', '--cores', '500']);
  assert.deepEqual(runs.slice(26), [['2000', '--map', '1', '--scenario', 'raid'], ['2000', '--map', '2', '--scenario', 'raid']]);
});

test('the long line has its own heading and mark, three times the ticks, also when it crashes', async (t) => {
  for (const crashes of [false, true]) {
    const write = t.mock.method(process.stdout, 'write', () => true);
    const fakeSpawn = (cmd, args) => {
      const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter() });
      setImmediate(() => {
        if (!crashes) child.stdout.emit('data', 'RESULT {"pass":true}\n');
        child.emit('close', 0);
      });
      return child;
    };
    assert.equal(await main(100, ['2'], fakeSpawn), crashes ? 1 : 0);
    const printed = write.mock.calls.map((c) => String(c.arguments[0])).join('');
    write.mock.restore();
    assert.ok(printed.includes(crashes ? 'map 1 long\nRESULT {"seed":"1","long":true,"ticks":300,"pass":false,"crashed":true}\n' : 'map 1 long\nRESULT {"long":true,"pass":true}\n'));
    assert.equal(printed.match(/"long":true/g).length, 1);
  }
});

test('the rich map is marked in its RESULT line, also when it crashes, and today\'s run of the same map is not', async (t) => {
  for (const crashes of [false, true]) {
    const write = t.mock.method(process.stdout, 'write', () => true);
    const fakeSpawn = (cmd, args) => {
      const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter() });
      setImmediate(() => {
        if (!crashes) child.stdout.emit('data', `RESULT {"seed":"${args[args.indexOf('--map') + 1]}","pass":true}\n`);
        child.emit('close', 0);
      });
      return child;
    };
    assert.equal(await main(100, ['20261228'], fakeSpawn), crashes ? 1 : 0);
    const printed = write.mock.calls.map((c) => String(c.arguments[0])).join('');
    write.mock.restore();
    const rest = crashes ? '"ticks":100,"pass":false,"crashed":true' : '"pass":true';
    assert.ok(printed.includes(crashes ? `map 20261228 rich\nRESULT {"seed":"20261228","rich":true,${rest}}\n` : `map 20261228 rich\nRESULT {"rich":true,"seed":"20261228",${rest}}\n`));
    assert.ok(printed.includes(`map 20261228\nRESULT {"seed":"20261228",${rest}}\n`));
    // Two rich lines: the one from level 4 with GCL has its own heading.
    assert.equal(printed.match(/"rich":true/g).length, 2);
    assert.ok(printed.includes('map 20261228 level 4 rich gcl 2\nRESULT {'));
  }
});

test('the run with GCL has its own heading, and says so when it crashes', async (t) => {
  const write = t.mock.method(process.stdout, 'write', () => true);
  const fakeSpawn = (cmd, args) => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter() });
    setImmediate(() => {
      if (!args.includes('--gcl')) child.stdout.emit('data', 'RESULT {"pass":true}\n');
      child.emit('close', 0);
    });
    return child;
  };
  assert.equal(await main(100, ['1'], fakeSpawn), 1);
  const printed = write.mock.calls.map((c) => String(c.arguments[0])).join('');
  assert.ok(printed.includes('map 1 level 4 wide gcl 2\nRESULT {"seed":"1","wide":true,"level":4,"gcl":2,"ticks":100,"pass":false,"crashed":true}\n'));
});

test('a failed raid makes the bench exit 1, after every run has finished', async (t) => {
  const write = t.mock.method(process.stdout, 'write', () => true);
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

  assert.equal(await main(20000, ['1', '2', '3'], fakeSpawn), 1);
  assert.equal(finished, 30);
  const printed = write.mock.calls.map((c) => String(c.arguments[0])).join('');
  assert.equal(printed.match(/map \d+( raid| poor( reserved| contest \d+)?| rich| long| level \d( wide| poor| rich)?( gcl \d)?( stock GH)?( market)?( cores)?)?\n/g).length, 30);
  assert.ok(printed.includes('map 1 raid\n'));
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
