// The road worker builds and repairs the roads that roads.js has planned. It stands beside the route and takes its energy
// from the loaded haulers that pass: fetching it from a pile or container, it would spend its life walking. When to order it.
const economy = require('economy');
const remote = require('remote');
const roads = require('roads');

const MAX_IDLE = 60; // ticks without work before it goes home to be recycled. More than the 50 between two checks.
/** @type {BodyPartConstant[]} */
const UNIT = [WORK, CARRY, CARRY, CARRY, CARRY, MOVE, MOVE]; // 400 energy
const MAX_UNITS = 4;
const REACH = 3; // tiles from which a creep builds and repairs

// Asked only when no miner, hauler or reserver is missing. One worker at most, and none for a few worn tiles.
/**
 * @param {Room} room
 * @returns {{ role: string, body: BodyPartConstant[] } | null}
 */
function next(room) {
  if (!roads.jobsOf(room.name).some((job) => job.build || job.urgent)) return null;
  if (Object.values(Game.creeps).some((c) => c.memory.role === 'roadWorker' && c.memory.home === room.name)) return null;
  const units = Math.min(MAX_UNITS, Math.floor(room.energyCapacityAvailable / 400));
  return { role: 'roadWorker', body: Array.from({ length: units }, () => UNIT).flat() };
}

/** @param {{ x: number, y: number, room: string }} job */
const placeOf = (job) => new RoomPosition(job.x, job.y, job.room);

// The site or the worn road of a job, if it is still there. In a room we can't see, the last check counts.
/** @param {ReturnType<typeof roads.jobsOf>[0]} job */
function targetOf(job) {
  const pos = placeOf(job);
  const site = /** @type {ConstructionSite[]} */ (pos.lookFor(LOOK_CONSTRUCTION_SITES)).find((s) => s.my && roads.isRoad(s));
  const worn = /** @type {Structure[]} */ (pos.lookFor(LOOK_STRUCTURES)).find((s) => roads.isRoad(s) && s.hits < s.hitsMax);
  return site || worn;
}

/** @param {Creep} creep */
function run(creep) {
  const { memory, room } = creep;
  const { home } = memory;
  const away = room.name !== home;
  const jobs = roads.jobsOf(home).filter((job) => job.room === home || !remote.closedTo(home, job.room));
  if (away && remote.closedTo(home, room.name)) return goHome(creep);
  const open = jobs.filter((job) => !Game.rooms[job.room] || targetOf(job));
  const job =
    open.find((j) => j.room + j.x + ',' + j.y === memory.job) ||
    open.filter((j) => j.room === room.name).sort((a, b) => creep.pos.getRangeTo(a.x, a.y) - creep.pos.getRangeTo(b.x, b.y))[0] ||
    open[0];
  if (!job) return retire(creep);
  memory.job = job.room + job.x + ',' + job.y;
  memory.idle = 0;
  drawFromPassing(creep);
  const pos = placeOf(job);
  if (creep.pos.inRangeTo(pos, REACH) && creep.store[RESOURCE_ENERGY] > 0) {
    const target = targetOf(job);
    if (target && 'progress' in target) creep.build(target);
    else if (target) creep.repair(/** @type {Structure} */ (target));
  }
  stand(creep, pos);
}

// A hauler can give and walk in the same tick. One that is emptied turns around for the next load.
/** @param {Creep} creep */
function drawFromPassing(creep) {
  if (creep.store.getFreeCapacity() === 0) return;
  const [hauler] = creep.pos.findInRange(FIND_MY_CREEPS, 1, {
    filter: (c) => c.memory.role === 'remoteHauler' && c.memory.home === creep.memory.home && c.memory.working && !c.memory.renew && c.store[RESOURCE_ENERGY] > 0,
  });
  if (hauler) hauler.transfer(creep, RESOURCE_ENERGY);
}

// Beside the route, where every hauler comes past, but not on it, where it would have to walk around.
/** @param {Creep} creep @param {RoomPosition} pos of the job */
function stand(creep, pos) {
  const { home } = creep.memory;
  const { room } = creep;
  if (room.name !== pos.roomName) return void creep.moveTo(pos, { range: 1, reusePath: 20 });
  const clear = (tile) => !roads.onRoute(home, tile) && !remote.nearExit(tile);
  const beside = [-1, 0, 1].some((dx) => [-1, 0, 1].some((dy) => roads.onRoute(home, /** @type {RoomPosition} */ ({ x: creep.pos.x + dx, y: creep.pos.y + dy, roomName: room.name }))));
  if (creep.pos.inRangeTo(pos, REACH) && beside && clear(creep.pos)) return;
  const spot = room.name === home && economy.dropRing(room);
  const kept = spot ? [economy.dropSpot(room), ...spot.haulers, ...spot.places] : [];
  const free = economy
    .openAround(room, pos)
    .filter((t) => !kept.some((k) => k.x === t.x && k.y === t.y) && t.lookFor(LOOK_CREEPS).every((c) => c.name === creep.name));
  const nearest = (tiles) => tiles.sort((a, b) => creep.pos.getRangeTo(a) - creep.pos.getRangeTo(b))[0];
  const tile = nearest(free.filter(clear));
  if (tile) creep.moveTo(tile, { reusePath: 5 });
  // In a narrow pass every tile may be on a route.
  else if (!creep.pos.inRangeTo(pos, REACH)) creep.moveTo(pos, { range: 2, reusePath: 5 });
}

/** @param {Creep} creep */
function goHome(creep) {
  creep.moveTo(new RoomPosition(25, 25, creep.memory.home), { range: 20, reusePath: 20 });
}

/** @param {Creep} creep */
function retire(creep) {
  const { memory, room } = creep;
  delete memory.job;
  memory.idle = (memory.idle || 0) + 1;
  if (memory.idle <= MAX_IDLE) return;
  if (room.name !== memory.home) return goHome(creep);
  const spawn = economy.workingSpawns(room)[0];
  if (spawn && spawn.recycleCreep(creep) === ERR_NOT_IN_RANGE) creep.moveTo(spawn, { reusePath: 10 });
}

module.exports = { run, next };
