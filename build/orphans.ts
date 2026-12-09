import { existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { deflateSync, inflateSync } from 'node:zlib'
import { HIDDEN_TEXTURES } from '../src/hidden'
import { precomputedRoutePoints } from './build-routes'
import { surfaces } from './geometry'
import type { PrecomputedRoute } from './router/types'
import type { Spawn } from './spawns'
import { createUnionFind } from './union-find'
import { floatingOf, placed, type Placed, type V } from './walls'

const ROOF = 8, MIN_VERTS = 4
const WIDTH = 128, SIDE = WIDTH + 1, BLOCK_CELLS = WIDTH * WIDTH
const BLOCK_YARDS = 533.333333, STEP = BLOCK_YARDS / WIDTH, CELLS = 64 * WIDTH
const HOLE = 0x80, TUNNEL_ROOF = 6, MIN_CELLS = 64

type View = { cut: number; roof: number; below: number; box: [number, number, number, number] }
type BuildingMask = { tris: number[]; masks: number[] }
type LargeComponent = { view: number; tris: number[] }
type GroundBlock = { col: number; row: number; heights: Int16Array; kinds?: Uint8Array }
type SurfaceAt = (u: number, v: number) => number[]
export type SpotlightHead = { u0: number; v0: number; w: number; h: number; cell: number; views: number }
type Spotlight = { header: SpotlightHead; data: Uint8Array }

function viewsOf(route: Pick<PrecomputedRoute, 'top' | 'floors'>): View[] {
  const cut = Math.ceil(route.top + 12)
  const whole: View['box'] = [-1e9, -1e9, 1e9, 1e9]
  const floors = (route.floors ?? []).flatMap((area) => area.floors.map((f): View => ({
    cut, roof: (f.hi ?? Infinity) + ROOF, below: (f.lo ?? -Infinity) - 1, box: area.box ?? whole,
  })))
  return [{ cut, roof: Infinity, below: -Infinity, box: whole }, ...floors.slice(0, 23)]
}

function inside(view: View, u: number, v: number): boolean {
  const [u0, v0, u1, v1] = view.box
  return u >= u0 && u <= u1 && v >= v0 && v <= v1
}

function carriedInView(carried: readonly V[], view: View, bit: number): V[] {
  return carried.filter(([u, v, h]) => {
    const inBox = inside(view, u, v)
    return h <= (inBox ? Math.min(view.cut, view.roof) : view.cut) && (!bit || (inBox && h >= view.below - 3))
  })
}

function hasFloorSupport(surfaceAt: SurfaceAt, [u, y, v]: V, lo: V, hi: V, gap: number): boolean {
  const thick = hi[1] - lo[1] >= 0.3
  return surfaceAt(u, v).some((h) => y - h <= gap && (thick ? h <= lo[1] + 0.25 : h < lo[1] - 0.1))
}

/** Mesh vertices are [u, h, v]. Carried points are [u, v, h]. */
export function computeBuildingOrphans(
  b: Placed,
  route: Pick<PrecomputedRoute, 'top' | 'floors'>,
  carried: readonly V[],
  floating: readonly number[] = [],
  surfaceAt?: SurfaceAt,
  routePoints: readonly V[] = [],
): BuildingMask & { large: LargeComponent[]; hover: BuildingMask; cutout: BuildingMask } {
  const excluded = new Set(floating)
  const eligible: number[] = [], cutouts: number[] = []
  const points: V[] = [], seams: string[] = []
  if (b.kind === 2) for (const d of b.draws) {
    if (d.ceiling || d.liquid) continue
    for (let t = d.start; t < d.start + d.count; t += 3) {
      if (excluded.has(t) || HIDDEN_TEXTURES.has(b.texture(d, t))) continue
      eligible.push(t)
      if (d.blend === 1) cutouts.push(t)
      for (let j = t; j < t + 3; j++) {
        const i = b.idx[j]!
        if (points[i]) continue
        points[i] = b.at(i)
        seams[i] = points[i]!.map((x) => Math.round(x * 4)).join()
      }
    }
  }
  const masks = new Uint32Array(b.idx.length / 3), large: LargeComponent[] = []
  const hoverMasks = surfaceAt && new Uint32Array(masks.length)
  const cutoutMasks = surfaceAt && cutouts.length ? new Uint32Array(masks.length) : undefined
  if (!eligible.length) return { tris: [], masks: [], large, hover: packBuildingMasks(), cutout: packBuildingMasks() }

  viewsOf(route).forEach((view, bit) => {
    const { find, join } = createUnionFind(b.n)
    const visible = new Uint8Array(b.n)
    points.forEach(([u, h, v], i) => {
      if (h <= (inside(view, u, v) ? Math.min(view.cut, view.roof) : view.cut)) visible[i] = 1
    })
    const anchors = new Int32Array(eligible.length).fill(-1)
    eligible.forEach((t, k) => {
      for (let j = t; j < t + 3; j++) {
        const i = b.idx[j]!
        if (!visible[i]) continue
        visible[i] = 2
        if (anchors[k] === -1) anchors[k] = i
        else join(anchors[k]!, i)
      }
    })
    const seen = new Map<string, number>()
    for (let i = 0; i < b.n; i++) {
      if (visible[i] !== 2) continue
      const key = seams[i]!, other = seen.get(key)
      if (other === undefined) seen.set(key, i)
      else join(i, other)
    }
    type Component = { verts: number; lo: V; hi: V; tris: number[] }
    const components = new Map<number, Component>()
    let shell: Component | undefined
    for (let i = 0; i < b.n; i++) {
      if (visible[i] !== 2) continue
      const root = find(i), p = points[i]!
      let part = components.get(root)
      if (!part) components.set(root, part = { verts: 0, lo: [...p], hi: [...p], tris: [] })
      part.verts++
      for (const axis of [0, 1, 2] as const) {
        part.lo[axis] = Math.min(part.lo[axis], p[axis])
        part.hi[axis] = Math.max(part.hi[axis], p[axis])
      }
    }
    for (const part of components.values()) {
      if (!shell || part.verts > shell.verts) shell = part
    }
    const support = carriedInView(carried, view, bit)
    const orphans = new Map<number, Component>()
    const hoverSamples = new Map<number, number>()
    for (const [root, part] of components) {
      if (part === shell || part.verts < MIN_VERTS) continue
      const { lo, hi } = part
      if (!support.some(([u, v, h]) =>
        u >= lo[0] - 2 && u <= hi[0] + 2 && v >= lo[2] - 2 && v <= hi[2] + 2 &&
        h >= lo[1] - 3 && h <= hi[1] + 4)) {
        orphans.set(root, part)
      } else if (surfaceAt && !support.some(([u, v, h]) =>
        u >= lo[0] && u <= hi[0] && v >= lo[2] && v <= hi[2] &&
        h >= lo[1] - 1 && h <= hi[1] + 3)) {
        hoverSamples.set(root, 0)
      }
    }
    if (surfaceAt && hoverSamples.size) for (const i of seen.values()) {
      const root = find(i), samples = hoverSamples.get(root)
      if (samples === undefined || samples >= 16) continue
      const { lo, hi } = components.get(root)!
      const p = points[i]!
      if (p[1] > lo[1] + 0.5) continue
      if (hasFloorSupport(surfaceAt, p, lo, hi, 3)) hoverSamples.delete(root)
      else hoverSamples.set(root, samples + 1)
    }
    anchors.forEach((anchor, k) => {
      if (anchor < 0) return
      const root = find(anchor), part = orphans.get(root)
      const t = eligible[k]!
      if (part) {
        masks[t / 3]! |= 1 << bit
        part.tris.push(t)
      } else if (hoverMasks && hoverSamples.has(root)) {
        hoverMasks[t / 3]! |= 1 << bit
      }
    })
    for (const { tris } of orphans.values()) {
      if (tris.length > masks.length * 0.05) large.push({ view: bit, tris })
    }
    markCutouts(visible, support, view, bit)
  })
  return { ...packBuildingMasks(masks), large, hover: packBuildingMasks(hoverMasks), cutout: packBuildingMasks(cutoutMasks) }

  function markCutouts(visible: Uint8Array, support: readonly V[], view: View, bit: number): void {
    if (!surfaceAt || !hoverMasks || !cutoutMasks) return
    const flag = 1 << bit
    const { find, join } = createUnionFind(b.n)
    const seen = new Map<string, number>(), below = new Set<number>()
    const triangles: { t: number; anchor: number; crossesCut: boolean }[] = []
    for (const t of cutouts) {
      if ((masks[t / 3]! | hoverMasks[t / 3]!) & flag) continue
      const vertices = [b.idx[t]!, b.idx[t + 1]!, b.idx[t + 2]!]
      const under = vertices.filter((i) => visible[i])
      if (!under.length) continue
      const anchor = vertices[0]!
      triangles.push({ t, anchor, crossesCut: under.length < 3 })
      // The part above the cut can still connect the visible ends of a curtain.
      for (const i of vertices) {
        join(anchor, i)
        const seam = seams[i]!, other = seen.get(seam)
        if (other === undefined) seen.set(seam, i)
        else join(i, other)
      }
      for (const i of under) below.add(i)
    }
    const parts = new Map<number, { verts: V[]; lo: V; hi: V; crossesCut: boolean; tris: number[] }>()
    for (const i of below) {
      const root = find(i), p = points[i]!
      let part = parts.get(root)
      if (!part) parts.set(root, part = { verts: [], lo: [...p], hi: [...p], crossesCut: false, tris: [] })
      part.verts.push(p)
      for (const axis of [0, 1, 2] as const) {
        part.lo[axis] = Math.min(part.lo[axis], p[axis])
        part.hi[axis] = Math.max(part.hi[axis], p[axis])
      }
    }
    for (const { t, anchor, crossesCut } of triangles) {
      const part = parts.get(find(anchor))!
      part.tris.push(t)
      part.crossesCut ||= crossesCut
    }
    const walked = carriedInView(routePoints, view, bit)
    for (const { verts, lo, hi, crossesCut, tris } of parts.values()) {
      if (verts.length < MIN_VERTS) continue
      const inBounds = ([u, v]: V): boolean =>
        u >= lo[0] - 2 && u <= hi[0] + 2 && v >= lo[2] - 2 && v <= hi[2] + 2
      if (support.some((p) => inBounds(p) && p[2] >= lo[1] - 1 && p[2] <= hi[1] + 3)) continue
      if (!crossesCut && !walked.some((p) => inBounds(p) && p[2] <= lo[1] - 3)) continue
      const lowestVerts = verts.filter((p) => p[1] <= lo[1] + 0.5).sort((a, b) => a[1] - b[1]).slice(0, 16)
      if (lowestVerts.some((p) => hasFloorSupport(surfaceAt, p, lo, hi, 1))) continue
      for (const t of tris) cutoutMasks[t / 3]! |= flag
    }
  }
}

function packBuildingMasks(masks?: Uint32Array): BuildingMask {
  const out: BuildingMask = { tris: [], masks: [] }
  masks?.forEach((mask, i) => {
    if (mask) { out.tris.push(i * 3); out.masks.push(mask) }
  })
  return out
}

export function computeSpotlight(blocks: readonly Pick<GroundBlock, 'col' | 'row'>[], route: PrecomputedRoute): Spotlight | null {
  if (!blocks.length) return null
  const cell = 8, blockYards = 1600 / 3
  const cols = blocks.map((b) => b.col), rows = blocks.map((b) => b.row)
  const u0 = Math.floor(Math.min(...cols) * blockYards / cell) * cell
  const v0 = Math.floor(Math.min(...rows) * blockYards / cell) * cell
  const w = Math.ceil((Math.max(...cols) + 1) * blockYards / cell) - u0 / cell
  const h = Math.ceil((Math.max(...rows) + 1) * blockYards / cell) - v0 / cell
  const views = viewsOf(route)
  const data = new Uint8Array(w * h * views.length)
  const segments = Object.values(route.variants).flatMap(({ lines }) => lines.flatMap((l) =>
    l.h.slice(1).map((height, i) => ({
      u: l.at[i * 2]!, v: l.at[i * 2 + 1]!, endU: l.at[i * 2 + 2]!, endV: l.at[i * 2 + 3]!,
      mh: (l.h[i]! + height) / 2,
    })),
  ))
  const limit = 255, distances = new Float64Array(w * h)
  views.forEach((view, bit) => {
    const local = bit ? segments.filter(({ u, v, endU, endV, mh }) =>
      inside(view, (u + endU) / 2, (v + endV) / 2) && mh >= view.below - 3 && mh <= Math.min(view.cut, view.roof)) : segments
    distances.fill(limit ** 2)
    for (const { u, v, endU, endV } of local.length ? local : segments) {
      const du = endU - u, dv = endV - v, lengthSquared = du * du + dv * dv
      // Beyond the expanded segment bounds every distance is already clamped.
      const x0 = Math.max(0, Math.ceil((Math.min(u, endU) - limit - u0) / cell - 0.5))
      const x1 = Math.min(w - 1, Math.floor((Math.max(u, endU) + limit - u0) / cell - 0.5))
      const z0 = Math.max(0, Math.ceil((Math.min(v, endV) - limit - v0) / cell - 0.5))
      const z1 = Math.min(h - 1, Math.floor((Math.max(v, endV) + limit - v0) / cell - 0.5))
      for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
        const dx = u0 + (x + 0.5) * cell - u, dz = v0 + (z + 0.5) * cell - v
        const t = lengthSquared ? Math.max(0, Math.min(1, (dx * du + dz * dv) / lengthSquared)) : 0
        const squared = (dx - t * du) ** 2 + (dz - t * dv) ** 2, i = z * w + x
        if (squared < distances[i]!) distances[i] = squared
      }
    }
    distances.forEach((squared, i) => { data[bit * w * h + i] = Math.round(Math.sqrt(squared)) })
  })
  return { header: { u0, v0, w, h, cell, views: views.length }, data }
}

const cellKey = (col: number, row: number): number => row * CELLS + col

/** Rasterize walkable building triangles with the viewer's vertex and cell-center samples. */
function lowestFloors(buildings: Placed[]): Map<number, number> {
  const out = new Map<number, number>()
  const put = (col: number, row: number, h: number): void => {
    const key = cellKey(col, row)
    if (h < (out.get(key) ?? Infinity)) out.set(key, h)
  }
  for (const b of buildings) for (const d of b.draws) {
    if (d.ceiling || d.liquid) continue
    for (let t = d.start; t < d.start + d.count; t += 3) {
      const a = b.at(b.idx[t]!), p = b.at(b.idx[t + 1]!), q = b.at(b.idx[t + 2]!)
      const [x, y, z] = [p[0] - a[0], p[1] - a[1], p[2] - a[2]]
      const [u, h, v] = [q[0] - a[0], q[1] - a[1], q[2] - a[2]]
      const ny = z * u - x * v
      if (Math.abs(ny) < 1e-9 || Math.abs(ny) < 0.5 * Math.hypot(y * v - z * h, ny, x * h - y * u)) continue
      for (const [px, py, pz] of [a, p, q]) put(Math.floor(px / STEP), Math.floor(pz / STEP), py)
      const c0 = Math.floor(Math.min(a[0], p[0], q[0]) / STEP), c1 = Math.floor(Math.max(a[0], p[0], q[0]) / STEP)
      const r0 = Math.floor(Math.min(a[2], p[2], q[2]) / STEP), r1 = Math.floor(Math.max(a[2], p[2], q[2]) / STEP)
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
        const dx = (c + 0.5) * STEP - a[0], dz = (r + 0.5) * STEP - a[2]
        const l1 = (dz * u - dx * v) / ny, l2 = (z * dx - x * dz) / ny
        if (l1 >= 0 && l2 >= 0 && l1 + l2 <= 1) put(c, r, a[1] + l1 * y + l2 * h)
      }
    }
  }
  return out
}

export function computeGroundOrphans(
  blocks: readonly GroundBlock[],
  route: Pick<PrecomputedRoute, 'top' | 'floors'>,
  carried: readonly V[],
  lowest: ReadonlyMap<number, number> = new Map(),
  spotlight?: Spotlight,
): Record<string, number[]> {
  if (!blocks.length) return {}
  const n = blocks.length * BLOCK_CELLS
  const offsets = new Map(blocks.map(({ col, row }, i) => [`${col}/${row}`, i * BLOCK_CELLS]))
  const min = new Float32Array(n).fill(Infinity), max = new Float32Array(n)
  blocks.forEach(({ col, row, heights, kinds }, i) => {
    for (let r = 0; r < WIDTH; r++) for (let c = 0; c < WIDTH; c++) {
      const cell = r * WIDTH + c
      if ((kinds?.[cell] ?? 0) & HOLE) continue
      const a = r * SIDE + c
      const raw = [heights[a]!, heights[a + 1]!, heights[a + SIDE]!, heights[a + SIDE + 1]!]
      if (raw.includes(-32768)) continue
      const low = Math.min(...raw) / 4
      const floor = lowest.get(cellKey(col * WIDTH + c, row * WIDTH + r))
      if (floor !== undefined && low > floor + TUNNEL_ROOF) continue
      min[i * BLOCK_CELLS + cell] = low
      max[i * BLOCK_CELLS + cell] = Math.max(...raw) / 4
    }
  })

  const masks = new Uint32Array(n)
  viewsOf(route).forEach((view, bit) => {
    const { find, join } = createUnionFind(n)
    const survives = new Uint8Array(n)
    const grid = spotlight?.header
    blocks.forEach(({ col, row }, i) => {
      for (let r = 0; r < WIDTH; r++) for (let c = 0; c < WIDTH; c++) {
        const id = i * BLOCK_CELLS + r * WIDTH + c
        const u = (col * WIDTH + c + 0.5) * STEP, v = (row * WIDTH + r + 0.5) * STEP
        const inBox = inside(view, u, v)
        let cut = inBox ? Math.min(view.cut, view.roof) : view.cut
        if (spotlight && grid) {
          const x = Math.floor((u - grid.u0) / grid.cell), z = Math.floor((v - grid.v0) / grid.cell)
          const distance = spotlight.data[(bit * grid.h + z) * grid.w + x]!
          cut += Math.max(0, distance - 30) * 0.5
        }
        if (min[id]! <= cut &&
          (!bit || (inBox && max[id]! >= view.below))) survives[id] = 1
      }
    })
    blocks.forEach(({ col, row }, i) => {
      const left = offsets.get(`${col - 1}/${row}`), up = offsets.get(`${col}/${row - 1}`)
      for (let r = 0; r < WIDTH; r++) for (let c = 0; c < WIDTH; c++) {
        const id = i * BLOCK_CELLS + r * WIDTH + c
        if (!survives[id]) continue
        const west = c ? id - 1 : left === undefined ? -1 : left + r * WIDTH + WIDTH - 1
        const north = r ? id - WIDTH : up === undefined ? -1 : up + BLOCK_CELLS - WIDTH + c
        if (survives[west]) join(id, west)
        if (survives[north]) join(id, north)
      }
    })
    const sizes = new Uint32Array(n), supported = new Uint8Array(n)
    survives.forEach((ok, id) => { if (ok) sizes[find(id)]!++ })
    for (const [u, v] of carriedInView(carried, view, bit)) {
      const x = u / STEP - 0.5, y = v / STEP - 0.5
      for (let r = Math.ceil(y - 2); r <= Math.floor(y + 2); r++) for (let c = Math.ceil(x - 2); c <= Math.floor(x + 2); c++) {
        if ((c - x) ** 2 + (r - y) ** 2 > 4) continue
        const col = Math.floor(c / WIDTH), row = Math.floor(r / WIDTH)
        const offset = offsets.get(`${col}/${row}`)
        if (offset === undefined) continue
        const id = offset + (r - row * WIDTH) * WIDTH + c - col * WIDTH
        if (survives[id]) supported[find(id)] = 1
      }
    }
    survives.forEach((ok, id) => {
      if (!ok) return
      const root = find(id)
      if (sizes[root]! < MIN_CELLS || !supported[root]) masks[id]! |= 1 << bit
    })
  })
  const ground: Record<string, number[]> = {}
  blocks.forEach(({ col, row }, i) => {
    const pairs: number[] = []
    for (let k = 0; k < BLOCK_CELLS; k++) {
      const mask = masks[i * BLOCK_CELLS + k]!
      if (mask) pairs.push(k, mask)
    }
    if (pairs.length) ground[`${col}/${row}`] = pairs
  })
  return ground
}

function readBlocks(mapDir: string): GroundBlock[] {
  const dir = join(mapDir, 'heights')
  if (!existsSync(dir)) return []
  const blocks: GroundBlock[] = []
  for (const column of readdirSync(dir, { withFileTypes: true })) {
    if (!column.isDirectory() || !/^\d+$/.test(column.name)) continue
    for (const file of readdirSync(join(dir, column.name), { withFileTypes: true })) {
      if (!file.isFile() || !/^\d+\.bin$/.test(file.name)) continue
      const heights = inflateSync(readFileSync(join(dir, column.name, file.name)))
      const levelsPath = join(mapDir, 'levels', '6', column.name, file.name)
      const levels = existsSync(levelsPath) ? inflateSync(readFileSync(levelsPath)) : undefined
      blocks.push({
        col: Number(column.name), row: Number(file.name.slice(0, -4)),
        heights: new Int16Array(heights.buffer, heights.byteOffset, SIDE * SIDE),
        kinds: levels && new Uint8Array(levels.buffer, levels.byteOffset + SIDE * SIDE * 4, BLOCK_CELLS),
      })
    }
  }
  return blocks
}

export function bakeOrphans(
  dir: string, map: number, route: PrecomputedRoute, carried: readonly V[],
  routePoints: readonly V[] = precomputedRoutePoints(route),
) {
  const dungeon = placed(dir, map).filter((b) => b.kind === 2)
  const floating = floatingOf(dir, map)
  const byFile = new Map<string, Map<number, number>>()
  const hoverByFile = new Map<string, Map<number, number>>()
  const cutoutByFile = new Map<string, Map<number, number>>()
  const merge = (files: typeof byFile, file: string, result: BuildingMask): void => {
    const masks = new Map(result.tris.map((t, i) => [t, result.masks[i]!]))
    const previous = files.get(file)
    // The viewer shares file masks across placements, so each placement must agree to hide a triangle.
    if (previous) for (const [t, mask] of previous) {
      const common = mask & (masks.get(t) ?? 0)
      if (common) previous.set(t, common)
      else previous.delete(t)
    }
    else files.set(file, masks)
  }
  const large: (LargeComponent & { file: string; total: number })[] = []
  let surfaceAt: SurfaceAt | undefined
  for (const b of dungeon) {
    const result = computeBuildingOrphans(b, route, carried, floating[b.file], (u, v) =>
      (surfaceAt ??= surfaces(dir, map).at)(u, v), routePoints)
    merge(byFile, b.file, result)
    merge(hoverByFile, b.file, result.hover)
    merge(cutoutByFile, b.file, result.cutout)
    for (const component of result.large) large.push({ ...component, file: b.file, total: b.idx.length / 3 })
  }
  const pack = (files: typeof byFile): Record<string, BuildingMask> => Object.fromEntries([...files].flatMap(([file, masks]) =>
    masks.size ? [[file, { tris: [...masks.keys()], masks: [...masks.values()] }]] : []))
  const buildings = pack(byFile), hover = pack(hoverByFile), cutout = pack(cutoutByFile)
  const blocks = readBlocks(join(dir, `i${map}`))
  const lowest = blocks.length ? lowestFloors(dungeon) : undefined
  const ground = computeGroundOrphans(blocks, route, carried, lowest)
  const spotlight = computeSpotlight(blocks, route)
  const countCells = (masks: typeof ground): number => Object.values(masks).reduce((n, pairs) => n + pairs.length / 2, 0)
  const spotlightCells = spotlight ? countCells(computeGroundOrphans(blocks, route, carried, lowest, spotlight)) : null
  const warnings = new Map<string, { count: number; total: number; view: number }>()
  for (const { file, total, view, tris } of large) {
    const masks = byFile.get(file)!
    const count = tris.filter((t) => (masks.get(t) ?? 0) & (1 << view)).length
    if (count > total * 0.05 && count > (warnings.get(file)?.count ?? 0)) warnings.set(file, { count, total, view })
  }
  return {
    buildings, hover, cutout, ground, spotlight,
    stats: {
      triangles: Object.values(buildings).reduce((n, mesh) => n + mesh.tris.length, 0),
      cutoutTriangles: Object.values(cutout).reduce((n, mesh) => n + mesh.tris.length, 0),
      cells: countCells(ground), spotlightCells,
      warnings,
    },
  }
}

export function writeOrphans(mapDir: string, map: number, result: ReturnType<typeof bakeOrphans>): void {
  const atomic = (file: string, data: string | Buffer): void => {
    const path = join(mapDir, file), temp = `${path}.${process.pid}.tmp`
    try {
      writeFileSync(temp, data)
      renameSync(temp, path)
    } finally {
      rmSync(temp, { force: true })
    }
  }
  atomic('orphans.json', JSON.stringify(result.buildings))
  atomic('orphans-hover.json', JSON.stringify(result.hover))
  atomic('orphans-cutout.json', JSON.stringify(result.cutout))
  atomic('ground-orphans.json', JSON.stringify(result.ground))
  if (result.spotlight) {
    const { header, data } = result.spotlight
    const json = Buffer.from(JSON.stringify(header))
    const offset = 4 + Math.ceil(json.length / 4) * 4
    const buf = Buffer.alloc(offset + data.length)
    buf.writeUInt32LE(json.length)
    json.copy(buf, 4)
    buf.set(data, offset)
    atomic('spotlight.bin', deflateSync(buf))
  } else {
    rmSync(join(mapDir, 'spotlight.bin'), { force: true })
  }
  const { triangles, cutoutTriangles, cells, spotlightCells, warnings } = result.stats
  const spotlightCount = spotlightCells === null ? '' : ` (spotlight: ${spotlightCells})`
  console.log(`map ${map} orphans: ${triangles} building triangles, ${cutoutTriangles} cutout triangles, ${cells} ground cells${spotlightCount}`)
  for (const [file, { count, total, view }] of warnings) {
    console.warn(`map ${map} ${file}: marked component covers ${count}/${total} triangles (view bit ${view}, over 5%)`)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]!).href) {
  const dir = 'public/data'
  const ask = process.env.MAP ?? '36'
  const maps = ask === 'all'
    ? readdirSync(dir).flatMap((name) => /^i\d+$/.test(name) && existsSync(join(dir, name, 'buildings.json')) ? [Number(name.slice(1))] : [])
    : ask.split(',').map(Number)
  if (!maps.length || maps.some((map) => !Number.isSafeInteger(map) || map <= 0)) {
    throw new Error('MAP must be a positive integer, comma-separated list or all')
  }
  for (const map of maps) {
    const mapDir = join(dir, `i${map}`)
    const route = JSON.parse(readFileSync(join(mapDir, 'route.json'), 'utf8')) as PrecomputedRoute
    const spawns = JSON.parse(readFileSync(join(mapDir, 'spawns.json'), 'utf8')) as Spawn[]
    const walked = precomputedRoutePoints(route)
    const carried: V[] = [...walked, ...route.stops.map((s): V => [s.u, s.v, s.h]),
      ...spawns.map((s): V => [s.u, s.v, s.z])]
    writeOrphans(mapDir, map, bakeOrphans(dir, map, route, carried, walked))
  }
}
