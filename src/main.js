// Entry point: Screeps calls loop() once per tick.
const spawning = require('spawning');
const roles = require('roles');
const defense = require('defense');
const planner = require('planner');
const recovery = require('recovery');
const remote = require('remote');
const settle = require('settle');
const stats = require('stats');
const situation = require('situation');
const market = require('market');
const forget = require('forget');
const stay = require('stay');
const totals = require('totals');
const scouting = require('scouting');
const intruders = require('intruders');
const outpost = require('outpost');
const hauler = require('role.hauler');

module.exports.loop = function () {
  // Before the memory of the dead is deleted: it counts the creeps we lost.
  guard('totals', () => totals.begin());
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
    guard('outpost', () => outpost.run(room));
    guard('settle', () => settle.run(room));
    guard('market', () => market.run(room));
    guard('spawning', () => spawning.run(room));
    if (Game.time % 50 === 0) guard('planner', () => planner.run(room));
  }
  // After every room: a check that is being read goes first.
  guard('prices', () => market.look());
  guard('scouting', () => scouting.run());
  for (const name in Game.creeps) {
    // In a guard of its own: a throw here must not cost the creep its turn.
    guard(name, () => hauler.scoop(Game.creeps[name]));
    let out = false;
    guard(name, () => (out = outpost.act(Game.creeps[name])));
    guard(name, () => out || stay.run(Game.creeps[name]) || recovery.act(Game.creeps[name]) || roles.run(Game.creeps[name]));
  }
  guard('intruders', () => intruders.run());
  guard('totals', () => totals.end());
  guard('stats', () => stats.run());
};

// One broken module must not stop the rest of the colony.
function guard(label, fn) {
  try {
    fn();
  } catch (err) {
    console.log(`ERROR ${label}: ${err.stack || err}`);
    totals.error();
  }
}
