// TEMPORARY measuring script, reverted before review.
const { execFileSync, execFile } = require('child_process'); const fs = require('fs'); const path = require('path');
const [ticks, vs, ms] = process.env.LAB.split(';');
const base = path.join(__dirname, 'main'); fs.mkdirSync(base, { recursive: true });
for (const f of execFileSync('git', ['ls-tree', '--name-only', 'd363378', 'src/'], { encoding: 'utf8' }).split('\n').filter((f) => f.endsWith('.js'))) fs.writeFileSync(path.join(base, path.basename(f)), execFileSync('git', ['show', `d363378:${f}`]));
const jobs = ms.split(',').flatMap((m) => vs.split(',').map((v) => [v, m])); const out = {};
const work = async () => { for (let j; (j = jobs.shift()); ) await new Promise((r) => execFile(process.execPath, [path.join(__dirname, 'probe.cjs'), path.join(__dirname, j[0]), ticks, j[1]], { maxBuffer: 1e8 }, (e, so, se) => { out[j] = so.split('\n').filter((l) => l.startsWith('RESULT AT')).join('\n') || `${j} did not finish ${se.slice(0, 300)}`; r(); })); };
Promise.all([1, 2, 3, 4].map(work)).then(() => { for (const k of Object.keys(out).sort()) console.log(out[k]); });
