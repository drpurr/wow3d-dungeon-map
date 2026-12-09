// Twinmap-free collision importer: locally dumped WMO group files (MOGP) or Wavefront .obj -> COL1 collision.bin
// (read by build/geometry.ts). Usage: build/extract.ts converts .cache/dumps/i<map>/ automatically.
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'

export interface Placement { x: number; y: number; z: number; turn: number; scale: number }
export interface Collision { positions: Float32Array; indices: Uint32Array }

const F_DETAIL = 0x04, F_COLLISION = 0x08, F_RENDER = 0x20, COLLISION_ONLY = 0xff

/** Keep collision-only, explicit collision, and solid non-detail render faces. */
export const collidable = (flags: number, material: number): boolean =>
  material === COLLISION_ONLY || (flags & F_COLLISION) !== 0 || (flags & (F_RENDER | F_DETAIL)) === F_RENDER

/** Chunks of a buffer; tags stay as stored on disk (reversed, e.g. 'PGOM'). */
function* chunks(b: Buffer, from = 0, to = b.length): Generator<{ tag: string; data: Buffer }> {
  for (let at = from; at + 8 <= to;) {
    const size = b.readUInt32LE(at + 4), end = at + 8 + size
    if (end > to) throw new Error(`truncated chunk ${b.toString('latin1', at, at + 4)} at ${at}`)
    yield { tag: b.toString('latin1', at, at + 4), data: b.subarray(at + 8, end) }
    at = end
  }
}

/** One WMO group file's collidable triangles in the model's local view axes [u, h, v]. */
export function wmoGroupCollision(file: Buffer): Collision {
  const g = [...chunks(file)].find((c) => c.tag === 'PGOM')
  if (!g) throw new Error('no MOGP chunk (not a WMO group file)')
  let verts: Float32Array | undefined, tris: Uint16Array | undefined
  const flags: number[] = [], materials: number[] = []
  for (const c of chunks(g.data, 68)) { // MOGP header is 68 bytes
    const d = c.data
    if (c.tag === 'TVOM') verts = new Float32Array(d.buffer.slice(d.byteOffset, d.byteOffset + d.length))
    if (c.tag === 'IVOM') tris = new Uint16Array(d.buffer.slice(d.byteOffset, d.byteOffset + d.length))
    if (c.tag === 'YPOM') for (let at = 0; at + 2 <= d.length; at += 2) flags.push(d[at]!), materials.push(d[at + 1]!)
    if (c.tag === '2YPM') for (let at = 0; at + 4 <= d.length; at += 4) {
      flags.push(d.readUInt16LE(at))
      const m = d.readUInt16LE(at + 2)
      materials.push(m === 0xffff ? COLLISION_ONLY : m)
    }
  }
  if (!verts || !tris) throw new Error('WMO group without MOVT/MOVI')
  const n = verts.length / 3, positions = new Float32Array(n * 3)
  // file x north, y west, z up -> view u = -y, h = z, v = -x (same axes as the exported buildings)
  for (let i = 0; i < n; i++) positions.set([-verts[i * 3 + 1]!, verts[i * 3 + 2]!, -verts[i * 3]!], i * 3)
  const keep: number[] = []
  for (let t = 0; t + 2 < tris.length; t += 3) {
    const f = t / 3
    if (f < flags.length && !collidable(flags[f]!, materials[f]!)) continue
    if (tris[t]! >= n || tris[t + 1]! >= n || tris[t + 2]! >= n) throw new Error(`MOVI index out of range at ${t}`)
    keep.push(tris[t]!, tris[t + 1]!, tris[t + 2]!)
  }
  return { positions, indices: Uint32Array.from(keep) }
}

/** Places local [u, h, v] points like build/geometry.ts places buildings; a negative scale mirrors winding. */
export function place(local: Float32Array, p: Placement): Float32Array {
  const c = Math.cos(p.turn) * p.scale, s = Math.sin(p.turn) * p.scale, out = new Float32Array(local.length)
  for (let k = 0; k < local.length; k += 3) {
    const px = local[k]!, pz = local[k + 2]!
    out[k] = p.x + px * c + pz * s
    out[k + 1] = p.y + local[k + 1]! * p.scale
    out[k + 2] = p.z - px * s + pz * c
  }
  return out
}

function merge(parts: Collision[]): Collision {
  const nv = parts.reduce((n, p) => n + p.positions.length, 0), ni = parts.reduce((n, p) => n + p.indices.length, 0)
  const positions = new Float32Array(nv), indices = new Uint32Array(ni)
  let v = 0, i = 0
  for (const p of parts) {
    positions.set(p.positions, v)
    for (const x of p.indices) indices[i++] = x + v / 3
    v += p.positions.length
  }
  return { positions, indices }
}

export function importWmoCollision(wmoGroupFiles: string[], placement: Placement): Collision {
  const parts = wmoGroupFiles.map((f) => {
    try {
      const g = wmoGroupCollision(readFileSync(f))
      const indices = placement.scale < 0 ? g.indices.map((_, k, a) => a[k - (k % 3) + [0, 2, 1][k % 3]!]!) : g.indices
      return { positions: place(g.positions, placement), indices }
    } catch (e) { throw new Error(`${f}: ${(e as Error).message}`) }
  })
  return merge(parts)
}

/** Wavefront .obj (v / f only; polygons fanned, negative indices allowed). Coordinates taken as map [u, h, v]. */
export function importObjCollision(objPath: string): Collision {
  const pos: number[] = [], idx: number[] = []
  readFileSync(objPath, 'utf8').split('\n').forEach((line, n) => {
    const w = line.trim().split(/\s+/)
    if (w[0] === 'v') {
      const p = w.slice(1, 4).map(Number)
      if (p.length < 3 || !p.every(Number.isFinite)) throw new Error(`${objPath}:${n + 1}: bad vertex`)
      pos.push(...p)
    } else if (w[0] === 'f') {
      const count = pos.length / 3
      const f = w.slice(1).map((t) => { const i = parseInt(t, 10); return i < 0 ? count + i : i - 1 })
      if (f.length < 3 || f.some((i) => !(i >= 0 && i < count))) throw new Error(`${objPath}:${n + 1}: bad face`)
      for (let k = 1; k + 1 < f.length; k++) idx.push(f[0]!, f[k]!, f[k + 1]!)
    }
  })
  return { positions: Float32Array.from(pos), indices: Uint32Array.from(idx) }
}

/** COL1: deflate(uint32 headerLen, JSON header padded to 4, Float32 positions, Uint32 indices). Atomic write. */
export function writeCol1(outPath: string, positions: Float32Array, indices: Uint32Array): void {
  if (positions.length % 3 || indices.length % 3) throw new Error('positions and indices must be triples')
  const json = Buffer.from(JSON.stringify({ magic: 'COL1', vertices: positions.length / 3, indices: indices.length }))
  const headLen = 4 + Math.ceil(json.length / 4) * 4, head = Buffer.alloc(headLen)
  head.writeUInt32LE(json.length, 0)
  json.copy(head, 4)
  const body = Buffer.concat([head, Buffer.from(positions.buffer, positions.byteOffset, positions.byteLength), Buffer.from(indices.buffer, indices.byteOffset, indices.byteLength)])
  writeFileSync(`${outPath}.tmp`, deflateSync(body))
  renameSync(`${outPath}.tmp`, outPath)
}
