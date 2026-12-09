import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, test } from 'vitest'
import { loadGuide } from './guides'
import { buildNavHandle } from './navmesh'

const DATA = resolve(import.meta.dirname, '..', '..', 'public', 'data')

test.skipIf(!existsSync(join(DATA, 'i36', 'buildings.json')))('builds and reloads the Deadmines navigation graph', async () => {
  const guide = loadGuide(36)
  const cacheDir = mkdtempSync(join(tmpdir(), 'deadmines-navmesh-'))
  const started = performance.now()
  try {
    const nav = await buildNavHandle(DATA, 36, guide, { cacheDir })
    const coldMs = performance.now() - started
    const { polys, byRef } = nav.graph
    try {
      expect(polys.length).toBeGreaterThan(0)
      expect(byRef.size).toBe(polys.length)
      const edgeCount = polys.reduce((count, poly) => count + poly.edges.length, 0)
      expect(edgeCount).toBeGreaterThan(polys.length)
      expect(polys.every(poly => poly.edges.every(edge =>
        polys[edge.to]?.edges.some(reverse => reverse.to === poly.id),
      ))).toBe(true)

      const entrance = guide.entrances[0]!
      const vanCleef = guide.stops.find(stop => stop.name === 'Edwin VanCleef')!
      for (const { u, v, hHint } of [entrance, vanCleef]) {
        const nearest = nav.findNearest(u, hHint!, v)
        expect(nearest).not.toBeNull()
        const { polyId, point: [x, y, z] } = nearest!
        expect(Math.abs(nav.heightAt(polyId, x, z, y - 10) - y)).toBeLessThan(0.2)
        expect(nav.findColumn(x, z, 0.5).some(deck => Math.abs(deck.h - y) < 0.2)).toBe(true)
        const poly = polys[polyId]!
        expect(poly.wallDist).toBeGreaterThan(0)
        expect(nav.distanceToWall(polyId, ...poly.center)).toBeCloseTo(poly.wallDist)
      }
      console.info(`Deadmines: ${polys.length} polygons, ${edgeCount} directed edges, ${coldMs.toFixed(0)} ms cold`)
    } finally {
      nav.destroy()
    }

    expect(readdirSync(cacheDir)).toEqual([expect.stringMatching(/^i36-.*-[0-9a-f]{8}\.bin$/)])
    const reloadStarted = performance.now()
    const cached = await buildNavHandle(DATA, 36, guide, { cacheDir })
    try {
      expect(cached.graph.polys).toEqual(polys)
      console.info(`Deadmines: ${(performance.now() - reloadStarted).toFixed(0)} ms cached build and comparison`)
    } finally {
      cached.destroy()
    }
  } finally {
    rmSync(cacheDir, { recursive: true, force: true })
  }
})
