const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const constants = require('@screeps/common/lib/constants');
const { loadFighter } = require('../sim/meter.cjs');
const { INTERVAL, LIFE, RAIDERS, RAIDER_CODE, arrivalTiles, createRaiders } = require('../sim/raiders.cjs');

test('the bodies are the ones the duel report names, as fighter.js of src writes them down', () => {
  const { fighter, game } = loadFighter(path.join(__dirname, '..', 'src'));
  game.time = 100;
  const room = { getEventLog: () => [], find: () => [] };
  for (const { label, bodies } of RAIDERS) {
    const hostiles = bodies.map((body, i) => ({ id: `${i}`, owner: { username: 'rival' }, body: body.map((type) => ({ type, hits: 100 })) }));
    const { melee, shooter } = fighter.assess(room, hostiles, {});
    const { hits, damage, heal } = melee || shooter;
    assert.equal(`${melee ? 'melee' : 'shooter'} ${hits}/${damage}/${heal}`, label);
  }
  assert.deepEqual(RAIDERS.map((r) => r.bodies.length), [2, 1, 2, 1, 1]);
});

test('raiders appear side by side inside an exit that does not lead to a home of ours, or on any free tiles', () => {
  const open = '0'.repeat(2500);
  // The home W0N0 is south of W0N1: the bottom exit is left out.
  for (let turn = 0; turn < 6; turn++) {
    const [a, b] = arrivalTiles(open, 'W0N1', ['W0N0'], 2, turn);
    assert.notEqual(a.y, 48);
    assert.equal(Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)), 1);
  }
  // A closed room with a free pocket: the corner that entrances() falls back to is a wall here.
  const pocket = [...'1'.repeat(2500)];
  pocket[20 * 50 + 10] = pocket[20 * 50 + 11] = pocket[20 * 50 + 12] = '0';
  assert.deepEqual(arrivalTiles(pocket.join(''), 'W0N1', [], 2, 0, new Set(['10,20'])), [{ x: 11, y: 20 }, { x: 12, y: 20 }]);
});

// A world where `harvesting` says in which room our miner harvests at a tick, and `dies` names raiders that are killed.
// `claimed` are further rooms of ours from tick 20 on, `spawnAt` the tick from which those have a spawn.
async function play({ ticks, harvesting, dies = () => [], claimed = [], spawnAt = Infinity, options = {} }) {
  let now = 0;
  let creeps = [];
  const graves = [];
  const users = { rival: null };
  const mine = () => (harvesting(now) ? [{ room: harvesting(now), actionLog: { harvest: {} } }] : []);
  const db = {
    users: { findOne: async () => users.rival, insert: async (u) => (users.rival = u), update: async (q, { $set }) => Object.assign(users.rival, $set) },
    'users.code': { findOne: async () => null, insert: async () => {} },
    'rooms.objects': {
      find: async ({ $and: [{ type }, { user }] }) => (type === 'tombstone' ? graves : type === 'controller' ? [{ room: 'W0N0' }, ...(now >= 20 ? claimed : []).map((room) => ({ room }))] : type === 'spawn' ? [{ room: 'W0N0' }, ...(now >= spawnAt ? claimed : []).map((room) => ({ room }))] : user === 'us' ? mine() : creeps),
      removeWhere: async ({ name }) => (creeps = creeps.filter((c) => c.name !== name)),
    },
  };
  const world = {
    load: async () => ({ db, env: { keys: { MEMORY: 'memory:' }, set: async () => {} } }),
    getTerrain: async () => ({ serialize: () => '0'.repeat(2500) }),
    roomObjects: async () => [],
    addRoomObject: async (room, type, x, y, { name }) => creeps.push({ name, room }),
  };
  const raiders = createRaiders(world, { home: 'W0N0', rooms: ['W0N0', 'W0N1', 'W1N0'], bot: 'us', from: 10, ...options });
  for (now = 1; now <= ticks; now++) {
    for (const name of dies(now)) {
      creeps = creeps.filter((c) => c.name !== name);
      graves.push({ creepName: name, creepTicksToLive: 900 });
    }
    await raiders.tick(now);
    // The room is closed while a raider is in it, and for 5 ticks more.
    raiders.read({ remote: { W0N0: Object.fromEntries(creeps.map((c) => [c.room, { hostile: now }])) } });
  }
  return { raiders, users, creeps };
}

test('one comes into a mined room, the rooms in turn, 1,500 ticks after the last came, and leaves after its life', async () => {
  // Nothing is mined at tick 10: the first waits for tick 50.
  const { raiders, users } = await play({
    ticks: 50 + 2 * INTERVAL,
    harvesting: (t) => (t < 50 ? null : (t % 2 ? 'W0N1' : 'W1N0')),
    dies: (t) => (t === 100 ? ['raider-0-0', 'raider-0-1'] : []),
  });
  assert.deepEqual(raiders.result(), { raiders: 10, raidersCame: 5, raidersKilled: 2, pass: true });
  assert.equal(users.rival.cpu, 20);
  assert.deepEqual(raiders.lines(50 + 2 * INTERVAL), [
    'raider came: tick 50, room W1N0, melee 1200/200/12, killed after 50 ticks, room closed 50 ticks, 0 of them after that',
    `raider came: tick ${50 + INTERVAL}, room W0N1, melee 1400/150/24, removed after ${LIFE} ticks, room closed ${LIFE} ticks, 0 of them after that`,
    `raider came: tick ${50 + 2 * INTERVAL}, room W1N0, melee 1000/170/12, still there after 0 ticks, room closed 1 ticks, 0 of them after that`,
  ]);
});

test('with the room `new` they come 200 ticks after our first harvest in a room claimed in the run, until it has a spawn', async () => {
  const run = (over, options) => play({ ticks: 2000, harvesting: (t) => (t < 100 ? 'W0N1' : 'W1N0'), claimed: ['W1N0'], options: { only: 'new', every: 750, ...options }, ...over });
  const came = ({ raiders }) => raiders.lines(2000).map((line) => line.match(/tick \d+, room \w+/)[0]);
  assert.deepEqual(came(await run()), ['tick 300, room W1N0', 'tick 1050, room W1N0', 'tick 1800, room W1N0']);
  assert.deepEqual(came(await run({ spawnAt: 1000 })), ['tick 300, room W1N0']);
  assert.deepEqual(came(await run({}, { every: 'once' })), ['tick 300, room W1N0']);
  assert.deepEqual(came(await run({ claimed: [] })), []); // a neighbor we only mine
});

test('a run in which nobody came does not pass', async () => {
  const { raiders } = await play({ ticks: 100, harvesting: () => null });
  assert.deepEqual(raiders.result(), { raiders: 10, raidersCame: 0, raidersKilled: 0, pass: false });
});

// The raiders' code against hand-made creeps: `creeps` are the Rival's, `ours` stand in the same room.
function step(creeps, ours) {
  const log = [];
  const pos = (x, y) => ({
    x, y,
    getRangeTo: (t) => Math.max(Math.abs((t.pos || t).x - x), Math.abs((t.pos || t).y - y)),
    inRangeTo(t, range) { return this.getRangeTo(t) <= range; },
    isNearTo(t) { return this.getRangeTo(t) <= 1; },
    findInRange(type, range) { return (type === constants.FIND_MY_CREEPS ? mine : theirs).filter((c) => this.getRangeTo(c) <= range); },
    getDirectionTo: (t) => [(t.pos || t).x - x, (t.pos || t).y - y].join(),
    isEqualTo: (t) => t.x === x && t.y === y,
  });
  const room = { name: 'W0N1', getTerrain: () => ({ get: () => 0 }), find: () => theirs };
  const make = ({ name, x, y, body, hits, fatigue = 0, owner = 'Rival' }) => ({
    name, room, fatigue, pos: pos(x, y), owner: { username: owner },
    hits: hits ?? body.length * 100, hitsMax: body.length * 100,
    getActiveBodyparts: (type) => body.filter((p) => p === type).length,
    attack: () => { log.push(`${name} attack`); return constants.OK; },
    rangedAttack: () => log.push(`${name} rangedAttack`),
    rangedMassAttack: () => log.push(`${name} rangedMassAttack`),
    heal: (t) => log.push(`${name} heal ${t.name}`),
    move: (direction) => log.push(`${name} move ${direction}`),
    moveTo: (t) => log.push(`${name} moveTo ${t.name || `${t.x},${t.y}`}`),
  });
  const mine = creeps.map(make);
  const theirs = ours.map((c) => make({ owner: 'colony', ...c }));
  const module = { exports: {} };
  const RoomPosition = function (x, y) { return pos(x, y); };
  const game = { creeps: Object.fromEntries(mine.map((c) => [c.name, c])) };
  new Function('module', 'Game', 'RoomPosition', ...Object.keys(constants), RAIDER_CODE)(module, game, RoomPosition, ...Object.values(constants));
  module.exports.loop();
  return log;
}

const [melee, shooter] = RAIDERS[0].bodies;
const brawler = RAIDERS[1].bodies[0];
const worker = ['work', 'carry', 'move'];

test('a melee raider heals only in a tick in which it did not hit, a shooter does both', () => {
  const hurt = { x: 10, y: 10, hits: 500 };
  const near = step([{ name: 'raider-1-0', body: brawler, ...hurt }], [{ name: 'w', body: worker, x: 11, y: 10 }]);
  assert.deepEqual(near, ['raider-1-0 attack']);
  const far = step([{ name: 'raider-1-0', body: brawler, ...hurt }], [{ name: 'w', body: worker, x: 20, y: 10 }]);
  assert.deepEqual(far, ['raider-1-0 heal raider-1-0', 'raider-1-0 moveTo w']);
  const shot = step([{ name: 'raider-4-0', body: RAIDERS[4].bodies[0], ...hurt }], [{ name: 'w', body: worker, x: 12, y: 10 }]);
  assert.deepEqual(shot, ['raider-4-0 rangedAttack', 'raider-4-0 heal raider-4-0']);
});

test('a pair moves together, and not while one of them is fatigued', () => {
  const pair = (fatigue) => [{ name: 'raider-0-0', body: melee, x: 10, y: 10 }, { name: 'raider-0-1', body: shooter, x: 9, y: 10, fatigue }];
  const ours = [{ name: 'w', body: worker, x: 30, y: 10 }];
  assert.deepEqual(step(pair(2), ours), []);
  assert.deepEqual(step(pair(0), ours), ['raider-0-0 moveTo w', 'raider-0-1 move 1,0']);
});

test('a raider that runs from a stronger creep does not step onto an edge tile', () => {
  const fighter = [...new Array(20).fill('attack'), ...new Array(10).fill('heal'), 'ranged_attack'];
  const log = step([{ name: 'raider-1-0', body: brawler, x: 1, y: 25, hits: 700 }], [{ name: 'f', body: fighter, x: 4, y: 25 }]);
  const moved = log.find((l) => l.includes(' move '));
  assert.ok(!moved || !moved.endsWith(' -1,0') && !moved.includes(' move -1,'), moved);
});
