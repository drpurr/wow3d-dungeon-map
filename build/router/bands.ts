// Browser-safe 1D floor-band clustering (no Node imports), shared by build/router/floors.ts and dev-mode preview.
import type { FloorBand } from './types'

/** Levels whose median heights are closer than this are one floor. */
const MERGE = 6

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2
}
export const r1 = (x: number): number => Math.round(x * 10) / 10
// no Math.min(...xs): route arrays can outgrow the argument limit
export const min = (xs: number[]): number => xs.reduce((a, b) => Math.min(a, b), Infinity)
export const max = (xs: number[]): number => xs.reduce((a, b) => Math.max(a, b), -Infinity)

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

/** Case C: 1D Otsu with one or two cuts over 1-yard height bins; clusters must sit >= minGap yd apart and hold >= 10% each. */
export function stackBands(heights: number[], minGap = 10): FloorBand[] {
  if (heights.length < 10) return []
  const lo = Math.floor(min(heights)), B = Math.floor(max(heights)) - lo + 1
  if (B < 2) return []
  const cnt = new Float64Array(B), sum = new Float64Array(B)
  for (const h of heights) { const b = Math.floor(h) - lo; cnt[b]!++; sum[b]! += h }
  const C = new Float64Array(B + 1), S = new Float64Array(B + 1)
  for (let i = 0; i < B; i++) C[i + 1] = C[i]! + cnt[i]!, S[i + 1] = S[i]! + sum[i]!
  // cluster [a, b) in bins: score n*mean^2, plus its mean and size
  const part = (a: number, b: number) => { const n = C[b]! - C[a]!, s = S[b]! - S[a]!; return { n, mean: n ? s / n : 0, score: n ? (s * s) / n : 0 } }
  const ok = (cs: { n: number; mean: number }[]): boolean => cs.every((c, i) => c.n >= heights.length * 0.1 && (i === 0 || c.mean - cs[i - 1]!.mean >= minGap))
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
