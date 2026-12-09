# dungeon-map procedures

From docs/postmortem.md (suggested changes 1 and 3).

##  The Lord's Gospel

Data sources
- Geometry: locally dumped WoW game files under `public/data/` (and optional raw WMO/OBJ collision under `.cache/dumps/i<map>/`). Build-time only, not redistributed. Zero Twinmap dependency.
- Route guides: rough 2D/3D visual guides in `data/guides/i<map>.json` (derived from Forever Dungeon Routes, MIT, Checkov23).
- Blackrock Depths key runs follow the quest and room order in the [Detention Block guide](https://www.wowhead.com/classic/guide/classic-wow-blackrock-depths-detention-block-dungeon-strategy-wow-classic), stored declaratively as variants and patches in `data/guides/i230.json`.
- Spawns: CMaNGOS classic-db, commit 04bc476 (GPL-3.0; contains Blizzard material). These WoW 1.12 records supply
  the reference markers. Record direct Forever observations in `docs/spawn-verification.md`.


## Commands

- `MAP=36|230|429|all npm run routes` - offline Recast navmesh + guide-biased router -> precomputed v2 `public/data/i<map>/route.json` (uses `.cache/navmesh/` cache)
- `MAP=36|230|429|all npm run extract` - rebuild spawns, objects, routes, floating exclusions, and asset report from local dumped assets (no Twinmap)
- `MAP=36|230|429 npm run report` - import and overlay diagnostics
- `npm test` - unit + gate tests across all exported maps (no Twinmap required)
- `npm run build` - typecheck, bundle, route style check, and zero-routing-code-in-bundle verification
- `npx tsx <scratch>.mts` - one-off checks; import build modules by absolute path

## Pipeline

geometry.ts (meshes, ground, collision.bin, bridge patches) -> router/navmesh.ts (offline tiled Recast navmesh) -> router/guide-router.ts (guide-biased 3D A*) -> router/smooth.ts (inset-portal funnel + 3D Z sampling) -> router/prebake.ts (cover, crossing/lava/bridge/stair flags, stop bindings -> route.json v2) -> floating.ts (overhead pieces) -> objects.ts (levers, doors) -> src/main.ts & src/scene.ts (zero live route calculation) + src/author.ts (dev/?author=1 guide helper)

## Gotchas

- After an extract or route rebuild, reload the dev server (`npm run dev`). For your own checks use `npx vite --port 5181 --strictPort --bypass-lock`
- Stop it with `pkill -f "[v]ite --port 5181"`: an unbracketed pattern also matches your own shell and kills it (exit 144)
- No browser checks: automated browsing gets the user blocked by Google. Verify with `npm test`, `npm run build`, `npm run report` or a `npx tsx` script
- Route edits live in `data/guides/i<map>.json` (declarative points, stops, and bridge/jump/avoid patches — never raw vertex indices). Use `Alt+Click` or `?author=1` in the viewer to capture exact 3D `[u, v, h]` coordinates.
- classic-db `dbscripts_on_go_*`: the target spawn guid is in `datalong` (`buddy_entry` is 0)

## Delegation & Review Workflow

- **Bug-squashing reviews (Claude):** Use `claude_task` (`mode: "research"`) for code reviews focused strictly on correctness bugs, math/geometry/binary-format edge cases, memory leaks, and regressions. Ignore style nitpicks. Keep each review scoped to 2–3 files (`effort: "low"` or `"medium"`) so it finishes cleanly.
- **Parallel lower-level coding (Codex + Claude):** When work splits cleanly into independent modules on **disjoint files** (e.g., separate parsers, tests, or UI helpers), delegate lower-level implementation tasks in parallel across `codex_task` and `claude_task` with crisp file-level interfaces and acceptance criteria. Keep each task focused (1–2 files) to avoid timeouts.
- **Judgment call:** Handle small glue edits, tight interactive debugging loops, and cross-cutting coordination directly when delegation would add unnecessary overhead or risk write collisions.

## 1. A route break, cliff climb or hole: check game objects first

Use the `route-break` skill (`.claude/skills/route-break/SKILL.md`) before patching any of them. Never fix a guessed
spot, and ask the user how it is done in game before bridging a hole the floor model cannot connect.

## 3. Every route change: breaks, gaps, and wall crossings must not go up

Enforced automatically by `build/gate.test.ts` (`WALL_BASELINE` and `GAP_BASELINE`) across maps 36, 230, and 429:

Baseline (2026-12-08, offline Recast router):
- Deadmines (36): 0 breaks, 0 gaps, 0 wall crossings
- BRD (230): 0 breaks, 0 gaps, 0 wall crossings
- Dire Maul (429): 0 breaks, 0 gaps, 0 wall crossings

A rise needs a stated reason in the commit message. A fall updates the baseline in `build/gate.test.ts` and here.
