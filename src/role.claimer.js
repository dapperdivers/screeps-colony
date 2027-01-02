// The claimer walks to a room and claims its controller. When to send one is in settle.js.
const far = require('far');
const remote = require('remote');
const scouting = require('scouting');
const totals = require('totals');

/** @type {BodyPartConstant[]} */
const BODY = [CLAIM, MOVE]; // 650 energy
// Claimers in a row that never arrived before settle.js leaves a room alone for a while. A refused claim counts as all.
const MAX_CLAIMERS = 3;

/** @param {Creep} creep */
function run(creep) {
  const { home, room } = creep.memory;
  const { controller } = creep.room;
  const there = creep.room.name === room && controller;
  // Done, or somebody else was faster: it is of no more use, and while it lives no other one is sent.
  if (remote.owned(room) || (there && controller.owner)) return void totals.suicide(creep);
  const record = far.of(home, room);
  // Somebody else reserved a far room since the last look: it is left to them.
  if (record && there && controller.reservation && controller.reservation.username !== creep.owner?.username) {
    scouting.look(creep.room);
    return void totals.suicide(creep);
  }
  if (there && creep.pos.isNearTo(controller)) {
    const result = creep.claimController(controller);
    // The game allows no further room here, and the next claimer would stand here just as long.
    if (result !== ERR_FULL && result !== ERR_GCL_NOT_ENOUGH) return;
    const refused = record || Memory.remote?.[home]?.[room];
    if (refused) Object.assign(refused, { claimers: MAX_CLAIMERS, claimerAt: Game.time });
    return void totals.suicide(creep);
  }
  // Walls closed the way since the last look, or had not been seen from this side.
  if (there && scouting.walled(record ? Memory.scouting?.[room] : Memory.remote?.[home]?.[room])) return void totals.suicide(creep);
  if (there && creep.pos.inRangeTo(controller, 3)) return void creep.moveTo(controller, { range: 1, reusePath: 3, maxRooms: 1 });
  if (record) return far.travel(creep, record, 1);
  // The record of a far room went with the claim.
  if (!Memory.remote?.[home]?.[room]) return void totals.suicide(creep);
  remote.travel(creep, remote.closedTo(home, room) ? -1 : 1);
}

/** @param {string} room @param {number} capacity */
function next(room, capacity) {
  const cost = BODY.reduce((n, part) => n + BODYPART_COST[part], 0);
  return capacity >= cost ? { role: 'claimer', room, body: BODY } : null;
}

module.exports = { run, next, MAX_CLAIMERS };
