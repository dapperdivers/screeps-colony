#!/usr/bin/env node
// Publishes the score lines of a log as a GitHub Actions notice. Knights can read notices through api.github.com, but
// not job logs, which GitHub serves from a storage host outside their network policy. GitHub cuts a notice at 4,096 bytes
// and shows 10 per step, so long output is split at line ends into several notices with the same title.
// Usage: node tools/notice.cjs <title> <file>
const fs = require('fs');

const SCORE = /RESULT |^benchmark seconds|^live-like gcl |^daily live-like gcl |total controller energy|level \(rcl\)|creeps  |^creeps that died|max CPU|^mean CPU|^actions per tick|^energy per tick, |^moves per tick|played again|^lowest bucket|^low bucket ticks|^neighbor raids|^neighbor ticks closed|^neighbor raiders |^raider came: |^fighters ordered |^neighbor ticks ours|^neighbor ticks others|^neighbor rooms lost|^compound bought|^compound used|^energy traded|^ticks cut off|^mined at home|^mined away|^no miner: |^ticks not reserved|^mineral sold|^credits|^cores destroyed|^neighbor ticks held by invaders|^spawn busy|^remote hauler parts|simulator pass|^OK:|^FAIL|^WINNER|^tick \d+ |^errors  |did not finish|cannot compare|^each side ran|^both in one world|^controller energy|^rooms owned|^highest level|^spawns  |^first without a spawn|^damage to|^DRAW|^room [WE]\d+[NS]\d+ |^\d+x, ticks/;

// GitHub reads one line, so line breaks and the escape character itself are written as codes.
const annotation = (title, text, level = 'notice') => `::${level} title=${title}::${text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`;

const MAX_BYTES = 4000;
const MAX_NOTICES = 10;

const fits = (title, lines) => Buffer.byteLength(annotation(title, lines.join('\n'))) <= MAX_BYTES;

// A line too long for a notice of its own is cut at its end, as GitHub would do.
function shorten(title, line) {
  if (fits(title, [line])) return line;
  const chars = [...line].slice(0, MAX_BYTES);
  while (!fits(title, [chars.join('')])) chars.pop();
  return chars.join('');
}

// The lines in as few notices as they fit in, in order. Past MAX_NOTICES the last one says how many are left out.
function split(title, lines) {
  const parts = [];
  for (const line of lines.map((l) => shorten(title, l))) {
    const part = parts.at(-1);
    if (part && fits(title, [...part, line])) part.push(line);
    else parts.push([line]);
  }
  if (parts.length <= MAX_NOTICES) return parts;
  const kept = parts.slice(0, MAX_NOTICES);
  const last = kept.at(-1);
  const note = () => `${lines.length - kept.flat().length} more lines are missing: GitHub shows only ${MAX_NOTICES} notices.`;
  while (last.length && !fits(title, [...last, note()])) last.pop();
  last.push(note());
  return kept;
}

/** The workflow commands for the score lines of `text`, one per line of the returned string. */
function notice(title, text) {
  const lines = text.split('\n').filter((l) => SCORE.test(l));
  if (!lines.length) return annotation(title, 'No scores in the output: the run failed before it finished.');
  return split(title, lines).map((part) => annotation(title, part.join('\n'))).join('\n');
}

if (require.main === module) console.log(notice(process.argv[2], fs.readFileSync(process.argv[3], 'utf8')));

module.exports = { MAX_BYTES, MAX_NOTICES, annotation, notice, shorten };
