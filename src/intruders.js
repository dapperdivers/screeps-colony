// Who came into the rooms we can see, in Memory.intruders: the last MAX visits, newest last. It only writes down; nothing
// decides by it, so it can't change what the colony does. The Live workflow shows it in issue #48, without the names.
//   room       where; from and to: Game.time of the first and the last tick they were seen, or a creep of ours was lost
//   npc        the game's own creeps, most at once; player: those of players, most at once
//   owners     names of those players, MAX_OWNERS at most. Other players choose them: only ever log them with console.log
//   attack     working parts of all of them, most at once; the same for ranged, heal and claim
//   boosted    true once one had a boosted part
//   hurt       true once a player's creep had hit one of ours there (hurtBy of fighter.js, so only in neighbor rooms)
//   ttl        ticks the longest-lived one had left when last seen
//   lost       what we lost there, if anything: our creeps by role, and in the neighbor rooms we mine
//                reservation  times our reservation of the room ended and stayed away for LAPSE_GAP ticks in a row
//                unreservedTicks  ticks without our reservation in those lapses, from their start on
//                minerTicks   ticks in which an open source had no miner beside it, counted once it had none for MINER_GAP
//                             ticks in a row. Summed over the sources, so it can be larger than `to - from`
//              Where the miner of the source was in those ticks, adding up to minerTicks:
//                noMiner      none was alive for it
//                minerSpawning  one was still in the spawn
//                minerWalking   one was on its way; minerStuck is the part of these in which it had stood on one tile for
//                             STUCK ticks or more
//                minerUnknown   not recorded: ticks counted by the code before these keys
//              And for the ticks of noMiner what the spawn of the home did, adding up to noMiner: `behind` and the role it
//              was building or waited to pay for (behindUpgrader), behindRenewing or behindNothing
//              With npc and player at 0 nobody saw what brought it about
// A player's creeps that only pass through, without any of the four parts, count only in rooms of ours, and in a room we
// mine while they stand beside a source with a working WORK part. A room we mine has a row in Memory.stats.totals.remote.
// Memory.unmined[room][source] = { at, noted }: the last tick with a miner beside the source or the room closed, and the
// ticks since then that are written down already. In a gap also: seen, the last tick counted; parts, the counts above
// not yet written down; tile and still, where its walking miner stands and since when.
const totals = require('totals');

const MAX = 20;
const MAX_OWNERS = 5;
const GAP = 100; // ticks without a sight of anybody after which the next one is a new visit
const MINER_GAP = 100;
const LAPSE_GAP = 50; // a shorter lapse is the handover from one reserver to the next (#343)
const STUCK = 10;
// The parts of minerTicks that say where the miner was.
const PLACES = ['noMiner', 'minerSpawning', 'minerWalking', 'minerUnknown'];
const INVADER = 'Invader';
const KEEPER = 'Source Keeper'; // they never leave their rooms
/** @type {Record<string, BodyPartConstant>} */
const PARTS = { attack: 'attack', ranged: 'ranged_attack', heal: 'heal', claim: 'claim' };

/** @param {Creep} creep */
const dangerous = (creep) => Object.values(PARTS).some((part) => creep.getActiveBodyparts(part) > 0);

// The tick of the last run. A reservation that ended after it hasn't been written down; after a global reset: one tick.
/** @type {number | undefined} */
let ran;

// What each home's Memory.remote says about a room.
/** @param {string} room */
const recordsOf = (room) => Object.values(Memory.remote || {}).map((rooms) => rooms?.[room]).filter(Boolean);

const mined = () => Memory.stats?.totals?.remote || {};

// Whether a player's creep takes from a source of a room we mine.
/**
 * @param {Creep} creep
 * @param {string} room
 */
const harvests = (creep, room) => Boolean(mined()[room]) && creep.owner.username !== INVADER && creep.getActiveBodyparts('work') > 0
  && recordsOf(room).some((record) => Object.values(record.sources || {})
    .some(({ x, y }) => Math.max(Math.abs(creep.pos.x - x), Math.abs(creep.pos.y - y)) <= 1));

// The visit going on in a room, or a new one.
/**
 * @param {any[]} visits
 * @param {string} room
 * @param {number} [from] when a new one started
 */
function visitIn(visits, room, from = Game.time) {
  const last = visits.filter((v) => v.room === room).pop();
  if (last && Game.time <= last.to + GAP) return last;
  const visit = { room, from, to: Game.time, npc: 0, player: 0, owners: [], attack: 0, ranged: 0, heal: 0, claim: 0, ttl: 0 };
  visits.push(visit);
  return visit;
}

/**
 * @param {any} visit
 * @param {Creep[]} creeps
 */
function note(visit, creeps) {
  const players = creeps.filter((c) => c.owner.username !== INVADER);
  visit.to = Game.time;
  visit.npc = Math.max(visit.npc, creeps.length - players.length);
  visit.player = Math.max(visit.player, players.length);
  for (const { owner } of players) {
    if (visit.owners.length < MAX_OWNERS && !visit.owners.includes(owner.username)) visit.owners.push(owner.username);
  }
  for (const [key, part] of Object.entries(PARTS)) {
    visit[key] = Math.max(visit[key], creeps.reduce((n, c) => n + c.getActiveBodyparts(part), 0));
  }
  visit.ttl = Math.max(...creeps.map((c) => c.ticksToLive || 0));
  if (creeps.some((c) => c.body.some((p) => p.boost))) visit.boosted = true;
  const records = recordsOf(visit.room);
  if (players.some((c) => records.some((r) => r.hurtBy?.[c.id] > Game.time))) visit.hurt = true;
}

// Adds to what we lost in the visit going on in a room.
/**
 * @param {any[]} visits
 * @param {string} room
 * @param {string} what
 * @param {number} amount
 * @param {number} [from]
 */
function lose(visits, room, what, amount, from) {
  const visit = visitIn(visits, room, from);
  visit.to = Game.time;
  visit.lost = { ...visit.lost, [what]: (visit.lost?.[what] || 0) + amount };
}

// Here and not in totals.begin(): there the records are a tick old, so a reservation held at one tick would seem to end in
// every tick. remote.js has by now set `reserved` of a room it sees to this tick if the reservation is gone.
// A lapse that goes on is counted only while the visit that has it is going on.
/** @param {any[]} visits */
function noteLapses(visits) {
  const since = ran ?? Game.time - 1;
  ran = Game.time;
  for (const name in mined()) {
    if (Game.rooms[name]?.controller?.my) continue; // a claim ends the reservation too
    const reserved = Math.max(0, ...recordsOf(name).map((record) => record.reserved || 0));
    const ticks = Game.time - reserved + 1; // without it, this one included
    if (!reserved || ticks < LAPSE_GAP) continue;
    const before = Math.max(0, since - reserved + 1);
    if (before < LAPSE_GAP) {
      lose(visits, name, 'reservation', 1, reserved);
      lose(visits, name, 'unreservedTicks', ticks);
      continue;
    }
    const last = visits.filter((v) => v.room === name).pop();
    if (last?.lost?.unreservedTicks && Game.time <= last.to + GAP) lose(visits, name, 'unreservedTicks', ticks - before);
  }
}

// Adds the ticks since the last run to the counts of a gap: where the miner of the source is now.
/**
 * @param {any} gap
 * @param {string} home
 * @param {string} room
 * @param {string} source
 */
function count(gap, home, room, source) {
  const ticks = Game.time - (gap.seen ?? Game.time - 1);
  gap.seen = Game.time;
  const parts = (gap.parts ||= {});
  const add = (key) => (parts[key] = (parts[key] || 0) + ticks);
  const own = Object.values(Game.creeps).filter((creep) => {
    const memory = /** @type {any} */ (Memory.creeps?.[creep.name]);
    return memory?.role === 'remoteMiner' && memory.room === room && memory.source === source;
  });
  const walker = own.find((creep) => !creep.spawning);
  if (!walker) {
    delete gap.tile;
    delete gap.still;
    if (own.length > 0) return add('minerSpawning');
    add('noMiner');
    const did = totals.spawnDid(home);
    return add(`behind${did[0].toUpperCase()}${did.slice(1)}`);
  }
  add('minerWalking');
  const { roomName, x, y } = walker.pos;
  const tile = `${walker.name} ${roomName},${x},${y}`;
  if (gap.tile !== tile) {
    gap.tile = tile;
    gap.still = Game.time;
  }
  if (Game.time - gap.still + 1 >= STUCK) add('minerStuck');
}

// Writes the counts of a gap into the visit. What the places don't explain of its minerTicks was counted without them.
/**
 * @param {any[]} visits
 * @param {string} room
 * @param {any} gap
 * @param {number} ticks since the gap began
 */
function writeGap(visits, room, gap, ticks) {
  const from = gap.at + 1;
  lose(visits, room, 'minerTicks', ticks - gap.noted, from);
  for (const [key, amount] of Object.entries(gap.parts)) lose(visits, room, key, /** @type {number} */ (amount), from);
  const { lost } = visitIn(visits, room);
  const unknown = PLACES.reduce((rest, key) => rest - (lost[key] || 0), lost.minerTicks);
  if (unknown > 0) lose(visits, room, 'minerUnknown', unknown);
  gap.noted = ticks;
  gap.parts = {};
}

/** @param {any[]} visits */
function noteEmptySources(visits) {
  const rows = mined();
  const gaps = Memory.unmined || {};
  for (const { room, id, empty } of totals.minerPosts()) {
    if (!(rows[room]?.mined > 0)) continue; // its first miner hasn't arrived
    const sources = (gaps[room] ||= {});
    if (!empty) {
      sources[id] = { at: Game.time, noted: 0 };
      continue;
    }
    const gap = (sources[id] ||= { at: Game.time - 1, noted: 0 });
    count(gap, rows[room].home, room, id);
    const ticks = Game.time - gap.at;
    if (ticks >= MINER_GAP) writeGap(visits, room, gap, ticks);
  }
  for (const room in gaps) {
    if (!rows[room]) delete gaps[room];
  }
  if (Object.keys(gaps).length > 0) Memory.unmined = gaps;
  else delete Memory.unmined;
}

// No key in Memory until there is something to say.
/** @param {any[]} visits */
function save(visits) {
  if (visits.length > 0) Memory.intruders = visits.slice(-MAX);
}

// Once per tick, after the creeps: by then remote.js has written down who hurt us.
function run() {
  const visits = Array.isArray(Memory.intruders) ? Memory.intruders : [];
  for (const name in Game.rooms) {
    const room = Game.rooms[name];
    const ours = Boolean(room.controller && room.controller.my);
    const creeps = room.find(FIND_HOSTILE_CREEPS).filter((c) => c.owner.username !== KEEPER && (ours || dangerous(c) || harvests(c, name)));
    if (creeps.length > 0) note(visitIn(visits, name), creeps);
  }
  for (const { stood, role = 'unknown' } of totals.losses()) {
    if (!stood) continue;
    lose(visits, stood, role, 1);
  }
  // Saved before the rest, so that an error there can't cost a visit.
  save(visits);
  noteLapses(visits);
  noteEmptySources(visits);
  save(visits);
}

module.exports = { run };
