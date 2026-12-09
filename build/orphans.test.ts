import { describe, expect, it } from 'vitest'
import { computeBuildingOrphans, computeGroundOrphans } from './orphans'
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
})
