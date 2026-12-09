/**
 * WDC5 DB2 reader (wowdev.wiki/DB2#WDC5), zero deps.
 * The schema does not say which fields are strings: pass their field indices in `stringFields`
 * (e.g. Map.db2 Directory = 0, MapName_lang = 1) and those columns come back as strings.
 */

export interface Wdc5FieldMeta {
  size: number
  position: number
  bitOffset: number
  bitSize: number
  compression: number // 0=none, 1=bitpacked, 2=common, 3=pallet, 4=pallet_array, 5=bitpacked_signed
  extra: [number, number, number]
}
export interface Wdc5Table {
  schemaString: string
  recordCount: number
  fieldCount: number
  fields: Wdc5FieldMeta[]
  rows: Map<number, (number | bigint | string | number[])[]>
}

type Value = number | bigint | string | number[]

const HEADER = 204, SECTION = 40

/** Unsigned bits [bitPos, bitPos + n) of buf, little-endian; bigint above 32 bits. */
function bits(buf: Buffer, bitPos: number, n: number): number | bigint {
  if (n === 0) return 0
  const byte = bitPos >> 3, shift = bitPos & 7
  if (n <= 32) {
    let v = 0
    for (let i = 0, need = (shift + n + 7) >> 3; i < need; i++) v += (buf[byte + i] ?? 0) * 2 ** (8 * i)
    return Math.floor(v / 2 ** shift) % 2 ** n
  }
  let v = 0n
  for (let i = 0, need = (shift + n + 7) >> 3; i < need; i++) v |= BigInt(buf[byte + i] ?? 0) << BigInt(8 * i)
  return (v >> BigInt(shift)) & ((1n << BigInt(n)) - 1n)
}

const signed = (v: number, n: number): number => (n < 32 && v >= 2 ** (n - 1) ? v - 2 ** n : n === 32 ? v | 0 : v)

function cstring(buf: Buffer, at: number): string {
  if (at < 0 || at >= buf.length) return ''
  const end = buf.indexOf(0, at)
  return buf.toString('utf8', at, end < 0 ? buf.length : end)
}

export function readWdc5(buf: Buffer, hasKey?: (tactKeyHash: bigint) => boolean, stringFields: number[] = []): Wdc5Table {
  if (buf.toString('latin1', 0, 4) !== 'WDC5') throw new Error(`not WDC5: ${buf.toString('latin1', 0, 4)}`)
  const u32 = (o: number): number => buf.readUInt32LE(o)
  const schemaString = cstring(buf.subarray(8, 136), 0)
  const recordCount = u32(136), fieldCount = u32(140), recordSize = u32(144)
  const flags = buf.readUInt16LE(172), idIndex = buf.readUInt16LE(174)
  const totalFieldCount = u32(176), storageSize = u32(188), commonSize = u32(192), palletSize = u32(196), sectionCount = u32(200)
  const sparse = (flags & 0x01) !== 0
  const isString = new Set(stringFields)

  const sections = Array.from({ length: sectionCount }, (_, s) => {
    const o = HEADER + s * SECTION
    return {
      key: buf.readBigUInt64LE(o), fileOffset: u32(o + 8), recordCount: u32(o + 12), stringTableSize: u32(o + 16),
      recordsEnd: u32(o + 20), idListSize: u32(o + 24), relationshipSize: u32(o + 28), offsetMapCount: u32(o + 32), copyCount: u32(o + 36),
    }
  })

  let at = HEADER + sectionCount * SECTION
  const structure = Array.from({ length: totalFieldCount }, (_, i) => ({ size: buf.readInt16LE(at + i * 4), position: buf.readUInt16LE(at + i * 4 + 2) }))
  at += totalFieldCount * 4

  const storageCount = storageSize / 24
  const fields: Wdc5FieldMeta[] = [], additional: number[] = []
  for (let i = 0; i < storageCount; i++, at += 24) {
    fields.push({
      size: structure[i]?.size ?? 0, position: structure[i]?.position ?? 0,
      bitOffset: buf.readUInt16LE(at), bitSize: buf.readUInt16LE(at + 2), compression: u32(at + 8),
      extra: [u32(at + 12), u32(at + 16), u32(at + 20)],
    })
    additional.push(u32(at + 4))
  }

  // pallet then common data, each field's slice in field order
  const palletAt: number[] = [], common: (Map<number, number> | null)[] = []
  let p = at
  for (let i = 0; i < fields.length; i++) {
    palletAt.push(p)
    if (fields[i]!.compression === 3 || fields[i]!.compression === 4) p += additional[i]!
  }
  p = at + palletSize
  for (let i = 0; i < fields.length; i++) {
    if (fields[i]!.compression !== 2) { common.push(null); continue }
    const m = new Map<number, number>()
    for (let k = 0; k < additional[i]!; k += 8) m.set(u32(p + k), u32(p + k + 4))
    common.push(m)
    p += additional[i]!
  }
  if (p !== at + palletSize + commonSize) throw new Error(`WDC5 common data size mismatch: ${p - at - palletSize} vs ${commonSize}`)

  // string offsets point into all sections' string tables laid end to end, measured from the record's field
  const totalStrings = sections.reduce((s, x) => s + x.stringTableSize, 0)
  const strings = Buffer.alloc(sparse ? 0 : totalStrings)
  const rows = new Map<number, Value[]>()
  let recordBase = 0, stringBase = 0

  for (const sec of sections) {
    const thisRecordBase = recordBase, thisStringBase = stringBase
    recordBase += sec.recordCount
    stringBase += sec.stringTableSize
    if (sec.key !== 0n && (!hasKey || !hasKey(sec.key))) continue
    const recordsLen = sparse ? sec.recordsEnd - sec.fileOffset : sec.recordCount * recordSize
    const records = buf.subarray(sec.fileOffset, sec.fileOffset + recordsLen)
    if (sec.key !== 0n && records.every((b) => b === 0)) continue // encrypted placeholder
    let o = sec.fileOffset + recordsLen
    if (!sparse) {
      buf.copy(strings, thisStringBase, o, o + sec.stringTableSize)
      o += sec.stringTableSize
    }
    const idList = Array.from({ length: sec.idListSize / 4 }, (_, i) => u32(o + i * 4))
    o += sec.idListSize
    const copies = Array.from({ length: sec.copyCount }, (_, i) => [u32(o + i * 8), u32(o + i * 8 + 4)] as const)
    o += sec.copyCount * 8
    const offsetMap = Array.from({ length: sec.offsetMapCount }, (_, i) => ({ offset: u32(o + i * 6), size: buf.readUInt16LE(o + i * 6 + 4) }))
    o += sec.offsetMapCount * 6
    const relation = new Map<number, number>()
    if (sec.relationshipSize > 0) {
      const n = u32(o)
      for (let i = 0; i < n; i++) relation.set(u32(o + 12 + i * 8 + 4), u32(o + 12 + i * 8))
      o += sec.relationshipSize
    }
    const offsetIds = Array.from({ length: sec.offsetMapCount }, (_, i) => u32(o + i * 4))

    const count = sparse ? sec.offsetMapCount : sec.recordCount
    for (let r = 0; r < count; r++) {
      const row: Value[] = []
      let id: number | undefined = idList[r] ?? (sparse ? offsetIds[r] : undefined)
      if (sparse) {
        const rec = buf.subarray(offsetMap[r]!.offset, offsetMap[r]!.offset + offsetMap[r]!.size)
        let q = 0
        for (let f = 0; f < fields.length; f++) {
          if (isString.has(f)) {
            const s = cstring(rec, q)
            row.push(s)
            q += Buffer.byteLength(s) + 1
            continue
          }
          const elem = 32 - fields[f]!.size, n = Math.max(1, Math.floor(fields[f]!.bitSize / elem))
          const vals: (number | bigint)[] = []
          for (let k = 0; k < n; k++, q += elem / 8) vals.push(bits(rec, q * 8, elem))
          row.push(n > 1 ? (vals as number[]) : vals[0]!)
        }
      } else {
        const rec = r * recordSize, global = (thisRecordBase + r) * recordSize
        for (let f = 0; f < fields.length; f++) {
          const fm = fields[f]!, pos = rec * 8 + fm.bitOffset
          if (isString.has(f)) {
            const off = Number(bits(records, pos, 32))
            row.push(off === 0 ? '' : cstring(strings, global + (fm.bitOffset >> 3) + off - recordCount * recordSize))
            continue
          }
          switch (fm.compression) {
            case 0: {
              const elem = 32 - fm.size, n = Math.max(1, fm.bitSize / elem)
              if (n === 1) row.push(bits(records, pos, elem))
              else row.push(Array.from({ length: n }, (_, k) => Number(bits(records, pos + k * elem, elem))))
              break
            }
            case 1: row.push(bits(records, pos, fm.bitSize)); break
            case 5: row.push(signed(bits(records, pos, fm.bitSize) as number, fm.bitSize)); break
            case 2: row.push(-1); break // filled in once the id is known
            case 3: row.push(u32(palletAt[f]! + (bits(records, pos, fm.bitSize) as number) * 4)); break
            case 4: {
              const idx = bits(records, pos, fm.bitSize) as number, n = fm.extra[2]
              row.push(Array.from({ length: n }, (_, k) => u32(palletAt[f]! + (idx * n + k) * 4)))
              break
            }
            default: throw new Error(`WDC5 unknown compression ${fm.compression} on field ${f}`)
          }
        }
      }
      if (id === undefined) id = Number(row[idIndex])
      fields.forEach((fm, f) => { if (!sparse && fm.compression === 2 && !isString.has(f)) row[f] = common[f]!.get(id!) ?? fm.extra[0] })
      if (sec.relationshipSize > 0) row.push(relation.get(r) ?? 0)
      rows.set(id, row)
    }
    for (const [to, from] of copies) {
      const src = rows.get(from)
      if (src) rows.set(to, src.slice())
    }
  }

  return { schemaString, recordCount, fieldCount, fields, rows }
}
