const { spawn } = require('child_process'); const fs = require('fs');
const V = ['main', 'fix', 'cf', 'u2', 'u3', 'u4'];
const jobs = []; for (const v of V) for (const m of ['1', '2', '3']) jobs.push([v, m]);
const C = { 1: 0, 2: 200, 3: 45200, 4: 180200, 5: 585200 };
const next = () => { const j = jobs.shift(); if (!j) return; const [v, m] = j; const out = `/tmp/r-${v}-${m}.json`;
  const p = spawn('node', ['sim/run.cjs', '20000', '--src', `sim/tmp-${v}`, '--json', out, '--map', m], { stdio: 'ignore' });
  p.on('close', () => { if (fs.existsSync(out)) { const r = JSON.parse(fs.readFileSync(out)); console.log('RESULT', m, v, C[r.rcl] + r.progress, 'L' + r.rcl, 'cpu' + r.cpuMax, r.pass, r.errors, r.containers.join('/')); } else console.log('RESULT', m, v, 'did not finish'); next(); }); };
for (let i = 0; i < 4; i++) next();
