---
name: screeps-colony
description: Write, test and measure code for the Screeps colony in dapperdivers/screeps-colony. Use for any task on that repository - planning an issue, changing src/ or sim/, reviewing a pull request, or judging a benchmark.
---

# Working on the Screeps colony

## Commands

| Command | What it does | Where |
|---|---|---|
| `npm run api -- <name>` | Looks up a method or constant in the real Screeps API | Sandbox, instant |
| `npm run check` | Type-checks `src/` against that API | Sandbox, seconds |
| `npm test` | Unit tests | Sandbox, seconds |
| `npm run sim` | 1,500 ticks, pass or fail | Sandbox, under a minute |
| `npm run inspect -- [ticks] [--map <seed>]` | Where the energy went, what each role did, stuck creeps, the room as text; `--every <n>` adds a line per `n` ticks; `--from live --gcl 2 --beyond` and `--from grown` as in `run`, also `--keepers`, `--rough` and `--narrow` with `--from live` | Sandbox, like `sim` |
| `node sim/run.cjs 1500 --map <seed>` | The same on a generated map with neighbor rooms; `compare` takes `--map` too | Sandbox, about a minute |
| `node sim/run.cjs 2000 --level 6 --map 1` | Starts at controller level 6 (2 to 8), after a warm-up of 1,500 ticks in which the planner's sites are finished for free. Read `controllerPerTick`, `storage` less `storageStart`, `decayPerTick` and `buildings`; `compare` and `inspect` take `--level` too | Sandbox, a minute or two |
| `node sim/run.cjs 2000 --map 1 --from live` | Starts like the live colony (`sim/live.json`, from #48): homes at levels 6 and 5, 800 capacity, no storage or links, neighbors reserved; `compare` and `"from": "live"` in `lab.json` too (#275). The base's code plays the warm-up of both sides, then the code under test takes over. Use it for whatever has a price; `--level` gives buildings away. It goes with `--market GH=20.563,GH2O=36.805,XGH2O=45.910,mineral=0.292` (live's prices of 2026-12-31 and its fees; no building is given, #317). `built` is the energy spent on sites. Containers at home sources start at 61% of their hits (`containerHits`), and `--swamp` (`"swamp": true`, `--from live` only) rings the home sources with swamp; `--rough <share>` (`"rough"`; default that of `sim/live.json`, `0` turns it off) makes that share of every room swamp, `--narrow` (`"narrow"`) leaves one free tile at each neighbor's controller (#342); `homes` of `RESULT` has `mending` and `unmined`, the source-ticks not harvested, 10 energy each. Lab, `gcl` 2, maps 1 to 3 (#332): `minedHome` 39.6-39.8 with neither, 39.1-39.3 old containers, 37.0-37.5 swamp, 36.8-37.0 both (live 37.3). Don't compare live-like scores from before #332 with later ones | GitHub Actions, or a few minutes in the sandbox (3,000 ticks of warm-up) |
| `node sim/run.cjs 2000 --level 6 --map 1 --stock GH` | From level 6: terminal and lab stand, the terminal full of that compound (`GH`, `GH2O`, `XGH2O`), so the upgraders are boosted (#181); `compare`, `inspect` and `"stock"` in `lab.json` too | Sandbox, a minute or two |
| `node sim/run.cjs 2000 --level 6 --map 1 --market GH=9.15` | A neighbor's NPC terminal sells the compounds at their prices and buys energy at 1; the colony has to trade (`--map`, level 5 or more; `--book 1000` adds worse orders; `mineral=3.36` in it has the neighbor buy the home's mineral, and `--bare`, `"bare"` in `lab.json`, gives no extractor, terminal or lab, so the colony decides and pays (#283); `compare`, `inspect`, `"market"` and `"book"` in `lab.json`). `RESULT` has `compoundBought`, `compoundUsed`, `energyTraded`, `mineralSold`, `credits`; every run has `cutTicks` and fails with one | Sandbox, a few minutes; 1,000 orders take three times as long |
| `node sim/run.cjs 1500 --map 1 --wide` | The same map with rooms to mine behind the neighbors too; `compare` and `inspect` take `--wide` too. Home and neighbors are the same without it | Sandbox, about a minute |
| `node sim/run.cjs 1500 --map 1 --gcl 2` | May own two rooms (`--gcl` 2 to 8; `compare`, `inspect` and `"gcl"` in `lab.json` too). `RESULT` has `controllerEnergy` (all rooms) and `rooms` | Sandbox, about a minute |
| `node sim/run.cjs 2000 --map 1 --from live --gcl 3 --beyond` | The live-like start with a third room to claim (`roomsAt`, `roomSources`) and three made-up rooms behind E58S49 (#294); `"gcl"` and `"beyond"` in `lab.json`. `--detour` (`"detour"`, #354) closes the way from E58S49 and leads there by the highway, two steps longer, as live probably has it. Every `RESULT` has `remote`, per room mined and why a source had no miner, as `Memory.stats.totals.remote` on live | GitHub Actions, or a few minutes in the sandbox |
| `node sim/run.cjs 2000 --map 1 --from grown` | Three grown homes on the maps of `--from live --beyond --detour`, with live's swamp (`sim/grown.json`, #361): levels 6, 5 and 5 with 26 extensions each and the big crews on, as `main` has them 40,000 ticks into that run. Takes neither `--beyond` nor a `--gcl` below 3; `"from": "grown"` in `lab.json` too | GitHub Actions, or a few minutes in the sandbox |
| `node sim/run.cjs 1500 --map 1 --from live --gcl 3 --beyond --vacated` | The records say W1S0 and W2S1 were owned at the last look, though they are free: a claim must look again before it takes a poor room (#386; `roomSources` 2, claimed around tick 500). `"vacated": true` in `lab.json` |
| `node sim/run.cjs 600 --map 1 --from grown --gcl 4 --novice` | In a novice area a player may own three rooms (`GCL_NOVICE`): a fourth claim gets `ERR_FULL`, so `remote.barred()` sends no claimer (#382). `--novice` (`"novice"` in `lab.json`, with `--from`) makes every room novice; `RESULT` has `claimers` and `claimsRefused` | Sandbox, a few minutes |
| `node sim/run.cjs 2000 --map 1 --from grown --first-level 7` | The first home of either start at level 7 or 8 with the extensions of the file, so that the run pays for what that level builds (#388); `"firstLevel"` in `lab.json`, `compare` and `inspect` too | GitHub Actions, or a few minutes in the sandbox |
| `npm run lab -- <issue> rows <name>` | Creeps by role and each home's energy/capacity every 860 ticks (about a live hour), of a `"gcl"` variant and `main`. Hold a row of #48 against `--poor --deep --level 5 --gcl 2`, and against the range of a healthy run, not one row (26 to 62 creeps on map 1 within 3,500 ticks). `RESULT` has `homes` and `reservedAt` with a second home; from #249 on `held` covers more rooms then, so don't compare `ticks ours` with older tables | GitHub Actions |
| `node sim/run.cjs 1500 --map 1 --poor` | A map as poor as the live room: one free neighbor source, a neighbor another player owns (#99); `compare`, `inspect` and `"poor"` in `lab.json` too; `--reserved` with it has the free neighbor reserved by that player, `--lapse` only from tick 5,000 to 6,600, with the far room owned; `--contest <tick>` has that player, with the far room owned, reserve the free neighbor from that tick on whenever we don't hold it (`rivalFrom` in `RESULT`, #124); `--split` cuts the free neighbor in two with walls (#120) | Sandbox, about a minute |
| `node sim/run.cjs 1500 --map 1 --level 5 --poor --deep --keepers` | A room of source keepers (three sources of 4,000, four lairs, no controller) behind the free neighbor; `compare`, `inspect` and `"keepers"` in `lab.json` too (#269). `RESULT` has `keeperEnergy`, `keepersKilled` and `keeperLosses`; every `RESULT` has `minedPerTick`, `carryPerMined` and `reservedShare`. `--from live --keepers` (#339; in `lab.json` with `"warmUp": "own"`, or `main`'s warm-up leaves the room without sources in Memory; `compare -- --map 1 --from live --keepers`, `inspect -- --map 1 --from live --gcl 2 --keepers`) instead makes `W2N1`, two rooms west of the first home, such a room (live's E56S46), with a second exit so invaders can come; not `--from grown`. `keeperPerTick` has `mined`, `cost` (bodies and renewals of creeps with that `memory.room`; gross, living ones in full) and `decayed` per tick | Sandbox, about a minute |
| `node sim/run.cjs 1500 --map 1 --level 3 --contest 1000` | Without `--poor`: from that tick a rival reserves any neighbor we don't hold, and a reserver of ours dies every 1,500 ticks (#179); `"contest"` in `lab.json` without `"poor"`; with `--gcl` the rival also takes the rooms around the other homes (#266). Read `held` (per room ours, others', times lost) and the lab's `rooms lost` | GitHub Actions, or 2,000 ticks in the sandbox |
| `node sim/run.cjs 5000 --map 1 --level 4 --cores 500` | A level 0 invader core in one neighbor after the other, every 500 ticks from that tick of the run on (#51); `compare`, `inspect` and `"cores"` in `lab.json` too. `RESULT` has `coresKilled` and `coreTicks`, the ticks invaders held a neighbor's reservation | GitHub Actions, or 2,000 ticks in the sandbox |
| `node sim/run.cjs 1500 --map 1 --level 4 --raiders 300` | A player's creeps walk into a neighbor we mine, the next 1,500 ticks after the last (#259); `compare`, `inspect` and `"raiders"` in `lab.json` too. Repeats exactly, unlike a duel. `RESULT` has `raidersCame`, `raidersKilled`, `closedWhy`, `closedRaiders`; `raider came:` lines say per arrival how long the room was closed. A melee raider's damage and healing are the sum of all armed creeps in the room: 1200/200/12 and 1000/170/12 are an attacker with a small shooter, the others one creep | GitHub Actions (10,000 ticks), or 2,000 in the sandbox |
| `node sim/run.cjs 2000 --map 1 --from live --gcl 3 --beyond --detour --raiders 1 --raid-room new --raid-every once --invaders smallMelee+,smallRanged+` | One raid on the newly claimed third room before it has a spawn (#398): `spawnsAt` in `RESULT` says when that stood; `"raidRoom": "new"` and `"raidEvery"` (ticks, or `"once"`) in `lab.json` | GitHub Actions, or about 8 minutes in the sandbox |
| `node sim/run.cjs 1500 --map 1 --late 3` | The same code from another start: the bot does nothing in the first `n` ticks (0 to 30, not with `--scenario`) | Sandbox, about a minute |
| `node sim/run.cjs 2000 --map 1 --wide --level 4 --gcl 2 --leftovers` | Another player's spawn, tower and extensions stand in the rooms with two sources nobody owns (`leftovers` in `RESULT` counts the rooms, 0 means the map can't test it). Without clearing them (#161) a claimed room never got a spawn: 43 creeps against 57 and the clean run's `controllerEnergy`. `--leftovers walls` also rings the controller there with walls (#384; `"leftovers": "walls"` in `lab.json`, `compare` too): read `claimers`, `dismantlers`, `roomsAt`, `roomSources` and `last2500`, not the total, as a run without a second room pays for no settlers and looks better early. Lab, maps 1 to 3, starts 0, 3 and 7, 10,000 ticks: `main` lost 3 to 6 claimers and took a room with one source at tick 1,900 to 4,000; with the walls noted and dismantled one of each sufficed, for a room with two at 1,110 to 1,600 (+9.2%) | Sandbox, a few minutes |
| `npm run versus -- tooangel --ticks 2000 --map <seed>` | Another bot against our `src/` on the same generated map, scored from the controller | Sandbox, a few minutes; needs GitHub |
| `node sim/run.cjs 2000 --scenario raid` | A raid at tick 1,000 on a level 3 colony without safe mode; takes `--map` too | Sandbox, about a minute |
| `node sim/run.cjs 10000 --map 1 --scenario siege` | Six growing raids with healers; the bodies are in `sim/siege.cjs` | Sandbox, a few minutes per map; only when an issue asks for it |
| `node sim/run.cjs 4000 --scenario wipe` | Loses the spawn at tick 1,000; `wipe-creeps` loses all creeps. `wipe-late` (2,000 ticks) loses it at tick 500 of a level 4 colony. `npm test` plays all three on four maps in CI only: read them from the notices of the `Test and simulate` check | GitHub Actions |
| `node sim/run.cjs 1560 --scenario wipe-creeps-late --map 1` | Level 6, every creep in every room lost at tick 60; passes with the controller fed again within 1,500 ticks. Read `controllerEnergy`, `recoveredAt`, `creeps` and `energyLeft` (at home at the loss). CI plays maps 1 and 3 | GitHub Actions, or about a minute per map in the sandbox |
| `node sim/run.cjs 3800 --scenario wipe-second --map 1` | Level 4, `gcl` 2, wide: the second room loses spawn, extensions and creeps 200 ticks after its spawn stood; passes with a spawn there again within 2,000 (`room`, `lostAt`, `spawnAt`). CI plays it on map 1 | GitHub Actions |
| `node sim/run.cjs 4000 --map 1 --wide --level 4 --gcl 2` | CI plays it in `npm test` (notice `two-rooms`): passes, claims a second room, `bucketMin` 5,000 or more. 4,000 ticks don't show a slow drain: the 20,000-tick two-room lab stays the rule. With `--gcl`, `RESULT` has `actionsByRole`; `inspect` prints every role by action | GitHub Actions |
| `npm run lab -- queue` | What runs and waits in the whole repository, with the simulators of each lab job: decides how many variants a round can have | Sandbox, half a minute |
| `npm run lab -- <issue> push <name>`, or `push a=<commit> b=<commit> ...`, then `npm run lab -- <issue> --wait` | Measures the current commit as a variant, or several commits in one job (three beside `main` from one start, up to four alone), 20,000 ticks on maps 1, 2 and 3 plus the raid, and prints every variant of the issue in one table | GitHub Actions; `push` says how long a job may take |
| Compare workflow | 20,000 ticks against `main` on the default room and on map 1 (neighbor rooms), on every pull request; also 10,000 from the live-like start, for reading only (no verdict; one start swings 1 to 3%) | GitHub Actions |
| Benchmark workflow | `npm run bench`, after every merge, by what matters: the long line; map 1 as the live colony starts, with three made-up rooms (`"from":"live"`, `--gcl 3 --beyond --detour`, `"beyond":true,"detour":true` since #354: don't compare it with older ones, 10,000 ticks, 20,000 until #309, `lastPerTick`; `sim/live.json` moves it too, #299; since #396 `"market":true`, with `--market GH=19,mineral=4.12`: its older scores had no market), and the same without them (`--gcl 3`); map 1 from three grown homes that may claim a fourth room (`"from":"grown","gcl":4`, `"gcl":4` since #376, 10,000 ticks: read `lastPerTick`; `sim/grown.json` moves it too), the same homes with the first at level 7 and no fourth room (`"firstLevel":7,"gcl":3`, 10,000, #388) and live as it is now, with two rooms (`"from":"live","gcl":2`, 10,000), both with shorter lines (#309); both live-like lines without the made-up rooms again on maps 2 and 3 for 4,000 ticks (since #325 don't compare a live-like line without `"beyond"` with older ones): judge by the mean of the three maps in the `live-like gcl <n> at tick 4000: mean` lines, one map swings by 3.6%, and don't compare with scores from before #317; the GCL runs on wide map 1 and map 20261228 (`"rich":true`), 8,000 (10,000 until #321) and 10,000 ticks (20,000 until #309), then today's date from level 1 (5,000 since #321; map 1 is read off the long line, `"fromLong":true`); then, 5,000 ticks each, poor map 1 from level 6 with `--market mineral=3.36` (`"sale":true`: read `mineralSold`), map 1 from level 8 with `--market GH=9.15,XGH2O=18.57` (`"market":true`) and wide map 1 from level 7; then 10,000 ticks on map 1 from level 4 with `--raiders 1000` (`"raiders":1000`) and on deep poor map 1 from level 5 with `--gcl 2 --raiders 1000` (#264); then three runs of 3,000 ticks on map 20261228 from level 4 with `--gcl 2 --contest 1000` from starts 0, 3 and 7 (`"contest":1000`, `"late"`, a rival at both homes, #266; read the mean, and from #305 on don't compare it with older contest scores); then 5,000 ticks on map 1 from level 4 with `--cores 500`; last the raid (2,000 ticks) on each seed, then on maps 8, 9 and 10 (#235; the raid average stays maps 1 to 3). Gone with #321: maps 2 and 3 from level 1, the deep poor map 2, the level 6 market line and map 1 from level 5. **The average of maps 1 to 3 from level 1 is now read from the "Scores" notice of Deploy's `Beats the live version`** (`new`; a merge that touches only `sim/` has no Deploy and needs none, as `src/` is the same). The deep poor setting is Deploy's "Not worse at level 5". Last scores of the cut lines (c633d25): map 2 520,106, map 3 399,182, deep poor map 2 266,639, level 6 market 181,165, level 5 182,639; today's map at 10,000 ticks 129,696, not comparable with its 5,000. The wide `gcl` 2 line went from 10,000 to 8,000 ticks: 425,343 at 10,000, a new baseline. Gone with #299: wide map 1 with one room from level 4, wide maps 2 and 3, poor map 1 with one room, map 1 from level 7 that isn't wide. Changed with #244: poor map 2 from level 1 is gone (poor averages from before it have two maps), and the `reserved` and `contest` lines went from 20,000 to 10,000 ticks, so their lower scores from that commit on are no loss. After 52 minutes (50 until #388) it stops: a run missing or stopped has `"pass":false,"timedOut":true` (#201), so never count its score as a full one. Raid lines have `"scenario":"raid"`, level lines `"level":<n>` (the level 8 line also has `"market":true`, the sale line `"sale":true`), wide lines `"wide":true`, the GCL runs `"gcl":2`, poor lines `"poor":true`, the rival line `"contest":1000`, the rich line `"rich":true`, the cores line `"cores":true`, the two raiders lines `"raiders":1000` (the second also `"deep":true`), and the long line `"long":true`, the live-like line `"from":"live"`: leave all of these out of an average. The `benchmark seconds` notice line has the time taken, the limit, the runs not played and the sum in long runs | GitHub Actions |
| Versus workflow | 20,000 ticks against every rival bot on maps 1, 2 and 3, every two hours when `main` has changed, not after every merge; 100,000 ticks on map 1 every night | GitHub Actions |
| Duel workflow | Our colony and one rival in the same world, able to fight: every two hours when `main` has changed, and a longer one every night | GitHub Actions |
| Deploy workflow | Uploads `main` to the real game if it beats the `live` tag on seeds 1, 2 and 3 | GitHub Actions |
| Live workflow | Writes the real colony's `Memory.stats` to issue #48 every hour | GitHub Actions |

**The daily Benchmark (the scheduled run, #366) plays something else:** `--from live --gcl 3 --beyond --detour` for 40,000
ticks on maps 1, 2 and 3, all with `"daily":true` (35 minutes; with `--from grown` as a fourth they passed 41). **A prediction about three rooms
names its mean**, the line `daily live-like gcl 3 detour at tick 40000` (`controllerEnergy`, and energy per tick in the last
10,000; `lastPerTick` in a `RESULT` is over the last 5,000). The short lines after a merge
show only the price of what was built. Both runs are a check called `Benchmark main`, and a commit can have both: look at
the notices of both check ids and take the one whose lines have `"daily":true`. The daily run plays the newest `main` at
its hour, so a commit overtaken the same day never gets one: compare with the lab then.

The Benchmark's first run after a merge is the long line (`"long":true`, #191): map 1 from level 1, 60,000 ticks, no `--gcl`, for
levels 5 and 6 and the second room. Compare its `controllerEnergy` with the best rival at tick 60,000 of the last nightly
Versus run (1,242,626 on 7645ca2). Every `RESULT` has `levelAt` (tick of each level home reached) and `roomsAt` (tick each
further room was claimed), after a warm-up, exact to 10 ticks, left out when empty. Runs over 20,000 ticks have `energyAt`,
`controllerEnergy` after every 10,000 ticks: the second equals the normal map 1 line of the same commit.

Long scores are split into several notices titled "Scores" (at most 10); read them all.

Look a method up before you use it from memory. Read a workflow's numbers with:

```
sha=<full commit sha>   # the pull request's head, or a merge commit on main
gh api "repos/dapperdivers/screeps-colony/commits/$sha/check-runs" --jq '.check_runs[] | "\(.id) \(.name): \(.status) \(.conclusion)"'
gh api "repos/dapperdivers/screeps-colony/check-runs/<id>/annotations" --jq '.[] | select(.title == "Scores") | .message'
```

A red CI or Deploy run names what failed in error annotations titled `Test` and `Simulator`, and the notice `Test times` has
the slowest tests: the same `gh api` call with `--jq '.[] | select(.title == "Test" or .title == "Simulator") | .message'`.
A simulator that crashed is named with its signal (`died from SIGSEGV`) and whether the `RESULT` line was already out. A duel or score run says whether it died before or after its result was written.

Versus and Duel don't run for your pull request or your merge. Use the latest results on `main`, and say which commit
they are from, since it can be older than the last merge:

```
gh run list --repo dapperdivers/screeps-colony --workflow versus.yaml --branch main --status completed --limit 5 \
  --json headSha,createdAt,event,conclusion      # the same with duel.yaml; then read the notices of a headSha as above
```

Their notices are titled "Scores" (Versus) and "Duel". A run that says main has not changed played nothing: take the one
before. What your own change does to the score is the lab's and Compare's job, not theirs.

Don't use `gh run view --log`: job logs come from a host your sandbox can't reach.
The Compare job is green even when the score drops, so never report green as a score.

Every run's `RESULT` has `spent`, energy per tick (`controller`, `creeps`, `built`, `repaired`, `decayed`, `stored`), and
`upgraderUse`, the share of the upgraders' `WORK` that upgraded; the lab shows `creep cost/tick` and `upgrader use`
(`sim/spent.cjs`; the benchmark keeps them on the live-like and grown lines of map 1). `decayedAt` splits `decayed` into
`spot` (near a controller of ours), `owned`, `abroad` (near a source in a room we don't own) and `elsewhere`; the lab shows
`decayed abroad/tick`. Beside #48: its controller column is
`spent.controller`, its "Rest" holds `built`, `repaired`, `decayed`, `stored` and what #48 doesn't count, and `spent.creeps` is
bodies and renewals less spawns' free energy and corpses.

The real colony is in issue #48 (`gh issue view 48 --repo dapperdivers/screeps-colony`): one row per hour with level,
energy, creeps, hostiles, CPU and bucket. Nothing else about the live game is in your reach. The real server differs
from the simulator: other players, invaders, and a tick that takes about 3 seconds. A CPU near 20, a falling bucket,
hostiles, or a state other than "ok" matters more than a benchmark score.

When an issue asks for a long run, open the pull request and use the Compare result. Don't run it in the sandbox.

## The live-like start with swamp (#342)

Since #342 `sim/live.json` has levels 6 and 5 and `"rough": 0.25`. **Don't compare a live-like score with an older one.**
Lab, `gcl` 2, maps 1 to 3, 10,000 ticks, mean (mined home / away, controllers, creeps, `upgraderUse`): old start 39.1 / 48.7,
53.0, 27.7, 0.752; renewed without swamp 39.2 / 48.7, 53.9, 27.5, 0.761; 0.12 39.1 / 48.5, 53.3, 27.7, 0.769; 0.18
39.0 / 48.8, 52.2, 27.9, 0.755; **0.25 38.9 / 48.7, 50.9, 28.3, 0.745** (new baseline; map 1 alone 50.4); live 37.5 / 47.5,
45.8, 31.1.

Where the first home, W0N1, loses with swamp (2,000 ticks, maps 1 to 3, points of W0N1: 53,207 without, 44,156 with 0.25):
**the remote haulers' ways through W0N1**. Swamp in W0N1 only loses 87% as much; with none on those ways (43 to 85 tiles a
map) 73% comes back (within 4 of the controller 43%, ways from the sources to the controller 22%; the pieces overlap).
It is not the cause of the rot (#348): `inspect` (2,000 ticks, maps 1 to 3, start 0) has it grow by about as much in three
places with swamp: drop spots 1.05 -> 1.68 per tick, the rest of our rooms 0.86 -> 1.59, abroad 3.50 -> 4.27. Upgraders'
ticks near the controller fall 9,308 -> 8,153.

## Idle creeps on a narrow way (#372)

`--from live --gcl 2 --passage 1 --raiders 200 --raid-room W0S1`, maps 1 or 3, 800 ticks (75 s in a sandbox) shows it: haulers
of a closed room stood on the only way to the controller, and `sinceRaid.W0N0` was 10.3 per tick on map 3 (now 22.8). Open
maps never showed it. A hauler parks only where the way from the spawn to the drop spot is narrow (`park.narrow()`, #378):
blocking a cross of five tiles 3 to 5 from the drop spot closes it or makes it over 5 steps longer. There, one near the
drop spot or on a way waits on a tile out of it (`src/park.js`). Elsewhere it only walks 4 tiles off the drop spot: the
walk to a parking tile gains nothing in open ground, and parking everywhere made Deploy refuse (-0.5%, one start). Walking
every idle one off lost 1.4% with `--cores 500` (error 0.65%); only those in the way: -0.3% (0.49%).
An idle creep that may stay where it is still has to be taken in from an exit tile first (`nearExit()`): left there, the game
carries it back into the closed room every other tick (303 room changes in 700 ticks against 2).

## A raid on a far room without a spawn (#398)

Invaders walk twice as fast as the settlers' miners and builders, so those die whether they work on or flee, and a new miner walks 450
ticks: the raided spawn stood at about 2,500 with the crew stepping out (`outpost.js`) as without. What it saves is energy: no crews
walk into a player's raiders (+21.8% in 4,000 ticks). Two guards (5 `ATTACK`, and a 750 shooter) get the spawn up under such raids, but
cost 2.0% over 20,000 ticks when nobody comes (error 0.66%); one costs 0.8% and wins nothing.

## The first raid on a far home with a spawn but no tower (#400)

It comes at tick 5,900 to 6,300 on maps 1 to 3. Live-like start, `gcl` 3, `beyond`, `detour`, 20,000 ticks, starts 0, 3 and 7.
Creeps that died per start, and when safe mode went on after the first hostile (`youngRaids` in `RESULT`, also in the lab):

| Variant | Change (error) | Map 1 died, safe mode | Map 2 (a pair) | Map 3 | Charge kept |
|---|---|---|---|---|---|
| `main`: safe mode once they are 8 tiles from the spawn | 1,034,305 | 4/6/9, +43 to +104 | 23/14/25, +200 to +303 | 2/2/2, +8 to +11 | 0 of 9 |
| `out`: the crew steps out | -1.1% (0.69) | 5/14/3, +90 to +107 | 11/10/10, never | 1/2/2, +8 to +11 | 3 of 9 |
| `own`: a fighter of its own spawn, if `wanted()` names one | 0%, the same run as `main` | as `main` | as `main` | as `main` | 0 of 9 |
| `soon`: safe mode once they have killed one of its creeps | -0.2% (0.57) | 1/6/1, +14 to +31 | 4/3/4, +23 to +29 | as `main` | 0 of 9 |
| `own` and `soon` | the same run as `soon` | as `soon` | as `soon` | as `main` | 0 of 9 |
| `out`, `own` and `soon` | +0.5% (0.57) | 1/4/1, +14 to +24 | 4/3/4, +19 to +38 | 1/2/2, +8 to +11 | 0 of 9 |
| `never`: `out` and `own`, no safe mode against invaders | -1.8% (0.61) | 6/11/4, never | 11/10/10, never | 7/6/8, never | 9 of 9 |
| **`tough`, shipped**: `own` with `T5 M1 A5 M1` (550), waits for the energy | -0.18% (0.57) | 7/6/7, never | 2/13/18, never | 4/4/4, never | 9 of 9 |
| `tough-now`: the same, only when 550 is there | -0.45% (0.50) | 7/6/7 | 2/13/18 | 4/2/2 | 7 of 9 |

**A fighter of the home's own spawn keeps the safe mode charge at no measurable cost**, so the two grown homes can still use theirs. No
variant gains energy: the lost crew costs next to nothing over 20,000 ticks. `wanted()` has no body at 550 capacity for what came (half of
these invaders are boosted, shooters need 800); `guardBody()` has one for a small melee invader, boosted or of a pair: in fights in the
engine it beat a boosted one 4 of 4 times, where four `ATTACK` and four `MOVE` won none. The order holds safe mode back only against
invaders, not below half the spawn's hits, and not after 300 ticks of a raid without a fighter.
Invaders don't attack a spawn they can reach: with no creep of ours in the room they end themselves (100 to 200 ticks with `out`).

## Slack in remote crews (#348, shipped with #350)

With several rooms, `haulerFor()` sizes a remote crew for `HAUL_SLACK` = 8 tiles more than the distance. Live-like `gcl` 2
+1.7% (error 0.42; `decayed abroad` 4.39 -> 2.51), rival map +0.1% to +6.8% per start, three rooms level (`gcl` 3 +0.9%,
error 0.45; three grown homes -0.5%, error 0.50). #348 did not ship it, as the lowest bucket on deep wide maps missed a
limit of 300 under `main`'s. That limit measured noise. The same runs (level 5, `gcl` 2, 20,000 ticks, starts 0, 3, 7):
actions per tick +0.05%, ticks below 5,000 19,980 -> 15,229, energy -0.1%, lowest bucket 3,014 -> 3,179. A gate on the
bucket (from 9,000 or 10,000) gained nothing.

Also dead: `LEFTOVER` 0 or 1, slack of 4, 12 or 10%, slack by swamp tiles, and these (live-like `gcl` 2, nine paired runs
each):

| Idea | Change (error) |
|---|---|
| Empty home haulers walk straight through swamp | +0.8% (0.8) |
| Remote routes count a swamp tile as 3 instead of 5 | +0.2% (0.8) |
| Both | -0.8% (0.6) |
| A drop spot with less swamp around it (a new container, 5,000) | -0.8% (1.1) |
| The plainest tiles at the drop spot for haulers | exactly `main` |

## Stray piles: haulers take what they pass (#351)

`hauler.scoop()` (own `guard()` in `main.js`, before the creep's role) picks up a pile beside a hauler in a room of ours, with several rooms.
A crumb makes an empty hauler count as loaded, so one that isn't delivering leaves the pile where that would change what it does (`keepsEmpty()`).
Live-like `gcl` 2, 10,000 ticks, starts 0, 3 and 7: +1.0% (error 0.37). Without `keepsEmpty()` +1.0% against +1.3% with it (one start); 1 tile at the source
or 3 at the controller changed nothing. With one room too: -0.5% from level 1 and -0.6% poor, raid failed on map 2, so it is off there.
**Where the piles come from** (2,000 ticks, maps 1 to 3, energy landing in our rooms away from sources and controller): 97% to 98% from
home haulers that die loaded of old age (their tombstone drops it), the rest from remote haulers' tombstones. Taking no new load under 50 or
100 ticks to live: +1.1% (error 0.34) and +0.3% against +1.0% without it (starts 0, 3 and 7), not in `src/`.

## Where the code is

Plan and split work by file: two changes to different files don't collide.

| Area | Files in `src/` |
|---|---|
| A home role: behavior, when to order one, body | `role.miner.js`, `role.hauler.js`, `role.upgrader.js`, `role.builder.js`, `role.harvester.js` |
| What a level 8 home can't use, carried to another room of ours | `role.carrier.js` |
| Renewing old, loaded remote haulers at the main spawn | `renew.js` |
| Picking up energy; delivering it | `energy.js`; `delivery.js` |
| Which role acts; the order of spawn orders | `roles.js`; `spawning.js` |
| Reading the room for the spawn | `survey.js` |
| Drop spot, containers, hauler size | `economy.js` |
| Neighbor rooms; fighters; who destroys invader cores | `remote.js`; `fighter.js`; `role.attacker.js` |
| Containers at the neighbor sources (#363); `remote.js` says when one is built | `box.js` |
| The third ring: rooms three steps out, mined only with two rooms of ours and CPU to spare | `ring.js`; `nextRing` in `remote.js` |
| What the rooms up to 6 steps out are like (`Memory.scouting`, from global level 2); who goes to look | `scouting.js`; `role.explorer.js` |
| One more room: which one, when; who goes there; one that is far from home (`Memory.settle`) | `settle.js`; `role.claimer.js`, `role.settler.js`; `far.js` |
| The crew of a far room that is raided before it has a spawn: who steps out and when they go back (#398) | `outpost.js` |
| Walking without a route in `Memory.remote` (explorer, claimer and settlers of a far room) | `walk.js` |
| Building plan; spawn rebuild; towers | `planner.js`; `recovery.js`; `defense.js` |
| What each controller level builds and how big its creeps get: a variant changes a row | `strategy.js` |
| Which of two spawns: the main one, those that are on, those that may order | `economy.mainSpawn` and `workingSpawns`: never `find(FIND_MY_SPAWNS)[0]`; `remote.orderingSpawns` and `shortOfTime` |
| The market: when a boost pays, the deals; lab and who fills it; mining the mineral | `market.js`; `boost.js`; `role.mineral.js` |
| Postures; stats; running totals (every `suicide` and `recycleCreep` goes through it) | `situation.js`; `stats.js`; `totals.js` |
| Who came into the rooms we see, where we lost creeps, and why a neighbor room brought less: reservations lapsed for 50 ticks and sources without a miner, with where it was and what the spawn did (`Memory.intruders`, `Memory.unmined`, only written down; issue #48 shows it without names) | `intruders.js` |

## Measuring an idea: the lab

When you don't know which of several designs or numbers is best, don't guess and don't measure them one after another
on the pull request. Measure them at once:

```
git checkout -b try-a origin/main      # one local branch per idea, each a normal commit
# ...change src/, commit...
git checkout -b try-b origin/main      # ...and the next one, from the same commit of main
npm run lab -- queue                   # how many jobs wait: push six variants, or two?
npm run lab -- <issue> push a=try-a b=try-b   # the whole round at once: up to three share a job with main
npm run lab -- <issue> --wait          # one table when all have finished, best first
```

- Each variant is played against the commit of `main` it branched from, on maps 1, 2 and 3 for 20,000 ticks, with the
  raid on each map. `better: yes` means it would pass Deploy's check.
- **One command per round, not one branch per idea.** We share 20 runners, and a job has four cores: four runs in it take about 1.6 times
  as long as one. `push` spreads the variants over as few jobs as fit, says how many minutes one may take, and refuses runs of more than 38 (`STOP_AFTER`) with
  what would fit. Never split starts by hand: `"starts": [0, 3, 7]` in one push, which splits them itself where they don't fit (#358; 40,000 ticks with three rooms: one job per
  start, `far.s0` and so on, one row in the table). All commits of a push need the
  same base, `sim/`, `tools/` and `lab.json`; a base from before #313 can't share a job (`take main in first`).
- Minutes a map job may take at worst (install and raids included), 20,000 ticks, by simulators in it (1 / 2 / 3 / 4 / 6): live-like, `gcl` 3 or more 23 / 26 / 30 / 34 / 55; three grown homes 22 / 24 / 28 / 32 / 51; live-like, `gcl` 2 20 / 22 / 26 / 29 / 47; wide and deep 18 / 20 / 23 / 26 / 41; wide 17 / 19 / 22 / 24 / 39; normal, from level 1 17 / 19 / 22 / 25 / 39; poor with keepers 15 / 16 / 19 / 21 / 32; poor, deep or not 13 / 14 / 16 / 18 / 27; level 4 with a rival or raiders 13 / 14 / 16 / 18 / 28.
  An unknown setting counts as the slowest.
- `stopped: time` in a cell is the clock, not the colony; `crashed: <signal>` is the simulator, and ` !` a colony that failed. A line below the table says how far such a run came: never use it as a score.
- `stop <name> ...` ends variants nobody needs any more; it wants the names of all that share the job. `clean` stops what still runs, too.
- From two starts on, `main` is played once, on `lab/main/<base>-<hash>`, which variants with the same base and settings
  share; the variant is played alone (`"alone": true`, added by `push`; `false` plays both in one job). The table shows no
  change until `main`'s run has finished. With one start, and in duels, a job plays both sides.
- For a quick look, commit a `lab.json` on the variant: `{ "ticks": 5000, "maps": [1] }`. Leave it out of the pull
  request: CI fails a pull request that has one. `"level": 5` starts both sides at that level, and `"wide": true` plays
  the wide maps. `"poor": true` plays the poor maps. `"gcl": 2` allows a second room. The raid ignores all four, and its energy is the `raid energy` column.
- **Try ideas with one start, then play the best one or two with `"starts": [0, 3, 7]` before the pull request** (one to
  five numbers from 0 to 30 in `lab.json`; not with a siege or a duel). The scores are then means. A change that `clear`
  doesn't call `yes` (more than twice its `error`) is no gain, so the simpler code wins. `better` alone says only that the
  mean is higher.
- How far one start is off from another of the same code (20,000 ticks; the first three rows are 66004a5, starts 0, 3, 7):

  | Maps | Against start 0, up to: average, one map | `error` with three starts |
  |---|---|---|
  | normal | 0.5%, 1.7% | 0.35% |
  | poor | 2.7%, 7.2% | 1.14% |
  | level 4, `gcl` 2 | 0.2%, 1.1% | 0.20% |
  | normal, 0201301 and 1cb9eab | 1.2%, 2.6% | |

  So a gain has to be about 0.7% on the normal maps to be `clear`, and about 2.3% on the poor maps.
  Run `--wait` in the background: it waits up to 60 minutes from the first map job's start and three hours in all, longer
  than a foreground command may.
- `{ "ticks": 10000, "scenario": "siege" }` in `lab.json` plays the siege: use it instead of the sandbox for defense issues.
- `{ "ticks": 20000, "scenario": "duel", "bot": "hivemind", "safe": 20000 }` plays both sides against that bot in one
  world (#138). It takes 10 to 20 minutes. The score is our controller energy, and a map passes when we keep our spawn.
  A rival may not play the same twice: average all of `main`'s duels on one base, and play the winner twice.
  Nine of `main`'s duels on 2393d09 gave 288,000 to 384,000 on map 1, 302,000 to 367,000 on map 2 and 289,000 to
  362,000 on map 3 (eight runs). A map of one run against its own `main` run said -17% to +34% for the same code, so judge against
  all of them. Against Hivemind's raider (400 hits, heals 12), at two runs for the first and last: the shooter sized to it
  with `hurt` kept per creep id +10.8% (in `src/`), `hurt` alone +0.6%. Shooter alone: pairs below 800 capacity -3.8%, at
  every capacity +1.4% (one run each), with one `MOVE` less at 550 +5.4% (three runs, one on maps 1 and 2 only).
- The last columns of the table are CPU and invaders next door, with main's in brackets. Compare the actions per tick
  (each costs 0.2 CPU; `moves/tick` are the walking ones). `(low bucket)` beside `better`: the variant's bucket fell below
  5,000 on a map where main's never did; a run below 1,000 fails. The mean CPU also moves with the machine. `-` means that a map didn't publish them.
  `spawn busy` near 1 means the home spawns are the limit: a change that needs more parts takes them from another role
  (`remote hauler parts` is the haulers' share; `spawnParts` in `RESULT` has every role).
- **Several changes that belong together: `npm run lab -- <issue> package <name> --wait`** (#275). It plays the commit whole and without
  each part (columns of `LEVELS` in `src/strategy.js`, named by `"parts"` in `lab.json`; README, "Test a whole package"), then
  the best for longer. Judge by `last/tick`, not by the total while it says `still building`. Run it again to go on.
- Push `origin/main` itself as a variant only when you need main's numbers on other maps or ticks; every result already
  shows main beside the variant.
- Open the pull request from the winner alone: `git checkout -b rt/<issue>-<slug> <winning commit>`. Put the lab table
  in the body, under "Lab". Then `npm run lab -- <issue> clean`.
- The pull request's branch gets only commits meant to be merged. No temporary scripts, no measuring commits and their
  reverts, no copies of `src/`, and never a changed `package.json` script to make Compare run something else. Each
  push there costs a Compare run of up to 16 minutes and tells the reviewer nothing.

## Playing against another bot

`npm run versus -- <bot> [--ticks n] [--map seed] [--json file]` plays both sides in their own copy of the world, with
the same start and 20 CPU. The defaults are 1,500 ticks and map 1. The bots are listed in `sim/versus.cjs`.

- Losing is not a failure: it exits 0 when both sides finished. Read the table and the `WINNER` line.
- Look at the energy over time and the errors before you believe a win. A bot that has stopped is no opponent.
- TooAngel reaches level 2 by tick 750, then spends until about tick 4,000 on five extensions before it upgrades
  again. A match shorter than 5,000 ticks only compares openings. Three of 5,000 side by side take about 4 minutes;
  run them that long only when an issue asks for it.
- TooAngel uses `Math.random`, so its side varies from run to run: at 5,000 ticks its score differed up to about 3 times between runs, enough to change the winner. Ours repeats exactly.
- The bot is downloaded at a pinned commit into a temp folder. Never commit its code or copy from it: TooAngel is AGPL.
- To see what the other bot is doing, read the world (`server.world.roomObjects`). It doesn't write our `Memory.stats`.

## The numbers that decide most designs

- A second spawn at level 7 (#195) is built and orders only while the home mines a room behind its neighbors
  (`remote.shortOfTime`). The warm-up of `"level": 7` then finishes it for free: take 15,000 off. Means of starts 0, 3 and 7 at 20,000 ticks
  over `main`: wide maps +21.1% (error 1.02%), two rooms on wide maps +4.1% (error 0.52%, lowest bucket 5,901), without wide maps exactly `main`; the bench line (wide map 1,
  5,000 ticks) 202,509 to 262,849. Rejected: always using it (not wide -5.4%, two rooms `bucketMin` 4,316), and a rule on
  how busy the first spawn was (85%: not wide -2.3%; 92%: wide +16%, two rooms -1.6%, the bench line -15%, as the 15,000
  came late). A third spawn at level 8 gave nothing over two.
- A level 8 controller takes 15 energy per tick (#199; from level 8, 20,000 ticks, one start; `main` 564,734 on the wide maps with
  `"gcl": 3`, 299,985 on the normal ones). 15 `WORK` of upgraders alone +1.2%; carrying the rest to another room 10, 20 or 30 per tick +31.4%, +32.1%
  and +31.9%, 20 after the missing remote crews +34.8%; buying `XGH2O` with it (`"market": "GH=9.15,XGH2O=18.57"`) +90% on the normal maps. No crews for the
  far rooms while 3,000 wait: +0.6%, less than the cap alone. Carriers leave 1,500 at home for the terminal: with 500 wide map 3 scored 10% less.
- A source holds 3,000 energy and refills every 300 ticks: 10 per tick. In a room nobody owns or reserves, it's half.
- `WORK` harvests 2 per tick, upgrades 1 per tick and builds 5 per tick. Five `WORK` empty a source.
- `CARRY` holds 50. One source needs about `10 * round trip ticks / 50` of them.
- Which crew holds a keeper room (#269). Creeps put at the entrance of the room of `--keepers`, played by a throwaway bot for
  900 to 1,100 ticks on maps 1, 2 and 3: 1 of 7 `RANGED_ATTACK`, 9 `HEAL`, 16 `MOVE` (4,100 energy) holds all three sources at full
  hits; 1 of 3, 9, 12 (3,300) about one; 2 of 3, 5, 8 (2,100 each) about two; 3 of 2, 4, 6 (1,600 each) between one and two, none lost. 3 of 3, 3, 6
  (1,500), 2 of 2, 5, 7 (1,900) and 5 of 2, 2, 4 (1,000) were wiped out on one map each, and 4 of 1, 3, 4 (800) freed at most a quarter. Walking
  loose, every crew died within 190 ticks: the first has to step only while all are beside it and rested, and the others `heal` it before it
  is hit, as 9 `HEAL` in reach undo the 100 damage of a tick.
- The same crew of three, played by the colony (#280; not in `src/`, the code is on `exp/keepers-280`): it holds the two nearest sources and mines 15 to 17
  per tick there, but has not paid yet (setting K: deep poor maps with `--keepers`, level 5, `gcl` 2, 40,000 ticks; 1,623,935 against
    `main`'s 1,633,373 from start 0, 1,627,578 against 1,639,174 from start 3, and 48,000 of extensions built for free in the warm-up on top).
  - The crew costs about 4 per tick, the miners 2, the haulers 5. The 16 extensions alone lost 1.4%.
  - Its post must keep 3 tiles from the keeper's real path to its source, not from the straight line: around a rock it walked into the crew.
  - Order the next crew as early as home needs to earn it: the ages of the present one say how long that was (100 ticks and more per creep).
  - Piles beside the sources lose 3 to 7 per tick. A container under each miner, built and mended by it, was worse: -12.1% on map 2 (start 3) and -4.0%
    on map 3 (start 7), as it cost more mining than the piles lose. Haulers from there must not serve far extensions.
  - Mining there draws invaders. With a rule that they close the room, rooms were closed for 9,000 to 19,000 ticks, against 600 to 2,400 with `main`: the
    crew has to fight them itself (on that branch, not measured).
- With several rooms a reservation about to run out goes before the home's next upgrader or builder (`remote.renewal`, #280): 1,640,588 against
  1,631,203 on the deep poor maps (level 4, `gcl` 2, 40,000 ticks, starts 0, 3 and 7), no loss; the simulator lets none lapse with `main` either.
- With several rooms every reservation is also built up to 400 ticks early, where a room's first reserver goes (#304, `EARLY_MARGIN`). `--contest 1000`, map 20261228,
  3,000 ticks, starts 0, 3 and 7: +50.1%, no room lost, where `main` loses one from each start. Ordered after everything else it came too late: exactly `main`'s score. Before
  missing miners +55.4%, with upgraders waiting too +53.9%, 1,100 ticks +57.2%: within or near the error, and all of them within 0.7% of `main` without a rival.
  A room whose reservation ended less than 1,500 ticks ago comes back before upgraders and before other rooms: with every reserver of the second home killed at
  once, 1,260 room-ticks without a reservation instead of 1,590 (6,000 ticks, maps 1 to 3 summed, means of three starts), the energy within the error. Read such a gap from `held`:
  `lapsed` in the totals also counts a reservation that one `CLAIM` holds at 1 tick.
- **Play a change to the order of remote creeps beside a rival from five starts, not one** (map 20261228, level 4, `gcl` 2,
  `--contest 1000`, 3,000 ticks, starts 0, 3, 5, 7, 11; one start alone swung from -30% to +60%). The first reserver of a mined
  neighbor goes before missing miners and haulers (#322): +25.3% (error 11.5%), and 0% to -0.1% without a rival (live-like
  `gcl` 2 and 3, wide). From the first miner on, or before the upgrader too: +28.6% each, within the error of that. Only once a
  rival was seen: exactly `main`, too late.
- A shared pool of remote haulers (#269, on `rt/269-hauler-pool`, not in `src/`): sent to the most energy per tick of the trip, they all waited at the
  nearest source (43% of their time idle against 22%, 2,000 ticks). Sent to where most energy waits, with earlier renewal: +0.2% on the deep poor
  maps (level 4, `gcl` 2, 40,000 ticks, starts 0, 3 and 7: 1,634,816 against 1,631,203, error 0.27%), and -2.5% from level 1 (one
  start; -0.2% without ordering 15% less `CARRY`).
- Roads on remote routes where the spawn is the limit (#218, not in `src/`; the code is on the branch `exp/roads-218`) don't pay:
  wide maps, level 5, 40,000 ticks, start 0, against `main`'s 1,496,411. All that pay back within 45,000 ticks with spawn time
  counted -1.7% (start 3: +0.3%), only while 1,000 waits at the controller -0.6%, every reserved route -1.3%, two roads
  at most -2.3%. Free roads gave +9.6% in 20,000 ticks. The spawn nearly always has a creep to order, so a road worker that
  comes after every missing miner, hauler and reserver is rarely ordered: maps 1, 2 and 3 had 21, 14 and 105 tiles at tick
  20,000. Ordered before a missing hauler, they had 293, 275 and 292, and it was worse: -3.9% (maps -5.1%, -6.6% and
  +1.1%). Its last 10,000 ticks gave -6.0%, -8.8% and +7.8%, so waiting longer pays on map 3 at most. A loaded hauler
  that passes can feed the worker by `transfer`, so it needn't walk for energy.
- A creep lives 1,500 ticks and takes 3 ticks per body part to spawn. One spawn can keep about 500 parts alive.
- Dropped energy decays, so a hauler must visit often. Every pile loses at least 1 per tick, however small: three
  miners at one source, or energy dropped in several places, cost as much as a small creep's whole output.
- So miners share one spot: those without the container under them hand their energy to the one that has it, and all of
  them to a hauler beside them. That cut decay in the first 2,000 ticks from 26% to 6-8% (#37).
- In the first 600 ticks the spawn's energy is the limit. Order small bodies as soon as it can pay for them; waiting for a
  full spawn while a pile lies at the source made the start slower.
- Total controller energy is the score. Energy spent on buildings lowers it at first and pays back later, so judge
  buildings at 20,000 ticks and not at 1,500.
- A container costs 5,000 energy to build. The tower keeps three whole for about 0.6 per tick. `containers` in a
  `RESULT` line lists the hits of each at the end.
- Builders only get energy the upgraders leave. Building the containers first with 4 builders and at most 2 upgraders
  beat building extensions first on seeds 1, 2 and 3 (#27). Judge such trades on those seeds, not only the default room.
  With remote income, spare `CARRY` and one-`MOVE` upgraders that turned around at level 2 (#134).
- Remote mining (`src/remote.js`) starts at level 2 with 300 capacity, but is ordered only in the `grow` posture
  (`src/situation.js`): without safe mode, not before the first tower is ready at level 3, or the raid takes the spawn on
  maps 1 and 2 (#68). Safe mode covers all of a lab run, so measure no-safe-mode rules with the raid and the siege. Starting it while
  extensions are still being built beat waiting for them on map 1 (#33).
- From level 4 the rooms behind the neighbors are mined too (#85): +4% at 20,000 ticks on `--wide`. Putting the neighbors
  and their reservations first lost in the lab then, and so did stopping while 1,000 waits at the controller. Since #196
  a neighbor is reserved as soon as its own sources are staffed: a spawn that is always busy never got to it (+4.2% on the
  wide maps from level 4, one start; ordering crews by energy per body part scored less). A limit of 8 sources
  in all won at 5,000 ticks and lost at 20,000 (-0.4%): judge stop rules on the long run.
- On the poor maps (#99) the rooms behind the neighbors opening at level 3 gave +12.9%. Reserving from 650 capacity gave
  +1.7% on maps 1 to 3. Seven extensions beside poor neighbors gave +13.7% on the poor maps (everywhere: -4.8% on 1 to
  3). Behind a reserved neighbor the rooms can be mined; behind an owned one they can't (`--reserved`). Limits on extension sites and even haulers from 550 did not pay once the far rooms were open.
- A neighbor somebody only reserved is looked at again after 300 ticks, or when its reservation can end (#106): +6.1% on
  `--lapse`. Waiting there with the scout, or reserving it first, added nothing. `lab.json` takes `maps` as numbers only.
- While safe mode lasts, extensions come before the containers at level 2 if the neighbors have two sources (#134;
  without that condition -3% on the poor maps, and containers at the sources only from level 3 gave +0.3%), and from
  level 3 on before them and the tower only while a neighbor is free for anybody to reserve (`racing()`, #124): +27% on `--poor --contest 6700`,
  +1.5% at 7500 (`main` keeps the room there since #116). A `RESERVE_MARGIN` of 300 or 600 and no new container site
  while racing did not pay.
- Against the rival of `--contest 1000 --level 3` (#179, maps 1 to 3, 20,000 ticks) `main` lost neighbors 19 times, and
  `RESERVE_MARGIN` 2,100 (not in `src/`, #177) lost none and scored +37.4%. One Hivemind duel on map 1 gave it -28.6%.
  A reserve of 1,100 ticks once a rival was seen, ordered before a missing miner (#177, `RIVAL_MARGIN`): six Hivemind
  duels on 0dce32f gave +10.4% over the six of `main` beside them (397,847 against 360,335), rooms lost 34 against 42.
  Older, on 90f08c9 (before #183, three duels each, against 16 of `main`'s): it gave +18.3% and +33.5% on that contest,
  with an end 5,000 ticks after the rival +3.5%, a margin of 1,600 after the miners +9.3%. Beside a rival that already
  holds a room: -0.4% (error 0.28%, not clear) on `--poor --lapse`, +0.7% on `--reserved`. Without a rival it is `main`.
- Renewing a reservation before the home's next upgrader or builder once a rival was seen (#266, several rooms; not in
  `src/`): level 4, `gcl` 2, `--contest 1000`, 12,000 ticks, starts 0, 3 and 7, +2.3% (error 2.43%, not clear). Only one
  of nine runs changed its energy (map 20261228, start 0: +19.7%). `thin` moved up too gave +2.2%.
- With no free neighbor source the far rooms open at level 2 (#107): +5.6% on `--poor --reserved` (means of starts 0, 3 and
  7). Opening with 1 free source too gave +2.9% on the poor maps for 8.7% more actions. Keeping an opened room open when
  the level asked for rises again (a neighbor turns free) adds 5.5% with the neighbor reserved from tick 1,500 and 1.7% from
  3,000 (10,000 ticks). `--lapse` can't show it: the room behind belongs to the other player there.
- Lending a lost room's remote haulers to the home sources was not worth it (#112, not in `src/`): -0.3% on `--lapse` from level 1, +0.7% from level 3, -0.5% from level 4, the same as `main` on the normal and poor maps. The crew dies of age soon. Recycling its miners and reserver was never measured: `suicide()` is not `recycleCreep()`.
- An armed creep of a player closes a mined room though it has hurt nobody (#156, until #262 for neighbors; rooms behind a neighbor still close): on `main` 46% of the closed ticks
  in duels against Overmind. Closing only after a hit (and after a creep lost unseen; not in `src/`) left the closed
  ticks as they were, because the creeps hit later: Overmind -1.7%, Hivemind +3.8% (two runs each). Closing also
  within 3 tiles of ours: -5.1% (two) and -7.6% (one). Alone, without the lost-creep rule: 0% and +5.8% (two runs each, 14,000
  ticks). Whoever opens such rooms must keep a guard from attacking those creeps (`act()` in `src/fighter.js`). A
  duel's report and lab table split the closed ticks by reason.
- With remote income the colony can't spend it at 300 capacity: up to 8 builders and extensions beside containers while
  1,000 waits at the controller gave +3.2%; lowering that limit to 500 for the creeps lost. Ten extensions at level 5 beat
  thirty by 8.8% over 40,000 ticks. At level 6 ten only tied with forty (+0.1%) and cost half as many actions again (#73).
- An upgrader walks once, so one `MOVE` pays (+2.3%), and ordering the next one ahead adds +0.9 points (#129; poor maps:
  +0.7% with both, +4.7% with one `MOVE` alone). 11 or 12 extensions for it don't pay (0%, -1.6%).
- With several rooms of ours, one with poor neighbors, upgraders are ordered for what is left of the energy mined after
  the living creeps' cost over their lifetime, one more only from 500 waiting; never off the level 8 cap or what carriers
  bring (#241). Level 5, `gcl` 2, starts 0, 3 and 7: deep poor +3.6% (error 0.87%), wide +0.9% (0.29%), one start normal
  +1.8%. A share of 0.75 instead gave +2.2% on the deep poor maps. Without the neighbor condition the lowest bucket of
  wide map 1 was 8,166 (`main` 8,685). With each home judged by its own neighbors: deep poor +1.8%, wide +1.5%. The same
  reduction in the second row's check: no gain (one start).
- Since #328 the creeps' cost comes off with any several rooms, one more upgrader waits for 1,000, and a source with a full
  container gets the `CARRY` it lacks and one more. Live-like start, `gcl` 2, 20,000 ticks, starts 0, 3 and 7, over `main`:
  +1.4% (error 0.22%). Alone: cost comes off +0.9%, with 1,000 +1.0%, full container +0.7%. Cutting the last upgrader to
  the missing `WORK` lost (-0.2%, 8,000 ticks, one start).
- **`FLOOD_PILE` is out again** (#336, #338): from 1,500 waiting at the controller the creeps' cost no longer came off the
  upgraders' income. Wide, level 4, `gcl` 2, 20,000 ticks, starts 0, 3 and 7: +1.0% (error 0.46%); live-like 0% (0.38%),
  wide level 5 -0.4% (0.43%), deep wide -0.2% (2.52%), deep poor -0.2% (0.39%), grown +0.1%. Beside a rival (map 20261228,
  level 4, `gcl` 2, `--contest 1000`, 3,000 ticks): -25.9% and -24.4% from two starts, -0.8% to -3.8% from four others.
  Measure "wide" with `gcl` 2 at level 4, as the benchmark plays it: #330 measured level 5 and missed a 1.3% loss.
  **Play a rule for more upgraders beside a rival too (`--contest 1000`, five starts).**
- What jammed there (#338): 2 of the 8 tiles beside the controller's container are the haulers' (`dropRing()`), and empty
  remote haulers whose room was closed stood on both for good. Loaded haulers used free places of upgraders until more
  upgraders took them: then nothing reached the container, and all upgraders stood dry. A closed room, from a rival, core,
  raider or invaders, and a full ring are enough.
- The same with one room of ours (#344): `standAside()` no longer asks for several rooms. Level 4, starts 0, 3 and 7, over
  f4a1647: `--cores 500`, 5,000 ticks, +4.0% (error 0.90%; 3 or 6 tiles from the drop spot +2.2%, so 4 stays);
  `--raiders 300` +3.1% at 2,000 ticks (1.46%) but +0.7% at 5,000 (0.88%, not clear); poor +0.5%, from level 1 +0.3%
  (start 0: 497,860 against 496,411), both 20,000 ticks and not clear. With cores the parked haulers stood right beside
  the drop spot (map 1, 2,000 ticks: 1,154 creep-ticks, upgraders dry 42.7% against 31.3%). On maps 1 to 10 the spawn is
  never nearer than 6 tiles to the drop spot (11 on maps 1 to 3), so the walk towards the spawn stays.
- With several rooms, swamp counts in the home ways (#333): a miner is due by the larger of the plain lead and the real way
  from the spawn (a swamp tile is five), and haulers are sized with the loaded way slow. Live-like with swamp and old
  containers, `gcl` 2, 20,000 ticks, starts 0, 3 and 7: +4.3% (error 0.34%), mined at home 36.9 to 38.79. Adding the swamp
  to today's lead instead was level (one start: +0.9% against +0.5%).
  **A sixth `WORK` in home miners did not ship:** alone -0.4% (not clear) there, on top of the swamp changes -0.1% though 39.84
  was mined at home, and on deep wide its lowest bucket was 2,529 against `main`'s 2,857. All three together: swamp +4.2%,
  wide +0.8%, grown -0.6%, neither clear.
- **Home miners due 40 ticks sooner cost the bucket** (#328, not in `src/`): +0.7% alone and +2.1% with the rest on the
  live-like start, but deep wide (level 5, `gcl` 2) fell from a lowest bucket of 3,004 (map 1) to 2,605 with all four and
  2,036 to 2,323 without one of the others. Only while the bucket is at least 9,000: map 1 3,319, but map 3 4,915 where
  `main` has 7,249. Without the 40 ticks: 3,023. Read the bucket map by map, on deep wide too.
- A home's own share of the neighbors (free sources without the rooms another home of ours takes, `ceded()`), not in
  `src/` (#245). Deep poor maps, level 5, `gcl` 2, starts 0, 3 and 7, over 2445727: seven extensions by it +0.3% (error
  1.00%; it was +2.1% on 4a5df29, before #243), the same and no second row by it +0.6% (0.75%), from starts 11, 17 and 23
  +0.6% (0.89%). None is `clear`. Deciding it once and keeping it scored exactly as asking anew. `SPARE_PILE` 500 with one
  room too, one start: normal -0.6%, poor -2.6%; with several rooms whether or not one is poor: normal -0.3%, wide +0.6%.
- A store for the surplus at the controller from level 4 (#101, not in `src/`) does not pay: a storage (30,000) with places for
  more upgraders gave -3.7% at 20,000 ticks and -1.8% at 40,000. A second container (5,000) with such places gave -0.6% at
  20,000, and -5.9% over 5,000 ticks from level 5. They save only about 0.3 to 1 energy per tick, and map 3 has no surplus.
- Storage, filler, links, extensions, bigger bodies and roads together at levels 5 and 6 (#267, not in `src/`; the code is on
  the branch `exp/base-267`, keep it) don't pay within the run. Deep poor maps, level 4, `gcl` 2, 40,000 ticks, start 0,
  against `main`'s 1,630,142: with all income piped from the hub to the upgraders -10.2%; with the far source's link sending
  straight to them (`all2`) -8.2%; that without storage -5.6%, without extensions -5.2%, without links -8.6%, without bodies
  -8.2%, without extensions and roads -4.7%, without extensions, roads and storage -1.3%, and also without links -1.2% (the
  best). These are mostly building cost, paid by **both** homes in the run: each `all2` home lost about 68,000 while building,
  about its whole gap together, and a finished home then ran at about `main`'s rate (+0.1 per tick; +0.4 without extensions
  and roads, one start and 8,600 ticks, so rough). So the ranking of the parts is mostly a ranking of their prices, and the
  -15% in the last 20,000 ticks is mostly the second home still building. Creeps cost as much as before: most hauling is on
  the remote routes. A link takes 3%, so piping 30 per tick costs 0.9. One filler can't serve a spawn 27 steps from the
  storage (hub at the controller: spawn busy 15%). An upgrader beside a link with one `CARRY` passes too little on. #278 has
  the table.
- With two homes, a 40,000-tick run from level 4 ends while the second one is still paying for its buildings: read each home
  with `npm run lab -- <issue> rows <name>` before you judge a building.
- More than the 42 per tick of six upgraders on the rich map (20261228, 20,000 ticks; #148, #153, #159): a second row of up
  to four, fed by `transfer` from the first, ordered from 1,800 waiting, only while income covers its `WORK` and only when
  the second room and the neighbors want nothing; none where the neighbors offer little (`remote.poorNeighbors()`). Means
  of starts 0, 3 and 7: rich +4.2% (624,620), maps 1 to 3 +0.1%, poor the same as `main`. #153 did not ship it because of
  -1.3% on the poor maps without that last rule over three starts; nine starts gave -0.1% (373,728 against 374,176), so
  that was mostly the start. The rule keeps the poor maps exactly at `main`. Ordered at 1,000: rich +3.8%, maps 1 to 3
  -0.6%. Ordered before the second room and the neighbors: maps 1 to 3 -0.8%. A reserver before the home upgraders lost
  (-1.9% rich, -0.5% maps 1 to 3).
  8 `WORK` with 12 extensions from level 4, on top of the second row, lost 2.4% on the rich map and 3.7% on maps 1 to 3
  (three starts). One start each: 8 `WORK` without a second row +0.5%, a second drop spot -1.4%. One start says little here.
  Early in level 4 more `WORK` pays (+8% in 5,000 ticks from level 4). In `inspect` 5,000 then lay at the neighbor sources
  while the container ran empty at times, so the haulers look like the next limit.
- With two rooms the second row stays (#168): leaving it out, extensions first in the second room, and both gave -0.1%, -0.3%
  and +0.1% on `"gcl": 2` wide maps (starts 0, 3 and 7), none clear. The -0.9% of #159 on the benchmark's `"gcl":2` line
  was one start.
- A second room (#94) gives +28% in 20,000 ticks from level 4 on the wide maps. A crew per source (miner, hauler, builder)
  has its spawn up at tick 1,300 to 1,650; builders alone (+18 to +23%) leave the energy at the sources. A room with one
  source gave +17%, and helping until level 3 lost.
  That was claiming a one-source room on the wide maps instead of a two-source one. Where no room has two (normal maps,
  level 4, `"gcl": 2`, 40,000 ticks), claiming one while a free neighbor keeps a source gave +3.5% (map 3 +7.1%); keeping
  2 gave +1.6%, and keeping 0 lost 1.2% on a poor `--lapse` map (#133).
- A third room (#222) is claimed once every room of ours is at level 4 with a spawn. A fourth one at 20 CPU has a rule
  of its own (#376, `remote.complete()`, below). From the third on nothing was ordered behind the neighbors of homes at level 4 or more, until #292 (below)
  gave them the CPU left over. Wide maps, level 5,
  `"gcl": 3`, 40,000 ticks, start 0, energy and lowest bucket on maps 1 / 2 / 3, against two rooms:

  | Rule from the third room on | Average | Lowest bucket |
  |---|---|---|
  | none, two rooms only | 1,906,817 | 8,045 / 7,406 / 9,937 |
  | the wait alone | 2,036,699 (+6.8%) | **2,910** / **4,489** / 9,937 |
  | nothing behind the neighbors (in `src/` until #292) | 2,000,002 (+4.9%) | 8,045 / 7,406 / 9,937 |
  | the same only under a bucket of 9,500 | 2,019,266 (+5.9%) | 5,305 / 7,406 / 9,937 |
  | no source there over 100 tiles away | 2,028,350 (+6.4%) | **2,699** / 7,406 / 9,937 |
  | 12 extensions from level 4 to 6 | 2,020,013 (+5.9%) | **3,685** / 5,425 / 9,937 |

  The numbers of #219 were measured with both claims open at once, over 20,000 ticks: three rooms 959,103 with a lowest bucket
  of **0** / 2,219 / 9,998, two rooms 896,897. Holding back crews and claims by the bucket's trend or above 50 to 65 creeps
  never saved map 1 then (739 to 2,117). The bucket is full when the third room is claimed, so it can't show what is coming.
- With three rooms at 20 CPU one rule spends the bucket (#292, `spends()` in `src/situation.js`): from full on, if 0.28 CPU per
  living creep is at most 90% of the limit, for 1,500 ticks, and not below 5,000 or over the limit. `--from live --gcl 3 --beyond`,
  40,000 ticks, start 0, against `main`'s 2,011,158 (52.09 per tick in the last 10,000): +5.7% (54.52), lowest bucket 9,846; a plain
  limit of 9,500 +4.5% (53.32), 9,805. With two rooms it is off: on the deep wide maps (level 5, 20,000 ticks) it left CPU unused
  and gave -1.9%, -2.2% and -4.8%, lowest bucket 6,861 against 3,023.
- What live's second home does when it stands at 750 of 800 (#292, `--from live`, `gcl` 2, 5,000 ticks, one start, a rarely filled
  extension and a crew lost at tick 0): the last hauler of a home source died, its successor for 800 waited 170 ticks, and every
  remote order behind it. Map 1 fell from 265,633 to 238,604. So `fit()` cuts home haulers too, also a source's first. Tried on
  top, average against 261,693: a full-size first hauler still waiting (`g-fit`) 261,626, remote haulers ordered before the old
  ones die 256,059, grown homes helping each other 259,912; a first hauler for what the spawn holds changed nothing.
  It costs CPU with two rooms: lowest bucket 6,637 against 8,919 (wide) and 3,114 against 3,427 (deep wide), 20,000 ticks, one
  start. Cutting only from a bucket of 5,000 or 9,000 did not help (deep wide 2,705 and 1,423).
- Until #292, with three rooms at 20 CPU, homes mined behind their neighbors only where every home from level 4 on has
  `poorNeighbors()` **and** a free neighbor source left (#238, `roomy()`; decided once per home and kept). Deep poor maps,
  level 5, `"gcl": 3`, 50,000 ticks, start 0, against `main`, for three rules:

  | Maps | 3 | 5 | 6 | 8 | 10 |
  |---|---|---|---|---|---|
  | poor neighbors only | +1.7% | **-2.6%** | +1.2% | +0.8% | +1.0% |
  | (c) and a free source in every grown home (shipped) | +1.7% | 0% | +1.2% | +0.8% | +1.0% |
  | (d) a home without one stays closed, others open | +1.7% | **-2.6%** | +1.2% | +0.8% | +1.0% |

  So on map 5, where the third room takes the first home's last neighbor source, the loss is not that home's own far
  rooms. On new maps 11 to 16, (c) is exactly `main` on 11, 12, 14 and 16, -0.6% on 13 and +2.1% on 15; (d) also
  gave +5.5% on 12 and +5.7% on 16, which (c) gives up, but it fails map 5. Wide maps 1 to 3 and deep wide maps 2 and 3 are
  exactly `main` with the first rule, which opens all that (c) opens. Asking only the home itself opened rooms on wide map 2
  (-1.4%). A creep limit can't tell the maps apart: 33 to 59 creeps with three rooms on the deep poor maps, 42 to 72 on the
  wide ones. Not shipped: a third room only with two sources (map 3 at 30,000 ticks +6.9%, but at 50,000 with the far rooms
  open 2,049,995 against 2,053,743), and the same rule for the young home (exactly `main`).
- A young home below 650 can't pay for a reserver, so a room it takes from the grown one loses its reservation (#233,
  seen live). Wide maps 3 to 6 and 20261228, `gcl` 2, starts 0, 3 and 7: a room that is reserved **now** stays with a
  home that has 650 (the narrow rule, in `minerOf()`) +1.1% (error 0.40%, clear), lowest bucket 7,058 as `main`. That
  with `keeps()` also falling back among the homes with 650: +0.8% (clear); that fallback alone: +0.3% (not clear). The
  broad rule, a home below 650 is never given a room that one with 650 can mine: -1.1% (clear), though one start had it
  at +2.0%. Open: a lapsed reservation still goes to the young home, and stays so until 650 where its route is shorter.
- With two rooms home's spawn can be the limit while the young room's is idle (#172, level 4, `"gcl": 2`). So a home below level 4
  gets a room both can mine when its route is less than 25 tiles longer (`YOUNG_LEAD`), but only from a home that mines
  another room behind its neighbors (`minesBehind`), and then keeps it until level 4 or until it stops growing. The gain
  holds only on wide maps: starts 0, 3 and 7 gave map 1 +3.6% and map 2 +3.0%, `bucketMin` 6,126, +1.7% over four maps.
  Wide map 3 shares a room (W0N0, 71 against 53) that the young home gets on `main` too, and 20261228 moves none: both
  exactly `main`. Without wide maps every map is exactly `main`. **Without that condition those lost 6 to 10%** wherever a
  room moved (rich 873,931 to 814,144, map 1 -10.2%, map 2 -5.6%): home had nothing else to mine and its spawn idled.
  Measure a two-room rule with and without `"wide": true`.
- Other limits for the same rule: only rooms home never sent a reserver to scored the same as `minesBehind` in the lab, but a
  grown colony has reserved its rooms before it claims a second one. Only while home had a source short of creeps for 300
  ticks still lost 2.9% without wide maps. 60 tiles did the same as 25. Counting the other home's crew gave +1.8% on wide
  maps instead of +2.4% (one start).
- A young home beside a grown one with time mines behind its neighbors from level 2 (#236): +10.1% on `--deep --poor`,
  level 5, `"gcl": 2`, starts 0, 3 and 7. Did not ship: level 3 where the grown one is short of time (+0.8% deep wide, map 3's
  lowest bucket 8,040 to 7,097); the grown spawn building the young home's far haulers (+0.4% over the rule, within the
  error); the rule while `crowded()` (`"gcl": 3`, 40,000 ticks: map 3's bucket 6,630 to 2,603).
- The young room's idle spawn builds remote haulers for a home whose spawns are all busy (#174), at a bucket of 10,000.
  With more than one room, a source with a hauler gets no second one for 1 or 2 missing `CARRY`. Level 4, `gcl` 2,
  starts 0, 3 and 7: wide +2.5% (error 0.38%, lowest bucket 5,942), not wide +1.4% (0.34%). At 9,900 the bucket fell to
  4,584 (one start), and without the leftover rule to 4,851. With one room the rule is off: from level 1 it lost 1.6% on
  the poor maps (error 0.85%). Read `bucketMin` of a two-room variant, not only its score.
- With several rooms a miner beside its container keeps its energy until two more ticks of it don't fit (#211): wide
  maps 1 and 2, `gcl` 2, starts 0, 3 and 7, lowest bucket 6,640 to 7,867 and 5,704 to 8,018, energy -0.1% (error 0.50%).
  With one room it is off: the normal maps lost 0.3% (one start). The same for `handOver()` to a hauler did not ship:
  on top of it +0.5% (error 0.52%), and map 1's bucket 6,686.
- **A fourth room at 20 CPU** (#376, `remote.complete()`) is claimed only while the big crews are on (`remote.cramped()`), every home has its
  26 extensions, and the room has two sources; no fifth (`MOST_ROOMS`). `"from": "grown"`, `gcl` 4, 30,000 ticks, base 9b5950b, maps 1 to 3, starts 0, 3
  and 7 (`one`: start 0), energy per tick in the last 10,000:

  | Variant | `main` | Variant | Last 10,000 (error) | Total | Lowest bucket |
  |---|---|---|---|---|---|
  | **a room with two sources (shipped)** | 76.1 | 84.3 | **+10.8% (0.5)** | +3.4%, all nine runs ahead | 7,528 |
  | the same, and a lapsed room behind the neighbors renewed also while the CPU is short | 76.1 | 84.3 | +10.7% (0.5) | +3.3% | 7,528 |
  | only a room with one source (`one`) | 76.4 | 72.5 | -5.2% (3.0) | -6.5% | 8,428 |

  The fourth home is W2S1, which we mined already: no more energy is mined, but creeps and rot cost less. It is about level in total only at tick 10,000
  and pays after that. W0S1, behind a neighbor, is then without our reservation for up to 7,200 ticks (map 2), and for 85% of these it has no miner either:
  the brake rests its source while the fourth home is young, and the reservation ends with that. So renewing it earlier does nothing.
  In the totals a source-tick without a miner counts as `unreserved`, not `none`, where the room's reservation has lapsed: add both.
- Fewer actions for the same work (#291; deep poor maps, level 5, `gcl` 2, 40,000 ticks, start 0, `main` 1,644,425 and 40.7
  actions per tick). Shipped, with several rooms and only while the bucket is below 9,000 (`SAVE_BUCKET`): haulers and miners wait for a full load.
  Always on it lost energy (starts 0, 3 and 7: -0.5%, actions 41.1 to 39.3; wide, `gcl` 4, one start: -1.4%, piles lose more). Limits,
  wide maps, `gcl` 4, one start, against 2,059,143 (lowest bucket 8,197): 9,500 -0.2%, 9,000 +0.2% (8,915), 8,500 -0.4%, so within
  one start's noise. Not in `src/`:
  - A fourth room, with two `CARRY` per `MOVE` from the third on (wide, `gcl` 4, one start): -2.3% against three rooms, lowest bucket 5,578.
  - Two `CARRY` per `MOVE` in remote haulers: 10% fewer steps, but the way back takes twice as long, so 12.5% more energy in
    haulers: -2.1%, 38.4 actions; with full loads -3.5% and 35.6. Home haulers too: -7.4% and 34.1.
  - That with 18 extensions from level 5, miners of 10 and 9 `WORK` and upgraders of 11: 30.6 actions, but -9.2%, and -10.2% in the
    last 20,000 ticks, so it did not pay back. The first home gets its extensions free there (warm-up).
  - A miner with more `WORK` needs no rule for idle ticks: `harvest` on an empty source costs nothing.
- **Extensions at levels 7 and 8 with several rooms** (#388, `remote.extensions()`, the `shared` columns of `strategy.js`). Base b7f4ecd, `"firstLevel"`,
  20,000 ticks, maps 1 to 3, start 0 (the first row 0, 3 and 7, the two `gcl` 2 rows 0 and 3), against `main`'s 50 or 60; the rate is energy per tick in the last 10,000:

  | Start | Extensions | Total | Rate, `main` -> variant |
  |---|---|---|---|
  | grown, `gcl` 3, level 7 | **26** | +6.5% (error 0.36) | 76.5 -> 76.8 |
  | grown, `gcl` 3, level 8 | **26** / 50 | +5.0% / +1.4% | 69.6 -> 69.3 / 69.3 |
  | live, `gcl` 2, level 7 | **10** / 26 | +16.9% / +10.3% | 52.2 -> 52.1 / 52.3 |
  | live, `gcl` 2, level 8 | 10 / **26** | +11.7% / +8.8% | 43.6 -> 44.4 / 44.6 |

  Three rooms before the big crews (live, `gcl` 3, `beyond`, `detour`, level 7, start 0): 26 +13.3%, ten +10.7%; rate 65.6 -> 64.7 and 60.9. So 26
  from level 7 on in a crowded colony. With 26 the switch (`Memory.cramped.on`) often comes late or never, which #392 tried to mend, without a change to `src/`:
  40,000 ticks, `gcl` 3, level 7, start 0, base d76307f, maps 1 to 3, with / without `beyond` and `detour`. **Switching at once with a home at level 7** gave
  +3.1% / **-5.2%** (starts 3 and 7 with them: +2.3% / +2.4%). **That and building the level 7 home first** +3.5% / **-5.4%**, **or last** +2.7% / **-5.0%**.
  Without the made-up rooms no source lies idle, so the big crews are only a cost: don't switch by level. Should live have idle sources behind its neighbors,
  "first" did best (`exp/big-crews-first-392`). Counting the brake's ticks without the "in a row" (1,500, less the time nothing is held back; both shares) played
  exactly as `main` on every map, with and without them: it doesn't bring the switch.
  At level 8 with two rooms 26 pass ten about 99,000 ticks after the run (rate +0.23, error 0.15): close, so look again before you rely on it. With one room nothing changed. Judge what is bought early by the rate at the end
  and by when the dearer one catches up, never by the total alone. A job with three simulators of 20,000 ticks took 22 to 30 minutes.
- More extensions with three rooms at 20 CPU (#307): 26 at levels 5 and 6 (20 at 4), once the creeps are over `spends()`'s
  forecast. **Not in `src/`**: the code is on `rt/307-fewer-bigger-creeps` (keep that branch). 40,000 ticks, start 0, `gcl` 3,
  base b1cde1b, `main` -> rule:
  - Live-like with `--beyond`, energy per tick in the last 10,000, mean of maps 1 to 3: 68.56 -> 75.51 (+10.1%).
  - Wide map 1 (level 5), total: 2,246,581 -> 2,106,361 (**-6.2%**, the limit was -5%, so it was not merged).
  - Wide map 2 (level 5), total: 2,031,752 -> 2,025,445 (-0.3%).
  - Live-like without `--beyond`, per tick in the last 10,000, mean of maps 1 to 3: 55.64 -> 52.31 (**-6.0%**).
  - The same, total: 2,162,115 -> 2,000,299 (**-7.5%**).

  It saves actions, so it pays only where a source lies idle for want of CPU. Without one it is only a cost: without the
  made-up rooms it mines the same (88.1 and 87.9 per tick) and the 6.7 actions per tick saved (53.4 to 46.7) buy nothing. On
  wide maps 1 and 2 the first home's spawn is the limit (busy 0.78 and 0.72). Also failed on wide map 1: three spawn rules
  (-4.3%, -5.1%, -8.1%; 40,000 ticks, base 8dc4237), 18 extensions (-4.0%) and extra ones only at levels 5 and 6 (-4.5%; both
  60,000 ticks, base 78aeccd). Without the forecast rule, wide map 3 lost 9.1% and deep poor map 3 lost 6.7%. Not judged:
  even splits, upgraders of 15 `WORK` and earlier far reservers, on `exp/creeps-307`. Try again if #48 shows live mining a
  room behind E58S49, or sources idle for want of CPU.
- The same switched on by the brake on the neighbors' crews instead of the creep count (#356, `remote.rests()`, in `src/`):
  the brake alone keeps a source without its miner for 1,500 ticks in one home; built in one home at a time. Base 4013bff,
  40,000 ticks, `gcl` 3, start 0, maps 1 to 3 against `main`. Detour map: total +2.5% (2,517,130 to 2,579,707), per tick in the
  last 10,000 64.9 to 74.9 (+15.4%), lowest bucket 7,764. Wide maps 1 to 3: exactly `main` (never on).
  With 500 ticks: detour +2.1%, but wide -8.0%, -1.2%, 0% (on at about tick 25,000 on map 1, where the home's spawn is the
  limit). No use: `shortOfTime` as a second condition (nothing changed on wide), and a limit on what the held back sources
  would bring a tick over all homes, 500 ticks long: at 15 on only on detour map 1 (-0.5% in total), at 20 never. Before that,
  the same rule against other ways: 18 extensions by creep count -0.8%, 26 by creep count +2.6%, 500 ticks with all homes
  building at once +1.8%. The resting crews come back by themselves. Deep poor: exactly `main`. Three grown homes: the idle
  sources lie behind the neighbors, where nothing is ordered while the CPU is short (`further`), so it goes on late or never.
- Containers at the neighbor sources once three rooms have grown (#363, `src/box.js`): built in one home at a time (`BOX_TURN`), and no
  haul slack where one stands. Live-like with the detour, `gcl` 3, `"warmUp": "own"`, 40,000 ticks, starts 0, 3 and 7, each run against
  `main` 8503031's of the same map and start; energy per tick, mean change (standard error of the paired runs):

  | Variant, maps | Last 10,000 | Total | Pays back | Lowest bucket |
  |---|---|---|---|---|
  | **one home at a time, no slack (shipped), maps 1 to 3** | **+0.93 (0.37)** | -0.4% (0.29) | about 55,000 | 6,051 |
  | the same, map 1 | +1.42 (0.63) | -0.4% | about 53,000 | 7,714 |
  | one home at a time with the haul slack, map 1 | -0.04 (1.32) | -1.0% | never | 7,714 |
  | the same, maps 1 to 3 (9 runs) | +0.31 (0.66) | -1.1% (0.37) | never | 6,051 |
  | all at once without slack, map 1 | +0.51 (1.56) | -1.0% | | 7,714 |

  Grown, 10,000 ticks, maps 1 to 3, starts 0, 3 and 7, last 5,000 (`main` 74.09): all at once +1.51, without slack +1.16, one home at a
  time still building. Rot abroad fell from 7.8 to 1.9 per tick. Two rooms are exactly `main`. Pays back is the tick where the total
  catches up at the rate of the last 20,000. A `Lab curve` notice holds the mean over its job's starts; `main` of a run split by start is
  one `lab/main/` branch per start, named in the variant's `lab.json`.
- **The containers stay (#367).** The benchmark's 10,000-tick three-grown-homes line fell with them, but `"from": "grown"`, `"warmUp": "own"`,
  40,000 ticks, maps 1 to 3, starts 0, 3 and 7, `main` 5bbe971 against itself with 1d6c9de's `src/` reverted (a hauler still emptying a standing
  container) has `main` ahead. Energy into controllers per tick, `main` less the variant, eight whole pairs (standard error):

  | Ticks | 0-5k | 5-10k | 10-15k | 15-20k | 20-25k | 25-30k | 30-35k | 35-40k |
  |---|---|---|---|---|---|---|---|---|
  | Gain | +0.28 (0.21) | -1.31 (0.76) | +1.27 (0.35) | +1.60 (0.54) | +1.22 (0.39) | +2.10 (0.68) | +1.38 (0.46) | +0.76 (0.59) |

  From tick 10,000 on +1.39 (0.33); the limit set before was 0.57 and twice the error. Rot abroad 3.89 against 7.88 per tick, repairs 5.00
  against 1.25. Judge them at 40,000 ticks, not by the 10,000-tick line, where they are still being paid for.
- A `Lab curve` notice has only the mean of the starts in one job: for pairs by start, push one start per variant name. Both sides of a 40,000-tick
  grown start in one job can reach the time limit (one of six maps stopped at tick 39,750).
- The grown homes send the young third home's miners and haulers after its spawn stands (#365, not in `src/`, the code is on
  `exp/grown-homes-help-365`): **it wins 15,000 ticks by up to 21% and loses 40,000**. Live-like with the detour, `gcl` 3, `"warmUp": "own"`, base
  1d6c9de, maps 1 to 3. 15,000 ticks, start 0, `main` 727,454; remote miners and all creeps are means of the rows from tick 3,440 to 10,320:

  | Variant | Energy | Remote miners | All creeps |
  |---|---|---|---|
  | help until 650 capacity (played for 15,000 ticks only) | +21.1% | 5.5 | 71.2 |
  | help until level 4, builders sent too | +18.6% | 5.3 | 71.8 |
  | help until level 4 | +17.5% | 5.4 | 71.2 |
  | help until 550 capacity | +16.0% | 5.5 | 70.7 |
  | ten extensions at level 3, alone | +1.3% | 5.1 | 69.0 |
  | at most 4 builders in the young home, alone | +1.0% | 5.1 | 70.7 |
  | `main` | | 5.1 | 69.7 |

  Help until level 4 with at most 4 builders, 40,000 ticks, starts 0 and 3 (six pairs): total -2.9% (1.3), last 10,000 67.5 per tick against 75.0
  (-7.5, 2.5), ahead until about tick 26,000 to 39,000 on four pairs. On those four the switch for the 26 extensions and the containers (`Memory.cramped`)
  never came on within the 40,000 ticks: the homes stayed at 800, 800 and 650 capacity at tick 39,560, where all of `main`'s had 1,600 (theirs were over
  800 by tick 5,160). So their gap in the last 10,000 ticks (9 to 14 per tick) would not close. The early lead is that unpaid bill (56,000 built against
  190,000 at tick 15,000). On the other two pairs the homes were over 800 by tick 5,160, as with `main`, and the total was still -1.6% and -1.2%. The creeps
  saved at home became upgraders and remote haulers, not remote miners. So **don't judge a change to the young third home by the benchmark's 10,000-tick
  line**: this one gained 15% there on six pairs. Play 40,000 and look in `Lab rows` for the grown homes' capacity rising over 800. Energy built doesn't
  show it: these four passed 60,000 without the switch, by about 5,000 as the third home reached level 5 (its second tower, by the amount).
- Which start answers which question (#309, #361): what three rooms earn once grown, `"from": "grown"` with 10,000 ticks: read the energy per
  tick of the last 5,000 from the `Lab curve` notices of the map jobs, as the mean of maps 1 to 3 (one map swings by 5), not the total; how fast the third room grows, or when a building pays back in all, `"from": "live", "gcl": 3,
  "beyond": true` with 40,000; what live does now, the same with `"gcl": 2` and 10,000. The first 5,000 ticks of a variant that builds are its price.
  A change that acts before the run starts (a room opened or claimed earlier) needs `"warmUp": "own"` beside `"from"` (#317), or the warm-up of `main` hides it.
  The grown start is the colony after it has paid for its growth. What a change costs or brings while it grows shows in the
  `beyond` line, not here. **Don't compare its scores with those from before #361** (no swamp, 10 / 10 / 7 extensions, no detour).
  Renew `sim/grown.json` when `main` builds other extensions or crews, holds other rooms or takes another way to them: levels,
  progress, extensions and neighbors at tick 40,000 of `--from live --gcl 3 --beyond --detour`, then check `main` from it against that
  run's ticks 30,000 to 40,000 (energy per tick within 3% in the mean and 8% on each map, mined and creep cost within 5%).
- The grown start of #361 against `main` 1b885b5's long run (`--from live --gcl 3 --beyond --detour`), ticks 30,000 to 40,000,
  start 0, maps 1 to 3, 10,000 ticks: energy per tick of the last 5,000 72.1 / 73.2 / 77.1 against 70.9 / 74.2 / 79.7 (-1.1%),
  mined 135.6 against 135.5, creep cost 48.5 against 47.0 (+3.2%); starts 3 and 7: 71.1 / 72.8 / 78.3 against 68.0 / 73.0 /
  78.8. A third home by map, as the long run has it: 72.1 / 76.8 / 79.0 (+1.4%), so one home serves. Without the swamp:
  80.6 / 78.2 / 79.8 (+6.2%). Handing over `Memory.cramped` changed nothing, to the digit: with the extensions built, the
  switch has nothing left to do in `main`.
- From the start of #317 (points of 2026-12-31 11:55, `gcl` 2, 20,000 ticks, maps 1 to 3, start 0) the homes reach levels 6 and 5 between ticks 5,200 and 7,700, and the
  only thing built after that is the second home's second tower. Energy per tick in steps of 5,000: 56.4, 49.7, 51.0, 53.7, so level 6 brings nothing by itself. With live's market every number is the same: at
  0.33 energy per unit of fee a unit of energy brings 0.75, and neither a boost nor the sale of the mineral pays.
- Claiming far from home (#295): from the live-like start W1S0 (two sources, four rooms away) is owned 170 to 210 ticks into the run, and the
  slowest settler walks 326 to 390 ticks there, so no limit from 400 up changes anything, and 250 rules the room out. The explorer
  has seen every room by then: the longest wait for it on any start was 446 ticks. Waiting, or going further, although a room with two
  sources is nearby only came later there (wide map 3: tick 570 against 150), so that room is still claimed at once.
- The same behind a detour (#354, `--from live --gcl 3 --beyond --detour`, `"warmUp": "own"`, 10,000 ticks, start 0, base e392405). With 4 or 5 steps
  every map claims a one-source room we mined before; 6 and 8 give W1S0, W2S1 and W2S1, two new sources, at ticks 300, 330 and 280. The slowest settler
  walked 428 to 483 ticks (reckoned 491 to 510), so a limit of 500 rules out maps 2 and 3 and 600 none (`src/` has 800, as live's way may be longer). Energy against `main`'s 498,081, and the lowest bucket:
  without a brake +10.8%, 0; no new neighbor crews unless `spends()` +10.3%, 0 (only in homes below level 4: +10.1%, 0); that, and below a bucket of 7,000 no
  neighbor miner that died is replaced +7.9%, 5,919, but 4,367 over starts 0, 3 and 7 on 0049fff; below 9,000 +3.8%, 6,151; below 7,000 or with more than 71 creeps
  (in `src/`, `braked()`) +8.1%, 6,273. What empties it is the young third home at 300 capacity: 27 small haulers and 6 builders,
  91 creeps about 4,000 ticks after the claim, where 20 CPU feed about 71. A limit of 7,000 on the claim can't help: the bucket is full then.
  Variants of the brake, starts 0, 3 and 7, old map / detour map, change and lowest bucket (on 0049fff): the shipped one -3.6%, 7,446 / +7.9%, 6,051; shedding
  by the creep count only below 9,000: -2.0%, 7,828 / +9.2%, 4,367; below 8,500: -1.6% / +9.8%, 4,367; 80 creeps: -1.5% / +9.8%, 4,367; a rested source
  back from 9,000 (`c`): -3.8% / +8.6%, 6,051; `c` with 9,000: -2.8% / +8.9%, 4,367; with 80: -1.8%, 4,770 / +9.5%, 4,367. Shedding later than at 71 creeps is
  too late. The shipped one over 40,000 ticks (start 0): +18.7%, lowest bucket 7,783.
- Waiting for a better room instead of claiming a one-source room we mine (`exp/third-room-wait`, live-like, `gcl` 3, no `--beyond`, 40,000 ticks, start 0): -2.4%.
- That claim needs #302's one CPU rule for all homes: without it the lowest bucket of the live-like start over 40,000 ticks was
  2,886, with it 6,084 (maps 1 to 3, starts 0, 3 and 7; +31.4% over `main` alone, start 0).
- The third ring (#300, `--from live --beyond`, `gcl` 2; three steps, reserved, sources that leave 4 per tick or more): W1S1 costs about 11 creeps and 7 actions
  per tick. 40,000 ticks, maps 1 to 3, starts 0, 3 and 7: the last 10,000 +1.6% (error 0.4), the total +1.9% (0.2), lowest bucket 9,785; W1S1 was without our
  reservation for 6,500 ticks on average. An empty ring costs about 3,400 first. Only one source fits. Deep wide maps: bucket lows as `main`'s, ticks below
  5,000 2,388 against 2,340.
- Never reserving the third ring gave -0.25% on the total for about 3 fewer actions per tick, and renewing its lapsed reservation early gave no gain (#312).
- That ring opened too early in two cases: beside a young second home (deep wide map 3 -4.1% in 2,000 ticks), and right before a claim (-1.9% in 700). A full
  bucket says nothing there, so ask for the state of the rooms too (`rings()`).
- A two-source room that a core or the invaders' reservation holds is waited for, `RECHECK_TICKS` in a row at most (#168):
  before, a one-source room was claimed for good.
- A reserved source gives 10 per tick instead of 5. One `CLAIM` (650 energy with its `MOVE`) holds a reservation level for
  the 600 ticks it lives, less the walk, and two build up a reserve. A room we can't see hides how much is left, so its last
  tick is kept in `Memory.remote` (#44).
- Invaders first come to the mined rooms at about tick 15,000 to 17,000 on maps 1, 2 and 3, to all of them within 1,000
  ticks. A room nobody clears stays closed for about 1,500 ticks (#70).
  The first invader of a raid is always a melee one. One with only `RANGED_ATTACK` runs from what is closer than 3 tiles,
  so a melee creep never catches it, but it stands still at 3 and loses to a tough shooter (`src/fighter.js`).
- A pair of the game's small invaders is fought one at a time (#373, `PAIR_*` in `src/fighter.js`): 6 `ATTACK` 5 `MOVE`
  (730), then shooters for 750, three fighters at most. The shooter has no `HEAL`, so damage stays. `--raiders 200
  --invaders pairs` (`"invaders"` in `lab.json`) sends such pairs; big, lone and players' creeps are fought as before.
- One small invader wipes out a young room without a tower (#252): deep poor map 1, the whole colony fell from 62 creeps to
  26, as `needsSafeMode()` only looks near the spawn. A grown home sends a fighter there. Safe mode is not the answer: the
  room's charge would leave the main home without for 20,000 ticks, and the simulator can't show that. A fighter from the
  young room's own spawn scored exactly the same as without it, so it is not in `src/`.
- Against a player's shooter a fighter walks on until it is beside it (invaders and `ATTACK`: 3 tiles), and stays while the
  enemy it hit is in sight, disarmed or not (#182): Hivemind duel +4.4% (three runs against seven of `main`'s), ticks closed
  by a player who hurt us about halved. A small shooter's parts in turns (-6.5%) and leaving a lost fight for the tower
  (+3.7% together with the two, against their +9.1% in their first run; one run each) are not in `src/`.
- A player's raider whose weapon is broken while its `HEAL` works still counts, if it has hurt us (#178), so the limit of
  two fighters holds. Two Hivemind duels: +8.3% and +2.4% against the `main` beside each (+5.4% together), closed ticks
  up, as a disarmed raider closes the room now. Two fighters at one enemy that one can't beat, and a count that starts
  again after 500 ticks, were measured in #208, below. The newer pairs code (also against invaders) is on the branch
  `rt/208-fighter-for-every-raid`; keep that branch.
- A duel splits the closed ticks without a fighter by why (#208). `main` on 4416b1c, five Hivemind runs of maps 1 to 3
  with `"safe": 5000`, 25,521 ticks: never hurt us 13,543, no body wins 5,099, taken 3,969, no way 1,470, wanted but not
  ordered 1,350, not seen 90, count used up 0. Against that base's average of 349,378, none in `src/`: pairs (one run;
  only 2 ordered, both against a player) -7.2%, pairs with the count starting again (one run) -5.3%, the count alone
  (three runs) -0.8%, one of them +14.3% against its own `main`: that was noise. The count was not used up in those 15
  maps of `main`, but in one later duel of the same `src/` (map 1) for 941 of 2,446 ticks. On the wide `gcl` 2 maps
  (starts 0, 3 and 7) the count alone and pairs were both exactly `main`. A second fighter in a wave: wide `gcl` 2, one
  start, -0.2% with closed ticks 6,861 to 4,604.
- A raider that kills a lone creep with one blow leaves the room dark before the hit is in the event log (#281). A creep
  lost there (`totals.losses()`) closes it. In the lab (8 `ATTACK` raider, 10,000 ticks) that never happened, as a miner or
  hauler is always hit first, so every variant scored exactly as `main`: only the unit tests exercise the rule.
- Which raiders no body beats (#255; the duel's report names the three most frequent as `hits/damage/heal`, and counts
  more armed creeps than anybody goes to as "too many"). `main` on ddc7713, seven Hivemind runs of maps 1 to 3 with
  `"safe": 5000`, 104,910 closed ticks: never hurt us 18,241, no body wins 9,735, taken 9,054, count used up 2,821, no way
  2,099, wanted but not ordered 1,819, not seen 569, too many 464. Nearly all raiders nobody beats are melee: 1200/200/12,
  1400/150/24 and 1000/170/12, which the melee body of today beats from 910 to 1,040 capacity, and 2000/330/24 (1,820).
  Over 40,000 ticks with `"safe": 20000` (map 1, two sides of `main`) no body won for 9,503 and 7,671 ticks: mostly
  1400/150/24, and a shooter 1000/30/24 that only one with `HEAL` beats, from 1,300.
- A melee raider also takes six pairs from a margin of 0.8 where nothing has 1.5 (#258): its `ATTACK` breaks too. Its
  1200/200/12 and 1000/170/12 are two creeps, the second a shooter of 600/20/12. A `TOUGH` body and a fight played out
  part by part removed "no body wins" no better than that in the lab.
- Since #262 a player's creeps that have hurt nobody leave a neighbor open, four `RANGED_ATTACK` take on the 600/20/12
  left of a pair, and one `SHOOTER` beats 1000/30/24 (its guns break first), which the two notes above miss. With
  `--raiders 1000` (level 4, 10,000 ticks) that was +10.8% and closed ticks 18,169 to 3,541; the margin alone gave +0.4%, four
  `RANGED_ATTACK` alone +2.5%.
- A grown home sends the fighter that a young second room can't pay for (#264): deep poor maps, level 5, `"gcl": 2`,
  `"raiders": 1000`, 10,000 ticks, one start, +6.5% and closed ticks 15,509 to 7,003 over three maps. Sending only while
  no room of its own wants one, only while the raider lives long enough, and also after `FIGHT_TICKS` until it dies all
  scored exactly the same, so none of them is in `src/`.
- Tried for #255, none in `src/`, against the 341,008 of those seven runs (map 1 had 296,648 to 465,367 for the same code):
  a shooter with `HEAL` and 20 or 30 extensions after 300 ticks of a raider that only they beat -2.1% (one run); a crew of
  up to three reservers that takes a neighbor back with `attackController`, only where they can finish it +8.3% (one run),
  always and with a second crew +4.3% over three runs (362,397 against 347,585, error 5.2 points), -9.2% in one duel of
  40,000 ticks (729,380 against 803,706), not in `src/`; that last one with the extensions +7.7% and +2.3%. The code is on `exp/retake-255`, with the extensions on
  `exp/neighbors-255`; keep those branches.
- Invader cores (#51, `--level 4 --cores 500`, 5,000 ticks, starts 0, 3 and 7): a neighbor is lost 1 to 52 ticks after its core comes, as one
  reserver only keeps the level, and once the core is dead we wait about as long again as it held the room. Two attackers
  per core and a reserver that takes the rest down with `attackController` gave +60.4% (error 2.5%). One attacker gave +51.1%.
  Without that reserver one attacker gave +33% to +36% (one start), whatever its `MOVE`. One attacker with a
  reserver sent beside it, while the core still stands, gave +53.0%.
- The simulator stops processing a room with nothing of ours in it, so an invader left there doesn't age. Count closed
  rooms from `hostile` in `Memory.remote`, never from the invader.
- With several rooms a reserved source's miner is 5 `WORK` with 3 `CARRY` at 800, and 6 `WORK` from 950 on; a grown home
  that mines behind its neighbors gives 3 `CARRY` for a reserved source and none else (#329). Starts 0, 3 and 7, base
  b1cde1b: live-like, `gcl` 2, +0.7% (error 0.18%, clear); wide, level 4, `gcl` 2, 0.0% (0.45%), lowest bucket 7,056 (`main` 7,268);
  grown -0.6% (0.41%, not clear). Not in `src/`: up to 8 `CARRY` in such a home for every source, live-like +0.6%, but wide -1.1%
  (0.53%, clear); on top of that, 6 `WORK` where a source has no miner, live-like +0.7% and wide -0.7% (0.46%); no second
  hauler for up to 3 missing `CARRY` +0.5%, both +0.3%. 5 `WORK`, 2 `MOVE`, 4 `CARRY` +0.5% (8,000 ticks,
  one start, where 3 `CARRY` gave +0.65%). A parked creep of 8 `CARRY` beside each remote miner lost 2.3% to 2.4% (8,000 ticks, one
  start): don't try it again.
- The remote miner holds energy in spare `CARRY` until the hauler comes (+1.4%, poor maps +2.4%). Containers at remote sources
  lost on top of it (#116): reserved sources -7.9%, all sources +0.8% against +2.4% on the poor maps. Not, with one room, in a grown home
  that orders for sources behind its neighbors, where the spawn is the limit (#196): with the rule above +8.6% on the wide
  maps (starts 0, 3 and 7), while none anywhere lost 3.2% on the normal maps, and none while another source lacked a miner
  lost 0.4% on the poor ones. A highway behind a neighbor has no source: counting it cost 1.0% on the normal maps.
- A waiting remote hauler just inside an exit can lock the room, and one on the route's last tile keeps the miner 2 tiles
  from its source (#130). Shipped: hauler swaps near exits, also with an empty one bound for another source, and a miner
  takes any free tile at its source only when the route's last tile is taken. Means of starts 0, 3 and 7 ticks late:
  normal -0.4%, poor +2.6% (the miner rule on every arrival: -1.1%, +3.1%). One start alone swings 1 to 3%. Single-start
  tries were worse: swapping anywhere, haulers standing aside, swapping beside the source, and letting a blocked empty
  hauler make way. `lateMinerTicks` in `RESULT` counts the ticks a mined, open neighbor source had a miner older than its
  walk and none beside it.
- Damage destroys parts from the front of a body, so a miner without a working `MOVE` has no working `WORK` either. A
  remote creep that can't do its work any more ends itself and isn't counted (#143): late ticks on normal map 1 from
  300 to 0, mean +0.7%. Poor map 1's late miners were something else: empty haulers waiting on the only short way to
  the source. Making way for the source's miner anywhere removed them (310 to 10) but lost on the poor maps (starts 0,
  3 and 7: -3.2%, +0.1%, -1.7% against `main`), so it is not in `src/`. `CARRY` first in the miner's body: +0.2% from
  one start, not in `src/` either.

- Boosted upgraders (#181): energy waits at the controller too seldom to pay for the compound. Fed only from 1,000 there, the
  terminal got about 0.3 per tick on map 1, and home haulers alone brought 2 of the 9 a crew's `GH` costs at 10 energy each.
- A boost gains `(E - c) * f - E`, not its worth: `E` is the energy per tick that reaches the controller, `c` the compound's
  cost per tick, `f` the factor. A limit of two thirds of the worth bought at prices that lost up to 13.5% (#181).
  `src/market.js` builds from a gain of 4.4 per tick and trades for standing buildings from any gain,
  but from 4.4 at level 7 where `remote.shortOfTime` is true (#231).
- The market's prices (our mineral, energy, the compounds, the last day's history) are in `Memory.market[room].prices`
  and `Memory.stats.market[room]` (#272; keys at the top of `src/stats.js`), every 1,000 ticks from level 4: from the
  check, else from `market.look()`, which `main.js` calls after all rooms so that it never delays a check. The
  simulator has no history, so `day` is null there.
- Our mineral is sold without a boost (#283, `SALE` in `src/market.js` has the switch and the limits). Digging it, 2,000 ticks on
  poor maps 1 / 2 from level 6 at 800 capacity, units sold: one creep of 4 `WORK`, 4 `CARRY`, 4 `MOVE` 1,000 / 1,108; 5, 3, 3
  905 / 1,310; 6, 2, 2 768 / 1,146; a parked digger of 7, 1, 1 that hands to a hauler of 8 `CARRY`, 4 `MOVE` 1,771 / 2,044, of 4 and 2
  1,862 / 2,219 (in `src/`).
- `--stock` skips the market. The simulator's engine has one: put a terminal without a user into a neighbor and orders into
  `db['market.orders']` (prices times 1,000), and `deal()` works. It knows nothing of terminal connections, so
  `hasTerminalConnection` stays untested. `--market` does all this (#188, `sim/market.cjs`). At level 6, 5,000 ticks on
  map 1: `GH` 9.15 185,287, `GH` 5 197,583, `XGH2O` 18.57 182,496 before #186 and 187,652 since.
- The income that counts is the median of the last three checks (of two, the higher; #186), so one poor stretch doesn't
  stop the boost. Level 6, 5,000 ticks, map 1: the higher of the last two, the last income from before the lab stood and
  counting every load to the terminal all scored the same as the median or as `main`. At `GH` 9.15 the median is `main` on
  map 1 and +3.4% on maps 2 and 3; `XGH2O` on maps 2 and 3 is the same as `main`.
- Tried for #186, not in `src/`: two bad checks before the buying stops (same score; a real fall then takes 4,000 ticks);
  no rest for the terminal's energy while lab and terminal hold under 360 compound (`GH` 9.15: map 1 +0.9%, maps 2 and 3
  +4.3%, `compoundUsed` 2,190 to 3,270 on map 1; `XGH2O` 18.57: map 1 186,828, maps 2 and 3 -2%); unboosting a dying
  upgrader from 5 tiles (no effect) and from 10 (`GH` +1.3%, `XGH2O` +0.8% against +2.8% without it). Why upgraders
  went unboosted (2,000 ticks, `GH`): first nothing was bought yet, then the next batch came after the lab ran dry.
- A nearly empty lab goes before the extensions from level 7 since #225 (20,000 ticks, one start, against 8 before: wide
  maps +6.7%, normal +1.5%, wide `gcl` 2 +2.4%); `main` hardly used what it bought. Tried there, not in `src/`, against
  that: `FIRST_ENERGY` 2,000 (normal -0.8%, wide +1.4%, `gcl` 2 -1.7%); no rest for the terminal's energy under 480
  compound (wide -5.3%, `gcl` 2 -3.2%, normal -1.9%); counting every upgrade compound in stock before buying (normal same,
  wide -1.5%, `gcl` 2 +0.2%); all three together (normal -0.4%, wide +0.8%, `gcl` 2 -2.3%). Not trading at all at level
  7: normal -6.3%, wide -3.9%, `gcl` 2 -1.8%. Open: from starts 0, 3 and 7 it still beat part 1 on wide map 2 (+5.2%;
  `gcl` 2 map 2 +1.0%), so `choose()` counts too much gain there. Standing buildings trading only from a gain of 4.4 at
  level 7: wide +5.5%, `gcl` 2 +2.7%, but normal -4.4% (it buys nothing there). The cost counted 1.5 times: wide +3.4%,
  `gcl` 2 +1.7%, normal not measured.
- A warm-up of 1,500 ticks ends before the colony has grown: in its last 500 ticks at level 6, 13.7 energy per tick reach
  the controller, and 38 from about tick 3,000. Don't measure an income there.

- `getAllOrders` copies every order: with 5,000 per resource one read took about 100 CPU, and sorting with
  `calcTransactionCost` in the comparison 450 more (#187). `src/market.js` reads one resource per tick and asks each
  room's distance once. It measures income as `energySpent` of the event log, which a boost doesn't change.
- A spawn renews old, loaded remote haulers (#206, #212, `src/renew.js`) only with a bucket of 10,000, where the spawn is
  the limit and with one ordering spawn. Means of starts 0, 3 and 7: wide level 5 +2.0% (clear), two rooms (level 4, `gcl`
  2) +0.6% with a lowest bucket of 5,656, normal and poor maps exactly `main` (one start). Without those conditions two
  rooms fell to 4,401 and poor maps lost up to 3.8%. Two spawns at level 7 (the main one renewing, the other ordering)
  gave +1.4% (error 1.08%, not clear), so they don't renew. A renewing spawn isn't counted in `spawnBusy`: read `renewTicks`.

- Without safe mode, two of the first tower's builders come right after a source's miner and hauler (#235). Raid on maps
  1 to 12: 9 pass before, all 12 after, maps 1 to 3 7,081 to 7,581; siege -2.1%. One early builder lost map 8, three gave
  less than two. The same for every later tower (not shipped) scored the same on the raid and the siege.

- A structure nobody reaches never fills, and an order for a full spawn then waits for good (#247): one dead extension in
  the second room cost 30.2% on the deep poor maps. So size orders with `economy.reachableCapacity()`, not
  `energyCapacityAvailable`: it takes what the energy stands still at for 150 ticks, forgets it after 1,500 ticks or when
  the capacity rises, and takes the same value again after 20. With the fault, deep poor: -0.1% (maps 98.4% to 103% of
  `main`). Without the quick relearning it was -4.5% (map 1 93.5%). A first standstill of 50 or 100 ticks judged healthy
  rooms low (-1.5% to -2.1%). `destroy()` of the dead extension was no better than leaving it.
- An extension filled only now and then isn't learned by #247, so an order for a full spawn waits for it (#254): a young
  room's tenth extension filled in 60 of every 600 ticks cost 7.0% on the deep poor maps (ddc7713, level 5, `gcl` 2). So
  `fit()` in `src/spawning.js` orders a remote miner, remote hauler or upgrader that is at most 100 short a little smaller.
  One start, without and with the fault, against `main`: at once +0.1% and -3.0% (shipped), at most 50 -0.7% and -2.5%,
  only after 10 ticks without a change of the energy -1.0% and -3.8%. Without the fault only: at most 200 +0.2%, home
  haulers too +0.2%. Not shipped either: sizing every order for 50 less (-1.0%).
  From starts 0, 3 and 7 (cutting also with one room): deep poor -0.2% without the fault and -1.7% with it (98.3% of
  `main`; `main` with it was -7.0% from start 0), wide maps, level 4, -0.35%, lowest bucket 7,014.
  With one room the rule is off: maps 1 to 3 from level 1, starts 0, 3 and 7, fell to 489,017 (floor 496,411).
  `reachableCapacity()` stays: home miners, builders, reservers and fighters are never cut, so one extension nobody
  reaches would hold their order for good.
- **A reservation at a controller with one free tile can't rise** (#343): one `CLAIM` adds a tick and one passes, so the
  order for the reserve never stopped and a second reserver stood behind the first. The made-up maps have 4 to 8 free tiles
  there and hid it. With several rooms no more reservers now live than there are free tiles (terrain, less obstacles seen),
  and the next one arrives `EARLY_TICKS` before the present one dies. With one free tile at the neighbors (`sim/map.cjs`
  changed on the lab branch only), 20,000 ticks: live-like `gcl` 2, a rival on record, 0 / 20 / 60 ticks gave +8.6% / +8.8%
  / +8.4% (one start), reservers alive 9.7 to 5.8, creep cost 31.2 to 27.6 per tick. Beside a rival (map 20261228, 3,000
  ticks, starts 0, 3 and 7): +7.9% / +10.8% / +4.8%. Ordering the successor ahead of upgraders and miners too scored the
  same as without, so it is not in `src/`.
  **The price:** with one tile the reserve drains. At 20,000 ticks live-like, ticks not reserved rose 37% (56,442 to
  77,523, maps 1 to 3), at 10,000 ticks (starts 3 and 7) rooms were without our reservation 0.8% of the time against 0.4%,
  with +6.3% energy; no more rooms were lost. A rival that comes at tick 8,000, when the reserve has drained (starts 0, 3
  and 7): +8.3% energy, 3 rooms lost on both sides. An early rival, 5 starts: 2.8 rooms lost against 2.6. Whoever changes
  `EARLY_TICKS` should measure these. A `spare` fallback variant scored exactly as 20 ticks did on five starts.

## Rebuilding a spawn

- After losing every creep (#227, `--scenario wipe-creeps-late`), miners for a full spawn left energy lying in the spawn:
  under 10 mined per tick they cost what is there, 300 at least. At level 7 the home haulers also filled 5,300 of
  extensions before the controller: now a harvester order marks the room, and 1,500 in them is enough (`delivery.js`). A
  floor of 750 was better at level 7 and worse on map 1 at levels 4 and 6.
- A second room that loses its spawn and creeps is settled again (#165, `--scenario wipe-second`). Below level 4 that
  starts at once, not when the last creep is gone: with two creeps left the spawn stood 138 ticks sooner (map 1, one run).
- The spawn costs 15,000 and a source gives 10 per tick, so the last creeps only just mine enough. Each miner's pile loses
  1 of its 4 energy per tick; what a creep with `CARRY` mines into its own store loses nothing.
- Only creeps with both `WORK` and `CARRY` can build. When the last one dies, energy at the site is worth nothing.
- A grown colony's remote haulers are most of its creeps: they bring their load to the yard and replace dead home
  haulers, and the last builder is a miner (`--scenario wipe-late`).

## Traps

- `spawnCreep`, `moveTo` and the rest return an error code and don't throw. Check for `OK`.
- Actions take effect at the end of the tick. A creep that just harvested doesn't have the energy yet.
- `Memory` is saved as JSON. Store ids, never game objects.
- `global` and module variables survive between ticks but can vanish at any time. Use them only as a cache.
- A path may leave the room over an exit tile. `src/stay.js` walks home creeps back; `maxRooms: 1` on all their calls
  lost 2.4% (#139).
- `Game.getObjectById` returns `null` for something that died or that you can't see.
- One narrow path and two creeps make a traffic jam. Watch for it when creeps never move.
- A tower short of 10 energy after a repair is "hungry". Without a minimum (`TOWER_ROOM` in `delivery.js`) every loaded
  hauler walks to it and the upgraders starve.

## Judging a result

- The simulator is one process (`sim/server.cjs`). The engine's own messages go to `logs/engine.log` in its
  `screeps-sim-*` temp folder.
- With two players (raid, siege, duel) the engine applies intents in the order they were saved, and the driver ordered that
  by real CPU time: the raid on map 8 scored 4,071 or 3,710 for the same code. Since #244 `saveInOrder` saves them in the
  order the players were added (3,710, 32 of 32 runs equal tick for tick). A creep-for-creep tie now always goes the same
  way, also in a duel; a bot that uses `Math.random` or `Game.cpu` can still differ.
- The simulator repeats exactly, so a difference in energy, level or creeps comes from the change, but often only because
  it shifts the timing: the same code from another start scores differently (`starts` in the lab). `cpuMax` varies from
  run to run, by up to about 5.
- For CPU, compare `actionsPerTick`: it repeats exactly, and each action costs 0.2 CPU. The bucket repeats too (#158): the
  simulator charges 0.2 per action and 0.1 per creep, not time, so `bucketMin` and `lowBucketTicks` (ticks below 5,000)
  are the same on every machine. `cpuMean`, `cpuMax` and `seconds` are real time, as is a tick the engine cuts (over 500 ms,
  or a bucket near 0). Two-room results from before #158 may differ by up to 1% through the machine.
- `npm run inspect` says where energy rots (drop spot, rest of the home room, other rooms) and how often upgraders near the
  controller had no energy; `--every` has both per window.
- Judge CPU by what the creeps do in every tick: `actionsPerTick` and `lowBucketTicks` first. `bucketMin` is one tick of
  the run and swung by 1,000 between versions that were nearly the same (#348), so hold it only against a floor (a run
  below 2,000, say), never against a margin under `main`'s.
- `remoteRaids` and `closedTicks` say how often invaders closed a neighbor room and for how many ticks in all.
- To judge a change for a level above 4, use `--level`. A type missing from `buildings` is one the planner doesn't place yet;
  `progress` stays 0 at level 8, so compare `controllerPerTick`.
- Ask where the energy went. With two sources, 20 per tick is available: what isn't in the controller was never
  harvested, was spent on creeps or buildings, or decayed. When a `RESULT` is bad or surprising, run
  `npm run inspect` to see which. An imbalance far from 0 means it misses a way energy moved (tower attacks and heals,
  for one, are named beside it; tower repairs are counted as repaired).

## CPU: work done once (#380)

The drop spot, its ring and the second row are worked out once per room and tick, a creep's upkeep once in its life, and
"may a room be claimed" every 10 ticks: about 3 of 32 timed CPU per tick in a sandbox, same play. Not waiting an unpaid
order out: 84% of surveys end in "nothing to order", 2% in one that could be waited for. `hauler.scoop` can't be made
cheaper by looking faster: it is only the first to touch each creep in a tick and pays for loading it.
