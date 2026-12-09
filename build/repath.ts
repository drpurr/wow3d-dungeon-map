// Re-paths route segments that walk through a wall or over no floor: a grid search over the floor model (floors.ts)
// that refuses steps through a wall (walls.ts), then the found path cut back to the fewest straight pieces that are
// still clear. Twinmap draws long straight segments (BRD up to 158 yd) that cut corners through rooms.
import type { Surfaces } from './floors'
import type { RouteLine } from './route'
import { crosses, type WallIndex } from './walls'

/** Grid step and how far from the drawn segment the search may go, in yards. */
const GRID = 2, CORRIDOR = 20
/** A stretch with no height (a gap) may search this wide, for a way down that is not on the drawn line (BRD's ramp
 * below Angerforge's stairs), but not a walk over DETOUR times the straight length. */
const WIDE = 60, DETOUR = 6
/** Walls are tested at chest height over the path, as build/walls.ts crossings(). */
const CHEST = 1.5
/** A straight piece needs a floor within this many yards of its height at every yard. */
const ON_FLOOR = 2
/** Search size cap per segment, so a hopeless segment cannot stall the extract. */
const MAX_NODES = 200000
/** Tight areas: a point with a wall nearer than TIGHT at chest height moves up to MOVE yards (on a STEP grid, on its
 * own floor within KEEP_LEVEL) to where the nearest wall is farthest: the middle of a corridor, doorway or stair.
 * The drawn route is a reference, not a requirement. A segment that passes nearer than TIGHT gets a point there. */
const TIGHT = 3, MOVE = 3, STEP = 0.5, KEEP_LEVEL = 0.75
/** An added point stays END yards from the segment's ends; ROUNDS of adding and moving at most. */
const END = 1.5, ROUNDS = 3

type N = [number, number, number] // u, v, h

export function repath(line: RouteLine, s: Surfaces, walls: WallIndex, climb: (yards: number) => number): number {
  const blocked = (a: N, b: N): boolean => crosses([a[0], a[2] + CHEST, a[1]], [b[0], b[2] + CHEST, b[1]], walls.around(a[0], a[1], b[0], b[1]))
  const onFloor = (a: N, b: N): boolean => {
    const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1])))
    for (let i = 1; i < steps; i++) {
      const t = i / steps, h = a[2] + (b[2] - a[2]) * t
      if (!s.at(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t).some((z) => Math.abs(z - h) <= ON_FLOOR)) return false
    }
    return true
  }
  const clear = (a: N, b: N): boolean => !blocked(a, b) && onFloor(a, b)

  const search = (p: N, q: N, corridor = CORRIDOR): N[] | null => {
    const snap = (x: number): number => Math.round(x / GRID) * GRID
    const du = q[0] - p[0], dv = q[1] - p[1], len2 = du * du + dv * dv
    const inCorridor = (u: number, v: number): boolean => {
      const t = len2 ? Math.max(0, Math.min(1, ((u - p[0]) * du + (v - p[1]) * dv) / len2)) : 0
      return Math.hypot(u - p[0] - du * t, v - p[1] - dv * t) <= corridor
    }
    const nearest = (list: number[], h: number): number | null => list.reduce<number | null>((a, z) => (Math.abs(z - h) <= climb(GRID) && (a === null || Math.abs(z - h) < Math.abs(a - h)) ? z : a), null)
    const sh = nearest(s.at(snap(p[0]), snap(p[1])), p[2])
    if (sh === null) return null
    const key = (n: N): string => `${n[0]},${n[1]},${Math.round(n[2] * 2)}`
    const start: N = [snap(p[0]), snap(p[1]), sh], parent = new Map<string, N | null>([[key(start), null]]), queue = [start]
    for (let qi = 0; qi < queue.length && queue.length < MAX_NODES; qi++) {
      const n = queue[qi]!
      if (Math.hypot(n[0] - q[0], n[1] - q[1]) <= GRID * 1.5 && Math.abs(n[2] - q[2]) <= climb(GRID)) {
        const out: N[] = []
        for (let x: N | null | undefined = n; x; x = parent.get(key(x))) out.push(x)
        return out.reverse()
      }
      for (const [a, b] of [[GRID, 0], [-GRID, 0], [0, GRID], [0, -GRID], [GRID, GRID], [GRID, -GRID], [-GRID, GRID], [-GRID, -GRID]] as const) {
        const u = n[0] + a, v = n[1] + b
        if (!inCorridor(u, v)) continue
        for (const h of s.at(u, v)) {
          const m: N = [u, v, h]
          if (Math.abs(h - n[2]) > climb(Math.hypot(a, b)) || parent.has(key(m)) || blocked(n, m)) continue
          parent.set(key(m), n)
          queue.push(m)
        }
      }
    }
    return null
  }

  // the found path cut to the fewest straight pieces that stay clear, between the segment's own ends
  const simplify = (p: N, path: N[], q: N): N[] => {
    const pts = [...path, q], out: N[] = []
    let cur = p, i = 0
    while (i < pts.length - 1) {
      let j = pts.length - 1
      while (j > i && !clear(cur, pts[j]!)) j--
      if (j === pts.length - 1) break
      const next = j > i ? j : i + 1
      if (next === pts.length - 1) break
      out.push(pts[next]!)
      cur = pts[next]!
      i = next
    }
    return out
  }

  const at: number[] = [line.at[0]!, line.at[1]!], h: number[] = [line.h[0]!], gaps: number[] = line.gaps.includes(0) ? [0] : []
  let changed = 0
  for (let k = 1; k < line.h.length; k++) {
    const p: N = [line.at[k * 2 - 2]!, line.at[k * 2 - 1]!, line.h[k - 1]!], q: N = [line.at[k * 2]!, line.at[k * 2 + 1]!, line.h[k]!]
    const known = !line.gaps.includes(k - 1) && !line.gaps.includes(k)
    if (known && !clear(p, q)) {
      const found = search(p, q) ?? search(p, q, WIDE) ?? search(p, q, WIDE * 2)
      if (found) {
        for (const [u, v, z] of simplify(p, found, q)) (at.push(u, v), h.push(Math.round(z * 10) / 10))
        changed++
      }
    }
    if (known === false && !line.gaps.includes(k - 1)) {
      // a gap run from known k - 1 to the next known point b: walk it if a way exists, dropping the guessed heights
      let b = k
      while (b < line.h.length && line.gaps.includes(b)) b++
      if (b < line.h.length) {
        const end: N = [line.at[b * 2]!, line.at[b * 2 + 1]!, line.h[b]!], straight = Math.hypot(end[0] - p[0], end[1] - p[1])
        const found = search(p, end) ?? search(p, end, WIDE) ?? search(p, end, WIDE * 2)
        if (found && found.length * GRID <= DETOUR * Math.max(straight, GRID)) {
          for (const [u, v, z] of simplify(p, found, end)) (at.push(u, v), h.push(Math.round(z * 10) / 10))
          at.push(end[0], end[1])
          h.push(end[2])
          changed++
          k = b
          continue
        }
      }
    }
    if (line.gaps.includes(k)) gaps.push(h.length)
    at.push(q[0], q[1])
    h.push(q[2])
  }
  line.at = at
  line.h = h
  line.gaps = gaps
  return changed + centre(line, s, walls, clear)
}

type Seg = [number, number, number, number] // u0, v0, u1, v1

/** The wall triangles near u, v cut by the horizontal plane at height y: the walls' outline at that height. */
export function outline(u: number, v: number, y: number, walls: WallIndex): Seg[] {
  const out: Seg[] = [], r = TIGHT + MOVE
  for (const t of walls.around(u - r, v - r, u + r, v + r)) {
    const cut: number[] = []
    for (let i = 0; i < 3; i++) {
      const a = t[i]!, b = t[(i + 1) % 3]!
      if ((a[1] - y) * (b[1] - y) > 0 || a[1] === b[1]) continue
      const f = (y - a[1]) / (b[1] - a[1])
      cut.push(a[0] + (b[0] - a[0]) * f, a[2] + (b[2] - a[2]) * f)
    }
    if (cut.length >= 4) out.push([cut[0]!, cut[1]!, cut[2]!, cut[3]!])
  }
  return out
}

/** Yards from u, v to the nearest outline segment, capped at TIGHT. */
export function room(u: number, v: number, segs: Seg[]): number {
  let best = TIGHT
  for (const [a, b, c, d] of segs) {
    const du = c - a, dv = d - b, l2 = du * du + dv * dv, t = l2 ? Math.max(0, Math.min(1, ((u - a) * du + (v - b) * dv) / l2)) : 0
    best = Math.min(best, Math.hypot(u - a - du * t, v - b - dv * t))
  }
  return best
}

/** Moves points in tight areas toward the middle (see TIGHT). Gap points and the line's ends (where other lines join)
 * keep their place; a move must leave both neighbouring segments clear. */
function centre(line: RouteLine, s: Surfaces, walls: WallIndex, clear: (a: N, b: N) => boolean): number {
  let moved = 0
  // each round can add one point per segment, so a segment with several tight spots needs a few
  for (let round = 0; round < ROUNDS; round++) {
    const got = centreOnce(line, s, walls, clear)
    if (!got) break
    moved += got
  }
  return moved
}

function centreOnce(line: RouteLine, s: Surfaces, walls: WallIndex, clear: (a: N, b: N) => boolean): number {
  const roomAt = (u: number, v: number, h: number): number => room(u, v, outline(u, v, h + CHEST, walls))
  // a point where a segment between two known points scrapes a wall, at its tightest sample
  let added = 0
  const at: number[] = [line.at[0]!, line.at[1]!], h: number[] = [line.h[0]!], gaps: number[] = line.gaps.includes(0) ? [0] : []
  for (let k = 1; k < line.h.length; k++) {
    const pu = line.at[k * 2 - 2]!, pv = line.at[k * 2 - 1]!, ph = line.h[k - 1]!, u = line.at[k * 2]!, v = line.at[k * 2 + 1]!, len = Math.hypot(u - pu, v - pv)
    if (!line.gaps.includes(k - 1) && !line.gaps.includes(k) && len > 2 * END) {
      const steps = Math.ceil(len)
      let worst = TIGHT, wi = 0
      for (let i = 1; i < steps; i++) {
        const t = i / steps, x = pu + (u - pu) * t, y = pv + (v - pv) * t
        if (Math.hypot(x - pu, y - pv) < END || Math.hypot(x - u, y - v) < END) continue
        const r = roomAt(x, y, ph + (line.h[k]! - ph) * t)
        if (r < worst) ((worst = r), (wi = i))
      }
      if (wi) {
        const t = wi / steps, x = pu + (u - pu) * t, y = pv + (v - pv) * t, z = ph + (line.h[k]! - ph) * t
        const floor = s.at(x, y).find((f) => Math.abs(f - z) <= KEEP_LEVEL)
        if (floor !== undefined) (added++, at.push(Math.round(x * 10) / 10, Math.round(y * 10) / 10), h.push(Math.round(floor * 10) / 10))
      }
    }
    if (line.gaps.includes(k)) gaps.push(h.length)
    at.push(u, v)
    h.push(line.h[k]!)
  }
  line.at = at
  line.h = h
  line.gaps = gaps

  let moved = 0
  for (let pass = 0; pass < 2; pass++)
    for (let k = 1; k < line.h.length - 1; k++) {
      if (line.gaps.includes(k) || line.gaps.includes(k - 1) || line.gaps.includes(k + 1)) continue
      const u = line.at[k * 2]!, v = line.at[k * 2 + 1]!, z = line.h[k]!
      const segs = outline(u, v, z + CHEST, walls)
      let best = room(u, v, segs)
      if (best >= TIGHT) continue
      const prev: N = [line.at[k * 2 - 2]!, line.at[k * 2 - 1]!, line.h[k - 1]!], next: N = [line.at[k * 2 + 2]!, line.at[k * 2 + 3]!, line.h[k + 1]!]
      let pick: N | null = null, pickD = 0
      for (let a = -MOVE; a <= MOVE; a += STEP)
        for (let b = -MOVE; b <= MOVE; b += STEP) {
          const d = Math.hypot(a, b)
          if (d > MOVE || d === 0) continue
          const r = room(u + a, v + b, segs)
          // more room wins; equal room (both open) goes to the smaller move
          if (r < best || (r === best && (!pick || d >= pickD))) continue
          const floor = s.at(u + a, v + b).find((f) => Math.abs(f - z) <= KEEP_LEVEL)
          if (floor === undefined) continue
          const m: N = [u + a, v + b, floor]
          if (!clear(prev, m) || !clear(m, next)) continue
          ;((best = r), (pick = m), (pickD = d))
        }
      if (!pick) continue
      line.at[k * 2] = Math.round(pick[0] * 10) / 10
      line.at[k * 2 + 1] = Math.round(pick[1] * 10) / 10
      line.h[k] = Math.round(pick[2] * 10) / 10
      moved++
    }
  return added + moved
}
