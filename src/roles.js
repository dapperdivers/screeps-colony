// What each creep does. Miners and upgraders park; the others alternate: fill up, then spend.
// Each role's behavior is in its own role.<name>.js.
const remote = require('remote');
const renew = require('renew');
const delivery = require('delivery');
const miner = require('role.miner');
const hauler = require('role.hauler');
const upgrader = require('role.upgrader');
const builder = require('role.builder');
const harvester = require('role.harvester');
const claimer = require('role.claimer');
const boost = require('boost');
const mineral = require('role.mineral');
const dismantler = require('role.dismantler');
const settler = require('role.settler');
const carrier = require('role.carrier');
const explorer = require('role.explorer');

/** @param {Creep} creep */
function run(creep) {
  if (creep.memory.role === 'miner') return miner.run(creep);
  if (creep.memory.role === 'upgrader') return upgrader.run(creep);
  if (creep.memory.role === 'claimer') return claimer.run(creep);
  if (creep.memory.role === 'dismantler') return dismantler.run(creep);
  if (creep.memory.role === 'settler') return settler.run(creep);
  if (creep.memory.role === 'carrier') return carrier.run(creep);
  if (creep.memory.role === 'explorer') return explorer.run(creep);
  if (['mineral', 'mineralHauler'].includes(creep.memory.role)) return mineral.run(creep);
  // Before `working`, which counts energy only.
  if (creep.memory.role === 'hauler' && boost.carry(creep)) return;
  if (creep.memory.working && creep.store[RESOURCE_ENERGY] === 0) creep.memory.working = false;
  if (!creep.memory.working && creep.store.getFreeCapacity() === 0) creep.memory.working = true;

  if (renew.run(creep)) return;
  if (delivery.standAside(creep)) return;
  if (remote.ROLES.includes(creep.memory.role)) return remote.act(creep) || hauler.haul(creep);
  if (creep.memory.role === 'hauler') return creep.memory.working ? hauler.haul(creep) : hauler.collect(creep);
  if (creep.memory.role === 'builder') return builder.run(creep);
  return harvester.run(creep);
}

module.exports = { run };
