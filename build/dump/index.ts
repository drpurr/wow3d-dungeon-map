// Standalone WoW: Forever CASC dumper -> public/data/ (or OUT_DIR for staged verification).
// Usage: MAP=36 (default) | MAP=36,230,429 | MAP=guides | MAP=all
// Env: WOW_DIR (default ./World of Warcraft), OUT_DIR (default public/data)
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { checkAssets } from '../assets'
import { place, writeCol1 } from '../dump-collision'
import { exportWdtAndAdts, writeProps, type PlacedWmo } from './adt'
import type { TexKind } from './blp'
import { openCasc, type CascReader } from './casc'
import { exportM2 } from './m2'
import { readWdc5 } from './wdc5'
import { exportWmo, type ExportedWmo } from './wmo'

const ROOT = resolve(import.meta.dirname, '..', '..')
const DEFAULT_WOW_DIR = './World of Warcraft'
const BLOCK_YARDS = 1600 / 3

const FDID_TACT_KEY = 1302850
const FDID_TACT_KEY_LOOKUP = 1302851
const FDID_MAP_DB2 = 1349477
const MAP_COL_DIR = 0
const MAP_COL_NAME = 1
const MAP_COL_WDT_FDID = 21

export interface MapManifestEntry {
  id: number
  key: string
  name: string
  wdtFdid: number
}

function atomicWrite(path: string, data: string): void {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(`${path}.tmp`, data)
  renameSync(`${path}.tmp`, path)
}

function round(n: number, digits = 2): number {
  const f = 10 ** digits
  return Math.round(n * f) / f
}

/** Load TACT keys from TactKey.db2 + TactKeyLookup.db2 into the CASC reader (in addition to DBCache.bin). */
function loadDb2TactKeys(casc: CascReader): number {
  const keyBuf = casc.read(FDID_TACT_KEY, { skipEncrypted: true })
  const lookupBuf = casc.read(FDID_TACT_KEY_LOOKUP, { skipEncrypted: true })
  if (!keyBuf || !lookupBuf) return 0
  const keys = readWdc5(keyBuf, (h) => casc.hasKey(h))
  const lookups = readWdc5(lookupBuf, (h) => casc.hasKey(h))
  let loaded = 0
  for (const [id, lookupRow] of lookups.rows) {
    const keyRow = keys.rows.get(id)
    if (!keyRow) continue
    const rawLookup = lookupRow[0], rawKey = keyRow[0]
    let keyName: bigint
    if (Array.isArray(rawLookup) && rawLookup.length === 8) keyName = Buffer.from(rawLookup).readBigUInt64LE(0)
    else if (typeof rawLookup === 'bigint') keyName = rawLookup
    else if (typeof rawLookup === 'number') keyName = BigInt(rawLookup)
    else continue
    if (!Array.isArray(rawKey) || rawKey.length !== 16) continue
    const keyBytes = Buffer.from(rawKey)
    if (keyBytes.every((b) => b === 0)) continue
    if (!casc.hasKey(keyName)) {
      casc.addKey(keyName, keyBytes)
      loaded++
    }
  }
  return loaded
}

function loadMapCatalog(casc: CascReader): Map<number, MapManifestEntry> {
  const buf = casc.read(FDID_MAP_DB2, { skipEncrypted: true })
  if (!buf) throw new Error(`Map.db2 (FDID ${FDID_MAP_DB2}) unreadable from CASC`)
  const table = readWdc5(buf, (h) => casc.hasKey(h), [MAP_COL_DIR, MAP_COL_NAME])
  const catalog = new Map<number, MapManifestEntry>()
  for (const [id, row] of table.rows) {
    const key = typeof row[MAP_COL_DIR] === 'string' ? row[MAP_COL_DIR] : ''
    const name = typeof row[MAP_COL_NAME] === 'string' ? row[MAP_COL_NAME] : key || `Map ${id}`
    const wdtFdid = typeof row[MAP_COL_WDT_FDID] === 'number' ? row[MAP_COL_WDT_FDID] : 0
    if (wdtFdid > 0) catalog.set(id, { id, key, name, wdtFdid })
  }
  return catalog
}

/** Transform a WMO-local 3x4 column-major doodad matrix into map view space using the WMO placement. */
function transformDoodad(local12: number[], w: PlacedWmo): number[] {
  const c = Math.cos(w.turn) * w.scale, s = Math.sin(w.turn) * w.scale
  const out = new Array<number>(12)
  for (let col = 0; col < 3; col++) {
    const vx = local12[col * 3]!, vy = local12[col * 3 + 1]!, vz = local12[col * 3 + 2]!
    out[col * 3] = vx * c + vz * s
    out[col * 3 + 1] = vy * w.scale
    out[col * 3 + 2] = -vx * s + vz * c
  }
  const tx = local12[9]!, ty = local12[10]!, tz = local12[11]!
  out[9] = w.x + tx * c + tz * s
  out[10] = w.y + ty * w.scale
  out[11] = w.z - tx * s + tz * c
  return out
}

function guideMapIds(): number[] {
  const dir = join(ROOT, 'data', 'guides')
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .flatMap((f) => (/^i(\d+)\.json$/.test(f) ? [Number(f.slice(1, -5))] : []))
    .sort((a, b) => a - b)
}

function resolveRequestedMaps(ask: string, catalog: Map<number, MapManifestEntry>): number[] {
  if (ask === 'guides') return guideMapIds()
  if (ask === 'all') return [...catalog.keys()].sort((a, b) => a - b)
  const ids = ask.split(',').map((s) => s.trim()).filter(Boolean).map(Number)
  if (!ids.length || ids.some((m) => !Number.isInteger(m) || m <= 0)) {
    throw new Error(`bad MAP=${ask} (positive integer, comma list, guides, or all)`)
  }
  return ids
}

function updateManifest(outDir: string, dumped: MapManifestEntry[]): void {
  const path = join(outDir, 'maps.json')
  const byId = new Map<number, MapManifestEntry>()
  if (existsSync(path)) {
    try {
      const prev = JSON.parse(readFileSync(path, 'utf8')) as { maps?: MapManifestEntry[] } | MapManifestEntry[]
      const list = Array.isArray(prev) ? prev : prev.maps ?? []
      for (const e of list) if (e && Number.isInteger(e.id)) byId.set(e.id, e)
    } catch { /* ignore malformed existing manifest */ }
  }
  for (const e of dumped) byId.set(e.id, e)
  const sorted = [...byId.values()].sort((a, b) => a.id - b.id)
  atomicWrite(path, JSON.stringify({ format: 1, maps: sorted }, null, 2) + '\n')
}

function main(): void {
  const wowDir = resolve(process.env.WOW_DIR ?? DEFAULT_WOW_DIR)
  const outDir = resolve(ROOT, process.env.OUT_DIR ?? 'public/data')
  const ask = process.env.MAP ?? '36'
  // Opt-in COL1 collision.bin export (WRITE_COLLISION=1): visual WMO meshes already carry all walkable floors/walls;
  // MOPY material=0xff faces include invisible doorway/camera blockers that seal off dungeon corridors if added blindly.
  const writeCollision = process.env.WRITE_COLLISION === '1'

  const t0 = Date.now()
  const casc = openCasc(wowDir)
  try {
    const db2Keys = loadDb2TactKeys(casc)
    const catalog = loadMapCatalog(casc)
    console.log(`CASC: ${casc.product} ${casc.version} (${casc.count} files, +${db2Keys} DB2 TACT keys, ${catalog.size} maps in Map.db2)`)

    const requested = resolveRequestedMaps(ask, catalog)
    const outBuildingsDir = join(outDir, 'buildings')
    const outM2Dir = join(outDir, 'buildings', 'm2')
    const outTexDir = join(outDir, 'buildings', 'tex')
    const texCache = new Map<number, TexKind>()
    const wmoCache = new Map<number, ExportedWmo | null>()
    const m2Done = new Set<number>()
    const manifestEntries: MapManifestEntry[] = []
    let skipped = 0

    for (const mapId of requested) {
      const entry = catalog.get(mapId)
      if (!entry) {
        console.warn(`map ${mapId}: not in readable Map.db2 sections (likely encrypted future phase), skipping`)
        skipped++
        continue
      }
      const mt0 = Date.now()
      const mapDir = join(outDir, `i${mapId}`)
      mkdirSync(mapDir, { recursive: true })
      // floating.json stores raw triangle indices into buildings/*.bin; remove any stale file when re-dumping meshes
      const staleFloating = join(mapDir, 'floating.json')
      if (existsSync(staleFloating)) rmSync(staleFloating)
      const failedBefore = casc.stats.failed.size
      const absentBefore = casc.stats.absent.size

      const wdt = exportWdtAndAdts(casc, entry.wdtFdid, mapDir, texCache)
      const placed: [string, number, number, number, number, number, number][] = []
      const radius: Record<string, number> = {}
      const colPosParts: Float32Array[] = []
      const colIdxParts: Uint32Array[] = []
      let colVertOffset = 0

      for (const w of wdt.wmos) {
        const fdid = Number(w.file)
        if (!wmoCache.has(fdid)) {
          wmoCache.set(fdid, exportWmo(casc, fdid, outBuildingsDir, outTexDir, texCache))
        }
        const exported = wmoCache.get(fdid)
        if (!exported) continue
        const kind = w.kind === 2 || exported.groupCount > 1 ? 2 : 0
        placed.push([exported.file, round(w.x), round(w.y), round(w.z), round(w.turn, 5), round(w.scale, 4), kind])
        radius[exported.file] = exported.radius

        for (const d of exported.doodads) {
          const m = transformDoodad(d.matrix12, w)
          const bx = Math.floor(m[9]! / BLOCK_YARDS)
          const bz = Math.floor(m[11]! / BLOCK_YARDS)
          const key = `${bx}-${bz}`
          let list = wdt.propsByBlock.get(key)
          if (!list) {
            list = []
            wdt.propsByBlock.set(key, list)
          }
          list.push({ modelFdid: d.modelFdid, matrix12: m })
        }

        if (writeCollision && exported.collisionIndices.length > 0) {
          const placedPos = place(exported.collisionPositions, w)
          const srcIdx = exported.collisionIndices
          const shifted = new Uint32Array(srcIdx.length)
          if (w.scale < 0) {
            for (let i = 0; i < srcIdx.length; i += 3) {
              shifted[i] = srcIdx[i]! + colVertOffset
              shifted[i + 1] = srcIdx[i + 2]! + colVertOffset
              shifted[i + 2] = srcIdx[i + 1]! + colVertOffset
            }
          } else {
            for (let i = 0; i < srcIdx.length; i++) shifted[i] = srcIdx[i]! + colVertOffset
          }
          colPosParts.push(placedPos)
          colIdxParts.push(shifted)
          colVertOffset += placedPos.length / 3
        }
      }

      // Export every referenced M2 model; filter out props whose M2 could not be exported so checkAssets stays clean
      const missingM2 = new Set<number>()
      for (const list of wdt.propsByBlock.values()) {
        for (const p of list) {
          if (m2Done.has(p.modelFdid) || missingM2.has(p.modelFdid)) continue
          if (exportM2(casc, p.modelFdid, outM2Dir, outTexDir, texCache)) m2Done.add(p.modelFdid)
          else missingM2.add(p.modelFdid)
        }
      }
      if (missingM2.size) {
        for (const [key, list] of wdt.propsByBlock) {
          const kept = list.filter((p) => !missingM2.has(p.modelFdid))
          if (kept.length) wdt.propsByBlock.set(key, kept)
          else wdt.propsByBlock.delete(key)
        }
      }

      atomicWrite(join(mapDir, 'buildings.json'), JSON.stringify({ format: 6, placed, radius }))
      writeProps(mapDir, wdt.propsByBlock)

      if (writeCollision && colIdxParts.length > 0) {
        const totalPos = colPosParts.reduce((n, p) => n + p.length, 0)
        const totalIdx = colIdxParts.reduce((n, p) => n + p.length, 0)
        const allPos = new Float32Array(totalPos)
        const allIdx = new Uint32Array(totalIdx)
        let po = 0, io = 0
        for (const p of colPosParts) { allPos.set(p, po); po += p.length }
        for (const idx of colIdxParts) { allIdx.set(idx, io); io += idx.length }
        writeCol1(join(mapDir, 'collision.bin'), allPos, allIdx)
      }

      const report = checkAssets(outDir, mapId)
      atomicWrite(join(mapDir, 'export-report.json'), JSON.stringify({ map: mapId, source: outDir, ...report }, null, 1))
      const newFailed = casc.stats.failed.size - failedBefore
      const newAbsent = casc.stats.absent.size - absentBefore
      console.log(
        `map ${mapId} (${entry.name}): ${placed.length} buildings, ${wdt.groundBlocks.length} ground blocks, `
        + `${wdt.propsByBlock.size} prop blocks, ${colIdxParts.reduce((n, a) => n + a.length, 0) / 3} col tris, `
        + `${report.referenced} files (${report.missing.length} missing), `
        + `casc failed=${newFailed} absent=${newAbsent}, ${Date.now() - mt0} ms`,
      )
      if (report.missing.length) {
        console.error(`  missing:`, report.missing.slice(0, 10))
        process.exitCode = 1
      }
      manifestEntries.push(entry)
    }

    if (manifestEntries.length) updateManifest(outDir, manifestEntries)
    console.log(`done: ${manifestEntries.length} dumped, ${skipped} skipped, ${Date.now() - t0} ms total`)
  } finally {
    casc.close()
  }
}

main()
