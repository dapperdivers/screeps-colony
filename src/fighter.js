// One creep that clears a lone armed creep out of a neighbor room we mine. Invaders never leave a room by themselves, so
// without it the room stays closed for the rest of their life. remote.js orders it and calls it.
// It has ATTACK, because with the same energy RANGED_ATTACK loses to a boosted invader. It can't catch one that only
// shoots, since those keep their distance. The server always makes the first invader of a raid a melee one.
const { armed } = require('defense');

const INVADER = 'Invader'; // the game's own creeps. A player's creep is only fought after it has hurt one of ours.
const PAIR = 130; // energy for one ATTACK and the MOVE that carries it
const MAX_PAIRS = 6; // 780 energy: what the ten extensions of level 3 can pay for
const MARGIN = 1.5; // how many times longer than its enemy a fighter must last
const MAX_FIGHTERS = 2; // fighters in a row that did not clear the room before it is left to the scouts

// What one creep does to another per tick in melee range, with the parts that still work.
/** @param {Creep} creep */
function damage(creep) {
  let total = 0;
  for (const { type, hits, boost } of creep.body) {
    if (hits === 0) continue;
    if (type === ATTACK) total += ATTACK_POWER * (boost ? BOOSTS[ATTACK][boost].attack : 1);
    if (type === RANGED_ATTACK) total += RANGED_ATTACK_POWER * (boost ? BOOSTS[RANGED_ATTACK][boost].rangedAttack : 1);
  }
  return total;
}

// Hits it takes to kill a creep. Boosted TOUGH parts take less damage each.
/** @param {Creep} creep */
function toughness(creep) {
  return creep.body.reduce((n, { type, hits, boost }) => {
    return n + hits / (type === TOUGH && boost ? BOOSTS[TOUGH][boost].damage : 1);
  }, 0);
}

// The only armed creep in a room, as Memory keeps it after our creeps have fled, or null when nothing should fight it.
/**
 * @param {Room} room
 * @param {Creep[]} hostiles
 * @param {{ id: string, hurt: boolean } | null} before what was written down the last time
 */
function assess(room, hostiles, before) {
  const fighting = hostiles.filter(armed);
  if (fighting.length !== 1 || hostiles.some((h) => h.getActiveBodyparts(HEAL) > 0)) return null;
  const [enemy] = fighting;
  // One that has lost its ATTACK in a fight is finished off.
  if (enemy.getActiveBodyparts(ATTACK) === 0 && !(before && before.id === enemy.id)) return null;
  const hurt =
    enemy.owner.username === INVADER || Boolean(before && before.id === enemy.id && before.hurt) || hasHurt(room, enemy);
  return { id: enemy.id, hits: Math.ceil(toughness(enemy)), damage: damage(enemy), hurt };
}

// Whether this creep hit one of ours in the last tick. A dead one has left a tombstone.
/**
 * @param {Room} room
 * @param {Creep} enemy
 */
function hasHurt(room, enemy) {
  const targets = room
    .getEventLog()
    .flatMap((e) => (e.event === EVENT_ATTACK && e.objectId === enemy.id ? [e.data.targetId] : []));
  if (targets.length === 0) return false;
  const ours = [
    ...room.find(FIND_MY_CREEPS),
    ...room.find(FIND_TOMBSTONES).flatMap((t) => (t.creep.my ? [t.creep] : [])),
  ];
  return ours.some(({ id }) => targets.includes(id));
}

// The body for this enemy, or null if no body we can pay for clearly wins.
/**
 * @param {{ hits: number, damage: number }} threat
 * @param {number} capacity
 * @returns {BodyPartConstant[] | null}
 */
function bodyAgainst({ hits, damage: taken }, capacity) {
  const pairs = Math.min(Math.floor(capacity / PAIR), MAX_PAIRS);
  if (pairs === 0) return null;
  const ticksToWin = hits / (pairs * ATTACK_POWER);
  const ticksToLose = (2 * pairs * 100) / taken;
  if (ticksToLose < MARGIN * ticksToWin) return null;
  // The parts in front break first. The last MOVE keeps it walking.
  return [...new Array(pairs - 1).fill(MOVE), ...new Array(pairs).fill(ATTACK), MOVE];
}

// The body to order for a closed room, or null.
/**
 * @param {any} record
 * @param {number} capacity
 */
function wanted({ threat, fighters = 0 }, capacity) {
  if (!threat || !threat.hurt || fighters >= MAX_FIGHTERS) return null;
  return bodyAgainst(threat, capacity);
}

// Goes to its room and attacks the armed creep there. With none left it stays as a guard, until another room needs it.
// From an enemy it must not fight it goes home.
/**
 * @param {Creep} creep
 * @param {Record<string, any>} rooms Memory.remote of its home
 */
function act(creep, rooms) {
  const { memory } = creep;
  const worth = ({ hostile, threat }) => Boolean(hostile && threat && threat.hurt);
  if (!rooms[memory.room].hostile) memory.room = Object.keys(rooms).find((name) => worth(rooms[name])) || memory.room;
  const record = rooms[memory.room];
  const flees = record.hostile && !worth(record);
  const room = flees ? memory.home : memory.room;
  if (creep.room.name !== room || flees) return void creep.moveTo(new RoomPosition(25, 25, room), { range: 20, reusePath: 20 });
  // It also finishes one that has just lost its last weapon.
  const [last] = creep.room.find(FIND_HOSTILE_CREEPS, { filter: (c) => c.id === memory.enemy });
  const enemy = last || creep.pos.findClosestByRange(FIND_HOSTILE_CREEPS, { filter: armed });
  if (!enemy) return void creep.moveTo(new RoomPosition(25, 25, room), { range: 20, reusePath: 20, maxRooms: 1 });
  memory.enemy = enemy.id;
  creep.attack(enemy);
  // Also when it is beside the enemy, so that one that walks away doesn't escape.
  creep.moveTo(enemy, { reusePath: 0, maxRooms: 1 });
}

module.exports = { act, assess, bodyAgainst, wanted };
