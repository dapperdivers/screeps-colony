// What a home builds and how big its creeps get, one row per controller level: the planner, the spawning and the roles read
// it. Data and lookups only, and it requires no other module. A room reads the row of its own level, so two homes differ.

/**
 * @typedef {object} Row
 * @property {number} extensions as many as get a site, if the level allows them
 * @property {number} poorExtensions the same where the neighbors offer little (remote.poorNeighbors)
 * @property {number} minerWork WORK in one miner at home: 5 empty a source
 * @property {number} upgraderWork WORK in one upgrader at most
 * @property {number} crowdedExtensions `extensions` in a crowded colony (remote.crowded), where CPU is the limit
 * @property {number} crowdedPoorExtensions `poorExtensions` there
 * @property {number} crowdedMinerWork `minerWork` there
 * @property {number} crowdedUpgraderWork `upgraderWork` there
 * @property {boolean} evenHaulers whether a remote source's need is split evenly over few haulers there (remote.haulerFor)
 * @property {boolean} farReservers whether a room behind a neighbor is reserved there as soon as its own sources are staffed
 * @property {boolean} fullLoads whether haulers and miners wait for a full load, with several rooms of ours and a low bucket (remote.savesActions)
 */

// Levels 4 to 6 keep the ten extensions of level 3: more cost energy that the controller needs more. Ten more at level 4
// did not pay back (#45). Over thirty, ten gave 8.8% more at level 5 (40,000 ticks); over forty, 0.1% more at level 6
// (60,000 ticks from level 6, the forty built for free), at half as many actions again (#73).
// Where the neighbors offer little, seven are enough from level 3 on: +13.7% on the poor maps, where the income is too
// small to pay for more soon. Everywhere it lost 4.8% (#99).
/** @type {Record<number, Row>} */
const LEVELS = {
  1: {
    extensions: 0, poorExtensions: 0, minerWork: 5, upgraderWork: 8, fullLoads: true,
    crowdedExtensions: 0, crowdedPoorExtensions: 0, crowdedMinerWork: 5, crowdedUpgraderWork: 8, evenHaulers: true, farReservers: true,
  },
  2: {
    extensions: 5, poorExtensions: 5, minerWork: 5, upgraderWork: 8, fullLoads: true,
    crowdedExtensions: 5, crowdedPoorExtensions: 5, crowdedMinerWork: 5, crowdedUpgraderWork: 8, evenHaulers: true, farReservers: true,
  },
  3: {
    extensions: 10, poorExtensions: 7, minerWork: 5, upgraderWork: 8, fullLoads: true,
    crowdedExtensions: 10, crowdedPoorExtensions: 7, crowdedMinerWork: 5, crowdedUpgraderWork: 8, evenHaulers: true, farReservers: true,
  },
  4: {
    extensions: 10, poorExtensions: 7, minerWork: 5, upgraderWork: 8, fullLoads: true,
    crowdedExtensions: 18, crowdedPoorExtensions: 18, crowdedMinerWork: 10, crowdedUpgraderWork: 15, evenHaulers: true, farReservers: true,
  },
  5: {
    extensions: 10, poorExtensions: 7, minerWork: 5, upgraderWork: 8, fullLoads: true,
    crowdedExtensions: 18, crowdedPoorExtensions: 18, crowdedMinerWork: 10, crowdedUpgraderWork: 15, evenHaulers: true, farReservers: true,
  },
  6: {
    extensions: 10, poorExtensions: 7, minerWork: 5, upgraderWork: 8, fullLoads: true,
    crowdedExtensions: 18, crowdedPoorExtensions: 18, crowdedMinerWork: 10, crowdedUpgraderWork: 15, evenHaulers: true, farReservers: true,
  },
  7: {
    extensions: 50, poorExtensions: 50, minerWork: 5, upgraderWork: 8, fullLoads: true,
    crowdedExtensions: 50, crowdedPoorExtensions: 50, crowdedMinerWork: 5, crowdedUpgraderWork: 8, evenHaulers: true, farReservers: true,
  },
  8: {
    extensions: 60, poorExtensions: 60, minerWork: 5, upgraderWork: 8, fullLoads: true,
    crowdedExtensions: 60, crowdedPoorExtensions: 60, crowdedMinerWork: 5, crowdedUpgraderWork: 8, evenHaulers: true, farReservers: true,
  },
};

/** @param {number} [level] a controller's; the first row for a room without one */
const at = (level) => LEVELS[level] || LEVELS[1];

// A crowded colony reads the crowded columns in place of the normal ones. This module can't ask whether it is one.
/**
 * @param {Room} room
 * @param {boolean} [crowded]
 * @returns {Row}
 */
function of(room, crowded = false) {
  const row = at(room.controller?.level);
  if (!crowded) return row;
  return {
    ...row,
    extensions: row.crowdedExtensions,
    poorExtensions: row.crowdedPoorExtensions,
    minerWork: row.crowdedMinerWork,
    upgraderWork: row.crowdedUpgraderWork,
  };
}

module.exports = { LEVELS, at, of };
