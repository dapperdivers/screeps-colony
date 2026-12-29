// Clears invaders out of a neighbor room we mine. They never leave a room by themselves, so without it the room stays
// closed for the rest of their life. remote.js orders it and calls it.
// One with ATTACK comes first and kills the melee invader: with the same energy RANGED_ATTACK loses to a boosted one. An
// invader that only shoots runs from everything closer than 3 tiles, so nobody catches it. But it stands still at 3, where
// one with RANGED_ATTACK beats it. So against both kinds one of each goes, one after the other.
// Against an enemy that no fighter beats alone, two of the same kind go together: a pair.
const { armed } = require('defense');
const economy = require('economy');

const INVADER = 'Invader'; // the game's own creeps. A player's creep is only fought after it has hurt one of ours.
const PAIR = 130; // energy for one ATTACK and the MOVE that carries it
const PAIRS = 6; // of these in a fighter: what the ten extensions of level 3 can pay for. More only when that would lose.
// Against one that shoots. It is slow, but the enemy comes to it, and TOUGH is the cheapest way to outlast 30 damage per
// tick. Four RANGED_ATTACK with four MOVE cost the same and lose.
/** @type {BodyPartConstant[]} */
const SHOOTER = [...new Array(10).fill(TOUGH), MOVE, MOVE, MOVE, MOVE, RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, MOVE];
const SHOOTER_COST = 800;
const SMALL_PAIRS = 3; // RANGED_ATTACK in a small shooter: a fourth with its MOVE would cost as much as SHOOTER
const MARGIN = 1.5; // how many times longer than its enemies a fighter must last
const MAX_FIGHTERS = 2; // fighters in a row that did not get rid of an enemy before the room is left to the scouts
const MAX_ENEMIES = 2; // armed creeps in a room it goes to
const SHOOTING_RANGE = 3;
const PAIR_WAIT = 300; // ticks the first of a pair waits for the second before it is on its own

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
  // A player's creep alone, or the game's own, may be worth a pair, while it lives long enough.
  const npc = fighting.every((c) => c.owner.username === INVADER);
  const pairable = fighting.length > 0 && hurt && (npc || fighting.length === 1);
  return {
    id: first.id,
    hurt,
    ...(pairable && { until: Game.time + first.ticksToLive }),
    ...(melee[0] && { melee: { hits: Math.ceil(toughness(melee[0])), damage: all, heal } }),
    ...(shooter && { shooter: { hits: Math.ceil(toughness(shooter)), damage: damage(shooter), heal } }),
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
 */
function wins(enemy, power, size) {
  const net = power - enemy.heal;
  return net > 0 && (size * 100) / enemy.damage >= (MARGIN * enemy.hits) / net;
}

// The body against a melee enemy, or null if none we can pay for clearly wins. `count` fighters shoot at it together, and
// it has to fall while the first of them still stands: their damage adds up, their hits don't.
/**
 * @param {{ hits: number, damage: number, heal: number }} enemy
 * @param {number} capacity
 * @returns {BodyPartConstant[] | null}
 */
function meleeBody(enemy, capacity, count = 1) {
  const most = Math.min(Math.floor(capacity / PAIR), MAX_CREEP_SIZE / 2);
  for (let pairs = Math.min(most, PAIRS); pairs > 0 && pairs <= most; pairs++) {
    // The parts in front break first. The last MOVE keeps it walking.
    if (wins(enemy, count * pairs * ATTACK_POWER, 2 * pairs)) return [...new Array(pairs - 1).fill(MOVE), ...new Array(pairs).fill(ATTACK), MOVE];
  }
  return null;
}

// The same against one that only shoots.
/**
 * @param {{ hits: number, damage: number, heal: number }} enemy
 * @param {number} capacity
 * @returns {BodyPartConstant[] | null}
 */
function shooterBody(enemy, capacity, count = 1) {
  for (let pairs = 1; pairs <= SMALL_PAIRS; pairs++) {
    // One MOVE less when only that fits: it walks a plain tile in 2 ticks instead of 1.
    const moves = pairs * 200 <= capacity ? pairs : pairs - 1;
    if (moves > 0 && pairs * 150 + moves * 50 <= capacity && wins(enemy, count * pairs * RANGED_ATTACK_POWER, pairs + moves)) {
      return [...new Array(moves - 1).fill(MOVE), ...new Array(pairs).fill(RANGED_ATTACK), MOVE];
    }
  }
  const power = SHOOTER.filter((part) => part === RANGED_ATTACK).length * RANGED_ATTACK_POWER;
  return capacity >= SHOOTER_COST && wins(enemy, count * power, SHOOTER.length) ? SHOOTER : null;
}

// The body to order next for a closed room, or null. Half a victory opens no room, so it must win against all of them.
/**
 * @param {any} record
 * @param {number} capacity
 */
function wanted({ threat, fighters = 0 }, capacity) {
  if (!threat || !threat.hurt || fighters >= MAX_FIGHTERS) return null;
  const bodies = [];
  if (threat.melee) bodies.push(meleeBody(threat.melee, capacity));
  if (threat.shooter) bodies.push(shooterBody(threat.shooter, capacity));
  return bodies.every(Boolean) ? bodies[0] : null;
}

// How to fight what no single fighter beats: each stage, the melee one first, takes one fighter or two that shoot at it
// together. Null if a stage takes more, or none takes two. `body` and `count` are of the first stage, `cost` of all.
// `started` tells that the first of a pair is there, and counted as a try already.
/**
 * @param {any} record
 * @param {number} capacity
 * @param {boolean} [started]
 * @returns {{ body: BodyPartConstant[], count: number, cost: number } | null}
 */
function pairPlan({ threat, fighters = 0 }, capacity, started = false) {
  if (!threat || !threat.until || (!started && fighters >= MAX_FIGHTERS)) return null;
  const stages = [];
  for (const [bodyFor, enemy] of /** @type {const} */ ([[meleeBody, threat.melee], [shooterBody, threat.shooter]])) {
    if (!enemy) continue;
    const alone = bodyFor(enemy, capacity);
    const body = alone || bodyFor(enemy, capacity, 2);
    if (!body) return null;
    stages.push({ body, count: alone ? 1 : 2 });
  }
  if (stages.every((s) => s.count === 1)) return null;
  const cost = stages.reduce((n, s) => n + s.count * s.body.reduce((sum, part) => sum + BODYPART_COST[part], 0), 0);
  return { ...stages[0], cost };
}

// Whether this fighter alone clearly wins against what is on record: as hurt as it is, or with `whole` as it was built.
/**
 * @param {Creep} creep
 * @param {any} threat
 * @param {boolean} [whole]
 */
function beats(creep, threat, whole = false) {
  const weapon = weaponAgainst(threat);
  const power = creep.body.filter((p) => p.type === weapon && (whole || p.hits > 0)).length * (threat.melee ? ATTACK_POWER : RANGED_ATTACK_POWER);
  const size = whole ? creep.body.length : creep.body.reduce((n, p) => n + p.hits / 100, 0);
  return [threat.melee, threat.shooter].filter(Boolean).every((enemy) => wins(enemy, power, size));
}

// Where the first of a pair waits: a free tile near the spawn, away from the exits, the drop spot, the sources, the
// controller and the routes of the remote haulers.
/** @param {Room} room */
function parking(room) {
  const [spawn] = room.find(FIND_MY_SPAWNS);
  if (!spawn) return null;
  const taken = new Set();
  for (const record of Object.values(Memory.remote?.[room.name] || {})) {
    for (const plan of [...Object.values(record.sources || {}), record.controller, record.way]) {
      for (const [name, tiles] of plan?.path || []) {
        if (name === room.name) for (let i = 0; i < tiles.length; i += 4) taken.add(tiles.slice(i, i + 4));
      }
    }
  }
  const busy = [economy.dropSpot(room), room.controller.pos, ...room.find(FIND_SOURCES).map((s) => s.pos)];
  const terrain = room.getTerrain();
  const digits = (n) => String(n).padStart(2, '0');
  const free = (x, y) =>
    x >= 3 && x <= 46 && y >= 3 && y <= 46 &&
    terrain.get(x, y) !== TERRAIN_MASK_WALL &&
    !taken.has(digits(x) + digits(y)) &&
    busy.every((p) => Math.max(Math.abs(p.x - x), Math.abs(p.y - y)) > 3) &&
    room.lookForAt(LOOK_STRUCTURES, x, y).length + room.lookForAt(LOOK_CONSTRUCTION_SITES, x, y).length === 0;
  for (let range = 3; range <= 12; range++) {
    for (let dx = -range; dx <= range; dx++) {
      for (let dy = -range; dy <= range; dy++) {
        const [x, y] = [spawn.pos.x + dx, spawn.pos.y + dy];
        if (Math.max(Math.abs(dx), Math.abs(dy)) === range && free(x, y)) return { x, y };
      }
    }
  }
  return null;
}

// Whether a fighter of a pair still has to wait at home for the other. Both leave once the second is spawned. Without one
// after PAIR_WAIT ticks, or once the other is dead, it is on its own (`off`), and only fights what it beats.
/** @param {Creep} creep */
function waits(creep) {
  const { memory } = creep;
  if (!memory.pair || memory.off) return false;
  const mate = Object.values(Game.creeps).find((c) => c.name !== creep.name && c.memory.pair === memory.pair);
  if (!memory.left && mate && !mate.spawning) memory.left = true;
  if (!mate && (memory.left || memory.second || Game.time >= memory.pair + PAIR_WAIT)) memory.off = true;
  return !memory.left && !memory.off;
}

const weaponAgainst = (threat) => (threat.melee ? ATTACK : RANGED_ATTACK);

// Whether this fighter can do something about the enemies on record. One that has lost its weapons can't: it goes home,
// where the tower heals it.
/**
 * @param {Creep} creep
 * @param {any} threat
 */
const suits = (creep, threat) => creep.body.some((p) => p.type === weaponAgainst(threat) && p.hits > 0);

// Goes to its room and attacks the enemy there that it is made for. With none left it stays as a guard, until another
// room needs it. From an enemy it must not fight it goes home.
/**
 * @param {Creep} creep
 * @param {Record<string, any>} rooms Memory.remote of its home
 */
function act(creep, rooms) {
  const { memory } = creep;
  if (waits(creep)) {
    const home = Game.rooms[memory.home];
    memory.wait = memory.wait || (home && parking(home));
    if (memory.wait) creep.moveTo(new RoomPosition(memory.wait.x, memory.wait.y, memory.home), { reusePath: 20 });
    return;
  }
  // Not behind a neighbor with hostiles in it: that one comes first.
  const worth = ({ hostile, threat, via }) =>
    Boolean(hostile && threat && threat.hurt && suits(creep, threat) && !rooms[via]?.hostile && (!memory.off || beats(creep, threat)));
  // Its enemy is still here, but has lost its weapon for now, so the room counts as clear: finish it, don't go elsewhere.
  const busy = creep.room.name === memory.room && creep.room.find(FIND_HOSTILE_CREEPS, { filter: (c) => c.id === memory.enemy }).length > 0;
  if (!busy && !worth(rooms[memory.room])) memory.room = Object.keys(rooms).find((name) => worth(rooms[name])) || memory.room;
  const record = rooms[memory.room];
  // One whose second never came, with nothing it can beat, gives its energy back.
  if (memory.off && !memory.left && !Object.keys(rooms).some((name) => worth(rooms[name]))) {
    const [spawn] = Game.rooms[memory.home]?.find(FIND_MY_SPAWNS) || [];
    if (spawn && spawn.recycleCreep(creep) !== OK) creep.moveTo(spawn);
    return;
  }
  const flees = record.hostile && !worth(record);
  const room = flees ? memory.home : memory.room;
  // As a scout does: from home to a room behind a neighbor by way of that one.
  const goal = !flees && record.via && creep.room.name === memory.home ? record.via : room;
  if (creep.room.name !== room || flees) return void creep.moveTo(new RoomPosition(25, 25, goal), { range: 20, reusePath: 20 });
  // It also finishes one that has just lost its last weapon.
  const [last] = creep.room.find(FIND_HOSTILE_CREEPS, { filter: (c) => c.id === memory.enemy });
  const melee = (c) => c.getActiveBodyparts(ATTACK) > 0;
  // A pair shoots at the same creep: the one on record.
  const [shared] = memory.pair && !memory.off ? creep.room.find(FIND_HOSTILE_CREEPS, { filter: (c) => c.id === record.threat?.id }) : [];
  const enemy =
    shared ||
    last ||
    creep.pos.findClosestByRange(FIND_HOSTILE_CREEPS, { filter: melee }) ||
    creep.pos.findClosestByRange(FIND_HOSTILE_CREEPS, { filter: (c) => threatens(c, record) });
  if (!enemy) return void creep.moveTo(new RoomPosition(25, 25, room), { range: 20, reusePath: 20, maxRooms: 1 });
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

module.exports = { act, assess, PAIR_WAIT, beats, pairPlan, suits, threatens, wanted };
