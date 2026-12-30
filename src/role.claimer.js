// The claimer walks to a room and claims its controller. When to send one is in settle.js.
const remote = require('remote');
const totals = require('totals');

/** @type {BodyPartConstant[]} */
const BODY = [CLAIM, MOVE]; // 650 energy

/** @param {Creep} creep */
function run(creep) {
  const { home, room } = creep.memory;
  const { controller } = creep.room;
  const there = creep.room.name === room && controller;
  // Done, or somebody else was faster: it is of no more use, and while it lives no other one is sent.
  if (remote.owned(room) || (there && controller.owner)) return void totals.suicide(creep);
  if (there && creep.pos.isNearTo(controller)) return void creep.claimController(controller);
  if (there && creep.pos.inRangeTo(controller, 3)) return void creep.moveTo(controller, { range: 1, reusePath: 3, maxRooms: 1 });
  remote.travel(creep, remote.closedTo(home, room) ? -1 : 1);
}

/**
 * @param {string} room
 * @param {number} capacity
 */
function next(room, capacity) {
  const cost = BODY.reduce((n, part) => n + BODYPART_COST[part], 0);
  return capacity >= cost ? { role: 'claimer', room, body: BODY } : null;
}

module.exports = { run, next };
