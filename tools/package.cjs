// `npm run lab -- <issue> package <name>`: a package of changes, measured whole and without each of its parts (#275).
// This file decides: what the parts are, what to push and stop next, and what the table says. tools/lab.cjs talks to
// GitHub. Nothing is kept on disk: the branches say how far a package is, so the command can be run again at any time.
// A part is a set of columns of LEVELS in src/strategy.js. `parts` in the variant's lab.json names them, with the value
// that takes each out: { "links": { "links": [] }, "roads": { "roads": null } }. null is the base's value at that level.
// Only cells that the package changes are taken back: those that differ from the base's, and of a column the base lacks
// those that differ from its value at level 1.
// Without `parts`, every column that both tables have and that differs is a part.
const { createHash } = require('crypto');
const { isDeepStrictEqual } = require('util');
const { lastPart } = require('../sim/live.cjs');

// What a package without a lab.json of its own is tried with. At 20,000 ticks the parts of #267 are worth or not as at
// 40,000 (#278), while 10,000 are too few to see what the filler is worth.
const ROUND1 = { from: 'live', ticks: 20000 };
const ROUND2 = { ticks: 40000, starts: [0, 3, 7] };
const FINALISTS = 2;
const HOLD_WAITING = 10; // jobs of the repository that wait, from which the runs without a part are held back
const STILL_BUILDING = 0.5; // energy per tick into construction sites in the last part, over main's
const MINUS = '-minus-';
const LONG = '-long';

/** LEVELS of a src/strategy.js. @param {string} code */
function levelsOf(code) {
  const module = { exports: {} };
  new Function('module', 'exports', 'require', code)(module, module.exports, () => {
    throw new Error('src/strategy.js must not require anything');
  });
  if (!module.exports.LEVELS) throw new Error('src/strategy.js has no LEVELS');
  return module.exports.LEVELS;
}

/**
 * What takes each part out: { part: { level: { column: value } } }.
 * @param {Record<string, any>} base LEVELS of the base
 * @param {Record<string, any>} own LEVELS of the variant
 * @param {Record<string, Record<string, any>>} [named] `parts` of its lab.json
 */
function partsOf(base, own, named) {
  const levels = Object.keys(own).filter((level) => base[level]);
  const columns = [...new Set(levels.flatMap((level) => Object.keys(own[level])))];
  const changed = (level, column) => !isDeepStrictEqual(own[level][column], (column in base[level] ? base[level] : own[levels[0]])[column]);
  const wanted = named || Object.fromEntries(columns.filter((c) => levels.some((l) => c in base[l] && changed(l, c))).map((c) => [c.toLowerCase(), { [c]: null }]));
  const parts = {};
  for (const [part, values] of Object.entries(wanted)) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(part) || part.endsWith(LONG)) throw new Error(`the name of a part is lower-case letters, digits and dashes, without ${LONG} at its end, got ${JSON.stringify(part)}`);
    if (values === null || typeof values !== 'object' || Array.isArray(values)) throw new Error(`the part ${part} must be an object of columns`);
    const out = {};
    for (const level of levels) {
      for (const [column, value] of Object.entries(values)) {
        if (!(column in own[level])) throw new Error(`the part ${part} names ${column}, which src/strategy.js has not at level ${level}`);
        if (value === null && !(column in base[level])) throw new Error(`the part ${part} needs a value for ${column}: the base has none`);
        if (!changed(level, column)) continue;
        const without = value === null ? base[level][column] : value;
        if (!isDeepStrictEqual(own[level][column], without)) (out[level] ||= {})[column] = without;
      }
    }
    if (!Object.keys(out).length) throw new Error(`the part ${part} takes nothing out: the package does not change its columns`);
    parts[part] = out;
  }
  if (!Object.keys(parts).length) throw new Error('the package has no parts: name them in lab.json, or change a column of src/strategy.js that the base has');
  return parts;
}

/** A src/strategy.js without a part. @param {string} code @param {Record<string, any>} without */
const strategyWithout = (code, without) =>
  `${code.trimEnd()}\n\n// The package lab took a part out.\nfor (const [level, row] of Object.entries(${JSON.stringify(without)})) Object.assign(LEVELS[level], row);\n`;

/** The same for the same code, simulator and settings, so that running the command again pushes nothing twice. */
const fingerprint = (...of) => createHash('sha256').update(JSON.stringify(of)).digest('hex').slice(0, 12);

/** The parts of a branch's name after lab/<issue>/. @param {string} package_ @param {string} name */
function kindOf(package_, name) {
  if (name !== package_ && !name.startsWith(`${package_}${MINUS}`) && name !== `${package_}${LONG}`) return null;
  const long = name.endsWith(LONG);
  const short = long ? name.slice(0, -LONG.length) : name;
  return { round: long ? 2 : 1, part: short === package_ ? null : short.slice(package_.length + MINUS.length) };
}

/** The names of all runs a package can have. */
const nameOf = (package_, part, round) => `${package_}${part ? `${MINUS}${part}` : ''}${round === 2 ? LONG : ''}`;

const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length;

/**
 * One side's curve as the mean over the maps, or null unless every map has it.
 * @param {({ step: number, [side: string]: any } | null)[]} curves one per map
 * @param {string} side
 */
function meanCurve(curves, side) {
  const own = curves.map((c) => c && c[side]);
  if (!own.length || !own.every(Boolean)) return null;
  const length = Math.min(...own.map((c) => c.energy.length));
  const at = (key) => Array.from({ length }, (_, i) => mean(own.map((c) => c[key][i])));
  return { step: /** @type {any} */ (curves[0]).step, energy: at('energy'), built: at('built') };
}

/** Energy per tick, of the controllers and of the construction sites, in the last part of a run. */
function lastRates({ step, energy, built }) {
  const ticks = energy.length * step;
  const span = Math.max(step, Math.floor(lastPart(ticks) / step) * step);
  const from = energy.length - 1 - span / step;
  const over = (values) => (values.at(-1) - (from >= 0 ? values[from] : 0)) / span;
  return { energy: over(energy), built: over(built), span };
}

/**
 * When a variant has paid for itself: { at } is the first tick from which it stays at or above main, { projected } where
 * it would if both went on at their last rates, and {} is never.
 */
function payback(main, variant) {
  const last = main.energy.length - 1;
  let first = main.energy.length;
  while (first > 0 && variant.energy[first - 1] >= main.energy[first - 1]) first--;
  if (first <= last) return { at: first === 0 ? 0 : (first + 1) * main.step };
  const gap = main.energy[last] - variant.energy[last];
  const gain = lastRates(variant).energy - lastRates(main).energy;
  return gain > 0 ? { projected: Math.round((last + 1) * main.step + gap / gain) } : {};
}

/** Whether energy still goes into sites at the end, more than main's: then its total says nothing yet. */
const stillBuilding = (main, variant) => lastRates(variant).built - (main ? lastRates(main).built : 0) > STILL_BUILDING;

/**
 * What a run says, or null while it says nothing: the means over its maps.
 * @param {{ curves?: any[], lab?: any }} row
 */
function measured({ curves = [], lab }) {
  const variant = meanCurve(curves, 'variant');
  if (!variant || !lab || (lab.failed || []).length) return null;
  const main = meanCurve(curves, 'main');
  return {
    total: variant.energy.at(-1),
    last: lastRates(variant),
    main: main && { total: main.energy.at(-1), last: lastRates(main) },
    pay: main && payback(main, variant),
    building: stillBuilding(main, variant),
  };
}

const underWay = (state) => state === 'running' || String(state).startsWith('waiting');
/** A run that is over and says nothing, or whose simulator failed. */
const failed = (row) => !underWay(row.state) && (!measured(row) || row.lab.maps.some((m) => !m.pass));

/**
 * What to do next. Never more than that: it names only runs of this package.
 * @param {{ issue: string, name: string, parts: string[], rows: any[], waiting: number, others: boolean }} now `rows` are the package's
 *   runs with { name, state, lab, curves, stale }; `stale` is one of another version of the code. `waiting` counts the
 *   jobs that wait, `others` says that the first round of another issue does.
 * @returns {{ push: { part: string | null, round: number }[], stop: string[], notes: string[], done: boolean }}
 */
function plan({ issue, name, parts, rows, waiting, others }) {
  const by = new Map(rows.map((row) => [row.name, row]));
  const fresh = (part, round) => {
    const row = by.get(nameOf(name, part, round));
    return row && !row.stale ? row : undefined;
  };
  const stop = rows.filter((row) => row.stale && underWay(row.state)).map((row) => row.name);
  const whole = fresh(null, 1);
  if (!whole) return { push: [{ part: null, round: 1 }], stop, notes: [], done: false };
  const minus = parts.map((part) => ({ part, row: fresh(part, 1) }));
  if (failed(whole)) {
    const runs = rows.filter((row) => !row.stale && row !== whole && underWay(row.state)).map((row) => row.name);
    // A whole that was cancelled or stopped is not pushed again by itself: with --wait that would undo a `stop` every
    // minute. `push` leaves no fingerprint, so the next `package` takes the run for an old one and pushes the whole anew.
    const again = `run \`npm run lab -- ${issue} push ${name}\` from the package's commit, then \`package ${name}\``;
    const way = whole.state === 'done' ? 'read its map jobs' : whole.state === 'cancelled' || whole.state === 'stopped' ? again : 'stop and push it again';
    return { push: [], stop: [...stop, ...runs], notes: [`${name} has no usable result (${whole.state}): its parts say nothing without it. Push a new version, or ${way}`], done: true };
  }
  const missing = minus.filter(({ row }) => !row).map(({ part }) => ({ part, round: 1 }));
  if (missing.length) {
    if (others || waiting >= HOLD_WAITING) {
      return { push: [], stop, notes: [`held back: ${missing.map(({ part }) => `${MINUS.slice(1)}${part}`).join(', ')}, because ${others ? "another issue's first round waits" : `${waiting} jobs wait`}`], done: false };
    }
    return { push: missing, stop, notes: [], done: false };
  }
  const first = [whole, ...minus.map(({ row }) => row)];
  const finals = [null, ...parts].map((part) => ({ part, row: fresh(part, 2) }));
  if (!finals.some(({ row }) => row)) {
    if (first.some((row) => underWay(row.state))) return { push: [], stop, notes: [], done: false };
    const push = finalists(name, [{ part: null, row: whole }, ...minus]).map((part) => ({ part, round: 2 }));
    return { push, stop, notes: [], done: false };
  }
  // The finalists are chosen, so what is left of the first round changes nothing.
  stop.push(...first.filter((row) => underWay(row.state)).map((row) => row.name));
  // Those that a session which ended did not push any more.
  const push = first.some((row) => underWay(row.state)) ? [] : finalists(name, [{ part: null, row: whole }, ...minus]).filter((part) => !fresh(part, 2)).map((part) => ({ part, round: 2 }));
  return { push, stop, notes: [], done: !push.length && finals.every(({ row }) => !row || !underWay(row.state)) };
}

/** The best by the energy per tick of the last part, never by the total, and the whole too while it still builds. */
function finalists(name, runs) {
  const good = runs.filter(({ row }) => !failed(row)).map(({ part, row }) => ({ part, ...measured(row) }));
  const best = good.sort((a, b) => b.last.energy - a.last.energy).slice(0, FINALISTS).map(({ part }) => part);
  const whole = good.find(({ part }) => part === null);
  if (whole && whole.building && !best.includes(null)) best.push(null);
  return best;
}

const n = (value) => Math.round(value).toLocaleString('en-US');
const signed = (value, show = n) => `${value > 0 ? '+' : ''}${show(value)}`;
const rate = (value) => value.toFixed(1);

/** The tables of a package, one for each round that has a result. */
function packageTable({ name, parts, rows }) {
  const out = [];
  for (const round of [1, 2]) {
    const runs = [null, ...parts].map((part) => ({ part, row: rows.find((row) => !row.stale && row.name === nameOf(name, part, round)) }));
    if (!runs.some(({ row }) => row)) continue;
    const found = new Map(runs.map(({ part, row }) => [part, row && row.lab ? measured(row) : null]));
    const whole = found.get(null);
    const { ticks = 0 } = runs.find(({ row }) => row && row.lab)?.row.lab || {};
    const body = [];
    for (const { part, row } of runs) {
      const own = found.get(part);
      if (!row || !own) continue;
      const { main, pay } = own;
      const change = main && main.total > 0 ? `${signed((100 * (own.total - main.total)) / main.total, rate)}%` : '-';
      const paid = !pay ? '-' : pay.at !== undefined ? n(pay.at) : pay.projected !== undefined ? `${n(pay.projected)} (projected)` : own.building ? 'not yet' : 'never';
      const worth = part && whole ? [signed(whole.total - own.total), signed(whole.last.energy - own.last.energy, (v) => v.toFixed(2))] : ['', ''];
      const marks = [own.building ? 'still building' : '', row.lab.maps.some((m) => !(m.pass && m.raid)) ? 'a map failed' : ''].filter(Boolean).join(', ');
      body.push([part ? `without ${part}` : name, n(own.total), main ? n(main.total) : '-', change, rate(own.last.energy), main ? rate(main.last.energy) : '-', rate(own.last.built), paid, ...worth, marks]);
    }
    out.push(`round ${round}${ticks ? `, ${n(ticks)} ticks` : ''}${round === 2 ? `, starts ${ROUND2.starts.join(', ')}` : ''}`);
    if (body.length) {
      const head = ['variant', 'total', 'main', 'change', 'last/tick', 'main last/tick', 'built last/tick', 'payback', 'part worth', 'part worth last/tick', ''];
      const widths = head.map((h, i) => Math.max(h.length, ...body.map((r) => r[i].length)));
      const line = (cells) => cells.map((c, i) => c.padEnd(widths[i])).join('  ').trimEnd();
      out.push(line(head), ...body.map(line));
    }
    for (const { part, row } of runs) {
      if (row && !found.get(part)) out.push(`${nameOf(name, part, round)}: ${row.state}`);
      else if (row && !(/** @type {any} */ (found.get(part)).main)) out.push(`${nameOf(name, part, round)}: main has no result yet`);
    }
    out.push('');
  }
  if (out.length) {
    out.push('Energy into the controllers, means over the maps. last/tick is that of the last part of the run (half of it, 20,000 ticks at most): judge by it. built is what went into construction sites then; still building: more than main, so the total says nothing yet. payback is the tick from which the variant stays at or above main; not yet: behind, and still building. A part is worth the whole less the whole without it.');
  }
  return out.join('\n');
}

module.exports = { FINALISTS, HOLD_WAITING, LONG, MINUS, ROUND1, ROUND2, fingerprint, kindOf, lastRates, levelsOf, measured, meanCurve, nameOf, packageTable, partsOf, payback, plan, strategyWithout };
