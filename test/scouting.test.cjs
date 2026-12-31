const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

// Screeps modules load each other by bare name.
process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();

class Pos {
  constructor(x, y, roomName) { Object.assign(this, { x, y, roomName }); }
  isNearTo(t) { return t.roomName === this.roomName && Math.max(Math.abs(t.x - this.x), Math.abs(t.y - this.y)) <= 1; }
  getDirectionTo(t) { return `${t.x},${t.y}`; }
}
Object.assign(globalThis, {
  MOVE: 'move', FIND_MY_SPAWNS: 'spawns', FIND_SOURCES: 'sources', FIND_MINERALS: 'minerals', FIND_STRUCTURES: 'structures',
  STRUCTURE_KEEPER_LAIR: 'keeperLair', OBSTACLE_OBJECT_TYPES: ['constructedWall'], RoomPosition: Pos,
});
const scouting = require('scouting');
const situation = require('situation');
const totals = require('totals');
const explorer = require('role.explorer');

// Rooms in a row, W<n>N1 west of home: HOME is E0N1, and r(1) is beside it.
const HOME = 'E1N1';
const r = (n) => `E${1 + n}N1`;
const row = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => r(from + i));
let searches;
function world({ time = 1000, gcl = 2, rooms = row(0, 6), extra = {} } = {}) {
  searches = [];
  const exits = (name) => {
    const i = rooms.indexOf(name);
    return Object.assign({}, ...[rooms[i - 1], rooms[i + 1]].filter((n) => i >= 0 && n).map((n, k) => ({ [k]: n })));
  };
  globalThis.Memory = {};
  globalThis.Game = {
    time, gcl: { level: gcl }, cpu: { bucket: 10000 }, creeps: {}, spawns: { a: { owner: { username: 'me' } } },
    rooms: { [HOME]: visible(HOME, { controller: { my: true }, spawns: [{ pos: new Pos(25, 25, HOME) }] }), ...extra },
    map: { describeExits: exits, getRoomLinearDistance: (a, b) => Math.abs(rooms.indexOf(a) - rooms.indexOf(b)) },
  };
  // A straight way along the row, one tile per room, only through rooms that the callback allows.
  globalThis.PathFinder = {
    CostMatrix: class { set() {} },
    search(from, goals, opts) {
      const to = [].concat(goals)[0].pos;
      searches.push([from.roomName, to.roomName]);
      const [a, b] = [rooms.indexOf(from.roomName), rooms.indexOf(to.roomName)];
      const step = Math.sign(b - a);
      const tiles = [];
      for (let i = a + step; step && i !== b + step; i += step) {
        if (opts.roomCallback(rooms[i]) === false) return { path: tiles, incomplete: true };
        tiles.push(new Pos(25, 25, rooms[i]));
      }
      return { path: tiles, incomplete: false };
    },
  };
}
function visible(name, { controller, sources = [], minerals = [], spawns = [], lairs = [] } = {}) {
  const found = { sources, minerals, spawns, structures: lairs };
  return { name, controller, find: (what) => found[what] || [] };
}
const source = (x, y) => ({ pos: { x, y } });

test('a room we see is written down with its sources, owner, reservation and mineral', () => {
  world();
  scouting.look(visible(r(2), {
    controller: { pos: { x: 5, y: 6 }, owner: { username: 'other' }, level: 3 },
    sources: [source(1, 2), source(3, 4)], minerals: [{ mineralType: 'O' }],
  }));
  assert.deepEqual(Memory.scouting[r(2)], {
    seen: 1000, sources: 2, controller: true, x: 5, y: 6, owner: 'other', level: 3, mineral: 'O',
  });
  scouting.look(visible(r(1), { controller: { pos: { x: 7, y: 8 }, reservation: { username: 'other' } } }));
  assert.equal(Memory.scouting[r(1)].reserved, 'other');
  scouting.look(visible(r(1), { controller: { pos: { x: 7, y: 8 }, reservation: { username: 'me' } } }));
  assert.equal(Memory.scouting[r(1)].reserved, undefined);
  scouting.look(visible(r(1), { lairs: [{ structureType: 'keeperLair' }] }));
  assert.equal(Memory.scouting[r(1)].keeper, true);
});

test('nothing is kept before global level 2, of our own rooms, or beyond four steps', () => {
  world({ gcl: 1 });
  scouting.look(visible(r(1)));
  assert.deepEqual(scouting.targets(HOME), []);
  assert.equal(Memory.scouting, undefined);
  world();
  scouting.look(visible(r(5)));
  scouting.look(Game.rooms[HOME]);
  assert.equal(Memory.scouting, undefined);
  assert.deepEqual(scouting.targets(HOME), row(1, 4));
});

test('no way goes on through a room another player owns, or into the keeper rooms', () => {
  world();
  Memory.scouting = { [r(2)]: { seen: 1000, owner: 'other' } };
  assert.deepEqual(scouting.targets(HOME), [r(1)]);
  // A reservation stops nobody.
  Memory.scouting = { [r(2)]: { seen: 1000, reserved: 'other' } };
  world({ time: 1001 });
  Memory.scouting = { [r(2)]: { seen: 1000, reserved: 'other' } };
  assert.deepEqual(scouting.targets(HOME), [r(1), r(3), r(4)]);
  // E4, E5 and E6 in N5 are the sector's middle.
  world({ time: 1002, rooms: [HOME, 'E3N5', 'E4N5', 'E7N5'] });
  assert.deepEqual(scouting.targets(HOME), ['E3N5']);
});

test('a room is looked at again after 10,000 ticks, and left alone that long after three explorers got nowhere', () => {
  world({ rooms: row(0, 1) });
  for (let i = 0; i < 3; i++) scouting.tried(r(1));
  assert.deepEqual(scouting.targets(HOME), []);
  Game.time = 11000;
  assert.deepEqual(scouting.targets(HOME), [r(1)]);
  Memory.scouting[r(1)] = { seen: 11000 };
  assert.deepEqual(scouting.targets(HOME), []);
  Game.time = 21000;
  assert.deepEqual(scouting.targets(HOME), [r(1)]);
});

test('the way from the nearest home is kept, as rooms and tiles, and dropped when a room on it gets an owner', () => {
  world({ time: 1001 });
  Memory.scouting = { [r(3)]: { seen: 1000, sources: 2, x: 10, y: 10 } };
  scouting.run();
  assert.deepEqual(Memory.scouting[r(3)].way, row(0, 3));
  assert.equal(Memory.scouting[r(3)].distance, 3);
  scouting.run();
  assert.equal(searches.length, 1);
  scouting.look(visible(r(2), { controller: { pos: { x: 1, y: 1 }, owner: { username: 'other' }, level: 1 } }));
  assert.equal(Memory.scouting[r(3)].way, undefined);
  assert.equal(Memory.scouting[r(3)].made, undefined);
});

test('one explorer of one MOVE at a time, only while there is a room to look at', () => {
  world();
  const assess = situation.assess;
  situation.assess = () => ({ name: 'grow' });
  try {
    const home = Game.rooms[HOME];
    assert.deepEqual(explorer.next(home), { role: 'explorer', body: ['move'] });
    Game.creeps.e = { memory: { role: 'explorer' } };
    assert.equal(explorer.next(home), null);
    delete Game.creeps.e;
    Game.cpu.bucket = 4000;
    assert.equal(explorer.next(home), null);
    Game.cpu.bucket = 10000;
    for (const name of row(1, 4)) Memory.scouting = { ...Memory.scouting, [name]: { seen: 1000 } };
    assert.equal(explorer.next(home), null);
  } finally {
    situation.assess = assess;
  }
});

test('the explorer records its room, walks to the next one, and ends when none is left', () => {
  world({ rooms: row(0, 2) });
  const moves = [];
  const creep = (name) => ({
    name: 'explorer-1', spawning: false, memory: creep.memory, pos: new Pos(25, 25, name), room: Game.rooms[name] || visible(name),
    move: (to) => moves.push(to), moveTo: () => {},
  });
  creep.memory = { role: 'explorer' };
  explorer.run(creep(HOME));
  assert.equal(creep.memory.target, r(1));
  assert.equal(Memory.scouting[r(1)].tries, 1);
  Game.time++;
  explorer.run(creep(r(1)));
  assert.equal(Memory.scouting[r(1)].seen, 1001);
  assert.equal(creep.memory.target, r(2));
  const suicide = totals.suicide;
  const ended = [];
  totals.suicide = (c) => ended.push(c.name);
  try {
    Game.time++;
    explorer.run(creep(r(2)));
  } finally {
    totals.suicide = suicide;
  }
  assert.deepEqual(ended, ['explorer-1']);
});

test('a room there is no way to counts as a try', () => {
  world();
  PathFinder.search = () => ({ path: [], incomplete: true });
  const memory = { role: 'explorer' };
  explorer.run({ name: 'x', memory, pos: new Pos(25, 25, HOME), room: Game.rooms[HOME] });
  assert.equal(memory.target, undefined);
  assert.equal(Memory.scouting[r(1)].tries, 1);
});
