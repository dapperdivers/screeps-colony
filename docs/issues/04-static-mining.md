# feat(economy): dedicated miners and haulers

**Labels:** `rt:ready` · **After:** 02

## Problem
Every creep walks to a source, fills up and walks back, so sources sit idle while creeps travel.

## Change
Give each source one miner that stands on a container and never leaves, and haulers that carry the energy. Move over gradually, so income never drops to zero.

## Acceptance criteria
- [ ] Two miners with enough `WORK` parts to empty both sources before they refill
- [ ] If all miners and haulers die, basic harvesters restart the colony
- [ ] `npm run compare` over 10,000 ticks shows at least 25% more total controller energy than `main`
- [ ] `cpuMax` stays under 10
