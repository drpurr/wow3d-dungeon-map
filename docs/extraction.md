# Extracting dungeon game data

This project reads a local WoW: Forever install and writes the static files the map viewer uses. Nothing in the browser opens the game client. Two commands do the work:

| Command | Reads | Writes |
|---|---|---|
| `npm run dump` | CASC archives in the game install | Geometry under `public/data/` |
| `npm run extract` | That geometry, plus the CMaNGOS classic-db dump | Spawns, door scripts, routes, and the export report |

The catalog of what is already on disk, dungeon by dungeon, is [dungeon-asset-tree.md](dungeon-asset-tree.md). This page is how to produce and read that tree.

Geometry stays on your machine. `public/data/` contains Blizzard assets. Do not publish it.

## What you need

1. `npm ci` in this repo.
2. A WoW: Forever install. The dumper looks at `WOW_DIR`, default `./World of Warcraft` (relative to the directory you run it from). That folder must contain `.build.info` and `Data/data/` (the CASC indexes and `data.NNN` archives). The dumper picks the `wowf` product row in `.build.info`, or the active row if `wowf` is missing.
3. For `npm run extract` only: network access the first time, so `build/spawns.ts` can download CMaNGOS classic-db commit `04bc476` into `.cache/classic-db/ClassicDB_1_12_1_z2815.sql.gz`. Later runs reuse that file.

Guides are already in `data/guides/i<map>.json`. Dump does not create them. Extract will not invent a route for a map that has no guide.

## Dump the client

```sh
MAP=36 npm run dump
MAP=36,230,429 npm run dump
MAP=guides npm run dump
MAP=all npm run dump
```

| Variable | Default | Meaning |
|---|---|---|
| `MAP` | `36` | One map id, a comma list, `guides` (every `data/guides/i<map>.json`), or `all` (every map `Map.db2` can read). |
| `WOW_DIR` | the path above | Game install root. |
| `OUT_DIR` | `public/data` | Where to write. Use another folder when you want to inspect a dump before replacing the live one. |
| `WRITE_COLLISION` | unset | Set to `1` to also write `i<map>/collision.bin`. Leave it unset for normal dumps. The visual WMO meshes already include the floors and walls. Collision faces include invisible blockers that seal corridors. |

A map that is not in a readable `Map.db2` section is skipped with a warning. Five guides are in that state today and have no folder under `public/data/`: `2970` (Drowned City), `2974` (Blackmaw Hold), `2994` (Alcaz Prison), `3001` (Shapers' Terrace), `3039` (Krol'dok).

Re-dumping a map deletes that map's `floating.json`, because triangle indexes inside `floating.json` point into building meshes that the new dump replaces. Run extract afterwards if you still want floating pieces, spawns, and routes.

### What the dumper reads

It opens the CASC storage, loads TACT keys from `TactKey.db2` and `TactKeyLookup.db2`, then reads `Map.db2` (file data id `1349477`). Each map row supplies the directory key, the display name, and the WDT file data id. Those three fields are recorded in `public/data/maps.json`.

From the WDT and its ADT tiles it pulls:

- Global and per-tile WMO placements (the buildings).
- M2 doodads, from the ADT and from inside each WMO.
- Outdoor height, liquid, and ground texture, when the map has terrain tiles.

WMO roots become meshes in `buildings/`. M2 models become meshes in `buildings/m2/`. BLP textures become `buildings/tex/`. The same file data id is written once and shared by every map that uses it. The current tree references 238 WMO meshes, 2905 M2 models, and 4000 textures.

### What a dungeon folder contains

```
public/data/
  maps.json                      every map this dump has written
  buildings/<fdid>.bin           shared WMO mesh
  buildings/m2/<fdid>.bin        shared M2 mesh
  buildings/tex/<fdid>.bin|.png  shared texture (DXT in .bin, plain image in .png)
  i<map>/
    buildings.json               where each WMO sits
    props.json                   which terrain blocks have doodads
    props/<column>-<row>.bin     the doodad copies in that block
    heights/<column>/<row>.bin   outdoor height grid, when the map has terrain
    levels/6/<column>/<row>.bin  same tile, plus liquid heights and hole/liquid flags
    ground.json                  ground texture file data ids, when present
    ground/textures.bin          the mip pile for those textures
    export-report.json           files this map references, and which are missing
```

`column` and `row` are ADT tile indexes. A tile is `1600/3` yards on a side. Prop blocks use the same grid: `props/<column>-<row>.bin`.

`i36/` still has older viewer files (`0/` through `5/`, `blocks/`, `shade/`, `doors.json`, `under.json`, `done.json`) and `i230/` still has `doors.json`. The current dumper does not write those.

### How to read a placement

`buildings.json` is `{ format: 6, placed, radius }`. Each `placed` row is:

```
[fileDataId, u, h, v, turn, scale, kind]
```

- `fileDataId` is the mesh in `buildings/<fileDataId>.bin`. `radius` in the same JSON is that mesh's bounding radius in yards.
- `u`, `h`, `v` are map yards: `u` east, `v` south, `h` up. World `(x north, y west, z up)` converts with `u = 17066.667 - y`, `v = 17066.667 - x`, `h = z`.
- `turn` is yaw in radians. `scale` is the uniform scale.
- `kind` is `2` when the WMO was placed by the WDT or has more than one group (a real building). `kind` is `0` for a single-group WMO placed from an ADT tile.

The mesh file is zlib-compressed. The first bytes are a JSON header: vertex and index counts, radius, floor height, and a `draws` list. Each draw names a texture kind (`dxt1`, `dxt1a`, `dxt3`, `dxt5`, `png`, or `none`) and texture file data ids. The header is followed by positions, UVs, normals, and indexes. The asset tree lists every draw texture under the mesh that uses it.

### How to read a prop

`props.json` is `{ format: 3, blocks }` and only names the block files. Each `props/<column>-<row>.bin` is zlib-compressed:

- `u32` model count
- then, per model: `u32` file data id, `u32` copy count, and that many copies of 15 floats (a 3x4 column-major matrix in map space, plus 3 unused floats)

The model file `buildings/m2/<fileDataId>.bin` has the same compressed layout as a building, with a `pieces` list instead of `draws`. Each piece has one texture id and a kind. Copies that share a model share that one file.

### Terrain files

`heights/<column>/<row>.bin` is a deflated 129 by 129 grid of `int16` heights in quarter-yards. Empty samples are `-32768`.

`levels/6/<column>/<row>.bin` is that grid, then a second 129 by 129 water grid, then a 128 by 128 byte of flags per cell (hole bit `0x80`, plus a liquid kind).

`ground/textures.bin` is one deflated pile: mip 0 of every ground texture, then mip 1, and so on through mip 8. `ground.json` lists the file data ids in pile order. A map with no outdoor ground (most instanced interiors) has neither file. A map can have height tiles and still have no ground pile; Hall of Thanes (`3065`) is one of those.

## Extract spawns, objects, and routes

Dump only writes geometry. Extract joins it to classic-db and the guide:

```sh
MAP=36 npm run extract
MAP=36,230,429 npm run extract
MAP=all npm run extract
```

`MAP=all` here means every `public/data/i<map>/` that already has `buildings.json`, not every guide and not every client map.

| Variable | Default | Meaning |
|---|---|---|
| `MAP` | `36` | Map id, comma list, or `all`. |
| `SOURCE_DIR` | `public/data` | Asset root from the dump. |
| `DUMP_DIR` | `.cache/dumps` | Optional raw collision. If `.cache/dumps/i<map>/collision.obj` exists, or `*.wmo` plus `placement.json` (`{ x, y, z, turn, scale }`), extract converts it to `i<map>/collision.bin`. |

Extract writes, in `public/data/i<map>/`:

| File | Contents |
|---|---|
| `spawns.json` | Creature spawns for that map from classic-db: guid, entry, name, level, rank, map yards, movement, and pack or pool links. |
| `objects.json` | Game objects whose classic-db script opens or closes a door (`command` 11 or 12). Boss doors the server opens in code have no row and are absent. |
| `route.json` | Precomputed route for `data/guides/i<map>.json`. |
| `floating.json` | Building triangles that hang over the route and are left out of the view. |
| `export-report.json` | Spawn join counts, route stats, and every file the map references. |

`spawns.json` and `objects.json` record `source: classic-db@04bc476`. That database is WoW 1.12. It is a reference for Forever, not a claim that Forever still spawns the same things. Notes from the live client belong in `docs/spawn-verification.md`.

The route build is the slow step. It caches a Recast navmesh under `.cache/navmesh/`. `MAP=<id> npm run routes` rebuilds routes alone. `MAP=<id> npm run report` prints spawn import, gaps, and wall crossings without writing.

## Check the result

`export-report.json` lists `missing`. Dump and extract both exit non-zero when any referenced file is absent, and they print the first missing paths.

```sh
MAP=36 npm run report
npm test
```

After a dump or extract, restart `npm run dev` before looking at the viewer. The dev server keeps the previous `public/data/` files until it restarts.

The viewer currently loads maps `36`, `230`, and `429`. A dump of any other map is on disk and in the asset tree, and still needs the viewer, floor, and gate-test steps in `DUNGEONS.md` before it shows up in the dungeon selector.

## Where a single item lives

Start from the map id, then the container, then the file data id. Deadmines (`36`) as a short example:

```
36 Deadmines
└─ i36/buildings.json
   ├─ buildings/108483.bin          the mine, placed once, kind 2
   │  └─ buildings/tex/<id>.bin     textures named in that mesh header
   ├─ buildings/113966.bin          placed four times, kind 0
   └─ ...
└─ i36/props.json
   └─ i36/props/33-32.bin
      └─ buildings/m2/189595.bin    15 copies across three blocks
         └─ buildings/tex/189554.bin
```

The full list, including every prop model and every texture id, is [dungeon-asset-tree.md](dungeon-asset-tree.md). File data ids are client ids. This tool does not resolve them to filenames or display names.

Counts from the current `public/data/` (30 maps):

| Map | Name | Placements | WMO meshes | M2 models | Prop copies | Terrain tiles | Ground textures |
|---:|---|---:|---:|---:|---:|---:|---:|
| 33 | Shadowfang Keep | 29 | 14 | 238 | 6896 | 25 | 16 |
| 34 | Stormwind Stockade | 1 | 1 | 24 | 748 | 0 | 0 |
| 36 | Deadmines | 12 | 6 | 77 | 830 | 36 | 5 |
| 43 | Wailing Caverns | 1 | 1 | 94 | 3381 | 0 | 0 |
| 47 | Razorfen Kraul | 5 | 4 | 162 | 1408 | 6 | 17 |
| 48 | Blackfathom Deeps | 1 | 1 | 93 | 1314 | 0 | 0 |
| 70 | Uldaman | 1 | 1 | 59 | 1835 | 0 | 0 |
| 90 | Gnomeregan | 1 | 1 | 45 | 555 | 0 | 0 |
| 109 | Sunken Temple | 1 | 1 | 29 | 371 | 0 | 0 |
| 129 | Razorfen Downs | 1 | 1 | 47 | 1591 | 24 | 0 |
| 189 | Scarlet Monastery | 4 | 4 | 165 | 2969 | 36 | 1 |
| 209 | Zul'Farrak | 78 | 26 | 288 | 2577 | 21 | 22 |
| 229 | Blackrock Spire | 1 | 1 | 204 | 2784 | 0 | 0 |
| 230 | Blackrock Depths | 1 | 1 | 209 | 2268 | 0 | 0 |
| 249 | Onyxia's Lair | 1 | 1 | 20 | 76 | 0 | 0 |
| 289 | Scholomance | 6 | 5 | 294 | 5657 | 16 | 30 |
| 309 | Zul'Gurub | 135 | 45 | 569 | 12270 | 25 | 47 |
| 329 | Stratholme | 8 | 7 | 194 | 3223 | 20 | 19 |
| 349 | Maraudon | 1 | 1 | 128 | 4306 | 0 | 0 |
| 389 | Ragefire Chasm | 1 | 1 | 43 | 450 | 0 | 0 |
| 409 | Molten Core | 1 | 1 | 17 | 252 | 0 | 0 |
| 429 | Dire Maul | 1 | 1 | 186 | 3543 | 0 | 0 |
| 469 | Blackwing Lair | 24 | 17 | 370 | 3805 | 16 | 20 |
| 509 | Ruins of Ahn'Qiraj | 44 | 32 | 114 | 674 | 40 | 19 |
| 531 | Ahn'Qiraj Temple | 4 | 4 | 35 | 820 | 25 | 11 |
| 533 | Naxxramas | 45 | 20 | 449 | 12159 | 24 | 26 |
| 2959 | City of Dalaran | 148 | 69 | 1064 | 22177 | 25 | 35 |
| 2998 | Excavation Site: Wetlands | 30 | 19 | 450 | 10454 | 39 | 24 |
| 2999 | Ruins of Lordaeron | 30 | 24 | 524 | 7594 | 9 | 24 |
| 3065 | The Hall of Thanes | 1 | 1 | 31 | 384 | 81 | 0 |
