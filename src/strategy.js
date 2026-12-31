// What a home builds and how big its creeps get, one row per controller level: the planner, the spawning and the roles read
// it. Data and lookups only, and it requires no other module. A room reads the row of its own level, so two homes differ.

/**
 * @typedef {object} Row
 * @property {number} extensions as many as get a site, if the level allows them
 * @property {number} poorExtensions the same where the neighbors offer little (remote.poorNeighbors)
 * @property {number} keeperExtensions the same in the one home that mines a room of source keepers (keepers.js); 0: none does
 * @property {number} minerWork WORK in one miner at home: 5 empty a source
 * @property {number} upgraderWork WORK in one upgrader at most
 * @property {boolean} fullLoads whether haulers and miners wait for a full load, with several rooms of ours and a low bucket (remote.savesActions)
 */

// Levels 4 to 6 keep the ten extensions of level 3: more cost energy that the controller needs more. Ten more at level 4
// did not pay back (#45). Over thirty, ten gave 8.8% more at level 5 (40,000 ticks); over forty, 0.1% more at level 6
// (60,000 ticks from level 6, the forty built for free), at half as many actions again (#73).
// Where the neighbors offer little, seven are enough from level 3 on: +13.7% on the poor maps, where the income is too
// small to pay for more soon. Everywhere it lost 4.8% (#99).
// A crew that holds a keeper room takes 1,600 capacity, which is 26 (#280).
/** @type {Record<number, Row>} */
const LEVELS = {
  1: { extensions: 0, poorExtensions: 0, keeperExtensions: 0, minerWork: 5, upgraderWork: 8, fullLoads: true },
  2: { extensions: 5, poorExtensions: 5, keeperExtensions: 0, minerWork: 5, upgraderWork: 8, fullLoads: true },
  3: { extensions: 10, poorExtensions: 7, keeperExtensions: 0, minerWork: 5, upgraderWork: 8, fullLoads: true },
  4: { extensions: 10, poorExtensions: 7, keeperExtensions: 0, minerWork: 5, upgraderWork: 8, fullLoads: true },
  5: { extensions: 10, poorExtensions: 7, keeperExtensions: 26, minerWork: 5, upgraderWork: 8, fullLoads: true },
  6: { extensions: 10, poorExtensions: 7, keeperExtensions: 26, minerWork: 5, upgraderWork: 8, fullLoads: true },
  7: { extensions: 50, poorExtensions: 50, keeperExtensions: 50, minerWork: 5, upgraderWork: 8, fullLoads: true },
  8: { extensions: 60, poorExtensions: 60, keeperExtensions: 60, minerWork: 5, upgraderWork: 8, fullLoads: true },
};

/** @param {number} [level] a controller's; the first row for a room without one */
const at = (level) => LEVELS[level] || LEVELS[1];

/** @param {Room} room */
const of = (room) => at(room.controller?.level);

module.exports = { LEVELS, at, of };
