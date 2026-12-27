# feat(sim): compare a branch with main

**Labels:** `rt:ready` · **Do first:** the other issues use this to prove they helped

## Problem
`npm run sim` says whether a colony survives, not whether a change made it better.

## Change
Add `npm run compare -- <git ref>` (default `origin/main`). It runs `src/` from the ref and from the working tree through `sim/run.cjs` for the same number of ticks and prints both results with the difference.

Score by total controller energy: progress plus the cost of the levels already reached. Raw `progress` resets at each level, so it can't be compared across levels.

## Acceptance criteria
- [ ] Prints ticks, level, total controller energy, creeps and max CPU for both sides, and writes JSON with `--json`
- [ ] Exits 1 if the new code fails the simulator, or its total controller energy is more than 5% lower
- [ ] Comparing `main` with itself shows no difference in level or energy
- [ ] Unit tests cover the scoring across a level change
