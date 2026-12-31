// The crew that holds a room of source keepers: three creeps that walk as one and kill the keepers beside the sources we
// mine there, one after the other. A keeper stands beside its source, never follows anybody and never heals, and the next
// one comes 300 ticks after the first hit on it. keepers.js orders the crew, mines the room and hands the records in: this
// must not load it or remote.js, or they would load each other.
const totals = require('totals');

const SIZE = 3;
// Each of the three: together they undo the 100 damage a keeper does at range 3, and kill it in 84 ticks (#269).
/** @returns {BodyPartConstant[]} */
const body = () => [MOVE, MOVE, MOVE, MOVE, MOVE, RANGED_ATTACK, RANGED_ATTACK, HEAL, HEAL, HEAL, HEAL, MOVE];
const COST = 1600;
const REACH = 3; // tiles a keeper and our RANGED_ATTACK reach
const ZONE = 4; // tiles around a lair and its source where nobody stays while a keeper is there or about to come
const SPOT = 5; // tiles from its lair within which a keeper takes a source or mineral
const KEEPER = 'Source Keeper';
const INVADER = 'Invader';
const MAX_FOES = 2; // invaders a crew takes on
const MEND = 0.6; // share of its hits below which the crew leaves the fight until all are whole again
const REPATH = 5;
/** @param {any} s a structure */
const isFort = (s) => !s.my && [STRUCTURE_INVADER_CORE, STRUCTURE_TOWER, STRUCTURE_RAMPART].includes(s.structureType);

const range = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const onExit = ({ x, y }) => x === 0 || x === 49 || y === 0 || y === 49;

/** @param {Structure} s */
const isLair = (s) => s.structureType === STRUCTURE_KEEPER_LAIR;
/** @param {Room} room */
const guarded = (room) => room.find(FIND_STRUCTURES).some(isLair);

// Writes down a room without a controller. Only one with lairs gets `lairs` and `mines`, so all who read `sources` of a
// record see nothing there, as in a highway.
/**
 * @param {Room} room
 * @param {any} record Memory.remote of the home, for this room
 */
function look(room, record) {
  const structures = room.find(FIND_STRUCTURES);
  const lairs = structures.filter(isLair);
  if (lairs.length === 0) return;
  if (!record.lairs) {
    record.lairs = {};
    record.mines = {};
    const sources = room.find(FIND_SOURCES);
    const spots = [...sources, ...room.find(FIND_MINERALS)];
    for (const { id, pos } of lairs) {
      const at = spots.filter((s) => range(s.pos, pos) <= SPOT).sort((a, b) => range(a.pos, pos) - range(b.pos, pos))[0];
      if (at) record.lairs[id] = { x: pos.x, y: pos.y, to: { x: at.pos.x, y: at.pos.y } };
    }
    for (const { id, pos } of sources) record.mines[id] = { x: pos.x, y: pos.y };
  }
  if (structures.some(isFort)) record.fort = Game.time;
  else delete record.fort;
  const { foes, alive } = strangers(room);
  // A crew that is here takes on the game's own invaders. While it does, only the miners and haulers leave.
  const fights = foes.length <= MAX_FOES && foes.every((c) => c.owner.username === INVADER) &&
    room.find(FIND_MY_CREEPS).filter((c) => c.memory.role === 'keeper' && c.memory.formed).length >= SIZE;
  delete record.raid;
  delete record.hostile;
  if (foes.length > 0) record[fights ? 'raid' : 'hostile'] = Game.time;
  // Where a keeper has come to rest is where the next one will.
  for (const id in record.lairs) {
    const lair = record.lairs[id];
    const keeper = alive[id];
    if (keeper && range(keeper.pos, lair.to) <= 1) lair.rest = { x: keeper.pos.x, y: keeper.pos.y };
  }
}

// The keepers of a room by lair, and who else there is armed.
/** @param {Room} room */
function strangers(room) {
  /** @type {Record<string, Creep>} */
  const alive = {};
  /** @type {Creep[]} */
  const foes = [];
  for (const c of room.find(FIND_HOSTILE_CREEPS)) {
    if (c.owner.username === KEEPER) alive[c.name.slice('Keeper'.length)] = c;
    else if (c.getActiveBodyparts(ATTACK) + c.getActiveBodyparts(RANGED_ATTACK) > 0) foes.push(c);
  }
  return { alive, foes };
}

// How many ticks each lair's ground is free: 0 with a keeper there, or in a room nobody sees. Once per tick and room.
/** @type {{ tick: number, rooms: Record<string, { free: Record<string, number>, alive: Record<string, Creep>, foes: Creep[] }> }} */
const seen = { tick: -1, rooms: {} };
/**
 * @param {string} name
 * @param {any} record
 */
function watch(name, record) {
  if (seen.tick !== Game.time) Object.assign(seen, { tick: Game.time, rooms: {} });
  if (seen.rooms[name]) return seen.rooms[name];
  const room = Game.rooms[name];
  const { alive, foes } = room ? strangers(room) : { alive: {}, foes: [] };
  /** @type {Record<string, number>} */
  const free = {};
  for (const id in record.lairs) {
    const lair = room && /** @type {any} */ (Game.getObjectById(/** @type {any} */ (id)));
    free[id] = lair && !alive[id] ? lair.ticksToSpawn || 0 : 0;
  }
  return (seen.rooms[name] = { free, alive, foes });
}

// Whether a tile is on the ground of a lair: near it, near its source or on the keeper's way between them.
/**
 * @param {{ x: number, y: number, to: { x: number, y: number } }} lair
 * @param {{ x: number, y: number }} at
 */
const inZone = (lair, at) => range(lair, at) <= ZONE || range(lair.to, at) <= ZONE;

// Makes ways go around the ground of the lairs, but for those in `open`. Rock stays rock.
/**
 * @param {string} name
 * @param {any} record
 * @param {CostMatrix} matrix
 * @param {{ open?: string[], cost?: number, shut?: { x: number, y: number }[] }} [how] shut: nobody goes nearer than REACH to these
 */
function avoid(name, record, matrix, { open = [], cost = 20, shut = [] } = {}) {
  const terrain = Game.map.getRoomTerrain(name);
  const mark = (at, reach, value) => {
    for (let x = Math.max(0, at.x - reach); x <= Math.min(49, at.x + reach); x++) {
      for (let y = Math.max(0, at.y - reach); y <= Math.min(49, at.y + reach); y++) {
        if (terrain.get(x, y) !== TERRAIN_MASK_WALL && matrix.get(x, y) < value) matrix.set(x, y, value);
      }
    }
  };
  for (const id in record.lairs) {
    if (open.includes(id)) continue;
    mark(record.lairs[id], ZONE, cost);
    mark(record.lairs[id].to, ZONE, cost);
  }
  for (const at of shut) mark(at, REACH - 1, 255);
}

// The tiles a keeper crosses from its lair to where it rests: around the rock, which can be a long way.
/**
 * @param {string} name
 * @param {any} lair
 */
function wayOf(name, lair) {
  const from = new RoomPosition(lair.x, lair.y, name);
  const { path } = PathFinder.search(from, { pos: new RoomPosition(lair.rest.x, lair.rest.y, name), range: 0 }, { plainCost: 2, swampCost: 10, maxRooms: 1 });
  return [from, ...path, lair.rest];
}

// The three tiles from which a crew kills the keeper of a lair: at range 3 of where it rests, no nearer to its way, side by
// side, and where it comes into reach as early as can be, because the clock for the next keeper starts with the first hit.
/** @type {Record<string, { rest: string, tiles: { x: number, y: number }[] | null }>} */
const posts = {};
/**
 * @param {string} name
 * @param {any} record
 * @param {string} id the lair's
 * @param {(at: { x: number, y: number }) => boolean} [busy] tiles others walk on, which are taken only if there are no others
 */
function post(name, record, id, busy = () => false) {
  const lair = record.lairs[id];
  if (!lair.rest) return null;
  const rest = `${lair.rest.x},${lair.rest.y}`;
  if (posts[id] && posts[id].rest === rest) return posts[id].tiles;
  const terrain = Game.map.getRoomTerrain(name);
  const way = wayOf(name, lair);
  const others = Object.keys(record.lairs).filter((other) => other !== id).map((other) => record.lairs[other]);
  const good = [];
  for (let x = lair.rest.x - REACH; x <= lair.rest.x + REACH; x++) {
    for (let y = lair.rest.y - REACH; y <= lair.rest.y + REACH; y++) {
      const at = { x, y };
      if (range(at, lair.rest) !== REACH || x < 2 || y < 2 || x > 47 || y > 47 || terrain.get(x, y) === TERRAIN_MASK_WALL) continue;
      if (way.some((w) => range(w, at) < REACH) || others.some((other) => inZone(other, at))) continue;
      // How far the keeper has come when it is in reach. It takes 3 ticks for a tile.
      const met = way.findIndex((w) => range(w, at) <= REACH);
      good.push({ ...at, cost: 3 * (met < 0 ? way.length : met) + (terrain.get(x, y) === TERRAIN_MASK_SWAMP ? 1 : 0) + (busy(at) ? 4 : 0) });
    }
  }
  /** @type {{ cost: number, tiles: { x: number, y: number }[] } | null} */
  let best = null;
  // The first of the three touches the other two.
  for (const middle of good) {
    const beside = good.filter((o) => o !== middle && range(o, middle) === 1);
    for (const [i, a] of beside.entries()) {
      for (const b of beside.slice(i + 1)) {
        const cost = middle.cost + a.cost + b.cost + (range(a, b) > 1 ? 2 : 0);
        if (!best || cost < best.cost) best = { cost, tiles: [middle, a, b].map(({ x, y }) => ({ x, y })) };
      }
    }
  }
  posts[id] = { rest, tiles: best && best.tiles };
  return posts[id].tiles;
}

// The keeper to go for: the one it is at while that lives, then one that is there, then the one that comes next.
/**
 * @param {string} name
 * @param {any} record
 * @param {string[]} guards the lairs whose ground we need
 * @param {string | undefined} current
 * @param {{ x: number, y: number }} from
 */
function target(name, record, guards, current, from) {
  const { free, alive } = watch(name, record);
  if (current && guards.includes(current) && alive[current]) return current;
  const able = guards.filter((id) => record.lairs[id]);
  const cost = (id) => (alive[id] ? 0 : 1000 + free[id]) + range(record.lairs[id], from);
  return able.sort((a, b) => cost(a) - cost(b))[0];
}

const isKeeper = (c) => c.owner.username === KEEPER;
/** @param {Creep[]} crew */
const rested = (crew) => crew.every((c) => !(c.fatigue > 0));

// Heals whoever needs it most: the one a keeper shoots is the one with the fewest hits. Then shoots.
/**
 * @param {Creep[]} crew
 * @param {Creep[]} keepers
 */
function fight(crew, keepers) {
  const front = (c) => Math.min(99, ...keepers.map((k) => range(k.pos, c.pos)));
  for (const creep of crew) {
    const near = crew.filter((c) => c.room.name === creep.room.name && range(c.pos, creep.pos) <= 1);
    const [weak] = near.sort((a, b) => a.hits - b.hits || front(a) - front(b));
    if (weak && (weak.hits < weak.hitsMax || keepers.length > 0)) creep.heal(weak);
    const [enemy] = keepers.filter((k) => range(k.pos, creep.pos) <= REACH).sort((a, b) => Number(isKeeper(a)) - Number(isKeeper(b)) || a.hits - b.hits);
    if (enemy) creep.rangedAttack(enemy);
  }
}

// One step of the crew towards a tile, the first in front and each other one on the heels of the one before it. It only
// steps while all are together and rested: one that walks ahead dies.
/**
 * @param {Creep[]} crew
 * @param {{ x: number, y: number }} to
 * @param {(name: string, matrix: CostMatrix) => void} costCallback
 */
function march(crew, to, costCallback) {
  const { name } = crew[0].room;
  const [first, ...rest] = crew;
  const together = rest.every((c, i) => range(c.pos, crew[i].pos) <= 1);
  if (together && rested(crew)) {
    first.moveTo(new RoomPosition(to.x, to.y, name), { range: 0, reusePath: REPATH, maxRooms: 1, costCallback });
    rest.forEach((c, i) => c.move(c.pos.getDirectionTo(crew[i].pos)));
    return;
  }
  rest.forEach((c, i) => {
    if (range(c.pos, crew[i].pos) > 1) c.moveTo(crew[i].pos, { range: 1, reusePath: 0, maxRooms: 1, costCallback });
  });
}

// Plays a complete crew inside the room.
/**
 * @param {Creep[]} crew always in the same order
 * @param {any} record
 * @param {string[]} guards
 * @param {{ x: number, y: number }} rally where it gathers behind the entrance, out of every keeper's reach
 * @param {(at: { x: number, y: number }) => boolean} busy
 */
function hold(crew, record, guards, rally, busy) {
  const { name } = crew[0].room;
  const { alive, foes } = watch(name, record);
  const { memory } = crew[0];
  fight(crew, [...foes, ...Object.values(alive)]);
  const id = target(name, record, guards, memory.lair, crew[0].pos);
  if (memory.lair !== id) memory.lair = id;
  if (crew.some((c) => c.hits < MEND * c.hitsMax)) memory.mend = true;
  else if (memory.mend && crew.every((c) => c.hits === c.hitsMax)) delete memory.mend;
  const shut = Object.keys(record.lairs).flatMap((other) => {
    const at = alive[other] ? [alive[other].pos] : [];
    return other === id && !at.length && record.lairs[other].rest ? [record.lairs[other].rest] : at;
  });
  const costs = (open) => (room, matrix) => {
    if (room === name) avoid(name, record, matrix, { open, shut });
  };
  const [foe] = foes.sort((a, b) => range(a.pos, crew[0].pos) - range(b.pos, crew[0].pos));
  if (foe && !memory.mend) {
    if (range(foe.pos, crew[0].pos) > REACH) march(crew, foe.pos, costs([]));
    return;
  }
  const tiles = id && !memory.mend && post(name, record, id, busy);
  if (!tiles) {
    // Out of reach first, each by itself: a step or two is enough.
    if (range(crew[0].pos, rally) > 1) march(crew, rally, costs([]));
    return;
  }
  const [middle, ...sides] = tiles;
  if (range(crew[0].pos, middle) > 0) {
    // The last step: the others may already stand where they belong.
    march(crew, middle, costs([id]));
    return;
  }
  const [a, b] = crew.slice(1);
  const swap = range(a.pos, sides[0]) + range(b.pos, sides[1]) > range(a.pos, sides[1]) + range(b.pos, sides[0]);
  [a, b].forEach((c, i) => {
    const to = sides[swap ? 1 - i : i];
    if (range(c.pos, to) > 0) c.moveTo(new RoomPosition(to.x, to.y, name), { range: 0, reusePath: 0, maxRooms: 1, costCallback: costs([id]) });
  });
}

/** @param {Creep[]} crew */
const retire = (crew) => crew.forEach((c) => totals.suicide(c));

module.exports = { SIZE, COST, avoid, body, guarded, hold, inZone, look, onExit, post, range, retire, target, watch };
