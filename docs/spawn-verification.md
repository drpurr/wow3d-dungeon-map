# Deadmines spawn verification (classic-db vs Forever)

Spawn data is CMaNGOS classic-db (WoW 1.12, commit 04bc476). Nothing here is confirmed for Forever until a row has a
Forever observation. Fill in "Forever observed" (x, y, z or "same spot", "missing", "different mob") and "Date", then
set "Result" to match / mismatch. The viewer labels every spawn "Classic reference spawn" until its guid is marked
verified in public/data/i36/spawns.json.

How positions are observed in game is not settled yet (Twinmap's live position, or UnitPosition, which is unverified
inside instances).

| Encounter / pack | classic-db guid(s) | classic-db x, y, z | Area | Forever observed | Result | Date |
|---|---|---|---|---|---|---|
| Rhahk'Zor (boss) | 3600074 | -191.7, -453.2, 54.5 | mine | | unverified | |
| Miner Johnson (rare) | 3600096 | -153.1, -532.1, 49.7 | mine | | unverified | |
| Sneed's Shredder (boss) | 3600073 | -309.3, -508.9, 57.3 | mine | | unverified | |
| Gilnid (boss) | 3600095 | -178.0, -576.7, 19.3 | foundry | | unverified | |
| Mr. Smite (boss) | 3600076 | -22.8, -797.3, 20.4 | ship/cove | | unverified | |
| Captain Greenskin (boss) | 3600077 | -64.1, -832.9, 41.2 | ship/cove | | unverified | |
| Cookie (optional) | 3600075 | -69.3, -850.1, 16.9 | ship/cove | | unverified | |
| Edwin VanCleef (boss) | 3600059 | -87.4, -819.9, 39.3 | ship/cove | | unverified | |
| pack of 4: Rat, Defias Strip Miner, Defias Overseer, Defias Evoker | 3600114 3600121 3600200 3600201 | -94.7, -403.9, 57.6 | mine | | unverified | |
| pack of 3: Goblin Woodcarver | 3600061 3600062 3600066 | -284.7, -480.9, 49.3 | mine | | unverified | |
| pack of 3: Rat, Defias Evoker, Defias Overseer | 3600117 3600202 3600203 | -195.5, -476.9, 54.1 | mine | | unverified | |
| pack of 3: Defias Taskmaster, Defias Wizard | 3600204 3600205 3600206 | -230.6, -574.5, 51.2 | foundry | | unverified | |
| pack of 2: Goblin Engineer, Goblin Craftsman | 3600051 3600088 | -231.8, -558.1, 19.3 | foundry | | unverified | |
| pack of 2: Goblin Engineer, Goblin Craftsman | 3600054 3600091 | -234.8, -574.1, 19.3 | foundry | | unverified | |
| pack of 4: Rat, Defias Strip Miner | 3600119 3600141 3600142 3600143 | -111.4, -617.7, 13.4 | ship/cove | | unverified | |
| pack of 3: Defias Pirate or Defias Squallshaper | 3600149 3600150 3600151 | -90.0, -719.4, 8.6 | ship/cove | | unverified | |
| pack of 2: Defias Blackguard | 3600055 3600056 | -0.3, -783.8, 10.1 | ship/cove | | unverified | |

## Forever mismatches

None recorded yet: no Forever observations so far.

## Known route vs classic-db differences (from npm run report)

- Sneed's Shredder: route stop and classic-db spawn 24 yd apart, spawn 7.8 yd higher; shown apart, linked.
- Route line 0: points 0, 1, 39, 40, 41 have no walkable surface within climb reach; height interpolated, drawn as a gap.
- Route line 1: points 31 have no walkable surface within climb reach; height interpolated, drawn as a gap.
