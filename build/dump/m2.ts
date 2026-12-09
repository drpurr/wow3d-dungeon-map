/** Modern chunked M2 (MD21 + skin 0) -> buildings/m2/<fdid>.bin, read by src/scene.ts propModel and build/geometry.ts propModel. */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { exportTexture, type TexKind } from './blp'
import type { CascReader } from './casc'

const align4 = (n: number): number => Math.ceil(n / 4) * 4

function chunks(b: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>()
  for (let at = 0; at + 8 <= b.length;) {
    const tag = b.toString('latin1', at, at + 4), end = at + 8 + b.readUInt32LE(at + 4)
    if (end > b.length) break
    if (!out.has(tag)) out.set(tag, b.subarray(at + 8, end))
    at = end
  }
  return out
}

/** u32 values of a chunk, or [] when missing. */
const u32s = (b: Buffer | undefined): number[] => (b ? Array.from({ length: b.length >> 2 }, (_, i) => b.readUInt32LE(i * 4)) : [])

interface Piece { points: number; indices: number; texture: number; kind: TexKind; blend: number }

export function exportM2(casc: CascReader, fdid: number, outM2Dir: string, outTexDir: string, texCache: Map<number, TexKind>): boolean {
  const file = casc.read(fdid)
  if (!file || file.toString('latin1', 0, 4) !== 'MD21') return false
  const top = chunks(file), md = top.get('MD21')
  if (!md || md.length < 136 || md.toString('latin1', 0, 4) !== 'MD20') return false
  const skinIds = u32s(top.get('DIFS') ?? top.get('SFID')), texIds = u32s(top.get('DIXT') ?? top.get('TXID'))
  const skin = skinIds[0] ? casc.read(skinIds[0]) : null
  if (!skin || skin.length < 48 || skin.toString('latin1', 0, 4) !== 'SKIN') return false

  const arr = (b: Buffer, at: number): [number, number] => [b.readUInt32LE(at), b.readUInt32LE(at + 4)]
  const [nVert, ofsVert] = arr(md, 60), [nTex, ofsTex] = arr(md, 80), [nFlags, ofsFlags] = arr(md, 112), [nLookup, ofsLookup] = arr(md, 128)
  if (ofsVert + nVert * 48 > md.length || ofsTex + nTex * 16 > md.length || ofsFlags + nFlags * 4 > md.length || ofsLookup + nLookup * 2 > md.length) return false

  // WoW local [x, y, z] -> view [-y, z, -x]
  const pos = new Float32Array(nVert * 3), nrm = new Float32Array(nVert * 3), uv = new Float32Array(nVert * 2)
  let lo = Infinity, hi = -Infinity
  for (let i = 0; i < nVert; i++) {
    const at = ofsVert + i * 48, f = (o: number): number => md.readFloatLE(at + o)
    pos.set([-f(4), f(8), -f(0)], i * 3)
    nrm.set([-f(24), f(28), -f(20)], i * 3)
    uv.set([f(32), f(36)], i * 2)
    lo = Math.min(lo, f(8))
    hi = Math.max(hi, f(8))
  }
  if (!nVert) lo = hi = 0

  const [nMap, ofsMap] = arr(skin, 4), [nTri, ofsTri] = arr(skin, 12), [nSub, ofsSub] = arr(skin, 28), [nBatch, ofsBatch] = arr(skin, 36)
  if (ofsMap + nMap * 2 > skin.length || ofsTri + nTri * 2 > skin.length || ofsSub + nSub * 48 > skin.length || ofsBatch + nBatch * 24 > skin.length) return false
  const vmap = (k: number): number => (k < nMap ? skin.readUInt16LE(ofsMap + k * 2) : -1)
  const pieces: Piece[] = [], data: Buffer[] = []
  for (let b = 0; b < nBatch; b++) {
    const at = ofsBatch + b * 24
    if (at + 24 > skin.length) break
    const sub = skin.readUInt16LE(at + 4), flagsIdx = skin.readUInt16LE(at + 10), combo = skin.readUInt16LE(at + 16)
    if (sub >= nSub) continue
    const s = ofsSub + sub * 48
    const start = skin.readUInt16LE(s + 8) + (skin.readUInt16LE(s + 2) << 16), count = skin.readUInt16LE(s + 10)
    const texIdx = combo < nLookup ? md.readUInt16LE(ofsLookup + combo * 2) : -1
    // only type 0 (hardcoded) textures have a file; replaceable skins (creature, item) stay untextured
    const hard = texIdx >= 0 && texIdx < nTex && md.readUInt32LE(ofsTex + texIdx * 16) === 0
    const texture = hard ? (texIds[texIdx] ?? 0) : 0
    const blend = flagsIdx < nFlags ? md.readUInt16LE(ofsFlags + flagsIdx * 4 + 2) : 0

    const remap = new Map<number, number>(), idx: number[] = [], pts: number[] = []
    for (let t = start; t + 2 < start + count && t + 2 < nTri; t += 3) {
      const vs = [
        vmap(skin.readUInt16LE(ofsTri + t * 2)),
        vmap(skin.readUInt16LE(ofsTri + (t + 1) * 2)),
        vmap(skin.readUInt16LE(ofsTri + (t + 2) * 2)),
      ]
      if (vs.some((v) => v < 0 || v >= nVert)) continue
      for (const v of vs) {
        let k = remap.get(v)
        if (k === undefined) {
          k = remap.size
          remap.set(v, k)
          pts.push(...pos.subarray(v * 3, v * 3 + 3), ...nrm.subarray(v * 3, v * 3 + 3), ...uv.subarray(v * 2, v * 2 + 2))
        }
        idx.push(k)
      }
    }
    if (!idx.length) continue

    let kind = texCache.get(texture) ?? 'none'
    if (texture && !texCache.has(texture)) {
      const raw = casc.read(texture)
      kind = raw ? exportTexture(raw, outTexDir, texture).kind : 'none'
      texCache.set(texture, kind)
    }
    pieces.push({ points: remap.size, indices: idx.length, texture, kind, blend })
    const ib = Buffer.alloc(align4(idx.length * 2))
    Buffer.from(Uint16Array.from(idx).buffer).copy(ib)
    data.push(Buffer.from(Float32Array.from(pts).buffer), ib)
  }

  const json = Buffer.from(JSON.stringify({ low: lo, tall: hi - lo, pieces }))
  const head = Buffer.alloc(4 + align4(json.length))
  head.writeUInt32LE(json.length)
  json.copy(head, 4)
  mkdirSync(outM2Dir, { recursive: true })
  writeFileSync(join(outM2Dir, `${fdid}.bin`), deflateSync(Buffer.concat([head, ...data])))
  return true
}
