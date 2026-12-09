import { describe, expect, it } from 'vitest'
import { computeBuildingOrphans, computeGroundOrphans, computeSpotlight } from './orphans'
import type { PrecomputedRoute } from './router/types'
import type { Placed, V } from './walls'

const route = { top: 0 }
const STEP = 533.333333 / 128

const shell: V[] = [[60, 1, 30], [64, 1, 30], [64, 1, 34], [62, 1, 34], [60, 1, 34]]
function building(points: V[], indices: number[]): Placed {
  const shellStart = points.length
  const vertices = [...points, ...shell]
  const idx = Uint16Array.from([...indices, ...[0, 1, 2, 0, 2, 3, 0, 3, 4].map((i) => shellStart + i)])
  return {
    file: 'test', kind: 2, n: vertices.length, idx,
    draws: [{ start: 0, count: idx.length, textures: [0] }],
    at: (i) => vertices[i]!, texture: () => 0,
  }
}

describe('building orphan masks', () => {
  it('splits the arch at the cut and keeps each leg with route support', () => {
    const arch = building([
      [0, 1, 40], [2, 1, 40], [0, 10, 40], [2, 10, 40], [2, 16, 40],
      [12, 1, 40], [14, 1, 40], [12, 10, 40], [14, 10, 40], [12, 16, 40], [7, 18, 40],
    ], [0, 1, 2, 1, 3, 2, 2, 3, 4, 5, 6, 7, 6, 8, 7, 7, 8, 9, 4, 9, 10])
    const left: V = [1, 40, 0], right: V = [13, 40, 0]
    expect(computeBuildingOrphans(arch, route, [left, right]).tris).toEqual([])
    // A seam across the top is clipped. An unsupported right leg cannot inherit the left leg's support.
    const unsupported = computeBuildingOrphans(arch, route, [left])
    expect(unsupported.tris).toEqual([9, 12, 15])
    expect(unsupported.masks).toEqual([1, 1, 1])
  })

  it('marks a vine hanging through the cut', () => {
    const vine = building([
      [4, 8, 40], [5, 8, 40], [4, 11, 40], [5, 11, 40], [5, 17, 40],
    ], [0, 1, 2, 1, 3, 2, 2, 3, 4])
    expect(computeBuildingOrphans(vine, route, [[4, 40, 0]])).toMatchObject({
      tris: [0, 3, 6], masks: [1, 1, 1],
    })
  })

  it('keeps a detached bridge carrying the route in both views', () => {
    const bridge = building([[4, 8, 40], [9, 8, 40], [4, 8, 44], [9, 8, 44]], [0, 1, 2, 1, 3, 2])
    const withFloor = { top: 8, floors: [{ name: 'Crossing', floors: [{ name: 'Bridge', lo: 7, hi: 10 }] }] }
    expect(computeBuildingOrphans(bridge, withFloor, [[6, 42, 8]]).tris).toEqual([])
    expect(computeBuildingOrphans(bridge, withFloor, []).masks).toEqual([3, 3])
  })

  it('marks a beam saved by W1 by a point below it and keeps a table with floor support', () => {
    const piece = (y: number) => building([[4, y, 40], [9, y, 40], [4, y + 1, 44], [9, y + 1, 44]], [0, 1, 2, 1, 3, 2])
    const surfaceAt = () => [0]
    const beam = computeBuildingOrphans(piece(5), route, [[6, 42, 2.5]], [], surfaceAt)
    expect(beam.tris).toEqual([])
    expect(beam.hover).toEqual({ tris: [0, 3], masks: [1, 1] })
    const table = computeBuildingOrphans(piece(0), route, [[6, 42, -2]], [], surfaceAt)
    expect(table.tris).toEqual([])
    expect(table.hover.tris).toEqual([])
    expect(computeBuildingOrphans(piece(5), route, [[6, 42, 5]], [], surfaceAt).hover.tris).toEqual([])
    expect(computeBuildingOrphans(piece(5), route, [], [], surfaceAt).hover.tris).toEqual([])
  })
})

describe('hanging cutout masks', () => {
  function cutout(points: V[], indices: number[]): Placed {
    const b = building(points, indices)
    b.draws = [
      { start: 0, count: indices.length, textures: [0], blend: 1 },
      { start: indices.length, count: b.idx.length - indices.length, textures: [0] },
    ]
    return b
  }

  function crossingCutout(low: number, middle: number, high: number): Placed {
    return cutout([
      [4, low, 40], [4, middle, 40], [6, high, 40],
      [8, low, 40], [8, middle, 40], [6.1, high, 40],
    ], [0, 1, 2, 3, 4, 5])
  }

  it('marks a hanging curtain crossing the cut, welding its seam above the cut', () => {
    const curtain = crossingCutout(8, 10, 15)
    const withFloors = { ...route, floors: [{ name: 'Curtain', floors: [
      { name: 'Lower', lo: 0, hi: 1 }, { name: 'Upper', lo: 4, hi: 8 },
    ] }] }
    const result = computeBuildingOrphans(curtain, withFloors, [], [], () => [4])
    expect(result.cutout).toEqual({ tris: [0, 3], masks: [5, 5] })
  })

  it('keeps a railing one yard above a walkable floor even when it crosses the cut over the route', () => {
    const railing = crossingCutout(1, 1.5, 2.5)
    const walked: V[] = [[6, 40, -2]]
    const lowCut = { top: -10 }
    expect(computeBuildingOrphans(railing, lowCut, walked, [], () => [0], walked).cutout.tris).toEqual([])
    expect(computeBuildingOrphans(railing, lowCut, walked, [], () => [-2], walked).cutout.tris).toEqual([0, 3])
  })

  it('marks a banner below the cut when it hangs five yards above the walked route', () => {
    const banner = cutout([
      [4, 5, 40], [8, 5, 40], [8, 6, 40], [6, 6, 40], [4, 6, 40],
    ], [0, 1, 2, 0, 2, 3, 0, 3, 4])
    const walked: V[] = [[6, 40, 0]]
    const surfaceAt = () => [0]
    const result = computeBuildingOrphans(banner, route, walked, [], surfaceAt, walked)
    expect(result.cutout).toEqual({ tris: [0, 3, 6], masks: [1, 1, 1] })
    expect(computeBuildingOrphans(banner, route, walked, [], surfaceAt).cutout.tris).toEqual([])
  })
})

describe('ground orphan masks', () => {
  it('marks the unsupported hilltop and keeps the valley carrying the route', () => {
    const heights = new Int16Array(129 ** 2).fill(30 * 4)
    for (let r = 10; r < 19; r++) {
      heights.fill(-10 * 4, r * 129 + 10, r * 129 + 19)
      heights.fill(8 * 4, r * 129 + 40, r * 129 + 49)
    }
    const blocks = [{ col: 0, row: 0, heights }]
    const carried: V[] = [[14.5 * STEP, 14.5 * STEP, -10]]
    const expected = Array.from({ length: 10 }, (_, r) =>
      Array.from({ length: 10 }, (_, c) => [(r + 9) * 128 + c + 39, 1]).flat()).flat()
    expect(computeGroundOrphans(blocks, route, carried)).toEqual({ '0/0': expected })
  })

  it('joins cells across block borders before applying the 64-cell minimum', () => {
    const heights = new Int16Array(129 ** 2)
    const west = new Uint8Array(128 ** 2).fill(0x80), east = west.slice()
    for (let r = 0; r < 8; r++) {
      west.fill(0, r * 128 + 124, (r + 1) * 128)
      east.fill(0, r * 128, r * 128 + 4)
    }
    const blocks = [{ col: 1, row: 0, heights, kinds: east }, { col: 0, row: 0, heights, kinds: west }]
    const carried: V[] = [[125.5 * STEP, 3.5 * STEP, 0]]
    expect(computeGroundOrphans(blocks, route, carried)).toEqual({})
    expect(computeGroundOrphans(blocks.slice(1), route, carried)['0/0']).toHaveLength(64)
  })

  it('reconnects a ground island when spotlight lifts the cut over a ridge', () => {
    const heights = new Int16Array(129 ** 2)
    const kinds = new Uint8Array(128 ** 2).fill(0x80)
    for (let r = 0; r <= 8; r++) heights.fill(20 * 4, r * 129 + 16, r * 129 + 25)
    for (let r = 0; r < 8; r++) kinds.fill(0, r * 128, r * 128 + 48)
    const blocks = [{ col: 0, row: 0, heights, kinds }]
    const carried: V[] = [[2.5 * STEP, 3.5 * STEP, 0]]
    const spotlight = {
      header: { u0: 0, v0: 0, w: 67, h: 67, cell: 8, views: 1 },
      data: new Uint8Array(67 ** 2).fill(50),
    }
    expect(computeGroundOrphans(blocks, route, carried)['0/0']).toHaveLength(24 * 8 * 2)
    expect(computeGroundOrphans(blocks, route, carried, undefined, spotlight)).toEqual({})
  })
})

describe('spotlight distance field', () => {
  it('measures distance to the segment and filters by floor with an all-route fallback', () => {
    const testRoute: PrecomputedRoute = {
      version: 2, key: 'test', map: 0, source: 'test', top: 30, stops: [],
      stats: { points: 4, gaps: 0, breaks: 0, wallCrossings: 0, buildMs: 0 },
      variants: { test: { stopOrder: [], lines: [
        { id: 'lower', side: false, at: [4, 4, 84, 4], h: [0, 0], cover: [], flags: [] },
        { id: 'upper', side: false, at: [4, 44, 84, 44], h: [30, 30], cover: [], flags: [] },
      ] } },
      floors: [{ name: 'Test', floors: [{ name: 'Lower', lo: -1, hi: 1 }, { name: 'Empty', lo: 90, hi: 100 }] }],
    }
    const { header, data } = computeSpotlight([{ col: 0, row: 0 }], testRoute)!
    expect(header).toEqual({ u0: 0, v0: 0, w: 67, h: 67, cell: 8, views: 3 })
    const at = (view: number, x: number, z: number) => data[(view * header.h + z) * header.w + x]
    expect(at(1, 5, 0)).toBe(0)
    expect(at(1, 5, 5)).toBe(40)
    expect(at(0, 5, 5)).toBe(0)
    expect(at(2, 5, 5)).toBe(0)
    expect(at(1, 15, 0)).toBe(40)
    expect(at(1, 66, 66)).toBe(255)
    expect(computeSpotlight([], testRoute)).toBeNull()
  })
})
