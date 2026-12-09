import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { init, NavMeshQuery, exportNavMesh, importNavMesh } from 'recast-navigation'
import { generateTiledNavMesh } from 'recast-navigation/generators'
import { loadNavGeometry, type BridgePatch } from '../geometry'
import type { GuideFile, NavHandle, NavPoly, NavPolyEdge, PolyGraph } from './types'

export const NAV_CONFIG = {
  cs: 0.25, ch: 0.15,
  walkableSlopeAngle: 55, walkableHeight: 12, walkableClimb: 8, walkableRadius: 2,
  tileSize: 64, maxSimplificationError: 1.3, minRegionArea: 4, mergeRegionArea: 16,
  maxVertsPerPoly: 6, detailSampleDist: 6, detailSampleMaxError: 0.5,
  borderSize: 5, expectedLayersPerTile: 8, maxObstacles: 0,
}
const CONFIG_HASH = createHash('sha256').update(JSON.stringify(NAV_CONFIG)).digest('hex').slice(0, 8)
const CACHE_DIR = resolve(import.meta.dirname, '..', '..', '.cache', 'navmesh')
const CELL_SIZE = 8
const DT_NULL_LINK = 0xffffffff
const DT_EXT_LINK = 0x8000
const DT_POLYTYPE_GROUND = 0
let initialized: ReturnType<typeof init> | undefined

type Point = NavPoly['center']
type Segment = [Point, Point]
type NavMesh = ReturnType<typeof importNavMesh>['navMesh']
type MeshTile = ReturnType<NavMesh['getTile']>

function cellKey(u: number, v: number): string {
  return `${Math.floor(u / CELL_SIZE)},${Math.floor(v / CELL_SIZE)}`
}

function* boxCells(u0: number, v0: number, u1: number, v1: number): Generator<string> {
  for (let u = Math.floor(u0 / CELL_SIZE); u <= Math.floor(u1 / CELL_SIZE); u++) {
    for (let v = Math.floor(v0 / CELL_SIZE); v <= Math.floor(v1 / CELL_SIZE); v++) yield `${u},${v}`
  }
}

function indexBounds(index: Map<string, number[]>, points: Point[], id: number): void {
  const us = points.map(p => p[0]), vs = points.map(p => p[2])
  for (const cell of boxCells(Math.min(...us), Math.min(...vs), Math.max(...us), Math.max(...vs))) {
    const bucket = index.get(cell)
    if (bucket) bucket.push(id)
    else index.set(cell, [id])
  }
}

function lerp(a: Point, b: Point, t: number): Point {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
}

function segmentT(u: number, v: number, a: Point, b: Point): number {
  const du = b[0] - a[0], dv = b[2] - a[2]
  const span = du * du + dv * dv
  return span === 0 ? 0 : Math.max(0, Math.min(1, ((u - a[0]) * du + (v - a[2]) * dv) / span))
}

function segmentDistanceSq(u: number, v: number, a: Point, b: Point): number {
  const [x, , z] = lerp(a, b, segmentT(u, v, a, b))
  return (u - x) ** 2 + (v - z) ** 2
}

function distance(a: Point, b: Point): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
}

function onBridge([u, h, v]: Point, patch: BridgePatch): boolean {
  const [x, y, z] = lerp(patch.a, patch.b, segmentT(u, v, patch.a, patch.b))
  return Math.abs(h - y) <= 2 && Math.hypot(u - x, v - z) <= patch.halfWidth + 1
}

function lavaAt(triangles: Float32Array): (center: Point) => boolean {
  const index = new Map<string, number[]>()
  const point = (i: number): Point => [triangles[i]!, triangles[i + 1]!, triangles[i + 2]!]
  for (let i = 0; i < triangles.length; i += 9) {
    indexBounds(index, [point(i), point(i + 3), point(i + 6)], i)
  }
  return ([u, h, v]) => (index.get(cellKey(u, v)) ?? []).some(i => {
    const a = point(i), b = point(i + 3), c = point(i + 6)
    const bx = b[0] - a[0], bz = b[2] - a[2], cx = c[0] - a[0], cz = c[2] - a[2]
    const x = u - a[0], z = v - a[2]
    const area = bx * cz - bz * cx
    if (area === 0) return false
    const s = (x * cz - z * cx) / area, t = (bx * z - bz * x) / area
    if (s < 0 || t < 0 || s + t > 1) return false
    const delta = a[1] + s * (b[1] - a[1]) + t * (c[1] - a[1]) - h
    return delta >= -0.5 && delta <= 12
  })
}

function extractGraph(navMesh: NavMesh, lava: Float32Array, patches: BridgePatch[], navCfg: typeof NAV_CONFIG) {
  const graph: PolyGraph = { polys: [], byRef: new Map() }
  const { polys, byRef } = graph
  const columns = new Map<string, number[]>()
  const isLava = lavaAt(lava)
  const sources: { tile: MeshTile; poly: ReturnType<MeshTile['polys']> }[] = []
  for (let i = 0; i < navMesh.getMaxTiles(); i++) {
    const tile = navMesh.getTile(i)
    const header = tile?.header()
    if (!header) continue
    for (let j = 0; j < header.polyCount(); j++) {
      const poly = tile.polys(j)
      if (poly.getType() !== DT_POLYTYPE_GROUND) continue
      const ref = navMesh.encodePolyId(tile.salt(), i, j) >>> 0
      const verts: Point[] = []
      const center: Point = [0, 0, 0]
      const count = poly.vertCount()
      for (let k = 0; k < count; k++) {
        const offset = poly.verts(k) * 3
        const u = tile.verts(offset), h = tile.verts(offset + 1), v = tile.verts(offset + 2)
        verts.push([u, h, v])
        center[0] += u / count
        center[1] += h / count
        center[2] += v / count
      }
      const id = polys.length
      byRef.set(ref, id)
      indexBounds(columns, verts, id)
      polys.push({ id, ref, verts, center, edges: [], wallDist: 0.5, lava: isLava(center), bridge: patches.some(p => onBridge(center, p)) })
      sources.push({ tile, poly })
    }
  }

  const walls = polys.map(({ verts, id }) => {
    const { tile, poly } = sources[id]!
    const portals: { lo: number; hi: number }[][] = verts.map(() => [])
    for (let idx = poly.firstLink() >>> 0; idx !== DT_NULL_LINK;) {
      const link = tile.links(idx)
      idx = link.next() >>> 0
      const edge = link.edge(), to = byRef.get(link.ref() >>> 0)
      if (to === undefined || edge >= verts.length) continue
      const a = verts[edge]!, b = verts[(edge + 1) % verts.length]!
      const external = (poly.neis(edge) & DT_EXT_LINK) !== 0
      const lo = external ? link.bmin() / 255 : 0, hi = external ? link.bmax() / 255 : 1
      portals[edge]!.push({ lo, hi })
      const va = lerp(a, b, lo), vb = lerp(a, b, hi)
      const origin = polys[id]!, target = polys[to]!
      const du = target.center[0] - origin.center[0], dv = target.center[2] - origin.center[2]
      const [left, right] = du * (va[2] - vb[2]) - dv * (va[0] - vb[0]) >= 0 ? [va, vb] : [vb, va]
      origin.edges.push({ to, left, right, leftIsWall: false, rightIsWall: false, dist: distance(origin.center, target.center) })
    }

    const segments: Segment[] = []
    for (const [edge, spans] of portals.entries()) {
      const a = verts[edge]!, b = verts[(edge + 1) % verts.length]!
      let start = 0
      for (const { lo, hi } of spans.sort((a, b) => a.lo - b.lo)) {
        if (lo > start) segments.push([lerp(a, b, start), lerp(a, b, lo)])
        start = Math.max(start, hi)
      }
      if (start < 1) segments.push([lerp(a, b, start), b])
    }
    return segments
  })

  // Cross-tile endpoints are quantized to 1/255th of a tile edge.
  const tolerance = navCfg.tileSize * navCfg.cs / 255
  const touchesWall = ([u, h, v]: Point, id: number): boolean => walls[id]!.some(([a, b]) => {
    const [x, y, z] = lerp(a, b, segmentT(u, v, a, b))
    return Math.abs(h - y) <= navCfg.walkableClimb * navCfg.ch && Math.hypot(u - x, v - z) <= tolerance
  })
  for (const poly of polys) {
    for (const edge of poly.edges) {
      edge.leftIsWall = touchesWall(edge.left, poly.id) || touchesWall(edge.left, edge.to)
      edge.rightIsWall = touchesWall(edge.right, poly.id) || touchesWall(edge.right, edge.to)
    }
  }
  return { graph, walls, columns }
}

// Recast JS 0.44 does not bind Detour's wall query. Walk surface portals within the best distance found.
function wallDistance(graph: PolyGraph, walls: Segment[][], id: number, u: number, v: number): number {
  if (!graph.polys[id]) return 0.5
  let best = Infinity
  const seen = new Set([id])
  const pending = [id]
  while (pending.length && best > 0) {
    const current = pending.pop()!
    for (const [a, b] of walls[current]!) best = Math.min(best, segmentDistanceSq(u, v, a, b))
    for (const edge of graph.polys[current]!.edges) {
      if (edge.offMesh || seen.has(edge.to) || segmentDistanceSq(u, v, edge.left, edge.right) > best) continue
      seen.add(edge.to)
      pending.push(edge.to)
    }
  }
  return Number.isFinite(best) ? Math.sqrt(best) : 0.5
}

/** 2D [minU, minV, maxU, maxV] bounds of a guide with generous margin so scenic out-of-bounds ADT tiles never overflow Detour's maxTiles. */
function guideBounds(guide: GuideFile, margin = 200): [number, number, number, number] | undefined {
  let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity
  const add = (u: number, v: number): void => {
    if (!Number.isFinite(u) || !Number.isFinite(v)) return
    u0 = Math.min(u0, u); v0 = Math.min(v0, v); u1 = Math.max(u1, u); v1 = Math.max(v1, v)
  }
  for (const e of guide.entrances) add(e.u, e.v)
  for (const s of guide.stops) add(s.u, s.v)
  for (const l of guide.guides) for (const pt of l.points) add(pt[0], pt[1])
  for (const p of guide.patches ?? []) {
    if (p.kind === 'bridge') { add(p.a[0], p.a[2]); add(p.b[0], p.b[2]) }
    else if (p.kind === 'jump') { add(p.from[0], p.from[2]); add(p.to[0], p.to[2]) }
  }
  if (!Number.isFinite(u0)) return undefined
  return [Math.floor(u0 - margin), Math.floor(v0 - margin), Math.ceil(u1 + margin), Math.ceil(v1 + margin)]
}

export async function buildNavHandle(
  dir: string,
  map: number,
  guide: GuideFile,
  opts?: { includeProps?: boolean; cacheDir?: string },
): Promise<NavHandle> {
  await (initialized ??= init())
  const bridgePatches: BridgePatch[] = guide.patches?.filter(p => p.kind === 'bridge') ?? []
  const bounds = guideBounds(guide)
  const geom = loadNavGeometry(dir, map, { includeProps: opts?.includeProps ?? false, patches: bridgePatches, skipFloating: true, bounds })
  if (!geom.indices.length) throw new Error(`No navigation geometry for map ${map}`)
  const spanU = Math.max(1, geom.bounds.max[0] - geom.bounds.min[0])
  const spanV = Math.max(1, geom.bounds.max[2] - geom.bounds.min[2])
  let tileSize = NAV_CONFIG.tileSize
  const tileCount = (ts: number) => Math.ceil(spanU / (ts * NAV_CONFIG.cs)) * Math.ceil(spanV / (ts * NAV_CONFIG.cs))
  while (tileCount(tileSize) > 14000 && tileSize < 256) tileSize *= 2
  if (tileCount(tileSize) > 14000) throw new Error(`Navmesh map ${map}: ${tileCount(tileSize)} tiles exceeds 14000 cap even at tileSize ${tileSize}`)
  const navCfg = tileSize === NAV_CONFIG.tileSize ? NAV_CONFIG : { ...NAV_CONFIG, tileSize }
  const cfgHash = tileSize === NAV_CONFIG.tileSize
    ? CONFIG_HASH
    : createHash('sha256').update(JSON.stringify(navCfg)).digest('hex').slice(0, 8)
  const cacheDir = opts?.cacheDir ?? CACHE_DIR
  const cacheFile = join(cacheDir, `i${map}-${geom.hash}-${cfgHash}.bin`)
  let cached = existsSync(cacheFile)
  function loadMesh(): NavMesh {
    if (cached) {
      try {
        const imported = importNavMesh(new Uint8Array(readFileSync(cacheFile)))
        if (imported.navMesh && imported.navMesh.getMaxTiles() > 0) return imported.navMesh
        imported.navMesh?.destroy()
      } catch {
        // fall through to clean rebuild
      }
      rmSync(cacheFile, { force: true })
      cached = false
    }
    const result = generateTiledNavMesh(geom.positions, geom.indices, navCfg)
    if (!result.success) throw new Error(`Navmesh build failed for map ${map}: ${result.error}`)
    return result.navMesh
  }
  const navMesh = loadMesh()
  let query: NavMeshQuery | undefined
  try {
    const navQuery = query = new NavMeshQuery(navMesh, { maxNodes: 8192 })
    const { graph, walls, columns } = extractGraph(navMesh, geom.lavaTriangles, bridgePatches, navCfg)
    if (!graph.polys.length) throw new Error(`No walkable navigation polygons for map ${map}`)
    for (const poly of graph.polys) poly.wallDist = wallDistance(graph, walls, poly.id, poly.center[0], poly.center[2])

    const findNearest: NavHandle['findNearest'] = (u, h, v, [x, y, z] = [6, 8, 6]) => {
      const result = navQuery.findNearestPoly({ x: u, y: h, z: v }, { halfExtents: { x, y, z } })
      const polyId = graph.byRef.get(result.nearestRef >>> 0)
      return result.success && polyId !== undefined
        ? { polyId, point: [result.nearestPoint.x, result.nearestPoint.y, result.nearestPoint.z] }
        : null
    }
    for (const patch of guide.patches ?? []) {
      if (patch.kind !== 'jump') continue
      const from = findNearest(...patch.from, [2, 1.5, 2]) ?? findNearest(...patch.from)
      const to = findNearest(...patch.to, [2, 1.5, 2]) ?? findNearest(...patch.to)
      if (!from || !to) continue
      const jump: NavPolyEdge = { to: to.polyId, left: from.point, right: to.point, leftIsWall: false, rightIsWall: false, dist: distance(from.point, to.point), offMesh: true }
      graph.polys[from.polyId]!.edges.push(jump)
      if (patch.bidirectional) {
        graph.polys[to.polyId]!.edges.push({ ...jump, to: from.polyId, left: to.point, right: from.point })
      }
    }

    const rev: number[][] = Array.from({ length: graph.polys.length }, () => [])
    for (const p of graph.polys) for (const e of p.edges) rev[e.to]!.push(p.id)
    const comp = new Int32Array(graph.polys.length).fill(-1)
    let nextComp = 0
    for (let i = 0; i < graph.polys.length; i++) {
      if (comp[i] !== -1) continue
      const cid = nextComp++
      const q = [i]
      comp[i] = cid
      for (let qi = 0; qi < q.length; qi++) {
        const cur = q[qi]!
        for (const e of graph.polys[cur]!.edges) {
          if (comp[e.to] === -1) { comp[e.to] = cid; q.push(e.to) }
        }
        for (const prev of rev[cur]!) {
          if (comp[prev] === -1) { comp[prev] = cid; q.push(prev) }
        }
      }
    }

    const findColumn: NavHandle['findColumn'] = (u, v, radius) => {
      if (radius < 0 || ![u, v, radius].every(Number.isFinite)) return []
      const ids = new Set<number>()
      for (const cell of boxCells(u - radius, v - radius, u + radius, v + radius)) {
        for (const id of columns.get(cell) ?? []) ids.add(id)
      }
      const hits: (ReturnType<NavHandle['findColumn']>[number] & { offset: number })[] = []
      for (const polyId of ids) {
        const { ref, center } = graph.polys[polyId]!
        const result = navQuery.closestPointOnPoly(ref, { x: u, y: center[1], z: v })
        if (!result.success) continue
        const { x, y, z } = result.closestPoint
        const offset = Math.hypot(x - u, z - v)
        if (offset <= radius) hits.push({ polyId, h: y, point: [x, y, z], offset })
      }
      hits.sort((a, b) => a.offset - b.offset || b.h - a.h)
      const decks: ReturnType<NavHandle['findColumn']> = []
      for (const { polyId, h, point } of hits) {
        if (!decks.some(deck => comp[deck.polyId] === comp[polyId] && Math.abs(deck.h - h) <= 2)) {
          decks.push({ polyId, h, point })
        }
      }
      return decks.sort((a, b) => b.h - a.h)
    }

    if (!cached) {
      mkdirSync(cacheDir, { recursive: true })
      const tempFile = `${cacheFile}.${randomUUID()}.tmp`
      try {
        writeFileSync(tempFile, exportNavMesh(navMesh))
        renameSync(tempFile, cacheFile)
      } finally {
        rmSync(tempFile, { force: true })
      }
    }

    let destroyed = false
    return {
      graph, findNearest, findColumn,
      heightAt(polyId, u, v, fallbackH) {
        const poly = graph.polys[polyId]
        if (!poly) return fallbackH
        const result = navQuery.getPolyHeight(poly.ref, { x: u, y: poly.center[1], z: v })
        if (result.success && Number.isFinite(result.height)) return result.height
        const closest = navQuery.closestPointOnPoly(poly.ref, { x: u, y: poly.center[1], z: v })
        return closest.success && Number.isFinite(closest.closestPoint.y) ? closest.closestPoint.y : fallbackH
      },
      distanceToWall: (id, u, _h, v) => wallDistance(graph, walls, id, u, v),
      destroy() {
        if (destroyed) return
        destroyed = true
        navQuery.destroy()
        navMesh.destroy()
      },
    }
  } catch (error) {
    query?.destroy()
    navMesh.destroy()
    throw error
  }
}
