// Who came into the rooms we can see, in Memory.intruders: the last MAX visits, newest last. It only writes down; nothing
// decides by it, so it can't change what the colony does. The Live workflow shows it in issue #48, without the names.
//   room       where; from and to: Game.time of the first and the last tick they were seen, or a creep of ours was lost
//   npc        the game's own creeps, most at once; player: those of players, most at once
//   owners     names of those players, MAX_OWNERS at most. Other players choose them: only ever log them with console.log
//   attack     working parts of all of them, most at once; the same for ranged, heal and claim
//   boosted    true once one had a boosted part
//   hurt       true once a player's creep had hit one of ours there (hurtBy of fighter.js, so only in neighbor rooms)
//   ttl        ticks the longest-lived one had left when last seen
//   lost       our creeps lost there by role, if any. With npc and player at 0 nobody saw what killed them
// A player's creeps that only pass through, without any of the four parts, count only in rooms of ours.
const totals = require('totals');

const MAX = 20;
const MAX_OWNERS = 5;
const GAP = 100; // ticks without a sight of anybody after which the next one is a new visit
const INVADER = 'Invader';
const KEEPER = 'Source Keeper'; // they never leave their rooms
/** @type {Record<string, BodyPartConstant>} */
const PARTS = { attack: 'attack', ranged: 'ranged_attack', heal: 'heal', claim: 'claim' };

/** @param {Creep} creep */
const dangerous = (creep) => Object.values(PARTS).some((part) => creep.getActiveBodyparts(part) > 0);

// The visit going on in a room, or a new one.
/**
 * @param {any[]} visits
 * @param {string} room
 */
function visitIn(visits, room) {
  const last = visits.filter((v) => v.room === room).pop();
  if (last && Game.time <= last.to + GAP) return last;
  const visit = { room, from: Game.time, to: Game.time, npc: 0, player: 0, owners: [], attack: 0, ranged: 0, heal: 0, claim: 0, ttl: 0 };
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
  const records = Object.values(Memory.remote || {}).map((rooms) => rooms?.[visit.room]);
  if (players.some((c) => records.some((r) => r?.hurtBy?.[c.id] > Game.time))) visit.hurt = true;
}

// Once per tick, after the creeps: by then remote.js has written down who hurt us.
function run() {
  const visits = Array.isArray(Memory.intruders) ? Memory.intruders : [];
  const before = visits.length;
  for (const name in Game.rooms) {
    const room = Game.rooms[name];
    const ours = Boolean(room.controller && room.controller.my);
    const creeps = room.find(FIND_HOSTILE_CREEPS).filter((c) => c.owner.username !== KEEPER && (ours || dangerous(c)));
    if (creeps.length > 0) note(visitIn(visits, name), creeps);
  }
  for (const { stood, role = 'unknown' } of totals.losses()) {
    if (!stood) continue;
    const visit = visitIn(visits, stood);
    visit.to = Game.time;
    visit.lost = { ...visit.lost, [role]: (visit.lost?.[role] || 0) + 1 };
  }
  // No key in Memory until there is something to say.
  if (visits.length > before || Memory.intruders) Memory.intruders = visits.slice(-MAX);
}

module.exports = { run };
