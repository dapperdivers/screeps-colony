# screeps-colony

A [Screeps: World](https://store.steampowered.com/app/464350/) colony, written and improved by Round Table knights.

```
src/    the colony: what gets uploaded to Screeps (flat folder, CommonJS)
sim/    runs src/ in a real Screeps engine, one tick at a time
test/   unit tests for pure logic
docs/   draft issues and decisions
```

## Run it

Needs Node 22, Python 3 and a C++ compiler. No Docker, Steam key or game purchase.

```
npm ci          # about 5 minutes: compiles isolated-vm
npm test
npm run sim     # 1,500 ticks in about 15 seconds
```

If the install can't download Node's headers from nodejs.org, point it at the local copy:
`npm_config_nodedir=$(dirname $(dirname $(which node))) npm ci`

The simulator has one closed room, no enemies and a 20 CPU limit. It prints one `RESULT` line and exits 1 if the
colony stalls, dies out or logs an error. Real rooms are harder.
