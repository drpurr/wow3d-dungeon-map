/** Modern WDT (MPHD/MAID/MODF) + split ADTs -> heights/, levels/6/, ground/, ground.json, props.json, props/<block>.bin
 * (read by src/scene.ts loadDungeon, groundPile, groundBlock and build/geometry.ts terrain/props). */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { decodeGroundDxt1, type TexKind } from './blp'
import type { CascReader } from './casc'

export interface PlacedWmo { file: string; x: number; y: number; z: number; turn: number; scale: number; kind: number }
export interface PlacedProp { modelFdid: number; matrix12: number[] }
export interface WdtResult {
  wmos: PlacedWmo[]
  propsByBlock: Map<string, PlacedProp[]>
  groundBlocks: [number, number][]
}

const SIDE = 129, CELLS = 128, PIECES = 16, MIX = 1024, HOLE = 0x80, NONE = -32768
const HALF_MAP = 32 * (1600 / 3) // WDT global MODF coordinates are centered at (0,0); ADT MODF uses [0..34133.33]
const DEG = Math.PI / 180
/** shortcut: yaw offset derived from noggit's placement (dir.y - 90 on (x, z, -y) model axes), not yet checked
 * against raw data; compare 108483's turn in public/data/i36/buildings.json (1.55334) and fix here if off. */
const YAW_OFFSET = -180

/** Chunks of a file, all of each tag in order (tags as stored, reversed). */
function chunks(b: Buffer, from = 0, to = b.length): [string, Buffer][] {
  const out: [string, Buffer][] = []
  for (let at = from; at + 8 <= to;) {
    const end = at + 8 + b.readUInt32LE(at + 4)
    if (end > to) break
    out.push([b.toString('latin1', at, at + 4), b.subarray(at + 8, end)])
    at = end
  }
  return out
}
const first = (list: [string, Buffer][], tag: string): Buffer | undefined => list.find(([t]) => t === tag)?.[1]
const deflated = (path: string, data: Buffer): void => {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, deflateSync(data))
}
const i16 = (h: number): number => (Number.isFinite(h) ? Math.max(-32767, Math.min(32767, Math.round(h * 4))) : NONE)
const liquidKind = (id: number): number => {
  // shortcut: LiquidType ids 1..20 by their basic type (water/ocean, magma, slime) as in wmo.ts; read LiquidType DB2 for custom ids
  const basic = id > 0 && id <= 20 ? (id - 1) & 3 : 0
  return basic === 3 ? 3 : basic === 2 ? 2 : 1
}

/** View-space 3x4 column-major transform of an ADT/WDT placement (pos already u, h, v; rotation degrees). */
function placement(b: Buffer, at: number, scale: number): number[] {
  const rx = b.readFloatLE(at + 12) * DEG, ry = (b.readFloatLE(at + 16) + YAW_OFFSET) * DEG, rz = b.readFloatLE(at + 20) * DEG
  // m2.ts already writes vertices in view axes [-y, z, -x], so rotate from identity basis directly
  const axes = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
  const rotY = (p: number[]): number[] => [Math.cos(ry) * p[0]! + Math.sin(ry) * p[2]!, p[1]!, -Math.sin(ry) * p[0]! + Math.cos(ry) * p[2]!]
  const rotX = (p: number[], a: number): number[] => [p[0]!, Math.cos(a) * p[1]! - Math.sin(a) * p[2]!, Math.sin(a) * p[1]! + Math.cos(a) * p[2]!]
  const rotZ = (p: number[], a: number): number[] => [Math.cos(a) * p[0]! - Math.sin(a) * p[1]!, Math.sin(a) * p[0]! + Math.cos(a) * p[1]!, p[2]!]
  const m = axes.flatMap((c) => rotY(rotZ(rotX(c, rx), -rz)).map((x) => x * scale))
  return [...m, b.readFloatLE(at), b.readFloatLE(at + 4), b.readFloatLE(at + 8)]
}

/** MODF entries (64 B) with a FileDataID name (flag 0x8 or modern WDT). */
function modf(b: Buffer, kind: number, seen: Set<number>, fromWdt: boolean, out: PlacedWmo[]): void {
  const shift = fromWdt ? HALF_MAP : 0
  for (let at = 0; at + 64 <= b.length; at += 64) {
    const fdid = b.readUInt32LE(at), unique = b.readUInt32LE(at + 4), flags = b.readUInt16LE(at + 56)
    if (!fdid || !(fromWdt || flags & 0x8) || seen.has(unique)) continue
    seen.add(unique)
    out.push({
      file: String(fdid), x: b.readFloatLE(at + 8) + shift, y: b.readFloatLE(at + 12), z: b.readFloatLE(at + 16) + shift,
      turn: (b.readFloatLE(at + 24) + YAW_OFFSET) * DEG, scale: flags & 0x4 ? b.readUInt16LE(at + 62) / 1024 : 1, kind,
    })
  }
}

/** Alpha map of one layer as 64x64 bytes. */
function alpha(mcal: Buffer, at: number, compressed: boolean, big: boolean): Uint8Array {
  const out = new Uint8Array(4096)
  if (compressed) {
    for (let o = 0; o < 4096 && at < mcal.length;) {
      const c = mcal[at++]!, n = c & 0x7f
      if (c & 0x80) out.fill(mcal[at++] ?? 0, o, Math.min(4096, o + n))
      else mcal.copy(out, o, at, Math.min(at + n, mcal.length, at + 4096 - o)), (at += n)
      o += n
    }
  } else if (big) mcal.copy(out, 0, at, Math.min(at + 4096, mcal.length))
  // shortcut: 4-bit maps skip the "fix last row/column" step (MCNK flag 0x8000), edges may seam by one texel
  else for (let i = 0; i < 2048 && at + i < mcal.length; i++) out[i * 2] = (mcal[at + i]! & 15) * 17, out[i * 2 + 1] = (mcal[at + i]! >> 4) * 17
  return out
}

function heightsAndLevels(root: Buffer, file: string, mapDir: string, c: number, r: number): boolean {
  const heights = new Int16Array(SIDE * SIDE).fill(NONE), water = new Int16Array(SIDE * SIDE).fill(NONE), kinds = new Uint8Array(CELLS * CELLS)
  const top = chunks(root)
  let n = 0
  for (const [tag, k] of top) {
    if (tag !== 'KNCM' || k.length < 128) continue
    const ix = n % 16, iy = Math.floor(n / 16)
    n++
    const flags = k.readUInt32LE(0), base = k.readFloatLE(112)
    const mcvt = first(chunks(k, 128), 'TVCM')
    if (mcvt && mcvt.length >= 145 * 4)
      for (let j = 0; j <= 8; j++)
        for (let i = 0; i <= 8; i++) heights[(iy * 8 + j) * SIDE + ix * 8 + i] = i16(base + mcvt.readFloatLE((j * 17 + i) * 4))
    for (let j = 0; j < 8; j++)
      for (let i = 0; i < 8; i++) {
        const hole = flags & 0x10000 ? (k[20 + j]! >> i) & 1 : (k.readUInt16LE(60) >> ((j >> 1) * 4 + (i >> 1))) & 1
        if (hole) {
          const cell = (iy * 8 + j) * CELLS + ix * 8 + i
          kinds[cell] = (kinds[cell] ?? 0) | HOLE
        }
      }
  }
  if (!n) throw new Error(`${file}: no MCNK chunks`)

  const mh2o = first(top, 'O2HM')
  for (let ch = 0; mh2o && ch < 256 && ch * 12 + 12 <= mh2o.length; ch++) {
    const ix = ch % 16, iy = Math.floor(ch / 16), inst = mh2o.readUInt32LE(ch * 12), layers = mh2o.readUInt32LE(ch * 12 + 4)
    for (let l = 0; inst && l < layers; l++) {
      const at = inst + l * 24
      if (at + 24 > mh2o.length) break
      const type = mh2o.readUInt16LE(at), lvf = mh2o.readUInt16LE(at + 2)
      const min = mh2o.readFloatLE(at + 4), max = mh2o.readFloatLE(at + 8)
      const x0 = mh2o[at + 12]!, y0 = mh2o[at + 13]!, w = mh2o[at + 14]!, h = mh2o[at + 15]!
      const exists = mh2o.readUInt32LE(at + 16), verts = mh2o.readUInt32LE(at + 20)
      // Ocean (type 2), LVF 2 (depth-only), and flat surfaces (min == max) carry no heightmap; vertex data may hold u8 depths
      const hasHeights = verts !== 0 && lvf !== 2 && type !== 2 && Math.abs(max - min) > 1e-4
        && verts + (w + 1) * (h + 1) * 4 <= mh2o.length
      const heightAt = (vx: number, vy: number): number => {
        if (!hasHeights) return min
        const v = mh2o.readFloatLE(verts + (vy * (w + 1) + vx) * 4)
        return Number.isFinite(v) && v >= min - 1 && v <= max + 1 ? v : min
      }
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const bit = y * w + x
          if (exists && !((mh2o[exists + (bit >> 3)] ?? 0) & (1 << (bit & 7)))) continue
          const cell = (iy * 8 + y0 + y) * CELLS + ix * 8 + x0 + x
          if (cell < CELLS * CELLS) kinds[cell] = (kinds[cell]! & HOLE) | liquidKind(type)
          for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
            const g = (iy * 8 + y0 + y + dy) * SIDE + ix * 8 + x0 + x + dx
            if (g < SIDE * SIDE) water[g] = i16(heightAt(x + dx, y + dy))
          }
        }
    }
  }
  deflated(join(mapDir, 'heights', String(c), `${r}.bin`), Buffer.from(heights.buffer))
  deflated(join(mapDir, 'levels', '6', String(c), `${r}.bin`), Buffer.concat([Buffer.from(heights.buffer), Buffer.from(water.buffer), Buffer.from(kinds)]))
  return heights.some((v) => v !== NONE && v !== 0) || water.some((v) => v !== NONE)
}

/** One tile's ground layers and mixes; adds usable textures to the pile. */
function ground(casc: CascReader, tex: Buffer, mapDir: string, c: number, r: number, big: boolean, pile: Map<number, Buffer[] | null>): void {
  const top = chunks(tex), mdid = first(top, 'DIDM'), fdids = mdid ? Array.from({ length: mdid.length >> 2 }, (_, i) => mdid.readUInt32LE(i * 4)) : []
  const usable = (f: number): boolean => {
    if (!pile.has(f)) {
      const raw = f ? casc.read(f) : null
      pile.set(f, raw ? decodeGroundDxt1(raw) : null)
    }
    return !!pile.get(f)
  }
  const local: number[] = [], layers = new Uint8Array(PIECES * PIECES * 4).fill(255), mix = new Uint8Array(MIX * MIX * 4)
  let n = 0
  for (const [tag, k] of top) {
    if (tag !== 'KNCM') continue
    const ix = n % 16, iy = Math.floor(n / 16), piece = n++
    const sub = chunks(k), mcly = first(sub, 'YLCM'), mcal = first(sub, 'LACM')
    for (let l = 0; mcly && l < 4 && l * 16 + 16 <= mcly.length; l++) {
      const f = fdids[mcly.readUInt32LE(l * 16)] ?? 0, flags = mcly.readUInt32LE(l * 16 + 4)
      if (!usable(f)) continue
      let slot = local.indexOf(f)
      if (slot < 0) {
        if (local.length >= 255) continue
        slot = local.push(f) - 1
      }
      layers[piece * 4 + l] = slot
      if (l === 0 || !mcal || !(flags & 0x100)) continue
      const a = alpha(mcal, mcly.readUInt32LE(l * 16 + 8), !!(flags & 0x200), big)
      for (let y = 0; y < 64; y++)
        for (let x = 0; x < 64; x++) mix[((iy * 64 + y) * MIX + ix * 64 + x) * 4 + l - 1] = a[y * 64 + x]!
    }
  }
  const head = Buffer.alloc(2 + local.length * 4)
  head[0] = 1
  head[1] = local.length
  local.forEach((f, i) => head.writeUInt32LE(f, 2 + i * 4))
  deflated(join(mapDir, 'ground', String(c), `${r}.bin`), Buffer.concat([head, Buffer.from(layers), Buffer.from(mix)]))
}

export function exportWdtAndAdts(casc: CascReader, wdtFdid: number, mapDir: string, _texCache: Map<number, TexKind>): WdtResult {
  const wdt = casc.read(wdtFdid)
  if (!wdt) throw new Error(`WDT ${wdtFdid} unreadable`)
  const top = chunks(wdt), mphd = first(top, 'DHPM'), maid = first(top, 'DIAM'), wdtModf = first(top, 'FDOM')
  const flags = mphd?.readUInt32LE(0) ?? 0
  const result: WdtResult = { wmos: [], propsByBlock: new Map(), groundBlocks: [] }
  const seenWmo = new Set<number>(), seenProp = new Set<number>()
  // modern WDTs name the root WMO by FileDataID
  if (wdtModf) modf(wdtModf, 2, seenWmo, true, result.wmos)

  const pile = new Map<number, Buffer[] | null>()
  let anyNonZeroTerrain = false
  for (let i = 0; maid && i < 4096 && i * 32 + 32 <= maid.length; i++) {
    const rootId = maid.readUInt32LE(i * 32), objId = maid.readUInt32LE(i * 32 + 4), texId = maid.readUInt32LE(i * 32 + 12)
    const c = i % 64, r = Math.floor(i / 64)
    const root = rootId ? casc.read(rootId) : null
    if (!root) continue
    if (heightsAndLevels(root, `ADT ${rootId}`, mapDir, c, r)) anyNonZeroTerrain = true
    result.groundBlocks.push([c, r])

    const obj = objId ? casc.read(objId) : null
    if (obj) {
      const parts = chunks(obj), objModf = first(parts, 'FDOM'), mddf = first(parts, 'FDDM')
      if (objModf) modf(objModf, 0, seenWmo, false, result.wmos)
      for (let at = 0; mddf && at + 36 <= mddf.length; at += 36) {
        const model = mddf.readUInt32LE(at), unique = mddf.readUInt32LE(at + 4), pf = mddf.readUInt16LE(at + 34)
        // shortcut: MMDX filename entries (no 0x40 flag) are skipped; modern ADTs use FileDataIDs
        if (!model || !(pf & 0x40) || seenProp.has(unique)) continue
        seenProp.add(unique)
        const key = `${c}-${r}`
        if (!result.propsByBlock.has(key)) result.propsByBlock.set(key, [])
        result.propsByBlock.get(key)!.push({ modelFdid: model, matrix12: placement(mddf, at + 8, mddf.readUInt16LE(at + 32) / 1024) })
      }
    }

    const tex = texId ? casc.read(texId) : null
    if (tex) ground(casc, tex, mapDir, c, r, !!(flags & 0x84), pile)
  }

  const used = [...pile].filter((e): e is [number, Buffer[]] => !!e[1])
  if (used.length) {
    writeFileSync(join(mapDir, 'ground.json'), JSON.stringify({ format: 1, textures: used.map(([f]) => f) }))
    // level by level: every texture's level 0, then every texture's level 1, ... (src/scene.ts pileLevel)
    deflated(join(mapDir, 'ground', 'textures.bin'), Buffer.concat(Array.from({ length: 9 }, (_, l) => used.map(([, lv]) => lv[l]!)).flat()))
  } else if (!anyNonZeroTerrain && result.wmos.length > 0) {
    // Discard blank flat h=0 untextured editor placeholder ADT grids underneath WMO dungeons (e.g. Hall of Thanes, Razorfen Downs)
    for (const sub of ['heights', 'levels', 'ground']) rmSync(join(mapDir, sub), { recursive: true, force: true })
    result.groundBlocks = []
  }
  return result
}

/** props.json and props/<block>.bin: u32 models, then per model u32 fdid, u32 copies, copies x 15 f32 (matrix12 + 3 spare). */
export function writeProps(mapDir: string, propsByBlock: Map<string, PlacedProp[]>): void {
  for (const [block, list] of propsByBlock) {
    const byModel = new Map<number, number[][]>()
    for (const p of list) byModel.set(p.modelFdid, [...(byModel.get(p.modelFdid) ?? []), p.matrix12])
    const parts: Buffer[] = [Buffer.alloc(4)]
    parts[0]!.writeUInt32LE(byModel.size)
    for (const [fdid, copies] of byModel) {
      const head = Buffer.alloc(8)
      head.writeUInt32LE(fdid)
      head.writeUInt32LE(copies.length, 4)
      parts.push(head, Buffer.from(Float32Array.from(copies.flatMap((m) => [...m, 0, 0, 0])).buffer))
    }
    deflated(join(mapDir, 'props', `${block}.bin`), Buffer.concat(parts))
  }
  mkdirSync(mapDir, { recursive: true })
  writeFileSync(join(mapDir, 'props.json'), JSON.stringify({ format: 3, blocks: [...propsByBlock.keys()] }))
}
