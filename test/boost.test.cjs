const test = require('node:test');
const assert = require('node:assert/strict');
const { position } = require('./fakes.cjs');
Object.assign(globalThis, {
  STRUCTURE_LAB: 'lab', STRUCTURE_TERMINAL: 'terminal', STRUCTURE_EXTRACTOR: 'extractor', FIND_MINERALS: 'minerals', LAB_BOOST_MINERAL: 30, LAB_BOOST_ENERGY: 20,
  ERR_INVALID_TARGET: -7, ERR_FULL: -8, BOOSTS: require('@screeps/common/lib/constants').BOOSTS,
});
const boost = require('boost');
const economy = require('economy');
const mineral = require('role.mineral');
const roles = require('roles');

let tick = 5000;
const FULL = { GH: 3000, energy: 600 };
const holding = (type, x, store, room = 1e6) => ({ id: type, structureType: type, pos: position(x, 10), store: { ...store, getFreeCapacity: () => room } });

// A room with the spawn at 5,10, the lab at 10,10, the terminal at 12,10 and the drop spot at 30,10.
function home({ lab = FULL, terminal = { GH: 5000 }, creeps = [], hungry = false, pile = 0, labRoom } = {}) {
  const structures = [lab && holding('lab', 10, lab, labRoom), terminal && holding('terminal', 12, terminal), hungry && { ...holding('extension', 6, {}), structureType: 'extension' }].filter(Boolean);
  globalThis.Memory = {};
  globalThis.Game = { time: ++tick, map: { describeExits: () => ({}) }, getObjectById: () => null };
  const tile = (x, y) => ({ ...position(x, y), lookFor: () => [] });
  economy.dropSpot = () => tile(30, 10);
  economy.dropRing = () => ({ haulers: [], places: [tile(31, 10)] });
  economy.controllerContainer = () => ({ ...holding('container', 30, { energy: pile }), id: 'container' });
  economy.controllerPile = () => pile;
  economy.rearPlaces = () => [];
  economy.pilesBeside = () => [];
  return {
    name: 'W1N1', controller: { my: true, level: 6, pos: position(32, 10) },
    find: (what, { filter = () => true } = {}) => ({ structures, creeps })[what]?.filter(filter) || [],
    lab: structures.find((s) => s.structureType === 'lab'),
  };
}

// An upgrader with 7 WORK at (x, 10). Returns what it did, and the lab's orders in `did` too.
function upgrader(room, x, over = {}) {
  const did = [];
  if (room.lab) room.lab.boostCreep = (creep, parts) => (did.push(['boost', creep.name, parts]), over.result || 0);
  const creep = {
    name: 'u', memory: { role: 'upgrader' }, room, spawning: false,
    body: [...new Array(7).fill({ type: 'work' }), { type: 'carry' }, { type: 'move' }],
    pos: position(x, 10), store: { energy: 0, getFreeCapacity: () => 50 }, getActiveBodyparts: () => 7,
    moveTo: (t) => (did.push(['move', (t.pos || t).x]), 0), upgradeController: () => 0, ...over,
  };
  return { creep, did, run: () => (did.splice(0), roles.run(creep), [...did]) };
}

test('only as many parts are boosted as still raise the effect, which the engine rounds down', () => {
  const parts = (work) => ['GH', 'GH2O', 'XGH2O'].map((type) => boost.partsToBoost(work, BOOSTS.work[type].upgradeController));
  assert.deepEqual(parts(7), [6, 7, 7]);
  assert.deepEqual(parts(8), [8, 8, 8]);
  assert.deepEqual([parts(1)[0], parts(0)[0]], [0, 0]);
});

test('a new upgrader goes to the lab, is boosted once in passing, and walks on in the same tick', () => {
  const room = home();
  assert.deepEqual(upgrader(room, 6).run(), [['move', 10]]);
  const u = upgrader(room, 9);
  assert.deepEqual(u.run(), [['boost', 'u', 6], ['move', 31]]);
  Game.time = ++tick;
  assert.deepEqual(u.run(), [['move', 31]]);
});

test('an upgrader does not wait at a lab without compound or energy, or without a lab', () => {
  for (const lab of [null, {}, { energy: 600 }, { GH: 29, energy: 600 }, { GH: 3000, energy: 19 }, { U: 3000, energy: 600 }]) {
    assert.deepEqual(upgrader(home({ lab }), 6).run(), [['move', 31]], JSON.stringify(lab));
  }
});

test('one that is half boosted, or was refused, goes to work', () => {
  for (const [lab, result] of [[{ GH: 90, energy: 600 }, 0], [FULL, -6]]) {
    const u = upgrader(home({ lab }), 9, { result });
    u.run();
    Game.time = ++tick;
    assert.deepEqual(u.run(), [['move', 31]]);
  }
});

test('no one goes back to the lab from the controller, and a builder never goes', () => {
  assert.deepEqual(upgrader(home(), 31).run(), []);
  assert.deepEqual(upgrader(home(), 25).run(), [['move', 31]]);
  assert.deepEqual(upgrader(home(), 9, { spawning: true }).run(), [['move', 31]]);
  const { creep, did } = upgrader(home(), 9, { memory: { role: 'builder' } });
  require('role.upgrader').run(creep);
  assert.ok(did.every(([what]) => what !== 'boost'));
});

test('two upgraders at the lab in one tick: the second takes its turn in the next one', () => {
  const room = home();
  const [a, b] = [upgrader(room, 9), upgrader(room, 11, { name: 'b' })];
  room.lab.boostCreep = (creep) => ((creep.name === 'b' ? b : a).did.push(['boost', creep.name]), 0);
  assert.deepEqual(a.run()[0], ['boost', 'u']);
  assert.deepEqual(b.run(), []);
  Game.time = ++tick;
  assert.deepEqual(b.run()[0], ['boost', 'b']);
});

// A home hauler at (x, 10) that holds `store` of 400.
function hauler(room, x, store = {}, memory = {}) {
  const did = [];
  const near = (to) => position(x, 10).isNearTo(to);
  const reach = (what) => (to, type, amount) => (near(to) ? (did.push([what, to.id, type, ...(amount === undefined ? [] : [amount])]), 0) : -9);
  const held = Object.values(store).reduce((a, b) => a + b, 0);
  const creep = {
    name: 'h', memory: { role: 'hauler', source: 's', working: false, ...memory }, room,
    pos: { ...position(x, 10), findClosestByPath: (list) => list[0] || null, inRangeTo: () => true, findInRange: () => [] },
    store: { energy: 0, ...store, getFreeCapacity: () => 400 - held },
    withdraw: reach('withdraw'), transfer: reach('transfer'),
    drop: (type) => (did.push(['drop', type]), 0), moveTo: (t) => (did.push(['move', (t.pos || t).x]), 0),
  };
  roles.run(creep);
  return { did, creep };
}

test('an empty hauler fetches compound once the lab is below half', () => {
  const does = (GH, x = 13, over = {}) => hauler(home({ lab: { GH, energy: 600 }, ...over }), x).did;
  assert.deepEqual(does(1499), [['withdraw', 'terminal', 'GH']]);
  assert.deepEqual(does(1499, 20), [['move', 12]]);
  assert.deepEqual(does(1500), []);
  assert.deepEqual(does(0, 13, { terminal: { energy: 500 } }), []);
  assert.deepEqual(does(0, 13, { terminal: null }), []);
});

test('the spawn comes before the lab, and one hauler at a time is enough', () => {
  const low = { GH: 100, energy: 600 };
  assert.deepEqual(hauler(home({ lab: low, hungry: true }), 13).did, []);
  assert.deepEqual(hauler(home({ lab: low, creeps: [{ name: 'other', memory: { fetch: 'GH' } }] }), 13).did, []);
  // One that has set out goes through with it.
  assert.deepEqual(hauler(home({ lab: low, hungry: true }), 20, {}, { fetch: 'GH' }).did, [['move', 12]]);
});

test('from level 7 a nearly empty lab goes before the extensions, while the spawn can pay for a miner and a hauler', () => {
  const at = (level, energyAvailable, lab, store, x = 13) => {
    const room = Object.assign(home({ lab, hungry: true }), { energyAvailable });
    room.controller.level = level;
    return hauler(room, x, store, { working: Boolean(store) }).did[0];
  };
  const fetches = (level, energy, GH = 299) => at(level, energy, { GH, energy: 600 });
  assert.deepEqual(fetches(8, 3500), ['withdraw', 'terminal', 'GH']);
  assert.deepEqual([fetches(7, 3500)?.[0], fetches(7, 3499), fetches(8, 3499), fetches(8, 3500, 300), fetches(6, 5600)], ['withdraw', undefined, undefined, undefined, undefined]);
  const feeds = (level, energy, left = 199) => at(level, energy, { GH: 500, energy: left }, { energy: 400 }, 11);
  assert.deepEqual(feeds(8, 3500), ['transfer', 'lab', 'energy', 400]);
  for (const did of [feeds(8, 3499), feeds(8, 3500, 200), feeds(6, 5600)]) assert.deepEqual(did, ['move', 6]);
});

test('a hauler that is at its source loads there, unless the lab is nearly empty', () => {
  const does = (GH) => {
    const room = home({ lab: { GH, energy: 600 } });
    Game.getObjectById = () => ({ room, pos: { ...position(22, 10), findInRange: () => [] } });
    economy.sourceContainer = () => undefined;
    return hauler(room, 20).did;
  };
  assert.deepEqual(does(1000), []);
  assert.deepEqual(does(299), [['move', 12]]);
});

test('a hauler with a compound aboard always gets rid of it', () => {
  const load = [{ GH: 300 }, { fetch: 'GH' }];
  assert.deepEqual(hauler(home({ lab: {} }), 11, ...load).did, [['transfer', 'lab', 'GH']]);
  assert.deepEqual(hauler(home({ lab: {} }), 20, ...load).did, [['move', 10]]);
  assert.deepEqual(hauler(home({ lab: null }), 11, ...load).did, [['transfer', 'terminal', 'GH']]);
  assert.deepEqual(hauler(home({ labRoom: 0 }), 11, ...load).did, [['transfer', 'terminal', 'GH']]);
  assert.deepEqual(hauler(home({ lab: null, terminal: null }), 11, ...load).did, [['drop', 'GH']]);
  assert.deepEqual(hauler(home({ lab: {}, terminal: null }), 11, ...load).did, [['transfer', 'lab', 'GH']]);
});

test('a lab with another compound is emptied into the terminal before the new one goes in', () => {
  const room = () => home({ lab: { GH: 40, energy: 600 }, terminal: { XGH2O: 900 } });
  const { did, creep } = hauler(room(), 11);
  assert.deepEqual(did, [['withdraw', 'lab', 'GH']]);
  assert.deepEqual(hauler(room(), 11, { GH: 40 }, creep.memory).did, [['transfer', 'terminal', 'GH']]);
});

test('a loaded hauler brings the lab energy, only while there is something to boost with', () => {
  const does = (lab, terminal = null) => hauler(home({ lab, terminal }), 11, { energy: 400 }, { working: true }).did[0];
  assert.deepEqual(does({ GH: 500, energy: 199 }), ['transfer', 'lab', 'energy', 400]);
  assert.deepEqual(does({ energy: 0 }, { GH: 500 }), ['transfer', 'lab', 'energy', 400]);
  assert.deepEqual(does({ GH: 500, energy: 200 }), ['move', 30]);
  assert.deepEqual(does({ energy: 0 }, { energy: 5 }), ['move', 30]);
});

// What a loaded hauler does while the terminal, with 100 energy, wants 300. `known` is what the market has decided.
function supplying(over = {}, { x = 13, known = { energy: 13000 }, memory = {} } = {}) {
  const market = require('market');
  const wanted = market.energyWanted;
  market.energyWanted = () => 300;
  try {
    const room = home({ terminal: { energy: 100 }, ...over });
    Memory.market = { W1N1: known };
    require('remote').act = () => false;
    const { did } = hauler(room, x, { energy: 400 }, { working: true, ...memory });
    return { did: did[0], known: Memory.market.W1N1 };
  } finally {
    market.energyWanted = wanted;
  }
}

test('the terminal gets energy when nothing is hungry, then not again until that load is worth it', () => {
  const { did, known } = supplying();
  assert.deepEqual(did, ['transfer', 'terminal', 'energy', 200]);
  // A lot costs 13,000 and lasts 1,500 ticks: 200 energy are 23.1 ticks of that.
  assert.equal(known.rest, Game.time + 24);
  const rested = { energy: 13000, rest: 1e9 };
  assert.deepEqual(supplying({ pile: 999 }, { known: { ...rested } }).did, ['move', 30]);
  assert.deepEqual(supplying({ pile: 1000 }, { known: { ...rested } }).did, ['transfer', 'terminal', 'energy', 200]);
  assert.deepEqual(supplying({ pile: 1000, hungry: true }).did, ['move', 6]);
  assert.deepEqual(supplying({ pile: 1000, terminal: { energy: 300 } }).did, ['move', 30]);
});

test('energy for the terminal counts as used by the upgraders only while they could miss it', () => {
  const taken = (pile) => supplying({ hungry: false, pile }, { known: { energy: 13000, from: { time: 1, used: 500 } } }).known.from.used;
  assert.deepEqual([taken(0), taken(999), taken(1000)], [700, 700, 500]);
});

// A trade takes its energy from the upgraders: the measured income has to stay what it would be without it.
test('the same energy gives the same income, with and without a trade', () => {
  const used = (upgraded, traded) => {
    const from = { time: 1, used: upgraded };
    if (traded) return supplying({}, { known: { energy: 13000, from } }).known.from.used;
    return from.used;
  };
  assert.equal(used(800, true), used(1000, false));
});

test('one hauler at a time supplies the terminal, also a remote one that is nearer to it than to the drop spot', () => {
  const other = (feeds) => ({ creeps: [{ name: 'other', memory: { feeds } }] });
  assert.deepEqual(supplying(other(tick + 1)).did, ['move', 30]);
  assert.deepEqual(supplying(other(tick - 5)).did, ['transfer', 'terminal', 'energy', 200]);
  const remoteAt = (x, over) => supplying(over, { x, memory: { role: 'remoteHauler' } }).did;
  assert.deepEqual(remoteAt(15), ['move', 12]);
  assert.deepEqual(remoteAt(25), ['move', 30]);
  // The lab is for the home haulers.
  assert.deepEqual(remoteAt(11, { lab: { GH: 500, energy: 0 }, terminal: null }), ['move', 30]);
});

// The mineral's creep and its order. The deposit is at 20,10.
function digging(x, { amount = 5000, U = 0, ttl = 1000, terminal = {}, working = false } = {}) {
  const room = home({ terminal });
  const { find } = room;
  const spawn = { pos: position(5, 10), recycleCreep: () => (did.push(['recycle']), 0) };
  room.find = (what, opts) => (what === 'minerals' ? [{ id: 'deposit', pos: position(20, 10), mineralType: 'U', mineralAmount: amount }] : what === 'spawns' ? [spawn] : find(what, opts));
  const did = [];
  roles.run({
    memory: { role: 'mineral', working }, room, ticksToLive: ttl, pos: position(x, 10), store: { U, getFreeCapacity: () => 200 - U }, getActiveBodyparts: () => 4,
    transfer: (to, type) => (position(x, 10).isNearTo(to) ? (did.push(['transfer', to.id, type]), 0) : -9),
    harvest: () => (did.push(['harvest']), 0), moveTo: (t) => did.push(['move', t.pos.x]),
  });
  return did;
}

test('the mineral creep digs until it is full, and carries its load to the terminal itself', () => {
  assert.deepEqual(digging(15), [['move', 20]]);
  assert.deepEqual(digging(19, { U: 196 }), [['harvest']]);
  assert.deepEqual(digging(19, { U: 200 }), [['move', 12]]);
  assert.deepEqual(digging(13, { U: 200 }), [['transfer', 'terminal', 'U']]);
  assert.deepEqual(digging(19, { U: 50, ttl: 38 }), [['move', 12]]); // it won't live long enough to dig more
  assert.deepEqual(digging(19, { U: 50, amount: 0 }), [['move', 12]]);
  assert.deepEqual(digging(19, { amount: 0 }), [['recycle']]);
  assert.deepEqual(digging(19, { U: 50, terminal: null }), [['recycle']]);
});

test('one mineral creep is ordered, only while the market wants it, the buildings stand and something is left', () => {
  const next = ({ mine = true, amount = 5000, extractor = true, terminal = {}, creeps = [] } = {}) => {
    const room = home({ terminal, creeps });
    const { find } = room;
    room.find = (what, opts) => (what === 'minerals' ? [{ mineralType: 'U', mineralAmount: amount }] : [...find(what, opts), ...(what === 'structures' && extractor ? [{ structureType: 'extractor' }] : [])]);
    Memory.market = { W1N1: { mine } };
    return mineral.next(room, 800);
  };
  const order = next();
  assert.equal(order.role, 'mineral');
  assert.deepEqual(['work', 'carry', 'move'].map((part) => order.body.filter((p) => p === part).length), [4, 4, 4]);
  for (const off of [{ mine: false }, { amount: 0 }, { extractor: false }, { terminal: null }, { terminal: { U: 5000 } }, { creeps: [{ memory: { role: 'mineral' } }] }]) {
    assert.equal(next(off), null, JSON.stringify(off));
  }
});
