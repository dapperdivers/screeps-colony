# Working on this repository

The code in `src/` runs a live Screeps colony. A bad change can kill it, and a dead colony loses its progress.

- Run `npm run check`, `npm test` and `npm run sim` before you open a pull request. Paste the `RESULT` line into it, with the one from `main`.
- `src/` is flat. Screeps modules load each other by bare name: `require('roles')`, not `./roles`.
- One module per role. A new role goes in its own `src/role.<name>.js`: what its creeps do, when one is ordered and its
  body. `roles.js` only picks the module, and `nextCreep` in `spawning.js` only holds the order of the orders.
- A rule for one role goes in that role's module. What several roles do goes in `energy.js` (picking up) or
  `delivery.js` (unloading). Require one way only, never in a circle.
- Only what Screeps provides exists at runtime: no npm packages, no Node modules, no network.
- The budget is 20 CPU per tick. Say what your change does to `cpuMax`.
- A rule that depends on the situation (safe mode, defense, threat, economy) reads it from `src/situation.js`. New facts
  and postures go there.
- Wrap new per-tick work in `guard()` in `main.js`, so one failure doesn't stop the colony.
- The colony must recover from zero creeps with 200 energy. Never write a spawn rule that can deadlock.
- Keep the shape of `Memory.stats`. The simulator and the analyst read it.
- Don't loosen a pass condition in `sim/` to make a change pass. Changing one needs its own issue.
- Never commit a Screeps token.
- Read `GOALS.md` for what matters now, and `docs/PLAYBOOK.md` before you design something other bots have solved.
- `npm run bench` is the benchmark that runs after every merge. Its output must keep one `RESULT {json}` line per map, and it also prints one more per map for the raid (`"scenario":"raid"`, 2,000 ticks) and one for map 1 from controller level 8 with a market for `GH` and `XGH2O` (`"level":8,"market":true`, 5,000 ticks), and one for map 1 that starts like the live colony, with three made-up rooms behind a detour (`"from":"live","beyond":true,"detour":true,"gcl":3`, 10,000 ticks, 20,000 until #309, with `lastPerTick`; played second), and the same without those rooms (`"from":"live","gcl":3`, played third), and one for map 1 from three grown homes that may claim a fourth room (`"from":"grown","gcl":4`, 10,000 ticks, trimmed; read `lastPerTick`; behind the detour, with swamp and 26 extensions since #361, so don't compare it with older ones), and one from the same homes with the first at level 7 (`"firstLevel":7,"gcl":3`, 10,000 ticks, trimmed, #388: what level 7 builds), and one for live as it is now, with two rooms (`"from":"live","gcl":2`, 10,000 ticks, trimmed), and both live-like lines without the made-up rooms again on maps 2 and 3 (4,000 ticks, short lines; judge by the mean of the three maps, in the lines `live-like gcl <n> at tick 4000 without the made-up rooms: mean ...`, since one map alone swings by 3.6%; since #325 don't compare a live-like line without `"beyond"` with older ones, which had those rooms), and one for poor map 1 from level 6 whose mineral a neighbor buys (`"sale":true,"market":true,"poor":true`, 5,000 ticks; read `mineralSold`), and one for map 20261228 from level 4 with a second room (`"rich":true,"level":4,"gcl":2`, 10,000 ticks, 20,000 until #309), and one for wide map 1 with `"wide":true,"level":4,"gcl":2` (8,000 ticks, 10,000 until #321), and three for map 20261228 from level 4 with a second room where a rival comes for the neighbors of both homes, one from each of the starts 0, 3 and 7 (`"contest":1000,"gcl":2` and `"late"`, 3,000 ticks each, trimmed; read them as a mean, and from #305 on don't compare it with older contest scores), and one for map 3 that starts live-like with two rooms, a way one tile wide to a drop spot and a raider in W0S1 from tick 200 (`"passage":1`, 800 ticks; read `sinceRaid`), and one for map 1 from level 4 whose neighbors invader cores take from tick 500 on (`"cores":true`, 5,000 ticks), and one for wide map 1 from level 7 (`"wide":true`, 5,000 ticks), and one for map 1 from level 4 where a player's raiders walk into the neighbors from tick 1,000 on (`"raiders":1000`, 10,000 ticks), and one for deep poor map 1 from level 5 with a second room and the same raiders (`"poor":true,"deep":true,"level":5,"gcl":2,"raiders":1000`, 10,000 ticks; `"deep":true` tells the two raiders lines apart), and one for map 1 from level 1, three times as long as the others (`"long":true`, 60,000 ticks), and last all the raids, those on maps 8, 9 and 10 at the very end (the raid average stays maps 1 to 3). The map 1 line from level 1 at 20,000 ticks is read off that long run (`"fromLong":true`); today's map from level 1 is 5,000 ticks long (10,000 until #321). Since #321 maps 2 and 3 are not played from level 1, nor the deep poor map 2, the level 6 market and map 1 from level 5: read the average of maps 1 to 3 from level 1 from the "Scores" notice of Deploy's `Beats the live version` (`new`). A merge that touches only `sim/` has no Deploy, and needs none: `src/` is the same. After 52 minutes (50 until #388) the benchmark stops: a run that is missing or was stopped has `"pass":false,"timedOut":true`. When all runs have ended it prints one `benchmark seconds` line with the time taken, the limit the runs not played, and the seconds summed divided by those of the long run. Averages of the poor maps from before #207 include map 3, and from before #244 map 2.
- Long scores come as several notices with the same title, each at most 4,000 bytes (`tools/notice.cjs`): read all of them.
- Measure ideas in the lab: `npm run lab` (README, "Try several ideas at once") runs several variants in
  one job: push a round with one command (`push a=<commit> b=<commit> ...`), after a look at `npm run lab -- queue`. From two starts on, `main` is played once, on a `lab/main/` branch that variants share; stop a variant nobody needs
  with `npm run lab -- <issue> stop <name> ...`, because it holds runners that others wait for. A pull request's branch gets only commits meant to be merged: no temporary scripts, measuring
  commits or reverts.
- Long runs belong in CI. Every pull request that touches `src/` or `sim/` gets a 20,000-tick comparison with `main` from
  the Compare workflow. Don't run more than 2,000 ticks in a knight's sandbox: it is about ten times slower.
- `skills/` holds the skills these knights load. If you learn something the next task needs, add it there in the same
  pull request, in a line or two. `screeps-lead` reviews it like code.
- `npm run versus` compares two colonies that never meet. `npm run duel` puts both into one world, where they can fight.
  Both homes have safe mode for 20,000 ticks, as on the official server, so give `--safe` a small number to see combat.
- Never log text that another player chose (creep names, signs, messages) with `console.logUnsafe`: it can run as code in
  the game client. Use `console.log`, which escapes it.
- Say what a function takes, as in `/** @param {Creep} creep */`. Without it, `npm run check` can't tell a real method from
  an invented one.
