// What a home builds and how big its creeps get, one row per controller level: the planner, the spawning and the roles read
// it. Data and lookups only, and it requires no other module. A room reads the row of its own level, so two homes differ.

/**
 * @typedef {object} Row
 * @property {number} extensions as many as get a site, if the level allows them
 * @property {number} poorExtensions the same where the neighbors offer little (remote.poorNeighbors)
 * @property {'' | 'storage' | 'container'} store what stands on the hub's tile: income goes there, or to the upgraders
 * @property {'spawn' | 'spot'} hub what the store stands beside: the spawn, or the upgraders, who then draw from it
 * @property {boolean} filler whether one creep fills spawn, extensions and towers from the store
 * @property {('hub' | 'spot' | 'source')[]} links in the order they are built, as many as the level allows: beside the store, beside the
 *   upgraders, and beside the source that is the farthest from the store
 * @property {boolean} roads on the way from the store to its nearest source without a link, whose haulers then get fewer MOVE
 * @property {number} builderUnits of [WORK, 2 CARRY, 2 MOVE] in one builder at most
 * @property {number} minerWork WORK in one miner at home: 5 empty a source
 * @property {number} upgraderWork WORK in one upgrader at most
 * @property {number} upgraderCarry its CARRY: a second one where it passes energy on from the link
 */

// Levels 4 to 6 keep the ten extensions of level 3: more cost energy that the controller needs more. Ten more at level 4
// did not pay back (#45). Over thirty, ten gave 8.8% more at level 5 (40,000 ticks); over forty, 0.1% more at level 6
// (60,000 ticks from level 6, the forty built for free), at half as many actions again (#73).
// Where the neighbors offer little, seven are enough from level 3 on: +13.7% on the poor maps, where the income is too
// small to pay for more soon. Everywhere it lost 4.8% (#99).
/** @type {Pick<Row, 'store' | 'hub' | 'filler' | 'links' | 'roads' | 'builderUnits'>} */
const PLAIN = { store: '', hub: 'spawn', filler: false, links: [], roads: false, builderUnits: 3 };
/** @type {typeof PLAIN} */
const BASE = { store: 'storage', hub: 'spawn', filler: true, links: ['hub', 'spot', 'source'], roads: true, builderUnits: 4 };
// Nothing new is built from level 7 on, but what stands goes on working.
/** @type {typeof PLAIN} */
const KEEP = { ...PLAIN, filler: true };
/** @type {Record<number, Row>} */
const LEVELS = {
  1: { ...PLAIN, extensions: 0, poorExtensions: 0, minerWork: 5, upgraderWork: 8, upgraderCarry: 1 },
  2: { ...PLAIN, extensions: 5, poorExtensions: 5, minerWork: 5, upgraderWork: 8, upgraderCarry: 1 },
  3: { ...PLAIN, extensions: 10, poorExtensions: 7, minerWork: 5, upgraderWork: 8, upgraderCarry: 1 },
  4: { ...PLAIN, extensions: 10, poorExtensions: 7, minerWork: 5, upgraderWork: 8, upgraderCarry: 1 },
  5: { ...BASE, extensions: 20, poorExtensions: 15, minerWork: 5, upgraderWork: 12, upgraderCarry: 2 },
  6: { ...BASE, extensions: 30, poorExtensions: 20, minerWork: 5, upgraderWork: 15, upgraderCarry: 2 },
  7: { ...KEEP, extensions: 50, poorExtensions: 50, minerWork: 5, upgraderWork: 8, upgraderCarry: 1 },
  8: { ...KEEP, extensions: 60, poorExtensions: 60, minerWork: 5, upgraderWork: 8, upgraderCarry: 1 },
};

/** @param {number} [level] a controller's; the first row for a room without one */
const at = (level) => LEVELS[level] || LEVELS[1];

/** @param {Room} room */
const of = (room) => at(room.controller?.level);

module.exports = { LEVELS, at, of };
