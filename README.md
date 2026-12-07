# dungeon-map

A top-down 3D route viewer for The Deadmines (map 36) and Blackrock Depths (map 230) in WoW: Forever.
The viewer shows the dungeon geometry, encounter stops, and Classic reference spawns. Runs on localhost only.

The data is extracted once from your own game install into static files under `public/data/`, then served by Vite.
The page never reads the game.

Status: milestone 1 gate passed (export, route heights, spawn provenance). The viewer (`index.html`, `src/main.ts`) is
built from the Claude Design mockup and draws the buildings, props and ground with the game textures, and the water
(the cove's levels and the mine building's own pool). Ground standing more than 6 yd over a dungeon floor at the same
spot is left out (the rock over the tunnel into the cove). `debug.html` stays as a bare check page.

Use the dungeon selector or open `/?map=230` for Blackrock Depths. Both dungeons can be exported into the same
local data directory. Blackrock Depths includes a full clear, two legs for the Shadowforge Key, a follow-on leg to
Bael'Gar after the turn-in, and a Prison Cell Key route to High Interrogator Gerstahn. Encounter and spawn markers stay
on the map when changing routes. Use Elevation to isolate the upper overlays or cut away the upper geometry.
Arrows show the direction of travel. The Lyceum uses a north-side detour and a local cutaway to expose the playable floor.

Numbered mob badges show how many spawns share a CMaNGOS aggro link or formation. Hover or tap for the composition.
Mobs fade in as you zoom (elites from 1.5 px a yard, normal trash from 2.5), and while they fade in, nearby
packs fold into one badge. Normal trash starts hidden: tick Normal trash to show it. Elite trash and
Spawn points have their own boxes, and Simplify hides all three plus the side ways. Hovering anything fades the rest;
clicking a stop highlights the leg from the stop before it (or the entrance) and dims the dungeon outside it. Esc or a
click on empty map clears it.
A path drawn dashed and faint runs under an upper floor; it turns solid when Elevation cuts that floor away.
Hovering a stop keeps its own level of the route bright and shows the lines to its reference spawns.
Props hides the doodads (chains, banners, cages, crates).
Platform edges, wall tops and silhouettes get a dark outline (from the depth buffer); `?edges=0` turns it off.
Route stretches, stops and mobs hidden behind walls from the current view draw faint (x-ray, from the depth buffer).
Walls off drops the buildings' steep faces, leaving outlined floors. `npm run report` lists route segments that
cross a wall at chest height; the gate test fails if solid crossings rise above today's count.
The extract re-paths route segments that cross a wall or leave the floor: a grid walk over the floors that
refuses steps through walls (`build/repath.ts`), so the drawn route can bend away from Twinmap's straight lines.
Spawns without a recorded group appear as individual markers. Amber route dots indicate a sampled lava crossing,
and gray route dots indicate missing or unconfirmed floor support.

Viewer URL parameter: `?at=<u>,<v>,<zoom>[,<tilt>]` opens on a point in map yards, zoom in pixels a yard, tilt in
degrees, e.g. `/?at=17725,17175,6`. For screenshots; Reset view goes back to the whole dungeon.

Viewer controls: drag pans, the wheel zooms at the cursor, right-drag (or shift-drag) tilts and turns. The Floor
dropdown is provisional: areas come from map position (same split as `build/report.ts`), not real floor layers.

## Setup

1. `npm ci`
2. A clean Twinmap checkout at the pinned commit (`build/twinmap.pin`):
   ```sh
   git clone --no-checkout ../twinmap-forever .cache/twinmap
   git -C .cache/twinmap checkout "$(cat build/twinmap.pin)"
   ```
3. Every command below needs `TWINMAP=.cache/twinmap` (or `export TWINMAP=.cache/twinmap` once per shell).

## Commands

| Command | What it does | Time |
|---|---|---|
| `npm run extract` | Game files + classic-db -> `public/data/` (geometry, ground, route with heights, spawns). Fails on any missing asset. | ~5 s (first run also downloads the 13 MB classic-db dump) |
| `npm run report` | Integration report: spawn joins, encounter coverage, spawns off the mesh, route gaps. Writes `docs/spawn-verification.md` if absent. | ~3 s |
| `npm test` | Parser tests and the gate tests on the real export (needs `npm run extract` first). | ~1 s |
| `npm run dev` | Vite on localhost. Open `/` for the viewer, `/debug.html` for the check page. Restart it after an extract (Vite does not notice `public/data` being replaced). | |
| `npm run build` | Type-check and build to `dist/`. | |

### Options (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `TWINMAP` | `../twinmap-forever` | Twinmap checkout to load the build code from. Must be clean and at the pinned commit. |
| `WOW_DIR` | `./World of Warcraft` | Game folder (the one with `.build.info`). |
| `MAP` | `36` | Map id. Use `230` for Blackrock Depths. |

### Examples

```sh
TWINMAP=.cache/twinmap npm run extract
MAP=230 TWINMAP=.cache/twinmap npm run extract
TWINMAP=.cache/twinmap npm test
TWINMAP=.cache/twinmap npm run report
MAP=230 TWINMAP=.cache/twinmap npm run report
npm run dev   # then http://localhost:5173/ (viewer) or /debug.html
```

### debug.html parameters

`debug.html?zoom=1.8&cx=17700&cz=17200` and so on:

| Param | Default | Meaning |
|---|---|---|
| `map` | 36 | Dungeon map ID. |
| `zoom` | 1 | Scale over the whole dungeon. |
| `cx`, `cz` | dungeon centre | Point looked at, in map yards (u, v). |
| `tilt`, `turn` | 0 | Degrees from straight down, and round the vertical. |
| `cut` | route top + 12 | Shell line: everything above it is hidden. |
| `ground`, `props`, `route`, `open` | 1 | 0 hides the ground / props / route, or draws down-facing surfaces. |
| `spawns` | 0 | 1 draws classic-db spawns as cyan dots. |
| `xray` | 0 | 1 draws the route through the geometry. |

Colours run blue (low) to red (high). Route: white main line, pink side ways, orange interpolated gaps, red stops.

Headless screenshot (as used for the gate checks):

```sh
google-chrome-stable --headless=new --use-angle=swiftshader --enable-unsafe-swiftshader --hide-scrollbars \
  --window-size=1400,1000 --virtual-time-budget=60000 --screenshot=top.png \
  "http://localhost:5173/debug.html?zoom=1.8&cx=17700&cz=17200&spawns=1"
```

## Output (`public/data/`)

Twinmap's own layout and formats (see Twinmap `shared/buildings.ts`, `shared/props.ts`):

```
buildings/<file>.bin      dungeon building meshes (deflated); buildings/tex/ textures; buildings/m2/ prop models
i36/export-report.json    game build, Twinmap pin, failed/absent reads, every file, spawn stats, route gaps
i36/buildings.json        where the buildings stand
i36/props.json, props/    prop copies by block
i36/heights/, levels/, ground/, ground.json   the ground
i36/route.json            route: lines (main / side, u v pairs, a height per point, gap indices), stops, top
i36/spawns.json           classic-db spawns (see below)
i36/objects.json          classic-db objects to use: levers, locks, and the doors each opens or closes (build/objects.ts)
i36/floating.json         building pieces floating over the route, left out (build/floating.ts)
i230/                     same per-dungeon layout for Blackrock Depths, with no outdoor ground blocks
```

`spawns.json` entries: `guid` (spawn identity), `entry` (creature), `name` (`A or B` for random-entry spawns),
`minLevel`, `maxLevel`, `rank`, world `x y z`, map `u v`, `movement` (0 still, 1 wanders `wander` yards, 2 patrol),
`choices`, `pool`, `events`, `group`, `pack`, `hidden`, `unresolved`, `source`, `verified`.

## Coordinates

- Game world: x north, y west, z up (yards).
- Map yards (Twinmap's): `u = 17066.667 - y` (east), `v = 17066.667 - x` (south), height = z. 17066.667 = 32 blocks of 533.333 yards.
- three.js: `x = u`, `y = height`, `z = v`. North is -z (up on screen in the top-down view).
- Building and prop placements in Twinmap's output are already in these axes; a building turns round y by its `turn`.

Checked by `build/gate.test.ts`: 8 classic-db boss spawns land within 0.1 yd of a mesh surface, the swapped transform
does not, and `npm run report` finds all 207 Deadmines spawns within 3 yd of a surface.

## How the export is kept honest

- Twinmap's makers swallow read errors; `extract` logs every failed or absent read and checks every referenced file exists.
- On a fresh folder Twinmap's `makeBuildings` deletes `buildings/` (prop models included) when it has no `format.json`;
  `extract` writes that marker first.
- Route heights: each point is walked from the entrance on the walkable surfaces (Twinmap `shared/floors.ts` plus the
  ground), within a climb limit; points out of reach are flagged gaps with an interpolated height. Stops sit on the
  surface at the stop; the pin height only picks between stacked decks.
- Top-down view: down-facing surfaces of dungeon buildings are dropped (as Twinmap's `openTop`), props taller than 60
  yards (floor-to-ceiling rock) are dropped, and everything above the shell line (highest walked height + 12) is hidden.
  Known limits: stalactites of the main dungeon mesh hang below the shell line and block tilted views; the outer
  shell of the cannon room's roof (between the tunnel and the cove's walkway) covers the route under it.

## Data sources and licences

- Geometry: your own game files, via Twinmap (GPL-3.0). Build-time only, not redistributed.
- Route: Forever Dungeon Routes (MIT, Checkov23), via Twinmap `shared/dungeon-routes.ts`.
- Blackrock Depths key runs follow the quest and room order in the [Detention Block guide](https://www.wowhead.com/classic/guide/classic-wow-blackrock-depths-detention-block-dungeon-strategy-wow-classic). Their connectors were traced against the exported floor mesh, using the Classic database location for the shrine.
- Spawns: CMaNGOS classic-db, commit 04bc476 (GPL-3.0; contains Blizzard material). WoW 1.12 data: a reference for
  Forever, not proof. Forever checks go in `docs/spawn-verification.md`.

Keep the site private: the output contains Blizzard assets.

## Common errors

| Message | Fix |
|---|---|
| `TWINMAP has uncommitted changes` / `TWINMAP is at ..., pinned is ...` | Use the clean clone from Setup and set `TWINMAP=.cache/twinmap`. |
| `TWINMAP=... is not a git checkout` | Wrong path in `TWINMAP`. |
| `no WoW: Forever install found` | Set `WOW_DIR` to the folder holding `.build.info`. |
| `missing: [...]` and exit 1 | The export is incomplete. Read `.cache/export/i<map>/export-report.json` (`failedReads` names encrypted or unreadable files). |
| `curl: ... 404` while downloading | The classic-db pin moved or GitHub is unreachable; download `Full_DB/ClassicDB_1_12_1_z2815.sql.gz` at the pinned commit into `.cache/classic-db/`. |
| `no export: run npm run extract` | Tests and report need the export first. |
| Blank page or stuck on "Loading", `buildings.json: 404` in the console | Restart `npm run dev` after an extract. |
