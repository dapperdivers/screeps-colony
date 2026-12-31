// Where the energy of a run goes, from the rooms' real state and their event logs, never from Memory. sim/run.cjs and
// sim/inspect.cjs both count with createSpending.

// The engine's constants this needs. test/inspect.test.cjs checks them against the engine.
const BODY_COST = { move: 50, work: 100, carry: 50, attack: 80, ranged_attack: 150, heal: 250, claim: 600, tough: 10 };
const SPAWN_CAPACITY = 300;
const SPAWN_START = 300;
const SPAWN_RENEW_RATIO = 1.2;
const CREEP_SPAWN_TIME = 3;
const CREEP_LIFE_TIME = 1500;
const LINK_LOSS_RATIO = 0.03;
const TOWER_ENERGY_COST = 10;
const NEAR = 3; // tiles from a controller of ours: the drop spot is 2 from it, and haulers also drop beside it
const SOURCE_NEAR = 2; // tiles from a source: where miners leave what no hauler has picked up
const EVENT = { attack: 1, destroyed: 2, attackController: 3, build: 4, harvest: 5, heal: 6, repair: 7, reserve: 8, upgrade: 9, exit: 10, power: 11, transfer: 12 };

const bodyCost = (parts) => parts.reduce((sum, type) => sum + BODY_COST[type], 0);
// Dead invaders drop other resources, which have the same type and no `energy`.
const isEnergyDrop = (o) => o.type === 'energy' && o.resourceType === 'energy';
const energyOf = (o) => (isEnergyDrop(o) ? o.energy : o.store && o.store.energy) || 0;
const isPool = (o) => o && (o.type === 'spawn' || o.type === 'extension');
const at = (o) => `${o.room},${o.x},${o.y}`;
const range = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
// The names are `<role>-<tick>`.
const roleOf = (creep) => String(creep.name).split('-')[0];
const partsOf = (creep) => creep.body.map((p) => p.type);

// All energy outside the sources.
const storedIn = (objects) => objects.filter((o) => o.type !== 'source').reduce((sum, o) => sum + energyOf(o), 0);

// A dead creep gives back part of its body's cost, less the older it was (engine: creeps/_die.js).
function corpseEnergy(tombstone) {
  const lifeRate = (0.2 * tombstone.creepTicksToLive) / (tombstone.creepBody.includes('claim') ? 600 : CREEP_LIFE_TIME);
  return Math.floor(tombstone.creepBody.reduce((sum, type) => sum + Math.min(125, BODY_COST[type] * lifeRate), 0));
}

/** How often a creep was renewed between two ticks, and what that cost (engine: spawns/renew-creep.js). */
function renewalCost(old, creep) {
  if (!(creep.ageTime > old.ageTime)) return 0;
  const parts = partsOf(creep);
  // Only renewing moves `ageTime` later, by this much each time.
  const times = Math.round((creep.ageTime - old.ageTime) / Math.floor((SPAWN_RENEW_RATIO * CREEP_LIFE_TIME) / CREEP_SPAWN_TIME / parts.length));
  return times * Math.ceil((SPAWN_RENEW_RATIO * bodyCost(parts)) / CREEP_SPAWN_TIME / parts.length);
}

/**
 * Follows where the energy goes. `objects` are the room objects before the first tick; then call `tick` with the objects
 * and the event log entries after each tick. With `running`, the colony already has creeps and stores: `stored` is then
 * what it holds more than at the start. With `user`, only that user's creeps cost and give back energy, only they work,
 * and only that user's rooms count as ours in `decayedAt` (without it, any owned room).
 * @param {any[]} objects
 * @param {{ running?: boolean, user?: string }} [options]
 */
function createSpending(objects, { running = false, user } = {}) {
  const start = running ? storedIn(objects) : 0;
  const freeAtStart = running ? 0 : SPAWN_START;
  let before = new Map(objects.map((o) => [o._id, o]));
  const totals = { harvested: 0, controller: 0, bodies: 0, free: 0, recovered: 0, built: 0, repaired: 0, decayed: 0 };
  // Energy that leaves by a way that is none of the above.
  const lost = { links: 0, towers: 0, terminals: 0 };
  // Bodies and renewals by role.
  const roles = {};
  // Bodies and renewals by creep name, and each name's room as Memory had it first: see note.
  const byName = new Map();
  const roomOf = new Map();
  // `decayed` by room.
  const decayedIn = new Map();
  const add = (map, key, amount) => map.set(key, (map.get(key) || 0) + amount);
  // What upgraders put into controllers, a boosted one by its energy, and their WORK parts added up over the ticks.
  const upgraders = { energy: 0, work: 0 };
  const sources = new Set(objects.filter((o) => o.type === 'source').map((o) => o._id));
  const ours = (o) => !o || user === undefined || o.user === user;
  // `decayed` by where the pile lay: see placer.
  const decayedAt = { spot: 0, owned: 0, abroad: 0, elsewhere: 0 };

  /**
   * Says where a pile lies, the first that fits: near the controller of a room we own now, elsewhere in such a room, near
   * a source in a room we don't own (reserved or not, so that a pile doesn't move when a reservation lapses), or elsewhere.
   * @param {any[]} current
   */
  function placer(current) {
    const owned = new Map(current.filter((o) => o.type === 'controller' && o.user && ours(o)).map((o) => [o.room, o]));
    const wells = current.filter((o) => o.type === 'source');
    return (pile) => {
      const controller = owned.get(pile.room);
      if (controller) return range(pile, controller) <= NEAR ? 'spot' : 'owned';
      return wells.some((o) => o.room === pile.room && range(pile, o) <= SOURCE_NEAR) ? 'abroad' : 'elsewhere';
    };
  }

  function tick(current, events) {
    const now = new Map(current.map((o) => [o._id, o]));
    const find = (id) => before.get(id) || now.get(id);
    const poolIn = {}; // by room
    const terminalIn = {}; // by id
    for (const { event, objectId, data } of events) {
      const actor = find(objectId);
      if (event === EVENT.transfer) {
        if (data.resourceType !== 'energy') continue;
        const target = find(data.targetId);
        // A withdrawal is logged as a transfer from the structure to the creep.
        if (isPool(target)) poolIn[target.room] = (poolIn[target.room] || 0) + data.amount;
        if (isPool(actor)) poolIn[actor.room] = (poolIn[actor.room] || 0) - data.amount;
        if (target?.type === 'terminal') terminalIn[target._id] = (terminalIn[target._id] || 0) + data.amount;
        if (actor?.type === 'terminal') terminalIn[actor._id] = (terminalIn[actor._id] || 0) - data.amount;
        if (actor?.type === 'link' && target?.type === 'link') lost.links += Math.ceil(data.amount * LINK_LOSS_RATIO);
        continue;
      }
      if (!ours(actor)) continue;
      if (event === EVENT.harvest && sources.has(data.targetId)) totals.harvested += data.amount;
      else if (event === EVENT.upgrade) {
        totals.controller += data.energySpent;
        if (actor && actor.type === 'creep' && roleOf(actor) === 'upgrader') upgraders.energy += data.energySpent;
      } else if (event === EVENT.build) totals.built += data.energySpent ?? data.amount;
      else if (event === EVENT.repair) totals.repaired += data.energySpent;
      else if ((event === EVENT.attack || event === EVENT.heal) && actor?.type === 'tower') lost.towers += TOWER_ENERGY_COST;
    }

    const spent = {}; // by room
    const charge = (creep, cost) => {
      spent[creep.room] = (spent[creep.room] || 0) + cost;
      roles[roleOf(creep)] = (roles[roleOf(creep)] || 0) + cost;
      totals.bodies += cost;
      add(byName, creep.name, cost);
    };
    for (const o of current) {
      const old = before.get(o._id);
      if (o.type === 'creep' && ours(o)) {
        const cost = old ? renewalCost(old, o) : bodyCost(partsOf(o));
        if (cost) charge(o, cost);
        if (!o.spawning && roleOf(o) === 'upgrader') upgraders.work += o.body.filter((p) => p.type === 'work').length;
      } else if (o.type === 'tombstone' && !old && ours(o)) totals.recovered += corpseEnergy(o);
      else if (o.type === 'terminal' && old && ours(o)) lost.terminals += energyOf(old) + (terminalIn[o._id] || 0) - energyOf(o);
    }

    // A spawn makes 1 energy in a tick where, after all actions, the spawns and extensions of its room hold under 300.
    const pools = {};
    for (const o of before.values()) if (isPool(o)) pools[o.room] = (pools[o.room] || 0) + energyOf(o);
    for (const o of current) {
      if (o.type === 'spawn' && ours(o) && (pools[o.room] || 0) + (poolIn[o.room] || 0) - (spent[o.room] || 0) < SPAWN_CAPACITY) totals.free++;
    }

    // A pile loses ceil(amount / 1000) a tick, which is ceil(left / 999) from what is left. A pile made by an
    // expiring tombstone or ruin does not decay in that tick.
    const expired = new Set([...before.values()].filter((o) => (o.type === 'tombstone' || o.type === 'ruin') && !now.has(o._id)).map(at));
    const placeOf = placer(current);
    const decayed = (pile, amount) => {
      totals.decayed += amount;
      add(decayedIn, pile.room, amount);
      decayedAt[placeOf(pile)] += amount;
    };
    for (const o of current) {
      if (isEnergyDrop(o) && !(expired.has(at(o)) && !before.has(o._id))) decayed(o, Math.ceil(o.energy / 999));
    }
    for (const o of before.values()) if (isEnergyDrop(o) && o.energy === 1 && !now.has(o._id)) decayed(o, 1);
    before = now;
  }

  // Where the energy has gone since the start.
  const used = () => ({
    controller: totals.controller,
    // Less the energy that was never harvested, and what dead creeps gave back.
    creeps: totals.bodies - freeAtStart - totals.free - totals.recovered,
    built: totals.built,
    repaired: totals.repaired,
    decayed: totals.decayed,
    stored: storedIn([...before.values()]) - start,
  });

  /** Call with `Memory.creeps` after every tick: it says which room a creep works in. @param {Record<string, any>} [creeps] */
  function note(creeps) {
    for (const [name, memory] of Object.entries(creeps || {})) if (memory?.room && !roomOf.has(name)) roomOf.set(name, memory.room);
  }

  /** The bodies and renewals of the creeps that work in `room`, and what decayed there. @param {string} room */
  function inRoom(room) {
    let cost = 0;
    for (const [name, amount] of byName) if (roomOf.get(name) === room) cost += amount;
    return { cost, decayed: decayedIn.get(room) || 0 };
  }

  return { tick, note, inRoom, used, totals, decayedAt, lost, roles, upgraders, freeAtStart };
}

/** The share of the upgraders' WORK that upgraded, or undefined without any. @param {{ energy: number, work: number }} upgraders */
const upgraderUse = ({ energy, work }) => (work ? Number((energy / work).toFixed(3)) : undefined);

const perTick = (values, ticks) => Object.fromEntries(Object.entries(values).map(([key, value]) => [key, Number((value / ticks).toFixed(2))]));

/**
 * `spent`, `decayedAt` (the parts of `spent.decayed`), `upgraderUse` and `roleCost` of a run of `ticks` ticks: energy per tick. `roleCost` has the bodies and
 * renewals of each role, before the free energy of the spawns and what dead creeps gave back, which `spent.creeps` is less.
 */
function spendingResult(spending, ticks) {
  const use = upgraderUse(spending.upgraders);
  return { spent: perTick(spending.used(), ticks), decayedAt: perTick(spending.decayedAt, ticks), ...(use !== undefined && { upgraderUse: use }), roleCost: perTick(spending.roles, ticks) };
}

/**
 * `keeperPerTick` of a run of `ticks` ticks in which `mined` energy was harvested in the keeper room `room`: that, the cost of
 * the creeps of the room and what decayed there, energy per tick. The cost is gross, like `roleCost`.
 */
const keeperResult = (spending, room, mined, ticks) => perTick({ mined, ...spending.inRoom(room) }, ticks);

/** A function that reads the objects of `rooms`, and the event logs of those that had creeps at the last read. */
function roomReader(server, rooms) {
  const { db, env } = server.common.storage;
  let busy = [];
  return async () => {
    const objects = await db['rooms.objects'].find({ room: { $in: rooms } });
    // A room keeps its last log while nothing happens in it, so only rooms with creeps are read.
    const logs = busy.length ? await env.hmget(env.keys.ROOM_EVENT_LOG, busy) : [];
    busy = [...new Set(objects.filter((o) => o.type === 'creep').map((o) => o.room))];
    return { objects, events: logs.flatMap((log) => JSON.parse(log || '[]')) };
  };
}

module.exports = { BODY_COST, SPAWN_CAPACITY, SPAWN_START, SPAWN_RENEW_RATIO, CREEP_SPAWN_TIME, CREEP_LIFE_TIME, LINK_LOSS_RATIO, TOWER_ENERGY_COST, NEAR, EVENT, bodyCost, energyOf, isPool, roleOf, storedIn, corpseEnergy, createSpending, upgraderUse, spendingResult, keeperResult, roomReader };
