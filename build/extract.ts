// Rebuilds a dungeon's derived data from locally dumped assets (no game install, no Twinmap).
// MAP=36 (default) | MAP=230,429 | MAP=all. SOURCE_DIR (default public/data), DUMP_DIR (default .cache/dumps).
import { existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { checkAssets } from './assets'
import { buildDungeonRoute, precomputedRoutePoints } from './build-routes'
import { floating } from './floating'
import { loadObjects } from './objects'
import { bakeOrphans, writeOrphans } from './orphans'
import { loadSpawns } from './spawns'
import { importObjCollision, importWmoCollision, writeCol1, type Placement } from './dump-collision'
import type { V } from './walls'

const ROOT = resolve(import.meta.dirname, '..')
const SOURCE = resolve(ROOT, process.env.SOURCE_DIR ?? 'public/data')
const DUMPS = resolve(ROOT, process.env.DUMP_DIR ?? '.cache/dumps')
const ask = process.env.MAP ?? '36'
const maps = ask === 'all'
  ? readdirSync(SOURCE).flatMap((d) => /^i\d+$/.test(d) && existsSync(join(SOURCE, d, 'buildings.json')) ? [Number(d.slice(1))] : [])
  : ask.split(',').map((s) => s.trim()).filter(Boolean).map(Number)
if (!maps.length || maps.some((m) => !Number.isInteger(m) || m <= 0)) throw new Error(`bad MAP=${ask} (positive integer, comma list or all)`)

function atomic(path: string, data: string): void {
  writeFileSync(`${path}.tmp`, data)
  renameSync(`${path}.tmp`, path)
}

/** .cache/dumps/i<map>/collision.obj, or *.wmo group files plus placement.json ({ x, y, z, turn, scale }). */
function convertCollision(map: number, mapDir: string): void {
  const dump = join(DUMPS, `i${map}`)
  if (!existsSync(dump)) return
  const obj = join(dump, 'collision.obj')
  const wmos = readdirSync(dump).filter((f) => f.toLowerCase().endsWith('.wmo')).map((f) => join(dump, f))
  let col
  if (existsSync(obj)) col = importObjCollision(obj)
  else if (wmos.length) {
    const pf = join(dump, 'placement.json')
    if (!existsSync(pf)) throw new Error(`${dump} has WMO group files but no placement.json ({ x, y, z, turn, scale })`)
    col = importWmoCollision(wmos, JSON.parse(readFileSync(pf, 'utf8')) as Placement)
  } else return
  writeCol1(join(mapDir, 'collision.bin'), col.positions, col.indices)
  console.log(`collision: ${col.positions.length / 3} vertices, ${col.indices.length / 3} triangles from ${existsSync(obj) ? obj : `${wmos.length} WMO groups`}`)
}

for (const map of maps) {
  const mapDir = join(SOURCE, `i${map}`)
  if (!existsSync(join(mapDir, 'buildings.json')))
    throw new Error(`map ${map}: ${join(mapDir, 'buildings.json')} not found. Place the dumped dungeon files in ${mapDir}/ `
      + `(buildings.json, props.json, props/, heights/, levels/, ground/) and building meshes in ${join(SOURCE, 'buildings')}/*.bin, or set SOURCE_DIR.`)
  console.log(`map ${map} from ${SOURCE}`)
  convertCollision(map, mapDir)

  const { spawns, stats } = await loadSpawns(map)
  atomic(join(mapDir, 'spawns.json'), JSON.stringify(spawns))
  console.log(`spawns: ${stats.rows} rows, ${stats.joined} joined, ${stats.unresolved} unresolved`)
  const objects = await loadObjects(map)
  atomic(join(mapDir, 'objects.json'), JSON.stringify(objects))
  console.log(`objects to use: ${objects.length} (${objects.map((o) => o.name).join(', ') || 'none'})`)

  const { route } = await buildDungeonRoute(map, SOURCE, { write: true })
  const s = route.stats
  console.log(`route: ${s.points} points, ${s.gaps} gaps, ${s.breaks} breaks, ${s.wallCrossings} wall crossings, top ${route.top}, ${s.buildMs} ms`)

  const walked: V[] = precomputedRoutePoints(route)
  const carried: V[] = [...walked, ...route.stops.map((x): V => [x.u, x.v, x.h]), ...spawns.map((x): V => [x.u, x.v, x.z])]
  const pieces = floating(SOURCE, map, walked, carried)
  atomic(join(mapDir, 'floating.json'), JSON.stringify(Object.fromEntries([...new Set(pieces.map((x) => x.file))]
    .map((f) => [f, pieces.filter((x) => x.file === f).flatMap((x) => x.tris).sort((a, b) => a - b)]))))
  console.log(`floating pieces over the route, left out: ${pieces.length}`)
  const orphans = bakeOrphans(SOURCE, map, route, carried, walked)
  writeOrphans(mapDir, map, orphans)

  const report = checkAssets(SOURCE, map)
  atomic(join(mapDir, 'export-report.json'), JSON.stringify({ map, source: SOURCE, spawnStats: stats, routeStats: s, ...report }, null, 1))
  console.log(`files: ${report.referenced} referenced, ${report.missing.length} missing`)
  if (report.missing.length) {
    console.error('missing:', report.missing.slice(0, 20))
    process.exitCode = 1
  }
}
