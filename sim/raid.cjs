// The raid scenario: hostile creeps enter the home room at fixed ticks and go for the spawn. The colony starts at
// controller level 3 with energy for a tower on the ground, and has no safe mode.
const TOWER_LEVEL = 3;
// A tower costs 5,000. The rest makes up for what the pile loses to decay before builders have used it.
const PILE = 10000;
const WAVES = [1000, 1050]; // ticks
const RAIDERS = 2; // creeps per wave
const RECOVERY = 1000; // ticks from the first wave until the colony must be upgrading again
const MIN_TICKS = WAVES[0] + RECOVERY;

const repeat = (type, n) => new Array(n).fill(type);
// 2,000 hits and 240 damage per tick: one of these alone takes down a spawn in 21 ticks.
const BODY = [...repeat('tough', 2), ...repeat('move', 10), ...repeat('attack', 8)];

// What the raiders run. The engine's own invaders hunt creeps and ignore the spawn, so these have their own player.
const RAIDER_CODE = `
module.exports.loop = function () {
  for (const name in Game.creeps) {
    const creep = Game.creeps[name];
    const target = creep.pos.findClosestByRange(FIND_HOSTILE_SPAWNS) || creep.pos.findClosestByRange(FIND_HOSTILE_CREEPS);
    if (!target) continue;
    if (creep.attack(target) === OK) continue;
    const blocker = creep.pos.findInRange(FIND_HOSTILE_CREEPS, 1)[0];
    if (blocker) creep.attack(blocker);
    creep.moveTo(target);
  }
};
`;

/** The tiles where `count` raiders appear, per entrance: just inside each exit, or a far corner if the room is closed. */
function entrances(terrain, count = RAIDERS) {
  const free = (x, y) => terrain[y * 50 + x] !== '1';
  const sides = [
    (i) => ({ edge: [i, 0], x: i, y: 1 }),
    (i) => ({ edge: [49, i], x: 48, y: i }),
    (i) => ({ edge: [i, 49], x: i, y: 48 }),
    (i) => ({ edge: [0, i], x: 1, y: i }),
  ];
  const found = sides
    .map((side) => Array.from({ length: 48 }, (_, i) => side(i + 1)).filter(({ edge, x, y }) => free(...edge) && free(x, y)))
    .filter((tiles) => tiles.length >= count);
  return found.length > 0 ? found : [Array.from({ length: count }, (_, i) => ({ x: 2 + i, y: 2 }))];
}

/** Adds the player who owns the raiders. */
async function addRaider(world, code) {
  const { db, env } = await world.load();
  const user = await db.users.insert({ username: 'raider', cpu: 20, cpuAvailable: 10000, gcl: 1, active: 10000 });
  await env.set(env.keys.MEMORY + user._id, '{}');
  await db['users.code'].insert({ user: user._id, branch: 'default', modules: { main: code }, activeWorld: true });
  return user;
}

/** Puts creeps side by side in the middle of a gate. Each is { name, body, boosts }, with a boost per part type. */
async function addCreeps(world, room, user, gate, creeps) {
  const first = Math.floor((gate.length - creeps.length) / 2);
  for (const [i, { name, body, boosts = {} }] of creeps.entries()) {
    const { x, y } = gate[first + i];
    await world.addRoomObject(room, 'creep', x, y, {
      user: user._id,
      name,
      body: body.map((type) => ({ type, hits: 100, ...(boosts[type] && { boost: boosts[type] }) })),
      hits: body.length * 100,
      hitsMax: body.length * 100,
      store: {},
      storeCapacity: 0,
      fatigue: 0,
      spawning: false,
      notifyWhenAttacked: false,
    });
  }
}

/** Turns the fresh colony into the one that gets raided. Call it after the bot is added. */
async function prepare(world, room, spawn) {
  const { db } = await world.load();
  await db['rooms.objects'].update(
    { room, type: 'controller' },
    { $set: { level: TOWER_LEVEL, safeMode: null, safeModeAvailable: 0 } },
  );
  await world.addRoomObject(room, 'energy', spawn.x + 1, spawn.y, { resourceType: 'energy', energy: PILE });
}

/** Creates the raid. Call `tick` after every tick of the run and `result` at its end. */
function createRaid(world, room) {
  let user = null;
  let gates = null;
  let spawnAlive = true;
  let hostiles = 0;
  let clearedAt = null;
  let recoveredAt = null;
  let progress = 0;

  async function enter(wave) {
    if (!user) {
      user = await addRaider(world, RAIDER_CODE);
      gates = entrances((await world.getTerrain(room)).serialize());
    }
    const creeps = Array.from({ length: RAIDERS }, (_, i) => ({ name: `raider-${wave}-${i}`, body: BODY }));
    await addCreeps(world, room, user, gates[wave % gates.length], creeps);
  }

  async function tick(i) {
    const wave = WAVES.indexOf(i);
    if (wave >= 0) await enter(wave);
    if (i < WAVES[0]) return;
    const objects = await world.roomObjects(room);
    const controller = objects.find((o) => o.type === 'controller');
    hostiles = objects.filter((o) => o.type === 'creep' && o.user === (user && user._id)).length;
    if (!objects.some((o) => o.type === 'spawn')) spawnAlive = false;
    // Only energy that arrives after the last raider is gone counts as recovered.
    if (i >= WAVES[WAVES.length - 1] && hostiles === 0) {
      if (clearedAt === null) clearedAt = i;
      else if (recoveredAt === null && controller.progress > progress) recoveredAt = i;
    }
    progress = controller.progress;
  }

  function result() {
    return {
      scenario: 'raid',
      spawnAlive,
      hostiles,
      clearedAt,
      recoveredAt,
      pass: spawnAlive && hostiles === 0 && recoveredAt !== null && recoveredAt - WAVES[0] <= RECOVERY,
    };
  }

  return { tick, result };
}

module.exports = { MIN_TICKS, RAIDERS, RECOVERY, WAVES, addCreeps, addRaider, createRaid, entrances, prepare };
