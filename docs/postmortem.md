# Postmortem: route map viewer, BRD and Deadmines (2026-12-06 to 2026-12-07)

## Summary

The viewer draws a route overlay over the 3D dungeon model as a visual guide. It runs from an export (`npm run extract`) that
joins three sources:

- **Twinmap:** the dungeon buildings and terrain, plus the route itself.
- **The CMaNGOS Classic DB:** spawns and game objects. 
- **A floor model (`build/floors.ts`):** gives every route point a height.

In BRD (map 230) and Deadmines (map 36), the route is now:
- **On the floors:** it walks the floors instead of cutting through walls and cliffs.
- **Clear to see:** you can see it under bridges and gates.
- **Styled by position:** it is dashed where it passes under itself or behind a wall.

Most of the work went into making up for two gaps in the input data:

1. **The route is a 2D drawing.** Twinmap's route is points on a flat map. Its straight segments (up to 158 yd in BRD)
   cut corners through rooms, and it has no heights.
2. **The export holds only the static world.** It has the buildings, terrain and doodads, but no game objects:
   doors, levers, gates. Where the game changes the level (BRD's Giant Doors become a bridge), the export has a hole.

One root cause repeats through the incidents below. **The route, the floor model and the visible scene came from
different sources, and nothing checked that they agreed.** Each mismatch showed up as a visual bug that the user
found by eye.

## How it was built

| Step | Where | What it does |
|---|---|---|
| Floors | `build/floors.ts` | Every walkable height at a point, from building floors and the ground |
| Heights | `build/route.ts` `walkLine` | Walks each line every 2 yd, keeping the floor within the climb limit (1.5 yd + 1 yd per yd). Points with no floor are marked as gaps. A segment with too little floor under it is marked as a break |
| Hand fixes | `build/route.ts` `heightRoute` | BRD only: the Lyceum crossing, and the Shadowforge Lock to Giant Doors to Angerforge detour |
| Re-path | `build/repath.ts` | Searches a 2 yd grid for a new way around a segment that hits a wall or has no floor under it. The search refuses steps through walls. The found path is then cut back to the fewest straight pieces |
| Walls | `build/walls.ts` | Steep triangles of the buildings, tested at chest height (1.5 yd). Floating pieces and hidden textures are skipped |
| Floating pieces | `build/floating.ts` | Building pieces joined to nothing else that hang 6 yd or more over the route, with nothing standing on them. They are left out of the view and the wall test |
| View | `src/scene.ts`, `src/main.ts` | three.js scene, plus the route drawn on a 2D canvas. Lines are split into 2 yd pieces, and each piece is styled solid, under, behind or gap |
| Checks | `build/gate.test.ts`, `npm run report` | The number of route segments through walls may not go up (`WALL_BASELINE`). The report lists the removed pieces and other export counts |

## Timeline

| Commit | Change | Triggered by |
|---|---|---|
| `ec89bff` to `4b93cb3` | Viewer, filters, under-floor dashing, x-ray, wall-crossing gate | Initial build |
| `2961eb8` | Fill gap heights from a floor walk | Route segments with unknown heights |
| `6327e92` | Re-path segments through walls | User: route goes through walls |
| `d456ba1`, `7947c93` | Drop banners, poles, hooks, chains, canisters, crates, and clutter under 2.5 yd | User: "these flags ... need to go" |
| `df0dceb` | Leave out floating pieces (prison ring, Magmus hall beams) | User: floating ring and overpass |
| `8d75154`, `2ffe1a1` | 2 yd route pieces; dash the earlier pass where the route crosses itself | User: no dash or fade at a crossing and under the gate |
| `20659e0` | Re-path gap stretches, searching wider | User: route through the wall below Loregrain |
| uncommitted | Giant Doors bridge, lock marker | User: route climbs the cliff to Angerforge |

## Incidents and root causes

### 1. The route walked through walls

- **Symptom:** solid route lines crossing walls. BRD had 20 crossings, Deadmines 8.
- **Root cause:** Twinmap's segments are drawn straight on a 2D map. Heights only placed each point on a floor. They
  never changed where the line goes.
- **Fix:** `repath.ts` searches the floor grid for a way around, refusing steps through walls. BRD went from 20 to
  2 crossings and Deadmines from 8 to 4. The export takes about 2 s more.
- **Why it got this far:** the wall-crossing count was only added in `4b93cb3`. Before that, nothing measured how
  well the route fit the level.

### 2. Banners and clutter hid the route

- **Symptom:** flags, poles, hooks and crates covered the route.
- **Root cause:** I assumed the banners were props, so they would follow the Props toggle. They are textures inside
  the building mesh. The texture IDs could not be looked up (the wow MCP index was not built), so I named them by
  decoding the textures to images.
- **Fix:** `src/hidden.ts` lists the hidden texture IDs. They are skipped in the view and the wall test. Props
  under 2.5 yd are dropped: 1,699 of 2,210 in BRD, 515 of 789 in Deadmines.
- **Lesson:** check which layer an object lives in (prop, building, texture) before choosing where to filter it.

### 3. A floating ring and overhead beams

- **Symptom:** a stone ring over the prison, and beams across the Magmus hall, hid the route.
- **Root cause:** they are parts of the building mesh that are joined to nothing else. No prop rule could reach them.
- **Fix:** `floating.ts` groups the mesh into connected pieces (union-find, with vertices merged across texture
  seams). It drops a piece that clears the route by 6 yd and has nothing standing on it. 44 pieces went in BRD and
  34 in Deadmines, and the Ring of Law stands stayed.
- **Known limit:** an overpass joined to the walls by even one vertex is not found. A ceiling cut along the route
  was proposed and not built.

### 4. Crossings and gates did not get the dashed style

- **Symptom:** where the route passes under itself or under BRD's gate, it was drawn solid.
- **Root cause:** the style was chosen once per segment from its end points. A 30–150 yd segment passing under a
  gate has both ends in the open.
- **Fix:** route lines are split into 2 yd pieces in the viewer, which took BRD from 586 to about 5,133 points. Each
  piece is styled on its own, and a same-level crossing dashes its earlier pass.
- **Lesson:** style per segment end is too coarse when segments are long. Fix the sample spacing before adding
  more style rules.

### 5. The wall below Pyromancer Loregrain

- **Symptom:** the route went down the stairs and straight through a wall.
- **Root cause:** those points were gaps (no height known). Re-pathing skipped gaps, and only checked segments
  where both ends had a height. A walkable ramp existed but was never searched.
- **Fix:** gap stretches are re-pathed too, with a wider search (50 yd), and only if the walk is at most 6 times
  the straight distance. BRD now has no gaps.
- **Lesson:** a fix that applies only to "known" data leaves the unknown cases, which are where the bugs are.

### 6. The cliff climb to General Angerforge (the main incident)

- **Symptom:** the route dropped to the lower road, then climbed a 14 yd cliff to Angerforge, drawn as a
  dotted line through rock.
- **Root cause, data:** in game, the Shadowforge Lock closes the **Giant Doors** (a game object at (17173, 16344)),
  and the closed doors bridge a 30 yd drop between two ledges at -46. Game objects are not in the export, so the
  floor model had a hole there and could not connect the two sides. Twinmap's line climbed the cliff instead.
- **Root cause, process:** my first fix guessed the wrong gap. The geometry showed a void at -60 between the lock's
  ledge and Angerforge's terrace, and I bridged that. I did not first locate the spot the user had marked, so the
  fix went in the wrong place and the user saw no change.
- **What found the real spot:** fitting the map coordinates of the stops visible in the screenshot to their
  screen positions (least squares, under 1 yd error) mapped the user's red mark to (17175, 16338). The Classic DB
  had the Giant Doors there.
- **Fix:** the route goes lock → east ledge → over the doors → west ledge → Angerforge. A 5 yd wide strip at -46.2
  is added to the floor model where the doors are. A hoverable marker on the lock says to use it.
- **Lessons:**
  - Ask "can you get there in game, and how?" earlier. The user knew the answer, and the data could not show it.
  - When the user marks a spot on a screenshot, map it to coordinates before writing a fix.

### 7. Tooling friction (repeated, low impact)

- **The dev server after an export:** the server on 5174 loaded broken data ("Failed to fetch") after every
  extract. Each check needed a second server on another port (`--bypass-lock`) and a restart message to the user.
- **Shell commands killed:** `pkill -f "vite --port 5181"` matched its own shell and killed it (exit 144) twice.
- **Browser screenshots:** some timed out after 60 s on the large canvas. The page's text had to be read through JS
  instead.
- **The Twinmap pin:** every script that loads the floors needs `TWINMAP=.cache/twinmap`, or it stops with a
  dirty-checkout error.

## What went well

- **Measurable checks:** the wall-crossing baseline caught that the first gate fix added a crossing, and confirmed
  that the second removed it.
- **Fixes in shared code:** hidden textures and floating pieces are skipped in the same place for the view and the
  wall test, so the two cannot drift apart.
- **Read-only scripts first:** each fix was preceded by a measurement (crossing counts, prop counts, piece lists,
  floor samples), so no change was a blind guess.
- **The Classic DB:** it was already a dependency for spawns, and it turned out to also hold the answer to the
  doors.

## Suggested changes (not implemented)

Ranked by how many of the issues above each would have prevented.

1. **Export game objects as their own layer.** Read `gameobject` and `gameobject_template` from the Classic DB
   (`build/spawns.ts` already loads the dump).
   - Write doors, levers and buttons to `i<map>/objects.json`.
   - The viewer can mark interactables, which turns `MARKS` in `src/main.ts` into data.
   - The report can flag any route break within 30 yd of a door object, which would have pointed to the Giant
     Doors on the first try.
2. **Make hand fixes to the route find their points by coordinates, and test that they still match.** The Lyceum
   and Giant Doors fixes cut Twinmap's line by point number (`slice(44 * 2)`). A Twinmap update that adds one
   point would quietly cut the wrong stretch. Match the end points within 2 yd instead, and fail the export when
   they are not found.
3. **Hold breaks and gaps to a baseline too.** `gate.test.ts` only counts wall crossings. A count of breaks on the
   main lines would have flagged the Angerforge climb as soon as it was drawn.
4. **Show coordinates on click in the viewer.** Clicking would copy `u, v, h` (and the nearest route line and
   point). A user report then carries exact coordinates, and nobody has to fit a screenshot.
5. **Make the dev server survive an extract.** Write the export to a temporary folder and swap it in at the end,
   or have Vite fully reload when `public/data` changes. This removes the restart after every export.
6. **Small hygiene fixes:**
   - Stop the temporary server by its PID instead of `pkill -f`.
   - Put `TWINMAP=.cache/twinmap` in a `.env` so scripts and tests pick it up.
   - Record each texture ID in `src/hidden.ts` with the name it was identified by (some already are).

## Open items

- The Giant Doors bridge and the lock marker are not committed yet.
- `TODO.md`: persistent settings.
- Ceiling cut for overpasses joined to walls (incident 3), only if one shows up.
