// Standalone, Twinmap-free offline route builder.
// Reads exported dungeon geometry (public/data/i<map>) + local rough guide (data/guides/i<map>.json)
// + classic-db spawns (public/data/i<map>/spawns.json), builds/caches a tiled Recast navmesh,
// routes loosely around geometry & stairs, and writes precomputed route.json (version 2).
// Usage: MAP=36|230|429 npm run routes (or MAP=all npm run routes)
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { surfaces } from './geometry'
import { loadSpawns, type Spawn } from './spawns'
import { crossings, walls } from './walls'
import { loadGuide } from './router/guides'
import { buildNavHandle } from './router/navmesh'
import { routeAllVariants, resolveStops, type RouteDiagnostics } from './router/guide-router'
import { prebakeRoute } from './router/prebake'
import { SegFlag, type PrecomputedRoute } from './router/types'

const ROOT = resolve(import.meta.dirname, '..')
const DEFAULT_DATA = resolve(ROOT, process.env.SOURCE_DIR ?? 'public/data')

export interface BuildRouteResult {
  route: PrecomputedRoute
  diagnostics: RouteDiagnostics
}

export async function buildDungeonRoute(
  map: number,
  dataDir = DEFAULT_DATA,
  opts?: { includeProps?: boolean; write?: boolean },
): Promise<BuildRouteResult> {
  const started = performance.now()
  const guide = loadGuide(map)
  const spawnsFile = join(dataDir, `i${map}`, 'spawns.json')
  const spawns: Spawn[] = existsSync(spawnsFile)
    ? (JSON.parse(readFileSync(spawnsFile, 'utf8')) as Spawn[])
    : (await loadSpawns(map)).spawns

  const nav = await buildNavHandle(dataDir, map, guide, { includeProps: opts?.includeProps ?? false })
  try {
    const resolvedStops = resolveStops(guide, nav, spawns)
    const { variants, diagnostics } = routeAllVariants(guide, nav, resolvedStops)
    const surf = surfaces(dataDir, map)
    const route = prebakeRoute({
      map,
      guide,
      nav,
      surfaces: surf,
      variants,
      stops: resolvedStops,
      wallCrossings: 0,
      buildMs: 0,
    })

    // Measure solid wall crossings against exported wall triangles as an independent quality check
    const wallTris = walls(dataDir, map)
    const allLines = Object.values(route.variants).flatMap((v) => v.lines)
    const compatLines = allLines.map((l) => ({
      side: l.side,
      at: l.at,
      h: l.h,
      gaps: l.flags.flatMap((f, idx) => (f & SegFlag.Gap ? [idx + 1] : [])),
    }))
    const hits = crossings(compatLines, wallTris)
    route.stats.wallCrossings = hits.filter((c) => !c.gap).length
    route.stats.buildMs = Math.round(performance.now() - started)

    if (opts?.write !== false) {
      writeFileSync(join(dataDir, `i${map}`, 'route.json'), JSON.stringify(route))
    }
    return { route, diagnostics }
  } finally {
    nav.destroy()
  }
}

/** Sample every line of a v2 PrecomputedRoute as [u, v, h] points (for build/floating.ts). */
export function precomputedRoutePoints(r: PrecomputedRoute): [number, number, number][] {
  const out: [number, number, number][] = []
  for (const variant of Object.values(r.variants)) {
    for (const l of variant.lines) {
      for (let k = 0; k < l.h.length; k++) {
        out.push([l.at[k * 2]!, l.at[k * 2 + 1]!, l.h[k]!])
      }
    }
  }
  return out
}

// CLI execution when invoked directly
if (import.meta.url === `file://${process.argv[1]}`) {
  const arg = process.env.MAP ?? process.argv[2] ?? '36'
  const maps = arg === 'all' ? [36, 230, 429] : arg.split(',').map(Number)
  for (const map of maps) {
    const { route, diagnostics } = await buildDungeonRoute(map, DEFAULT_DATA, { write: true })
    console.log(
      `map ${map} (${route.key}): ${route.stats.points} pts, ${route.stats.gaps} gaps, ` +
      `${route.stats.wallCrossings} wall crossings, maxDev ${diagnostics.maxDeviation.toFixed(1)} yd, ` +
      `top ${route.top}, ${route.stats.buildMs} ms`,
    )
    if (diagnostics.disconnectedLegs.length) {
      console.log(`  disconnected legs (${diagnostics.disconnectedLegs.length}):`)
      for (const leg of diagnostics.disconnectedLegs) {
        console.log(`    ${leg.lineId}: (${leg.from.map((n) => n.toFixed(1)).join(', ')}) -> (${leg.to.map((n) => n.toFixed(1)).join(', ')})`)
      }
    }
  }
}
