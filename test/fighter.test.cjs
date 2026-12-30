const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

// Screeps modules load each other by bare name.
process.env.NODE_PATH = path.join(__dirname, '..', 'src');
require('node:module').Module._initPaths();
Object.assign(globalThis, {
  MOVE: 'move', ATTACK: 'attack', RANGED_ATTACK: 'ranged_attack', HEAL: 'heal', TOUGH: 'tough', ATTACK_POWER: 30,
  RANGED_ATTACK_POWER: 10, HEAL_POWER: 12, MAX_CREEP_SIZE: 50, FIND_HOSTILE_CREEPS: 'hostiles',
  RoomPosition: class {
    constructor(x, y, roomName) { Object.assign(this, { x, y, roomName }); }
  },
});
const fighter = require('fighter');

// A creep of another player, or of the game, with these parts, all working.
const enemy = (id, username, ...parts) => ({
  id,
  owner: { username },
  body: parts.map((type) => ({ type, hits: 100 })),
  getActiveBodyparts: (part) => parts.filter((p) => p === part).length,
});
const raider = (...parts) => enemy('raider', 'other', ...(parts.length ? parts : ['ranged_attack', 'heal', 'move', 'move']));

// The record of a room that a player's shooter holds, as remote.js keeps it.
const held = (id = 'raider') => ({ hostile: 1000, threat: { id, hurt: true, shooter: { hits: 400, damage: 10, heal: 12 } } });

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

test('against a player\'s raider that hurt us the shooter grows with the capacity, and only where the small ones lose', () => {
  const record = (shots, heals, over = {}) => ({
    threat: { id: 'e', hurt: true, shooter: { hits: 200 * (shots + heals), damage: 10 * shots, heal: 12 * heals } }, hurtBy: { e: 9999 }, ...over,
  });
  const count = (parts, type) => parts.filter((p) => p === type).length;
  const cheapest = (shots, heals) => {
    for (let capacity = 800; capacity <= 2300; capacity += 50) if (fighter.wanted(record(shots, heals), capacity)) return capacity;
    return null;
  };
  assert.deepEqual([cheapest(2, 2), cheapest(2, 3), cheapest(3, 3), cheapest(4, 3)], [1000, 1300, 1500, 1800]);
  const parts = fighter.wanted(record(4, 3), 2300);
  assert.deepEqual([count(parts, 'ranged_attack'), count(parts, 'heal'), count(parts, 'move'), parts[0], parts.at(-1)], [6, 2, 8, 'move', 'move']);
  // The small ones stay where they win, and others never get the bigger one.
  assert.deepEqual(fighter.wanted(record(1, 1), 2300), fighter.wanted(record(1, 1), 800));
  assert.equal(fighter.wanted(record(4, 3, { hurtBy: undefined }), 2300), null);
  assert.equal(fighter.wanted(record(4, 3, { hurtBy: { other: 9999 } }), 2300), null);
});

test('a hurt fighter heals itself while it shoots, and on the way', () => {
  const run = (over) => {
    const did = [];
    const creep = {
      memory: { home: 'HOME', room: 'EAST' }, hits: 100, hitsMax: 400, body: [{ type: 'ranged_attack', hits: 100 }, { type: 'heal', hits: 100 }],
      getActiveBodyparts: () => 1, room: { name: 'EAST', find: () => [] },
      pos: { findClosestByRange: (_, { filter }) => [raider()].filter(filter)[0] || null, inRangeTo: () => true },
      heal: () => did.push('heal'), rangedAttack: () => did.push('shoot'), moveTo: () => did.push('move'), ...over,
    };
    fighter.act(creep, { EAST: held() });
    return did;
  };
  assert.deepEqual(run(), ['heal', 'shoot']);
  assert.deepEqual(run({ room: { name: 'HOME', find: () => [] } }), ['heal', 'move']);
  assert.deepEqual(run({ hits: 400 }), ['shoot']);
});
