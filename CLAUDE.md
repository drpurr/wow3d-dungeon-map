# dungeon-map procedures

From docs/postmortem.md (suggested changes 1 and 3).

##  The Lord's Gospel

Data sources
- Geometry: your own game files, via Twinmap (GPL-3.0). Build-time only, not redistributed.
- Route overlay: visual guides imported from Forever Dungeon Routes (MIT, Checkov23) via Twinmap
  `shared/dungeon-routes.ts`.
- Blackrock Depths key runs follow the quest and room order in the [Detention Block guide](https://www.wowhead.com/classic/guide/classic-wow-blackrock-depths-detention-block-dungeon-strategy-wow-classic). Their connectors were traced against the exported floor mesh, using the Classic database location for the shrine.
- Spawns: CMaNGOS classic-db, commit 04bc476 (GPL-3.0; contains Blizzard material). These WoW 1.12 records supply
  the reference markers. Record direct Forever observations in `docs/spawn-verification.md`.


## Commands

- `MAP=230|36 TWINMAP=.cache/twinmap npm run extract` - export a map into public/data, then `npm run report` for import and overlay diagnostics
- `TWINMAP=.cache/twinmap npm test` - also needed by any script importing build/floors or build/route (dirty-checkout error otherwise)
- `npm run build` - typecheck and bundle; `graphify update .` after code changes
- `npx tsx <scratch>.mts` - one-off checks; import build modules by absolute path
- Work on `testing`

## Pipeline

floors.ts (heights) -> route.ts (walk, hand fixes for BRD, GATE) -> repath.ts (around walls) -> walls.ts (wall test) -> floating.ts (pieces left out) -> objects.ts (levers, doors) -> src/main.ts (route styles, markers), src/scene.ts (meshes)

## Gotchas

- After an extract, the running `npm run dev` (5174) serves broken data: the user must restart it. For your own checks use `npx vite --port 5181 --strictPort --bypass-lock`
- Stop it with `pkill -f "[v]ite --port 5181"`: an unbracketed pattern also matches your own shell and kills it (exit 144)
- No browser checks: automated browsing gets the user blocked by Google. Verify with `npm test`, `npm run build`, `npm run report` or a `npx tsx` script
- Route edits in `walkRoute` use Twinmap's raw point numbers (`routesOf(map)[0]`), not route.json's (re-pathing adds points)
- classic-db `dbscripts_on_go_*`: the target spawn guid is in `datalong` (`buddy_entry` is 0)

## 1. A route break, cliff climb or hole: check game objects first

Use the `route-break` skill (`.claude/skills/route-break/SKILL.md`) before patching any of them. Never fix a guessed
spot, and ask the user how it is done in game before bridging a hole the floor model cannot connect.

## 3. Every route change: breaks and gaps must not go up

`gate.test.ts` only counts wall crossings. Until breaks and gaps have their own test, compare them by hand after
`npm run extract` for every map:

```sh
for m in 230 36 429; do node -e "const r=require('./public/data/i$m/route.json');let b=0,g=0;for(const l of r.lines){b+=(l.breaks||[]).length;g+=l.gaps.length}console.log($m,'breaks',b,'gaps',g)"; done
```

Baseline (2026-12-07): BRD 5 breaks, 0 gaps. Deadmines 2 breaks, 3 gaps. Dire Maul 22 breaks, 10 gaps (target 0 / 0).

A rise needs a stated reason in the commit message. A fall updates the baseline here.
