/** BLP2 textures -> the viewer's formats (src/scene.ts: dxtLevels for .bin, groundPile for ground/textures.bin). */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'

export type TexKind = 'dxt1' | 'dxt1a' | 'dxt3' | 'dxt5' | 'png' | 'none'

interface Blp {
  colorEncoding: number
  alphaDepth: number
  alphaEncoding: number
  hasMips: number
  width: number
  height: number
  mips: Buffer[] // raw bytes of each present level
}

function parse(buf: Buffer): Blp | null {
  if (buf.length < 148 || buf.toString('latin1', 0, 4) !== 'BLP2' || buf.readUInt32LE(4) !== 1) return null
  const width = buf.readUInt32LE(12), height = buf.readUInt32LE(16), hasMips = buf[11]!
  const mips: Buffer[] = []
  for (let i = 0; i < (hasMips ? 16 : 1); i++) {
    const off = buf.readUInt32LE(20 + i * 4), size = buf.readUInt32LE(84 + i * 4)
    if (!off || !size || off >= buf.length) break
    mips.push(buf.subarray(off, Math.min(buf.length, off + size)))
  }
  return { colorEncoding: buf[8]!, alphaDepth: buf[9]!, alphaEncoding: buf[10]!, hasMips, width, height, mips }
}

const blockBytes = (w: number, h: number, bpb: number): number => Math.ceil(w / 4) * Math.ceil(h / 4) * bpb

/** Repeat `d` up to `want` bytes (short levels must be whole 4x4 blocks, or WebGL refuses them). */
function padTo(d: Buffer, want: number): Buffer {
  if (d.length >= want) return d.subarray(0, want)
  const out = Buffer.alloc(want)
  if (d.length) for (let i = 0; i < want; i += d.length) d.copy(out, i, 0, Math.min(d.length, want - i))
  return out
}

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
function crc32(b: Buffer): number {
  let c = 0xffffffff
  for (const x of b) c = CRC[(c ^ x) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
function chunk(type: string, data: Buffer): Buffer {
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]), out = Buffer.alloc(td.length + 8)
  out.writeUInt32BE(data.length, 0)
  td.copy(out, 4)
  out.writeUInt32BE(crc32(td), td.length + 4)
  return out
}
export function encodePng(rgba: Buffer, w: number, h: number): Buffer {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr.set([8, 6, 0, 0, 0], 8) // 8-bit RGBA
  const raw = Buffer.alloc((w * 4 + 1) * h)
  for (let y = 0; y < h; y++) rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4)
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

/** Mip 0 of a paletted or ARGB8888 BLP as RGBA. */
function rgba(buf: Buffer, b: Blp): Buffer | null {
  const n = b.width * b.height, m = b.mips[0], out = Buffer.alloc(n * 4)
  if (!m) return null
  if (b.colorEncoding === 3) {
    if (m.length < n * 4) return null
    for (let i = 0; i < n; i++) out.set([m[i * 4 + 2]!, m[i * 4 + 1]!, m[i * 4]!, m[i * 4 + 3]!], i * 4)
    return out
  }
  if (buf.length < 148 + 1024 || m.length < n) return null
  const alpha = (i: number): number => {
    const a = m.subarray(n)
    switch (b.alphaDepth) {
      case 1: return (a[i >> 3]! >> (i & 7)) & 1 ? 255 : 0
      case 4: return ((a[i >> 1]! >> ((i & 1) * 4)) & 0xf) * 17
      case 8: return a[i] ?? 255
      default: return 255
    }
  }
  for (let i = 0; i < n; i++) {
    const p = 148 + m[i]! * 4
    out.set([buf[p + 2]!, buf[p + 1]!, buf[p]!, alpha(i)], i * 4)
  }
  return out
}

export function exportTexture(buf: Buffer, outTexDir: string, fdid: number): { kind: TexKind } {
  const b = parse(buf)
  if (!b || !b.mips.length) return { kind: 'none' }
  mkdirSync(outTexDir, { recursive: true })
  if (b.colorEncoding === 2) {
    const kind: TexKind = b.alphaEncoding === 7 ? 'dxt5' : b.alphaEncoding === 1 ? 'dxt3' : b.alphaDepth > 0 ? 'dxt1a' : 'dxt1'
    const bpb = kind === 'dxt1' || kind === 'dxt1a' ? 8 : 16
    const parts: Buffer[] = [Buffer.alloc(4)]
    parts[0]!.writeUInt32LE(b.mips.length)
    b.mips.forEach((d, i) => {
      const w = Math.max(1, b.width >> i), h = Math.max(1, b.height >> i), data = padTo(d, blockBytes(w, h, bpb))
      const head = Buffer.alloc(12)
      head.writeUInt32LE(w, 0)
      head.writeUInt32LE(h, 4)
      head.writeUInt32LE(data.length, 8)
      parts.push(head, data)
    })
    writeFileSync(join(outTexDir, `${fdid}.bin`), deflateSync(Buffer.concat(parts)))
    return { kind }
  }
  if (b.colorEncoding === 1 || b.colorEncoding === 3) {
    const px = rgba(buf, b)
    if (!px) return { kind: 'none' }
    writeFileSync(join(outTexDir, `${fdid}.png`), encodePng(px, b.width, b.height))
    return { kind: 'png' }
  }
  return { kind: 'none' }
}

/** Convert one DXT1/3/5 mip to 8-byte DXT1 RGB blocks (stripping the 8-byte alpha half of DXT3/5 blocks).
 * DXT3/5 colour blocks always use 4-colour mode; when converted to DXT1, c0 <= c1 would flip to 3-colour + transparent
 * black, so swap c0/c1 and invert the 2-bit palette indices (or zero indices when c0 == c1). */
function toDxt1Level(src: Buffer, is16Byte: boolean, want: number): Buffer {
  if (!is16Byte) return padTo(src, want)
  const blocks = Math.floor(src.length / 16)
  if (!blocks) return Buffer.alloc(want)
  const stripped = Buffer.alloc(blocks * 8)
  for (let i = 0; i < blocks; i++) {
    const s = i * 16 + 8, d = i * 8
    const c0 = src.readUInt16LE(s), c1 = src.readUInt16LE(s + 2), idx = src.readUInt32LE(s + 4)
    if (c0 < c1) {
      stripped.writeUInt16LE(c1, d)
      stripped.writeUInt16LE(c0, d + 2)
      stripped.writeUInt32LE((idx ^ 0x55555555) >>> 0, d + 4)
    } else if (c0 === c1) {
      stripped.writeUInt16LE(c0, d)
      stripped.writeUInt16LE(c1, d + 2)
      stripped.writeUInt32LE(0, d + 4)
    } else {
      src.copy(stripped, d, s, s + 8)
    }
  }
  return padTo(stripped, want)
}

/** The 9 DXT1 levels (256 -> 1) of a square power-of-2 (>= 256) DXT1/3/5 ground texture, sized as src/scene.ts levelBytes; null otherwise. */
export function decodeGroundDxt1(buf: Buffer): Buffer[] | null {
  const b = parse(buf)
  if (!b || b.colorEncoding !== 2 || !b.mips.length) return null
  if (b.alphaEncoding !== 0 && b.alphaEncoding !== 1 && b.alphaEncoding !== 7) return null
  if (b.width !== b.height || b.width < 256 || (b.width & (b.width - 1)) !== 0) return null
  const is16Byte = b.alphaEncoding !== 0
  const shift = Math.round(Math.log2(b.width / 256))
  const fallback = b.mips[b.mips.length - 1]!
  const out: Buffer[] = []
  for (let l = 0; l < 9; l++) {
    const want = Math.max(1, 256 >> l >> 2) ** 2 * 8
    // shortcut: a missing far level repeats the first block of the last real mip
    const raw = b.mips[l + shift] ?? fallback.subarray(0, is16Byte ? 16 : 8)
    out.push(toDxt1Level(raw, is16Byte, want))
  }
  return out
}
