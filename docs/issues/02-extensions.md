# feat(economy): build extensions

**Labels:** `rt:ready` · **After:** 01

## Problem
At controller level 2 the room can hold more energy with extensions, but the colony never places any. Creeps stay at the smallest size.

## Change
Add `src/planner.js`. It places extension sites near the spawn whenever the controller level allows more, using `CONTROLLER_STRUCTURES` for the limit. Builders already build any site they find.

## Acceptance criteria
- [ ] In a 20,000-tick run, all 5 level 2 extensions get built (they cost 15,000 energy; today's colony earns about 2 per tick)
- [ ] Sites never block the tiles next to the spawn or a source, and leave a walkable path between spawn, sources and controller
- [ ] The planner runs at most once every 50 ticks per room
- [ ] `npm run compare` over 20,000 ticks shows more total controller energy than `main`
