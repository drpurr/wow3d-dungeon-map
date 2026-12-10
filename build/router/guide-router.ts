// Offline guide-biased 3D A* router over the Recast polygon graph.
// Treats Forever Dungeon Routes' 2D polylines strictly as a soft attraction prior:
// walkability and exact 3D elevation come entirely from the navmesh.
import { matchesEncounter } from '../../src/encounters'
import type { Spawn } from '../spawns'
import type { ResolvedStop, RoutedLine } from './prebake'
import { smoothCorridor } from './smooth'
import type { GuideFile, GuideLine, GuidePatch, NavHandle } from './types'

type Pt2 = [number, number]
type Pt3 = [number, number, number] // [u, h, v]
type GuidePt = [number, number] | [number, number, number]
type AvoidPatch = Extract<GuidePatch, { kind: 'avoid' }>

const W_GUIDE = 0.65
const W_WALL = 0.35
const W_LAVA = 12.0
const GUIDE_CAP = 35
const GUIDE_SCALE = 15
const WALL_PREF = 3.0

class MinHeap {
  private items: { id: number; f: number }[] = []

  get size(): number {
    return this.items.length
  }

  push(id: number, f: number): void {
    const a = this.items
    let i = a.length
    a.push({ id, f })
    while (i > 0) {
      const p = (i - 1) >> 1
      if (a[p]!.f <= a[i]!.f) break
      ;[a[p], a[i]] = [a[i]!, a[p]!]
      i = p
    }
  }

  pop(): number {
    const a = this.items
    const top = a[0]!.id
    const last = a.pop()!
    if (a.length) {
      a[0] = last
      let i = 0
      while (true) {
        const l = i * 2 + 1, r = l + 1
        let best = i
        if (l < a.length && a[l]!.f < a[best]!.f) best = l
        if (r < a.length && a[r]!.f < a[best]!.f) best = r
        if (best === i) break
        ;[a[i], a[best]] = [a[best]!, a[i]!]
        i = best
      }
    }
    return top
  }
}

function dist3(a: Pt3, b: Pt3): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
}

function polyLen(pts: GuidePt[]): number {
  let total = 0
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1])
  return total
}

/** Minimum 2D distance from (u, v) to a polyline of guide points, optionally skipping segments before `minProg`. */
function projectOnPolyline(u: number, v: number, pts: GuidePt[], minProg = 0): { dist: number; progress: number; seg: number } {
  if (pts.length === 0) return { dist: 0, progress: 0, seg: 0 }
  if (pts.length === 1) return { dist: Math.hypot(u - pts[0]![0], v - pts[0]![1]), progress: 0, seg: 0 }
  let bestDist2 = Infinity, bestProg = minProg, bestSeg = 0, walked = 0
  for (let i = 1; i < pts.length; i++) {
    const ax = pts[i - 1]![0], az = pts[i - 1]![1]
    const bx = pts[i]![0], bz = pts[i]![1]
    const dx = bx - ax, dz = bz - az, len2 = dx * dx + dz * dz
    const len = Math.sqrt(len2)
    const segEnd = walked + len
    if (segEnd >= minProg) {
      const tMin = len > 0 ? Math.max(0, (minProg - walked) / len) : 0
      const tRaw = len2 > 0 ? ((u - ax) * dx + (v - az) * dz) / len2 : 0
      const t = Math.max(tMin, Math.min(1, tRaw))
      const px = ax + dx * t, pz = az + dz * t
      const d2 = (u - px) ** 2 + (v - pz) ** 2
      if (d2 < bestDist2) {
        bestDist2 = d2
        bestProg = walked + len * t
        bestSeg = i - 1
      }
    }
    walked = segEnd
  }
  return { dist: Number.isFinite(bestDist2) ? Math.sqrt(bestDist2) : 0, progress: bestProg, seg: bestSeg }
}

function slicePolyline(pts: GuidePt[], fromProg: number, toProg: number): GuidePt[] {
  if (pts.length < 2) return pts
  const lo = Math.min(fromProg, toProg), hi = Math.max(fromProg, toProg)
  const out: GuidePt[] = []
  let walked = 0
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!, b = pts[i]!
    const len = Math.hypot(b[0] - a[0], b[1] - a[1])
    const s0 = walked, s1 = walked + len
    if (s1 >= lo && s0 <= hi && len > 0) {
      const t0 = Math.max(0, (lo - s0) / len), t1 = Math.min(1, (hi - s0) / len)
      const p0: Pt2 = [a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0]
      const p1: Pt2 = [a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1]
      if (!out.length) out.push(p0)
      out.push(p1)
    }
    walked = s1
  }
  if (!out.length) return pts
  return fromProg <= toProg ? out : out.reverse()
}

function inBox(p: Pt3, box: [number, number, number, number, number, number]): boolean {
  return p[0] >= box[0] && p[0] <= box[3] && p[1] >= box[1] && p[1] <= box[4] && p[2] >= box[2] && p[2] <= box[5]
}

/** Weakly connected-component IDs and component sizes over the navmesh polygon graph (order-independent across one-way jumps). */
function computeComponents(nav: NavHandle): { comp: Int32Array; sizes: number[] } {
  const { polys } = nav.graph
  const rev: number[][] = Array.from({ length: polys.length }, () => [])
  for (const p of polys) for (const e of p.edges) rev[e.to]!.push(p.id)
  const comp = new Int32Array(polys.length).fill(-1)
  const sizes: number[] = []
  for (let i = 0; i < polys.length; i++) {
    if (comp[i] !== -1) continue
    const cid = sizes.length
    let sz = 0
    const q = [i]
    comp[i] = cid
    for (let qi = 0; qi < q.length; qi++) {
      sz++
      const cur = q[qi]!
      for (const e of polys[cur]!.edges) {
        if (comp[e.to] === -1) {
          comp[e.to] = cid
          q.push(e.to)
        }
      }
      for (const prev of rev[cur]!) {
        if (comp[prev] === -1) {
          comp[prev] = cid
          q.push(prev)
        }
      }
    }
    sizes.push(sz)
  }
  return { comp, sizes }
}

/** Pick the best polygon on a connected component (preferring `preferredComps` or large components) near (u, v, hHint).
 * When `strictHint` is true (known spawn/stop z), never pull a stop > 18 yd vertically onto a different deck just to match preferredComps. */
function pickConnectedPoly(
  nav: NavHandle,
  u: number,
  v: number,
  hHint: number | undefined,
  level: number | undefined,
  comp: Int32Array,
  sizes: number[],
  preferredComps: Set<number>,
  strictHint = true,
): { polyId: number; point: Pt3 } | null {
  const inPreferred = (id: number): boolean => preferredComps.size === 0 || preferredComps.has(comp[id]!)
  const isLarge = (id: number): boolean => (sizes[comp[id]!] ?? 0) >= 40

  // 1. Try direct nearest poly if it is already in a preferred connected component
  if (hHint !== undefined) {
    const direct = nav.findNearest(u, hHint, v, [8, 8, 8])
    if (direct && inPreferred(direct.polyId) && isLarge(direct.polyId)) return direct
  }

  // 2. Inspect vertical column across stacked decks: search all radii for preferred/large components before falling back to small ledges.
  const closeToHint = (c: { h: number }): boolean => !strictHint || hHint === undefined || Math.abs(c.h - hHint) <= 18
  const choose = (candidates: { polyId: number; h: number; point: Pt3 }[]): { polyId: number; point: Pt3 } => {
    if (hHint !== undefined) {
      candidates.sort((a, b) => Math.abs(a.h - hHint) - Math.abs(b.h - hHint))
      return { polyId: candidates[0]!.polyId, point: candidates[0]!.point }
    }
    const idx = level !== undefined ? Math.max(0, candidates.length - 1 - Math.min(level, candidates.length - 1)) : candidates.length - 1
    return { polyId: candidates[idx]!.polyId, point: candidates[idx]!.point }
  }
  const cols = [8, 16, 28].map((r) => nav.findColumn(u, v, r))
  for (const col of cols) {
    const pref = col.filter((c) => inPreferred(c.polyId) && isLarge(c.polyId) && closeToHint(c))
    if (pref.length) return choose(pref)
  }
  for (const col of cols.slice(0, 2)) {
    const large = col.filter((c) => isLarge(c.polyId) && closeToHint(c))
    if (large.length) return choose(large)
  }
  for (const col of cols) {
    const pref = col.filter((c) => inPreferred(c.polyId) && isLarge(c.polyId))
    if (pref.length) return choose(pref)
  }
  for (const col of cols.slice(0, 2)) {
    const large = col.filter((c) => isLarge(c.polyId))
    if (large.length) return choose(large)
  }
  for (const col of cols.slice(0, 2)) {
    if (col.length) return choose(col)
  }

  // 3. Wide fallback
  if (hHint !== undefined) return nav.findNearest(u, hHint, v, [18, 16, 18])
  return null
}

/** Resolve every stop in the guide to a real 3D navmesh polygon using classic-db spawns, hints, or column search. */
export function resolveStops(guide: GuideFile, nav: NavHandle, spawns: Spawn[]): ResolvedStop[] {
  const { comp, sizes } = computeComponents(nav)
  // Identify the main connected dungeon component(s) from the entrances (preferring the largest component in the column)
  const preferredComps = new Set<number>()
  for (const ent of guide.entrances) {
    let hit: { polyId: number } | null = null
    if (ent.hHint !== undefined) {
      const direct = nav.findNearest(ent.u, ent.hHint, ent.v, [10, 10, 10])
      if (direct && (sizes[comp[direct.polyId]!] ?? 0) >= 40) hit = direct
    }
    if (!hit) {
      for (const r of [16, 32]) {
        const large = nav.findColumn(ent.u, ent.v, r).filter((c) => (sizes[comp[c.polyId]!] ?? 0) >= 40)
        if (large.length) {
          large.sort((a, b) => (sizes[comp[b.polyId]!] ?? 0) - (sizes[comp[a.polyId]!] ?? 0))
          hit = large[0]!
          break
        }
      }
    }
    if (hit && (sizes[comp[hit.polyId]!] ?? 0) >= 40) preferredComps.add(comp[hit.polyId]!)
  }

  const out: ResolvedStop[] = []
  for (const stop of guide.stops) {
    const matched = spawns.filter((s) => !s.hidden && matchesEncounter(s.name, stop.name))
    let hHint = stop.hHint
    if (matched.length) {
      matched.sort((a, b) => Math.hypot(a.u - stop.u, a.v - stop.v) - Math.hypot(b.u - stop.u, b.v - stop.v))
      const best = matched[0]!
      if (hHint === undefined || Math.hypot(best.u - stop.u, best.v - stop.v) <= 45) hHint = best.z
    }
    const hit = pickConnectedPoly(nav, stop.u, stop.v, hHint, stop.level, comp, sizes, preferredComps)
    if (hit) {
      out.push({ stop, polyId: hit.polyId, point: [hit.point[0], hit.point[1], hit.point[2]] })
    } else {
      out.push({ stop, polyId: -1, point: [stop.u, hHint ?? 0, stop.v] })
    }
  }
  return out
}

/** Resolve an entrance (or wing start) onto a 3D navmesh polygon, preferring firstStop's connected component. */
export function resolveEntrance(
  guide: GuideFile,
  wing: string | undefined,
  nav: NavHandle,
  firstStop?: ResolvedStop,
  fallbackPt?: GuidePt,
  compInfo?: { comp: Int32Array; sizes: number[]; preferredComps: Set<number> },
): { polyId: number; point: Pt3 } {
  const ent = guide.entrances.find((e) => e.wing === wing) ?? guide.entrances[0]
  const u = fallbackPt ? fallbackPt[0] : ent?.u ?? 0
  const v = fallbackPt ? fallbackPt[1] : ent?.v ?? 0
  const explicitHint = (fallbackPt && fallbackPt.length === 3 ? fallbackPt[2] : undefined) ?? ent?.hHint
  const hHint = explicitHint ?? firstStop?.point[1]
  if (compInfo) {
    if (firstStop && firstStop.polyId >= 0) {
      const targetComp = new Set([compInfo.comp[firstStop.polyId]!])
      const hit = pickConnectedPoly(nav, u, v, hHint, undefined, compInfo.comp, compInfo.sizes, targetComp, explicitHint !== undefined)
      if (hit && targetComp.has(compInfo.comp[hit.polyId]!)) return hit
    }
    const prefHit = pickConnectedPoly(nav, u, v, hHint, undefined, compInfo.comp, compInfo.sizes, compInfo.preferredComps, explicitHint !== undefined)
    if (prefHit) return prefHit
  }
  if (hHint !== undefined) {
    const hit = nav.findNearest(u, hHint, v, [8, 8, 8]) ?? nav.findNearest(u, hHint, v, [18, 16, 18])
    if (hit) return hit
  }
  const col = nav.findColumn(u, v, 14)
  if (col.length) {
    if (hHint !== undefined) col.sort((a, b) => Math.abs(a.h - hHint) - Math.abs(b.h - hHint))
    return { polyId: col[0]!.polyId, point: col[0]!.point }
  }
  return { polyId: -1, point: [u, hHint ?? 0, v] }
}

/** Guide-biased A* over the extracted Recast polygon graph. */
export function findGuidedCorridor(
  nav: NavHandle,
  startPolyId: number,
  goalPolyId: number,
  guidePts: GuidePt[],
  avoidPatches: AvoidPatch[] = [],
): number[] | null {
  if (startPolyId < 0 || goalPolyId < 0) return null
  if (startPolyId === goalPolyId) return [startPolyId]
  const { polys } = nav.graph
  const n = polys.length
  const goal = polys[goalPolyId]!

  const gScore = new Float64Array(n).fill(Infinity)
  const parent = new Int32Array(n).fill(-1)
  const closed = new Uint8Array(n)
  const guideCache = new Float64Array(n).fill(-1)

  const guideDist = (id: number): number => {
    let d = guideCache[id]!
    if (d < 0) {
      const c = polys[id]!.center
      d = projectOnPolyline(c[0], c[2], guidePts).dist
      guideCache[id] = d
    }
    return d
  }

  const heap = new MinHeap()
  gScore[startPolyId] = 0
  heap.push(startPolyId, 0.95 * dist3(polys[startPolyId]!.center, goal.center))

  while (heap.size > 0) {
    const cur = heap.pop()
    if (closed[cur]) continue
    if (cur === goalPolyId) {
      const path: number[] = []
      for (let x = cur; x !== -1; x = parent[x]!) path.push(x)
      return path.reverse()
    }
    closed[cur] = 1
    const poly = polys[cur]!
    const curG = gScore[cur]!
    for (const edge of poly.edges) {
      const next = edge.to
      if (closed[next]) continue
      const np = polys[next]!
      const dGuide = guidePts.length ? guideDist(next) : 0
      const guidePen = W_GUIDE * (Math.min(dGuide, GUIDE_CAP) / GUIDE_SCALE)
      const wallPen = W_WALL * Math.max(0, 1 - np.wallDist / WALL_PREF)
      const lavaPen = np.lava ? W_LAVA : 0
      let avoidPen = 0
      for (const box of avoidPatches) if (inBox(np.center, box.box)) avoidPen += box.weight
      const stepCost = Math.max(0.05, edge.dist) * (1 + guidePen + wallPen + lavaPen + avoidPen)
      const candG = curG + stepCost
      if (candG < gScore[next]!) {
        gScore[next] = candG
        parent[next] = cur
        heap.push(next, candG + 0.95 * dist3(np.center, goal.center))
      }
    }
  }
  return null
}

export interface RouteDiagnostics {
  disconnectedLegs: { lineId: string; from: Pt3; to: Pt3 }[]
  maxDeviation: number
}

/** Snap an arbitrary guide endpoint onto the navmesh, preferring matching stops and connected components. */
function snapGuidePoint(
  nav: NavHandle,
  pt: GuidePt,
  refH: number,
  guideStops: ResolvedStop[],
  comp: Int32Array,
  sizes: number[],
  preferredComps: Set<number>,
  allowAnyHeightStop = false,
): { polyId: number; point: Pt3 } {
  // If a resolved stop is very close in 2D (and on same level unless side-destination), use its exact 3D anchor
  const h = pt.length === 3 ? pt[2] : refH
  let bestStop: ResolvedStop | null = null, bestD = 12
  for (const s of guideStops) {
    if (s.polyId < 0) continue
    if (!allowAnyHeightStop && Math.abs(s.point[1] - h) >= 6) continue
    const d = Math.hypot(s.stop.u - pt[0], s.stop.v - pt[1])
    if (d < bestD) ((bestD = d), (bestStop = s))
  }
  if (bestStop) return { polyId: bestStop.polyId, point: bestStop.point }
  const hit = pickConnectedPoly(nav, pt[0], pt[1], h, undefined, comp, sizes, preferredComps)
  if (hit) return hit
  return { polyId: -1, point: [pt[0], h, pt[1]] }
}

/**
 * Route every variant defined in a GuideFile over the 3D NavMesh.
 * - Main lines are partitioned leg-by-leg using stops projected onto the rough 2D guide,
 *   plus periodic checkpoints for very long segments without stops, while remaining free to deviate.
 * - Side lines branch from the closest 3D point on the already-routed main lines.
 */
export function routeAllVariants(
  guide: GuideFile,
  nav: NavHandle,
  stops: ResolvedStop[],
): {
  variants: Record<string, { lines: RoutedLine[]; stopOrder: string[] }>
  diagnostics: RouteDiagnostics
} {
  const avoidPatches: AvoidPatch[] = (guide.patches ?? []).filter((p): p is AvoidPatch => p.kind === 'avoid')
  const { comp, sizes } = computeComponents(nav)
  const preferredComps = new Set<number>()
  for (const s of stops) {
    if (s.polyId >= 0 && (sizes[comp[s.polyId]!] ?? 0) >= 40) preferredComps.add(comp[s.polyId]!)
  }
  const diagnostics: RouteDiagnostics = { disconnectedLegs: [], maxDeviation: 0 }
  const variantNames = [...new Set(guide.guides.map((g) => g.variant))]
  const variants: Record<string, { lines: RoutedLine[]; stopOrder: string[] }> = {}

  for (const variantName of variantNames) {
    const vGuides = guide.guides.filter((g) => g.variant === variantName)
    const vStops = stops.filter((s) => !s.stop.variants || s.stop.variants.includes(variantName))
    const mains = vGuides.filter((g) => !g.side)
    const sides = vGuides.filter((g) => g.side)
    const routedMains: RoutedLine[] = []

    // Track last routed point per wing so multi-piece main lines stay continuous, and avoid re-visiting stops
    const wingEnd = new Map<string, { polyId: number; point: Pt3 }>()
    const visitedStops = new Set<string>()

    for (let mi = 0; mi < mains.length; mi++) {
      const gLine = mains[mi]!
      const wingKey = gLine.wing ?? ''
      const wingStops = vStops.filter((s) =>
        (s.stop.wing ?? '') === wingKey
        && !visitedStops.has(s.stop.name)
        && (gLine.level === undefined || s.stop.level === undefined || s.stop.level === gLine.level),
      )
      const prevEnd = wingEnd.get(wingKey)
      const firstPt = gLine.points[0]!
      const lastPt = gLine.points.at(-1)!

      // Determine start anchor
      let startAnchor: { polyId: number; point: Pt3 }
      if (prevEnd && prevEnd.polyId >= 0 && Math.hypot(prevEnd.point[0] - firstPt[0], prevEnd.point[2] - firstPt[1]) < 25) {
        startAnchor = prevEnd
      } else {
        const firstStop = wingStops[0]
        startAnchor = resolveEntrance(guide, gLine.wing, nav, firstStop, firstPt, { comp, sizes, preferredComps })
      }

      // Project stops onto this rough 2D guide line monotonically so looping lines preserve stop order
      const totalLen = polyLen(gLine.points)
      const anchors: { polyId: number; point: Pt3; progress: number }[] = [
        { polyId: startAnchor.polyId, point: startAnchor.point, progress: 0 },
      ]
      let cursor = 0
      for (const s of wingStops) {
        if (s.polyId < 0) continue
        const proj = projectOnPolyline(s.stop.u, s.stop.v, gLine.points, cursor)
        if (proj.dist > 18) continue
        const prev = anchors.at(-1)!
        // Defer stops on a stacked floor when a later main line in the same wing also passes near them
        if (Math.abs(s.point[1] - prev.point[1]) > 30) {
          const deferred = mains.slice(mi + 1).some((later) =>
            (later.wing ?? '') === wingKey
            && (later.level === undefined || s.stop.level === undefined || later.level === s.stop.level)
            && projectOnPolyline(s.stop.u, s.stop.v, later.points).dist <= 18,
          )
          if (deferred) continue
        }
        visitedStops.add(s.stop.name)
        if (proj.progress - prev.progress < 4 && Math.hypot(s.point[0] - prev.point[0], s.point[2] - prev.point[2]) < 6) {
          cursor = Math.max(cursor, proj.progress)
          continue
        }
        anchors.push({ polyId: s.polyId, point: s.point, progress: proj.progress })
        cursor = proj.progress
      }
      const lastAnchor = anchors.at(-1)!
      if (Math.hypot(lastAnchor.point[0] - lastPt[0], lastAnchor.point[2] - lastPt[1]) > 6) {
        const endSnap = snapGuidePoint(nav, lastPt, lastAnchor.point[1], wingStops, comp, sizes, preferredComps)
        anchors.push({ polyId: endSnap.polyId, point: endSnap.point, progress: totalLen })
      }

      const line = routeAnchoredLegs(gLine, anchors, nav, avoidPatches, diagnostics)
      routedMains.push(line)
      if (line.points.length) {
        wingEnd.set(wingKey, { polyId: line.polyIds.at(-1)!, point: line.points.at(-1)! })
      }
    }

    // Route side lines branching from the closest 3D point on routed main lines (or prior side lines)
    const routedSides: RoutedLine[] = []
    const allRouted = [...routedMains]
    for (const gLine of sides) {
      const firstPt = gLine.points[0]!, lastPt = gLine.points.at(-1)!
      const wingStops = vStops.filter((s) => !gLine.wing || s.stop.wing === gLine.wing)

      // Pick start anchor from nearest point on existing routed lines
      let bestStart: { polyId: number; point: Pt3 } | null = null, bestD = Infinity
      for (const m of allRouted) {
        for (let i = 0; i < m.points.length; i++) {
          if (m.polyIds[i]! < 0) continue
          const pt = m.points[i]!
          const d = Math.hypot(pt[0] - firstPt[0], pt[2] - firstPt[1])
          if (d < bestD) ((bestD = d), (bestStart = { polyId: m.polyIds[i]!, point: pt }))
        }
      }
      const startAnchor = bestStart && bestD < 30
        ? bestStart
        : snapGuidePoint(nav, firstPt, bestStart?.point[1] ?? 0, wingStops, comp, sizes, preferredComps)
      const endAnchor = snapGuidePoint(nav, lastPt, startAnchor.point[1], wingStops, comp, sizes, preferredComps, true)
      const totalLen = polyLen(gLine.points)
      const anchors = [
        { polyId: startAnchor.polyId, point: startAnchor.point, progress: 0 },
        { polyId: endAnchor.polyId, point: endAnchor.point, progress: totalLen },
      ]
      const line = routeAnchoredLegs(gLine, anchors, nav, avoidPatches, diagnostics)
      routedSides.push(line)
      allRouted.push(line)
    }

    variants[variantName] = {
      lines: [...routedMains, ...routedSides],
      stopOrder: vStops.map((s) => s.stop.name),
    }
  }

  return { variants, diagnostics }
}

function routeAnchoredLegs(
  gLine: GuideLine,
  anchors: { polyId: number; point: Pt3; progress: number }[],
  nav: NavHandle,
  avoidPatches: AvoidPatch[],
  diagnostics: RouteDiagnostics,
): RoutedLine {
  const points: Pt3[] = []
  const polyIds: number[] = []
  const gapSegments = new Set<number>()

  const appendLeg = (legPts: Pt3[], legPolys: number[], isGap: boolean): void => {
    for (let i = 0; i < legPts.length; i++) {
      const p = legPts[i]!, pid = legPolys[i]!
      if (points.length && i === 0) {
        const prev = points.at(-1)!
        if (dist3(prev, p) < 0.2) continue
      }
      const segIdx = points.length
      points.push(p)
      polyIds.push(pid)
      if (isGap && segIdx > 0) gapSegments.add(segIdx)
      const dev = projectOnPolyline(p[0], p[2], gLine.points).dist
      if (dev > diagnostics.maxDeviation) diagnostics.maxDeviation = dev
    }
  }

  for (let i = 1; i < anchors.length; i++) {
    const a = anchors[i - 1]!, b = anchors[i]!
    const subGuide = slicePolyline(gLine.points, a.progress, b.progress)
    const corridor = findGuidedCorridor(nav, a.polyId, b.polyId, subGuide, avoidPatches)
    if (corridor) {
      const smoothed = smoothCorridor(nav, corridor, a.point, b.point)
      appendLeg(smoothed.points, smoothed.polyIds, false)
    } else {
      diagnostics.disconnectedLegs.push({ lineId: gLine.id, from: a.point, to: b.point })
      const len = Math.hypot(b.point[0] - a.point[0], b.point[2] - a.point[2])
      const steps = Math.max(1, Math.ceil(len / 2))
      const fallbackPts: Pt3[] = [], fallbackPolys: number[] = []
      for (let k = 0; k <= steps; k++) {
        const t = k / steps
        fallbackPts.push([
          a.point[0] + (b.point[0] - a.point[0]) * t,
          a.point[1] + (b.point[1] - a.point[1]) * t,
          a.point[2] + (b.point[2] - a.point[2]) * t,
        ])
        fallbackPolys.push(k === 0 ? a.polyId : k === steps ? b.polyId : -1)
      }
      appendLeg(fallbackPts, fallbackPolys, true)
    }
  }

  if (!points.length && anchors.length) {
    points.push(anchors[0]!.point)
    polyIds.push(anchors[0]!.polyId)
  }

  return {
    id: gLine.id,
    side: gLine.side,
    ...(gLine.wing ? { wing: gLine.wing } : {}),
    points,
    polyIds,
    ...(gapSegments.size ? { gapSegments } : {}),
  }
}
