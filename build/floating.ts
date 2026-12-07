// Building pieces that float over the route: parts of the mesh joined to nothing else (BRD's beams over the Magmus
// hall, the ring over the prison) that hide the way under them. Left out of the view and the wall test.
import { HIDDEN_TEXTURES } from '../src/hidden'
import { placed, type V } from './walls'

/** A piece must clear the route under it by this many yards, and nothing may stand within CARRY over or on it. */
const CLEAR = 6, CARRY = 3
/** Smaller pieces are trim, not worth the risk. */
const MIN_VERTS = 20

export interface Piece { file: string; verts: number; lo: V; hi: V; under: number; tris: number[] }

/**
 * Points are [u, v, h]. route: points the way walks (sampled along its segments); carried: everything that stands somewhere (route points,
 * stops, spawns). A piece goes if route runs under it and nothing stands on it, so bridges and stands stay.
 */
export function floating(dir: string, map: number, route: V[], carried: V[]): Piece[] {
  const out: Piece[] = []
  for (const b of placed(dir, map)) {
    if (b.kind !== 2) continue // shortcut: only dungeon buildings (placed once each); a repeated prop building is not split
    const par = Int32Array.from({ length: b.n }, (_, i) => i)
    const find = (a: number): number => {
      while (par[a] !== a) a = par[a] = par[par[a]!]!
      return a
    }
    const join = (a: number, c: number): void => {
      a = find(a)
      c = find(c)
      if (a !== c) par[a] = c
    }
    const used = new Uint8Array(b.n), tris: number[] = []
    for (const d of b.draws) {
      if (d.ceiling || d.liquid) continue
      for (let t = d.start; t < d.start + d.count; t += 3) {
        if (HIDDEN_TEXTURES.has(b.texture(d, t))) continue
        const [i, j, k] = [b.idx[t]!, b.idx[t + 1]!, b.idx[t + 2]!]
        join(i, j)
        join(i, k)
        used[i] = used[j] = used[k] = 1
        tris.push(t)
      }
    }
    // the export splits vertices at texture seams: points at the same place are one
    const pts: V[] = new Array(b.n), seen = new Map<string, number>()
    for (let i = 0; i < b.n; i++) {
      if (!used[i]) continue
      const p = (pts[i] = b.at(i)), key = p.map((x) => Math.round(x * 4)).join()
      const o = seen.get(key)
      if (o === undefined) seen.set(key, i)
      else join(i, o)
    }
    const pieces = new Map<number, Piece>()
    for (let i = 0; i < b.n; i++) {
      if (!used[i]) continue
      const r = find(i), p = pts[i]!
      let e = pieces.get(r)
      if (!e) pieces.set(r, (e = { file: b.file, verts: 0, lo: [...p], hi: [...p], under: 0, tris: [] }))
      e.verts++
      for (let a = 0; a < 3; a++) ((e.lo[a] = Math.min(e.lo[a]!, p[a]!)), (e.hi[a] = Math.max(e.hi[a]!, p[a]!)))
    }
    const shell = [...pieces.values()].reduce((a, c) => (c.verts > a.verts ? c : a))
    const inside = (e: Piece, p: V): boolean => p[0] >= e.lo[0] && p[0] <= e.hi[0] && p[1] >= e.lo[2] && p[1] <= e.hi[2]
    const gone = new Set<Piece>()
    for (const e of pieces.values()) {
      if (e === shell || e.verts < MIN_VERTS) continue
      e.under = route.filter((p) => inside(e, p) && p[2] <= e.lo[1] - CLEAR).length
      if (!e.under || carried.some((p) => inside(e, p) && p[2] >= e.lo[1] - 1 && p[2] <= e.hi[1] + CARRY)) continue
      gone.add(e)
      out.push(e)
    }
    for (const t of tris) {
      const e = pieces.get(find(b.idx[t]!))
      if (e && gone.has(e)) e.tris.push(t)
    }
  }
  return out
}
