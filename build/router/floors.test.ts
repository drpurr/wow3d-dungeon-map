import { describe, expect, it } from 'vitest'
import type { Surfaces } from '../geometry'
import { computeFloors, stackBands } from './floors'
import type { GuideFile, GuideLine, PrecomputedLine, PrecomputedVariant } from './types'

const flat: Surfaces = { at: () => [0], ground: () => 0, lava: () => [] }
const guide = (guides: GuideLine[]): GuideFile => ({ version: 1, map: 9999, key: 'test', source: 'test', entrances: [], guides, stops: [] })
const gl = (id: string, level?: number, wing?: string): GuideLine => ({ id, variant: 'full', side: false, points: [], ...(level !== undefined ? { level } : {}), ...(wing ? { wing } : {}) })
/** A straight east-running line at height h starting at u0. */
const line = (id: string, h: number, u0 = 0, wing?: string, n = 20): PrecomputedLine => ({
  id, side: false, ...(wing ? { wing } : {}),
  at: Array.from({ length: n }, (_, i) => [u0 + i * 5, 0]).flat(), h: Array(n).fill(h), cover: Array(n).fill(null), flags: Array(n - 1).fill(0),
})
const full = (lines: PrecomputedLine[]): Record<string, PrecomputedVariant> => ({ full: { lines, stopOrder: [] } })

describe('computeFloors', () => {
  it('returns the data/floors.json override for 36, 230 and 429 with null bounds', () => {
    const dm = computeFloors(36, guide([]), {}, flat)
    expect(dm[0]!.floors[0]).toEqual({ name: 'Upper mine', lo: 45, hi: null })
    expect(dm[0]!.floors.at(-1)!.lo).toBeNull()
    expect(computeFloors(230, guide([]), {}, flat)[0]!.floors.map((f) => f.name)).toEqual(['Upper', 'Lower'])
    const dire = computeFloors(429, guide([]), {}, flat)
    expect(dire.map((a) => a.name)).toEqual(['North', 'West', 'Courtyard', 'East'])
    expect(dire[2]!.floors[0]).toEqual({ name: 'Courtyard', lo: null, hi: null })
    expect(JSON.parse(JSON.stringify(dire))).toEqual(dire)
  })

  it('splits a single-area guide by level medians, merging close levels', () => {
    const g = guide([gl('a', 1), gl('b', 2), gl('c', 3)])
    const out = computeFloors(9999, g, full([line('a', 40), line('b', 0), line('c', 3)]), flat)
    expect(out).toEqual([{ name: '', floors: [{ name: 'Upper', lo: 20.8, hi: null }, { name: 'Lower', lo: null, hi: 20.8 }] }])
  })

  it('gives each wing a padded box and its own level bands', () => {
    const g = guide([gl('w1:0', 1, 'sm_graveyard'), gl('w1:1', 2, 'sm_graveyard'), gl('w2:0', 1, 'lowerblackrock')])
    const out = computeFloors(9999, g, full([line('w1:0', 20, 0, 'sm_graveyard'), line('w1:1', 0, 0, 'sm_graveyard'), line('w2:0', 5, 500, 'lowerblackrock')]), flat)
    expect(out.map((a) => a.name)).toEqual(['Graveyard', 'Lower Blackrock Spire'])
    expect(out[0]!.box).toEqual([-40, -40, 135, 40])
    expect(out[0]!.floors.map((f) => [f.name, f.lo, f.hi])).toEqual([['Upper', 10, null], ['Lower', null, 10]])
    expect(out[1]!.floors).toEqual([{ name: 'Lower Blackrock Spire', lo: null, hi: null }])
  })

  it('returns [] for a flat single-level dungeon', () => {
    expect(computeFloors(9999, guide([gl('a', 1)]), full([line('a', 0), line('b', 2, 30)]), flat)).toEqual([])
  })

  it('splits a single-level guide whose route stacks over itself', () => {
    const stacked: Surfaces = { at: () => [0, 30], ground: () => 0, lava: () => [] }
    const out = computeFloors(9999, guide([gl('a', 1)]), full([line('a', 0), line('b', 30)]), stacked)
    expect(out[0]!.floors).toEqual([{ name: 'Upper', lo: 15.5, hi: null }, { name: 'Lower', lo: null, hi: 15.5 }])
  })
})

describe('stackBands', () => {
  it('finds three clusters >= 10 yd apart', () => {
    const hs = [...Array(30).fill(0), ...Array(30).fill(20), ...Array(30).fill(40)]
    expect(stackBands(hs).map((f) => [f.name, f.lo, f.hi])).toEqual([['Upper', 30.5, null], ['Middle', 10.5, 30.5], ['Lower', null, 10.5]])
  })
  it('refuses clusters under 10 yd apart unless minGap is relaxed', () => {
    const hs = [...Array(30).fill(0), ...Array(30).fill(6)]
    expect(stackBands(hs)).toEqual([])
    expect(stackBands(hs, 4).map((f) => [f.name, f.lo, f.hi])).toEqual([['Upper', 3.5, null], ['Lower', null, 3.5]])
  })
})
