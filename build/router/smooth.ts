import type { NavHandle, NavPolyEdge } from './types'

type Point = [number, number, number]
type Portal = [Point, Point]
type Corner = { point: Point; index: number }

const STEP = 2.0

function triArea2(a: Point, b: Point, c: Point): number {
  return (b[0] - a[0]) * (c[2] - a[2]) - (c[0] - a[0]) * (b[2] - a[2])
}

function sameXZ(a: Point, b: Point): boolean {
  return a[0] === b[0] && a[2] === b[2]
}

function lerp(a: Point, b: Point, t: number): Point {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
}

function inset(edge: NavPolyEdge, fromCenter: Point): Portal {
  const { left, right } = edge
  const len = Math.hypot(right[0] - left[0], right[2] - left[2])
  let l = left, r = right
  if (len > 0.2) {
    const t = Math.min(1, len * 0.35) / len
    l = edge.leftIsWall ? lerp(left, right, t) : left
    r = edge.rightIsWall ? lerp(right, left, t) : right
  }
  return triArea2(fromCenter, l, r) < 0 ? [r, l] : [l, r]
}

function funnel(portals: Portal[]): Corner[] {
  let apex = { point: portals[0]![0], index: 0 }
  let left = apex, right = apex
  const corners = [apex]
  for (let i = 1; i < portals.length; i++) {
    const [l, r] = portals[i]!

    if (triArea2(apex.point, right.point, r) <= 0) {
      if (sameXZ(apex.point, right.point) || triArea2(apex.point, left.point, r) > 0) {
        right = { point: r, index: i }
      } else {
        apex = left
        corners.push(apex)
        i = apex.index
        left = right = apex
        continue
      }
    }
    if (triArea2(apex.point, left.point, l) >= 0) {
      if (sameXZ(apex.point, left.point) || triArea2(apex.point, right.point, l) < 0) {
        left = { point: l, index: i }
      } else {
        apex = right
        corners.push(apex)
        i = apex.index
        left = right = apex
      }
    }
  }
  corners.push({ point: portals[portals.length - 1]![0], index: portals.length - 1 })
  return corners
}

function footprintDistance(point: Point, verts: Point[]): number {
  let positive = false, negative = false, distance = Infinity
  for (let i = 0; i < verts.length; i++) {
    const a = verts[i]!, b = verts[(i + 1) % verts.length]!
    const area = triArea2(a, b, point)
    positive ||= area > 0
    negative ||= area < 0
    const du = b[0] - a[0], dv = b[2] - a[2]
    const lengthSq = du * du + dv * dv
    const t = lengthSq ? Math.max(0, Math.min(1, ((point[0] - a[0]) * du + (point[2] - a[2]) * dv) / lengthSq)) : 0
    distance = Math.min(distance, Math.hypot(point[0] - a[0] - t * du, point[2] - a[2] - t * dv))
  }
  return verts.length >= 3 && !(positive && negative) ? 0 : distance
}

export function smoothCorridor(nav: NavHandle, corridor: number[], start: Point, goal: Point): { points: Point[]; polyIds: number[] } {
  const samples: { point: Point; polyId: number }[] = []

  function appendRun(first: number, portals: Portal[]) {
    const corners = funnel(portals)
    let run: typeof samples = []
    for (let i = 1; i < corners.length; i++) {
      const a = corners[i - 1]!, b = corners[i]!
      const steps = Math.max(1, Math.ceil(Math.hypot(
        b.point[0] - a.point[0], b.point[1] - a.point[1], b.point[2] - a.point[2],
      ) / STEP))
      for (let j = i === 1 ? 0 : 1; j <= steps; j++) {
        const point = lerp(a.point, b.point, j / steps)
        let polyId = corridor[first + Math.max(0, a.index - 1)] ?? 0
        let nearest = Infinity, heightDelta = Infinity
        for (let k = Math.max(0, a.index - 1); k <= Math.min(portals.length - 2, b.index); k++) {
          const id = corridor[first + k]
          const poly = id === undefined ? undefined : nav.graph.polys[id]
          if (!poly) continue
          const distance = footprintDistance(point, poly.verts)
          const delta = Math.abs(point[1] - poly.center[1])
          if (distance < nearest || (distance === nearest && delta < heightDelta)) {
            nearest = distance
            heightDelta = delta
            polyId = poly.id
          }
        }
        point[1] = nav.heightAt(polyId, point[0], point[2], point[1])
        run.push({ point, polyId })
      }
    }

    for (let pass = 0; corridor.length > 1 && pass < 2; pass++) {
      run = run.map((sample, i) => {
        if (i === 0 || i === run.length - 1) return sample
        const { point: p, polyId } = sample
        const prev = run[i - 1]!.point, next = run[i + 1]!.point
        const u = 0.75 * p[0] + 0.125 * (prev[0] + next[0])
        const v = 0.75 * p[2] + 0.125 * (prev[2] + next[2])
        const hit = nav.findNearest(u, p[1], v, [1.5, 2.0, 1.5])
        if (!hit || Math.hypot(hit.point[0] - u, hit.point[2] - v) > 0.3) return sample
        const h = nav.heightAt(hit.polyId, u, v, p[1])
        if (Math.abs(h - p[1]) > 1.0) return sample
        const minWallDist = Math.min(nav.distanceToWall(polyId, ...p), 0.9)
        return nav.distanceToWall(hit.polyId, u, h, v) >= minWallDist
          ? { point: [u, h, v], polyId: hit.polyId }
          : sample
      })
    }
    for (const sample of run) samples.push(sample)
  }

  let first = 0
  let portals: Portal[] = [[start, start]]
  for (let i = 0; i < corridor.length - 1; i++) {
    const id = corridor[i]!, nextId = corridor[i + 1]!
    const edge = nav.graph.polys[id]?.edges.find(e => e.to === nextId)
    if (!edge) throw new Error(`Missing corridor edge ${id} -> ${nextId}`)
    if (edge.offMesh) {
      portals.push([edge.left, edge.left])
      appendRun(first, portals)
      // Subdivide gentle off-mesh links (e.g. stair-base ramps) into <= STEP increments so they stay smooth
      const d2 = Math.hypot(edge.right[0] - edge.left[0], edge.right[2] - edge.left[2])
      const dh = Math.abs(edge.right[1] - edge.left[1])
      if (d2 > 0.5 && dh / d2 <= Math.tan((55 * Math.PI) / 180)) {
        const steps = Math.ceil(Math.hypot(d2, dh) / STEP)
        for (let s = 1; s < steps; s++) samples.push({ point: lerp(edge.left, edge.right, s / steps), polyId: nextId })
      }
      first = i + 1
      portals = [[edge.right, edge.right]]
    } else {
      portals.push(inset(edge, nav.graph.polys[id]!.center))
    }
  }
  portals.push([goal, goal])
  appendRun(first, portals)

  const points: Point[] = []
  const polyIds: number[] = []
  for (const { point, polyId } of samples) {
    const prev = points[points.length - 1]
    if (prev && Math.hypot(point[0] - prev[0], point[1] - prev[1], point[2] - prev[2]) < 0.05) continue
    points.push(point)
    polyIds.push(polyId)
  }
  return { points, polyIds }
}
