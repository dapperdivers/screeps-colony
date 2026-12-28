const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { execFileSync } = require('child_process');
const { generateMap } = require('../sim/map.cjs');

// One server per process, so this runs in a process of its own. It pretends that `harvested` energy was mined at each
// source of a room and prints the invaders that stand in the world after `ticks`.
const SCRIPT = `
const { startColony, stopColony } = require(process.argv[1]);
const [harvested, ticks] = process.argv.slice(2).map(Number);
const out = process.stdout;
(async () => {
  const { server } = await startColony({ src: process.argv[4], seed: '1' });
  const { db } = server.common.storage;
  await db['rooms.objects'].update({ room: process.argv[5], type: 'source' }, { $set: { invaderHarvested: harvested } });
  for (let i = 0; i < ticks; i++) await server.tick();
  const found = await db['rooms.objects'].find({ type: 'creep', user: '2' });
  stopColony(server);
  out.write(JSON.stringify(found.map((c) => [c.room, c.name, c.x, c.y])), () => process.exit(0));
})().catch((e) => { process.stderr.write(e.stack); process.exit(1); });
`;
const root = path.join(__dirname, '..');
const invaders = (harvested, ticks, room = 'W0N1') => JSON.parse(execFileSync(process.execPath, ['-e', SCRIPT, path.join(root, 'sim', 'world.cjs'), String(harvested), String(ticks), path.join(root, 'src'), room], { encoding: 'utf8', cwd: root }));

test('invaders come once 100,000 energy was harvested in a room, and the same ones every time', () => {
  assert.deepEqual(invaders(40000, 100), []);
  assert.deepEqual(invaders(60000, 99), []); // two sources
  const first = invaders(60000, 100);
  assert.ok(first.length >= 1);
  assert.ok(first.every(([room, name]) => room === 'W0N1' && name.startsWith('invader_')));
  assert.deepEqual(invaders(60000, 100), first);
});

test('they come to every neighbor room too, through the exit that leads away from home', () => {
  const neighbors = Object.keys(generateMap('1').rooms).filter((name) => ['W0N2', 'E0N1', 'W0N0', 'W1N1'].includes(name));
  assert.ok(neighbors.length >= 2);
  for (const name of neighbors) {
    const first = invaders(100001, 100, name);
    assert.ok(first.length >= 1, name);
    assert.ok(first.every(([room]) => room === name));
    assert.deepEqual(invaders(100001, 100, name), first);
  }
});
