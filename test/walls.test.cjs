// A controller that a former owner walled in: what is written down, what is opened, and when.
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

// Screeps modules load each other by bare name.
process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();

const near = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
class Pos {
  constructor(x, y, roomName) { Object.assign(this, { x, y, roomName }); }
  isNearTo(t) { const p = t.pos || t; return p.roomName === this.roomName && near(this, p) <= 1; }
  inRangeTo(t, n) { return near(this, t.pos || t) <= n; }
  getDirectionTo(t) { return `${t.x},${t.y}`; }
}
Object.assign(globalThis, {
  WORK: 'work', CARRY: 'carry', MOVE: 'move', CLAIM: 'claim', ATTACK: 'attack', RANGED_ATTACK: 'ranged_attack', HEAL: 'heal', TOUGH: 'tough', OK: 0, RESOURCE_ENERGY: 'energy',
  FIND_EXIT: 10, FIND_STRUCTURES: 'all', FIND_CREEPS: 'allCreeps', FIND_MY_CREEPS: 'creeps', FIND_HOSTILE_CREEPS: 'hostiles', FIND_SOURCES: 'sources', FIND_MINERALS: 'minerals',
  FIND_MY_SPAWNS: 'spawns', FIND_MY_STRUCTURES: 'structures', FIND_HOSTILE_STRUCTURES: 'theirs', FIND_MY_CONSTRUCTION_SITES: 'sites', FIND_CONSTRUCTION_SITES: 'allSites', FIND_DROPPED_RESOURCES: 'dropped',
  STRUCTURE_WALL: 'constructedWall', STRUCTURE_RAMPART: 'rampart', STRUCTURE_CONTROLLER: 'controller', STRUCTURE_CONTAINER: 'container', STRUCTURE_TOWER: 'tower', STRUCTURE_KEEPER_LAIR: 'keeperLair', STRUCTURE_INVADER_CORE: 'invaderCore',
  OBSTACLE_OBJECT_TYPES: ['constructedWall', 'controller', 'spawn', 'extension', 'tower'], CONSTRUCTION_COST: { constructedWall: 1, rampart: 1, spawn: 1, extension: 1, tower: 1 },
  TERRAIN_MASK_WALL: 1, TERRAIN_MASK_SWAMP: 2, DISMANTLE_POWER: 50, HARVEST_POWER: 2, ATTACK_POWER: 30, HEAL_POWER: 12, MAX_CREEP_SIZE: 50, TOWER_ENERGY_COST: 10, CREEP_LIFE_TIME: 1500, CREEP_CLAIM_LIFE_TIME: 600,
  BODYPART_COST: { work: 100, carry: 50, move: 50, claim: 600, attack: 80, ranged_attack: 150, heal: 250, tough: 10 },
  GCL_NOVICE: 3, ERR_FULL: -8, ERR_GCL_NOT_ENOUGH: -15, RoomPosition: Pos,
});
const economy = require('economy');
const scouting = require('scouting');
const remote = require('remote');
const settle = require('settle');
const dismantler = require('role.dismantler');
const claimer = require('role.claimer');

// The cheapest way inside one room of plains, as the game finds it. Searches over several rooms find a straight way.
let inRoom = 0;
globalThis.PathFinder = {
  CostMatrix: class {
    constructor() { this.cost = new Map(); }
    set(x, y, n) { this.cost.set(`${x},${y}`, n); }
    get(x, y) { return this.cost.get(`${x},${y}`) || 0; }
  },
  search(from, goals, { roomCallback, maxRooms }) {
    const all = [].concat(goals);
    if (maxRooms !== 1) {
      const { pos } = all[0];
      if (roomCallback(from.roomName) === false || roomCallback(pos.roomName) === false) return { path: [], incomplete: true };
      const rooms = [from.roomName, pos.roomName];
      return { path: rooms.flatMap((name) => new Array(20).fill(0).map((_, i) => new Pos(i, 25, name))), cost: 40, incomplete: false };
    }
    inRoom++;
    const matrix = roomCallback(from.roomName);
    const best = new Map([[`${from.x},${from.y}`, { at: from, cost: 0 }]]);
    const open = [best.values().next().value];
    while (open.length) {
      let i = 0;
      for (let k = 1; k < open.length; k++) if (open[k].cost < open[i].cost) i = k;
      const [node] = open.splice(i, 1);
      if (node.done) continue;
      node.done = true;
      if (all.some(({ pos, range }) => near(node.at, pos) <= range)) {
        const way = [];
        for (let n = node; n.before; n = n.before) way.unshift(n.at);
        return { path: way, cost: node.cost, incomplete: false };
      }
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const [x, y] = [node.at.x + dx, node.at.y + dy];
          const step = matrix.get(x, y) || 1;
          if (x < 0 || y < 0 || x > 49 || y > 49 || step === 255) continue;
          const old = best.get(`${x},${y}`);
          if (old && old.cost <= node.cost + step) continue;
          const found = { at: new Pos(x, y, from.roomName), cost: node.cost + step, before: node };
          best.set(`${x},${y}`, found);
          open.push(found);
        }
      }
    }
    return { path: [], incomplete: true };
  },
};

const HOME = 'W1N1';
const wall = (x, y, hits = 100000, over = {}) => ({ structureType: 'constructedWall', hits, ...over, pos: new Pos(x, y, 'W2N1') });
const theirRampart = (x, y, over) => wall(x, y, 1000, { structureType: 'rampart', my: false, isPublic: false, ...over });
// Every tile at range 2 of the controller at 25,25, but those left out as 'x,y'.
function ring({ hits = 100000, gaps = [] } = {}) {
  const tiles = [];
  for (let x = 23; x <= 27; x++) for (let y = 23; y <= 27; y++) if (near({ x, y }, { x: 25, y: 25 }) === 2 && !gaps.includes(`${x},${y}`)) tiles.push(wall(x, y, hits));
  return tiles;
}
const EDGE = Array.from({ length: 48 }, (_, i) => i + 1);

// A room we can see that nobody owns, with the exits of the east (3) and the west (7).
function room(name, structures = [], controller = {}, lists = {}) {
  const east = EDGE.map((y) => new Pos(49, y, name));
  const west = EDGE.map((y) => new Pos(0, y, name));
  const found = { all: structures, 3: east, 7: west, 10: [...east, ...west], sources: [{ id: 'a', pos: { x: 5, y: 5 } }, { id: 'b', pos: { x: 6, y: 9 } }], ...lists };
  return (Game.rooms[name] = { name, controller: { pos: new Pos(25, 25, name), ...controller }, find: (what) => found[what] || [] });
}
function home() {
  const spawn = { pos: new Pos(25, 25, HOME), isActive: () => true };
  const found = { spawns: [spawn], structures: [{ structureType: 'tower', store: { energy: 1000 } }] };
  return (Game.rooms[HOME] = {
    name: HOME, energyCapacityAvailable: 800, energyAvailable: 800, controller: { level: 4, my: true, owner: { username: 'me' }, pos: new Pos(25, 25, HOME) },
    find: (what, { filter = () => true } = {}) => (found[what] || []).filter(filter),
  });
}
const route = (distance) => ({ x: 25, y: 25, distance, made: 990, path: [] });
const nearby = (sources, distance, over) => ({ seen: 990, scouts: 0, taken: false, sources: Object.fromEntries(Array.from({ length: sources }, (_, i) => [`${distance}-${i}`, route(distance)])), controller: route(distance), ...over });
const walls = (over) => ({ count: 16, made: 990, hits: 100000, ...over });
const far = (over) => ({ seen: 990, steps: 2, sources: 2, controller: true, x: 25, y: 25, made: 990, way: [HOME, 'W3N1'], distance: 80, ...over });

// Home in the east. W2N1 is beside it, W3N1 behind that. Two neighbors with one source are mined already.
function world({ rooms = {}, scouted = {} } = {}) {
  inRoom = 0;
  const row = [HOME, 'W2N1', 'W3N1', 'W4N1'];
  globalThis.Game = {
    time: 1001, creeps: {}, rooms: {}, gcl: { level: 2 }, spawns: { a: { owner: { username: 'me' } } }, cpu: { bucket: 10000, limit: 20 }, getObjectById: () => null,
    map: {
      describeExits: (name) => ({ ...(row.indexOf(name) > 0 && { 3: row[row.indexOf(name) - 1] }), ...(row[row.indexOf(name) + 1] && { 7: row[row.indexOf(name) + 1] }) }),
      getRoomLinearDistance: () => 1, getRoomTerrain: () => ({ get: () => 0 }),
    },
  };
  const seen = Object.fromEntries(row.slice(1).map((name) => [name, { seen: 1000, sources: 1, controller: true, made: 990, way: [HOME, name] }]));
  globalThis.Memory = { remote: { [HOME]: { W0N1: nearby(1, 30), W1N2: nearby(1, 40), ...rooms } }, scouting: { ...seen, ...scouted } };
  economy.reachableCapacity = (r) => r.energyCapacityAvailable;
  economy.dropSpot = () => new Pos(20, 20, HOME);
  economy.dropRing = () => ({ haulers: [], places: [] });
  return home();
}
const wish = () => (settle.run(Game.rooms[HOME]), settle.nextCreep(Game.rooms[HOME]));
const order = () => { const it = wish(); settle.ordered(HOME, it); return it; };
const later = (ticks = 1) => { Game.time += ticks; home(); };
const marked = (structures, over) => {
  world();
  const record = {};
  scouting.mark(room('W2N1', structures, over), record, HOME);
  return record.walls;
};

test('a ring of walls is written down with the hits of the cheapest way, in both records', () => {
  world({ rooms: { W2N1: nearby(2, 60) } });
  const tiles = ring();
  tiles[3].hits = 40000;
  room('W2N1', tiles);
  scouting.look(Game.rooms.W2N1);
  assert.deepEqual(Memory.scouting.W2N1.walls, { count: 16, made: 1001, from: HOME, hits: 40000 });
  remote.run(Game.rooms[HOME]);
  assert.deepEqual(Memory.remote[HOME].W2N1.walls, Memory.scouting.W2N1.walls);
  // It holds while nobody of ours is there, and goes with the walls.
  delete Game.rooms.W2N1;
  later(50);
  remote.run(Game.rooms[HOME]);
  scouting.run();
  assert.equal(Memory.scouting.W2N1.walls.hits, 40000);
  assert.equal(Memory.remote[HOME].W2N1.walls.hits, 40000);
  room('W2N1');
  scouting.look(Game.rooms.W2N1);
  remote.run(Game.rooms[HOME]);
  assert.equal('walls' in Memory.scouting.W2N1, false);
  assert.equal('walls' in Memory.remote[HOME].W2N1, false);
});

test('a gap in the ring opens it, but not one with the rampart of another player', () => {
  const gaps = ['27,25'];
  assert.deepEqual(marked(ring({ gaps })), { count: 15, made: 1001, from: HOME, open: true });
  assert.deepEqual(marked([...ring({ gaps }), theirRampart(27, 25)]), { count: 16, made: 1001, from: HOME, hits: 1000 });
  assert.equal(marked([...ring({ gaps }), theirRampart(27, 25, { isPublic: true })]).open, true);
  // What stands under the rampart has to go too.
  assert.equal(marked([...ring(), theirRampart(27, 25)].map((s) => ({ ...s, hits: s.pos.x === 27 && s.pos.y === 25 ? 1000 : 300000 }))).hits, 2000);
});

test('nothing is written for a room without walls, or that somebody owns', () => {
  assert.equal(marked([wall(20, 20, 1000, { structureType: 'extension' }), { structureType: 'road', hits: 5, pos: { x: 23, y: 23 } }]), undefined);
  assert.equal(marked(ring(), { owner: { username: 'other' } }), undefined);
});

test('the border walls of a start area are closed and no way through', () => {
  const border = ring().map(({ hits: _, ...w }) => w);
  const found = marked(border);
  assert.deepEqual(found, { count: 16, made: 1001, from: HOME });
  assert.equal(scouting.walled({ walls: found }), true);
  // With one real wall among them, the way goes through that.
  assert.equal(marked([...border.slice(1), ring()[0]]).hits, 100000);
});

test('only the side the claimer comes from counts, once it is known', () => {
  const east = Array.from({ length: 50 }, (_, y) => wall(40, y));
  assert.equal(marked(east).hits, 100000);
  world();
  const record = {};
  scouting.mark(room('W2N1', east), record);
  assert.equal(record.walls.open, true);
  scouting.mark(Game.rooms.W2N1, record, HOME);
  assert.equal(record.walls.hits, 100000);
});

test('the way is searched again only when something was built or taken down, or after 10,000 ticks', () => {
  world();
  const record = {};
  const tiles = ring();
  const see = () => { const before = inRoom; scouting.mark(room('W2N1', tiles), record, HOME); return inRoom > before; };
  assert.equal(see(), true);
  tiles[0].hits = 5;
  assert.equal(see(), false);
  Game.time += 9999;
  assert.equal(see(), false);
  Game.time++;
  assert.equal(see(), true);
  tiles.pop();
  assert.equal(see(), true);
  assert.equal(see(), false);
});

test('no claimer and no reserver goes to a walled room, and an open one with two sources goes first', () => {
  for (const open of [{ W1N0: nearby(2, 90) }, {}]) {
    world({ rooms: { W2N1: nearby(2, 60, { walls: walls() }), ...open }, scouted: { W3N1: far({ walls: walls() }), W4N1: far({ way: [HOME, 'W4N1'] }) } });
    const next = wish();
    assert.deepEqual([next.role, next.room], ['claimer', open.W1N0 ? 'W1N0' : 'W4N1']);
  }
  const reserved = (over) => {
    world({ rooms: { W2N1: nearby(2, 60, over) } });
    return remote.survey(Game.rooms[HOME]).reservations.some((r) => r.room === 'W2N1' && r.allowed);
  };
  assert.deepEqual([reserved({}), reserved({ walls: walls({ open: true }) }), reserved({ walls: walls() })], [true, true, false]);
});

test('without an open room of two sources a dismantler goes to the walled one that is soonest done, nearby or far', () => {
  world({ rooms: { W2N1: nearby(2, 60, { walls: walls() }) } });
  assert.deepEqual(wish(), { role: 'dismantler', room: 'W2N1', body: [...new Array(6).fill('work'), ...new Array(4).fill('move')] });
  world({ rooms: { W2N1: nearby(2, 60, { walls: walls({ hits: 400000 }) }) }, scouted: { W3N1: far({ walls: walls() }) } });
  assert.equal(order().room, 'W3N1');
  const record = Memory.settle.rooms.W3N1;
  assert.deepEqual([record.dismantlers, record.dismantlerAt, record.claimers, record.settling], [1, 1001, undefined, undefined]);
  assert.equal(Memory.settle.choice, undefined);
});

test('before the scouting has begun, no poor room is claimed while one behind walls can be opened', () => {
  for (const [hits, role] of [[100000, undefined], [500001, 'claimer']]) {
    world({ rooms: { W2N1: nearby(2, 60, { walls: walls({ hits }) }) } });
    delete Memory.scouting;
    assert.equal(wish()?.role, role);
  }
});

test('a way that is not searched yet is waited for, not passed over for a poor room', () => {
  world({ scouted: { W3N1: far({ walls: walls() }) } });
  Game.time = 1050; // the planner's tick has no search to spare
  Memory.settle = { since: 1 };
  Game.time = 5050;
  assert.equal(wish(), null);
  later();
  assert.equal(wish().role, 'dismantler');
});

test('a room over the limit, without any way, or taken is left alone and holds up no other', () => {
  for (const over of [{ walls: walls({ hits: 500001 }) }, { walls: { count: 16, made: 990 } }, { walls: walls(), taken: true }]) {
    world({ rooms: { W2N1: nearby(2, 60, over) } });
    const next = wish();
    assert.deepEqual([next?.role, next?.room], ['claimer', 'W0N1'], JSON.stringify(over));
  }
  for (const over of [{ owner: 'other' }, { reserved: 'other' }, { walls: walls({ hits: 500001 }) }]) {
    world({ scouted: { W3N1: far({ walls: walls(), ...over }) } });
    Memory.scouting.W3N1.seen = Game.time; // a fresh look: nothing to wait for (#386)
    assert.equal(wish()?.role, 'claimer', JSON.stringify(over));
  }
  world({ rooms: { W2N1: nearby(2, 60, { walls: walls({ hits: 500000 }) }) } });
  assert.equal(wish().role, 'dismantler');
});

test('one dismantler at a time, and after three that opened nothing the next best room is claimed', () => {
  for (const [name, setting, record] of [
    ['W2N1', { rooms: { W2N1: nearby(2, 60, { walls: walls() }) } }, () => Memory.remote[HOME].W2N1],
    ['W3N1', { scouted: { W3N1: far({ walls: walls() }) } }, () => Memory.settle.rooms.W3N1],
  ]) {
    world(setting);
    for (let i = 1; i <= 3; i++) {
      assert.deepEqual([order().role, record().dismantlers], ['dismantler', i], name);
      Game.creeps.one = { memory: { role: 'dismantler', home: HOME, room: name } };
      later();
      assert.equal(wish(), null);
      delete Game.creeps.one;
      later();
    }
    assert.deepEqual([wish().role, wish().room], ['claimer', 'W0N1']);
    assert.equal(record().claimers, undefined); // its own tries are all left
    // No claim allowed in between doesn't forget them.
    Game.gcl.level = 1;
    wish();
    Game.gcl.level = 2;
    later(20);
    assert.equal(wish().role, 'claimer');
    later(5000);
    assert.deepEqual([order().role, record().dismantlers], ['dismantler', 1]);
  }
});

// A dismantler in W2N1, and the walls there. Hits go down as it works.
function atWork(structures, { x = 48, y = 25, controller = {}, over = {} } = {}) {
  world({ rooms: { W2N1: nearby(2, 60, { walls: walls(), dismantlers: 2 }), W3N1: { scouts: 3, scoutAt: 1000, via: 'W2N1' } } });
  const did = [];
  const creep = {
    name: 'one', memory: { role: 'dismantler', home: HOME, room: 'W2N1' }, owner: { username: 'me' }, fatigue: 0, pos: new Pos(x, y, 'W2N1'),
    suicide: () => (did.push('suicide'), OK), dismantle: (s) => (did.push('dismantle'), (s.hits -= 300)),
    move: (to) => { const [tx, ty] = to.split(',').map(Number); did.push('move'); assert.ok(!structures.some((s) => s.pos.x === tx && s.pos.y === ty)); creep.pos = new Pos(tx, ty, 'W2N1'); },
    ...over,
  };
  Game.creeps.one = creep;
  const tick = () => {
    for (let i = structures.length - 1; i >= 0; i--) if (structures[i].hits <= 0) structures.splice(i, 1);
    later();
    creep.room = room('W2N1', structures, controller);
    remote.run(Game.rooms[HOME]);
    dismantler.run(creep);
  };
  return { creep, did, tick };
}

test('the dismantler walks to the weakest wall, takes it down without counting as stuck, and ends once the way is open', () => {
  const structures = ring();
  const weakest = structures.find((s) => s.pos.x === 27 && s.pos.y === 26);
  weakest.hits = 30000;
  const { did, tick } = atWork(structures);
  for (let i = 0; i < 300 && did.at(-1) !== 'suicide'; i++) tick();
  assert.equal(did.at(-1), 'suicide');
  assert.equal(did.filter((what) => what === 'dismantle').length, 100);
  assert.equal(structures.includes(weakest), false);
  assert.equal(structures.length, 15);
  const record = Memory.remote[HOME].W2N1;
  assert.equal(record.walls.open, true);
  assert.equal(record.dismantlers, undefined);
  // And now the claimer goes.
  delete Game.creeps.one;
  delete Game.rooms.W2N1;
  later();
  assert.deepEqual([wish().role, wish().room], ['claimer', 'W2N1']);
});

test('the dismantler ends itself in a room that somebody owns or reserves, or where nothing can be opened', () => {
  const border = ring().map(({ hits: _, ...w }) => w);
  for (const [structures, controller] of [[ring(), { owner: { username: 'other' } }], [ring(), { reservation: { username: 'other', ticksToEnd: 500 } }], [border, {}]]) {
    const { did, tick } = atWork(structures, { controller });
    tick();
    assert.deepEqual(did, ['suicide']);
  }
});

test('a dismantler that makes no step for 50 ticks ends itself', () => {
  const { did, tick } = atWork(ring(), { over: { move: () => {} } });
  for (let i = 0; i < 51; i++) tick();
  assert.deepEqual(did, ['suicide']);
});

test('a claimer that finds the way closed ends itself instead of standing at the wall', () => {
  world({ rooms: { W2N1: nearby(2, 60) } });
  const did = [];
  const creep = { name: 'one', memory: { role: 'claimer', home: HOME, room: 'W2N1' }, owner: { username: 'me' }, fatigue: 0, pos: new Pos(48, 25, 'W2N1'), room: room('W2N1', ring()), suicide: () => (did.push('suicide'), OK), moveTo: () => did.push('moveTo') };
  remote.run(Game.rooms[HOME]);
  claimer.run(creep);
  assert.deepEqual(did, ['suicide']);
});

test('below 800 capacity the body is smaller, and below 650 there is none', () => {
  assert.equal(dismantler.next('W2N1', 799).body.length, 8);
  assert.equal(dismantler.next('W2N1', 649), null);
});
