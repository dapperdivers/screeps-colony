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
| `npm run inspect -- [ticks] [--map <seed>]` | Where the energy went, what each role did, stuck creeps, the room as text | Sandbox, like `sim` |
| `node sim/run.cjs 1500 --map <seed>` | The same on a generated map with neighbor rooms; `compare` takes `--map` too | Sandbox, about a minute |
| `node sim/run.cjs 2000 --scenario raid` | A raid at tick 1,000 on a level 3 colony without safe mode; takes `--map` too | Sandbox, about a minute |
| Compare workflow | 20,000 ticks against `main`, on every pull request | GitHub Actions |
| Benchmark workflow | `npm run bench`: 20,000 ticks of `main` on seeds 1, 2, 3 and today's date, after every merge | GitHub Actions |

Look a method up before you use it from memory. Read a workflow's numbers with:

```
sha=<full commit sha>   # the pull request's head, or a merge commit on main
gh api "repos/dapperdivers/screeps-colony/commits/$sha/check-runs" --jq '.check_runs[] | "\(.id) \(.name): \(.status) \(.conclusion)"'
gh api "repos/dapperdivers/screeps-colony/check-runs/<id>/annotations" --jq '.[] | select(.title == "Scores") | .message'
```

Don't use `gh run view --log`: job logs come from a host your sandbox can't reach.
The Compare job is green even when the score drops, so never report green as a score.

When an issue asks for a long run, open the pull request and use the Compare result. Don't run it in the sandbox.

## The numbers that decide most designs

- A source holds 3,000 energy and refills every 300 ticks: 10 per tick. In a room nobody owns or reserves, it's half.
- `WORK` harvests 2 per tick, upgrades 1 per tick and builds 5 per tick. Five `WORK` empty a source.
- `CARRY` holds 50. One source needs about `10 * round trip ticks / 50` of them.
- A creep lives 1,500 ticks and takes 3 ticks per body part to spawn. One spawn can keep about 500 parts alive.
- Dropped energy decays, so a hauler must visit often.
- Total controller energy is the score. Energy spent on buildings lowers it at first and pays back later, so judge
  buildings at 20,000 ticks and not at 1,500.

## Traps

- `spawnCreep`, `moveTo` and the rest return an error code and don't throw. Check for `OK`.
- Actions take effect at the end of the tick. A creep that just harvested doesn't have the energy yet.
- `Memory` is saved as JSON. Store ids, never game objects.
- `global` and module variables survive between ticks but can vanish at any time. Use them only as a cache.
- `Game.getObjectById` returns `null` for something that died or that you can't see.
- One narrow path and two creeps make a traffic jam. Watch for it when creeps never move.

## Judging a result

- The simulator is one process (`sim/server.cjs`). The engine's own messages go to `logs/engine.log` in its
  `screeps-sim-*` temp folder.
- The simulator repeats exactly: any difference in energy, level or creeps comes from the change. `cpuMax` varies from
  run to run, by up to about 5.
- Ask where the energy went. With two sources, 20 per tick is available: what isn't in the controller was never
  harvested, was spent on creeps or buildings, or decayed. When a `RESULT` is bad or surprising, run
  `npm run inspect` to see which. An imbalance far from 0 means it misses a way energy moved (tower attacks and heals,
  for one; tower repairs are counted as buildings).
