// Loads a dungeon exported by build/extract.ts into three.js.
// Axes (README "Coordinates"): three x = u (east), y = height, z = v (south), all in yards.
import * as THREE from 'three'
import { HIDDEN_TEXTURES } from './hidden'

const hideTextures = () => !(import.meta.env.DEV && localStorage.getItem('devHideTextures') === '0')

export const DATA = './data'
const COPY = 15
/** A prop reaching this many yards over its origin spans floor to cave ceiling (Deadmines' 222-yard cove columns):
 * part of the cave shell, left out like the vault over the bay. */
const SHELL_TALL = 60
/** A prop that reaches more than this below its origin and little above it hangs from the ceiling (cages on chains):
 * clutter over the floor a map is about. */
const HANGS = 3
/** A prop shorter than this, as placed, is floor clutter (barrels, crates, bottles, ore) that hides the route. */
const CLUTTER = 2.5
const SIDE = 129
const BLOCK_YARDS = 1600 / 3
const STEP = BLOCK_YARDS / (SIDE - 1)

async function inflated(url: string): Promise<ArrayBuffer> {
  const r = await fetch(url)
  if (!r.ok || !r.body) throw new Error(`${url}: ${r.status}`)
  return new Response(r.body.pipeThrough(new DecompressionStream('deflate'))).arrayBuffer()
}
const json = async <T>(url: string): Promise<T> => {
  const r = await fetch(url)
  if (!r.ok) throw new Error(`${url}: ${r.status}`)
  return (await r.json()) as T
}
const head = <T>(b: ArrayBuffer): [T, number] => {
  const n = new DataView(b).getUint32(0, true)
  return [JSON.parse(new TextDecoder().decode(new Uint8Array(b, 4, n))) as T, 4 + Math.ceil(n / 4) * 4]
}

type TexKind = 'dxt1' | 'dxt1a' | 'dxt3' | 'dxt5' | 'png' | 'none'
interface Draw { start: number; count: number; kind: TexKind; textures: number[]; ceiling?: boolean; liquid?: number; blend: number }
interface BuildingHead { vertices: number; indices: number; draws: Draw[] }

/** What a run of triangles is drawn with; the viewer turns it into a material (cached by key here). */
export interface Paint {
  texture: THREE.Texture | null
  array: boolean
  cutout: boolean
  open: boolean
  /** A liquid (1 water, 2 lava, 3 fel, 4 tar), drawn see-through. */
  liquid?: number
  /** A ground block's textures: the pile of all, its four layers a piece, their mixes. */
  ground?: { pile: THREE.Texture; layers: THREE.Texture; mix: THREE.Texture }
}
/** Texture loading: dxt says the card reads S3TC (.bin textures are DXT as the game keeps them). */
export interface Look { dxt: boolean }

const FORMATS = { dxt1: THREE.RGB_S3TC_DXT1_Format, dxt1a: THREE.RGBA_S3TC_DXT1_Format, dxt3: THREE.RGBA_S3TC_DXT3_Format, dxt5: THREE.RGBA_S3TC_DXT5_Format } as const
type Levels = { width: number; height: number; data: Uint8Array }[]

/** A .bin texture: Uint32 levels, then width, height, size and the DXT bytes of each. */
async function dxtLevels(id: number): Promise<Levels> {
  const b = new Uint8Array(await inflated(`${DATA}/buildings/tex/${id}.bin`)), v = new DataView(b.buffer)
  const out: Levels = []
  for (let k = 0, at = 4; k < v.getUint32(0, true); k++) {
    const width = v.getUint32(at, true), height = v.getUint32(at + 4, true), size = v.getUint32(at + 8, true)
    out.push({ width, height, data: b.subarray(at + 12, at + 12 + size) })
    at += 12 + size
  }
  // a few small levels in the export are short of whole 4x4 blocks (2x8 with 8 bytes): pad them, or WebGL refuses them
  const blocks = (w: number, h: number): number => Math.ceil(w / 4) * Math.ceil(h / 4)
  const per = out[0] ? out[0].data.length / blocks(out[0].width, out[0].height) : 8
  for (const l of out) {
    const want = blocks(l.width, l.height) * per
    if (l.data.length < want) {
      const d = new Uint8Array(want)
      for (let i = 0; i < want; i += l.data.length) d.set(l.data.subarray(0, Math.min(l.data.length, want - i)), i)
      l.data = d
    }
  }
  return out
}

const textures = new Map<string, Promise<THREE.Texture | null>>()
/** The texture of a run, once per set of ids; an array (a layer per id) for buildings, as their points name a layer. */
function texture(look: Look | null, ids: number[], kind: TexKind, array: boolean): Promise<THREE.Texture | null> {
  if (!look || kind === 'none' || !ids.length || (kind !== 'png' && !look.dxt)) return Promise.resolve(null)
  const key = `${kind}:${array}:${ids.join(',')}`
  if (!textures.has(key))
    textures.set(
      key,
      (async () => {
        let t: THREE.Texture
        if (kind === 'png') {
          const r = await fetch(`${DATA}/buildings/tex/${ids[0]}.png`)
          if (!r.ok) return null
          t = new THREE.Texture(await createImageBitmap(await r.blob()))
          t.generateMipmaps = true
        } else {
          const chains = await Promise.all(ids.map(dxtLevels)), { width, height } = chains[0]![0]!
          if (array) {
            const count = Math.min(...chains.map((c) => c.length)), mipmaps = []
            for (let l = 0; l < count; l++) {
              const size = chains[0]![l]!.data.length, data = new Uint8Array(size * chains.length)
              chains.forEach((c, k) => data.set(c[l]!.data, k * size))
              mipmaps.push({ width: chains[0]![l]!.width, height: chains[0]![l]!.height, data })
            }
            t = new THREE.CompressedArrayTexture(mipmaps as unknown as ImageData[], width, height, chains.length, FORMATS[kind])
          } else t = new THREE.CompressedTexture(chains[0] as unknown as ImageData[], width, height, FORMATS[kind])
        }
        t.flipY = false
        t.wrapS = t.wrapT = THREE.RepeatWrapping
        t.needsUpdate = true
        return t
      })().catch(() => null),
    )
  return textures.get(key)!
}

const painted = new Map<string, THREE.Material>()
async function material(paint: (p: Paint) => THREE.Material, look: Look | null, ids: number[], kind: TexKind, array: boolean, cutout: boolean, open: boolean): Promise<THREE.Material> {
  const t = await texture(look, ids, kind, array), key = `${t ? t.uuid : 'none'}:${array}:${cutout}:${open}`
  if (!painted.has(key)) painted.set(key, paint({ texture: t, array: !!t && array, cutout: !!t && cutout, open }))
  return painted.get(key)!
}

interface Built { geometry: THREE.BufferGeometry; draws: Draw[] }
/** One building file as geometry with a group per kept draw, ceilings left out. */
type OrphanData = { tris: number[]; masks: number[] }
async function building(file: string, cut: Set<number>, orphanData?: OrphanData, hoverData?: OrphanData, cutoutData?: OrphanData): Promise<Built> {
  const b = await inflated(`${DATA}/buildings/${file}.bin`)
  const [h, at] = head<BuildingHead>(b)
  const n = h.vertices
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(b, at, n * 3), 3))
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(b, at + n * 12, n * 2), 2))
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(b, at + n * 20, n * 3), 3))
  g.setAttribute('layer', new THREE.BufferAttribute(new Uint8Array(b, at + n * 32, n), 1))
  const iAt = at + n * 32 + Math.ceil(n / 4) * 4
  const all = n < 65536 ? new Uint16Array(b, iAt, h.indices) : new Uint32Array(b, iAt, h.indices)
  const kept: number[] = [], draws: Draw[] = []
  const maskOf = new Map<number, number>()
  orphanData?.tris.forEach((t, k) => maskOf.set(t, orphanData.masks[k]!))
  const hoverOf = new Map<number, number>()
  hoverData?.tris.forEach((t, k) => hoverOf.set(t, hoverData.masks[k]!))
  const cutoutOf = new Map<number, number>()
  cutoutData?.tris.forEach((t, k) => cutoutOf.set(t, cutoutData.masks[k]!))
  // one mask triple per vertex (a varying would blend masks): a vertex shared by two triples is cloned
  const own = new Float32Array(n), ownH = new Float32Array(n), ownC = new Float32Array(n), seen = new Uint8Array(n), clones = new Map<string, number>(), extra: number[] = [], extraMask: number[] = [], extraHover: number[] = [], extraCutout: number[] = []
  const pick = (v: number, m: number, hm: number, cm: number): number => {
    if (!seen[v]) { seen[v] = 1; own[v] = m; ownH[v] = hm; ownC[v] = cm; return v }
    if (own[v] === m && ownH[v] === hm && ownC[v] === cm) return v
    const key = `${v}:${m}:${hm}:${cm}`
    let c = clones.get(key)
    if (c === undefined) { c = n + extra.length; clones.set(key, c); extra.push(v); extraMask.push(m); extraHover.push(hm); extraCutout.push(cm) }
    return c
  }
  const hide = hideTextures()
  const layer = new Uint8Array(b, at + n * 32, n), hidden = (d: Draw, i: number): boolean => hide && HIDDEN_TEXTURES.has(d.textures[layer[all[i]!]!] ?? d.textures[0]!)
  for (const d of h.draws) {
    if (d.ceiling) continue
    const from = kept.length
    for (let i = d.start; i < d.start + d.count; i += 3) if (!cut.has(i) && !hidden(d, i)) {
      const m = maskOf.get(i) ?? 0, hm = hoverOf.get(i) ?? 0, cm = cutoutOf.get(i) ?? 0
      kept.push(pick(all[i]!, m, hm, cm), pick(all[i + 1]!, m, hm, cm), pick(all[i + 2]!, m, hm, cm))
    }
    g.addGroup(from, kept.length - from, draws.length)
    draws.push(d)
  }
  const orphan = new Float32Array(n + extra.length)
  orphan.set(own)
  const hover = new Float32Array(n + extra.length)
  hover.set(ownH)
  const cutout = new Float32Array(n + extra.length)
  cutout.set(ownC)
  if (extra.length) {
    const grow = <T extends Float32Array | Uint8Array>(src: T, size: number): T => {
      const out = new (src.constructor as new (len: number) => T)((n + extra.length) * size)
      out.set(src)
      extra.forEach((v, k) => { for (let j = 0; j < size; j++) out[(n + k) * size + j] = src[v * size + j]! })
      return out
    }
    for (const [name, size] of [['position', 3], ['uv', 2], ['normal', 3], ['layer', 1]] as const) {
      const a = g.getAttribute(name) as THREE.BufferAttribute
      g.setAttribute(name, new THREE.BufferAttribute(grow(a.array as Float32Array | Uint8Array, size), size))
    }
    extraMask.forEach((m, k) => (orphan[n + k] = m))
    extraHover.forEach((m, k) => (hover[n + k] = m))
    extraCutout.forEach((m, k) => (cutout[n + k] = m))
  }
  g.setAttribute('orphan', new THREE.BufferAttribute(orphan, 1))
  g.setAttribute('hoverOrphan', new THREE.BufferAttribute(hover, 1))
  g.setAttribute('cutoutOrphan', new THREE.BufferAttribute(cutout, 1))
  g.setIndex(kept)
  return { geometry: g, draws }
}

interface PropPiece { points: number; indices: number; texture: number; kind: TexKind; blend: number }

async function propModel(file: number): Promise<{ top: number; tall: number; skip: boolean; parts: [THREE.BufferGeometry, PropPiece][] }> {
  const b = await inflated(`${DATA}/buildings/m2/${file}.bin`)
  let [h, at] = head<{ low: number; tall: number; pieces: PropPiece[] }>(b)
  const out: [THREE.BufferGeometry, PropPiece][] = []
  for (const p of h.pieces) {
    const pts = new Float32Array(b, at, p.points * 8)
    at += p.points * 32
    const idx = new Uint16Array(b, at, p.indices)
    at += Math.ceil((p.indices * 2) / 4) * 4
    if (p.blend >= 2) continue // glows and flames: blended cards, drawn opaque they are black squares
    const buf = new THREE.InterleavedBuffer(pts, 8)
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.InterleavedBufferAttribute(buf, 3, 0))
    g.setAttribute('normal', new THREE.InterleavedBufferAttribute(buf, 3, 3))
    g.setAttribute('uv', new THREE.InterleavedBufferAttribute(buf, 2, 6))
    g.setIndex(new THREE.BufferAttribute(idx, 1))
    out.push([g, p])
  }
  const hangs = h.low < -HANGS && h.low + h.tall < HANGS
  return { top: h.low + h.tall, tall: h.tall, skip: hangs || (hideTextures() && h.pieces.some((p) => HIDDEN_TEXTURES.has(p.texture))), parts: out }
}

export type Spotlight = { texture: THREE.DataArrayTexture; u0: number; v0: number; w: number; h: number; cell: number; views: number }
interface SpotlightHead { u0: number; v0: number; w: number; h: number; cell: number; views: number }
export interface Loaded {
  group: THREE.Group; buildings: THREE.Group; props: THREE.Group; ground: THREE.Group; box: THREE.Box3; spotlight: Spotlight | null
}
/** The key of the ground square holding a point (u east, v south, yards). */
export const squareKey = (u: number, v: number): number => Math.floor(v / STEP) * CELLS + Math.floor(u / STEP)

/** paint makes the material of each run; open is set for placed kind 2 (a dungeon building), whose material
 * should discard what faces down, or cave vaults hide the
 * rooms. look null loads no textures. */
export async function loadDungeon(map: number, paint: (p: Paint) => THREE.Material, look: Look | null): Promise<Loaded> {
  const group = new THREE.Group(), buildings = new THREE.Group(), props = new THREE.Group(), ground = new THREE.Group()
  group.add(buildings, props, ground)
  const dir = `${DATA}/i${map}`

  const list = await json<{ placed: [string, number, number, number, number, number, number][] }>(`${dir}/buildings.json`)
  // pieces floating over the route (build/floating.ts); older exports have no list
  const floating = await json<Record<string, number[]>>(`${dir}/floating.json`).catch(() => ({}) as Record<string, number[]>)
  const orphans = await json<Record<string, { tris: number[]; masks: number[] }>>(`${dir}/orphans.json`).catch(() => ({}) as Record<string, { tris: number[]; masks: number[] }>)
  const hoverOrphans = await json<Record<string, OrphanData>>(`${dir}/orphans-hover.json`).catch(() => ({}) as Record<string, OrphanData>)
  const cutoutOrphans = await json<Record<string, OrphanData>>(`${dir}/orphans-cutout.json`).catch(() => ({}) as Record<string, OrphanData>)
  const groundOrphans = await json<Record<string, number[]>>(`${dir}/ground-orphans.json`).catch(() => ({}) as Record<string, number[]>)
  const geoms = new Map<string, Promise<Built>>(), floors: { mesh: THREE.Mesh; liquid: boolean[] }[] = []
  await Promise.all(
    list.placed.map(async ([file, x, y, z, turn, scale, kind]) => {
      const gk = `${file}:${kind === 2 ? 1 : 0}`
      if (!geoms.has(gk)) geoms.set(gk, building(file, new Set(kind === 2 ? floating[file] : []), kind === 2 ? orphans[file] : undefined, kind === 2 ? hoverOrphans[file] : undefined, kind === 2 ? cutoutOrphans[file] : undefined))
      const { geometry, draws } = await geoms.get(gk)!
      const mats = await Promise.all(draws.map((d) => (d.liquid ? liquid(paint, d.liquid) : material(paint, look, d.textures, d.kind, d.kind !== 'png', d.blend === 1, kind === 2))))
      const m = new THREE.Mesh(geometry, mats)
      m.position.set(x, y, z)
      m.rotation.y = turn
      m.scale.setScalar(scale)
      m.userData.file = file
      buildings.add(m)
      if (kind === 2) floors.push({ mesh: m, liquid: draws.map((d) => !!d.liquid) })
    }),
  )

  const blocks = (await json<{ blocks: string[] }>(`${dir}/props.json`)).blocks
  const models = new Map<number, ReturnType<typeof propModel>>()
  await Promise.all(
    blocks.map(async (key) => {
      const v = new DataView(await inflated(`${dir}/props/${key}.bin`))
      let at = 4
      for (let n = v.getUint32(0, true); n > 0; n--) {
        const file = v.getUint32(at, true), copies = v.getUint32(at + 4, true)
        at += 8
        if (!models.has(file)) models.set(file, propModel(file))
        const { top, tall, skip, parts } = await models.get(file)!
        if (skip) {
          at += copies * COPY * 4
          continue
        }
        for (let c = 0; c < copies; c++, at += COPY * 4) {
          const e = Array.from({ length: 12 }, (_, i) => v.getFloat32(at + i * 4, true))
          const scale = Math.hypot(e[3]!, e[4]!, e[5]!)
          if (top * scale > SHELL_TALL || tall * scale < CLUTTER) continue
          const m4 = new THREE.Matrix4().set(e[0]!, e[3]!, e[6]!, e[9]!, e[1]!, e[4]!, e[7]!, e[10]!, e[2]!, e[5]!, e[8]!, e[11]!, 0, 0, 0, 1)
          for (const [g, p] of parts) {
            const mesh = new THREE.Mesh(g, await material(paint, look, [p.texture], p.kind, false, p.blend === 1, false))
            mesh.matrixAutoUpdate = false
            mesh.matrix.copy(m4)
            props.add(mesh)
          }
        }
      }
    }),
  )

  // the ground, block by block: heights/<column>/<row>.bin, 129 x 129 from the north-west corner; levels/6/ the same
  // grid's water levels and what each square holds
  // interior-only dungeons (no ground) skip rasterizing every floor triangle
  const grounds = await groundBlocks(map), lowest = grounds.length ? lowestFloors(floors) : new Map<number, number>()
  const pile = grounds.length && look?.dxt ? await groundPile(dir) : null
  // WMO footprints (minX, minZ, maxX, maxZ): ground inside them is never clamped to the slice plateau
  const footprints: [number, number, number, number][] = grounds.length
    ? floors.map((f) => { const b3 = new THREE.Box3().setFromObject(f.mesh); return [b3.min.x, b3.min.z, b3.max.x, b3.max.z] as [number, number, number, number] })
    : []
  for (const [column, row] of grounds) {
    const h =new Int16Array(await inflated(`${dir}/heights/${column}/${row}.bin`))
    const lv = await inflated(`${dir}/levels/6/${column}/${row}.bin`).catch(() => null)
    const n = SIDE * SIDE, water = lv && new Int16Array(lv, n * 2, n), kinds = lv && new Uint8Array(lv, n * 4)
    const pos = new Float32Array(n * 3), uv = new Float32Array(n * 2), idx: number[] = [], wet: number[] = []
    for (let r = 0; r < SIDE; r++)
      for (let c = 0; c < SIDE; c++) {
        const i = r * SIDE + c, raw = h[i]!
        pos.set([column * BLOCK_YARDS + c * STEP, raw === -32768 ? NaN : raw / 4, row * BLOCK_YARDS + r * STEP], i * 3)
        uv.set([c / (SIDE - 1), r / (SIDE - 1)], i * 2)
      }
    for (let r = 0; r < SIDE - 1; r++)
      for (let c = 0; c < SIDE - 1; c++) {
        const a = r * SIDE + c, q = [a, a + 1, a + SIDE, a + SIDE + 1], kind = kinds?.[r * (SIDE - 1) + c] ?? 0
        if (kind & 0x7f) wet.push(r, c, kind & 0x7f)
        if (kind & HOLE || q.some((i) => Number.isNaN(pos[i * 3 + 1]))) continue
        // rock over the dungeon (the roof of a tunnel): ground well above a dungeon floor at the same spot
        const floor = lowest.get((row * 128 + r) * CELLS + column * 128 + c)
        if (floor !== undefined && Math.min(...q.map((i) => pos[i * 3 + 1]!)) > floor + ROOF) continue
        idx.push(a, a + SIDE, a + 1, a + 1, a + SIDE, a + SIDE + 1)
      }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
    g.setIndex(idx)
    g.computeVertexNormals()
    const cellMask = new Map<number, number>(), gl = groundOrphans[`${column}/${row}`] ?? []
    for (let k = 0; k + 1 < gl.length; k += 2) cellMask.set(gl[k]!, gl[k + 1]!)
    const nor = g.getAttribute('normal').array as Float32Array
    const noClamp = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      const x = pos[i * 3]!, z = pos[i * 3 + 2]!
      if (footprints.some((f) => x >= f[0] && x <= f[2] && z >= f[1] && z <= f[3])) noClamp[i] = 1
    }
    const vm = new Float32Array(n), vSet = new Uint8Array(n), xp: number[] = [], xm: number[] = [], xk = new Map<string, number>()
    for (let t = 0; t < idx.length; t += 6) {
      const a = idx[t]!, m = cellMask.get(Math.floor(a / SIDE) * (SIDE - 1) + (a % SIDE)) ?? 0
      for (let j = t; j < t + 6; j++) {
        const v = idx[j]!
        if (!vSet[v]) { vSet[v] = 1; vm[v] = m }
        else if (vm[v] !== m) {
          const key = `${v}:${m}`
          let c = xk.get(key)
          if (c === undefined) { c = n + xp.length; xk.set(key, c); xp.push(v); xm.push(m) }
          idx[j] = c
        }
      }
    }
    if (xp.length) {
      const total = n + xp.length, grow = (src: Float32Array, size: number): Float32Array => {
        const out = new Float32Array(total * size)
        out.set(src)
        xp.forEach((v, k) => { for (let j = 0; j < size; j++) out[(n + k) * size + j] = src[v * size + j]! })
        return out
      }
      g.setAttribute('position', new THREE.BufferAttribute(grow(pos, 3), 3))
      g.setAttribute('uv', new THREE.BufferAttribute(grow(uv, 2), 2))
      g.setAttribute('normal', new THREE.BufferAttribute(grow(nor, 3), 3))
      g.setIndex(idx)
      const full = new Float32Array(total)
      full.set(vm)
      xm.forEach((m, k) => (full[n + k] = m))
      g.setAttribute('orphan', new THREE.BufferAttribute(full, 1))
      g.setAttribute('noClamp', new THREE.BufferAttribute(grow(noClamp, 1), 1))
    } else {
      g.setAttribute('orphan', new THREE.BufferAttribute(vm, 1))
      g.setAttribute('noClamp', new THREE.BufferAttribute(noClamp, 1))
    }
    const own = pile && (await groundBlock(dir, column, row, pile).catch(() => null))
    ground.add(new THREE.Mesh(g, own ? paint({ texture: null, array: false, cutout: false, open: false, ground: own }) : await material(paint, null, [], 'none', false, false, false)))
    if (water && wet.length) ground.add(waterMesh(column, row, water, wet, paint))
  }

  const box = new THREE.Box3().setFromObject(buildings)
  let spotlight: Spotlight | null = null
  const sb = await inflated(`${dir}/spotlight.bin`).catch(() => null)
  if (sb) {
    const [h, at] = head<SpotlightHead>(sb)
    const texture = new THREE.DataArrayTexture(new Uint8Array(sb, at, h.w * h.h * h.views), h.w, h.h, h.views)
    texture.format = THREE.RedFormat
    texture.type = THREE.UnsignedByteType
    texture.unpackAlignment = 1
    texture.minFilter = THREE.LinearFilter
    texture.magFilter = THREE.LinearFilter
    texture.wrapS = THREE.ClampToEdgeWrapping
    texture.wrapT = THREE.ClampToEdgeWrapping
    texture.needsUpdate = true
    spotlight = { texture, ...h }
  }
  return { group, buildings, props, ground, box, spotlight }
}

/** The blocks with ground heights, from the export report's file list. */
async function groundBlocks(map: number): Promise<[number, number][]> {
  const report = await json<{ files: string[] }>(`${DATA}/i${map}/export-report.json`).catch(() => ({ files: [] as string[] }))
  const re = new RegExp(`^i${map}/heights/(\\d+)/(\\d+)\\.bin$`)
  return report.files.flatMap((f) => {
    const m = re.exec(f)
    return m ? [[Number(m[1]), Number(m[2])] as [number, number]] : []
  })
}

const HOLE = 0x80
/** Yards a square of ground stands over a dungeon floor under it before it counts as rock over the dungeon. */
const ROOF = 6
/** Ground squares a side of the whole map (64 blocks of 128): the key of a square is row * CELLS + column. */
const CELLS = 64 * 128

/** The lowest up-facing surface of the dungeon's buildings in each ground square, by the square's key. */
function lowestFloors(floors: { mesh: THREE.Mesh; liquid: boolean[] }[]): Map<number, number> {
  const out = new Map<number, number>()
  const put = (u: number, v: number, h: number): void => {
    const k = squareKey(u, v), was = out.get(k)
    if (was === undefined || h < was) out.set(k, h)
  }
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3(), e = new THREE.Vector3()
  for (const { mesh, liquid } of floors) {
    mesh.updateMatrixWorld()
    const g = mesh.geometry, pos = g.getAttribute('position'), idx = g.getIndex()!
    for (const grp of g.groups) {
      if (liquid[grp.materialIndex!]) continue
      for (let t = grp.start; t < grp.start + grp.count; t += 3) {
        a.fromBufferAttribute(pos, idx.getX(t)).applyMatrix4(mesh.matrixWorld)
        b.fromBufferAttribute(pos, idx.getX(t + 1)).applyMatrix4(mesh.matrixWorld)
        c.fromBufferAttribute(pos, idx.getX(t + 2)).applyMatrix4(mesh.matrixWorld)
        n.subVectors(b, a).cross(e.subVectors(c, a))
        if (Math.abs(n.y) < 0.5 * n.length()) continue // walls and steep rock
        for (const p of [a, b, c]) put(p.x, p.z, p.y)
        // square centres inside the triangle, seen from above
        const x0 = Math.floor(Math.min(a.x, b.x, c.x) / STEP), x1 = Math.floor(Math.max(a.x, b.x, c.x) / STEP)
        const z0 = Math.floor(Math.min(a.z, b.z, c.z) / STEP), z1 = Math.floor(Math.max(a.z, b.z, c.z) / STEP)
        const d = (b.z - c.z) * (a.x - c.x) + (c.x - b.x) * (a.z - c.z)
        if (Math.abs(d) < 1e-9) continue
        for (let x = x0; x <= x1; x++)
          for (let z = z0; z <= z1; z++) {
            const px = (x + 0.5) * STEP, pz = (z + 0.5) * STEP
            const l1 = ((b.z - c.z) * (px - c.x) + (c.x - b.x) * (pz - c.z)) / d, l2 = ((c.z - a.z) * (px - c.x) + (a.x - c.x) * (pz - c.z)) / d, l3 = 1 - l1 - l2
            if (l1 >= 0 && l2 >= 0 && l3 >= 0) put(px, pz, l1 * a.y + l2 * b.y + l3 * c.y)
          }
      }
    }
  }
  return out
}

/** Water and the other liquids over a block's squares: a quad a wet square at its corners' levels. */
function waterMesh(column: number, row: number, water: Int16Array, wet: number[], paint: (p: Paint) => THREE.Material): THREE.Group {
  const out = new THREE.Group(), byKind = new Map<number, number[]>()
  const level = (i: number): number => (water[i] === -32768 ? NaN : water[i]! / 4)
  for (let k = 0; k < wet.length; k += 3) {
    const r = wet[k]!, c = wet[k + 1]!, kind = wet[k + 2]!, q = [r * SIDE + c, r * SIDE + c + 1, (r + 1) * SIDE + c, (r + 1) * SIDE + c + 1]
    const known = q.map(level).filter((x) => !Number.isNaN(x))
    if (!known.length) continue
    const at = (i: number, dc: number, dr: number): number[] => [column * BLOCK_YARDS + (c + dc) * STEP, Number.isNaN(level(i)) ? known[0]! : level(i), row * BLOCK_YARDS + (r + dr) * STEP]
    const [p0, p1, p2, p3] = [at(q[0]!, 0, 0), at(q[1]!, 1, 0), at(q[2]!, 0, 1), at(q[3]!, 1, 1)]
    if (!byKind.has(kind)) byKind.set(kind, [])
    byKind.get(kind)!.push(...p0!, ...p2!, ...p1!, ...p1!, ...p2!, ...p3!)
  }
  for (const [kind, pts] of byKind) {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pts), 3))
    g.computeVertexNormals()
    const m = new THREE.Mesh(g, liquid(paint, kind))
    m.renderOrder = 1
    out.add(m)
  }
  return out
}

const liquids = new Map<number, THREE.Material>()
function liquid(paint: (p: Paint) => THREE.Material, kind: number): THREE.Material {
  if (!liquids.has(kind)) liquids.set(kind, paint({ texture: null, array: false, cutout: false, open: false, liquid: kind }))
  return liquids.get(kind)!
}

// Ground textures: every texture 256 wide in DXT1 with 9 levels, kept level by level.
const TEX_SIDE = 256, LEVELS = 9, PIECES = 16, MIX_SIDE = 1024
const levelBytes = (l: number): number => Math.max(1, TEX_SIDE >> l >> 2) ** 2 * 8
const pileLevel = (count: number, l: number): number => Array.from({ length: l }, (_, k) => levelBytes(k)).reduce((x, y) => x + y, 0) * count

/** All the ground textures of the map as one array texture, and where each texture file sits in it. */
async function groundPile(dir: string): Promise<{ texture: THREE.Texture; slots: Map<number, number> } | null> {
  try {
    const list = await json<{ textures: number[] }>(`${dir}/ground.json`), bytes = new Uint8Array(await inflated(`${dir}/ground/textures.bin`))
    const count = list.textures.length
    const levels = Array.from({ length: LEVELS }, (_, l) => ({ data: bytes.subarray(pileLevel(count, l), pileLevel(count, l) + levelBytes(l) * count), width: Math.max(1, TEX_SIDE >> l), height: Math.max(1, TEX_SIDE >> l) }))
    const t = new THREE.CompressedArrayTexture(levels as unknown as ImageData[], TEX_SIDE, TEX_SIDE, count, THREE.RGB_S3TC_DXT1_Format)
    t.wrapS = t.wrapT = THREE.RepeatWrapping
    t.needsUpdate = true
    return { texture: t, slots: new Map(list.textures.map((f, k) => [f, k])) }
  } catch {
    return null
  }
}

/** A block's layers (16 x 16 pieces, four places in the pile each, -1 for none) and mixes (1024 x 1024, three shares a point). */
async function groundBlock(dir: string, column: number, row: number, pile: { texture: THREE.Texture; slots: Map<number, number> }): Promise<Paint['ground'] | null> {
  const b = new Uint8Array(await inflated(`${dir}/ground/${column}/${row}.bin`))
  const count = b[1] ?? 0, at = 2 + count * 4, view = new DataView(b.buffer)
  if (b[0] !== 1 || b.length !== at + PIECES * PIECES * 4 + MIX_SIDE * MIX_SIDE * 4) return null
  const files = Array.from({ length: count }, (_, i) => view.getUint32(2 + i * 4, true))
  const ids = new Float32Array(PIECES * PIECES * 4)
  b.subarray(at, at + PIECES * PIECES * 4).forEach((local, i) => (ids[i] = local === 255 ? -1 : (pile.slots.get(files[local] ?? 0) ?? -1)))
  const layers = new THREE.DataTexture(ids, PIECES, PIECES, THREE.RGBAFormat, THREE.FloatType)
  layers.needsUpdate = true
  const mix = new THREE.DataTexture(b.subarray(at + PIECES * PIECES * 4), MIX_SIDE, MIX_SIDE)
  mix.magFilter = mix.minFilter = THREE.LinearFilter
  mix.needsUpdate = true
  return { pile: pile.texture, layers, mix }
}
