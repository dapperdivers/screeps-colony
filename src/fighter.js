// Clears invaders out of a neighbor room we mine. They never leave a room by themselves, so without it the room stays
// closed for the rest of their life. remote.js orders it and calls it.
// One with ATTACK comes first and kills the melee invader: with the same energy RANGED_ATTACK loses to a boosted one. An
// invader that only shoots runs from everything closer than 3 tiles, so nobody catches it. But it stands still at 3, where
// one with RANGED_ATTACK beats it. So a pair takes one of each, one after the other.
const { armed } = require('defense');

const INVADER = 'Invader'; // the game's own creeps. A player's creep is only fought after it has hurt one of ours.
const PAIR = 130; // energy for one ATTACK and the MOVE that carries it
const PAIRS = 6; // of these in a fighter: what the ten extensions of level 3 can pay for. More only when that would lose.
// Against one that shoots. It is slow, but the enemy comes to it, and TOUGH is the cheapest way to outlast 30 damage per
// tick. Four RANGED_ATTACK with four MOVE cost the same and have fewer hits, so they lose to the stronger ones.
/** @type {BodyPartConstant[]} */
const SHOOTER = [...new Array(10).fill(TOUGH), MOVE, MOVE, MOVE, MOVE, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, MOVE];
const SHOOTER_COST = 800;
// A pair of the game's small invaders is fought by one enemy at a time, and what the first fighter does to it stays, as the
// shooter doesn't heal. So these are bodies that 750 can pay, and they need less of a margin (#373).
const PAIR_ATTACKS = [6, 5]; // ATTACK parts against its melee one, with 5 MOVE: 730 energy, else 650
const PAIR_SHOOTER = SHOOTER.slice(5); // 750
const PAIR_SHOOTER_COST = 750;
// Below 0.6, what PAIR_SHOOTER has against a boosted shooter, and above 0.35, where PAIR_MELEE_SMALL loses to a boosted
// pair with a boosted healer.
const PAIR_MARGIN = 0.55;
const SMALL_INVADER = 10; // parts of one of the game's small invaders. Big ones are treated as they come.
const MAX_PAIR_FIGHTERS = 3; // against one pair: one for the melee one and two for the shooter
// RANGED_ATTACK at most in a small shooter. It walks a tile per tick, so it stays with a shooter that steps back, which
// SHOOTER, at half that pace, follows until it dies. Four with their MOVE cost as much as SHOOTER (#262).
const SMALL_PAIRS = 4;
const MARGIN = 1.5; // how many times longer than its enemies a fighter must last
// The same for PAIRS pairs or more against a melee enemy, where nothing has MARGIN: wins() counts the enemy's damage to
// the end, but its parts break too. Not below PAIRS: five pairs get 0.81 against a raider of 1000/170/12, and lose.
const PAIRS_MARGIN = 0.8;
// The same for SHOOTER against a player's creep that only shoots: its RANGED_ATTACK is in front and breaks first, so one
// SHOOTER beats 1000/30/24, whose margin is 0.36 (#262). Not against an invader.
const SHOOTER_MARGIN = 0.35;
const MAX_FIGHTERS = 2; // fighters in a row that did not get rid of an enemy before the room is left to the scouts
const MAX_ENEMIES = 2; // armed creeps in a room it goes to
const SHOOTING_RANGE = 3;

// Whether a player's creep that hurt us has only broken its weapon for now: its HEAL still works, so it mends itself and
// is back a few ticks later.
/**
 * @param {Creep} creep
 * @param {any} record the room's
 */
function mending(creep, record) {
  return (
    record.hurtBy?.[creep.id] > Game.time &&
    !armed(creep) &&
    creep.body.some((p) => p.type === HEAL && p.hits > 0) &&
    creep.body.some((p) => p.type === ATTACK || p.type === RANGED_ATTACK)
  );
}

// Whether a creep keeps a room closed and is fought.
/**
 * @param {Creep} creep
 * @param {any} record the room's
 */
const threatens = (creep, record) => armed(creep) || mending(creep, record);

// Whether a creep may be attacked: the game's own, or one of a player that has hurt one of ours. We never hit first.
/**
 * @param {Creep} creep
 * @param {any} record the room's
 */
const foe = (creep, record) => creep.owner.username === INVADER || record.hurtBy?.[creep.id] > Game.time;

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

// Hits all these creeps together can heal per tick, side by side.
/** @param {Creep[]} creeps */
function healing(creeps) {
  const heals = creeps.flatMap((c) => c.body.filter((p) => p.type === HEAL && p.hits > 0));
  return heals.reduce((n, { boost }) => n + HEAL_POWER * (boost ? BOOSTS[HEAL][boost].heal : 1), 0);
}

// The players' creeps that have hurt one of ours, id to the tick until which that counts: as long as one can live after its
// last hit. Kept in the room's record, so it stays when the creep steps out or another joins it, while `threat` doesn't.
/**
 * @param {Room} room
 * @param {Creep[]} fighting
 * @param {any} record
 */
function remember(room, fighting, record) {
  const kept = Object.fromEntries(Object.entries(record.hurtBy || {}).filter(([, until]) => until > Game.time));
  for (const c of fighting) if (c.owner.username !== INVADER && hasHurt(room, c)) kept[c.id] = Game.time + CREEP_LIFE_TIME;
  if (Object.keys(kept).length) record.hurtBy = kept;
  else delete record.hurtBy;
  return kept;
}

// The enemies in a room, as Memory keeps them after our creeps have fled, or null when nothing should fight them:
// the melee one, the one that only shoots, or both. `hits` and `heal` are the one to kill, `damage` is what all do.
/**
 * @param {Room} room
 * @param {Creep[]} hostiles
 * @param {any} record the room's: `threat` is what was written down the last time
 */
function assess(room, hostiles, record) {
  const before = record.threat;
  // A mending one counts with its whole body, as it will be once healed: with the broken parts left out it would do no
  // damage, and the smallest fighter would do.
  const whole = hostiles.map((c) =>
    mending(c, record)
      ? /** @type {Creep} */ ({ id: c.id, owner: c.owner, ticksToLive: c.ticksToLive, body: c.body.map((p) => ({ ...p, hits: 100 })) })
      : c,
  );
  const works = (c, type) => c.body.some((p) => p.type === type && p.hits > 0);
  const fighting = whole.filter((c) => works(c, ATTACK) || works(c, RANGED_ATTACK));
  const kept = remember(room, fighting, record);
  if (fighting.length > MAX_ENEMIES) return null;
  const known = (c) => Boolean(before && before.id === c.id);
  // One that has lost its ATTACK in a fight is finished off.
  const melee = fighting.filter((c) => works(c, ATTACK) || (known(c) && before.melee));
  if (melee.length > 1) return null;
  const [shooter] = fighting.filter((c) => !melee.includes(c));
  const [first] = [...melee, shooter];
  // Every one of them must be the game's own or have hurt us.
  const hurt = fighting.every((c) => c.owner.username === INVADER || c.id in kept);
  const all = fighting.reduce((n, c) => n + damage(c), 0);
  const heal = healing(whole);
  // Two of the game's small invaders: a melee one with a shooter or a healer. The shooter left of such a pair looks like
  // a lone one, so the mark is carried over from the record.
  const has = (c, type) => c.body.some((p) => p.type === type);
  const crew = whole.filter((c) => has(c, ATTACK) || has(c, RANGED_ATTACK) || has(c, HEAL));
  const pair =
    (crew.length === 2 && crew.filter((c) => has(c, ATTACK)).length === 1 && crew.every((c) => c.owner.username === INVADER && c.body.length <= SMALL_INVADER)) ||
    Boolean(!melee[0] && shooter && before?.shooter?.pair && before.shooter.id === shooter.id);
  return {
    id: first.id,
    hurt,
    ...(melee[0] && { melee: { hits: Math.ceil(toughness(melee[0])), damage: pair ? damage(melee[0]) : all, heal, ...(pair && { pair }) } }),
    ...(shooter && {
      shooter: {
        hits: Math.ceil(toughness(shooter)),
        damage: damage(shooter),
        heal,
        ...(shooter.owner.username !== INVADER && { player: true }),
        ...(pair && { pair, id: shooter.id }),
      },
    }),
  };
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

// Whether a fighter clearly wins against one enemy.
/**
 * @param {{ hits: number, damage: number, heal: number }} enemy
 * @param {number} power what the fighter does per tick
 * @param {number} size its body parts
 * @param {number} [margin]
 */
function wins(enemy, power, size, margin = MARGIN) {
  const net = power - enemy.heal;
  return net > 0 && (size * 100) / enemy.damage >= (margin * enemy.hits) / net;
}

// The body against a melee enemy, or null if none we can pay for clearly wins.
/**
 * @param {{ hits: number, damage: number, heal: number, pair?: boolean }} enemy
 * @param {number} capacity
 * @returns {BodyPartConstant[] | null}
 */
function meleeBody(enemy, capacity) {
  if (enemy.pair) {
    const attacks = PAIR_ATTACKS.find((n) => n * 80 + 5 * 50 <= capacity && wins(enemy, n * ATTACK_POWER, n + 5, PAIR_MARGIN));
    if (attacks) return [...new Array(4).fill(MOVE), ...new Array(attacks).fill(ATTACK), MOVE];
  }
  const most = Math.min(Math.floor(capacity / PAIR), MAX_CREEP_SIZE / 2);
  for (const margin of [MARGIN, PAIRS_MARGIN]) {
    for (let pairs = Math.min(most, PAIRS); pairs > 0 && pairs <= most; pairs++) {
      if (margin < MARGIN && pairs < PAIRS) continue;
      // The parts in front break first. The last MOVE keeps it walking.
      if (wins(enemy, pairs * ATTACK_POWER, 2 * pairs, margin)) return [...new Array(pairs - 1).fill(MOVE), ...new Array(pairs).fill(ATTACK), MOVE];
    }
  }
  return null;
}

// The same against one that only shoots.
/**
 * @param {{ hits: number, damage: number, heal: number, player?: boolean, pair?: boolean }} enemy
 * @param {number} capacity
 * @returns {BodyPartConstant[] | null}
 */
function shooterBody(enemy, capacity) {
  for (let pairs = 1; pairs <= SMALL_PAIRS; pairs++) {
    // One MOVE less when only that fits: it walks a plain tile in 2 ticks instead of 1.
    const moves = pairs * 200 <= capacity ? pairs : pairs - 1;
    if (moves > 0 && pairs * 150 + moves * 50 <= capacity && wins(enemy, pairs * RANGED_ATTACK_POWER, pairs + moves)) {
      return [...new Array(moves - 1).fill(MOVE), ...new Array(pairs).fill(RANGED_ATTACK), MOVE];
    }
  }
  const power = SHOOTER.filter((part) => part === RANGED_ATTACK).length * RANGED_ATTACK_POWER;
  if (enemy.pair && capacity >= PAIR_SHOOTER_COST && wins(enemy, power, PAIR_SHOOTER.length, PAIR_MARGIN)) return PAIR_SHOOTER;
  const margin = enemy.player ? SHOOTER_MARGIN : MARGIN;
  return capacity >= SHOOTER_COST && wins(enemy, power, SHOOTER.length, margin) ? SHOOTER : null;
}

// The body to order next for a closed room, or null. Half a victory opens no room, so it must win against all of them.
/**
 * @param {any} record
 * @param {number} capacity
 */
function wanted({ threat, fighters = 0 }, capacity) {
  const most = threat?.melee?.pair || threat?.shooter?.pair ? MAX_PAIR_FIGHTERS : MAX_FIGHTERS;
  if (!threat || !threat.hurt || fighters >= most) return null;
  const bodies = [];
  if (threat.melee) bodies.push(meleeBody(threat.melee, capacity));
  if (threat.shooter) bodies.push(shooterBody(threat.shooter, capacity));
  return bodies.every(Boolean) ? bodies[0] : null;
}

// What a young home with 550 builds against a small melee invader that wanted() has no body for: also a boosted one or
// one of a pair. Four pairs lose to a boosted one in every fight played. The shooter of a pair is left to safe mode (#400).
/**
 * @param {any} threat
 * @param {number} capacity
 * @returns {BodyPartConstant[] | null}
 */
function guardBody(threat, capacity) {
  const { hurt, melee } = threat || {};
  if (!hurt || !melee || melee.hits > 1100 || melee.damage > 80 || capacity < 550) return null;
  return [...new Array(5).fill(TOUGH), MOVE, ...new Array(5).fill(ATTACK), MOVE];
}

const weaponAgainst = (threat) => (threat.melee ? ATTACK : RANGED_ATTACK);

// Whether this fighter can do something about the enemies on record. One that has lost its weapons can't: it goes home,
// where the tower heals it.
/**
 * @param {Creep} creep
 * @param {any} threat
 */
const suits = (creep, threat) => creep.body.some((p) => p.type === weaponAgainst(threat) && p.hits > 0);

// Whether a fighter on its way or alive makes another one with `body` needless. A player's shooter steps back, and a
// SHOOTER left from another fight is too slow to stay with it, so it doesn't stand in for the small one (#262).
/**
 * @param {Creep} creep
 * @param {any} record the room's
 * @param {BodyPartConstant[]} body the one wanted() gives
 */
function standsIn(creep, { threat }, body) {
  const fast = threat.shooter?.player && !threat.melee && !body.includes(TOUGH);
  return suits(creep, threat) && !(fast && creep.body.some((p) => p.type === TOUGH));
}

// Goes to its room and attacks the enemy there that it is made for. With none left it stays as a guard, until another
// room needs it. From an enemy it must not fight it goes home.
/**
 * @param {Creep} creep
 * @param {Record<string, any>} rooms Memory.remote of its home
 */
function act(creep, rooms) {
  const { memory } = creep;
  // Not behind a neighbor with hostiles in it: that one comes first.
  const worth = ({ hostile, threat, via }) =>
    Boolean(hostile && threat && threat.hurt && suits(creep, threat) && !rooms[via]?.hostile);
  // Its enemy is still here, but has lost its weapon for now, so the room counts as clear: finish it, don't go elsewhere.
  const busy = creep.room.name === memory.room && creep.room.find(FIND_HOSTILE_CREEPS, { filter: (c) => c.id === memory.enemy }).length > 0;
  if (!busy && !worth(rooms[memory.room])) memory.room = Object.keys(rooms).find((name) => worth(rooms[name])) || memory.room;
  const record = rooms[memory.room];
  const flees = record.hostile && !worth(record);
  const room = flees ? memory.home : memory.room;
  // As a scout does: from home to a room behind a neighbor by way of that one.
  const next = record.ring ? record.ring[record.ring.indexOf(creep.room.name) + 1] : creep.room.name === memory.home && record.via;
  const goal = (!flees && next) || room;
  if (creep.room.name !== room || flees) return void creep.moveTo(new RoomPosition(25, 25, goal), { range: 20, reusePath: 20 });
  fight(creep, record);
}

// Attacks the enemy in the creep's room that it is made for.
/**
 * @param {Creep} creep
 * @param {any} record the room's
 */
function fight(creep, record) {
  const { memory, room } = creep;
  // It also finishes one that has just lost its last weapon.
  const [last] = creep.room.find(FIND_HOSTILE_CREEPS, { filter: (c) => c.id === memory.enemy });
  const melee = (c) => c.getActiveBodyparts(ATTACK) > 0;
  // An open room may hold a player's creep that has hurt nobody: the guard leaves it alone.
  const enemy =
    last ||
    creep.pos.findClosestByRange(FIND_HOSTILE_CREEPS, { filter: (c) => foe(c, record) && melee(c) }) ||
    creep.pos.findClosestByRange(FIND_HOSTILE_CREEPS, { filter: (c) => foe(c, record) && threatens(c, record) });
  if (!enemy) return void creep.moveTo(new RoomPosition(25, 25, room.name), { range: 20, reusePath: 20, maxRooms: 1 });
  memory.enemy = enemy.id;
  if (creep.getActiveBodyparts(RANGED_ATTACK) > 0) {
    creep.rangedAttack(enemy);
    // An invader runs from everything closer than 3 tiles. A player's shooter steps back to heal, so stay on its heels.
    const range = enemy.owner?.username === INVADER || melee(enemy) ? SHOOTING_RANGE : 1;
    if (!creep.pos.inRangeTo(enemy, range)) creep.moveTo(enemy, { range, reusePath: 0, maxRooms: 1 });
    return;
  }
  creep.attack(enemy);
  // Also when it is beside the enemy, so that one that walks away doesn't escape.
  creep.moveTo(enemy, { reusePath: 0, maxRooms: 1 });
}

module.exports = { act, assess, fight, foe, guardBody, remember, standsIn, suits, threatens, wanted };
