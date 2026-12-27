# feat(defense): towers, and an attack scenario to test them

**Labels:** `rt:ready` · **After:** 02

## Problem
The only defense is safe mode, which is limited. The simulator has no enemies, so no defense code has ever been tested.

## Change
1. Add `--scenario raid` to `sim/run.cjs`: hostile creeps with attack parts appear at a fixed tick and go for the spawn. The room starts at controller level 3 with a tower's worth of energy banked, because the colony takes too long to get there itself. Turn off starting safe mode in this scenario.
2. Place a tower at controller level 3. Towers attack hostiles first, then heal creeps, then repair with energy to spare.

## Acceptance criteria
- [ ] The raid scenario fails on `main` with safe mode off, and passes with this change
- [ ] Safe mode is still used when the spawn is about to be lost
- [ ] Repairs never take a tower below half its energy
- [ ] The default scenario's result does not get worse
