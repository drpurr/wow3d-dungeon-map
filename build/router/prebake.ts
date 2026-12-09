// Turns routed lines into the viewer's precomputed route (version 2): rounding, cover, segment flags, stop binding.
import type { Surfaces } from '../geometry'
import { computeFloors } from './floors'
import { SegFlag, type GuideFile, type GuideStop, type NavHandle, type PrecomputedLine, type PrecomputedRoute, type PrecomputedStop, type PrecomputedVariant } from './types'

export interface RoutedLine {
  id: string
  side: boolean
  wing?: string
  points: [number, number, number][] // [u, h, v]
  polyIds: number[] // -1 for off-navmesh gap fallback
  gapSegments?: Set<number> // 1-based segment index k where segment (k-1)->k is a gap fallback
}

export interface ResolvedStop {
  stop: GuideStop
  polyId: number
  point: [number, number, number] // [u, h, v]
}

const r1 = (x: number): number => Math.round(x * 10) / 10
const CROSS_SPAN = 3

export function prebakeRoute(opts: {
  map: number
  guide: GuideFile
  nav: NavHandle
  surfaces: Surfaces
  variants: Record<string, { lines: RoutedLine[]; stopOrder: string[] }>
  stops: ResolvedStop[]
  wallCrossings: number
  buildMs: number
}): PrecomputedRoute {
  const { map, guide, nav, surfaces } = opts
  // Same box as src/main.ts lyceum(): its rock is cut away on screen.
  const lyceum = (u: number, v: number, s: number): boolean => map === 230 && s > -76 && u > 17460 && u < 17620 && v > 15655 && v < 15770
  const poly = (id: number | undefined) => (id === undefined || id < 0 ? undefined : nav.graph.polys[id])

  const bakeLine = (line: RoutedLine): PrecomputedLine => {
    const at: number[] = [], h: number[] = [], cover: (number | null)[] = []
    for (const [u, ph, v] of line.points) {
      at.push(r1(u), r1(v))
      h.push(r1(ph))
      const over = surfaces.at(u, v).filter((s) => s > ph + 4 && !lyceum(u, v, s))
      cover.push(over.length ? r1(Math.min(...over)) : null)
    }
    const flags: number[] = []
    const pts = line.points
    for (let k = 1; k < pts.length; k++) {
      const [pu, ph, pv] = pts[k - 1]!, [u, hh, v] = pts[k]!
      const a = poly(line.polyIds[k - 1]), b = poly(line.polyIds[k])
      let f = 0
      if (line.gapSegments?.has(k) || line.polyIds[k - 1] === -1 || line.polyIds[k] === -1) f |= SegFlag.Gap
      if (a?.bridge || b?.bridge) f |= SegFlag.Bridge
      const mu = (pu + u) / 2, mv = (pv + v) / 2, mh = (ph + hh) / 2
      if (a?.lava || b?.lava || surfaces.lava(mu, mv).some((z) => z >= mh - 0.3 && z <= mh + 12)) f |= SegFlag.Lava
      if (Math.abs(h[k]! - h[k - 1]!) / Math.max(0.5, Math.hypot(u - pu, v - pv)) > 0.35) f |= SegFlag.Stair
      flags.push(f)
    }
    return { id: line.id, side: line.side, ...(line.wing !== undefined ? { wing: line.wing } : {}), at, h, cover, flags }
  }

  // Where a variant's main route crosses itself on one level, flag the earlier pass (mirrors src/main.ts).
  const markCrossings = (lines: PrecomputedLine[]): void => {
    const segs: { l: PrecomputedLine; k: number; order: number }[] = [], cells = new Map<number, number[]>()
    const cellOf = (cu: number, cv: number): number => cu * 100000 + cv
    const segCells = (l: PrecomputedLine, k: number): number[] => {
      const u0 = l.at[(k - 1) * 2]!, v0 = l.at[(k - 1) * 2 + 1]!, u1 = l.at[k * 2]!, v1 = l.at[k * 2 + 1]!
      const out: number[] = []
      for (let cu = Math.floor(Math.min(u0, u1) / 4); cu <= Math.floor(Math.max(u0, u1) / 4); cu++) {
        for (let cv = Math.floor(Math.min(v0, v1) / 4); cv <= Math.floor(Math.max(v0, v1) / 4); cv++) out.push(cellOf(cu, cv))
      }
      return out
    }
    for (const l of lines) for (let k = 1; k < l.h.length; k++) {
      const i = segs.push({ l, k, order: segs.length }) - 1
      for (const cell of segCells(l, k)) {
        const bucket = cells.get(cell)
        if (bucket) bucket.push(i)
        else cells.set(cell, [i])
      }
    }
    const xz = (s: { l: PrecomputedLine; k: number }, j: number): [number, number] => [s.l.at[(s.k - 1 + j) * 2]!, s.l.at[(s.k - 1 + j) * 2 + 1]!]
    const side = (o: [number, number], e: [number, number], x: [number, number]): number => Math.sign((e[0] - o[0]) * (x[1] - o[1]) - (e[1] - o[1]) * (x[0] - o[0]))
    const meets = (a: (typeof segs)[number], b: (typeof segs)[number]): boolean => {
      const [p, q] = [xz(a, 0), xz(a, 1)], [r, s] = [xz(b, 0), xz(b, 1)]
      const s1 = side(p, q, r), s2 = side(p, q, s), s3 = side(r, s, p), s4 = side(r, s, q)
      return s1 !== 0 && s2 !== 0 && s3 !== 0 && s4 !== 0 && s1 !== s2 && s3 !== s4
    }
    for (const a of segs) {
      const seen = new Set<number>()
      for (const cell of segCells(a.l, a.k)) for (const bi of cells.get(cell) ?? []) {
        if (seen.has(bi)) continue
        seen.add(bi)
        const b = segs[bi]!
        if (b.order <= a.order + CROSS_SPAN * 2 || Math.abs(a.l.h[a.k]! - b.l.h[b.k]!) > 4 || !meets(a, b)) continue
        for (let k = Math.max(1, a.k - CROSS_SPAN); k <= Math.min(a.l.h.length - 1, a.k + CROSS_SPAN); k++) a.l.flags[k - 1]! |= SegFlag.Crossing
      }
    }
  }

  const variants: Record<string, PrecomputedVariant> = {}
  for (const [name, variant] of Object.entries(opts.variants)) {
    const lines = variant.lines.map(bakeLine)
    markCrossings(lines.filter((l) => !l.side))
    variants[name] = { lines, stopOrder: variant.stopOrder }
  }

  const stops: PrecomputedStop[] = opts.stops.map(({ stop, point }) => {
    const [u, h, v] = point, atVertex: Record<string, number> = {}
    for (const [name, variant] of Object.entries(variants)) {
      if (!variant.stopOrder.includes(stop.name)) continue
      let idx = 0, bestIdx = -1, best = Infinity
      for (const l of variant.lines.filter((l) => !l.side)) for (let i = 0; i < l.h.length; i++, idx++) {
        const d = (l.at[i * 2]! - u) ** 2 + (l.at[i * 2 + 1]! - v) ** 2 + (l.h[i]! - h) ** 2
        if (d < best) { best = d; bestIdx = idx }
      }
      if (bestIdx >= 0) atVertex[name] = bestIdx
    }
    return { role: stop.role, name: stop.name, u: r1(u), v: r1(v), h: r1(h), ...(stop.wing !== undefined ? { wing: stop.wing } : {}), atVertex }
  })

  let top = -Infinity, points = 0, gaps = 0
  for (const variant of Object.values(variants)) for (const l of variant.lines) {
    points += l.h.length
    for (const x of l.h) top = Math.max(top, x)
    for (const f of l.flags) if (f & SegFlag.Gap) gaps++
  }
  for (const s of stops) top = Math.max(top, s.h)
  const floors = computeFloors(map, guide, variants, surfaces)

  return {
    version: 2,
    key: guide.key,
    map,
    ...(guide.rough !== undefined ? { rough: guide.rough } : {}),
    source: guide.source,
    top: Number.isFinite(top) ? r1(top) : 0,
    variants,
    stops,
    ...(floors.length ? { floors } : {}),
    stats: { points, gaps, breaks: gaps, wallCrossings: opts.wallCrossings, buildMs: opts.buildMs },
  }
}
