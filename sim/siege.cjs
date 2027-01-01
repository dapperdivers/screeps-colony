// The siege scenario: six raids, 1,500 ticks apart, each stronger than the last. The colony starts like in the raid
// scenario: controller level 3, energy for a tower on the ground, no safe mode. Two raids also hit a neighbor room.
const { addCreeps, addRaider, entrances } = require('./raid.cjs');

const RESTART = 500; // ticks after its room is clear until remote mining must run again
const NEIGHBOR_LIFE = 1500; // ticks a raider stays in a neighbor room: a creep's life

const parts = (counts) => counts.flatMap(([type, n]) => new Array(n).fill(type));
// The real invaders' bodies: createCreep in @screeps/backend/lib/cronjobs.js. There, small ones come to rooms below
// level 4 and big ones to the rest.
const BODIES = {
  smallMelee: parts([['tough', 2], ['move', 4], ['ranged_attack', 1], ['work', 1], ['attack', 1], ['move', 1]]),
  smallRanged: parts([['tough', 2], ['move', 4], ['ranged_attack', 3], ['move', 1]]),
  smallHealer: parts([['move', 4], ['heal', 5], ['move', 1]]),
  bigMelee: parts([['tough', 16], ['move', 24], ['ranged_attack', 3], ['work', 4], ['attack', 2], ['move', 1]]),
  bigRanged: parts([['tough', 6], ['move', 24], ['ranged_attack', 18], ['work', 1], ['move', 1]]),
  bigHealer: parts([['move', 24], ['heal', 25], ['move', 1]]),
};
// What the same file boosts invaders with outside the center rooms.
const BOOSTS = { heal: 'LO', ranged_attack: 'KO', work: 'ZH', attack: 'UH', tough: 'GO' };

// The first four groups are ones the game sends too: up to 5 small creeps, or 2 big ones at level 4. The last two are
// what players can send: one big healer behind more fighters than a tower kills before they reach the spawn. A `+`
// marks a boosted creep. The colony is still at level 3 or 4 by then, so this is harder than the real server's raids.
const WAVES = [
  { tick: 1000, home: ['smallMelee', 'smallRanged'] },
  { tick: 2500, home: ['smallMelee', 'smallRanged', 'smallHealer'] },
  { tick: 4000, home: ['smallMelee', 'smallRanged', 'smallRanged', 'smallHealer', 'smallHealer'], neighbor: ['smallMelee'] },
  { tick: 5500, home: ['bigMelee', 'bigHealer'] },
  { tick: 7000, home: ['bigMelee', 'bigRanged', 'bigRanged', 'bigHealer'], neighbor: ['smallMelee', 'smallRanged'] },
  { tick: 8500, home: ['bigMelee+', 'bigMelee', 'bigRanged', 'bigRanged', 'bigHealer'] },
];
const INTERVAL = WAVES[1].tick - WAVES[0].tick;
const MIN_TICKS = WAVES[WAVES.length - 1].tick + INTERVAL;

// Fighters go for the spawn and shoot what is in reach on the way. Healers stay with the most wounded raider. Where
// there is no spawn, they hunt creeps. Real invaders ignore the spawn, so the raiders have their own player.
const RAIDER_CODE = `
const count = (creep, type) => creep.getActiveBodyparts(type);
module.exports.loop = function () {
  for (const name in Game.creeps) {
    const creep = Game.creeps[name];
    if (creep.body.some((p) => p.type === HEAL)) heal(creep);
    else fight(creep);
  }
};
function heal(creep) {
  const others = creep.room.find(FIND_MY_CREEPS, { filter: (c) => c !== creep });
  const wounded = others.concat(creep).filter((c) => c.hits < c.hitsMax && creep.pos.inRangeTo(c, 3));
  const patient = wounded.sort((a, b) => a.hits / a.hitsMax - b.hits / b.hitsMax)[0];
  if (patient && creep.pos.inRangeTo(patient, 1)) creep.heal(patient);
  else if (patient) creep.rangedHeal(patient);
  const fighters = others.filter((c) => !c.body.some((p) => p.type === HEAL));
  const leader = (patient !== creep && patient) || creep.pos.findClosestByRange(fighters) || creep.room.find(FIND_HOSTILE_SPAWNS)[0];
  if (leader) creep.moveTo(leader, { reusePath: 0 });
}
function fight(creep) {
  const spawn = creep.room.find(FIND_HOSTILE_SPAWNS)[0];
  const prey = creep.pos.findClosestByRange(FIND_HOSTILE_CREEPS);
  const target = spawn || prey;
  if (!target) return;
  const shot = [spawn, prey].find((t) => t && creep.pos.inRangeTo(t, 3));
  if (shot) creep.rangedAttack(shot);
  const next = [spawn, prey].find((t) => t && creep.pos.isNearTo(t));
  if (next && next === spawn && count(creep, WORK) * DISMANTLE_POWER > count(creep, ATTACK) * ATTACK_POWER) creep.dismantle(next);
  else if (next) creep.attack(next);
  const range = count(creep, ATTACK) > 0 ? 1 : 3;
  if (!creep.pos.inRangeTo(target, range)) creep.moveTo(target, { range, reusePath: 5 });
}
`;

/** Turns a name from WAVES into a creep for addCreeps. */
function raider(kind, name) {
  const boosted = kind.endsWith('+');
  return { name, body: BODIES[boosted ? kind.slice(0, -1) : kind], ...(boosted && { boosts: BOOSTS }) };
}

// As in "bigHealer (25 move, 25 heal)".
function describe(kind) {
  const count = {};
  for (const type of raider(kind).body) count[type] = (count[type] || 0) + 1;
  return `${kind} (${Object.entries(count).map(([type, n]) => `${n} ${type}`).join(', ')})`;
}

/**
 * Creates the siege. Call `tick` after every tick of the run and `result` at its end. `rooms` are all rooms of the
 * world and `bot` is the colony's user id: with both, the raids on the neighbor room happen too.
 */
function createSiege(world, room, { rooms = [room], bot = null, log = () => {} } = {}) {
  let user = null;
  let mined = null; // the neighbor room where the colony was last seen harvesting
  let progress = 0;
  const waves = [];
  const remotes = [];

  const gate = async (target, wave, count) => {
    const gates = entrances((await world.getTerrain(target)).serialize(), count);
    return gates[wave % gates.length];
  };

  async function enter(target, wave, kinds) {
    if (!user) user = await addRaider(world, RAIDER_CODE);
    // The engine stops running a player who has had nothing in the world for a while, as between two waves.
    const { db } = await world.load();
    await db.users.update({ _id: user._id }, { $set: { active: 10000 } });
    const creeps = kinds.map((kind, i) => raider(kind, `raider-${target}-${wave}-${i}`));
    await addCreeps(world, target, user, await gate(target, wave, kinds.length), creeps);
  }

  // The raid goes where it hurts: where the colony mines, or else to the first neighbor with a source.
  async function neighbor() {
    if (mined) return mined;
    for (const name of rooms) {
      if (name !== room && (await world.roomObjects(name)).some((o) => o.type === 'source')) return name;
    }
    return null;
  }

  async function watchNeighbors(i) {
    for (const name of rooms) {
      if (name === room) continue;
      const creeps = (await world.roomObjects(name)).filter((o) => o.type === 'creep');
      const harvesting = creeps.some((c) => c.user === bot && c.actionLog && c.actionLog.harvest);
      if (harvesting) mined = name;
      const raids = remotes.filter((r) => r.room === name);
      // The engine doesn't age creeps in a room where nothing happens, so the siege removes these raiders itself.
      if (raids.some((r) => i === r.tick + NEIGHBOR_LIFE)) {
        const { db } = await world.load();
        await db['rooms.objects'].removeWhere({ room: name, type: 'creep', user: user._id });
      }
      for (const raid of raids) {
        const left = creeps.some((c) => user && c.user === user._id) && i < raid.tick + NEIGHBOR_LIFE;
        if (raid.clearedAt === null && !left && i > raid.tick) raid.clearedAt = i;
        if (raid.clearedAt !== null && raid.restartedAt === null && harvesting) raid.restartedAt = i;
      }
    }
  }

  async function tick(i) {
    const wave = WAVES.findIndex((w) => w.tick === i);
    if (wave >= 0) {
      const { home, neighbor: abroad } = WAVES[wave];
      const { db } = await world.load();
      // A new controller level brings a safe mode, and the siege has to be survived without one.
      await db['rooms.objects'].update({ room, type: 'controller' }, { $set: { safeModeAvailable: 0 } });
      await enter(room, wave, home);
      waves.push({ tick: i, creeps: home.join(' '), spawnAlive: true, lowestSpawn: Infinity, hostiles: home.length, clearedAt: null, recoveredAt: null });
      log(`wave ${wave + 1}, tick ${i}: ${home.map(describe).join(', ')}`);
      const target = abroad ? await neighbor() : null;
      if (target) {
        await enter(target, wave, abroad);
        remotes.push({ tick: i, room: target, mined: target === mined, clearedAt: null, restartedAt: null });
        log(`wave ${wave + 1}, neighbor room ${target}: ${abroad.map(describe).join(', ')}`);
      }
    }
    if (rooms.length > 1) await watchNeighbors(i);
    if (waves.length === 0) return;
    const objects = await world.roomObjects(room);
    const controller = objects.find((o) => o.type === 'controller');
    const spawn = objects.find((o) => o.type === 'spawn');
    const now = waves[waves.length - 1];
    now.hostiles = objects.filter((o) => o.type === 'creep' && o.user === user._id).length;
    now.lowestSpawn = Math.min(now.lowestSpawn, spawn ? spawn.hits : 0);
    if (!spawn) now.spawnAlive = false;
    // Only energy that arrives after the last raider is gone counts as recovered.
    if (now.hostiles > 0) Object.assign(now, { clearedAt: null, recoveredAt: null });
    else if (now.clearedAt === null) now.clearedAt = i;
    else if (now.recoveredAt === null && controller.progress > progress) now.recoveredAt = i;
    progress = controller.progress;
  }

  function result() {
    const held = waves.map((w) => ({ ...w, pass: w.spawnAlive && w.hostiles === 0 && w.recoveredAt !== null }));
    // Remote mining only has to come back where there was any.
    const abroad = remotes.map((r) => ({
      ...r,
      pass: !r.mined || (r.restartedAt !== null && r.restartedAt - r.clearedAt <= RESTART),
    }));
    return {
      scenario: 'siege',
      spawnAlive: waves.every((w) => w.spawnAlive),
      waves: held,
      remotes: abroad,
      pass: waves.length === WAVES.length && [...held, ...abroad].every((w) => w.pass),
    };
  }

  return { tick, result };
}

module.exports = { BODIES, BOOSTS, MIN_TICKS, WAVES, createSiege, describe, raider };
