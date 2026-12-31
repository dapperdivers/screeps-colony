# Goals

The owner sets these. Knights never edit this file.

## Done

1. **Grow:** reach controller level 3 within 20,000 ticks on every test map.
2. **Survive:** beat a raid without safe mode.
3. **Compete:** out-score an open-source bot in a world with several rooms.
4. **Go live:** run on the official server. Live since 2026-12-27 in a novice area on shard3. Merges that score at
   least as much as the live version upload themselves (Deploy), and issue #48 shows how the colony is doing there, hour by hour.

## The main goal: more rooms, sooner

The owner decided on 2026-12-30: grow in a way that speeds up the longer we play. A room's income ends where its sources
end, so what compounds is rooms: each adds income, and income brings the global level that allows the next one.

- Judge a change by **control points per day of the whole colony**, all rooms together.
- **CPU is the ceiling:** 20 per tick, and the rules stop at three rooms. So the second number is CPU per room. A change
  that saves CPU counts as growth, also when it brings no energy itself, as long as it costs little.
- Taking one room to level 8 is no goal of its own. A level is worth what it adds to the two numbers above.
- When two goals below compete, the one that brings the next room sooner goes first.

## Now

5. **Beat every rival:** out-score every bot in the Versus workflow at 20,000 ticks on maps 1, 2 and 3 by at least 25%.
   Hivemind is the one to catch. One match can be luck, because some bots play at random: judge by the average of the
   last three Versus runs. A bot that prints errors all the time or never gets past level 2 doesn't count as beaten.
6. **Recover:** rebuild after losing the spawn, and after losing every creep, without help.
7. **Hold out:** survive raids that come back, grow and bring healers.
8. **Win the long game:** out-score every rival at 100,000 ticks on map 1. That takes more than one room: mine the
   neighbors, reserve them, then claim one.

9. **Hold our ground:** in the Duel workflow, both colonies share one world. Never lose the spawn, and out-score every bot
   there too. Clear invaders and raiders out of the rooms we mine.
10. **Take what we need:** drive a rival out of a room we want, with a squad that heals itself. Fight only for rooms and
    in self-defense: never attack a player just because we can. Start this one when goal 9 is met.

11. **A plan for every level:** each controller level costs three times the last and unlocks new buildings, so what
    was right at level 3 is wrong at level 6. At every level from 2 to 8 the colony builds what that level is for and
    sends its energy where it pays most there. `docs/PLAYBOOK.md` has the table to start from. The benchmark starts
    at level 1 and ends near level 4, so it says nothing about the levels above: this goal needs runs that start at
    a level (#62). The live colony gets there in days, with whatever plan it has then.
    Level 6 deserves an early look: it brings minerals (the extractor), the terminal that moves resources between
    rooms and trades on the market, and labs. Know what the colony will do with them before it arrives.
12. **Trade, on the side:** from level 6, sell what we mine when it brings more than it costs. Credits are for growth: a CPU
    unlock or a boost when they pay. Report credits beside controller energy.

Goals 5 to 9, 11 and 12 can run side by side. Take the one where the next change gains most, but don't leave any of them
without progress for more than four cycles.

## Build systems, not single changes

The owner decided on 2026-12-30: an issue covers a whole system for a controller level. Test all its parts together
first, then remove one at a time. A part that lost alone may still belong. Small issues are for bugs and for harm to the
live colony.

## Judge on live what the lab can't show

The owner decided on 2026-12-30: for the market and other players, the lab only has to show that nothing else gets worse.
Then try it on the live colony with limits set in advance: how long, how much energy it may cost, and when to roll back.

## Economy first

The owner decided on 2026-12-28: for now, growth wins when it competes with safety. This stands until he changes it, and
it goes before the four-cycle rule above.

- Pick the change that adds most control points per day or leaves CPU for another room. Goals 7, 9 and 10 may wait.
- Losing some creeps or a mined room to invaders is an acceptable price when the colony still ends up with more energy.
- Take a defense issue when the loss it prevents costs more energy than other work would gain, by a number from the lab,
  or when the live colony is being hurt.
- One limit stays: don't lose the spawn, because it is the only one. Deploy's raid test stays as it is. Safe mode on the
  live colony ends at about 19:00 ET on 2026-12-28.

## What the simulator has, and what it lacks

Like the official server: the engine, 20 CPU, 20,000 ticks of safe mode at the start, and the game's own invaders, which
come after about 100,000 energy was harvested in a room. Every score from before invaders were added is a little too high.

Not there: more than two players in one world, players who change their code or hold a grudge, power banks, strongholds
inside our rooms, the market, and the walls of a novice area. A good result here is a reason to try, not a promise.

## How far there is to go

Two home sources give 20 energy per tick: 400,000 over 20,000 ticks. On 2026-12-27 the colony put an average of 175,663
into the controller, or 44% of that. Creeps, buildings and the slow start cost the rest, so 100% is out of reach, but
neighbor rooms add sources on top. Give both numbers in the colony log: the score, and its share of 400,000.

## How a cycle works

Every half hour, screeps-lead reads the latest benchmarks, checks whether merged changes delivered what they promised,
and files up to three issues for the biggest bottlenecks. Each issue carries a prediction:

> **Prediction:** total controller energy at 20,000 ticks goes from 175,663 to at least 228,000.

A change that misses its prediction is reworked or reverted. After three cycles without progress, the next one must try
a different approach.
