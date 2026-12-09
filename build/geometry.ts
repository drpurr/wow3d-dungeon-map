import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { inflateSync } from 'node:zlib'
import { HIDDEN_TEXTURES } from '../src/hidden'

const BLOCK_YARDS = 1600 / 3
const SIDE = 129
const SQUARES = SIDE - 1
const STEP = BLOCK_YARDS / SQUARES
const HOLE = 0x80
const DUNGEON = 2
const CELL = 8
const APART = 2
const UP = 0.5

type Point = [number, number, number]
type Placement = [file: string, x: number, y: number, z: number, turn: number, scale: number, kind: number]
type Draw = { start: number; count: number; textures: number[]; ceiling?: boolean; liquid?: number }
type Indices = Uint16Array | Uint32Array | number[]

export interface Surfaces {
  at(u: number, v: number): number[]
  ground(u: number, v: number): number | null
  lava(u: number, v: number): number[]
}

export interface BridgePatch {
  kind: 'bridge'
  name: string
  a: [number, number, number]
  b: [number, number, number]
  halfWidth: number
}

export interface NavGeometry {
  positions: Float32Array
  indices: Uint32Array
  lavaTriangles: Float32Array
  bounds: { min: Point; max: Point }
  hash: string
  triCount: number
}

type GeometryOptions = {
  includeProps?: boolean
  patches?: BridgePatch[]
  skipFloating?: boolean
  /** Optional 2D [minU, minV, maxU, maxV] crop for Recast navmesh (keeps triangles touching the box). */
  bounds?: [number, number, number, number]
}

const json = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8')) as T
const inflated = (path: string): Buffer => inflateSync(readFileSync(path))
const align = (n: number): number => Math.ceil(n / 4) * 4

function header<T>(path: string): [Buffer, T, number] {
  const bytes = inflated(path)
  const length = bytes.readUInt32LE(0)
  const dataAt = 4 + align(length)
  if (dataAt > bytes.length) throw new Error(`Truncated geometry header in ${path}`)
  return [bytes, JSON.parse(bytes.toString('utf8', 4, 4 + length)) as T, dataAt]
}

function building(path: string) {
  const [bytes, h, at] = header<{ vertices: number; indices: number; draws: Draw[] }>(path)
  const n = h.vertices, offset = bytes.byteOffset + at
  const points = new Float32Array(bytes.buffer, offset, n * 3)
  const normals = new Float32Array(bytes.buffer, offset + n * 20, n * 3)
  const layers = new Uint8Array(bytes.buffer, offset + n * 32, n)
  const indices = n < 65536
    ? new Uint16Array(bytes.buffer, offset + n * 32 + align(n), h.indices)
    : new Uint32Array(bytes.buffer, offset + n * 32 + align(n), h.indices)
  return { points, normals, layers, indices, draws: h.draws }
}

function* buildings(dir: string, mapDir: string, dungeonOnly: boolean, skipFloating = false) {
  const manifest = join(mapDir, 'buildings.json')
  if (!existsSync(manifest)) return
  const { placed } = json<{ placed: Placement[] }>(manifest)
  const floatingPath = join(mapDir, 'floating.json')
  const floating = skipFloating && existsSync(floatingPath) ? json<Record<string, number[]>>(floatingPath) : {}
  const files = new Map<string, ReturnType<typeof building>>()
  for (const [file, x, y, z, turn, scale, kind] of placed) {
    if (dungeonOnly && kind !== DUNGEON) continue
    if (!files.has(file)) files.set(file, building(join(dir, 'buildings', `${file}.bin`)))
    const model = files.get(file)!
    const c = Math.cos(turn) * scale, s = Math.sin(turn) * scale
    const points = new Float32Array(model.points.length)
    for (let k = 0; k < points.length; k += 3) {
      const px = model.points[k]!, pz = model.points[k + 2]!
      points[k] = x + px * c + pz * s
      points[k + 1] = y + model.points[k + 1]! * scale
      points[k + 2] = z - px * s + pz * c
    }
    const cut = new Set(kind === DUNGEON ? floating[file] : undefined)
    const solid: number[] = [], lava: number[] = []
    for (const d of model.draws) {
      if (d.ceiling || (d.liquid && d.liquid !== 2)) continue
      const out = d.liquid === 2 ? lava : solid
      for (let t = d.start; t < d.start + d.count; t += 3) {
        if (out === solid && cut.has(t)) continue
        const a = model.indices[t]!, b = model.indices[t + 1]!, c = model.indices[t + 2]!
        if (HIDDEN_TEXTURES.has(d.textures[model.layers[a]!] ?? d.textures[0]!)) continue
        out.push(a, b, c)
      }
    }
    yield { points, solid, lava, normals: model.normals, mirrored: scale < 0 }
  }
}

function terrain(mapDir: string, c: string, r: string) {
  const bytes = inflated(join(mapDir, 'heights', c, `${r}.bin`))
  const n = SIDE * SIDE
  const heights = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const raw = bytes.readInt16LE(i * 2)
    heights[i] = raw === -32768 ? NaN : raw / 4
  }
  const levels = join(mapDir, 'levels', '6', c, `${r}.bin`)
  const kinds = existsSync(levels) ? inflated(levels).subarray(n * 4) : undefined
  if (kinds && kinds.length < SQUARES * SQUARES) throw new Error(`Truncated terrain levels in ${levels}`)
  return { heights, kinds }
}

function groundLookup(mapDir: string): Surfaces['ground'] {
  const blocks = new Map<string, ReturnType<typeof terrain> | null>()
  return (u, v) => {
    if (!Number.isFinite(u) || !Number.isFinite(v)) return null
    const c = Math.floor(u / BLOCK_YARDS), r = Math.floor(v / BLOCK_YARDS), key = `${c}/${r}`
    if (!blocks.has(key)) {
      const path = join(mapDir, 'heights', String(c), `${r}.bin`)
      blocks.set(key, existsSync(path) ? terrain(mapDir, String(c), String(r)) : null)
    }
    const block = blocks.get(key)
    if (!block) return null
    const gx = (u - c * BLOCK_YARDS) / STEP, gz = (v - r * BLOCK_YARDS) / STEP
    const x = Math.min(SQUARES - 1, Math.floor(gx)), z = Math.min(SQUARES - 1, Math.floor(gz))
    if ((block.kinds?.[z * SQUARES + x] ?? 0) & HOLE) return null
    const fx = gx - x, fz = gz - z, a = z * SIDE + x, h = block.heights
    const height = (h[a]! * (1 - fx) + h[a + 1]! * fx) * (1 - fz)
      + (h[a + SIDE]! * (1 - fx) + h[a + SIDE + 1]! * fx) * fz
    return Number.isNaN(height) ? null : height
  }
}

type SurfaceTriangle = [Point, Point, Point]
const cell = (x: number): number => Math.floor(x / CELL)
const point = (points: Float32Array, i: number, stride = 3): Point => {
  const k = i * stride
  if (!Number.isInteger(i) || i < 0 || k + 2 >= points.length) throw new Error(`Invalid geometry index ${i}`)
  const p: Point = [points[k]!, points[k + 1]!, points[k + 2]!]
  if (!p.every(Number.isFinite)) throw new Error(`Invalid geometry vertex ${i}`)
  return p
}

class SurfaceGrid {
  private cells = new Map<string, SurfaceTriangle[]>()

  add(tri: SurfaceTriangle): void {
    const [a, b, c] = tri
    for (let x = cell(Math.min(a[0], b[0], c[0])); x <= cell(Math.max(a[0], b[0], c[0])); x++) {
      for (let z = cell(Math.min(a[2], b[2], c[2])); z <= cell(Math.max(a[2], b[2], c[2])); z++) {
        const key = `${x}/${z}`, list = this.cells.get(key)
        if (list) list.push(tri)
        else this.cells.set(key, [tri])
      }
    }
  }

  at(u: number, v: number): number[] {
    const found: number[] = []
    for (const [a, b, c] of this.cells.get(`${cell(u)}/${cell(v)}`) ?? []) {
      const bx = b[0] - a[0], bz = b[2] - a[2], cx = c[0] - a[0], cz = c[2] - a[2]
      const area = bx * cz - cx * bz
      if (Math.abs(area) < 1e-9) continue
      const x = ((u - a[0]) * cz - cx * (v - a[2])) / area
      const z = (bx * (v - a[2]) - (u - a[0]) * bz) / area
      if (x >= 0 && z >= 0 && x + z <= 1) found.push(a[1] + x * (b[1] - a[1]) + z * (c[1] - a[1]))
    }
    return found
  }
}

const apart = (found: number[]): number[] =>
  found.sort((a, b) => b - a).filter((h, i) => i === 0 || found[i - 1]! - h >= APART)

export function surfaces(dir: string, map: number): Surfaces {
  const mapDir = join(dir, `i${map}`)
  const floors = new SurfaceGrid(), lava = new SurfaceGrid()
  for (const model of buildings(dir, mapDir, true)) {
    const { points, solid, normals } = model
    const up = model.mirrored ? -1 : 1
    for (let i = 0; i < solid.length; i += 3) {
      const a = solid[i]!, b = solid[i + 1]!, c = solid[i + 2]!
      if (up * (normals[a * 3 + 1]! + normals[b * 3 + 1]! + normals[c * 3 + 1]!) >= 3 * UP)
        floors.add([point(points, a), point(points, b), point(points, c)])
    }
    for (let i = 0; i < model.lava.length; i += 3)
      lava.add([point(points, model.lava[i]!), point(points, model.lava[i + 1]!), point(points, model.lava[i + 2]!)])
  }
  const ground = groundLookup(mapDir)
  return {
    ground,
    lava: (u, v) => apart(lava.at(u, v)),
    at(u, v) {
      const heights = floors.at(u, v), h = ground(u, v)
      if (h !== null) heights.push(h)
      return apart(heights)
    },
  }
}

function* terrainMeshes(mapDir: string, bounds?: [number, number, number, number]) {
  const dir = join(mapDir, 'heights')
  if (!existsSync(dir)) return
  for (const column of readdirSync(dir).filter((name) => /^-?\d+$/.test(name)).sort()) {
    const col = Number(column)
    if (bounds && ((col + 1) * BLOCK_YARDS < bounds[0] || col * BLOCK_YARDS > bounds[2])) continue
    for (const file of readdirSync(join(dir, column)).filter((name) => /^-?\d+\.bin$/.test(name)).sort()) {
      const row = file.slice(0, -4), rNum = Number(row)
      if (bounds && ((rNum + 1) * BLOCK_YARDS < bounds[1] || rNum * BLOCK_YARDS > bounds[3])) continue
      const { heights, kinds } = terrain(mapDir, column, row)
      const points = new Float32Array(heights.length * 3), indices: number[] = []
      for (let r = 0; r < SIDE; r++) for (let c = 0; c < SIDE; c++) {
        const a = r * SIDE + c
        points.set([Number(column) * BLOCK_YARDS + c * STEP, heights[a]!, Number(row) * BLOCK_YARDS + r * STEP], a * 3)
      }
      for (let r = 0; r < SQUARES; r++) for (let c = 0; c < SQUARES; c++) {
        const a = r * SIDE + c, b = a + 1, d = a + SIDE, e = d + 1
        if ((kinds?.[r * SQUARES + c] ?? 0) & HOLE || [a, b, d, e].some((i) => Number.isNaN(heights[i]))) continue
        indices.push(a, d, b, b, d, e)
      }
      yield { points, indices }
    }
  }
}

const COPY_BYTES = 15 * 4
type PropPiece = { points: number; indices: number; texture: number; blend: number }

function propModel(path: string) {
  const [bytes, h, start] = header<{ low: number; tall: number; pieces: PropPiece[] }>(path)
  const top = h.low + h.tall
  const pieces: { points: Float32Array; indices: Uint16Array }[] = []
  if (!(h.low < -3 && top < 3) && !h.pieces.some((p) => HIDDEN_TEXTURES.has(p.texture))) {
    let at = bytes.byteOffset + start
    for (const p of h.pieces) {
      if (p.blend < 2) pieces.push({
        points: new Float32Array(bytes.buffer, at, p.points * 8),
        indices: new Uint16Array(bytes.buffer, at + p.points * 32, p.indices),
      })
      at += p.points * 32 + align(p.indices * 2)
    }
  }
  return { top, tall: h.tall, pieces }
}

function* props(dir: string, mapDir: string) {
  const manifest = join(mapDir, 'props.json')
  if (!existsSync(manifest)) return
  const models = new Map<number, ReturnType<typeof propModel>>()
  for (const block of json<{ blocks: string[] }>(manifest).blocks) {
    const bytes = inflated(join(mapDir, 'props', `${block}.bin`))
    let at = 4
    for (let n = bytes.readUInt32LE(0); n > 0; n--) {
      const file = bytes.readUInt32LE(at), copies = bytes.readUInt32LE(at + 4)
      at += 8
      if (!models.has(file)) models.set(file, propModel(join(dir, 'buildings', 'm2', `${file}.bin`)))
      const { top, tall, pieces } = models.get(file)!
      for (let i = 0; i < copies; i++, at += COPY_BYTES) {
        if (pieces.length === 0) continue
        const m = Array.from({ length: 12 }, (_, j) => bytes.readFloatLE(at + j * 4))
        const [ax, ay, az, bx, by, bz, cx, cy, cz, x, y, z] = m as [...Point, ...Point, ...Point, ...Point]
        const scale = Math.hypot(bx, by, bz)
        if (top * scale > 60 || tall * scale < 2.5) continue
        const det = ax * (by * cz - bz * cy) - bx * (ay * cz - az * cy) + cx * (ay * bz - az * by)
        for (const piece of pieces) {
          const points = new Float32Array(piece.points.length / 8 * 3)
          for (let j = 0; j < points.length / 3; j++) {
            const [u, h, v] = point(piece.points, j, 8)
            points.set([ax * u + bx * h + cx * v + x, ay * u + by * h + cy * v + y, az * u + bz * h + cz * v + z], j * 3)
          }
          yield { points, indices: piece.indices, mirrored: det < 0 }
        }
      }
    }
  }
}

export function loadNavGeometry(dir: string, map: number, opts: GeometryOptions = {}): NavGeometry {
  const mapDir = join(dir, `i${map}`)
  const { includeProps = false, patches = [], skipFloating = false, bounds } = opts
  const vertices: number[] = [], faces: number[] = [], lava: number[] = []
  const inBounds = (points: Float32Array, a: number, b: number, c: number): boolean => {
    if (!bounds) return true
    const [u0, v0, u1, v1] = bounds
    const au = points[a * 3]!, av = points[a * 3 + 2]!
    const bu = points[b * 3]!, bv = points[b * 3 + 2]!
    const cu = points[c * 3]!, cv = points[c * 3 + 2]!
    return Math.max(au, bu, cu) >= u0 && Math.min(au, bu, cu) <= u1 && Math.max(av, bv, cv) >= v0 && Math.min(av, bv, cv) <= v1
  }
  const add = (points: Float32Array, indices: Indices, mirrored = false): void => {
    if (indices.length % 3) throw new Error('Geometry indices must form triangles')
    const remap = new Int32Array(points.length / 3).fill(-1)
    const index = (i: number): number => {
      if (remap[i] === undefined || remap[i] === -1) {
        const p = point(points, i)
        remap[i] = vertices.length / 3
        vertices.push(...p)
      }
      return remap[i]!
    }
    for (let i = 0; i < indices.length; i += 3) {
      const ia = indices[i]!, ib = indices[i + 1]!, ic = indices[i + 2]!
      if (!inBounds(points, ia, ib, ic)) continue
      const a = index(ia), b = index(ib), c = index(ic)
      faces.push(a, mirrored ? c : b, mirrored ? b : c)
    }
  }

  for (const b of buildings(dir, mapDir, false, skipFloating)) {
    add(b.points, b.solid, b.mirrored)
    for (const i of b.lava) lava.push(...point(b.points, i))
  }
  for (const t of terrainMeshes(mapDir, bounds)) add(t.points, t.indices)
  if (includeProps) for (const p of props(dir, mapDir)) add(p.points, p.indices, p.mirrored)

  const collision = join(mapDir, 'collision.bin')
  if (existsSync(collision)) {
    // COL1 uses the aligned, deflated JSON header followed by map-space Float32 positions and Uint32 indices.
    const [bytes, h, at] = header<{ magic: string; vertices: number; indices: number }>(collision)
    if (h.magic !== 'COL1' || !Number.isSafeInteger(h.vertices) || h.vertices < 0
      || !Number.isSafeInteger(h.indices) || h.indices < 0 || at + h.vertices * 12 + h.indices * 4 !== bytes.length)
      throw new Error(`Invalid COL1 geometry in ${collision}`)
    const offset = bytes.byteOffset + at
    add(new Float32Array(bytes.buffer, offset, h.vertices * 3), new Uint32Array(bytes.buffer, offset + h.vertices * 12, h.indices))
  }

  for (const { name, a, b, halfWidth } of patches) {
    const dx = b[0] - a[0], dz = b[2] - a[2], length = Math.hypot(dx, dz)
    if (![...a, ...b, halfWidth, length].every(Number.isFinite) || length === 0 || halfWidth <= 0)
      throw new Error(`Invalid bridge patch ${name}`)
    const x = -dz / length * halfWidth, z = dx / length * halfWidth
    add(new Float32Array([
      a[0] + x, a[1], a[2] + z, a[0] - x, a[1], a[2] - z,
      b[0] + x, b[1], b[2] + z, b[0] - x, b[1], b[2] - z,
    ]), [0, 2, 1, 1, 2, 3])
  }

  const positions = new Float32Array(vertices), indices = new Uint32Array(faces), lavaTriangles = new Float32Array(lava)
  const min: Point = [0, 0, 0], max: Point = [0, 0, 0]
  for (const axis of [0, 1, 2] as const) {
    min[axis] = max[axis] = positions[axis] ?? 0
    for (let i = axis + 3; i < positions.length; i += 3) {
      min[axis] = Math.min(min[axis], positions[i]!)
      max[axis] = Math.max(max[axis], positions[i]!)
    }
  }
  const hash = createHash('sha256').update(JSON.stringify([
    map, includeProps, skipFloating, bounds ?? null, patches.map(({ kind, name, a, b, halfWidth }) => [kind, name, a, b, halfWidth]),
    positions.length, indices.length, lavaTriangles.length,
  ]))
  for (const data of [positions, indices, lavaTriangles]) hash.update(Buffer.from(data.buffer))
  return { positions, indices, lavaTriangles, bounds: { min, max }, hash: hash.digest('hex').slice(0, 16), triCount: indices.length / 3 }
}
