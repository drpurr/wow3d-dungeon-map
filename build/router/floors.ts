// Floor bands for the viewer's floor bar, derived offline from the routed lines and guide levels.
// data/floors.json holds hand-tuned overrides keyed by map id; those win verbatim.
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Surfaces } from '../geometry'
import { levelBands, max, min, r1, stackBands } from './bands'
import type { FloorArea, GuideFile, PrecomputedVariant } from './types'

export { levelBands, stackBands }

const OVERRIDES = resolve(import.meta.dirname, '..', '..', 'data', 'floors.json')
/** Horizontal margin around a wing's route for its box. */
const PAD = 40

const WING_NAMES: Record<string, string> = {
  lowerblackrock: 'Lower Blackrock Spire',
  upperblackrock: 'Upper Blackrock Spire',
}
export const wingName = (wing: string): string =>
  WING_NAMES[wing] ?? wing.replace(/^[a-z]+_/, '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())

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
      return { name, wing, box, floors: floors.length ? floors : [{ name, lo: null, hi: null }] }
    })
  }

  const floors = levelBands(byLevel(pts)) // Case B
  if (floors.length) return [{ name: '', floors }]
  const route = pts.map((x) => x.p) // Case C
  const stacked = stackedShare(route, surfaces) >= 0.1 ? stackBands(route.map((p) => p[2])) : []
  return stacked.length ? [{ name: '', floors: stacked }] : []
}
