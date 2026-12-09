# dungeon-map

A top-down 3D dungeon map viewer for WoW: Forever with offline-precomputed routes built from rough visual guides (Forever Dungeon Routes, MIT).
The viewer displays dungeon geometry, precomputed 3D routes, stops, interactables, and Classic reference spawns—with **zero live pathfinding or route calculation** at runtime.

![3D Map viewer](images/screenshot_viewer.png)

All dungeon geometry and precomputed routes live as static files under `public/data/`, served by Vite. The browser never reads the game install or runs navmesh code.

Use the dungeon selector or open `/?map=230` (Blackrock Depths), `/?map=36` (The Deadmines), or `/?map=429` (Dire Maul). Blackrock Depths includes a full clear, two legs for the Shadowforge Key, a follow-on leg to Bael'Gar after the turn-in, and a Prison Cell Key route to High Interrogator Gerstahn. Encounter and spawn markers stay on the map when changing routes. Use the Floor bar to isolate levels or cut away upper geometry.

Numbered mob badges show how many spawns share a CMaNGOS aggro link or formation. Hover or tap for the composition. Mobs fade in as you zoom (elites from 1.5 px/yd, normal trash from 2.5), and nearby packs fold into one badge while zoomed out. Normal trash starts hidden; tick Normal trash to show it. Clicking a stop highlights the precomputed leg from the previous stop (or entrance) and dims the dungeon outside it. Esc or a click on empty map clears it.

Paths drawn dashed and faint run under an upper floor or earlier pass of a self-crossing; they turn solid when the floor cut removes that upper floor. Route stretches, stops, and mobs hidden behind walls from the current camera draw faint (GPU depth-buffer x-ray). Platform edges, wall tops, and silhouettes get a dark outline (`?edges=0` turns it off). Props hides doodads, and Walls off drops steep faces to leave outlined floors.

Viewer URL parameters:
- `?map=36|230|429` — select dungeon.
- `?at=<u>,<v>,<zoom>[,<tilt>]` — open on a point in map yards, zoom in px/yd, tilt in degrees, e.g. `/?at=17725,17175,6`.
- `?author=1` — enable the dev/editor guide-authoring panel (`Alt+Click` copies raycast `[u, v, h]` coordinates; panel drops guide points, bridges, and jumps as JSON for `data/guides/i<map>.json`).

Viewer controls: drag pans, wheel zooms at the cursor, right-drag (or shift-drag) tilts and turns.

## Setup

1. `npm ci`
2. Place dumped dungeon assets under `public/data/` (`buildings/*.bin`, `buildings/tex/`, `buildings/m2/`, and per-map `i<map>/buildings.json`, `props.json`, `props/`, `heights/`, `levels/`, `ground/`). Optional raw WMO group (`*.wmo` + `placement.json`) or Wavefront `collision.obj` dumps under `.cache/dumps/i<map>/` are automatically converted to `collision.bin` (`COL1`) on extract.

## Commands

| Command | What it does |
|---|---|
| `MAP=36\|230\|429\|all npm run routes` | Builds/caches a tiled Recast navmesh (`recast-navigation`, offline `devDependency`) and routes rough guides from `data/guides/i<map>.json` into precomputed v2 `public/data/i<map>/route.json`. |
| `MAP=36\|230\|429\|all npm run extract` | Rebuilds `spawns.json`, `objects.json`, precomputed `route.json`, `floating.json`, optional `collision.bin`, and `export-report.json` from locally dumped assets + CMaNGOS classic-db. |
| `MAP=36\|230\|429 npm run report` | Reports Classic spawn import, overlay marker associations, mesh proximity, gaps, and wall crossings. |
| `npm test` | Runs parser, geometry, navmesh, and route quality gate tests (wall crossings, multi-height terrain clipping, max slope/step, gaps, breaks, floor support). |
| `npm run dev` | Starts Vite on localhost (`/` for viewer, `/debug.html` for bare height-colored check view). Reload after rebuilding `public/data/`. |
| `npm run build` | Type-checks, bundles to `dist/`, checks route stroke styling against `DESIGN.md`, and verifies zero routing/WASM code ships in the browser bundle. |
| `MAP=36\|guides\|all npm run dump` | Reads a local WoW: Forever install and writes `public/data/` geometry. See [docs/extraction.md](docs/extraction.md). The per-dungeon file tree is [docs/dungeon-asset-tree.md](docs/dungeon-asset-tree.md). |

### Options (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `MAP` | `36` | Map ID, comma-separated list (`36,230,429`), or `all`. |
| `SOURCE_DIR` | `public/data` | Local asset root containing dumped dungeon geometry. |
| `DUMP_DIR` | `.cache/dumps` | Optional raw collision dump root (`.cache/dumps/i<map>/collision.obj` or `*.wmo` + `placement.json`). |

### Examples

```sh
MAP=all npm run routes
MAP=all npm run extract
npm test
MAP=230 npm run report
npm run build
npm run dev
```

### `debug.html` parameters

`debug.html?map=230&zoom=1.8&cx=17300&cz=16500`:

| Param | Default | Meaning |
|---|---|---|
| `map` | `36` | Dungeon map ID. |
| `zoom` | `1` | Scale over the whole dungeon. |
| `cx`, `cz` | dungeon centre | Point looked at, in map yards `(u, v)`. |
| `tilt`, `turn` | `0` | Degrees from straight down, and around the vertical. |
| `cut` | `route.top + 12` | Shell line: everything above it is hidden. |
| `ground`, `props`, `route`, `open` | `1` | `0` hides ground/props/route or draws down-facing surfaces. |
| `spawns` | `0` | `1` draws classic-db spawns as cyan dots. |
| `xray` | `0` | `1` draws the route through geometry. |

## Output (`public/data/`)

```
buildings/<file>.bin        dungeon building meshes (deflated); buildings/tex/ textures; buildings/m2/ prop models
i<map>/buildings.json       placed building transforms
i<map>/props.json, props/   prop instances by block
i<map>/heights/, levels/, ground/, ground.json   outdoor terrain (where present)
i<map>/collision.bin        optional raw WMO/OBJ collision mesh (COL1, build-time only)
i<map>/route.json           precomputed v2 route: variants, <=2 yd 3D vertices, cover[], SegFlag bitmasks, bound stops
i<map>/spawns.json          classic-db reference spawns
i<map>/objects.json         classic-db interactables (levers, locks, toggled doors)
i<map>/floating.json        detached overhead building pieces excluded from view
i<map>/export-report.json   asset & route diagnostics
```

## Coordinates

- Game world: `x` north, `y` west, `z` up (yards).
- Map yards: `u = 17066.667 - y` (east), `v = 17066.667 - x` (south), `h = z`. (`17066.667 = 32 × 533.333` yd.)
- Three.js: `x = u`, `y = h`, `z = v`. North is `-z` (up on screen in top-down view).

## How Routes Are Built Offline

1. **Geometry ingestion (`build/geometry.ts`):** Loads placed building triangles, outdoor terrain (with hole masks), optional `collision.bin`, and declarative bridge patches from `data/guides/i<map>.json`.
2. **Tiled Recast navmesh (`build/router/navmesh.ts`):** Builds and caches (`.cache/navmesh/`) a 3D voxelized navigation mesh tuned to WoW dungeon geometry (`cs = 0.25 yd`, `ch = 0.15 yd`, `55°` max slope, `1.2 yd` max step-up, `1.8 yd` head clearance, `0.5 yd` agent radius).
3. **Loose guide-biased 3D routing (`build/router/guide-router.ts`):** Resolves stop anchors onto connected 3D navmesh decks and runs guide-biased A\* over the polygon graph, treating Forever Dungeon Routes' 2D `(u, v)` polylines strictly as a soft capped attraction prior so paths freely deviate around walls, stairs, and narrow spaces.
4. **Clearance-aware smoothing & pre-baking (`build/router/smooth.ts`, `build/router/prebake.ts`):** Runs inset-portal funnel smoothing (centering paths in corridors/doorways/stairs), samples exact 3D `h` from Recast's detail mesh every `<= 2 yd`, and precomputes `cover[]`, self-crossing flags, hazard flags, and stop vertex bindings into `route.json`.

## Data Sources and Licences

- Geometry: dumped from your own local game files. Build-time only, not redistributed.
- Route guides (`data/guides/i<map>.json`): derived from Forever Dungeon Routes (MIT, Checkov23), plus declarative BRD key-run variants following the [Detention Block guide](https://www.wowhead.com/classic/guide/classic-wow-blackrock-depths-detention-block-dungeon-strategy-wow-classic).
- Spawns & door scripts: CMaNGOS classic-db, commit `04bc476` (GPL-3.0; contains Blizzard material). Record direct Forever observations in `docs/spawn-verification.md`.

Keep the site private: `public/data/` contains Blizzard assets.
