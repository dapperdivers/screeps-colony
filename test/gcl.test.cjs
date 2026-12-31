const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { run, runScript } = require('./child.cjs');
const { parseGcl } = require('../sim/level.cjs');

const node = async (...args) => {
  const { err, stdout, stderr } = await run(args, { cwd: path.join(__dirname, '..'), maxBuffer: 64 * 1024 * 1024 });
  return { code: err ? err.code : 0, stdout, stderr };
};

test('--gcl takes whole numbers from 2 to 8 only', () => {
  assert.deepEqual(['2', '5', '8'].map(parseGcl), [2, 5, 8]);
  for (const bad of [undefined, '', '1', '9', '2.5', 'abc']) assert.throws(() => parseGcl(bad), /--gcl needs a whole number from 2 to 8/, String(bad));
});

test('a bad --gcl, or one with a scenario, exits 2 with the usage line and runs nothing', async () => {
  const cases = [
    ...['1', '9', '2.5', 'abc'].map((bad) => ['run.cjs', '--gcl', bad]),
    ['run.cjs', '2000', '--gcl', '2', '--scenario', 'raid'],
    ['compare.cjs', '--gcl', '1'],
    ['inspect.cjs', '--gcl', '9'],
  ];
  const results = await Promise.all(cases.map(([script, ...args]) => node(path.join('sim', script), ...args)));
  for (const [i, { code, stdout, stderr }] of results.entries()) {
    assert.equal(code, 2, cases[i].join(' '));
    assert.match(stderr, /--gcl/);
    assert.match(stderr, /usage: /i);
    assert.doesNotMatch(stdout, /RESULT/);
  }
});

// A colony that only claims: one creep with a CLAIM part beside the controller of a neighbor. It has its own process,
// because a server keeps the one it is in alive.
const claim = (gcl) => `
const fs = require('fs');
const os = require('os');
const path = require('path');
const { log } = console; // the server replaces it
const { setGcl } = require('./sim/level.cjs');
const { ROOM, startColony } = require('./sim/world.cjs');
(async () => {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'claim-'));
  fs.writeFileSync(path.join(src, 'main.js'), 'module.exports.loop = () => { for (const c of Object.values(Game.creeps)) console.log("claim " + c.claimController(c.room.controller)); };');
  const { server, bot, errors, rooms } = await startColony({ src, seed: '1' });
  fs.rmSync(src, { recursive: true });
  const answers = [];
  bot.on('console', (lines) => answers.push(...lines.filter((l) => l.startsWith('claim '))));
  if (${gcl}) await setGcl(server, bot, ${gcl});
  let target = null;
  for (const name of rooms.filter((r) => r !== ROOM)) {
    const controller = (await server.world.roomObjects(name)).find((o) => o.type === 'controller');
    if (controller) { target = { name, controller }; break; }
  }
  const { name, controller: { x, y } } = target;
  const terrain = await server.world.getTerrain(name);
  const spot = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]].map(([dx, dy]) => [x + dx, y + dy])
    .find(([a, b]) => terrain.get(a, b) !== 'wall');
  await server.world.addRoomObject(name, 'creep', ...spot, {
    user: bot.id, name: 'claimer', body: [{ type: 'claim', hits: 100 }, { type: 'move', hits: 100 }], hits: 200, hitsMax: 200,
    store: {}, storeCapacity: 0, fatigue: 0, spawning: false, notifyWhenAttacked: false, ageTime: 1000,
  });
  for (let i = 0; i < 5; i++) await server.tick();
  const owner = (await server.world.roomObjects(name)).find((o) => o.type === 'controller').user;
  const result = JSON.stringify({ errors, answers, owned: owner === bot.id });
  fs.writeFileSync(process.env.SIM_RESULT, result);
  log(result);
  process.exit(0);
})();`;

test('with --gcl 2 a colony can claim a second controller, and without it the game refuses', async () => {
  const [without, with2] = (await Promise.all([null, 2].map((gcl) => runScript(['-e', claim(gcl)], { cwd: path.join(__dirname, '..') })))).map(({ stdout, stderr }) => {
    assert.equal(stderr, '');
    return JSON.parse(stdout);
  });
  assert.ok(without.answers.includes('claim -15'), JSON.stringify(without)); // ERR_GCL_NOT_ENOUGH
  assert.equal(without.owned, false);
  assert.ok(with2.answers.includes('claim 0'), JSON.stringify(with2));
  assert.equal(with2.owned, true);
});
