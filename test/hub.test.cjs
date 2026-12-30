const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

// Screeps modules load each other by bare name.
process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();

/** @type {Record<string, any[]>} */
const tiles = {};
const range = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
Object.assign(globalThis, {
  Game: { time: 1, rooms: {}, creeps: {}, map: { describeExits: () => ({}) } }, Memory: {},
  WORK: 'work', CARRY: 'carry', MOVE: 'move', CLAIM: 'claim', TOUGH: 'tough', RANGED_ATTACK: 'ranged_attack', ATTACK: 'attack', HEAL: 'heal',
  RESOURCE_ENERGY: 'energy', OK: 0, ERR_NOT_IN_RANGE: -9, HARVEST_POWER: 2,
  STRUCTURE_STORAGE: 'storage', STRUCTURE_CONTAINER: 'container', STRUCTURE_LINK: 'link', STRUCTURE_SPAWN: 'spawn', STRUCTURE_EXTENSION: 'extension', STRUCTURE_TOWER: 'tower', STRUCTURE_TERMINAL: 'terminal', STRUCTURE_LAB: 'lab', STRUCTURE_EXTRACTOR: 'extractor', STRUCTURE_ROAD: 'road', STRUCTURE_RAMPART: 'rampart',
  FIND_MY_CREEPS: 'creeps', FIND_HOSTILE_CREEPS: 'hostiles', FIND_MY_STRUCTURES: 'structures', LOOK_STRUCTURES: 'structures',
  RoomPosition: class {
    constructor(x, y) { Object.assign(this, { x, y }); }
    lookFor() { return tiles[`${this.x},${this.y}`] || []; }
  },
});
const economy = require('economy');
const hub = require('hub');
const filler = require('role.filler');
const { skipsSpawn } = require('delivery');
const { nextCreep } = require('spawning');
const { planHub } = require('planner');

const holds = (energy, capacity) => ({ energy, getFreeCapacity: () => capacity - energy, getCapacity: () => capacity });
const link = (energy, cooldown = 0) => {
  const l = { structureType: 'link', id: `link ${energy}`, cooldown, store: holds(energy, 800), sent: /** @type {string[]} */ ([]), transferEnergy: (to) => (l.sent.push(to.id), 0) };
  return l;
};
const plan = { store: { x: 20, y: 20 }, stand: { x: 21, y: 20 }, link: { x: 22, y: 20 }, spot: { x: 40, y: 40 }, source: { x: 5, y: 5, id: 's' } };

function home({ store, at = {}, creeps = [], hostiles = [], hungry = [] } = {}) {
  for (const key in tiles) delete tiles[key];
  Game.time++;
  Memory.homes = { W1N1: { at: { x: 18, y: 20 }, hub: { ...plan } } };
  if (store !== undefined) tiles['20,20'] = [{ id: 'store', structureType: 'storage', store: holds(store, 1000000) }];
  for (const [name, l] of Object.entries(at)) tiles[`${plan[name].x},${plan[name].y}`] = [l];
  const found = { creeps, hostiles, structures: hungry };
  return /** @type {any} */ ({ name: 'W1N1', controller: { level: 5 }, energyAvailable: 300, energyCapacityAvailable: 1300, find: (what, { filter = (_) => true } = {}) => (found[what] || []).filter(filter) });
}
const living = (ticksToLive = 1000) => ({ memory: { role: 'filler' }, ticksToLive, body: new Array(12).fill({}) });

test('the spawn is served while a filler lives, the store has energy and nobody attacks', () => {
  assert.equal(hub.served(home({ store: 5000, creeps: [living()] })), true);
  assert.equal(hub.served(home({ store: 5000 })), false);
  assert.equal(hub.served(home({ store: 5000, creeps: [{ ...living(), spawning: true }] })), false);
  assert.equal(hub.served(home({ store: 100, creeps: [living()] })), false);
  assert.equal(hub.served(home({ creeps: [living()] })), false);
  assert.equal(hub.served(home({ store: 5000, creeps: [living()], hostiles: [{}] })), false);
});

test('haulers skip the spawn only while it is served, from the same tick on', () => {
  const skips = (role, room) => skipsSpawn(/** @type {any} */ ({ memory: { role }, room }), undefined, 0);
  for (const role of ['hauler', 'remoteHauler']) {
    assert.equal(skips(role, home({ store: 5000, creeps: [living()] })), true);
    for (const lost of [{ store: 5000 }, { store: 0, creeps: [living()] }, {}]) assert.equal(skips(role, home(lost)), false);
  }
  assert.equal(skips('harvester', home({ store: 5000, creeps: [living()] })), false);
});

test('a filler is wanted while none lives long enough and the store has energy', () => {
  assert.equal(filler.wanted(home({ store: 5000 }), true), true);
  assert.equal(filler.wanted(home({ store: 5000 }), false), false);
  assert.equal(filler.wanted(home({ store: 100 }), true), false);
  assert.equal(filler.wanted(home({}), true), false);
  assert.equal(filler.wanted(home({ store: 5000, creeps: [living()] }), true), false);
  assert.equal(filler.wanted(home({ store: 5000, creeps: [living(40)] }), true), true);
});

test('its order never waits for more than the 300 energy the spawn makes by itself, and comes after the harvester', () => {
  const cost = (body) => body.reduce((n, p) => n + { work: 100, carry: 50, move: 50 }[p], 0);
  for (const energy of [0, 200, 300, 450, 1300]) assert.ok(cost(filler.next({ filler: { wanted: true }, energy }).body) <= Math.max(300, energy));
  const colony = (harvesters, carry) => /** @type {any} */ ({ harvesters, energy: 200, filler: { wanted: true }, sources: [{ id: 's', energyPerTick: carry ? 10 : 0, carry }] });
  assert.equal(nextCreep(colony(0, 0), 1300).role, 'harvester');
  assert.equal(nextCreep(colony(1, 0), 1300).role, 'filler');
  assert.equal(nextCreep(colony(0, 5), 1300).role, 'filler');
});

test('a link sends from 400 on, with cooldown 0 and room at the target, the source straight to the upgraders', () => {
  const sent = (at) => {
    hub.run(home({ store: 5000, at }));
    return Object.fromEntries(Object.entries(at).filter(([, l]) => l.sent.length).map(([name, l]) => [name, l.sent[0]]));
  };
  assert.deepEqual(sent({ link: link(800), spot: link(0) }), { link: 'link 0' });
  assert.deepEqual(sent({ link: link(399), spot: link(0) }), {});
  assert.deepEqual(sent({ link: link(800, 3), spot: link(0) }), {});
  assert.deepEqual(sent({ link: link(800), spot: link(10) }), {});
  assert.deepEqual(sent({ link: link(800) }), {});
  assert.deepEqual(sent({ source: link(500), link: link(1), spot: link(0) }), { source: 'link 0' });
  assert.deepEqual(sent({ source: link(500), link: link(1), spot: link(700) }), { source: 'link 1' });
  // Two at once don't fit into one.
  assert.deepEqual(sent({ source: link(500), link: link(600), spot: link(0) }), { source: 'link 0' });
});

test('with one link missing the income goes the way it goes today', () => {
  const spot = economy.dropSpot;
  economy.dropSpot = () => /** @type {any} */ ('drop spot');
  assert.equal(hub.income(home({ store: 5000, at: { link: link(0) } })), 'drop spot');
  assert.equal(hub.income(home({ at: { link: link(0), spot: link(0) } })), 'drop spot');
  assert.equal(hub.piped(home({ store: 5000, at: { link: link(0), spot: link(0) } })), true);
  economy.dropSpot = spot;
  assert.equal(hub.linkOf(/** @type {any} */ ({ id: 's', room: home({ store: 5000, at: { source: link(0) } }) })), undefined);
});

test('the hub cuts no path, and two tiles stay free beside the store and the tile of the filler', () => {
  const spawn = { x: 20, y: 20 };
  const spot = { x: 38, y: 30 };
  const ring = [-1, 0, 1].flatMap((x) => [-1, 0, 1].map((y) => ({ x: spot.x + x, y: spot.y + y }))).filter((t) => range(t, spot) > 0);
  const sources = [{ x: 10, y: 10 }, { x: 30, y: 8 }];
  const options = {
    spawn, spot, sources, controller: { x: 40, y: 30 }, containers: [{ x: 11, y: 11 }, { x: 30, y: 9 }], far: { x: 30, y: 8, id: 'far' },
    haulers: ring.slice(0, 2), places: ring.slice(2), isWall: (x, y) => x === 0 || y === 0 || x === 49 || y === 49, blocked: new Set([20 * 50 + 20]), occupied: new Set(), keep: [spot], beside: 'spawn',
  };
  const found = planHub(options);
  assert.ok(range(found.store, spawn) >= 2 && range(found.store, spawn) <= 3);
  for (const t of [found.store, found.link, ...found.free]) assert.equal(range(t, found.stand), 1);
  for (const t of found.free) assert.equal(range(t, found.store), 1);
  assert.equal(found.free.length, 2);
  assert.equal(range(found.spot, spot), 2);
  assert.deepEqual([found.source.id, range(found.source, { x: 30, y: 9 })], ['far', 1]);
  assert.ok(range(planHub({ ...options, standing: { x: 23, y: 23 } }).store, { x: 23, y: 23 }) === 0);
  // Nowhere to put it: the room goes on without.
  assert.equal(planHub({ ...options, isWall: (x, y) => range({ x, y }, spawn) > 1 && y !== 20 }), null);
});
