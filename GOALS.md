# Goals

The owner sets these. Knights work toward the first one that isn't met and never edit this file.

1. **Grow:** reach controller level 3 within 20,000 ticks on every test map.
2. **Survive:** beat a raid without safe mode.
3. **Compete:** out-score an open-source bot in a world with several rooms.
4. **Go live:** run on the official server. The owner starts this one.

## How a cycle works

Every three hours, until goal 3 is met, screeps-lead reads the latest benchmarks, checks whether merged changes delivered what they promised, and
files one or two issues for the biggest bottleneck. Each issue carries a prediction:

> **Prediction:** total controller energy at 20,000 ticks goes from 41,494 to at least 50,000.

A change that misses its prediction is reworked or reverted. After three cycles without progress, the next one must try
a different approach.

## Baseline (2026-12-27)

One closed room, 20,000 ticks: level 2, 41,294 progress, 41,494 total controller energy, 7 creeps. That is about 2
energy per tick, from two sources that supply 20.
