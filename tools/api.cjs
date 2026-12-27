#!/usr/bin/env node
// Looks up the Screeps API offline: `npm run api -- <name>`.
// Constants come from the engine the simulator runs, methods from @types/screeps.
const fs = require('fs');
const path = require('path');

const MAX_HITS = 12;

function constants(term, all) {
  return Object.keys(all)
    .filter((name) => name.toLowerCase().includes(term))
    .map((name) => `${name} = ${JSON.stringify(all[name])}`);
}

// Finds members and interfaces called `term`, each with the comment above it.
function declarations(term, source) {
  const lines = source.split('\n');
  const hits = [];
  let owner = '';
  for (let i = 0; i < lines.length; i++) {
    const block = lines[i].match(/^(?:declare |export )*(?:interface|class|type|const|var|let) (\w+)/);
    if (block) owner = block[1];
    const member = lines[i].match(/^\s+(?:readonly )?(\w+)\??(?:<[^>]*>)?[(:]/);
    const name = block ? block[1] : member && member[1];
    if (!name || name.toLowerCase() !== term) continue;
    let start = i;
    if (/\*\/\s*$/.test(lines[i - 1] || '')) {
      start = i - 1;
      while (start > 0 && !lines[start].includes('/**')) start--;
    }
    let end = i;
    while (end < lines.length - 1 && end < i + 8 && !/[;{}]\s*$/.test(lines[end])) end++;
    hits.push(`${block ? name : `${owner}.${name}`}\n${lines.slice(start, end + 1).join('\n')}`);
  }
  return hits;
}

function main(argv) {
  const term = (argv[0] || '').toLowerCase();
  if (!term) {
    console.error('usage: npm run api -- <name>   for example: harvest, spawnCreep, CONTROLLER_LEVELS');
    return 2;
  }
  const values = constants(term, require('@screeps/common/lib/constants'));
  const dts = path.join(path.dirname(require.resolve('@types/screeps/package.json')), 'index.d.ts');
  const found = [...declarations(term, fs.readFileSync(dts, 'utf8')), ...values];
  if (found.length === 0) {
    console.error(`nothing called "${argv[0]}" in the Screeps API: do not use it`);
    return 1;
  }
  console.log(found.slice(0, MAX_HITS).join('\n\n'));
  if (found.length > MAX_HITS) console.log(`\n... ${found.length - MAX_HITS} more: use a longer name`);
  return 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { constants, declarations };
