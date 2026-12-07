// The walkable surfaces of an exported dungeon: Twinmap's own floor model (shared/floors.ts: the triangles of its
// dungeon buildings that look up) plus the ground's heights. All in map yards (u, height, v).
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { inflateSync } from 'node:zlib'
import { twinmap } from './twinmap'

const BLOCK_YARDS = 1600 / 3, SIDE = 129, STEP = BLOCK_YARDS / (SIDE - 1), DUNGEON = 2
/** Twinmap's APART: two heights closer than this are one floor. */
const APART = 2

type Floors = unknown
const fl = await twinmap<{
  walkedOn(p: ArrayLike<number>, n: ArrayLike<number>, i: ArrayLike<number>, d: unknown[]): Float32Array
  floorsOf(w: Float32Array, x: number, y: number, z: number, turn: number, scale: number): Floors
  floorsAt(f: Floors, x: number, z: number, open?: boolean, built?: boolean): number[]
}>('shared/floors')

export interface Surfaces {
  /** Every walkable height at a point, highest first, one per floor. */
  at(u: number, v: number): number[]
  /** The ground alone, null where there is none. */
  ground(u: number, v: number): number | null
  lava(u: number, v: number): number[]
}

export function surfaces(dir: string, map: number): Surfaces {
  const list = JSON.parse(readFileSync(join(dir, `i${map}`, 'buildings.json'), 'utf8')) as { placed: [string, number, number, number, number, number, number][] }
  const walked = new Map<string, Float32Array>()
  const built: Floors[] = [], lava: Floors[] = []
  const lavaTriangles = new Map<string, Float32Array>()
  for (const [file, x, y, z, turn, scale, kind] of list.placed) {
    if (kind !== DUNGEON) continue
    if (!walked.has(file)) {
      const b = inflateSync(readFileSync(join(dir, 'buildings', `${file}.bin`)))
      const n0 = b.readUInt32LE(0), h = JSON.parse(b.toString('utf8', 4, 4 + n0)) as { vertices: number; indices: number; draws: { start: number; count: number; liquid?: number }[] }
      const at = b.byteOffset + 4 + Math.ceil(n0 / 4) * 4, n = h.vertices, buf = b.buffer
      const pos = new Float32Array(buf.slice(at, at + n * 12)), normal = new Float32Array(buf.slice(at + n * 20, at + n * 32))
      const iAt = at + n * 32 + Math.ceil(n / 4) * 4
      const index = n < 65536 ? new Uint16Array(buf.slice(iAt, iAt + h.indices * 2)) : new Uint32Array(buf.slice(iAt, iAt + h.indices * 4))
      walked.set(file, fl.walkedOn(pos, normal, index, h.draws))
      const liquid: number[] = []
      for (const draw of h.draws.filter((d) => d.liquid === 2)) {
        for (let k = draw.start; k < draw.start + draw.count; k++) {
          const p = index[k]! * 3
          liquid.push(pos[p]!, pos[p + 1]!, pos[p + 2]!)
        }
      }
      lavaTriangles.set(file, new Float32Array(liquid))
    }
    built.push(fl.floorsOf(walked.get(file)!, x, y, z, turn, scale))
    lava.push(fl.floorsOf(lavaTriangles.get(file)!, x, y, z, turn, scale))
  }
  const blocks = new Map<number, Float32Array>()
  const block = (c: number, r: number): Float32Array | null => {
    const key = r * 64 + c
    if (!blocks.has(key)) {
      const f = join(dir, `i${map}`, 'heights', String(c), `${r}.bin`)
      let h: Float32Array | null = null
      if (existsSync(f)) {
        const raw = inflateSync(readFileSync(f))
        h = new Float32Array(raw.length / 2)
        for (let i = 0; i < h.length; i++) {
          const v = raw.readInt16LE(i * 2)
          h[i] = v === -32768 ? NaN : v / 4
        }
      }
      blocks.set(key, h!)
    }
    return blocks.get(key) ?? null
  }
  const ground = (u: number, v: number): number | null => {
    const c = Math.floor(u / BLOCK_YARDS), r = Math.floor(v / BLOCK_YARDS), h = block(c, r)
    if (!h) return null
    const gx = (u - c * BLOCK_YARDS) / STEP, gz = (v - r * BLOCK_YARDS) / STEP
    const x0 = Math.min(SIDE - 2, Math.floor(gx)), z0 = Math.min(SIDE - 2, Math.floor(gz)), fx = gx - x0, fz = gz - z0
    const p = (zz: number, xx: number): number => h[zz * SIDE + xx]!
    const val = (p(z0, x0) * (1 - fx) + p(z0, x0 + 1) * fx) * (1 - fz) + (p(z0 + 1, x0) * (1 - fx) + p(z0 + 1, x0 + 1) * fx) * fz
    return Number.isNaN(val) ? null : val
  }
  return {
    ground,
    lava: (u, v) => lava.flatMap((f) => fl.floorsAt(f, u, v, false, true)),
    at(u, v) {
      const found = built.flatMap((f) => fl.floorsAt(f, u, v, false, true))
      const g = ground(u, v)
      if (g !== null) found.push(g)
      return found.sort((a, b) => b - a).filter((h, i, all) => i === 0 || all[i - 1]! - h >= APART)
    },
  }
}
