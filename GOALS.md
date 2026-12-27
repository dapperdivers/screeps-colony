# Goals

The owner sets these. Knights never edit this file.

## Done

1. **Grow:** reach controller level 3 within 20,000 ticks on every test map.
2. **Survive:** beat a raid without safe mode.
3. **Compete:** out-score an open-source bot in a world with several rooms.

## Now

4. **Go live:** run on the official server. The owner starts this one: skip it when you choose work.
5. **Beat every rival:** out-score Hivemind, TooAngel, Choreographer and Quorum at 20,000 ticks on maps 1, 2 and 3 by at least 25%.
   Hivemind is the one to catch: on 2026-12-27 it scored 215,704 on map 1, against our 182,412. One match can be luck, because some bots play at random: judge by the average of the last three Versus runs.
6. **Recover:** rebuild after losing the spawn, and after losing every creep, without help.
7. **Hold out:** survive raids that come back, grow and bring healers.
8. **Win the long game:** out-score every rival at 100,000 ticks on map 1. That takes more than one room: mine the
   neighbors, reserve them, then claim one.

Goals 5 to 8 can run side by side. Take the one where the next change gains most, but don't leave any of them without
progress for more than four cycles.

## How far there is to go

Two home sources give 20 energy per tick: 400,000 over 20,000 ticks. On 2026-12-27 the colony put an average of 175,663
into the controller, or 44% of that. Creeps, buildings and the slow start cost the rest, so 100% is out of reach, but
neighbor rooms add sources on top. Give both numbers in the colony log: the score, and its share of 400,000.

## How a cycle works

Every three hours, screeps-lead reads the latest benchmarks, checks whether merged changes delivered what they promised,
and files up to three issues for the biggest bottlenecks. Each issue carries a prediction:

> **Prediction:** total controller energy at 20,000 ticks goes from 175,663 to at least 228,000.

A change that misses its prediction is reworked or reverted. After three cycles without progress, the next one must try
a different approach.
