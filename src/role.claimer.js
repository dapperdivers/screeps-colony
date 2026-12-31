// The claimer walks to a room and claims its controller. When to send one is in settle.js.
const economy = require('economy');
const far = require('far');
const remote = require('remote');
const scouting = require('scouting');
const totals = require('totals');

/** @type {BodyPartConstant[]} */
const BODY = [CLAIM, MOVE]; // 650 energy, more MOVE only for a long way over swamp (far.js)

/** @param {Creep} creep */
function run(creep) {
  const { home, room } = creep.memory;
  const { controller } = creep.room;
  const there = creep.room.name === room && controller;
  // Done, or somebody else was faster: it is of no more use, and while it lives no other one is sent.
  if (remote.owned(room) || (there && controller.owner)) return void totals.suicide(creep);
  const record = far.of(home, room);
  // Somebody reserved a far room since the last look: it is left to them.
  if (record && there && controller.reservation) {
    scouting.look(creep.room);
    return void totals.suicide(creep);
  }
  if (there && creep.pos.isNearTo(controller)) return void creep.claimController(controller);
  if (there && creep.pos.inRangeTo(controller, 3)) return void creep.moveTo(controller, { range: 1, reusePath: 3, maxRooms: 1 });
  if (record) return far.travel(creep, record, 1);
  // The record of a far room went with the claim.
  if (!Memory.remote?.[home]?.[room]) return void totals.suicide(creep);
  remote.travel(creep, remote.closedTo(home, room) ? -1 : 1);
}

/**
 * @param {string} room
 * @param {number} capacity
 * @param {number} [moves] MOVE parts
 */
function next(room, capacity, moves = 1) {
  const body = [...BODY, ...economy.repeat(MOVE, moves - 1)];
  const cost = body.reduce((n, part) => n + BODYPART_COST[part], 0);
  return capacity >= cost ? { role: 'claimer', room, body } : null;
}

module.exports = { run, next };
