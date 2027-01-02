// The simulator's side of #372: --passage, --raid-room and the stall it counts.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();

Object.assign(globalThis, {
  FIND_MY_SPAWNS: 'spawns', LOOK_STRUCTURES: 'structures', LOOK_CONSTRUCTION_SITES: 'sites', OBSTACLE_OBJECT_TYPES: [],
  TERRAIN_MASK_WALL: 1, Game: { time: 1 },
});

const { PASSAGES, generateLive } = require('../sim/map.cjs');
const { checkPassage, checkRaidRoom, checkStart, parseRaidEvery, parsePassage, readStart } = require('../sim/live.cjs');
const { counter, atSources, WAITING } = require('../sim/stall.cjs');
const economy = require('economy');

const draw = (seed, passage) => generateLive(seed, readStart('live', seed), { rough: readStart('live').rough, ...(passage && { passage }) });
const distance = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

test('--passage leaves only its tiles open 4 from the drop spot, and no other tile or room changes', () => {
  for (const [seed, { room, drop, tiles }] of Object.entries(PASSAGES)) {
    const plain = draw(seed);
    for (const width of [1, 2]) {
      const narrow = draw(seed, width);
      for (const name of Object.keys(plain.rooms)) {
        const changed = [...plain.rooms[name].terrain].flatMap((tile, i) => (tile === narrow.rooms[name].terrain[i] ? [] : [{ x: i % 50, y: Math.floor(i / 50) }]));
        if (name !== room) assert.deepEqual(changed, []);
        else assert.ok(changed.length && changed.every((at) => distance(at, drop) === 4));
      }
      const open = [...narrow.rooms[room].terrain].flatMap((tile, i) => (tile !== '1' && distance({ x: i % 50, y: Math.floor(i / 50) }, drop) === 4 ? [[i % 50, Math.floor(i / 50)]] : []));
      for (const tile of tiles[width]) assert.ok(open.some(([x, y]) => x === tile[0] && y === tile[1]), `map ${seed}: ${tile} is open`);
    }
  }
  assert.throws(() => draw('2', 1), /maps 1 and 3 only/);
});

test('the drop spots of the table are where the code puts them', (t) => {
  const before = { Memory: globalThis.Memory, RoomPosition: globalThis.RoomPosition };
  t.after(() => Object.assign(globalThis, before));
  globalThis.Memory = {};
  globalThis.RoomPosition = class {
    constructor(x, y) { Object.assign(this, { x, y }); }
    getRangeTo(other) { return distance(this, other.pos || other); }
    lookFor() { return []; }
  };
  for (const [seed, { room, drop }] of Object.entries(PASSAGES)) {
    for (const width of [1, 2]) {
      const map = draw(seed, width);
      const { terrain, objects } = map.rooms[room];
      const at = ({ x, y }) => new RoomPosition(x, y);
      const spawn = { id: 's', pos: at(map.homes.find((h) => h.room === room).spawn) };
      const spot = economy.dropSpot({
        name: `${room}-${seed}-${width}`,
        controller: { pos: at(objects.find((o) => o.type === 'controller')) },
        getTerrain: () => ({ get: (x, y) => (terrain[y * 50 + x] === '1' ? 1 : 0) }),
        find: () => [spawn],
      });
      assert.deepEqual({ x: spot.x, y: spot.y }, drop, `map ${seed}, width ${width}`);
    }
  }
});

test('--passage and --raid-room go with what they change, and --raiders with --from live alone of the starts', () => {
  assert.equal(parsePassage('2'), 2);
  assert.throws(() => parsePassage('3'), /1 or 2/);
  assert.throws(() => checkPassage({ passage: 1, from: 'grown' }), /--from live/);
  assert.throws(() => checkRaidRoom({ raidRoom: 'W0S1' }), /--raiders/);
  assert.throws(() => checkRaidRoom({ raidRoom: '--raiders', raiders: 200 }), /room name/);
  checkRaidRoom({ raidRoom: 'W0S1', raiders: 200 });
  checkRaidRoom({ raidRoom: 'new', raidEvery: 'once', raiders: 1 });
  checkRaidRoom({ raidEvery: parseRaidEvery('750'), raiders: 1 });
  for (const bad of ['0', 'twice', '']) assert.throws(() => checkRaidRoom({ raidEvery: parseRaidEvery(bad), raiders: 1 }), /once/);
  assert.throws(() => checkRaidRoom({ raidEvery: 'once' }), /--raiders/);
  checkStart({ from: 'live', map: '3', gcl: 2, raiders: 200 });
  assert.throws(() => checkStart({ from: 'grown', map: '3', gcl: 3, raiders: 200 }), /raiders/);
});

test('a stall is a stretch with nothing for the controller while energy waits at the sources', () => {
  const count = counter();
  for (const [into, waiting] of [[10, WAITING], [0, WAITING], [0, WAITING], [0, WAITING - 1], [0, WAITING], [6, WAITING]]) count.add(into, waiting);
  assert.deepEqual(count.result(), { perTick: 2.67, longestStall: 2 });
  const objects = [
    { room: 'a', type: 'source', x: 10, y: 10 },
    { room: 'a', type: 'energy', x: 11, y: 10, energy: 30 },
    { room: 'a', type: 'container', x: 12, y: 12, store: { energy: 50 } },
    { room: 'a', type: 'energy', x: 13, y: 10, energy: 70 },
  ];
  assert.equal(atSources(objects, 'a'), 80);
});
