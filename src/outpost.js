// Protects the crew of a far room of ours (far.js) that has no spawn yet. Nothing fights for it there, and the crew can't:
// one small pair of invaders killed all of it (#398). An invader in an owned room ends itself once it finds no creep and no
// spawn there. So the crew steps out by the way it came, the settlers on their way wait outside, and all go on once the room
// is clear. Two guards that go along with the crew cost 2% of the controller energy when nobody comes, so there are none.
// In the room's record (Memory.settle.rooms) this keeps
//   danger     the first tick of armed hostiles there, without a break of BREAK ticks
//   hostile    the last one
//   hurtBy     the players' creeps that have hurt one of ours (fighter.js)
//   raids      crews during which armed hostiles were there, raidAt the crew of the last one (settle.js)
const economy = require('economy');
const far = require('far');
const fighter = require('fighter');
const remote = require('remote');
const situation = require('situation');
const totals = require('totals');
const walk = require('walk');

const LATELY = 3; // ticks without hostiles until the crew goes back
const BREAK = 50; // ticks without hostiles after which the next ones are a new danger
const EDGE = 5; // tiles from the exit to the room at which those on their way wait
const INSIDE = 20; // tiles from the middle of the room outside, at least 4 from its exits, where those that stepped out go

const TRY = { out: false, own: true, safe: 'today' };
const MAX_GUARDS = 2; // fighters of its own that a home orders in one raid

// What 550 can pay against a small melee invader, also a boosted one or one of a pair. The four pairs of fighter.js lose to
// a boosted one in every fight played; the shooter of a pair is left to the safe mode rule.
/** @type {BodyPartConstant[]} */
const GUARD = [TOUGH, TOUGH, TOUGH, TOUGH, TOUGH, MOVE, ATTACK, ATTACK, ATTACK, ATTACK, ATTACK, MOVE];
const GUARD_COST = 550;
/** @param {any} threat @param {number} energy */
const tough = (threat, energy) =>
  threat?.hurt && threat.melee && threat.melee.hits <= 1100 && threat.melee.damage <= 80 && energy >= GUARD_COST ? GUARD : null;

/** @type {Record<string, { tick: number, body: BodyPartConstant[] }>} */
const orders = {};

// Once per tick for a room of ours: who is in it. Only where a crew is at work, as a home defends itself.
/** @param {Room} room */
function run(room) {
  const record = far.records()[room.name];
  if (!record) return;
  const hostiles = room.find(FIND_HOSTILE_CREEPS).filter((c) => fighter.threatens(c, record));
  fighter.remember(room, hostiles, record);
  const { defense, protection } = situation.danger(room);
  // An empty tower wants its haulers, and in safe mode nobody is hurt.
  const safe = record.settling ? defense === 'ready' : protection.ticks > 0 || !['none', 'building'].includes(defense);
  if (hostiles.length === 0 || safe) {
    if (!(Game.time <= record.hostile + BREAK)) for (const key of ['danger', 'hostile', 'threat', 'fighters', 'handled']) delete record[key];
    return;
  }
  record.danger = record.danger || Game.time;
  record.hostile = Game.time;
  if (!record.settling) return defend(room, hostiles, record);
  if (record.raidAt !== record.crewAt) {
    record.raids = (record.raids || 0) + 1;
    record.raidAt = record.crewAt;
  }
}

// A young home's own fighter stands in the room some 25 ticks after the order, one from a grown home after 450. Only once
// the home has a miner and a hauler, or a raid could keep it from starting again.
/** @param {Room} room @param {Creep[]} hostiles @param {any} record */
function defend(room, hostiles, record) {
  if (TRY.safe === 'never' && hostiles.every((c) => c.owner.username === 'Invader') && shut(record)) record.handled = Game.time;
  if (!TRY.own) return;
  record.threat = fighter.assess(room, hostiles, record);
  const crew = Object.values(Game.creeps).filter((c) => c.memory.base === room.name || c.memory.guards === room.name);
  const guards = crew.filter((c) => c.memory.guards && record.threat && fighter.suits(c, record.threat));
  if (guards.length > 0) return void (record.handled = Game.time);
  if (record.fighters >= MAX_GUARDS || !['miner', 'hauler'].every((role) => crew.some((c) => c.memory.role === role))) return;
  // With the crew outside nobody fills the extensions, so only what can be paid now.
  const now = fighter.wanted(record, room.energyAvailable);
  const body = now || (!TRY.out && fighter.wanted(record, economy.reachableCapacity(room))) || tough(record.threat, economy.reachableCapacity(room));
  if (!body) return;
  orders[room.name] = { tick: Game.time, body };
  record.handled = Game.time;
}

// What the spawn of a raided young home does: orders a fighter, or nothing that would be born into the raid (`waits`).
/** @param {Room} room */
function order(room) {
  const record = far.records()[room.name];
  const own = orders[room.name];
  if (!record || record.settling) return { body: null, waits: false };
  return { body: own && own.tick === Game.time ? own.body : null, waits: TRY.out && shut(record) };
}

/** @param {Room} room */
function ordered(room) {
  const record = far.records()[room.name];
  record.fighters = (record.fighters || 0) + 1;
}

// A fighter of a young home. After the raid its energy goes back into the spawn: the next one comes long after its life.
/** @param {Creep} creep */
function guard(creep) {
  const name = creep.memory.guards;
  const record = far.records()[name] || {};
  const spawn = Game.rooms[name] && economy.mainSpawn(Game.rooms[name]);
  if (creep.room.name !== name) creep.moveTo(new RoomPosition(25, 25, name), { range: 20 });
  else if (record.hostile || !spawn) fighter.fight(creep, record);
  else if (totals.recycle(spawn, creep) === ERR_NOT_IN_RANGE) creep.moveTo(spawn);
  return true;
}

// Whether the room is left to the hostiles for now. Not for longer than a creep lives: one that stays, or a player who sends
// the next in time, must not keep the room unsettled for good.
/** @param {any} record */
const shut = (record) => Game.time <= record.hostile + LATELY && Game.time < record.danger + CREEP_LIFE_TIME;

// Steps out of the room, or waits outside. Runs before the creep's role; true when that is all for this tick.
/** @param {Creep} creep */
function act(creep) {
  if (creep.spawning) return false;
  const { memory, room } = creep;
  if (memory.guards) return guard(creep);
  // One that has arrived keeps only `settles`, and once it is settled, or born there, `base` (stay.js).
  const name = memory.settles || (TRY.out && memory.base);
  const record = name && far.records()[name];
  if (!record) return false;
  const outside = record.way?.[record.way.length - 2];
  if (!outside || !remote.owned(name) || !shut(record)) return back(creep);
  if (room.name !== name && room.name !== outside) return false;
  // On the exit the game would carry it back in. Farther inside it makes room for the next one.
  if (room.name === name || (memory.out && edge(creep.pos, name) < EDGE - 1)) {
    memory.out = true;
    walk.stuck(creep); // only counts, so that it walks around what stands in its way
    walk.step(creep, outside, { pos: new RoomPosition(25, 25, outside), range: INSIDE }, record.way);
    return true;
  }
  return memory.out || (!remote.nearExit(creep.pos) && edge(creep.pos, name) <= EDGE);
}

// It goes on as its role does: stay.js brings back who had arrived.
/** @param {Creep} creep */
function back({ name, memory }) {
  if (!memory.out) return false;
  walk.forget(name);
  for (const key of ['out', 'at', 'stuck']) delete memory[key];
  return false;
}

// Tiles to the side of a creep's room that leads to the room `to`.
/** @param {RoomPosition} pos @param {string} to */
function edge({ x, y, roomName }, to) {
  const exits = Game.map.describeExits(roomName) || {};
  const side = Object.keys(exits).find((key) => exits[key] === to);
  return { 1: y, 3: 49 - x, 5: 49 - y, 7: x }[side] ?? Infinity;
}

module.exports = { run, act, shut, order, ordered, TRY };
