// Floor bands for the viewer's floor bar, derived offline from the routed lines and guide levels.
// data/floors.json holds hand-tuned overrides keyed by map id; those win verbatim.
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Surfaces } from '../geometry'
import type { FloorArea, FloorBand, GuideFile, PrecomputedVariant } from './types'

const OVERRIDES = resolve(import.meta.dirname, '..', '..', 'data', 'floors.json')
/** Levels whose median heights are closer than this are one floor. */
const MERGE = 6
/** Horizontal margin around a wing's route for its box. */
const PAD = 40

const WING_NAMES: Record<string, string> = {
  lowerblackrock: 'Lower Blackrock Spire',
  upperblackrock: 'Upper Blackrock Spire',
}
export const wingName = (wing: string): string =>
  WING_NAMES[wing] ?? wing.replace(/^[a-z]+_/, '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2
}
const r1 = (x: number): number => Math.round(x * 10) / 10
// no Math.min(...xs): route arrays can outgrow the argument limit
const min = (xs: number[]): number => xs.reduce((a, b) => Math.min(a, b), Infinity)
const max = (xs: number[]): number => xs.reduce((a, b) => Math.max(a, b), -Infinity)

/** Bands top to bottom from cut heights (descending), with unbounded ends. */
const bands = (cuts: number[], names?: string[]): FloorBand[] => {
  const n = cuts.length + 1
  const label = (i: number): string => names?.[i] ?? (n === 2 ? ['Upper', 'Lower'][i]! : n === 3 ? ['Upper', 'Middle', 'Lower'][i]! : `Floor ${i + 1}`)
  return Array.from({ length: n }, (_, i) => ({ name: label(i), lo: i < cuts.length ? r1(cuts[i]!) : null, hi: i > 0 ? r1(cuts[i - 1]!) : null }))
}

/** Case B: heights grouped by guide level -> bands cut midway between merged level medians. */
export function levelBands(byLevel: Map<number, number[]>): FloorBand[] {
  const levels = [...byLevel.values()].filter((h) => h.length).map((h) => ({ h, m: median(h) })).sort((a, b) => b.m - a.m)
  const groups: { h: number[]; m: number }[] = []
  for (const l of levels) {
    const g = groups.at(-1)
    if (g && g.m - l.m < MERGE) (g.h = g.h.concat(l.h)), (g.m = median(g.h))
    else groups.push(l)
  }
  if (groups.length < 2) return []
  return bands(groups.slice(1).map((g, i) => (groups[i]!.m + g.m) / 2))
}

/** Case C: 1D Otsu with one or two cuts over 1-yard height bins; clusters must sit >= 10 yd apart and hold >= 10% each. */
export function stackBands(heights: number[]): FloorBand[] {
  if (heights.length < 10) return []
  const lo = Math.floor(min(heights)), B = Math.floor(max(heights)) - lo + 1
  const cnt = new Float64Array(B), sum = new Float64Array(B)
  for (const h of heights) { const b = Math.floor(h) - lo; cnt[b]!++; sum[b]! += h }
  const C = new Float64Array(B + 1), S = new Float64Array(B + 1)
  for (let i = 0; i < B; i++) C[i + 1] = C[i]! + cnt[i]!, S[i + 1] = S[i]! + sum[i]!
  // cluster [a, b) in bins: score n*mean^2, plus its mean and size
  const part = (a: number, b: number) => { const n = C[b]! - C[a]!, s = S[b]! - S[a]!; return { n, mean: n ? s / n : 0, score: n ? (s * s) / n : 0 } }
  const ok = (cs: { n: number; mean: number }[]): boolean => cs.every((c, i) => c.n >= heights.length * 0.1 && (i === 0 || c.mean - cs[i - 1]!.mean >= 10))
  type Best = { score: number; cuts: number[] }
  let best3: Best | null = null, best2: Best | null = null
  for (let i = 1; i < B; i++) {
    const a = part(0, i), b = part(i, B)
    if (ok([a, b]) && (!best2 || a.score + b.score > best2.score)) best2 = { score: a.score + b.score, cuts: [lo + i] }
    for (let j = i + 1; j < B; j++) {
      const c = part(i, j), d = part(j, B)
      if (ok([a, c, d]) && (!best3 || a.score + c.score + d.score > best3.score)) best3 = { score: a.score + c.score + d.score, cuts: [lo + j, lo + i] }
    }
  }
  // move each cut to the middle of the empty height run it falls in
  const mid = (c: number): number => {
    let a = c - lo, b = a
    while (a > 0 && !cnt[a - 1]) a--
    while (b < B && !cnt[b]) b++
    return lo + (a + b) / 2
  }
  const best = best3 ?? best2
  return best ? bands(best.cuts.map(mid)) : []
}

/** Fraction of vertices standing over/under another route vertex (20 yd across, 10 yd up) where the floor model stacks too. */
function stackedShare(pts: [number, number, number][], surfaces: Surfaces): number {
  const cells = new Map<string, number[]>(), key = (u: number, v: number) => `${Math.floor(u / 20)},${Math.floor(v / 20)}`
  pts.forEach(([u, v], i) => { const k = key(u, v); const c = cells.get(k); c ? c.push(i) : cells.set(k, [i]) })
  let stacked = 0
  for (const [u, v, h] of pts) {
    let near = false
    for (let du = -1; du <= 1 && !near; du++) for (let dv = -1; dv <= 1 && !near; dv++) {
      for (const j of cells.get(key(u + du * 20, v + dv * 20)) ?? []) {
        const [u2, v2, h2] = pts[j]!
        if (Math.abs(h2 - h) >= 10 && Math.hypot(u2 - u, v2 - v) <= 20) { near = true; break }
      }
    }
    if (!near) continue
    const s = surfaces.at(u, v)
    if (s.length >= 2 && max(s) - min(s) >= 8) stacked++
  }
  return pts.length ? stacked / pts.length : 0
}

export function computeFloors(map: number, guide: GuideFile, variants: Record<string, PrecomputedVariant>, surfaces: Surfaces): FloorArea[] {
  if (existsSync(OVERRIDES)) {
    const override = (JSON.parse(readFileSync(OVERRIDES, 'utf8')) as Record<string, FloorArea[]>)[String(map)]
    if (override) return override
  }

  const levelOf = new Map(guide.guides.map((g) => [`${g.variant}\0${g.id}`, g.level]))
  // every routed vertex as [u, v, h] with its wing and guide level
  const pts: { p: [number, number, number]; wing: string; level?: number }[] = []
  for (const [name, variant] of Object.entries(variants)) for (const l of variant.lines) {
    const level = levelOf.get(`${name}\0${l.id}`)
    for (let i = 0; i < l.h.length; i++) pts.push({ p: [l.at[i * 2]!, l.at[i * 2 + 1]!, l.h[i]!], wing: l.wing ?? '', ...(level !== undefined ? { level } : {}) })
  }
  for (const s of guide.stops) if (s.level !== undefined && s.hHint !== undefined) pts.push({ p: [s.u, s.v, s.hHint], wing: s.wing ?? '', level: s.level })

  const byLevel = (sel: typeof pts): Map<number, number[]> => {
    const m = new Map<number, number[]>()
    for (const x of sel) if (x.level !== undefined) (m.get(x.level) ?? m.set(x.level, []).get(x.level)!).push(x.p[2])
    return m
  }

  const wings = [...new Set(pts.map((x) => x.wing).filter(Boolean))]
  if (wings.length >= 2 && pts.every((x) => x.wing)) { // Case A
    return wings.map((wing) => {
      const sel = pts.filter((x) => x.wing === wing), name = wingName(wing)
      const us = sel.map((x) => x.p[0]), vs = sel.map((x) => x.p[1])
      const box: [number, number, number, number] = [r1(min(us) - PAD), r1(min(vs) - PAD), r1(max(us) + PAD), r1(max(vs) + PAD)]
      const floors = levelBands(byLevel(sel))
      return { name, box, floors: floors.length ? floors : [{ name, lo: null, hi: null }] }
    })
  }

  const floors = levelBands(byLevel(pts)) // Case B
  if (floors.length) return [{ name: '', floors }]
  const route = pts.map((x) => x.p) // Case C
  const stacked = stackedShare(route, surfaces) >= 0.1 ? stackBands(route.map((p) => p[2])) : []
  return stacked.length ? [{ name: '', floors: stacked }] : []
}
