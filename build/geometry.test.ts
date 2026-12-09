import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, test } from 'vitest'
import { loadNavGeometry, surfaces, type BridgePatch } from './geometry'

const DATA = resolve(import.meta.dirname, '..', 'public', 'data')

describe('build/geometry', () => {
  test('bridge patches emit upward-facing CCW triangles', () => {
    const patch: BridgePatch = {
      kind: 'bridge',
      name: 'Test Bridge',
      a: [100, -46.2, 200],
      b: [130, -46.2, 225],
      halfWidth: 5,
    }
    const g = loadNavGeometry(DATA, 999999, { patches: [patch] })
    expect(g.triCount).toBe(2)
    expect(g.indices.length).toBe(6)
    for (let t = 0; t < g.indices.length; t += 3) {
      const i0 = g.indices[t]! * 3, i1 = g.indices[t + 1]! * 3, i2 = g.indices[t + 2]! * 3
      const e1x = g.positions[i1]! - g.positions[i0]!, e1y = g.positions[i1 + 1]! - g.positions[i0 + 1]!, e1z = g.positions[i1 + 2]! - g.positions[i0 + 2]!
      const e2x = g.positions[i2]! - g.positions[i0]!, e2y = g.positions[i2 + 1]! - g.positions[i0 + 1]!, e2z = g.positions[i2 + 2]! - g.positions[i0 + 2]!
      const ny = e1z * e2x - e1x * e2z
      expect(ny).toBeGreaterThan(0)
    }
  })

  test.skipIf(!existsSync(join(DATA, 'i36', 'buildings.json')))('Deadmines surfaces and nav geometry load without Twinmap', () => {
    const s = surfaces(DATA, 36)
    const vanCleef = s.at(17886.9, 17150.7)
    expect(vanCleef.length).toBeGreaterThanOrEqual(2)
    const g1 = loadNavGeometry(DATA, 36)
    const g2 = loadNavGeometry(DATA, 36)
    expect(g1.triCount).toBeGreaterThan(50000)
    expect(g1.hash).toBe(g2.hash)
    expect(g1.bounds.min.every(Number.isFinite)).toBe(true)
    expect(g1.bounds.max.every(Number.isFinite)).toBe(true)
  })

  test.skipIf(!existsSync(join(DATA, 'i230', 'buildings.json')))('BRD surfaces and nav geometry load deterministically', () => {
    const s = surfaces(DATA, 230)
    expect(s.at(17158, 16328).length).toBeGreaterThan(0)
    const g = loadNavGeometry(DATA, 230)
    expect(g.triCount).toBeGreaterThan(150000)
    expect(g.lavaTriangles.length).toBeGreaterThan(0)
  })
})
