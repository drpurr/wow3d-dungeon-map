---
name: route-break
description: Use before patching a route break, cliff climb or hole in the floor model (dungeon-map). Game objects (doors, levers, gates, bridges) are not in the export; check them first.
---

# A route break, cliff climb or hole: check game objects first

Doors, levers, gates and bridges are game objects. They are not in the export, so where one changes the level,
the floor model has a hole (BRD's Giant Doors, closed by the Shadowforge Lock).

Automated: `npm run extract` writes `i<map>/objects.json` (build/objects.ts: everything a classic-db script uses to
open or close a door, and those doors), the viewer marks each with a hover note, and `npm run report` lists every
route break within 80 yd of such a door or of the thing used. Not covered: doors the server opens in its own code
(most boss doors have no script rows), and the shape of a door, so a bridge is still a hand-made strip.

Before patching the route or geometry around a break:

1. If the report came with a screenshot mark, turn the mark into map coordinates first: fit the visible stops'
   `u, v` (route.json `stops`) to their screen positions and convert the mark. Never fix a guessed spot.
2. Read the report's door list for the break. A door that is closed and starts open (`startOpen`) may become floor,
   and helper objects named Collision opened by the same script give its height (BRD's BigDoorDummyCollision02 at
   -45.7). If nothing is listed, search all game objects within 40 yd as before (`gameobject` joined to
   `gameobject_template`; `readTables` in `build/sqldump.ts`, `toMap` in `build/spawns.ts`).
3. If the floor model cannot connect the two sides even with walls ignored, check how vmangos handles the place
   first (`.cache/vmangos`, a sparse clone of github.com/vmangos/core: the dungeon's instance script and its door
   entries). Ask the user how it is done in game only if vmangos does not settle it.
4. A walkable door goes into the floor model as a strip (`GATE` / `withGate` in `build/route.ts`). Add a hover note
   for the thing used to `USE_NOTES` in `src/main.ts` if the automatic one ("Interact: closes ...") is not enough.
