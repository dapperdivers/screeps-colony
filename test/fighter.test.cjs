const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

// Screeps modules load each other by bare name.
process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();
Object.assign(globalThis, {
  MOVE: 'move', ATTACK: 'attack', RANGED_ATTACK: 'ranged_attack', HEAL: 'heal', TOUGH: 'tough', ATTACK_POWER: 30,
  RANGED_ATTACK_POWER: 10, HEAL_POWER: 12, MAX_CREEP_SIZE: 50, FIND_HOSTILE_CREEPS: 'hostiles',
  CREEP_LIFE_TIME: 1500, FIND_MY_CREEPS: 'creeps', FIND_TOMBSTONES: 'tombstones',
  RoomPosition: class {
    constructor(x, y, roomName) { Object.assign(this, { x, y, roomName }); }
  },
});
const fighter = require('fighter');
globalThis.Game = { time: 1000 };

// A creep of another player, or of the game, with these parts, all working.
const enemy = (id, username, ...parts) => ({
  id,
  owner: { username },
  body: parts.map((type) => ({ type, hits: 100 })),
  getActiveBodyparts: (part) => parts.filter((p) => p === part).length,
});
const raider = (...parts) => enemy('raider', 'other', ...(parts.length ? parts : ['ranged_attack', 'heal', 'move', 'move']));

// The record of a room that a player's shooter holds, as remote.js keeps it.
const held = (id = 'raider') => ({ hostile: 1000, hurtBy: { [id]: 2500 }, threat: { id, hurt: true, shooter: { hits: 400, damage: 10, heal: 12 } } });

// Runs a fighter with RANGED_ATTACK once, `range` tiles from whatever is in its room. Returns what it did.
function act({ hostiles = [], rooms = { EAST: held() }, memory = {}, range = 3 } = {}) {
  const did = [];
  const creep = {
    memory: { role: 'fighter', home: 'HOME', room: 'EAST', ...memory },
    body: [{ type: 'ranged_attack', hits: 100 }],
    getActiveBodyparts: (type) => Number(type === 'ranged_attack'),
    room: { name: 'EAST', find: (_, { filter }) => hostiles.filter(filter) },
    pos: { findClosestByRange: (_, { filter }) => hostiles.filter(filter)[0] || null, inRangeTo: (_, n) => range <= n },
    rangedAttack: (c) => did.push(`shoot ${c.id}`),
    moveTo: (to, opts) => did.push(to.id ? `follow ${to.id} to ${opts.range}` : `to ${to.roomName}`),
  };
  fighter.act(creep, rooms);
  return did;
}

test('a player\'s shooter that steps back to 3 tiles is followed until the fighter is next to it', () => {
  assert.deepEqual(act({ hostiles: [raider()] }), ['shoot raider', 'follow raider to 1']);
  assert.deepEqual(act({ hostiles: [raider()], range: 1 }), ['shoot raider']);
});

test('an invader at 3 tiles is not followed, and neither is an enemy with ATTACK', () => {
  assert.deepEqual(act({ hostiles: [enemy('raider', 'Invader', 'ranged_attack', 'move')] }), ['shoot raider']);
  assert.deepEqual(act({ hostiles: [raider('attack', 'move')] }), ['shoot raider']);
});

test('a fighter stays with a disarmed enemy in sight while another room has a threat, and goes there once it is dead', () => {
  const rooms = { EAST: {}, WEST: held('other') };
  const disarmed = raider('heal', 'move');
  assert.deepEqual(act({ rooms, hostiles: [disarmed], memory: { enemy: 'raider' } }), ['shoot raider', 'follow raider to 1']);
  assert.deepEqual(act({ rooms, memory: { enemy: 'raider' } }), ['to WEST']);
});

test('the body against a player\'s shooter at 550, 600 and 800 capacity', () => {
  const small = (moves, shots) => [...new Array(moves - 1).fill('move'), ...new Array(shots).fill('ranged_attack'), 'move'];
  assert.deepEqual(fighter.wanted(held(), 550), small(2, 3));
  assert.deepEqual(fighter.wanted(held(), 600), small(3, 3));
  assert.deepEqual(fighter.wanted(held(), 800), small(3, 3));
  // One that the small shooter would lose to takes the tough one, which 800 pays for.
  const strong = { threat: { id: 'strong', hurt: true, shooter: { hits: 600, damage: 30, heal: 12 } } };
  assert.equal(fighter.wanted(strong, 550), null);
  assert.equal(fighter.wanted(strong, 800).filter((p) => p === 'tough').length, 10);
});

// The raiders of the duel's reports, as the colony writes them down. Two of them come as pairs.
const melee = (hits, damage, heal) => ({ hits, damage, heal });
const shooter = { hits: 600, damage: 20, heal: 12 };
const against = (threat, capacity) => fighter.wanted({ threat: { hurt: true, ...threat } }, capacity);
const pairs = (n) => [...new Array(n - 1).fill('move'), ...new Array(n).fill('attack'), 'move'];

test('the raiders that come in pairs take a fighter from 800, as nothing beats their shooter below that', () => {
  for (const raider of [melee(1200, 200, 12), melee(1000, 170, 12)]) {
    assert.deepEqual(against({ melee: raider, shooter }, 800), pairs(6));
    assert.equal(against({ melee: raider, shooter }, 650), null);
  }
});

test('the brawlers take six pairs at 800, and nothing beats the biggest one', () => {
  assert.deepEqual(against({ melee: melee(1400, 150, 24) }, 800), pairs(6));
  assert.deepEqual(against({ melee: melee(1200, 120, 24) }, 800), pairs(6));
  for (const capacity of [550, 800]) assert.equal(against({ melee: melee(2000, 330, 24), shooter: { hits: 1000, damage: 30, heal: 24 } }, capacity), null);
});

test('five pairs are not ordered against a raider they lose to by a little', () => {
  assert.equal(against({ melee: melee(1000, 170, 12) }, 650), null);
});

test('an invader without a boost gets the body it got before the lower margin', () => {
  const invader = melee(1000, 40, 0);
  assert.equal(against({ melee: invader }, 300), null);
  assert.deepEqual([550, 650, 800].map((c) => against({ melee: invader }, c)), [pairs(4), pairs(5), pairs(6)]);
});

test('where the full margin has a body, it is the one ordered', () => {
  // Six pairs would do with the lower margin, but eight have the full one.
  assert.deepEqual(against({ melee: melee(1200, 200, 12) }, 1040), pairs(8));
  assert.deepEqual(against({ melee: melee(1200, 200, 12) }, 910), pairs(6));
});

test('a melee fighter stays within the capacity and the most parts a creep has, with a MOVE at the back', () => {
  for (const raider of [melee(1200, 200, 12), melee(1400, 150, 24), melee(2000, 330, 24), melee(5000, 300, 24)]) {
    for (const capacity of [300, 550, 800, 1300, 2300, 12900]) {
      const body = against({ melee: raider }, capacity);
      if (!body) continue;
      assert.ok(body.length <= 50 && body.reduce((n, part) => n + (part === 'attack' ? 80 : 50), 0) <= capacity);
      assert.equal(body[body.length - 1], 'move');
    }
  }
});

const four = [...new Array(3).fill('move'), ...new Array(4).fill('ranged_attack'), 'move'];
const tough = (body) => body.filter((part) => part === 'tough').length;

test('the small shooter of a pair takes four RANGED_ATTACK that walk a tile per tick, and an invader of 1000/30 keeps the tough one', () => {
  assert.deepEqual(against({ shooter: { ...shooter, player: true } }, 800), four);
  assert.deepEqual(against({ shooter }, 800), four);
  assert.equal(tough(against({ shooter: { hits: 1000, damage: 30, heal: 0 } }, 800)), 10);
});

test("one SHOOTER goes against a player's shooter of 1000/30/24, not against an invader or a clearly stronger one", () => {
  const strong = { hits: 1000, damage: 30, heal: 24 };
  assert.equal(tough(against({ shooter: { ...strong, player: true } }, 800)), 10);
  assert.equal(against({ shooter: strong }, 800), null);
  for (const damage of [32, 60]) assert.equal(against({ shooter: { ...strong, damage, player: true } }, 800), null);
});

test('six pairs are not ordered at about 0.7 of the margin', () => {
  // 12 parts last 6.3 ticks against 190 damage, and need 9.0 to kill 1,400 hits that heal 24.
  assert.equal(against({ melee: melee(1400, 190, 24) }, 800), null);
});
