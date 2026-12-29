// Entry point: Screeps calls loop() once per tick.
const spawning = require('spawning');
const roles = require('roles');
const defense = require('defense');
const planner = require('planner');
const recovery = require('recovery');
const remote = require('remote');
const roads = require('roads');
const settle = require('settle');
const stats = require('stats');
const situation = require('situation');
const market = require('market');
const forget = require('forget');
const stay = require('stay');

module.exports.loop = function () {
  for (const name in Memory.creeps) {
    if (!Game.creeps[name]) delete Memory.creeps[name];
  }
  // Before the rooms, and also when none is owned: that is when a respawn must clear what the old colony left.
  guard('forget', () => forget.run());
  for (const name in Game.rooms) {
    const room = Game.rooms[name];
    if (!room.controller || !room.controller.my) continue;
    // First, so that everything after it sees the same posture.
    guard('situation', () => situation.assess(room));
    guard('defense', () => defense.run(room));
    guard('recovery', () => recovery.run(room));
    guard('remote', () => remote.run(room));
    guard('settle', () => settle.run(room));
    guard('market', () => market.run(room));
    guard('spawning', () => spawning.run(room));
    if (Game.time % 50 === 0) guard('planner', () => planner.run(room));
    if (Game.time % 50 === 25) guard('roads', () => roads.run(room, () => remote.survey(room), () => remote.shortOfTime(room)));
  }
  for (const name in Game.creeps) {
    guard(name, () => stay.run(Game.creeps[name]) || recovery.act(Game.creeps[name]) || roles.run(Game.creeps[name]));
  }
  guard('stats', () => stats.run());
};

// One broken module must not stop the rest of the colony.
function guard(label, fn) {
  try {
    fn();
  } catch (err) {
    console.log(`ERROR ${label}: ${err.stack || err}`);
  }
}
