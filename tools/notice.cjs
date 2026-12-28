#!/usr/bin/env node
// Publishes the score lines of a log as a GitHub Actions notice. Knights can read notices through api.github.com, but
// not job logs, which GitHub serves from a storage host outside their network policy.
// Usage: node tools/notice.cjs <title> <file>
const fs = require('fs');

const SCORE = /RESULT |total controller energy|level \(rcl\)|creeps  |^creeps that died|max CPU|^mean CPU|^actions per tick|^lowest bucket|^neighbor raids|^neighbor ticks closed|simulator pass|^OK:|^FAIL|^WINNER|^tick \d+ |^errors  |did not finish|cannot compare|^each side ran|^both in one world|^controller energy|^rooms owned|^highest level|^spawns  |^first without a spawn|^damage to|^DRAW|^\d+x, ticks/;

// GitHub reads one line, so line breaks and the escape character itself are written as codes.
const annotation = (title, text) => `::notice title=${title}::${text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`;

function notice(title, text) {
  const lines = text.split('\n').filter((l) => SCORE.test(l));
  const body = lines.length ? lines.join('\n') : 'No scores in the output: the run failed before it finished.';
  return annotation(title, body);
}

if (require.main === module) console.log(notice(process.argv[2], fs.readFileSync(process.argv[3], 'utf8')));

module.exports = { annotation, notice };
