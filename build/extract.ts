// One-shot export of a dungeon from the local game install into public/data, through Twinmap's own build chain
// (main/tiles-worker.ts): interiors, ground, then buildings and props. Usage: README.md.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { PIN, twinmap } from './twinmap'
import { checkAssets } from './assets'
import { routePoints, writeRoute } from './route'
import { floating } from './floating'
import type { V } from './walls'
import { surfaces } from './floors'
import { loadSpawns } from './spawns'
import { loadObjects } from './objects'

const ROOT = resolve(import.meta.dirname, '..')
const MAP = Number(process.env.MAP ?? 36)
const GAME = process.env.WOW_DIR ?? './World of Warcraft'
const WORK = join(ROOT, '.cache', 'export', `i${MAP}`)
const OUT = join(ROOT, 'public', 'data')

type Buf = Buffer | null
interface ClientFiles { version: string; buildKey: string; count: number; read(id: number, skipHidden?: boolean): Buf; opens(key: string): boolean }


const cf = await twinmap<{ gameFolderFrom(p: (string | null)[]): string | null; openClientFiles(f: string, k: Map<number, Buffer>, l: string): ClientFiles; gameLocale(f: string): string | null }>('main/client-files')
const { sentKeys } = await twinmap<{ sentKeys(f: string): Map<number, Buffer> }>('main/keys')
const { readTable } = await twinmap<{ readTable(b: Buffer, opens: (k: string) => boolean): unknown }>('shared/wdc5')
const inter = await twinmap<any>('main/interiors')
const { groundMaker } = await twinmap<{ groundMaker(f: () => ClientFiles, out: string, world: (m: number) => number | null): (asked: number) => boolean }>('main/ground')
const { dungeonMaker } = await twinmap<{ dungeonMaker(f: () => ClientFiles, out: string, t: (b: Buffer) => unknown): (m: number) => boolean }>('main/dungeons')
const { WORLDS } = await twinmap<{ WORLDS: unknown[] }>('shared/world')
const { FORMAT: BUILDINGS_FORMAT } = await twinmap<{ FORMAT: number }>('main/buildings')

const game = cf.gameFolderFrom([GAME])
if (!game) throw new Error(`no WoW: Forever install found at ${GAME} (set WOW_DIR)`)
const keys = sentKeys(game)
const raw = cf.openClientFiles(game, keys, cf.gameLocale(game) ?? 'enUS')

// Twinmap's makers swallow read errors; log every one so a silently thin export shows up here.
const failed = new Map<number, string>(), absent = new Set<number>()
const files: ClientFiles = {
  ...raw,
  read(id, skipHidden) {
    try {
      const b = raw.read(id, skipHidden)
      if (!b && id) absent.add(id)
      return b
    } catch (e) {
      failed.set(id, (e as Error).message)
      throw e
    }
  },
}
const open = (): ClientFiles => files
const table = (b: Buffer): any => readTable(b, (k) => files.opens(k))

console.log(`game ${files.version}, ${keys.size} keys, twinmap ${PIN.slice(0, 7)}, map ${MAP}`)
rmSync(WORK, { recursive: true, force: true })
mkdirSync(WORK, { recursive: true })

// 1. interiors (the 2D map's rooms), for this map only; without them dungeonMaker silently uses no rooms
const mapsTable = table(files.read(inter.MAP_FILE, true)!)
const entries = inter.mapEntries(mapsTable, table(files.read(inter.ENCOUNTERS_FILE, true)!)).filter((m: { id: number }) => m.id === MAP)
if (!entries.length) throw new Error(`map ${MAP} has no interiors entry in the game's tables`)
inter.convertInteriors(entries, inter.roomPictures(table(files.read(inter.ROOM_PICTURES_FILE, true)!)), (id: number) => files.read(id), WORK)
const rooms = inter.finishedInteriors(WORK)?.maps.find((m: { id: number }) => m.id === MAP)
if (!rooms?.pieces?.length) throw new Error(`interiors.json has no rooms for map ${MAP}`)
console.log(`interiors: ${rooms.pieces.length} room pieces`)

// 2. buildings and props (dungeonMaker also writes the ground's heights and under.json)
// dungeonMaker makes props first, then makeBuildings wipes buildings/ (models included) when it has no format.json:
// in a fresh folder that drops every prop model, so write the marker first (twinmap main/buildings.ts makeBuildings)
mkdirSync(join(WORK, 'buildings'), { recursive: true })
writeFileSync(join(WORK, 'buildings', 'format.json'), JSON.stringify({ format: BUILDINGS_FORMAT }))
if (!dungeonMaker(open, WORK, table)(MAP)) throw new Error(`dungeonMaker(${MAP}) failed`)

// 3. ground textures, for the blocks dungeonMaker kept heights for (twinmap main/ground.ts: -1-place is the texture
// list, place*4096+block one block, as the view asks)
const place = WORLDS.length + MAP, makeGround = groundMaker(open, WORK, (m) => inter.dungeonWorldFile(mapsTable, m))
const heightsDir = join(WORK, `i${MAP}`, 'heights')
const blocks = existsSync(heightsDir) ? readdirSync(heightsDir).filter((c) => /^\d+$/.test(c)).flatMap((c) => readdirSync(join(heightsDir, c)).map((r) => Number(r.replace('.bin', '')) * 64 + Number(c))) : []
if (blocks.length) {
  if (!makeGround(-1 - place)) throw new Error('ground texture list failed')
  const bad = blocks.filter((b) => !makeGround(place * 4096 + b))
  if (bad.length) throw new Error(`ground blocks failed: ${bad.join(', ')}`)
}
console.log(`ground: ${blocks.length} blocks`)

// 4. route with heights on the walkable surfaces, spawns (classic-db reference), then the asset check, then publish
const route = writeRoute(MAP, WORK, surfaces(WORK, MAP))
const gaps = route.lines.reduce((n, l) => n + l.gaps.length, 0)
console.log(`route: ${route.lines.length} lines, ${route.lines.reduce((n, l) => n + l.h.length, 0)} points, ${gaps} without a surface in reach (interpolated), top ${route.top}`)
const { spawns, stats } = await loadSpawns(MAP)
writeFileSync(join(WORK, `i${MAP}`, 'spawns.json'), JSON.stringify(spawns))
console.log(`spawns: ${stats.rows} rows, ${stats.joined} joined, ${stats.unresolved} unresolved`)
const objects = await loadObjects(MAP)
writeFileSync(join(WORK, `i${MAP}`, 'objects.json'), JSON.stringify(objects))
console.log(`objects to use: ${objects.length} (${objects.map((o) => o.name).join(', ') || 'none'})`)
const walked = routePoints(route), pieces = floating(WORK, MAP, walked, [...walked, ...route.stops.map((x): V => [x.u, x.v, x.h]), ...spawns.map((x): V => [x.u, x.v, x.z])])
writeFileSync(join(WORK, `i${MAP}`, 'floating.json'), JSON.stringify(Object.fromEntries([...new Set(pieces.map((x) => x.file))].map((f) => [f, pieces.filter((x) => x.file === f).flatMap((x) => x.tris).sort((a, b) => a - b)]))))
console.log(`floating pieces over the route, left out: ${pieces.length}`)
for (const x of pieces) console.log(`  ${x.verts} verts, u ${x.lo[0].toFixed(0)}-${x.hi[0].toFixed(0)} v ${x.lo[2].toFixed(0)}-${x.hi[2].toFixed(0)} h ${x.lo[1].toFixed(0)}-${x.hi[1].toFixed(0)}, ${x.under} route points under`)
const report = checkAssets(WORK, MAP)
const out = { map: MAP, game: files.version, twinmap: PIN, spawnStats: stats, routeGaps: route.lines.map((l) => l.gaps), failedReads: [...failed].map(([id, why]) => ({ id, why })), absentReads: [...absent], ...report }
writeFileSync(join(WORK, 'export-report.json'), JSON.stringify(out, null, 1))
console.log(`files: ${report.referenced} referenced, ${report.missing.length} missing; reads: ${failed.size} failed, ${absent.size} absent`)
if (failed.size) console.log('failed reads:', [...failed].slice(0, 20))
if (report.missing.length) {
  console.error('missing:', report.missing.slice(0, 20))
  process.exit(1)
}
mkdirSync(OUT, { recursive: true })
for (const path of report.files) cpSync(join(WORK, path), join(OUT, path))
cpSync(join(WORK, 'export-report.json'), join(OUT, `i${MAP}`, 'export-report.json'))
cpSync(join(WORK, `i${MAP}`, 'floating.json'), join(OUT, `i${MAP}`, 'floating.json'))
cpSync(join(WORK, `i${MAP}`, 'objects.json'), join(OUT, `i${MAP}`, 'objects.json'))
if (!existsSync(join(OUT, `i${MAP}`, 'buildings.json'))) throw new Error('publish failed')
console.log(`published ${report.files.length} files to public/data`)
