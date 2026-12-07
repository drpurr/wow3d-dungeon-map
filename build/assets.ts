// Every file the viewer will load for a dungeon, found by following the references in Twinmap's output
// (shared/buildings.ts, shared/props.ts), and which of them are missing from the export.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { inflateSync } from 'node:zlib'

const COPY = 15 // floats per prop copy (shared/props.ts)

const head = <T>(b: Buffer): T => JSON.parse(b.toString('utf8', 4, 4 + b.readUInt32LE(0))) as T
const texPath = (id: number, kind: string): string => `buildings/tex/${id}.${kind === 'png' ? 'png' : 'bin'}`

function walk(dir: string, root: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, root, out)
    else out.push(relative(root, p))
  }
}

export function checkAssets(work: string, map: number): { files: string[]; missing: string[]; referenced: number; largest: { path: string; bytes: number } } {
  const want = new Set<string>(), missing: string[] = []
  const need = (path: string): Buffer | null => {
    want.add(path)
    const p = join(work, path)
    if (!existsSync(p)) {
      missing.push(path)
      return null
    }
    return readFileSync(p)
  }
  // the dungeon's own folder whole: lists, ground, heights, route, spawns
  const own: string[] = []
  walk(join(work, `i${map}`), work, own)
  own.forEach((p) => want.add(p))

  const placed = JSON.parse(need(`i${map}/buildings.json`)?.toString() ?? '{"placed":[]}') as { placed: [string][] }
  if (!placed.placed.length) missing.push(`i${map}/buildings.json: no buildings placed`)
  for (const file of new Set(placed.placed.map((p) => p[0]))) {
    const b = need(`buildings/${file}.bin`)
    if (!b) continue
    for (const d of head<{ draws: { kind: string; textures: number[] }[] }>(inflateSync(b)).draws) if (d.kind !== 'none') for (const t of d.textures) need(texPath(t, d.kind))
  }

  const props = JSON.parse(need(`i${map}/props.json`)?.toString() ?? '{"blocks":[]}') as { blocks: string[] }
  const models = new Set<number>()
  for (const block of props.blocks) {
    const raw = need(`i${map}/props/${block}.bin`)
    if (!raw) continue
    const b = inflateSync(raw)
    let at = 4
    for (let n = b.readUInt32LE(0); n > 0; n--) {
      const file = b.readUInt32LE(at), copies = b.readUInt32LE(at + 4)
      models.add(file)
      at += 8 + copies * COPY * 4
    }
  }
  for (const file of models) {
    const b = need(`buildings/m2/${file}.bin`)
    if (!b) continue
    for (const p of head<{ pieces: { texture: number; kind: string }[] }>(inflateSync(b)).pieces) if (p.kind !== 'none' && p.texture) need(texPath(p.texture, p.kind))
  }

  const files = [...want].filter((p) => existsSync(join(work, p)))
  const largest = files.map((path) => ({ path, bytes: statSync(join(work, path)).size })).sort((a, b) => b.bytes - a.bytes)[0] ?? { path: '', bytes: 0 }
  return { files, missing, referenced: want.size, largest }
}
