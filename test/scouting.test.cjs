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
  STRUCTURE_KEEPER_LAIR: 'keeperLair', STRUCTURE_INVADER_CORE: 'invaderCore',
  FIND_HOSTILE_CREEPS: 'hostiles', FIND_CREEPS: 'all', ATTACK: 'attack', RANGED_ATTACK: 'ranged_attack', OBSTACLE_OBJECT_TYPES: ['constructedWall'], RoomPosition: Pos,
});
const SRC = path.join(__dirname, '..', 'src');
let scouting;
let situation;
let totals;
let explorer;

// Rooms in a row, W<n>N1 west of home: HOME is E0N1, and r(1) is beside it.
const HOME = 'E1N1';
const r = (n) => `E${1 + n}N1`;
const row = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => r(from + i));
let searches;
function world({ time = 1001, gcl = 2, rooms = row(0, 8), extra = {} } = {}) {
  searches = [];
  // Every module starts anew, as after a global reset: each world has other exits.
  for (const file of Object.keys(require.cache)) if (file.startsWith(SRC)) delete require.cache[file];
  [scouting, situation, totals, explorer] = ['scouting', 'situation', 'totals', 'role.explorer'].map((name) => require(name));
  const exits = (name) => {
    const i = rooms.indexOf(name);
    return Object.assign({}, ...[rooms[i - 1], rooms[i + 1]].filter((n) => i >= 0 && n).map((n, k) => ({ [k]: n })));
  };
  globalThis.Memory = {};
  globalThis.Game = {
    time, gcl: { level: gcl }, cpu: { bucket: 10000 }, creeps: {}, spawns: { a: { owner: { username: 'me' } } },
    rooms: { [HOME]: visible(HOME, { controller: { my: true, level: 4 }, spawns: [{ pos: new Pos(25, 25, HOME) }] }), ...extra },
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
function visible(name, { controller, sources = [], minerals = [], spawns = [], lairs = [], hostiles = [], creeps = [] } = {}) {
  const found = { sources, minerals, spawns, structures: lairs, hostiles, all: creeps };
  return { name, controller, find: (what) => found[what] || [] };
}
const source = (x, y) => ({ pos: { x, y } });
const seen = (...names) => Object.fromEntries(names.map((name) => [name, { seen: 1000 }]));
const armed = { getActiveBodyparts: (type) => (type === 'attack' ? 1 : 0) };
const unarmed = { getActiveBodyparts: () => 0 };

test('a room we see is written down with its sources, owner, reservation and mineral', () => {
  world();
  scouting.look(visible(r(2), {
    controller: { pos: { x: 5, y: 6 }, owner: { username: 'other' }, level: 3 },
    sources: [source(1, 2), source(3, 4)], minerals: [{ mineralType: 'O' }],
  }));
  assert.deepEqual(Memory.scouting[r(2)], {
    seen: 1001, steps: 2, sources: 2, controller: true, x: 5, y: 6, owner: 'other', level: 3, mineral: 'O',
  });
  scouting.look(visible(r(1), { controller: { pos: { x: 7, y: 8 }, reservation: { username: 'other' } } }));
  assert.equal(Memory.scouting[r(1)].reserved, 'other');
  scouting.look(visible(r(1), { controller: { pos: { x: 7, y: 8 }, reservation: { username: 'me' } } }));
  assert.equal(Memory.scouting[r(1)].reserved, undefined);
  scouting.look(visible(r(1), { lairs: [{ structureType: 'keeperLair' }] }));
  assert.equal(Memory.scouting[r(1)].keeper, true);
  scouting.look(visible(r(1), { sources: [source(1, 2)] }));
  assert.equal(Memory.scouting[r(1)].keeper, true);
  scouting.look(visible(r(1), { hostiles: [unarmed] }));
  assert.equal(Memory.scouting[r(1)].armed, undefined);
  scouting.look(visible(r(1), { hostiles: [armed], lairs: [{ structureType: 'invaderCore' }] }));
  assert.equal(Memory.scouting[r(1)].armed, true);
  assert.equal(Memory.scouting[r(1)].core, true);
});

test('nothing is kept before global level 2, of our own rooms, or beyond six steps', () => {
  world({ gcl: 1 });
  scouting.look(visible(r(1)));
  assert.deepEqual(scouting.targets(HOME), []);
  assert.equal(Memory.scouting, undefined);
  world();
  scouting.look(visible(r(7)));
  scouting.look(Game.rooms[HOME]);
  assert.equal(Memory.scouting, undefined);
  // An unseen room may be the end of a way, never a step on it: the search grows room by room.
  assert.deepEqual(scouting.targets(HOME), [r(1)]);
  Memory.scouting = seen(r(1), r(2), r(3));
  assert.deepEqual(scouting.targets(HOME), [r(4)]);
  Memory.scouting = seen(...row(1, 5));
  assert.deepEqual(scouting.targets(HOME), [r(6)]);
  Memory.scouting = seen(...row(1, 6));
  assert.deepEqual(scouting.targets(HOME), []);
});

test('the nearest unknown room comes first', () => {
  world({ rooms: ['E0N1', HOME, r(1), r(2)] });
  Memory.scouting = seen(r(1));
  assert.deepEqual(scouting.targets(r(1)), [r(2), 'E0N1']);
  assert.deepEqual(scouting.targets(HOME), ['E0N1', r(2)]);
});

test('rooms of another status than home are left out, and a status that cannot be had is no bar', () => {
  world({ time: 1010 });
  Memory.scouting = seen(r(1), r(2), r(3));
  Game.map.getRoomStatus = (name) => ({ status: name === r(2) ? 'closed' : 'novice' });
  scouting.run();
  assert.deepEqual(Object.keys(Memory.scouting), [r(1)]);
  assert.deepEqual(scouting.targets(HOME), []);
  world();
  Game.map.getRoomStatus = () => { throw new Error('no data'); };
  assert.deepEqual(scouting.targets(HOME), [r(1)]);
});

test('no way goes on through a room that is owned, armed, has a core or keepers, or into the sector middle', () => {
  for (const [i, why] of [{ owner: 'other' }, { armed: true }, { core: true }, { keeper: true }].entries()) {
    world({ time: 1001 + i });
    Memory.scouting = { ...seen(r(1), r(3)), [r(2)]: { seen: 1000, ...why } };
    assert.deepEqual(scouting.targets(HOME), [r(1), r(2), r(3)].filter((n) => Memory.scouting[n].seen >= 11000));
    delete Memory.scouting[r(1)];
    assert.deepEqual(scouting.targets(HOME), [r(1)]);
  }
  // A reservation stops nobody.
  world();
  Memory.scouting = { ...seen(r(1), r(3)), [r(2)]: { seen: 1000, reserved: 'other' } };
  assert.deepEqual(scouting.targets(HOME), [r(4)]);
  // E4, E5 and E6 in N5 are the sector's middle.
  world({ rooms: [HOME, 'E3N5', 'E4N5', 'E7N5'] });
  Memory.scouting = seen('E3N5');
  assert.deepEqual(scouting.targets(HOME), []);
});

test('a room is looked at again after 10,000 ticks, and left alone that long after three explorers got nowhere', () => {
  world({ rooms: row(0, 1) });
  for (let i = 0; i < 3; i++) scouting.tried(r(1));
  assert.deepEqual(scouting.targets(HOME), []);
  Game.time = 11001;
  assert.deepEqual(scouting.targets(HOME), [r(1)]);
  Memory.scouting[r(1)] = { seen: 11001 };
  assert.deepEqual(scouting.targets(HOME), []);
  Game.time = 21001;
  assert.deepEqual(scouting.targets(HOME), [r(1)]);
});

test('the way from the nearest home is kept, as rooms and tiles, and dropped when a room on it gets an owner', () => {
  world();
  Memory.scouting = { ...seen(r(1), r(2)), [r(3)]: { seen: 1000, sources: 2, x: 10, y: 10 } };
  for (const name of [r(1), r(2)]) Memory.scouting[name].made = 1000;
  scouting.run();
  assert.deepEqual(Memory.scouting[r(3)].way, row(0, 3));
  assert.equal(Memory.scouting[r(3)].distance, 3);
  Game.time++;
  scouting.run();
  assert.equal(searches.length, 1);
  scouting.look(visible(r(2), { controller: { pos: { x: 1, y: 1 }, owner: { username: 'other' }, level: 1 } }));
  assert.equal(Memory.scouting[r(3)].way, undefined);
  assert.equal(Memory.scouting[r(3)].made, undefined);
});

test('one explorer of one MOVE at a time in all homes, from level 4, only while there is a room to look at', () => {
  world();
  const assess = situation.assess;
  situation.assess = () => ({ name: 'grow' });
  try {
    const home = Game.rooms[HOME];
    assert.deepEqual(explorer.next(home), { role: 'explorer', body: ['move'] });
    Game.creeps.e = { memory: { role: 'explorer' } };
    assert.equal(explorer.next(home), null);
    assert.equal(explorer.next(visible('E2N1', { controller: { my: true, level: 4 } })), null);
    delete Game.creeps.e;
    home.controller.level = 1;
    assert.equal(explorer.next(home), null);
    home.controller.level = 4;
    Game.gcl.level = 1;
    assert.equal(explorer.next(home), null);
    Game.gcl.level = 2;
    Game.cpu.bucket = 4000;
    assert.equal(explorer.next(home), null);
    Game.cpu.bucket = 10000;
    for (const name of row(1, 6)) Memory.scouting = { ...Memory.scouting, [name]: { seen: 1000 } };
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
  assert.equal(Memory.scouting[r(1)].seen, 1002);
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

// A creep that stays where it is until the test moves it.
const walker = (pos, room, memory, moves) => ({
  name: `explorer-${Game.time}`, spawning: false, memory, pos, room, move: (to) => moves.push(to),
});

test('a creep that never moves off the next tile is walked around', () => {
  world({ rooms: row(0, 1) });
  const block = { pos: new Pos(11, 10, HOME) };
  Game.rooms[HOME] = visible(HOME, { controller: { my: true, level: 4 }, spawns: [{ pos: new Pos(25, 25, HOME) }], creeps: [block] });
  const taken = new Set();
  PathFinder.CostMatrix = class { set(x, y, cost) { if (cost === 255) taken.add(`${x},${y}`); } };
  PathFinder.search = (from, goal, opts) => {
    taken.clear();
    opts.roomCallback(HOME);
    const step = taken.has('11,10') ? new Pos(11, 11, HOME) : block.pos;
    return { path: [new Pos(step.x, step.y, HOME), new Pos(25, 25, r(1))], incomplete: false };
  };
  const moves = [];
  const creep = walker(new Pos(10, 10, HOME), Game.rooms[HOME], { role: 'explorer' }, moves);
  for (let i = 0; i < 5; i++, Game.time++) explorer.run(creep);
  assert.equal(moves[0], '11,10');
  assert.equal(moves.at(-1), '11,11');
});

test('an explorer that makes no step for 50 ticks ends itself', () => {
  world({ rooms: row(0, 1) });
  PathFinder.search = () => ({ path: [new Pos(11, 10, HOME)], incomplete: false });
  const suicide = totals.suicide;
  const ended = [];
  totals.suicide = () => ended.push(Game.time);
  try {
    const creep = walker(new Pos(10, 10, HOME), Game.rooms[HOME], { role: 'explorer' }, []);
    for (let i = 0; i <= explorer.STUCK; i++, Game.time++) explorer.run(creep);
  } finally {
    totals.suicide = suicide;
  }
  assert.deepEqual(ended, [1001 + explorer.STUCK]);
});

test('in a room that turns out to be owned the target and the way are dropped', () => {
  world({ rooms: ['E0N1', ...row(0, 3)] });
  Memory.scouting = seen(r(1));
  const memory = { role: 'explorer', room: HOME, target: r(2), since: 1000 };
  const there = visible(r(1), { controller: { pos: { x: 1, y: 1 }, owner: { username: 'other' }, level: 3 } });
  explorer.run(walker(new Pos(1, 10, r(1)), there, memory, []));
  assert.equal(memory.target, 'E0N1');
});

test('exits are asked for once: they never change', () => {
  world();
  let asked = 0;
  const { describeExits } = Game.map;
  Game.map.describeExits = (name) => (asked++, describeExits(name));
  scouting.targets(HOME);
  const once = asked;
  assert.ok(once > 0);
  Game.time++;
  assert.deepEqual(scouting.targets(HOME), [r(1)]);
  assert.equal(asked, once);
});

test('the room the explorer has just come into counts as unseen until it is written down, and one out of range never does', () => {
  world();
  Memory.scouting = seen(r(1));
  assert.deepEqual(scouting.unseen(), [r(2)]);
  Game.rooms[r(2)] = visible(r(2));
  Game.rooms[r(7)] = visible(r(7));
  assert.deepEqual(scouting.targets(), []);
  assert.deepEqual(scouting.unseen(), [r(2)]);
  scouting.look(Game.rooms[r(2)]);
  scouting.look(Game.rooms[r(7)]);
  assert.deepEqual(scouting.unseen(), [r(3)]);
});

test('a room the third explorer is still walking to counts as unseen, and no longer once that one is dead', () => {
  world({ rooms: row(0, 1) });
  for (let i = 0; i < 3; i++) scouting.tried(r(1));
  Game.creeps.e = { memory: { role: 'explorer', target: r(1) } };
  assert.deepEqual([scouting.targets(), scouting.unseen()], [[], [r(1)]]);
  delete Game.creeps.e;
  assert.deepEqual(scouting.unseen(), []);
});
