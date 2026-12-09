// Route segments that walk through a wall: each segment, lifted to chest height, tested against the steep triangles
// of the dungeon buildings. Door frames and railings count too, so the numbers are an upper bound (a regression
// measure, not ground truth).
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { inflateSync } from 'node:zlib'
import { SegFlag } from './router/types'
import { HIDDEN_TEXTURES } from '../src/hidden'

export interface WallCheckLine { at: number[]; h: number[]; gaps?: number[]; breaks?: number[]; flags?: number[] }

export type V = [number, number, number]
/** Yards over the route's height the segment is tested at: over railings and steps, under door lintels. */
const CHEST = 1.5

export interface Crossing { line: number; point: number; u: number; v: number; h: number; gap: boolean }

type Draw = { start: number; count: number; blend?: number; ceiling?: boolean; liquid?: number; textures: number[] }
export interface Placed { file: string; kind: number; n: number; idx: Uint16Array | Uint32Array; draws: Draw[]; at(i: number): V; texture(d: Draw, t: number): number }
/** The placed buildings of a map, each with its index list and a map-yard position per vertex (scene.ts building()). */
export function placed(dir: string, map: number): Placed[] {
  const list = JSON.parse(readFileSync(join(dir, `i${map}`, 'buildings.json'), 'utf8')) as { placed: [string, number, number, number, number, number, number][] }
  return list.placed.map(([file, x, y, z, turn, scale, kind]) => {
    const raw = inflateSync(readFileSync(join(dir, 'buildings', `${file}.bin`))), buf = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length)
    const n0 = new DataView(buf).getUint32(0, true)
    const h = JSON.parse(Buffer.from(buf, 4, n0).toString()) as { vertices: number; indices: number; draws: Draw[] }
    const at = 4 + Math.ceil(n0 / 4) * 4, n = h.vertices, pos = new Float32Array(buf, at, n * 3), iAt = at + n * 32 + Math.ceil(n / 4) * 4
    const idx = n < 65536 ? new Uint16Array(buf, iAt, h.indices) : new Uint32Array(buf, iAt, h.indices), layer = new Uint8Array(buf, at + n * 32, n)
    const c = Math.cos(turn), s = Math.sin(turn)
    return {
      file, kind, n, idx, draws: h.draws,
      at(i) {
        const px = pos[i * 3]! * scale, py = pos[i * 3 + 1]! * scale, pz = pos[i * 3 + 2]! * scale
        return [px * c + pz * s + x, py + y, -px * s + pz * c + z]
      },
      texture: (d, t) => d.textures[layer[idx[t]!]!] ?? d.textures[0]!,
    }
  })
}

/** Floating pieces left out of the view (floating.ts), by building file: triangle starts in the index list. */
export function floatingOf(dir: string, map: number): Record<string, number[]> {
  const f = join(dir, `i${map}`, 'floating.json')
  return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as Record<string, number[]>) : {}
}

/** Steep (wall) triangles of a map's buildings in map yards, as placed: ceilings, liquids and left-out pieces out. */
export function walls(dir: string, map: number, skip: Record<string, number[]> = floatingOf(dir, map)): V[][] {
  const out: V[][] = []
  for (const b of placed(dir, map)) {
    const cut = new Set(skip[b.file] ?? [])
    for (const d of b.draws) {
      if (d.ceiling || d.liquid) continue
      for (let t = d.start; t < d.start + d.count; t += 3) {
        if (cut.has(t) || HIDDEN_TEXTURES.has(b.texture(d, t))) continue
        const tri = [b.at(b.idx[t]!), b.at(b.idx[t + 1]!), b.at(b.idx[t + 2]!)]
        const nn = cross(sub(tri[1]!, tri[0]!), sub(tri[2]!, tri[0]!)), l = Math.hypot(...nn)
        if (l > 1e-6 && Math.abs(nn[1]) / l < 0.5) out.push(tri)
      }
    }
  }
  return out
}

const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const dot = (a: V, b: V): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

/** Whether the segment p-q passes through one of the triangles (Moller-Trumbore, bounding boxes first). */
export function crosses(p: V, q: V, tris: V[][]): boolean {
  const d = sub(q, p)
  for (const [a, b, c] of tris as [V, V, V][]) {
    if (Math.max(a[0], b[0], c[0]) < Math.min(p[0], q[0]) || Math.min(a[0], b[0], c[0]) > Math.max(p[0], q[0])) continue
    if (Math.max(a[2], b[2], c[2]) < Math.min(p[2], q[2]) || Math.min(a[2], b[2], c[2]) > Math.max(p[2], q[2])) continue
    const e1 = sub(b, a), e2 = sub(c, a), hv = cross(d, e2), det = dot(e1, hv)
    if (Math.abs(det) < 1e-9) continue
    const f = 1 / det, sv = sub(p, a), u = f * dot(sv, hv)
    if (u < 0 || u > 1) continue
    const qv = cross(sv, e1), v = f * dot(d, qv)
    if (v < 0 || u + v > 1) continue
    const t = f * dot(e2, qv)
    if (t > 0 && t < 1) return true
  }
  return false
}

/** Every segment of the lines that crosses a wall; gap marks a segment whose height is interpolated. */
export function crossings(lines: WallCheckLine[], tris: V[][]): Crossing[] {
  const out: Crossing[] = []
  lines.forEach((l, line) => {
    for (let k = 1; k < l.h.length; k++) {
      const p: V = [l.at[k * 2 - 2]!, l.h[k - 1]! + CHEST, l.at[k * 2 - 1]!], q: V = [l.at[k * 2]!, l.h[k]! + CHEST, l.at[k * 2 + 1]!]
      if (crosses(p, q, tris)) {
        const isGap = l.flags ? ((l.flags[k - 1] ?? 0) & SegFlag.Gap) !== 0 : (!!l.gaps?.includes(k) || !!l.gaps?.includes(k - 1) || !!l.breaks?.includes(k))
        out.push({ line, point: k, u: q[0], v: q[2], h: l.h[k]!, gap: isGap })
      }
    }
  })
  return out
}

/** Wall triangles bucketed by BUCKET-yard squares of the map, so a short segment only tests the walls near it. */
const BUCKET = 8
export interface WallIndex { around(u0: number, v0: number, u1: number, v1: number): V[][] }
export function wallIndex(tris: V[][]): WallIndex {
  const cells = new Map<number, V[][]>()
  const cell = (x: number): number => Math.floor(x / BUCKET)
  const key = (a: number, b: number): number => a * 100000 + b
  for (const t of tris) {
    const u0 = cell(Math.min(t[0]![0], t[1]![0], t[2]![0])), u1 = cell(Math.max(t[0]![0], t[1]![0], t[2]![0]))
    const v0 = cell(Math.min(t[0]![2], t[1]![2], t[2]![2])), v1 = cell(Math.max(t[0]![2], t[1]![2], t[2]![2]))
    for (let a = u0; a <= u1; a++) for (let b = v0; b <= v1; b++) {
      const list = cells.get(key(a, b))
      if (list) list.push(t)
      else cells.set(key(a, b), [t])
    }
  }
  return {
    around(u0, v0, u1, v1) {
      const out = new Set<V[]>()
      for (let a = cell(Math.min(u0, u1)); a <= cell(Math.max(u0, u1)); a++)
        for (let b = cell(Math.min(v0, v1)); b <= cell(Math.max(v0, v1)); b++) for (const t of cells.get(key(a, b)) ?? []) out.add(t)
      return [...out]
    },
  }
}
