// Probe only, never to be merged: free roads on every remote route, for an upper bound of what roads can bring.
async function freeRoads(server, bot) {
  const { db } = await server.world.load();
  const terrain = {};
  for (const t of await db['rooms.terrain'].find({})) terrain[t.room] = t.terrain;
  const placed = new Set();
  const tick = server.tick.bind(server);
  let n = 0;
  server.tick = async () => {
    await tick();
    if (n++ % 100) return; // from the first tick of the run on
    const memory = JSON.parse((await bot.memory) || '{}');
    const now = await server.world.gameTime;
    for (const home of Object.values(memory.remote || {})) for (const record of Object.values(home || {})) for (const plan of Object.values((record && record.sources) || {})) for (const [room, d] of (plan && plan.path) || []) {
      for (let i = 0; i < d.length; i += 4) {
        const x = Number(d.slice(i, i + 2));
        const y = Number(d.slice(i + 2, i + 4));
        const key = room + d.slice(i, i + 4);
        if (placed.has(key) || x === 0 || y === 0 || x === 49 || y === 49) continue;
        placed.add(key);
        if (await db['rooms.objects'].count({ $and: [{ room }, { x }, { y }, { type: 'road' }] })) continue;
        const hits = Number(terrain[room][y * 50 + x]) & 2 ? 25000 : 5000;
        await db['rooms.objects'].insert({ type: 'road', room, x, y, hits, hitsMax: hits, nextDecayTime: now + 1e9 });
      }
    }
  };
}
module.exports = { freeRoads };
