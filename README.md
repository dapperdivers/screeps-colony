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
npm run bench   # the benchmark: 60,000 ticks on map 1, a live-like start, shorter runs from higher levels; stops after 52 minutes
```

If the install can't download Node's headers from nodejs.org, point it at the local copy:
`npm_config_nodedir=$(dirname $(dirname $(which node))) npm ci`

The simulator has a 20 CPU limit, and no enemies unless you add a `--scenario` or a `--map`. It prints one `RESULT` line and exits 1 if the colony stalls, dies
out or logs an error. Real rooms are harder.

`node sim/run.cjs 2000 --scenario raid` starts the colony at controller level 3 with energy for a tower and no safe mode,
and sends hostile creeps for its spawn at ticks 1,000 and 1,050. It also fails if the spawn is lost, a raider is left, or
the colony isn't upgrading again within 1,000 ticks. It works with `--map`.

`node sim/run.cjs 10000 --scenario siege` starts the same way and sends six raids, 1,500 ticks apart, each stronger than
the last. They have the bodies of the game's own invaders, with healers from the second raid on. On a generated map two
of them also hit a neighbor room. It fails if the spawn is lost, if the colony isn't rid of a raid and upgrading again before
the next one, or if remote mining, where there was any, takes more than 500 ticks to restart.

`--scenario wipe` and `--scenario wipe-creeps` have the same start and need 4,000 ticks. At tick 1,000 the first removes the
spawn and all extensions, the second every creep, leaving 200 energy in the spawn. They fail if the colony isn't upgrading
again within 3,000 ticks (with a new spawn) or 1,500 ticks. `--scenario wipe-late` starts at level 4 after the warm-up of
`--level`, loses the same as `wipe` at tick 500 and needs 2,000 ticks, with 1,500 to recover. `npm test` plays all three on
four maps, in CI only; `wipe-late` must also have its spawn within 600 ticks on maps 1, 2 and 3, and only reports the
default room.

`--scenario wipe-creeps-late` starts at level 6 after that warm-up and at tick 60 removes every creep in all rooms,
leaving 200 energy in the spawn. It needs 1,560 ticks and fails unless the controller gains energy again within 1,500 ticks.
Its `RESULT` has `energyLeft`, the energy in containers and on the ground at home at the loss. `npm test` plays it on maps 1
and 3, in CI only.

`--scenario wipe-second` needs `--map` and 3,800 ticks. It plays `--level 4 --gcl 2 --wide`, and 200 ticks after the first
spawn of the second room stood it removes that room's spawn, extensions and creeps. It fails unless a spawn stands there
again within 2,000 ticks. `npm test` plays it on map 1, in CI only.

In CI, `npm test` also plays `4000 --map 1 --wide --level 4 --gcl 2` for its CPU: it must pass, claim a second room and
keep `bucketMin` at 5,000 or more (notice `two-rooms`). That is for gross mistakes: 4,000 ticks don't show a slow drain,
so a change that adds actions still needs the 20,000-tick two-room lab.

By default it runs one closed room, the same every time. `--map <seed>` (`node sim/run.cjs 1500 --map 7`)
generates a world from the seed instead: the colony's room with other walls, swamps and positions, a mineral, and
exits to two to four neighboring rooms with sources and a mineral. Each of those has one more exit to an empty room behind
it, so the game's invaders can come there too. The same seed always gives the same world.
`npm run bench` runs seeds 1, 2, 3 and one made from today's date (UTC), and prints one `RESULT` line per map. It starts the
runs in the order of the paragraphs below, by what matters and the long ones first, and prints each line when its run ends.
After 52 minutes (50 until #388) it starts no further run and stops those still running: each missing or stopped one gets a `RESULT` line
with `"pass":false,"timedOut":true` (a stopped one that had already printed its line keeps the score), and the benchmark
exits 1. So the scores that were ready are still published.

**The scheduled run plays another list** (#366, `GITHUB_EVENT_NAME` is `schedule`): what follows is a run after a merge or
by hand, and nothing there with three rooms pays within its 10,000 ticks. The daily one plays `--from live --gcl 3 --beyond
--detour` for 40,000 ticks on maps 1, 2 and 3 (35 minutes; a grown start beside them did not fit). Every line has `"daily":true` (and
`daily` in its heading), `energyAt`, `lastPerTick`, `spent` and `decayedAt`. One line has the mean of the three
maps: `daily live-like gcl 3 detour at tick 40000: mean of 3 maps; controllerEnergy mean ...; per tick
in the last 10000 mean ...`, both with each map. That last number is over 10,000 ticks, `lastPerTick` over 5,000. A run that
was stopped or crashed is left out, and the line says which (`mean of 2 of 3 maps, map 2 stopped`).
Both kinds of run are a check `Benchmark main`, on one commit if `main` has not changed: the daily one is the one whose lines
have `"daily":true`. It plays the newest `main` of its hour, so a commit overtaken the same day never gets a daily line.

The first is map 1 from level 1, three times as many ticks (60,000; `npm run bench <ticks>` plays three times those), without
`--gcl`, with `"long":true` and a `map 1 long` heading: levels 5 and 6 and a second room should come in it without help.
Map 1 from level 1 for 20,000 ticks is not run again: its line is read off the long one and printed after it, with
`"fromLong":true`, `controllerEnergy` from the long run's `energyAt[1]`, `rcl` and `levelAt` as they were at tick 20,000.
It passes when the long run does, and is a crashed or `timedOut` line when that one is. Where `<ticks>` is not one the long
run has an `energyAt` entry for, map 1 is played like the others.
Then map 1 `--from live --gcl 3 --beyond --detour`, with `"from":"live"`, `"beyond":true`, `"detour":true` and a `map 1 live beyond detour gcl 3` heading
(#299): it starts like the live colony, with three made-up rooms nobody has seen ("Rooms beyond the neighbors"), plays 10,000 ticks whatever tick count is given (20,000 until #309), and has `lastPerTick`, the energy into the controllers per tick of the last 5,000 ticks. It is second, so that
it is never the one cut off. `sim/live.json` says what it starts with, so renewing that file moves this line without any
change in `src/`. Right after it comes the same without `--beyond` (`map 1 live gcl 3`, no `"beyond"` in its line, #325), as
live is while it lists none of those rooms. Three more of 10,000 ticks follow, with shorter lines: map 1 `--from grown --gcl 4`
(`map 1 grown gcl 4`), three homes that have grown and may claim a fourth room (#376; before, the line
said `"gcl":3`, and no colony claimed a fourth room at 20 CPU), the same homes with the first one at level 7
(`--from grown --first-level 7 --gcl 3`, `"firstLevel":7`, `map 1 grown first level 7 gcl 3`, #388), and map 1 `--from live --gcl 2` (`map 1 live gcl 2`), the live colony with its
two rooms, without `--beyond` since #325. **Don't compare the live-like lines without `"beyond"` with older ones**, which all
had the made-up rooms. Nor the `beyond` line with one from before #354, which had no `"detour"`. Since #396 the `beyond` line also has
`--market GH=19,mineral=4.12` (`"market":true`, heading `map 1 live beyond detour market gcl 3`), so that the terminal a sale
of our mineral builds is paid for: don't compare it with older ones, which had no market. Compare, `"beyond": true` in `lab.json` and
`--from grown` keep those rooms. `--from grown` takes the detour to them (#361).
Both live-like lines without `--beyond` are played on maps 2 and 3 too (#317), 4,000 ticks each and after the rich line below, with short lines
(`map 2 live gcl 3`). Judge a change by the mean of the three maps: one alone has moved by 3.6% without a reason. When all runs have ended,
one line per global level has it at the tick where the short runs end, `live-like gcl 2 at tick 4000 without the made-up rooms: mean 271234; map 1 ..., map 2 ..., map 3 ...`,
and none where one of the three crashed or was cut off. These numbers have the last tick, which `controllerEnergy` leaves out.
The homes reach levels 6 and 5 only after that tick, so what a change does there shows in the lines of map 1.
`levelAt` in an entry of `homes` has the ticks at which that home of the start reached its next levels.
Then map 1 `--wide --level 4 --gcl 2`, with `"gcl":2`, and map 20261228 `--level 4 --gcl 2`, with `"rich":true` and `"gcl":2`
and a `map 20261228 level 4 rich gcl 2` heading: the home spawn limits a room like it (#169). The wide one plays 8,000 ticks at most (10,000 until #321), the rich one 10,000 (20,000 until #309).
Then comes today's map from level 1, 5,000 ticks long whatever tick count is given (10,000 until #321): its score can't be
compared from day to day anyway.
Then come the short runs, by what they show, those that hardly ever move last, so that they are the ones lost when the
time runs out. First, 5,000 ticks each: poor map 1 from level 6 with `--market mineral=3.36`, with `"sale":true` and a
`map 1 level 6 sale poor` heading, whose `mineralSold` says how much of our mineral was dug and sold (#283); map 1 from controller level 8 with
`--market GH=9.15,XGH2O=18.57`, with `"level":8` and `"market":true`; and map 1 `--wide --level 7` (`map 1 level 7 wide`), where one spawn is the limit (#195). Then map 1 from level 4 with
`--raiders 1000`, 10,000 ticks whatever tick count is given (`"raiders":1000`, `map 1 level 4 raiders`, "A player's raiders"),
and map 1 `--poor --deep --level 5 --gcl 2` with the same raiders and ticks (`map 1 level 5 poor deep raiders gcl 2`, #264), where
a young second room can't pay for a fighter. Two lines have `"raiders":1000`: `"deep":true` tells them apart.
Then map 20261228 `--level 4 --gcl 2 --contest 1000`, where a rival comes for the neighbors of both homes (#266): three
lines, `--late 0`, `3` and `7`, 3,000 ticks each whatever tick count is given, with `"contest":1000`, `"gcl":2`, `"late"`
(also 0), `rivalFrom` and a `map 20261228 level 4 contest 1000 late 3 gcl 2` heading (no `"rich"`). Who holds a room after
the rival's first tick is close to chance, so read the mean of the three. To leave room in the notices, these lines lack
the lists about buildings, homes and rooms and the storage figures (`CONTEST_DROP` in `sim/bench.cjs`). From #305 on the
contest score can't be compared with older ones, which were one run of 12,000 ticks.
Then the passage line (#372): map 3, live-like with `--gcl 2 --passage 1`, a raider in W0S1 from tick 200, 800 ticks
(`map 3 live raiders passage 1 gcl 2`). Its `sinceRaid` has each home's energy per tick into the controller from tick 200 on.
Then 1,800 ticks on map 3 from level 4 with `--raiders 200 --invaders smallMelee,smallRanged+` (`"invaders"`, `map 3 level 4
invaders`, #373): a pair whose shooter is boosted; read `closedTicks`.
Then 5,000 ticks on map 1 from level 4 with `--cores 500`
(`"cores":true`, `map 1 level 4 cores`).
Last the raid (2,000 ticks, whatever tick count is given), one more `RESULT` line per map with `"scenario":"raid"` and a
`map <seed> raid` heading: on seeds 1, 2, 3 and today's, then on maps 8, 9 and 10, whose spawn was lost while the first
tower came too late (#235). The raid's average stays maps 1 to 3.

Since #207 the benchmark has no one-room line of map 20261228 (`"rich"` without `"gcl"`), no poor map 3, with or without
`--reserved`, and no map 1 from level 4: none of them ever moved alone. Since #244 it has no poor map 2 from level 1, which
only ever moved with poor map 1. An average of the poor maps from before includes maps 2 and 3, so don't compare it with one
from after. Since #266 it has no poor map 1 with `--reserved` or `--contest 6700`, which had stopped moving, and
no `--stock GH` line, dropped for time. Since #299
it has no one-room line of wide map 1 from level 4, no wide maps 2 and 3, no poor map 1 from level 1 and no map 1 from level
7 that isn't wide, today's map from level 1 is half as long, and the market line's book has 100 orders, not 1,000.
Since #317 it has no poor map 1 from level 4 with `--gcl 2`: the deep poor lines played two poor rooms.
Since #321 it has no maps 2 and 3 from level 1, no deep poor map 2 (`"deep"` without `"raiders"`), no level 6 market line
(`--book`) and no map 1 from level 5, and today's map from level 1 is half as long: the benchmark had grown to 4.8 long
runs, and a slow runner didn't finish it. **The average of maps 1 to 3 from level 1 is now read from the "Scores" notice of
Deploy's `Beats the live version` (`new`)**, which plays them for 20,000 ticks after every merge to `src/`; "Not worse at
level 5" there plays the deep poor setting. A merge that touches only `sim/` has no Deploy, and needs none: `src/` is the
same.

When all runs have ended, one line starting with `benchmark seconds` says how close it came to the limit: the seconds of
all runs summed (that is over the runs side by side, so compare the time taken with the limit, not the sum), the limit,
the time taken, and the headings of the runs that never started and of those that were stopped. It ends with the sum divided
by the seconds of the long run (`sum: 4.3 times the long run`), which says how much the benchmark holds whatever the
machine; where the long run crashed or was stopped, it says there is none.

An average over the benchmark leaves out the lines with `scenario`, `level`, `wide`, `market`, `gcl`, `poor`, `deep`, `rich`, `contest`, `cores`, `raiders`, `sale`, `from`, `long` or `daily`.
Every `RESULT` line, also outside the benchmark, says when things happened, in ticks of the run (after a warm-up), exact to
10: `levelAt` the tick at which home reached each level, `roomsAt` the tick at which each further room was claimed,
`spawnsAt` the tick at which each of those had its first spawn, all left out when empty. `youngRaids` has each of those rooms that armed
hostiles entered while it had no tower that could shoot, or whose safe mode went on (then `ticks` may be 0 and there is no `at`): `at` the first such tick, `ticks` how many there were, `died` how many of its creeps
died in them before their time, and `safeModeAt` the tick its safe mode went on. The lab shows it per map and start. A run of more than 20,000 ticks also has `energyAt`, the `controllerEnergy` after every 10,000 ticks.
GitHub cuts a notice at 4,096 bytes, so the workflows publish long scores as several notices with the same title, up to 10.

### A poor map

`--poor` (`run`, `compare` and `inspect`, with `--map`) builds a map as poor as the live colony's room (#99): one neighbor
with two sources that another player owns, and one with a single free source. Behind the free one lies a room to mine.
The seed still picks the terrain. It goes with neither `--wide` nor a scenario. With `--reserved` too (`"reserved": true`
in `lab.json`), the other player also reserves the free neighbor, so only the rooms behind it are left to mine.
With `--lapse` instead (`"lapse": true`), it owns the room behind the free neighbor, and reserves the free neighbor from
tick 5,000: the time left grows for 800 ticks and then runs down, so the room is free again from tick 6,600.
With `--contest <tick>` (`"contest": <tick>`) instead, it owns that room behind, and from that tick on it reserves the free
neighbor whenever nobody holds a reservation there, and keeps it. `RESULT` then has `rivalFrom`, the tick it got the room,
or `null`.
With `--split` (`"split": true`), walls cut the free neighbor in two: the usual entrance ends in a pocket, and a second
one leads to the rest of the room (#120).

```
node sim/run.cjs 1500 --map 1 --poor
```

### A rival that takes rooms

```
node sim/run.cjs 1500 --map 1 --level 3 --contest 1000
```

`--contest <tick>` without `--poor` (`run`, `compare` and `inspect`, with `--map`; `"contest": <tick>` in `lab.json`) is a
rival on any map. From that tick of the run on, the warm-up of `--level` not counted, it reserves every neighbor of home
that nobody owns or holds. The reservation grows by 4 ticks a tick, to 5,000. It renews it for 1,500 ticks, lets it run
out, and leaves that room alone for 1,000. At that tick, and every 1,500 ticks after it, one reserver of ours dies (with a
tombstone, as of age), the neighbors whose reservation is ours taking turns. No random numbers, so a run repeats.
`RESULT` has `contest`, `rivalFrom` and `reserversKilled`. It doesn't go with `--scenario`, `--reserved` or `--lapse`.
With `--gcl` the rival takes every room but the first home, so also those around a second home; owned rooms stay. It
still kills one reserver every 1,500 ticks, the rooms taking turns, so with more rooms each one's turn comes less often.

Every run with neighbor rooms has `held` in `RESULT`: per neighbor `[ticks ours, ticks others', times lost]`, lost meaning
that it went from us to somebody else, with or without a gap. It is read every tick with `--contest`, else every tenth.
`compare` and the lab table sum it over the neighbors. The duel report has it for every room but the two homes, and splits
the closed ticks by whether a fighter was in the room, was elsewhere, or did not exist. Those without one are split by why, and
the three most frequent raiders that no body beats are named with their `hits/damage/heal`.

### Every home, and rows like the live report

With one home, `held` is about its neighbors. Once a run has a second home (#249), `held` also has the rooms with an exit
to that home, and those one exit behind each home, each from the tick the home it belongs to became ours. Rooms without a
controller and rooms that were ours at any time are left out, and `reservedAt` has the first tick we reserved each room.
So `ticks ours`, `ticks others` and `rooms lost` of a `"gcl"` run sum over more rooms from #249 on: don't compare them
with older tables.

Such a run also has `homes`, per home: `level`, `capacity`, `energy` (all that went into its controller during the run),
`spawnBusy` (since it was ours), `at650` and `at800` (the tick its capacity reached that), and `full` and `less50`: of the
samples (every tenth tick) with a capacity of 650 or more, the share in which spawn and extensions were full, and exactly
50 below. A controller at level 8 shows no progress: with one such home it gets what the others didn't, with several they
have no `energy`. With `--starts`, `compare` prints the homes of the first start.

A run with `--gcl` prints a `row` line every 860 ticks (about an hour on the official server) and puts `rows` into its
`--json` file, not into `RESULT`; `inspect` prints them too. To hold a row of the live report
([#48](https://github.com/dapperdivers/screeps-colony/issues/48)) against them: the closest map is `--poor --deep --level
5 --gcl 2`; compare creeps by role and each home's energy/capacity; and judge by the range of a healthy run, not by one
row: on deep poor map 1 the creeps went from 62 down to 26 and up again within 3,500 ticks.

### Invader cores

```
node sim/run.cjs 5000 --map 1 --level 4 --cores 500
```

`--cores <tick>` (`run`, `compare` and `inspect`, with `--map`; `"cores": <tick>` in `lab.json`) does what an invader stronghold
nearby does: from that tick of the run on, the warm-up of `--level` not counted, a level 0 core appears in a neighbor every
500 ticks, until each one with a controller nobody owns has had one. It takes our reservation down and holds the room for the
invaders, and nobody can harvest there. `RESULT` then has `"cores":true`, `coresFrom`, `coresKilled`, and `coreTicks`: the ticks that invaders held a neighbor's
reservation, summed over the neighbors. It doesn't go with `--scenario`.

### A player's raiders

```
node sim/run.cjs 1500 --map 1 --level 4 --raiders 300
```

With `--invaders` (`"invaders"` in `lab.json`) the game's own invaders come instead, with their bodies, boosts and code: `pairs`
for the four pairs of a melee and a ranged one in turn, those with a boosted shooter first, or names of `sim/siege.cjs`'s bodies, `+`
for boosted (`smallMelee,smallRanged+`).

`--raiders <tick>` (`run`, `compare` and `inspect`, with `--map`; `"raiders": <tick>` in `lab.json`) has creeps of the player
`Rival` walk into a neighbor room we mine, from that tick of the run on, the warm-up of `--level` not counted. The rooms take
turns by name; if none is mined, the raider waits for the next that is. The next one comes 1,500 ticks after the last came,
just inside an exit that doesn't lead home, and is removed after 1,500 ticks. In turn: melee 1200/200/12 (an attacker and a
small shooter), 1400/150/24, 1000/170/12 (a pair too), 1200/120/24, and a shooter 1000/30/24, as the duel report names them.
They behave like Hivemind's brawlers (`sim/raiders.cjs`; Mirroar/hivemind, MIT) and use no random numbers, so a run repeats
exactly. `RESULT` has `raiders` (the tick), `raidersCame` and `raidersKilled` (creeps, so a pair counts two), `closedWhy` and
`closedRaiders` as a duel does, and fails if nobody came. Each arrival also prints a `raider came:` line: the ticks until it
died or was removed, the ticks the room was closed, and how many of them after it was gone. It doesn't go with `--scenario`
or `--cores`.

Of the starts, only `--from live` takes `--raiders`. `--raid-room <room>` (`"raidRoom"`) sends them to that neighbor only:
while it isn't mined they wait. `RESULT` then has `sinceRaid`: per home `perTick`, the energy into its controller from the
`--raiders` tick on, and `longestStall`, the longest stretch of ticks with nothing for it while 500 or more waited at its
sources (`sim/stall.cjs`).

`--raid-room new` (`"raidRoom": "new"`, #398) sends them into a room we claimed during the run while it has no spawn, for the first time
200 ticks after our first harvest there; `RESULT` then has no `sinceRaid`. `--raid-every <ticks>` (`"raidEvery"`) sets the ticks from
one group to the next, 1,500 without it, and `--raid-every once` sends one group only. Read `spawnsAt`, which the lab shows per map. An invader
that ends itself, because it finds no creep of ours and no spawn, counts as killed in the `raider came:` line.

### Rooms beyond the neighbors

```
node sim/run.cjs 1500 --map 1 --wide
npm run compare -- origin/main --map 1 --wide
npm run inspect -- 1500 --map 1 --wide
```

`--wide` needs a generated map. The room behind each neighbor is then no longer empty: it gets a controller, one or two
sources and a mineral, like the neighbors, and the empty room for the invaders lies one farther out. The home room and
the neighbors are the same with and without it, and without it nothing changes. Invaders only come through an exit to a
room that nobody owns or reserves. A room behind a neighbor always has one, but once the colony reserves that room,
invaders can't come to the neighbor in front of it any more.

`--deep`, with `--wide` or `--poor` (`run`, `compare` and `inspect`; `"deep": true` in `lab.json`), adds rooms one farther
out: the empty room at the end of a row gets a controller, sources and a mineral, and so does one more behind it. A second
room then has rooms behind its own neighbors to mine (#236). On a poor map only the free neighbor's row grows. Without it
every map is the same, tile for tile.

`--keepers`, with `--poor --deep` (`run`, `compare` and `inspect`; `"keepers": true` in `lab.json`), adds a room of source
keepers behind the free neighbor, on a side that is closed without it: three sources of 4,000, a mineral, four lairs and no
controller. Only that one exit changes. The engine plays the lairs and keepers, once a creep of ours is in the room.
`RESULT` then has `keeperEnergy` (mined there), `keepersKilled` and `keeperLosses` (ours that died near one).

With `--from live` (beside `--gcl`, `--beyond` and `--market`; `"keepers": true` beside `"from": "live"`) the empty room `W2N1`,
behind the neighbor `W1N1`, is that keeper room instead. It stands for E56S46, two rooms west of E58S46. A second exit leads
to a new empty room, `W3N1`, so invaders can come: the engine sends none through an exit to a room somebody owns or reserves.
Every other room stays as it is. `--from grown` refuses `--keepers`.

With `--keepers`, unless `--no-spent`, `RESULT` also has `keeperPerTick`, energy per tick of the run: `mined` in the keeper
room, `cost`, the bodies and renewals of every creep whose `memory.room` it is, and `decayed`, what piles there lost (in the
lab: `keeper mined/tick`, `keeper cost/tick`, `keeper decay/tick`). `cost` is gross: what corpses and free spawn energy give
back is not taken off, and creeps alive at the end are paid in full, so a short run looks dearer than it is.
Every `RESULT` has `minedPerTick`, `carryPerMined` (`CARRY` parts of all living haulers per energy mined in a tick) and
`reservedShare`, the share of the run in which we reserved each room.

### Another start of the same code

One run is one sample: moving the start of the bot by a few ticks changes its score. Over 20,000 ticks the average of
maps 1, 2 and 3 moved by up to 1.2% on the normal maps (one map: 2.6%), 2.7% on the poor maps (one map: 7.2%) and 0.2%
with two rooms from level 4 (one map: 1.1%). `node sim/run.cjs
--late <n>` (0 to 30) has the bot do nothing in the first `n` ticks of the game, and puts `late` into `RESULT` when `n`
isn't 0. A start 50 ticks late would fail the check for a colony that is dead for 50 ticks. It works with `--level`,
where those ticks are the first of the warm-up, and with `--gcl`, but not with `--scenario`.

### CPU, and invaders next door

Every `RESULT` line has these fields, and `npm run compare` a row for each. They leave out the warm-up of `--level`.

- `actionsPerTick`: actions per tick, counted as the engine does. It charges 0.2 CPU for each, so 20 actions cost 4 CPU.
  It is the same in every run of the same code, on any machine. `movesPerTick`: how many of them are `move`.
- With `--gcl`, `actionsByRole`: the actions per tick of the five roles with the most, largest first. A creep without a
  role is `unknown`; spawns, towers, links and the room itself are left out.
- `cpuMean`: the mean of `Memory.stats.cpu`, read every tenth tick. `cpuMax` is the highest of the same samples. Both
  depend on the machine and its load, so code that got slow shows here.
- `bucketMin`: the lowest CPU bucket after any tick. It starts at 10,000. The simulator sets the bucket itself after every
  tick, the warm-up too: 20 CPU come in, and 0.2 for each of the bot's actions and 0.1 for each of its creeps go out. So it
  repeats on every machine. `lowBucketTicks`: the ticks after which it was below 5,000, where the colony holds back.
  A run whose `bucketMin` is below 1,000 fails (`CPU bucket empty`), whatever it scores.
- What still depends on the machine: `cpuMean`, `cpuMax`, `seconds`, and a tick that the engine cuts because its real time
  ran out, which keeps the engine's own charge. That takes a tick of over 500 ms, or a bucket near 0.
- `cutTicks`: ticks of the run that the engine cut because their time ran out, so `Memory.stats` was not written. A run
  with one fails (`tick cut off`).
- `minedHome` and `minedAway`: energy per tick our creeps took from sources in our rooms and in all others. `remote`: per remote room
  `[sources, mined, lapsed, closed, unreserved, onWay, none]`: energy mined, ticks without our reservation, and the ticks a source had no miner
  beside it, by the first reason that fits. They are how much `Memory.stats.totals` grew (`src/stats.js`), so live counts the same.
  The Benchmark's lines leave `remote` out, as its notices are nearly full. `compare` and the lab table have the sums, `npm run lab -- <issue> rows <name>` the rooms.
- `spawnBusy`: the share of their time in which the home spawns were making a creep, the mean over them, 0 to 1. `spawnParts`: the body parts it
  made per 1,000 ticks and role, without what was ordered before the run. One spawn makes at most 333, two twice that. Both come from the
  creeps read every tenth tick. `compare` has the rows "spawn busy" and "remote hauler parts", the share of
  `remoteHauler` in all parts.
- `remoteRaids` and `closedTicks`: how often a neighbor room became closed to the colony because of armed hostiles, and
  for how many ticks, added up over the rooms. They come from `hostile` in `Memory.remote`, read after every tick, so they
  are what the colony knows: a room it can't see stays closed until it looks again. A room that was already closed at the
  start adds ticks but no raid. `compare` calls them "neighbor raids" and "neighbor ticks closed".

### Start at a controller level

```
node sim/run.cjs 5000 --level 6 --map 1              # from level 6
npm run compare -- origin/main --level 6 --ticks 5000
npm run inspect -- 2000 --level 6 --map 1
```

`--level <n>` (2 to 8) starts the colony at that controller level. First comes a warm-up of 1,500 ticks that no
result counts and `<ticks>` doesn't include. The colony's own code plays it, and each site its planner places in the home
room is finished at once for free. New spawns, extensions and towers are full, and a storage gets 50,000 energy. Then the level goes
back to `n` with no progress, and from there on everything costs what it costs. So the start is one this code could have
reached, and a building the planner doesn't know is missing in the result. It can't be combined with `--scenario`.

### Start like the live colony

```
node sim/run.cjs 2000 --map 1 --from live
npm run compare -- origin/main --map 1 --from live --ticks 2000
```

Use `--from live` (`run` and `compare`, with `--map`; `"from": "live"` in `lab.json`) for anything that has a price: a
building, a road, a bigger body. `--level` gives away what the planner wants; here nothing is. The start is in
`sim/live.json`, taken from [#48](https://github.com/dapperdivers/screeps-colony/issues/48): homes at levels 6 and 5 with 800
capacity, no storage and no links, five reserved neighbors, and rooms that lie as the real ones do. The seed draws their terrain.
The base's code plays a warm-up of `warmUp` ticks for both sides (`--start-src`), and at tick 0 the code under test takes over,
`Memory` left as it is, like a deploy. To renew the start, change the file; the ticks a reservation has left are not in #48
and were chosen. A home that would level up during the warm-up is set back. It can't be combined with `--level`, another kind of map, enemies or `--scenario`.
The homes start with the levels and points of 2026-12-31 23:50 UTC (#342). **Don't compare a live-like score from before
that with one from after it.**
The containers beside the home sources start with `containerHits` (0.61) of their hits, as old as live's: the first decay
takes one to where its miner repairs it (#332). `sim/grown.json` has no such key and keeps full ones.
`--swamp` (`run`, `compare` and `inspect`; `"swamp": true` in `lab.json`), with `--from live` only, puts swamp 3 to 6 tiles
from each home source, at least 5 from the spawn. It is off by default and no line of the benchmark has it.
`--rough <share>` (`run`, `compare` and `inspect`; `"rough": 0.18` in `lab.json`), with `--from live` only, paints round
patches of swamp in every room until that share of its open tiles is swamp (0 to 0.5), from random numbers of their own:
walls, exits, objects, the spawn's tile and everything else on the map stay, and a room that has more stays as it is.
`"rough"` in `sim/live.json` is its default, and `--rough 0` turns it off. `--from grown` refuses it and always has that default.
`--narrow` (`"narrow": true`), with `--from live` only, walls all but one tile beside each neighbor's controller; that
tile, every object and every exit of the room stay reachable. It is off by default.
`--passage 1` or `2` (`"passage"`), with `--from live` and map 1 or 3, turns every tile 4 from W0N0's drop spot into rock
but a way that wide: an idle creep that stands in it cuts the controller off (#372).
In `homes` of `RESULT`, `mending` counts the ticks in which a source with energy was not harvested because its miner
repaired, and `unmined` those in which nobody harvested it for another reason, summed over the home's sources: each is
10 energy. Over 10,000 ticks with `gcl` 2 on maps 1 to 3 (#332), `minedHome` was 39.6 to 39.8 with neither, 39.1 to 39.3 with old
containers, 37.0 to 37.5 with swamp and 36.8 to 37.0 with both; live mined 37.3. **Don't compare a live-like score from before #332 with one from after it.**
`--leftovers` (`run` and `compare`, with `--map`; `"leftovers": true` in `lab.json`) leaves another player's spawn, tower and
extensions in the rooms with two sources that nobody owns. `--leftovers walls` (`"leftovers": "walls"`) also closes off the controller
there with a ring of walls of 100,000 hits, as a former owner may have (#384). `RESULT` then has `claimers`, with walls also
`dismantlers`, and `last2500`, the energy per tick of the last 2,500 ticks; the lab's notices have them per start in `claims`.
`--first-level 7` or `8` (`run`, `compare` and `inspect`; `"firstLevel": 7` in `lab.json`), with `--from` only, starts the first home
at that level, with the extensions it has in the file, 100,000 points at level 7 and none at level 8: what those levels
build is paid for in the run (#388). A second spawn is never built in the warm-up. `RESULT` has `firstLevel`.
`--novice` (`run`, `compare` and `inspect`; `"novice": true` in `lab.json`), with `--from` only, puts every room into a novice
area, warm-up included: `getRoomStatus` says `novice`, and the game refuses a fourth claim with `ERR_FULL`. `RESULT` then has
`claimers`, the claimers seen, and `claimsRefused`, those that are gone without a room (also one that died on its way).
`--vacated` (`run`, `compare` and `inspect`; `"vacated": true` in `lab.json`), with `--from live --beyond` only, has the bot's
records say after the warm-up that the rooms beyond with two sources were owned 3,000 ticks ago, while the game has them free.
`--market` goes with `--from live` ("Buy a boost at a market"), with the prices of #48 in units of energy:
`GH=20.563,GH2O=36.805,XGH2O=45.910,mineral=0.292`. No building is given, `Memory` keeps the income the colony measured in
the warm-up, and the NPC terminals stand 12 rooms away (38 for the mineral), which makes the fees live's: 0.33 and 0.72 energy per unit.
`"warmUp": "own"` in `lab.json` (with `"from"`) has each side play the warm-up with its own code. Use it for a change that
already acts before the run starts, such as one that opens a room: with the default it can only show from tick 0 on.
`--gcl 3` lets the colony claim a third room from tick 0 of the run on: `roomsAt` has the room and the tick, `roomSources` how many sources it has.
`--beyond` (`"beyond": true`) adds three rooms behind E58S49, where #48 shows free ones: nobody has seen those, so their sources are made up.
`--detour` beside it (`"detour": true`; `run`, `compare` and `inspect`) closes the way there from E58S49, as live's seems to be
closed, and leads to the same rooms round by the highway S50, two steps longer (#354). The benchmark's line plays it;
Compare's live-like part keeps the old way; `--from grown` always takes the detour. `built` in
`RESULT` is the energy that went into construction sites. `main` (9e7a182) gives 49, 52 and 53 energy per tick on maps 1, 2 and 3 over 20,000 ticks;
the live rows of that evening have 45, and 50 in their last hour.

`--from grown` (`"from": "grown"`) starts on the same maps as `--from live --beyond --detour`, tile for tile and with the
swamp of `sim/live.json`, where `main` is 40,000 ticks later: three homes at levels 6, 5 and 5 with 1,600 capacity, in
`sim/grown.json`. The colony has switched to its big crews (`"cramped"`: `Memory.cramped` is set before the warm-up and again
at tick 0; code that doesn't know it never reads it). It always has the rooms beyond, the detour and three rooms of global
level, so `--beyond` with it is an error, as is a `--gcl` below 3. The warm-up throws when a home lacks a building of the file
or has no creeps, or the bucket is below 5,000. Use it for what three rooms earn once grown. **Don't compare its scores with
those from before #361.**

### Start with a full terminal

```
node sim/run.cjs 5000 --level 6 --map 1 --stock GH
```

`--stock <GH|GH2O|XGH2O>` (`run`, `compare` and `inspect`, with `--level` 6 or more; `"stock": "GH"` in `lab.json`) shows
what boosted upgraders are worth, without a market. Before the first tick it writes a decision to build into
`Memory.market` (`src/market.js`), so our planner places extractor, terminal and lab, and the warm-up finishes them for
free. When the run starts, the terminal gets 1.5 of the compound for each tick of the run, and no energy. The upgraders of
the warm-up stay without a boost. `RESULT` has `stock`. If our own `src/` has no terminal and lab by then, the run fails;
another version of the code, such as `main` in `compare`, just plays without them.

A price is no part of this. In the game, `src/market.js` measures the energy per tick that reaches the controller, and
builds only when a boost would gain at least 4.4 per tick after paying for its compound from that income. It trades for
buildings that stand while the gain is above 0, but at level 7, while the home mines a room behind its neighbors and so
its spawn is short of time (`remote.shortOfTime`), only from a gain of 4.4.

### Start with a market

```
node sim/run.cjs 5000 --level 6 --map 1 --market GH=9.15 --book 1000
```

`--market <compound>=<price>[,...]` (`run`, `compare` and `inspect`, with `--map` and `--level` 5 or more, not with
`--stock`; `"market": "GH=9.15"` in `lab.json`) shows whether a boost pays. After the warm-up a wall tile of a neighbor
room gets an NPC terminal that sells each compound at its price and buys energy at 1 credit. From level 6 the colony
starts with its own terminal and lab, as with `--stock`, but with no compound, so it has to trade. `Memory.market` gets
the income of a grown colony at that level (38.1 energy per tick at 5 and 6, 37.2 at 7, 15 at 8, measured on map 1; with
`--poor` 26 at 5 and 6, 23.8 at 7 and 14.9 at 8, the mean of poor maps 1 to 3), because the warm-up is too short to measure it. `--book <n>` (`"book"` in `lab.json`) adds `n` worse
orders for energy, the home's mineral, `GH`, `GH2O` and `XGH2O`, always the same ones, spread over the rooms around home.
The engine knows nothing of terminal connections, so `hasTerminalConnection` is not tested.

`RESULT` has `"market":true`, `prices`, `book`, and from the engine's records of the deals `compoundBought` and
`energyTraded` (energy sold and the cost of every transfer). `compoundUsed` (also with `--stock`) is what was there at the
start and bought, less what is left in any store or pile at the end.

`mineral=<price>` in `--market` has the neighbor buy the home's own mineral, whatever it is; it may stand alone. The colony
then starts with an extractor too. `--bare` (`"bare": true` in `lab.json`, from level 6 on) gives no extractor, terminal or
lab: the colony decides about them and pays, which its three checks delay to tick 2,000 at the earliest. With a market
`RESULT` also has `mineralSold` (units) and `credits` (what the account holds at the end).

### All levels

Every `RESULT` line, with or without `--level`, ends with three fields to read above level 4:

- `controllerPerTick`: energy into the controller per tick of the run. It goes on at level 8, where `progress` stays 0.
- `storage`: energy in the storage at the end, 0 without one.
- `storageStart`: the energy in the storage after the warm-up of `--level`, which the run got for free.
- `decayPerTick`: energy that piles in the home room and the neighbors lose per tick, the mean over the samples.
- `buildings`: what stands in the home room at the end, by type. A type that is missing was never built.

With `--level` a run only passes if the controller also gained energy in the last 500 ticks, and `npm run compare` counts
the energy of the run alone, without the cost of the levels below.

### Start with room for more colonies

`--gcl <n>` (2 to 8) on `sim/run.cjs`, `compare` and `inspect` starts with that global control level, so the colony may
own `n` rooms; it works with `--level` and `--wide`. Every `RESULT` line has `controllerEnergy`, the energy all the
colony's controllers got during the run (`compare` scores this), and `rooms`, the number it owns at the end.

### See where the energy goes

```
npm run inspect                      # 1,500 ticks in the default room
npm run inspect -- 2000 --map 7      # 2,000 ticks on the generated map with seed 7
npm run inspect -- 2000 --map 7 --every 500   # and a line for each 500 ticks
```

`npm run inspect` runs the colony like the simulator and reads the rooms after every tick. Its report is at most 80 lines:
the harvest from each source, where the energy went, how each role spent its ticks, the creeps that stood still longest,
and the room as text. It takes `--from live` and `--from grown`, with `--beyond` and `--gcl`, like the simulator, and
doesn't count their warm-up. It also prints `spent` per tick, `upgraderUse` (the share of the upgraders' `WORK` that
upgraded) and what each role's bodies and renewals cost. It splits the decayed energy by where the pile lay (`decayedAt` in
`RESULT`, per tick), each pile in the first that fits: `spot` (within 3 tiles of the controller of a room we own), `owned` (the
rest of those rooms), `abroad` (within 2 tiles of a source in a room we don't own, reserved or not) and `elsewhere`. It says in what share of their ticks near the controller the
upgraders had no energy. It doesn't pass or fail a change.
After the report, outside those 80 lines, it prints the actions per tick of every role, split by action, with `other` for
what is no creep. Their total, `actions per tick`, is `actionsPerTick` of the same run of the simulator.

`--every <n>` also prints a line as soon as each `n` ticks have run, before the report; the last one is shorter if `n`
doesn't divide the ticks. It has the tick it ends at, the level and energy capacity of the home room, the energy per tick
mined, into the controller, into creeps, into buildings, decayed and stored, the four parts of the decayed, the share of
ticks the spawn was busy, the upgraders' average `WORK` and their share of ticks without energy, and the extensions, open sites and creeps per role at the end.

### Compare with a git ref

```
npm run compare                                  # src/ at origin/main against the working tree, 1,500 ticks
npm run compare -- origin/main --ticks 5000      # both sides run for 5,000 ticks
npm run compare -- HEAD~1 --json out.json        # also write the full results to out.json
npm run compare -- origin/main --map 7           # both sides on the generated map with seed 7
```

`npm run compare` runs `src/` from a git ref and from the working tree through the simulator, for the same number of
ticks, and prints both results side by side. Without `--map` it plays two maps, the default room (closed, no neighbors)
and map 1 (with neighbor rooms), and prints one table for each. It exits 1 if the working tree fails the simulator or its
total controller energy is more than 5% below the ref on any map played, and 2 if the arguments are bad, the ref is
unknown or the ref's run does not finish on any map. A run that a signal such as SIGSEGV ended after it wrote its result
is played once more, after all the others, if that can be over 38 minutes after the start: only the second run's end
counts, and the output says what happened. A signal from outside (SIGTERM, SIGINT, SIGKILL) and a duel are not played
again, and neither is the raid that the Lab and Deploy workflows start themselves. With `--json`, the top level is the default room and map 1 is in a
`map1` object.

A plain comparison of 10,000 ticks or more, as the Compare workflow's, also plays both sides for 10,000 ticks from the
live-like start (`--map 1 --from live --gcl 3 --beyond`), and prints a third table: total controller energy, energy per tick
of the last 5,000 ticks, actions per tick and the lowest bucket. It is for reading only: it changes neither the verdict, the
exit code nor the `--json` file, and a side that does not finish is only named. One start swings by 1 to 3%. `--map`, a
`lab.json` or an option that sets a start or a map leaves it out.

- `[ref]` is any commit-ish; it may come before or after the options. The default is `origin/main`.
- `--ticks <n>` sets the length of both runs. It must be a positive whole number. The default is 1,500, the same as `npm run sim`.
- `--map <seed>` runs both sides on the generated map with that seed, instead of the default room.
- `--level <n>` starts both sides at controller level 2 to 8 ("Start at a controller level").
- `--from live` starts both sides from the same colony, like the real one ("Start like the live colony"). It needs `--map`, and `--beyond`, `--detour`, `--keepers`, `--rough` and `--narrow` go with it. `--from grown` starts them from three grown homes. `--first-level` goes with both.
- `--stock <compound>`, with `--level` 6 or more, fills the terminal ("Start with a full terminal").
- `--wide` puts rooms to mine behind the neighbors of the generated maps ("Rooms beyond the neighbors"). The default room
  has none, so it stays as it is. `--no-wide` overrules a `lab.json`.
- `--poor` plays a map with little to mine around it ("A poor map"). It needs `--map`.
- `--cores <tick>` has invader cores take the neighbors ("Invader cores"). It needs `--map`.
- `--raiders <tick>` has a player's raiders walk into the neighbors we mine ("A player's raiders"). It needs `--map`.
- `--starts 0,3,7` plays both sides once from each of one to five starts (`--late`), and compares the means: the energy is
  the rounded mean, a side passes only if every start does, `cpuMax` is the highest, `bucketMin` the lowest, and the other
  numbers are means. Level, progress and `rivalFrom` are shown per start. One start that does not finish counts as the
  whole side not finishing. Not with a siege or a duel.
- `--json <file>` writes both results, the verdict and the reasons to a file.
- A `lab.json` in the repository root can set `level`, `stock`, `market`, `book`, `bare`, `wide`, `deep`, `poor`, `reserved`, `lapse`, `contest`, `split`, `keepers`, `cores`, `gcl`, `leftovers`, `vacated`, `from`, `novice`, `beyond`, `detour`, `warmUp`, `starts`, `alone` (only with `--map`, not in a duel), `pack` (written by `npm run lab`, see "Try several ideas at once") and `scenario` (with `bot` and `safe` for a duel); the command line wins. Only a lab
  branch has that file.
- Any other option, such as `--ticks=5000`, is an error. It is not silently ignored.

### Try several ideas at once

```
npm run lab -- queue                   # what runs and waits in the whole repository: look before you plan a round
npm run lab -- 37 push a=try-a b=try-b c=try-c   # several commits as variants, as many in one job as fit
npm run lab -- 37 push four-builders   # the current commit becomes the variant lab/37/four-builders
npm run lab -- 37 --wait               # one table of every variant of issue 37, once they have finished
npm run lab -- 37 rows four-builders   # its rows and main's, map by map (with "gcl"; rows may be left out to fit)
npm run lab -- 37 stop four-builders   # cancel the run of variants nobody needs any more: name all of one job
npm run lab -- 37 clean                # stop what still runs, and delete them
```

**Push a round of ideas with one command**: a runner has four cores, and four runs side by side take about 1.6 times as long as one.
`push a=<commit> b=<commit> ...` (a commit, or a branch) puts up to three variants with one start into a job, with `main` beside
them, and up to four where they are played alone (from two starts on, see below). More are spread evenly over further branches:
six ideas from one start on three maps are 6 map jobs, not 18. The branch has the names joined by `_` (`lab/37/a_b_c`), the
commits are its parents, and `lab.json` lists them as `pack`. The table and `rows <name>` show each as if it had a branch of its own. All
commits need the same base on `main`, the same `sim/`, `tools/` and package files and the same settings in `lab.json`, and no siege or
duel; `push` says what differs. A name can be used once per issue. One variant that crashes leaves the others as they are, and one
without a raid played to its end has `-` for `healthy` and `better`. The results of a job are the notices `Lab pack` (at most 10): where they are
full, fewer `rows` are shown, and whatever is missing is named.

`push` says how long a map job may take, from the slowest job seen in each setting with 3 minutes for an install. In the lab `compare` ends
what still runs 38 minutes after its start (`STOP_AFTER`), as the workflow kills a job after 45, so `push` refuses a job whose runs could take longer and says what
would fit. Starts that don't fit into one job are split by `push` itself (40,000 ticks with three rooms from starts 0, 3 and 7: a branch each,
`lab/37/far.s0`, `far.s3` and `far.s7`, each with its own run of `main`). The table shows them as one variant, the mean over all
starts with its `error`, and `rows`, `stop` and `clean` take the plain name; a push of the same name with other starts stops the old parts. With `"alone": false` nothing is split.

A run that did not finish has no score, goes into no mean and is never `better`. Its map's cell says why, `stopped: time`, `crashed: <signal>` or `failed: exit <code>` (a colony
that failed has a score, with ` !`), and a line below the table how far it came, and where the other side was at the last tick both have, which is
no score. Notices from before #358 say `did not finish (no reason recorded)`. Minutes at worst for 20,000 ticks, all runs of the job counted:

| Setting | 1 run | 2 | 3 | 4 | 6 |
|---|---|---|---|---|---|
| live-like, `gcl` 3 or more | 23 | 26 | 30 | 34 | 55 |
| three grown homes | 22 | 24 | 28 | 32 | 51 |
| live-like, `gcl` 2 | 20 | 22 | 26 | 29 | 47 |
| wide and deep | 18 | 20 | 23 | 26 | 41 |
| wide | 17 | 19 | 22 | 24 | 39 |
| normal, from level 1 | 17 | 19 | 22 | 25 | 39 |
| poor with keepers | 15 | 16 | 19 | 21 | 32 |
| poor, deep or not | 13 | 14 | 16 | 18 | 27 |
| level 4 with a rival or raiders | 13 | 14 | 16 | 18 | 28 |

Every other setting counts as the slowest of these. The numbers are `PER_1000` in `tools/lab.cjs`: raise one when a job took longer.

Every branch named `lab/<issue>/<name>` is one variant, or several. The Lab workflow plays each against the commit of `main` it
started from: 20,000 ticks on maps 1, 2 and 3, each map in its own job, and the raid on each. Variants run side by
side. A `lab.json` on the branch changes the run: `{ "ticks": 5000, "maps": [1, 7] }`.
Add `"level": 5` to start both sides at a controller level (from 6 on with `"stock": "GH"`, see "Start with a full terminal"), `"wide": true` for rooms beyond the neighbors, or `"gcl": 2`
for a second room. `"poor": true` plays the poor maps (with `"reserved"`, `"lapse"`, `"contest"` or `"split"`, see "A poor map"; `"contest"` alone works too, see "A rival that takes rooms"), `"cores": 500` sends invader cores and `"raiders": 1000` a player's raiders. The raid ignores all of these. `{ "ticks": 10000, "scenario": "siege" }` plays the siege instead of the
normal run; `!` marks a map where the variant failed it, and a line below the table those where `main` did.
`{ "ticks": 20000, "scenario": "duel", "bot": "hivemind", "safe": 20000 }` plays both sides against that bot in one world
(`sim/duel.cjs`), with safe mode on both homes for `safe` ticks (20,000 by default). The bots are those of
`npm run versus`. The score is our controller energy, and a map passes when we still have a spawn.
`{ "starts": [0, 3, 7] }` plays every side from each of those starts ("Another start of the same code"), and the scores
are means. `ticks` then shows their number (`20,000 x3`; a single start other than 0 shows as `20,000 from 3`). `error` is the standard error of `change`, from how far the
starts of each side are apart (not paired: a start number means nothing across two versions of the code), and `clear` is
`yes` when the change, up or down, is more than twice as large. Both are `-` with one start, or when a map has no scores.
The raid is played once.

From two starts on, `main` is played once for all variants with the same base and settings (with one start a job is not
much shorter alone, so `main` plays in it, too). `push` adds `"alone": true` to the variant's
`lab.json`, so that only the variant is played, and pushes `main` to `lab/main/<base>-<hash of the settings and of sim/,
tools/ and the package files>` unless that is there already. `main` is played with the variant's `sim/`, and the table
joins the two. While `main`'s run is missing, under way or failed, the table shows `-` for `main`, `change`, `error`,
`clear`, `healthy` and `better`, and says why. A duel always plays both sides. `"alone"` in `lab.json` wins over that rule:
`true` shares `main` with one start too, `false` plays both sides in one job.

`--wait` waits up to 60 minutes from when the first map job of an unfinished variant (or of its `main`) starts, and three
hours in all, the queue included; run it again to go on. It and `push` say how many jobs of the repository are running
and waiting. `stop` pushes a commit that the Plan step refuses, and GitHub then cancels the old run.
The `raid energy` column is the energy the raid run put into the controller, `main`'s in brackets.
A variant is `better` when the simulator and the raid pass on every map, no map is more than 5% below `main`, and
its average is higher: what Deploy asks before it uploads. `better` reads `yes (low bucket)` or `no (low bucket)` when on
some map the bucket fell below 5,000 with the variant and never with `main`: a warning, not a failure. Lab branches are deleted after two days.
The last columns show actions per tick and how many of them are moves, CPU, raids and closed ticks (see "CPU, and invaders next door"), the energy the run
added to the storage (a warm-up's free reserve doesn't count) and what piles lose per tick, with `main`'s in brackets. They are `-` when a map of the variant didn't publish them, as on branches older than these columns.
Runs from a start (`from`) have a column `pays back`: the tick from which the variant's total stays at or above `main`'s, on the
mean of the maps, `never behind`, or `not within the run`, with the tick at which it would if both went on at their last rates.
`spawn busy` and `remote hauler parts` are means over the maps, too.

### Test a whole package

```
npm run lab -- 37 package base --wait   # the current commit, whole and without each of its parts
```

`package` plays the commit from the live-like start as `lab/37/base`, and once more without each part as
`lab/37/base-minus-<part>`. A part is some columns of `LEVELS` in `src/strategy.js`. Name them in `lab.json` with the value
that takes each out, `null` for the base's:
`{ "parts": { "links": { "links": [] }, "extensions": { "extensions": null, "poorExtensions": null } } }`. Without `parts`,
every column that the base has too and that differs is one.

Round 1 is one start and 20,000 ticks (`ticks` in `lab.json`). The best two by the energy per tick **of the last part of the run**, and
the whole while it is still building, go on as `...-long`: 40,000 ticks from starts 0, 3 and 7. The table has the total, that
rate, what went into construction sites, the tick of payback, and what each part is worth: the whole less the whole without it. Compare
only runs of one round.

Without `--wait` it looks once, pushes what is next and prints what there is. Run it again at any time, from any clone: from a
commit that changes nothing in `src/` it goes on with the branch. The runs without a part wait while
another issue's first round does, or 10 jobs. They are stopped when the whole fails or is pushed again.
A whole that was cancelled or stopped is not pushed again by itself, which would undo a `stop`: the output names the
`npm run lab -- <issue> push <name>` that does it, run from the package's commit before the next `package <name>`.

### Play against another bot

```
npm run versus -- tooangel                           # map 1, 1,500 ticks
npm run versus -- tooangel --ticks 2000 --map 7      # another length and map
npm run duel -- tooangel --ticks 3000 --safe 500      # both in one world, able to fight, safe mode for 500 ticks
```

`npm run versus` downloads an open-source bot at a pinned commit into a temp folder, plays it and `src/` on the same
generated map, each in its own world, and prints both results side by side. Both are scored from the controller in the
world. It exits 0 whoever wins, 1 if a side did not finish, and 2 if the arguments are bad or the download failed.
`--json <file>` writes both results, with the errors and the progress over time. `npm run duel` takes `--src <dir>` to play
another folder than `src/`.

## Going live

The Deploy workflow uploads `src/` to the official server when a merge beats the live version: a higher average over
seeds 1, 2 and 3 at 20,000 ticks, no map more than 5% worse, and the raid survived. The `live` tag marks what is playing.
It needs a Screeps auth token in the `SCREEPS_TOKEN` Actions secret, and does nothing without one.

To roll back, run Deploy by hand with an older commit and "skip checks".

`Memory.stats.totals` holds running totals (creeps lost, energy harvested and spent on spawning, hostile and busy spawn ticks, peak CPU,
errors, and per remote room what it gave and why its sources had no miner), so that two readings show what happened between them; `src/stats.js` describes the fields. Live doesn't show them yet.

The Live workflow reads the colony's `Memory.stats` from the server every hour and writes it to issue #48: level,
energy, creeps, hostiles, CPU and bucket per room, with the last four days below. It uses the same secret. It fails when
the colony has no room left or the code has stopped writing its numbers. It also lists the last ten visits of invaders and
players' creeps (`Memory.intruders`, `src/intruders.js`) without the players' names, because the issue is public. The owner
reads the names in the game's console: `console.log(JSON.stringify(Memory.intruders))`. The same list says why a neighbor
room we mine brought less: a player's unarmed harvester beside a source, `reservation` (times ours stayed away for 50 ticks
or more, with `unreservedTicks`) and `minerTicks` (ticks an open source had no miner, from 100 in a row on, split into where
the miner was and what the home's spawn did without one; the keys are at the top of `src/intruders.js`). Nothing decides by it.
