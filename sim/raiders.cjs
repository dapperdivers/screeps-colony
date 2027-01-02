// A player's raiders in the neighbor rooms we mine (#259, `--raiders <tick>`). The player is Rival, who on poor and
// contest maps already owns a room (sim/world.cjs). No random numbers: the same code meets the same raiders.
// With `--invaders` the game's own creeps come instead, in the same way (#373).
//
// Bodies and behaviour follow Mirroar/hivemind (MIT), commit dcad7a7: creep/body-builder.ts with the weights of
// spawn-role/brawler.ts, creep/combat-manager.ts and role/brawler.ts. A short version: no structures, squads or boosts.
// Unlike there, no edge tile is ever a goal or a step, as that would carry a raider out of the room.
const { addCreeps, entrances } = require('./raid.cjs');
const { roomPlace } = require('./meter.cjs');
const { BODIES, raider } = require('./siege.cjs');

const LIFE = 1500; // ticks a raider stays: a creep's life
const INTERVAL = 1500; // ticks from one that came to the next
const SETTLED = 200; // ticks after our first harvest in a newly claimed room until raiders come there (`--raid-room new`, #398)
const LATELY = 300; // ticks since a creep of ours harvested in a room that is still mined: a source's regeneration
const RIVAL = 'rival';
const INVADER = '2'; // the server's user of its own creeps, whom the engine moves with no code of ours (`--invaders`)

// `--invaders pairs`: every pair of small invaders with a melee and a ranged one, those with a boosted shooter first.
const PAIRS = ['smallMelee,smallRanged+', 'smallMelee+,smallRanged+', 'smallMelee,smallRanged', 'smallMelee+,smallRanged'];

/** The groups that `--invaders` sends in turn: lists of names from the siege's BODIES, `+` for a boosted one. */
function invaderGroups(text) {
  const groups = (text === 'pairs' ? PAIRS : [text]).map((group) => String(group).split(','));
  for (const kind of groups.flat()) {
    if (!Object.hasOwn(BODIES, kind.replace(/\+$/, ''))) throw new Error(`--invaders needs "pairs" or names of ${Object.keys(BODIES).join(', ')}, got "${text}"`);
  }
  return groups;
}

const parts = (text) => [...text].map((c) => ({ A: 'attack', R: 'ranged_attack', H: 'heal', M: 'move' })[c]);

// Who comes, in turn, as the duel report names them. It writes the melee creep's hits, but the damage and healing of all
// armed creeps in the room, so two of these are a pair: the first leads.
const RAIDERS = [
  ['melee 1200/200/12', 'AAAAMMMMMMAA', 'RRMMMH'],
  ['melee 1400/150/24', 'AAAAAMMMMMMMHH'],
  ['melee 1000/170/12', 'AAAMMMMMAA', 'RRMMMH'],
  ['melee 1200/120/24', 'AAAAMMMMMMHH'],
  ['shooter 1000/30/24', 'RRRMMMMMHH'],
].map(([label, ...bodies]) => ({ label, bodies: bodies.map(parts) }));

const RAIDER_CODE = `
const NPC = ['Invader', 'Source Keeper'];
const armed = (c) => c.getActiveBodyparts(ATTACK) + c.getActiveBodyparts(RANGED_ATTACK) > 0;
const range = (c) => (c.getActiveBodyparts(RANGED_ATTACK) ? 3 : 1);
const nearest = (creep, list) => list.slice().sort((a, b) => creep.pos.getRangeTo(a) - creep.pos.getRangeTo(b) || a.hits - b.hits || (a.name < b.name ? -1 : 1))[0];
const prey = (room) => room.find(FIND_HOSTILE_CREEPS).filter((c) => !NPC.includes(c.owner.username));
const inner = (x, y) => x > 0 && x < 49 && y > 0 && y < 49;
const noEdges = (name, matrix) => {
  for (let i = 0; i < 50; i++) for (const [x, y] of [[i, 0], [i, 49], [0, i], [49, i]]) matrix.set(x, y, 255);
  return matrix;
};
const walk = (creep, target, range) => creep.moveTo(target, { range, maxRooms: 1, reusePath: 0, costCallback: noEdges });

function fight(creep, enemies) {
  let hit = false;
  const near = enemies.filter((e) => creep.pos.inRangeTo(e, range(creep)));
  if (creep.getActiveBodyparts(RANGED_ATTACK)) {
    const mass = near.reduce((n, e) => n + [1, 1, 0.4, 0.1][creep.pos.getRangeTo(e)], 0);
    if (near.length >= 2 && mass > 1) creep.rangedMassAttack();
    else if (near.length) creep.rangedAttack(nearest(creep, near));
  } else if (creep.getActiveBodyparts(ATTACK) && near.length) hit = creep.attack(nearest(creep, near)) === OK;
  const heal = creep.getActiveBodyparts(HEAL) * HEAL_POWER;
  if (!heal || hit) return;
  const restores = (c) => Math.min(c.hitsMax - c.hits, heal);
  const patient = creep.pos.findInRange(FIND_MY_CREEPS, 1).filter(restores)
    .sort((a, b) => restores(b) - restores(a) || (a.name < b.name ? -1 : 1))[0];
  if (patient) creep.heal(patient);
}

// Whether it stands up to this one, by working parts. Its friends within 5 tiles, itself among them, count half.
function couldWin(creep, other) {
  const friends = creep.pos.findInRange(FIND_MY_CREEPS, 5);
  const mine = (type) => creep.getActiveBodyparts(type) + friends.reduce((n, c) => n + c.getActiveBodyparts(type), 0) * 0.5;
  const its = (type) => other.getActiveBodyparts(type);
  const shoots = creep.getActiveBodyparts(RANGED_ATTACK) > 0;
  if ((shoots || (creep.getActiveBodyparts(ATTACK) && !its(RANGED_ATTACK))) && !its(HEAL) && creep.hits === creep.hitsMax) return true;
  if (shoots && mine(RANGED_ATTACK) * RANGED_ATTACK_POWER > its(HEAL) * HEAL_POWER && !its(RANGED_ATTACK)) return true;
  if (mine(RANGED_ATTACK) * RANGED_ATTACK_POWER + mine(HEAL) * HEAL_POWER > its(HEAL) * HEAL_POWER + its(RANGED_ATTACK) * RANGED_ATTACK_POWER) return true;
  return mine(ATTACK) > its(ATTACK) && mine(ATTACK) * ATTACK_POWER > its(HEAL) * HEAL_POWER && mine(HEAL) * HEAL_POWER >= its(RANGED_ATTACK) * RANGED_ATTACK_POWER;
}

// The best of the tiles around it, and its own, while armed creeps of ours are near.
function kite(creep, enemies) {
  const terrain = creep.room.getTerrain();
  const fights = enemies.map((e) => couldWin(creep, e));
  const edge = fights.every(Boolean) ? -20 : 20;
  const reach = range(creep);
  let best = null;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const x = creep.pos.x + dx;
      const y = creep.pos.y + dy;
      if (!inner(x, y) || terrain.get(x, y) & TERRAIN_MASK_WALL) continue;
      const pos = new RoomPosition(x, y, creep.room.name);
      const center = Math.max(Math.abs(x - 25), Math.abs(y - 25));
      let score = -center * (0.9 + center / 10) - Math.min(Math.abs(x - 25), Math.abs(y - 25));
      if (terrain.get(x, y) & TERRAIN_MASK_SWAMP) score -= 100;
      for (let ay = Math.max(0, y - 2); ay <= Math.min(49, y + 2); ay++) {
        for (let ax = Math.max(0, x - 2); ax <= Math.min(49, x + 2); ax++) {
          const at = terrain.get(ax, ay);
          if (at & TERRAIN_MASK_WALL) score -= 20;
          else if (at & TERRAIN_MASK_SWAMP) score -= 10;
          if (!inner(ax, ay)) score += edge;
        }
      }
      enemies.forEach((enemy, i) => {
        const distance = pos.getRangeTo(enemy);
        const melee = enemy.getActiveBodyparts(ATTACK) > 0 && !enemy.getActiveBodyparts(RANGED_ATTACK);
        const moves = enemy.getActiveBodyparts(MOVE) > 0 && !enemy.fatigue;
        if (distance > reach) score -= (fights[i] ? (reach > 1 ? 10 : 30) : -50) * (distance - reach);
        else if (!fights[i]) score -= distance <= (melee ? 1 : 3) + (moves ? 1 : 0) ? 2500 : 0;
        else if (reach > 1) {
          if (distance < 2) score -= 500;
          if (distance === 2) score += melee ? 300 : 1000;
          if (distance === 3) score += melee ? 1000 : 300;
        } else score += distance === 0 ? 1000 : distance === 1 ? 300 : 0;
      });
      if (!best || score > best.score) best = { pos, score };
    }
  }
  if (best && !best.pos.isEqualTo(creep.pos)) creep.move(creep.pos.getDirectionTo(best.pos));
}

function travel(creep) {
  const enemies = prey(creep.room);
  const danger = enemies.filter(armed);
  if (danger.some((e) => creep.pos.inRangeTo(e, 5))) return kite(creep, danger);
  const target = nearest(creep, enemies);
  if (!target) {
    const center = new RoomPosition(25, 25, creep.room.name);
    if (!creep.pos.inRangeTo(center, 10)) walk(creep, center, 10);
    return;
  }
  const keep = Math.max(1, range(creep) - (target.getActiveBodyparts(ATTACK) ? 0 : 1));
  if (!creep.pos.inRangeTo(target, keep)) walk(creep, target, keep);
}

module.exports.loop = function () {
  const names = Object.keys(Game.creeps).sort();
  for (const name of names) fight(Game.creeps[name], prey(Game.creeps[name].room));
  for (const name of names) {
    const creep = Game.creeps[name];
    // Names end in -0 for the leader of a pair, or one alone, and in -1 for who follows it.
    const other = Game.creeps[name.slice(0, -1) + (name.endsWith('-0') ? 1 : 0)];
    if (!other) travel(creep);
    else if (name.endsWith('-1') || creep.fatigue || other.fatigue) continue;
    else if (!creep.pos.isNearTo(other)) walk(other, creep, 1);
    else {
      travel(creep);
      other.move(other.pos.getDirectionTo(creep.pos));
    }
  }
};
`;

/** Whether the exit tile `[x, y]` of `room` leads to `to`. */
function leadsTo(room, [x, y], to) {
  const [ax, ay] = roomPlace(room);
  const [bx, by] = roomPlace(to);
  const [dx, dy] = y === 0 ? [0, -1] : y === 49 ? [0, 1] : x === 0 ? [-1, 0] : [1, 0];
  return bx - ax === dx && by - ay === dy;
}

// The runs of `count` tiles side by side in `tiles`, which are in order.
const runs = (tiles, count) => tiles.map((_, i) => tiles.slice(i, i + count))
  .filter((run) => run.length === count && run.every((t, i) => !i || Math.max(Math.abs(t.x - run[i - 1].x), Math.abs(t.y - run[i - 1].y)) === 1));

/**
 * The `count` tiles side by side where raiders appear: just inside an exit of `room` that doesn't lead to one of `homes`,
 * the exits in turn by `turn`, or any free tiles if there is none.
 * @param {string} terrain 2,500 characters
 * @param {Set<string>} taken `x,y` of the tiles something stands on
 */
function arrivalTiles(terrain, room, homes, count, turn, taken = new Set()) {
  const free = ({ x, y }) => terrain[y * 50 + x] !== '1' && !taken.has(`${x},${y}`);
  const gates = entrances(terrain, count)
    .filter((gate) => gate[0].edge && !homes.some((home) => leadsTo(room, gate[0].edge, home)))
    .map((gate) => runs(gate.filter(free), count))
    .filter((found) => found.length);
  if (gates.length) {
    const gate = gates[turn % gates.length];
    return gate[Math.floor(gate.length / 2)];
  }
  for (let y = 1; y < 49; y++) {
    const row = Array.from({ length: 48 }, (_, i) => ({ x: i + 1, y })).filter(free);
    const [found] = runs(row, count);
    if (found) return found;
  }
  throw new Error(`no free tile for a raider in ${room}`);
}

/**
 * Lets the raiders come. Call `tick` after every tick of the run, `read` with Memory after it, and `result` and `lines`
 * at its end.
 * @param {any} world the mockup's
 * @param {{ home: string, rooms: string[], bot: string, from: number, invaders?: string | null, only?: string | null, every?: number | 'once' }} run `rooms` are all of the world, `bot` is the
 *   colony's user id, and `from` the tick of the run from which raiders come. With `only` they come to that room and no
 *   other: while it isn't mined they wait. `new` is a room we claimed during the run and have no spawn in yet. `every` is
 *   the ticks from one group to the next, or `once`
 */
function createRaiders(world, { home, rooms, bot, from, invaders, only = null, every = INTERVAL }) {
  const groups = invaders ? invaderGroups(invaders) : null;
  const owner = groups ? INVADER : RIVAL;
  const mined = new Map(); // room -> the tick a creep of ours last harvested there
  const since = new Map(); // room -> the first tick a creep of ours harvested there
  let atStart = null; // the rooms that were ours when the run began
  const arrivals = [];
  let next = from;
  let turn = null; // the room the last one came to

  async function added(db, env) {
    const found = await db.users.findOne({ _id: RIVAL });
    const fields = { cpu: 20, cpuAvailable: 10000, gcl: 1, active: 10000 };
    if (found) await db.users.update({ _id: RIVAL }, { $set: fields });
    else await db.users.insert({ _id: RIVAL, username: 'Rival', usernameLower: 'rival', rooms: [], badge: {}, ...fields });
    if (await db['users.code'].findOne({ user: RIVAL })) return;
    await env.set(env.keys.MEMORY + RIVAL, '{}');
    await db['users.code'].insert({ user: RIVAL, branch: 'default', modules: { main: RAIDER_CODE }, activeWorld: true });
  }

  async function enter(i, room, homes) {
    const { db, env } = await world.load();
    // Again at each arrival: the engine stops running a player who has had nothing in the world for a while.
    if (!groups) await added(db, env);
    const n = arrivals.length;
    const group = groups && groups[n % groups.length];
    const { label, bodies } = group ? { label: `invaders ${group.join(',')}`, bodies: group.map((kind) => raider(kind).body) } : RAIDERS[n % RAIDERS.length];
    const taken = new Set((await world.roomObjects(room)).map((o) => `${o.x},${o.y}`));
    const tiles = arrivalTiles((await world.getTerrain(room)).serialize(), room, homes, bodies.length, n, taken);
    const names = bodies.map((_, k) => `raider-${n}-${k}`); // -0 leads, -1 follows
    await addCreeps(world, room, { _id: owner }, tiles, bodies.map((body, k) => (group ? raider(group[k], names[k]) : { name: names[k], body })));
    arrivals.push({ tick: i, room, label, names, killed: new Set(), gone: null, closed: 0, after: 0, open: true });
  }

  const owned = async (db) => (await db['rooms.objects'].find({ $and: [{ type: 'controller' }, { user: bot }] })).map((c) => c.room);

  // Those of our rooms that were claimed in this run, have no spawn, and were first mined SETTLED ticks ago or more.
  async function unsettled(db, ours, i) {
    const spawns = new Set((await db['rooms.objects'].find({ $and: [{ type: 'spawn' }, { user: bot }] })).map((s) => s.room));
    return ours.filter((room) => !atStart.has(room) && !spawns.has(room) && i - since.get(room) >= SETTLED);
  }

  async function tick(i) {
    const { db } = await world.load();
    const creeps = await db['rooms.objects'].find({ $and: [{ type: 'creep' }, { user: bot }] });
    for (const c of creeps) {
      if (!c.actionLog || !c.actionLog.harvest) continue;
      mined.set(c.room, i);
      if (!since.has(c.room)) since.set(c.room, i);
    }
    if (only === 'new') atStart = atStart || new Set(await owned(db));
    const theirs = new Set((await db['rooms.objects'].find({ $and: [{ type: 'creep' }, { user: owner }] })).map((c) => c.name));
    // One that dies with more than a tick to live was killed: one that is removed leaves no tombstone.
    const graves = await db['rooms.objects'].find({ $and: [{ type: 'tombstone' }, { user: owner }] });
    for (const a of arrivals) {
      for (const g of graves) if (g.creepTicksToLive > 1 && a.names.includes(g.creepName)) a.killed.add(g.creepName);
    }
    for (const a of arrivals.filter((a) => a.gone === null && i > a.tick)) {
      const left = a.names.filter((name) => theirs.has(name));
      // The engine doesn't age creeps in a room where nothing happens, so what is left is removed here.
      if (left.length && i >= a.tick + LIFE) {
        for (const name of left) await db['rooms.objects'].removeWhere({ type: 'creep', user: owner, name });
        a.gone = i;
      }
      if (!left.length) a.gone = i;
    }
    if (i < next) return;
    const ours = await owned(db);
    const homes = [...new Set([home, ...ours])];
    const names = (only === 'new' ? await unsettled(db, ours, i) : rooms.filter((room) => (!only || room === only) && !homes.includes(room) && i - mined.get(room) <= LATELY)).sort();
    const room = names.find((name) => turn === null || name > turn) || names[0];
    if (!room) return; // the next tick at which one is mined
    turn = room;
    await enter(i, room, homes);
    next = every === 'once' ? Infinity : i + every;
  }

  /** @param {{ remote?: Record<string, any> }} memory */
  function read({ remote = {} } = {}) {
    for (const a of arrivals) {
      if (!a.open) continue;
      const closed = Object.values(remote).some((records) => records?.[a.room]?.hostile);
      if (closed) {
        a.closed++;
        if (a.gone !== null) a.after++;
      } else if (a.gone !== null) a.open = false;
    }
  }

  const result = () => ({
    raiders: from,
    raidersCame: arrivals.reduce((n, a) => n + a.names.length, 0),
    raidersKilled: arrivals.reduce((n, a) => n + a.killed.size, 0),
    // A run that met nobody has proved nothing.
    pass: arrivals.length > 0,
  });

  /** One line per arrival. `ticks` is the length of the run. */
  const lines = (ticks) => arrivals.map((a) => {
    const fate = a.gone === null ? `still there after ${ticks - a.tick} ticks` : `${a.killed.size === a.names.length ? 'killed' : 'removed'} after ${a.gone - a.tick} ticks`;
    const still = a.open && a.after ? ', and still is' : '';
    return `raider came: tick ${a.tick}, room ${a.room}, ${a.label}, ${fate}, room closed ${a.closed} ticks, ${a.after} of them after that${still}`;
  });

  return { tick, read, result, lines };
}

module.exports = { INTERVAL, LIFE, PAIRS, RAIDERS, RAIDER_CODE, arrivalTiles, createRaiders, invaderGroups };
