import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { collidable } from '../dump-collision'
import { exportTexture, type TexKind } from './blp'
import type { CascReader } from './casc'

export interface WmoDoodad {
  modelFdid: number
  /** 3x4 column-major transform in local view space. */
  matrix12: number[]
}

export interface ExportedWmo {
  /** Building file stem used by the viewer manifest. */
  file: string
  radius: number
  groupCount: number
  doodads: WmoDoodad[]
  collisionPositions: Float32Array
  collisionIndices: Uint32Array
  texturesExported: number
}

interface Draw {
  kind: TexKind
  textures: number[]
  blend: number
  ceiling?: boolean
  liquid?: number
}

function chunks(bytes: Buffer, start = 0): Map<string, Buffer> {
  const result = new Map<string, Buffer>()
  for (let at = start; at + 8 <= bytes.length;) {
    const tag = bytes.toString('latin1', at, at + 4)
    const end = at + 8 + bytes.readUInt32LE(at + 4)
    if (end > bytes.length) throw new Error(`Truncated WMO chunk ${tag} at ${at}`)
    if (!result.has(tag)) result.set(tag, bytes.subarray(at + 8, end))
    at = end
  }
  return result
}

function viewVector(bytes: Buffer, at: number): [number, number, number] {
  return [-bytes.readFloatLE(at + 4), bytes.readFloatLE(at + 8), -bytes.readFloatLE(at)]
}

function defaultDoodads(root: Map<string, Buffer>, count: number): WmoDoodad[] {
  const ids = root.get('IDOM'), defs = root.get('DDOM'), sets = root.get('SDOM')
  if (!ids || !defs) return []
  const first = sets && sets.length >= 32 ? sets.readUInt32LE(20) : 0
  const end = Math.min(count, Math.floor(defs.length / 40), first + (sets && sets.length >= 32 ? sets.readUInt32LE(24) : count))
  const result: WmoDoodad[] = []
  for (let i = first; i < end; i++) {
    const at = i * 40, name = defs.readUIntLE(at, 3) * 4
    if (name + 4 > ids.length) continue
    const modelFdid = ids.readUInt32LE(name)
    if (!modelFdid) continue
    // The axis permutation and two sign flips preserve handedness.
    const [x, y, z] = viewVector(defs, at + 16), w = defs.readFloatLE(at + 28)
    const scale = defs.readFloatLE(at + 32)
    const matrix12 = [
      1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w),
      2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w),
      2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y),
    ].map((value) => value * scale)
    matrix12.push(...viewVector(defs, at + 4))
    result.push({ modelFdid, matrix12 })
  }
  return result
}

function liquidQuads(bytes: Buffer, headerType: number, usesDbId: boolean, add: (kind: number, corners: number[][]) => void): void {
  if (bytes.length < 30) return
  const nx = bytes.readUInt32LE(0), ny = bytes.readUInt32LE(4)
  const tx = bytes.readUInt32LE(8), ty = bytes.readUInt32LE(12)
  const tileStart = 30 + nx * ny * 8
  if (tx >= nx || ty >= ny || tileStart + tx * ty > bytes.length) return
  const baseX = bytes.readFloatLE(16), baseY = bytes.readFloatLE(20), step = 25 / 6
  const id = usesDbId ? headerType : headerType === 15 ? 0 : headerType + 1
  const corner = (x: number, y: number) => [
    -(baseY + y * step), bytes.readFloatLE(34 + (y * nx + x) * 8), -(baseX + x * step),
  ]
  for (let y = 0; y < ty; y++) {
    for (let x = 0; x < tx; x++) {
      const tile = bytes[tileStart + y * tx + x]! & 0x0f
      if (tile === 0x0f) continue
      // shortcut: unrecognized LiquidType IDs use tile flags, look up LiquidType DB2 when custom types need exact colors.
      const basic = id > 0 && id <= 20 ? (id - 1) & 3 : tile & 3
      const liquid = id === 21 || basic === 3 ? 3 : basic === 2 ? 2 : 1
      add(liquid, [corner(x, y), corner(x + 1, y), corner(x + 1, y + 1), corner(x, y + 1)])
    }
  }
}

const align4 = (length: number) => Math.ceil(length / 4) * 4
const bytesOf = (array: Float32Array | Uint16Array | Uint32Array) => Buffer.from(array.buffer)

export function exportWmo(
  casc: CascReader,
  rootFdid: number,
  outBuildingsDir: string,
  outTexDir: string,
  texCache: Map<number, TexKind>,
): ExportedWmo | null {
  const source = casc.read(rootFdid)
  if (!source) return null
  const root = chunks(source)
  const header = root.get('DHOM'), groups = root.get('DIFG')
  if (!header || header.length < 64 || !groups) return null
  const groupCount = header.readUInt32LE(4), materialCount = header.readUInt32LE(0)
  const usesDbId = (header.readUInt16LE(60) & 4) !== 0
  const materials = root.get('TMOM')
  const positions: number[] = [], normals: number[] = [], uvs: number[] = []
  const collisionPositions: number[] = [], collisionIndices: number[] = []
  const batches = new Map<string, { draw: Draw; indices: number[] }>()
  let texturesExported = 0, radius = 0, floor = Infinity

  function vertex(point: number[], normal: number[], u: number, v: number): number {
    const index = positions.length / 3
    positions.push(...point)
    normals.push(...normal)
    uvs.push(u, v)
    radius = Math.max(radius, Math.hypot(...point))
    floor = Math.min(floor, point[1]!)
    return index
  }

  function batch(key: string, draw: Draw): number[] {
    if (!batches.has(key)) batches.set(key, { draw, indices: [] })
    return batches.get(key)!.indices
  }

  for (let i = 0; i < groupCount && i * 4 + 4 <= groups.length; i++) {
    const groupFdid = groups.readUInt32LE(i * 4)
    const raw = groupFdid ? casc.read(groupFdid) : null
    if (!raw) continue
    const outer = chunks(raw), group = outer.get('PGOM')
    if (!group || group.length < 68) continue
    const parts = group.length === 68 ? outer : chunks(group, 68)
    const interior = (group.readUInt32LE(8) & 0x2000) !== 0
    const points = parts.get('TVOM'), faces = parts.get('IVOM')
    const normal = parts.get('RNOM'), uv = parts.get('VTOM')
    const wide = parts.get('2YPM'), faceMaterials = wide ?? parts.get('YPOM')
    const stride = wide ? 4 : 2
    if (points && faces && faceMaterials) {
      const count = Math.floor(points.length / 12), base = collisionPositions.length / 3
      const firstCollisionIndex = collisionIndices.length
      const remap = new Map<number, number>()
      for (let at = 0, face = 0; at + 6 <= faces.length && face + stride <= faceMaterials.length; at += 6, face += stride) {
        const ids = [faces.readUInt16LE(at), faces.readUInt16LE(at + 2), faces.readUInt16LE(at + 4)]
        if (ids.some((id) => id >= count)) continue
        const flags = wide ? faceMaterials.readUInt16LE(face) : faceMaterials[face]!
        const material = wide ? faceMaterials.readUInt16LE(face + 2) : faceMaterials[face + 1]!
        const mat = material === 0xffff ? 0xff : material
        if (collidable(flags, mat)) collisionIndices.push(...ids.map((id) => base + id))
        if (mat === 0xff || mat >= materialCount || !materials || (mat + 1) * 64 > materials.length) continue

        const blend = materials.readUInt32LE(mat * 64 + 8), tex = materials.readUInt32LE(mat * 64 + 12)
        let kind = texCache.get(tex) ?? 'none'
        if (tex && !texCache.has(tex)) {
          const data = casc.read(tex)
          kind = data ? exportTexture(data, outTexDir, tex).kind : 'none'
          texCache.set(tex, kind)
          if (kind !== 'none') texturesExported++
        }
        const ny = (id: number) => (normal && (id + 1) * 12 <= normal.length ? normal.readFloatLE(id * 12 + 8) : 1)
        const ceiling = interior && ny(ids[0]!) + ny(ids[1]!) + ny(ids[2]!) < -0.75
        const indices = batch(
          `${tex}:${blend}:${ceiling ? 1 : 0}`,
          ceiling ? { kind, textures: tex ? [tex] : [], blend, ceiling: true } : { kind, textures: tex ? [tex] : [], blend },
        )
        for (const id of ids) {
          let index = remap.get(id)
          if (index === undefined) {
            const n = normal && (id + 1) * 12 <= normal.length ? viewVector(normal, id * 12) : [0, 1, 0]
            const hasUv = uv && (id + 1) * 8 <= uv.length
            index = vertex(viewVector(points, id * 12), n, hasUv ? uv.readFloatLE(id * 8) : 0, hasUv ? uv.readFloatLE(id * 8 + 4) : 0)
            remap.set(id, index)
          }
          indices.push(index)
        }
      }
      if (collisionIndices.length > firstCollisionIndex) {
        for (let id = 0; id < count; id++) collisionPositions.push(...viewVector(points, id * 12))
      }
    }

    const liquid = parts.get('QILM')
    if (liquid) liquidQuads(liquid, group.readUInt32LE(52), usesDbId, (kind, corners) => {
      const base = vertex(corners[0]!, [0, 1, 0], 0, 0)
      vertex(corners[1]!, [0, 1, 0], 1, 0)
      vertex(corners[2]!, [0, 1, 0], 1, 1)
      vertex(corners[3]!, [0, 1, 0], 0, 1)
      batch(`liquid:${kind}`, { kind: 'none', textures: [], blend: 0, liquid: kind })
        .push(base, base + 1, base + 2, base, base + 2, base + 3)
    })
  }

  const vertices = positions.length / 3
  const indexCount = [...batches.values()].reduce((count, batch) => count + batch.indices.length, 0)
  const indices = vertices < 65536 ? new Uint16Array(indexCount) : new Uint32Array(indexCount)
  let start = 0
  const draws = [...batches.values()].map(({ draw, indices: batchIndices }) => {
    const entry = { ...draw, start, count: batchIndices.length }
    indices.set(batchIndices, start)
    start += batchIndices.length
    return entry
  })
  const json = Buffer.from(JSON.stringify({ vertices, indices: indexCount, radius, floor: vertices ? floor : 0, draws }))
  const prefix = Buffer.alloc(4 + align4(json.length))
  prefix.writeUInt32LE(json.length)
  json.copy(prefix, 4)
  const file = String(rootFdid)
  mkdirSync(outBuildingsDir, { recursive: true })
  writeFileSync(join(outBuildingsDir, `${file}.bin`), deflateSync(Buffer.concat([
    prefix, bytesOf(Float32Array.from(positions)), bytesOf(Float32Array.from(uvs)),
    bytesOf(Float32Array.from(normals)), Buffer.alloc(align4(vertices)), bytesOf(indices),
  ])))
  return {
    file, radius: Math.round(radius), groupCount, doodads: defaultDoodads(root, header.readUInt32LE(20)), texturesExported,
    collisionPositions: Float32Array.from(collisionPositions), collisionIndices: Uint32Array.from(collisionIndices),
  }
}
