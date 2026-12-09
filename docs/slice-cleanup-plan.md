# Slice cleanup plan: orphaned geometry and sliced terrain

Status: complete. Implemented on branch `slice-visuals` across Phases 1–5.

## Handoff

### Where things stand

- Branch `slice-visuals` was cut from `master` (`f4a7d3b`). The working tree also carries earlier uncommitted
  `master` work: `build/dump/adt.ts`, `build/router/{floors,floors.test,guide-router}.ts`, the new
  `build/router/bands.ts`, `src/scene.ts`, and `src/main.ts`. Commit or stash those on their own before any
  phase commits so the history stays readable.
- `npm test` passes 37/37. `npm run build` and the postbuild route style check pass.
- Dev-only viewer toggles in the controls panel are gated on `import.meta.env.DEV` and saved in `localStorage`:
  - **Force floors (dev)** (`devForceFloors`): synthetic Otsu floor bands for maps without `route.floors`, from
    `stackBands()` in `build/router/bands.ts`.
  - **Slice polish (dev)** (`devSlicePolish`): the prototype for terrain fix T3 (see below). It covers the
    `edgeQuad` slab rim, `!gl_FrontFacing` poché on ground, `SLICE_TOP` contour and AO at the top cut, and
    abyssal fog in `DIMMED`. All of it lives in `src/main.ts`.
  - **Fade strength (dev)**: this slider was already there.

### What started this

These are user-captured points from the "ZF" note. They are in Sunken Temple (`i109`), not Zul'Farrak:
`[16843.4, 17608.5, -79.7]`, `[16843.7, 17618.4, -79.4]`, `[16883.4, 17591.4, -79.3]`, `[16899.9, 17562.5, -78.7]`.

All four hit WMO `5742583`, which has alpha-cutout (`blend: 1`) vine cards. They use textures `128898` and
`128899` and hang from y −75.7 to −81.9, across the viewer's top cut (`ceil(route.top + 12) = -78`). They survive
because:

1. Their normals are almost vertical (`ny` from 0 to −0.24), so the `OPEN` ceiling discard (`n0.y < -0.25`)
   keeps them.
2. `build/floating.ts` finds connected pieces **before** slicing. The vines still join the shell above the cut,
   so they never count as floating. Pieces under `MIN_VERTS = 20` are skipped too.

### Ground rules

- No route computation in the viewer. Every orphan or island decision is baked offline into data files. The
  viewer only reads a mask and discards.
- Every visual change has a dev toggle so you can A/B it in place. A toggle that needs a mesh rebuild may
  reload the page.
- New masks stay **out** of the wall and gate tests unless a phase says otherwise, so the `WALL_BASELINE` and
  `GAP_BASELINE` values in `build/gate.test.ts` don't move.
- No browser automation. Verify with `npm test`, `npm run build`, `npm run report`, or `npx tsx` scripts. Visual
  sign-off is done by the user on the dev server.
- Delegate as `CLAUDE.md` says: Claude (`claude_task`, research mode) reviews each phase, for bugs only. Codex and
  Claude can code in parallel when their files don't overlap, for example bake script and shader.
- Privacy: no absolute paths or usernames in docs, code, or commit messages.

## The two ranked lists

| Rank | W: orphaned building geometry (WMO) | T: sliced terrain (ADT ground) |
| --- | --- | --- |
| 1 | Find connected pieces again **after** slicing | Slice only near the route ("spotlight slice") |
| 2 | Remove hanging `blend === 1` cutout geometry at the cut or over the route | Flood-fill each floor to find terrain islands |
| 3 | Remove pieces that hover with no floor under them | Shader polish (slab rim, poché, contour, fog), **prototyped** |
| 4 | Lower the `floating.ts` thresholds | Clamp terrain to a flat top at the cut |
| 5 | Texture denylist (`src/hidden.ts`) | Base plane or soft fade (expected to fail) |

## Why the phases run out of rank order

1. **Phase 1 is W5 + T3.** T3 is already built, and W5 fixes the reported Sunken Temple bug in minutes. Shipping
   these first sets up the toggle pattern and the before/after reference views. Every later phase gets judged
   against that baseline.
2. **Phase 2 is W1 + T2,** the two biggest structural fixes. They use the same new piece: an offline per-floor
   **orphan bitmask** that the shader reads. Building it once for both lists is cheaper than building it twice.
3. **Phase 3 is W3 + T1.** Both work from what is near the route (floor support under a piece, or distance from
   the route), and both reuse the Phase 2 mask plumbing.
4. **Phase 4 is W2 + T4.** Both are heuristics that can remove or reshape real geometry by mistake, such as cutout
   railings or terrain over caves. They wait until Phases 2 and 3 have shown how much is left to fix.
5. **Phase 5 is W4 + T5,** tuning and a time-boxed experiment. W4 is mostly covered by W1 once its `MIN_VERTS`
   drops. T5 is expected to fail, so it is run on purpose as a quick experiment with a decision gate, not a
   committed feature.

## Shared infrastructure (built in Phase 2)

**Orphan bitmask.** This is a per-vertex float attribute holding up to 24 bits:

- bit 0 is the default "All floors" view, cut at `topCut`.
- bit `1 + i` is floor `i` in the viewer's flattened `floors` order: its band, the area box, and `roof = hi + ROOF`.
- When a bit is set, that vertex's piece is hidden in that view.

Floor order has to match `src/main.ts`. Bake from the same `route.floors` the viewer uses. If the dev "Force
floors" bands are on, bake them through one shared helper (`bands.ts`), or the viewer drops the mask for synthetic
floors.

Files:

- Buildings: `public/data/i<map>/orphans.json` maps `{ [file]: { tris: number[], masks: number[] } }`, one mask
  per listed triangle. The viewer adds an `orphan` attribute in `building()` (`src/scene.ts`) when the toggle is on.
  Write this file separately from `floating.json` so the old behaviour stays one toggle away.
- Ground: `public/data/i<map>/ground-orphans.json` maps `{ "<col>/<row>": number[] }`, a sparse
  `[cellIndex, mask]` list per block. The viewer turns it into a per-vertex attribute when it builds ground in
  `loadDungeon()`.

Shader: one `ORPHAN` check in `OVER` or at the top of each `main()`:
`if (orphanOn > 0.5 && mod(floor(orphan / viewBit), 2.0) > 0.5) discard;`.
The viewer sets `viewBit = exp2(state.floor < 0 ? 0 : state.floor + 1)` in `draw()`. That is a table lookup, not
geometry work.

Bake step: a new `build/orphans.ts`, called from `build/extract.ts` right after `floating()` (line 65). Add an
`npm run orphans` (`MAP=...`) entry so a mask can be re-baked without a full extract.

---

## Phase 1: quick wins (W5 + T3)

**W5: texture denylist.**

- Add `128898` and `128899` (the Sunken Temple vines) to `HIDDEN_TEXTURES` in `src/hidden.ts`, with a comment
  like the BRD entries.
- Toggle: **Hide listed textures (dev)**. It reads a `localStorage` flag in `building()` and reloads on change,
  because triangles are dropped at load.
- Check: a `npx tsx` script that counts drawn triangles at the four points above before and after. The result
  should be 0 after.

**T3: shader polish (finish the prototype).**

- Tune the constants. Slab depth is now `1.8 * zoom * sin(tilt)` capped at 7 px. Fog sinks 5.5 yd in Hidden mode
  and falls off at `exp(-0.035·drop)` in Faded mode. The contour is about 2 px.
- Look closely at the slab rim's depth threshold (`> 8` ortho-depth units). Check it doesn't paint rims inside
  closed rooms on maps 36, 230, and 429.
- Make sure poché only affects ground. Building materials are double-sided shells where `!gl_FrontFacing` is
  common on purpose.
- Toggle: the existing **Slice polish (dev)**. You could split it into three sub-toggles (rim, poché, fog) if the
  review asks for it.
- Check: `npm run build` (edge cases in the route style check), and the user compares the toggle on maps 109, 209,
  309, and 230.

**Exit:** the vines are gone in `i109`, the polish is approved or tuned, and Claude's bug review is clean.

## Phase 2: structural pruning (W1 + T2)

**W1: find connected pieces after slicing.**

- In `build/orphans.ts`, reuse `floating.ts`'s union-find (factor it into a shared helper rather than copying it).
  For each view bit:
  1. Drop triangles that view's shader would cut: `y > topCut`, and inside the area box `y > roof`. Also drop
     ceilings, liquids, and hidden textures.
  2. Union what is left, merging vertices that share a position as `floating.ts` already does.
  3. Keep pieces that hold or touch a route, stop, or spawn point (using the `carried` set from `extract.ts`), or
     that are the biggest shell in the view.
  4. Mark everything else, with `MIN_VERTS` lowered to 4.
- Toggle: **Prune orphans (dev)**, which sets the `orphanOn` uniform with no reload.
- Tests in `build/orphans.test.ts`:
  - a synthetic arch whose top crosses the cut is split into two legs, both kept because route points sit under
    them;
  - a vine hanging from above the cut is marked;
  - a bridge carrying the route is never marked.
- Check: `npm run report`-style counts of marked triangles per map and floor. Watch for big jumps: no single
  component over about 5% of a building's triangles should be marked without a manual look.

**T2: flood-fill each floor to find terrain islands.**

- For each block and view bit, flood-fill the 129×129 cell grid. A cell survives when it isn't a hole, isn't
  already culled by `lowestFloors()`, isn't over the cut, and (for Hidden mode) isn't under `below`. Union across
  block edges.
- Mark islands that are under 64 cells **or** hold no route, stop, or spawn point.
- Toggle: the same **Prune orphans (dev)**, or a separate **Prune terrain islands (dev)** if the user wants to judge
  them apart.
- Tests: a synthetic two-hill grid where the cut leaves one hilltop island with no route on it, so it is marked,
  and one valley holding the route, so it is kept.
- Check: counts on the outdoor or mixed maps 209, 309, 2998, and 36.

**Exit:** both masks are baked for all 30 maps, gate baselines are unchanged, and the user approves the toggle on
maps 109, 230, 209, and 309.

## Phase 3: work from the route (W3 + T1)

**W3: remove pieces that hover with no floor under them.**

- Extend `orphans.ts`. For each piece from W1 that is not marked yet, cast down from its lowest vertices against
  the navmesh or `surfaces.at(u, v)` from `build/geometry.ts`. Mark it when the gap is more than 3 yd and it
  carries nothing. This catches cut-off beams and arch stubs that never touched the cut.
- Toggle: it shares the mask; add a `hover` bit group, or keep a separate `orphans-hover.json`, so **Prune hovering
  pieces (dev)** works on its own.
- Test: a beam floating 5 yd over the floor is marked, and a table standing on the floor is kept.

**T1: slice only near the route ("spotlight slice").**

- Offline, bake a coarse 2D distance field (8 yd cells) from the active floor's route segments: one small
  `Float32` texture per floor, or one shared texture with a channel per floor.
- In the shader, raise the terrain roof with distance:
  `roofEff = roof + max(0.0, dist - R) * k`, with `R` about 30 yd and `k` about 0.5. Distant hills stay whole, and
  only overhangs near the route are cut.
- Apply it to ground only (and maybe to outdoor `kind !== 2` buildings). Interior WMO cuts stay exactly as they are.
- Toggle: **Spotlight slice (dev)**, a uniform with no reload.
- Risk: a raised roof can bring back terrain that covers a lower route seen from a tilted camera. Check that x-ray
  probes still flag route under terrain as `-under` or `-behind`.

**Exit:** the user approves maps 209, 309, and 2998. With spotlight on, T2's terrain-island count should drop,
because fewer islands get created in the first place.

## Phase 4: riskier heuristics (W2 + T4)

**W2: remove hanging `blend === 1` cutout geometry.**

- In `orphans.ts`, mark `blend === 1` pieces that are still kept and that (a) cross the cut plane or (b) sit more
  than 3 yd over the route. Use the same `carried` rule as W1.
- Toggle: its own bit group, **Prune hanging cutouts (dev)**.
- Risk: cutout railings, grates, and fences next to the route. Keep pieces whose lowest point is within 1 yd of a
  walkable surface.

**T4: clamp terrain to a flat top at the cut.**

- In the ground vertex shader, when `polish/plateau` is on: `y' = min(y, roofEff)`. Pass a flag `clamped` and shade
  the clamped part as a flat dark contour cap that matches T3's poché.
- Leave cells marked as tunnel roof by `lowestFloors()` unclamped. They are already culled, so the ground doesn't
  roof over caves. Add a footprint test against WMO bounds for extra safety.
- Toggle: **Plateau caps (dev)**, a uniform with no reload.
- Risk: a clamped cap hides a lower route. The x-ray probes catch this, so watch for new dashed `-under` runs.

**Exit:** no new false removals on maps 36, 230, 429, 109, 209, and 309. If either heuristic causes more harm than
good, leave it off by default and keep the toggle.

## Phase 5: tuning and an experiment (W4 + T5)

**W4: tune the thresholds.**

- Sweep `MIN_VERTS` (4, 8, 20) and `CLEAR` (3, 6) over all 30 maps. Report marked triangles per map, and compare
  the old `floating.json` against the new `orphans.json`.
- Decide whether `floating.json` can be retired in favour of the per-view mask, which would make the old
  `floating.ts` pass redundant.
- If `floating.json` is retired or changed, update the wall-test input and confirm `WALL_BASELINE` and
  `GAP_BASELINE` in `build/gate.test.ts` don't rise. If they fall, update the baseline here and in `AGENTS.md`.

**T5: base plane or soft fade (time-boxed experiment, about 1 hour).**

- Try one opaque variant only: a dark plane at `below - 6` in Hidden mode, or a Bayer-dithered `discard` fade (no
  alpha blending), behind **Base plane (dev)**.
- Decision gate: keep it only if it improves Hidden mode on maps 209 and 309 **and** doesn't break Faded mode, the
  x-ray probes, or the `edgeQuad` outlines. Otherwise delete the code and note the result here.

**Exit:** final defaults are chosen, the dev toggles you want to keep stay dev-only, the rest are removed, and this
doc is updated with the results.

---

## Checks for every phase

1. `npm test` passes, with `gate.test.ts` baselines unchanged.
2. `npm run build` passes: typecheck, bundle, route style check, and no routing code in the bundle.
3. `MAP=all npm run extract` (or `npm run orphans`) re-bakes cleanly. Re-run `npm run routes` only if route data
   changed.
4. Claude (`claude_task`, research mode) does a bug-only review of the diff.
5. The user signs off on the dev server (`npm run dev`) by flipping each new toggle on the listed maps.
6. Commit each phase on its own on `slice-visuals`. The message lists any gate number that rose, with the reason.

## Results (Phases 1–5)

- **Phase 1 (W5 + T3, `6dccc25`):** Added Sunken Temple vine textures (`128898`, `128899`) to `HIDDEN_TEXTURES` behind **Hide listed textures (dev)**, verified 0 remaining vine triangles at all four captured points, confirmed `!gl_FrontFacing` poché is ground-only, and hoisted `fwidth(w.y)` in `DIMMED` out of divergent control flow.
- **Phase 2 (W1 + T2, `de6613a`):** Added shared `build/union-find.ts` and offline `build/orphans.ts` (`npm run orphans`) baking 24-bit per-view masks into `orphans.json` and `ground-orphans.json` across all 30 maps, with GLSL1 vertex cloning on mask conflict and live **Prune orphans (dev)** toggle.
- **Phase 3 (W3 + T1, `a0b84bc`):** Added `orphans-hover.json` (hovering building pieces > 3 yd over walkable floors via `surfaces.at(u, v)`) and deflated 8-yd per-view 2D route distance field `spotlight.bin` (`DataArrayTexture` with `unpackAlignment = 1`), cutting T2 ground islands by 98.6% on Zul'Farrak (57,351 → 827) and 99.9% on Zul'Gurub (197,047 → 125).
- **Phase 4 (W2 + T4, `b1e4129`):** Added `orphans-cutout.json` for hanging `blend === 1` cutouts with 1-yd walkable-floor railing protection (0 false removals on maps 36, 109, 209, 230, 309, 429) and `GROUND_VERTEX` terrain plateau caps with WMO footprint `noClamp` protection.
- **Phase 5 (W4 + T5):**
  - **W4 sweep (30 maps):** `floating.ts` at `MIN_VERTS=20, CLEAR=6` marks 87,187 tris vs 95,548 at `MIN_VERTS=4, CLEAR=3`. W1 (`orphans.json` bit 0) covers 96.3% (84,944 / 88,252) of `floating.json`, leaving 3,520 tris below `topCut` (including 630 in Deadmines and 68 in Dire Maul). Decision: **keep `floating.json`** at `MIN_VERTS=20, CLEAR=6` so `build/walls.ts` and `build/gate.test.ts` remain decoupled from per-view masks and at 0 crossings.
  - **T5 experiment:** Tested an opaque dark navy plane (`0x11111b`) at `below - 6` in Hidden mode behind **Base plane (dev)**. Decision gate: **deleted** the base plane code.
  - **Final defaults:** **ON** for Slice polish, Prune orphans, Prune hovering pieces, Spotlight slice, Prune hanging cutouts, and Plateau caps; **OFF** for Hide listed textures (kept as a dev-only toggle). All `gate.test.ts` baselines unchanged (`0` breaks, `0` gaps, `0` wall crossings across maps 36, 230, 429; 48/48 tests passing).

## Open questions

- Should the orphan masks also apply in the debug viewer (`src/debug.ts`), or only the main viewer?
- In the default "All floors" view, should W1 run against `topCut` only, or also against each floor's roof? The
  second hides more but can drop pieces you can see from above.
- Synthetic "Force floors" bands: bake masks for them too (dev-only data), or only for real `route.floors`?
- Once the per-view masks land, should `floating.json` be retired completely (Phase 5)?
