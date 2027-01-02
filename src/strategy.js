// What a home builds and how big its creeps get, one row per controller level: the planner, the spawning and the roles read
// it. Data and lookups only, and it requires no other module. A room reads the row of its own level, so two homes differ.

/**
 * @typedef {object} Row
 * @property {number} extensions as many as get a site, if the level allows them
 * @property {number} poorExtensions the same where the neighbors offer little (remote.poorNeighbors)
 * @property {number} sharedExtensions `extensions` with several rooms, in a colony that isn't crowded (remote.extensions)
 * @property {number} sharedPoorExtensions `poorExtensions` there
 * @property {number} crowdedExtensions `extensions` in a crowded colony where CPU is the limit (remote.cramped)
 * @property {number} crowdedPoorExtensions `poorExtensions` there
 * @property {number} minerWork WORK in one miner at home: 5 empty a source
 * @property {number} upgraderWork WORK in one upgrader at most
 * @property {boolean} fullLoads whether haulers and miners wait for a full load, with several rooms of ours and a low bucket (remote.savesActions)
 */

// Levels 4 to 6 keep the ten extensions of level 3: more cost energy that the controller needs more. Ten more at level 4
// did not pay back (#45). Over thirty, ten gave 8.8% more at level 5 (40,000 ticks); over forty, 0.1% more at level 6
// (60,000 ticks from level 6, the forty built for free), at half as many actions again (#73).
// Where the neighbors offer little, seven are enough from level 3 on: +13.7% on the poor maps, where the income is too
// small to pay for more soon. Everywhere it lost 4.8% (#99).
// With three rooms at 20 CPU the CPU can be the limit, and bigger creeps then leave some for sources that lay idle: 26 (at
// level 4 the 20 the game allows) beat 18 there, also beside poor neighbors (#307). Where it isn't, they are only a cost:
// built in every colony of three rooms they lost 9.1% on wide map 3 and 6.7% on deep poor map 3. So the crowded numbers
// count only once the brake on the neighbors' crews has kept a source idle for a while (remote.cramped).
// Level 7 allows 50 and level 8 60. One room builds them: there they pay back. With several rooms they don't (#388,
// 20,000 ticks, a first home that has just reached the level, maps 1 to 3). Two rooms at level 7: ten gave 16.9% more
// than 50 and 6.0% more than 26, at the same energy per tick in the last 10,000. Two rooms at level 8: 26 gave 8.8% more
// than 60. Ten gave 11.7%, but 0.23 per tick less, so 26 pass them about 99,000 ticks later: that is close. Three rooms
// with the big crews: 26 gave 6.5% more than 50 at level 7 and 5.0% more than 60 at level 8, at about the same energy
// per tick. Before the big crews, at level 7: 26 gave 13.3% more than 50 and 2.4% more than ten, which earned 3.8 per
// tick less at the end.
/** @type {Record<number, Row>} */
const LEVELS = {
  1: { extensions: 0, poorExtensions: 0, sharedExtensions: 0, sharedPoorExtensions: 0, crowdedExtensions: 0, crowdedPoorExtensions: 0, minerWork: 5, upgraderWork: 8, fullLoads: true },
  2: { extensions: 5, poorExtensions: 5, sharedExtensions: 5, sharedPoorExtensions: 5, crowdedExtensions: 5, crowdedPoorExtensions: 5, minerWork: 5, upgraderWork: 8, fullLoads: true },
  3: { extensions: 10, poorExtensions: 7, sharedExtensions: 10, sharedPoorExtensions: 7, crowdedExtensions: 10, crowdedPoorExtensions: 7, minerWork: 5, upgraderWork: 8, fullLoads: true },
  4: { extensions: 10, poorExtensions: 7, sharedExtensions: 10, sharedPoorExtensions: 7, crowdedExtensions: 26, crowdedPoorExtensions: 26, minerWork: 5, upgraderWork: 8, fullLoads: true },
  5: { extensions: 10, poorExtensions: 7, sharedExtensions: 10, sharedPoorExtensions: 7, crowdedExtensions: 26, crowdedPoorExtensions: 26, minerWork: 5, upgraderWork: 8, fullLoads: true },
  6: { extensions: 10, poorExtensions: 7, sharedExtensions: 10, sharedPoorExtensions: 7, crowdedExtensions: 26, crowdedPoorExtensions: 26, minerWork: 5, upgraderWork: 8, fullLoads: true },
  7: { extensions: 50, poorExtensions: 50, sharedExtensions: 10, sharedPoorExtensions: 7, crowdedExtensions: 26, crowdedPoorExtensions: 26, minerWork: 5, upgraderWork: 8, fullLoads: true },
  8: { extensions: 60, poorExtensions: 60, sharedExtensions: 26, sharedPoorExtensions: 26, crowdedExtensions: 26, crowdedPoorExtensions: 26, minerWork: 5, upgraderWork: 8, fullLoads: true },
};

/** @param {number} [level] a controller's; the first row for a room without one */
const at = (level) => LEVELS[level] || LEVELS[1];

/** @param {Room} room */
const of = (room) => at(room.controller?.level);

module.exports = { LEVELS, at, of };
