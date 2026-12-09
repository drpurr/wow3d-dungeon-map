# Dungeon Implementation Tracker

Tracks implementation status across all 35 dungeons and raids with guide definitions in [`data/guides/`](data/guides).

**Summary:** 3 / 35 implemented (`36`, `230`, `429`), 32 missing (16 Classic dungeons, 7 Classic raids, 9 WoW: Forever custom dungeons).

## Per-Dungeon Implementation Checklist

Each dungeon requires:
1. **Assets (`public/data/i<map>/`)** — Game geometry dumped (`buildings.json`, `props.json`, `props/`, `heights/`, `levels/`, `ground/`, shared `buildings/*.bin`, and optional `.cache/dumps/i<map>/` collision).
2. **Extract & Routes (`MAP=<id> npm run extract`)** — Guide in `data/guides/i<map>.json` verified (and patched if needed), `route.json`, `spawns.json`, `objects.json`, and `floating.json` generated with clean `npm run report` diagnostics.
3. **Viewer (`index.html`, `src/main.ts`, `src/encounters.ts`)** — Added to `#dungeon` in [`index.html`](index.html), `MAP` allowlist and `FLOORS` height bands/areas in [`src/main.ts`](src/main.ts), plus any multi-boss stop mappings in [`src/encounters.ts`](src/encounters.ts).
4. **Tests (`build/build-routes.ts`, `build/gate.test.ts`)** — Added to `all` in [`build/build-routes.ts`](build/build-routes.ts) and `WALL_BASELINE` / `GAP_BASELINE` in [`build/gate.test.ts`](build/gate.test.ts).

---

## Implemented (3)

| Map ID | Name | Key | Guides | Stops | Variants | Baseline (Breaks / Gaps / Walls) | Guide File |
|---:|---|---|---:|---:|---|---|---|
| 36 | The Deadmines | `deadmines` | 4 | 8 | `full` | 0 / 0 / 0 | [i36.json](data/guides/i36.json) |
| 230 | Blackrock Depths | `blackrockdepths` | 8 | 23 | `full`, `outbound`, `inbound`, `prison`, `bael` | 0 / 0 / 0 | [i230.json](data/guides/i230.json) |
| 429 | Dire Maul | `diremaul` | 7 | 20 | `full` | 0 / 0 / 0 | [i429.json](data/guides/i429.json) |

---

## Missing — Classic Dungeons (16)

| Map ID | Name | Key | Guides | Stops | Assets | Extract / Routes | Viewer / Floors | Gate Tests | Guide File |
|---:|---|---|---:|---:|:---:|:---:|:---:|:---:|---|
| 33 | Shadowfang Keep | `shadowfang` | 8 | 9 | [ ] | [ ] | [ ] | [ ] | [i33.json](data/guides/i33.json) |
| 34 | The Stockade | `stockade` | 5 | 6 | [ ] | [ ] | [ ] | [ ] | [i34.json](data/guides/i34.json) |
| 43 | Wailing Caverns | `wailingcaverns` | 2 | 9 | [ ] | [ ] | [ ] | [ ] | [i43.json](data/guides/i43.json) |
| 47 | Razorfen Kraul | `razorfenkraul` | 2 | 9 | [ ] | [ ] | [ ] | [ ] | [i47.json](data/guides/i47.json) |
| 48 | Blackfathom Deeps | `blackfathom` | 3 | 8 | [ ] | [ ] | [ ] | [ ] | [i48.json](data/guides/i48.json) |
| 70 | Uldaman | `uldaman` | 2 | 8 | [ ] | [ ] | [ ] | [ ] | [i70.json](data/guides/i70.json) |
| 90 | Gnomeregan | `gnomeregan` | 4 | 6 | [ ] | [ ] | [ ] | [ ] | [i90.json](data/guides/i90.json) |
| 109 | The Temple of Atal'Hakkar (Sunken Temple) | `sunkentemple` | 2 | 8 | [ ] | [ ] | [ ] | [ ] | [i109.json](data/guides/i109.json) |
| 129 | Razorfen Downs | `razorfendowns` | 2 | 6 | [ ] | [ ] | [ ] | [ ] | [i129.json](data/guides/i129.json) |
| 189 | Scarlet Monastery | `sm` | 6 | 11 | [ ] | [ ] | [ ] | [ ] | [i189.json](data/guides/i189.json) |
| 209 | Zul'Farrak | `zulfarrak` | 5 | 12 | [ ] | [ ] | [ ] | [ ] | [i209.json](data/guides/i209.json) |
| 229 | Blackrock Spire (LBRS / UBRS) | `lowerblackrock+upperblackrock` | 13 | 23 | [ ] | [ ] | [ ] | [ ] | [i229.json](data/guides/i229.json) |
| 289 | Scholomance | `scholomance` | 14 | 14 | [ ] | [ ] | [ ] | [ ] | [i289.json](data/guides/i289.json) |
| 329 | Stratholme | `stratholme` | 3 | 11 | [ ] | [ ] | [ ] | [ ] | [i329.json](data/guides/i329.json) |
| 349 | Maraudon | `maraudon` | 3 | 9 | [ ] | [ ] | [ ] | [ ] | [i349.json](data/guides/i349.json) |
| 389 | Ragefire Chasm | `ragefire` | 1 | 4 | [ ] | [ ] | [ ] | [ ] | [i389.json](data/guides/i389.json) |

---

## Missing — Classic Raids (7)

| Map ID | Name | Key | Guides | Stops | Assets | Extract / Routes | Viewer / Floors | Gate Tests | Guide File |
|---:|---|---|---:|---:|:---:|:---:|:---:|:---:|---|
| 249 | Onyxia's Lair | `onyxia` | 1 | 1 | [ ] | [ ] | [ ] | [ ] | [i249.json](data/guides/i249.json) |
| 309 | Zul'Gurub | `zulgurub` | 1 | 10 | [ ] | [ ] | [ ] | [ ] | [i309.json](data/guides/i309.json) |
| 409 | Molten Core | `moltencore` | 1 | 10 | [ ] | [ ] | [ ] | [ ] | [i409.json](data/guides/i409.json) |
| 469 | Blackwing Lair | `blackwinglair` | 4 | 8 | [ ] | [ ] | [ ] | [ ] | [i469.json](data/guides/i469.json) |
| 509 | Ruins of Ahn'Qiraj | `ruinsofahnqiraj` | 1 | 6 | [ ] | [ ] | [ ] | [ ] | [i509.json](data/guides/i509.json) |
| 531 | Temple of Ahn'Qiraj | `templeofahnqiraj` | 3 | 9 | [ ] | [ ] | [ ] | [ ] | [i531.json](data/guides/i531.json) |
| 533 | Naxxramas | `naxxramas` | 5 | 15 | [ ] | [ ] | [ ] | [ ] | [i533.json](data/guides/i533.json) |

---

## Missing — WoW: Forever Custom Dungeons (9)

> [!NOTE]
> All 9 custom WoW: Forever guide files are marked `"rough": true` and will not have 1.12 reference spawns in CMaNGOS `classic-db`.

| Map ID | Name | Key | Guides | Stops | Assets | Extract / Routes | Viewer / Floors | Gate Tests | Guide File |
|---:|---|---|---:|---:|:---:|:---:|:---:|:---:|---|
| 2959 | Dalaran | `dalaran` | 1 | 6 | [ ] | [ ] | [ ] | [ ] | [i2959.json](data/guides/i2959.json) |
| 2970 | Drowned City | `drownedcity` | 3 | 8 | [ ] | [ ] | [ ] | [ ] | [i2970.json](data/guides/i2970.json) |
| 2974 | Blackmaw Hold | `blackmawhold` | 11 | 9 | [ ] | [ ] | [ ] | [ ] | [i2974.json](data/guides/i2974.json) |
| 2994 | Alcaz Prison | `alcazprison` | 4 | 6 | [ ] | [ ] | [ ] | [ ] | [i2994.json](data/guides/i2994.json) |
| 2998 | Excavation Site | `excavationsite` | 2 | 4 | [ ] | [ ] | [ ] | [ ] | [i2998.json](data/guides/i2998.json) |
| 2999 | Ruins of Lordaeron | `ruinsoflordaeron` | 1 | 7 | [ ] | [ ] | [ ] | [ ] | [i2999.json](data/guides/i2999.json) |
| 3001 | Shapers' Terrace | `shapersterrace` | 2 | 11 | [ ] | [ ] | [ ] | [ ] | [i3001.json](data/guides/i3001.json) |
| 3039 | Krol'dok | `kroldok` | 2 | 8 | [ ] | [ ] | [ ] | [ ] | [i3039.json](data/guides/i3039.json) |
| 3065 | Hall of Thanes | `hallofthanes` | 1 | 4 | [ ] | [ ] | [ ] | [ ] | [i3065.json](data/guides/i3065.json) |


## DUNGEON EVEL RANGES
| Dungeon | Lower Level | Upper Level | Type |
| --- | --- | --- | --- |
| The Hall of Thanes | 13 | 18 | New |
| Ragefire Chasm | 13 | 18 | Classic |
| Ruins of Lordaeron | 15 | 20 | New |
| Wailing Caverns | 15 | 25 | Classic |
| The Deadmines | 18 | 23 | Classic |
| Shadowfang Keep | 22 | 30 | Classic |
| The Stockade | 22 | 30 | Classic |
| Excavation Site: Wetlands | 24 | 29 | New |
| Blackfathom Deeps | 24 | 32 | Classic |
| City of Dalaran | 28 | 33 | New |
| Scarlet Monastery: Graveyard | 28 | 38 | Classic |
| Gnomeregan | 29 | 38 | Classic |
| Scarlet Monastery: Library | 29 | 39 | Classic |
| Razorfen Kraul | 30 | 40 | Classic |
| Scarlet Monastery: Armory | 32 | 42 | Classic |
| The Drowned City | 35 | 40 | New |
| Scarlet Monastery: Cathedral | 35 | 45 | Classic |
| Krol'dok Stronghold | 40 | 45 | New |
| Razorfen Downs | 40 | 50 | Classic |
| Uldaman | 42 | 52 | Classic |
| Zul'Farrak | 44 | 54 | Classic |
| Maraudon: Wicked Grotto | 45 | 53 | Classic |
| Maraudon: Foulspore Cavern | 45 | 53 | Classic |
| Maraudon: Earth Song Falls | 48 | 57 | Classic |
| Alcaz Prison | 48 | 53 | New |
| Temple of Atal'Hakkar (Sunken Temple) | 50 | 60 | Classic |
| Blackrock Depths | 52 | 60 | Classic |
| Blackmaw Hold | 55 | 60 | New |
| Lower Blackrock Spire | 55 | 60 | Classic |
| Shaper's Terrace | 58 | 60 | New |
| Upper Blackrock Spire | 58 | 60 | Classic |
| Dire Maul | 58 | 60 | Classic |
| Scholomance | 58 | 60 | Classic |
| Stratholme | 58 | 60 | Classic |