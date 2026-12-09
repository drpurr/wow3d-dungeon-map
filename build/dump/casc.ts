import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync } from 'node:fs'
import { join } from 'node:path'
import { inflateSync } from 'node:zlib'

export interface CascReader {
  version: string
  product: string
  buildKey: string
  count: number
  has(fdid: number): boolean
  read(fdid: number, opts?: { skipEncrypted?: boolean }): Buffer | null
  addKey(keyName: bigint, key: Buffer): void
  hasKey(keyName: bigint): boolean
  stats: { failed: Map<number, string>; absent: Set<number> }
  close(): void
}

interface ArchiveEntry {
  archive: number
  offset: number
  size: number
}

const hashPattern = /^[0-9a-f]{32}$/i

function loadIndex(dir: string): Map<string, ArchiveEntry> {
  const latest = new Map<number, { name: string; version: number }>()
  for (const name of readdirSync(dir)) {
    const match = /^(0[0-9a-f])([0-9a-f]{8})\.idx$/i.exec(name)
    if (!match) continue
    const bucket = parseInt(match[1]!, 16)
    const version = parseInt(match[2]!, 16)
    if (version > (latest.get(bucket)?.version ?? -1)) latest.set(bucket, { name, version })
  }

  const index = new Map<string, ArchiveEntry>()
  for (const [bucket, { name }] of latest) {
    const buf = readFileSync(join(dir, name))
    const headerSize = buf.readUInt32LE(0)
    if (headerSize < 16 || buf.readUInt16LE(8) !== 7 || buf[10] !== bucket) {
      throw new Error(`Invalid CASC index header in ${name}`)
    }
    const sizeWidth = buf.readUInt8(12)
    const offsetWidth = buf.readUInt8(13)
    const keyWidth = buf.readUInt8(14)
    const offsetBits = buf.readUInt8(15)
    if (keyWidth !== 9 || sizeWidth < 1 || sizeWidth > 6 ||
        offsetWidth < 1 || offsetWidth > 6 || offsetBits >= offsetWidth * 8) {
      throw new Error(`Unsupported CASC index field widths in ${name}`)
    }
    const entryWidth = keyWidth + offsetWidth + sizeWidth
    const headerEnd = 8 + headerSize
    const validSection = (at: number) => {
      if (at + 8 > buf.length) return false
      const size = buf.readUInt32LE(at)
      return size % entryWidth === 0 && at + 8 + size <= buf.length
    }
    const aligned16 = Math.ceil(headerEnd / 16) * 16
    const aligned8 = Math.ceil(headerEnd / 8) * 8
    const section = validSection(aligned16) ? aligned16 : aligned8
    if (!validSection(section)) throw new Error(`Invalid CASC index entries in ${name}`)
    const end = section + 8 + buf.readUInt32LE(section)
    const archiveSpan = 2 ** offsetBits
    for (let pos = section + 8; pos < end; pos += entryWidth) {
      const prefix = buf.toString('hex', pos, pos + keyWidth)
      if (prefix === '000000000000000000' || index.has(prefix)) continue
      const location = buf.readUIntBE(pos + keyWidth, offsetWidth)
      index.set(prefix, {
        archive: Math.floor(location / archiveSpan),
        offset: location % archiveSpan,
        size: buf.readUIntLE(pos + keyWidth + offsetWidth, sizeWidth),
      })
    }
  }
  return index
}

function salsa20(data: Buffer, key: Buffer, nonce: Buffer): Buffer {
  const constant = Buffer.from('expand 16-byte k')
  const state = new Uint32Array(16)
  for (let i = 0; i < 4; i++) {
    state[i * 5] = constant.readUInt32LE(i * 4)
    state[1 + i] = state[11 + i] = key.readUInt32LE(i * 4)
  }
  state[6] = nonce.readUInt32LE(0)
  state[7] = nonce.readUInt32LE(4)

  const words = new Uint32Array(16)
  const mix = (target: number, left: number, right: number, shift: number) => {
    const sum = (words[left]! + words[right]!) | 0
    words[target] = words[target]! ^ ((sum << shift) | (sum >>> (32 - shift)))
  }
  const quarter = (a: number, b: number, c: number, d: number) => {
    mix(b, a, d, 7)
    mix(c, b, a, 9)
    mix(d, c, b, 13)
    mix(a, d, c, 18)
  }

  const out = Buffer.allocUnsafe(data.length)
  const stream = Buffer.allocUnsafe(64)
  for (let pos = 0; pos < data.length; pos += 64) {
    words.set(state)
    for (let round = 0; round < 10; round++) {
      quarter(0, 4, 8, 12)
      quarter(5, 9, 13, 1)
      quarter(10, 14, 2, 6)
      quarter(15, 3, 7, 11)
      quarter(0, 1, 2, 3)
      quarter(5, 6, 7, 4)
      quarter(10, 11, 8, 9)
      quarter(15, 12, 13, 14)
    }
    for (let i = 0; i < 16; i++) stream.writeUInt32LE((words[i]! + state[i]!) >>> 0, i * 4)
    const length = Math.min(64, data.length - pos)
    for (let i = 0; i < length; i++) out[pos + i] = data[pos + i]! ^ stream[i]!
    state[8] = (state[8]! + 1) >>> 0
    if (state[8] === 0) state[9] = (state[9]! + 1) >>> 0
  }
  return out
}

function arc4(data: Buffer, key: Buffer): Buffer {
  const state = Uint8Array.from({ length: 256 }, (_, i) => i)
  let j = 0
  for (let i = 0; i < 256; i++) {
    j = (j + state[i]! + key[i % key.length]!) & 255
    ;[state[i], state[j]] = [state[j]!, state[i]!]
  }

  const out = Buffer.allocUnsafe(data.length)
  let i = 0
  j = 0
  // BLTE ARC4 discards the first 1024 keystream bytes.
  for (let pos = -1024; pos < data.length; pos++) {
    i = (i + 1) & 255
    j = (j + state[i]!) & 255
    ;[state[i], state[j]] = [state[j]!, state[i]!]
    if (pos >= 0) out[pos] = data[pos]! ^ state[(state[i]! + state[j]!) & 255]!
  }
  return out
}

function decodeChunk(chunk: Buffer, keys: Map<bigint, Buffer>, index: number, depth: number, skipEncrypted = false, expectedSize?: number): Buffer {
  if (depth > 32) throw new Error('BLTE chunk nesting too deep')
  const payload = chunk.subarray(1)
  switch (chunk[0]) {
    case 0x4e: return payload
    case 0x5a: return inflateSync(payload)
    case 0x46: return decodeBlte(payload, keys, depth + 1, skipEncrypted)
    case 0x45: {
      if (payload[0] !== 8) throw new Error('Invalid BLTE TACT key name size')
      const keyName = payload.readBigUInt64LE(1)
      const ivSize = payload.readUInt8(9)
      if (ivSize !== 4 || payload.length < 16) throw new Error('Invalid BLTE encryption header')
      const key = keys.get(keyName)
      if (!key) {
        if (skipEncrypted && expectedSize !== undefined) return Buffer.alloc(expectedSize)
        throw new Error(`missing TACT key 0x${keyName.toString(16).padStart(16, '0')}`)
      }
      const nonce = Buffer.alloc(8)
      nonce.writeUInt32LE((payload.readUInt32LE(10) ^ index) >>> 0)
      const encrypted = payload.subarray(15)
      const type = payload[14]
      if (type !== 0x53 && type !== 0x41) throw new Error(`Unsupported BLTE encryption type ${type}`)
      const decrypted = type === 0x53 ? salsa20(encrypted, key, nonce) : arc4(encrypted, key)
      return decodeChunk(decrypted, keys, index, depth + 1, skipEncrypted, expectedSize)
    }
    default: throw new Error(`Unsupported or missing BLTE chunk mode ${chunk[0]}`)
  }
}

function decodeBlte(raw: Buffer, keys: Map<bigint, Buffer>, depth = 0, skipEncrypted = false): Buffer {
  if (raw.toString('ascii', 0, 4) !== 'BLTE') throw new Error('Invalid BLTE magic')
  const headerSize = raw.readUInt32BE(4)
  if (headerSize === 0) return decodeChunk(raw.subarray(8), keys, 0, depth, skipEncrypted)

  const count = raw.readUIntBE(9, 3)
  if (raw[8] !== 0x0f || count === 0 || 12 + count * 24 !== headerSize || headerSize > raw.length) {
    throw new Error('Invalid BLTE chunk table')
  }
  const chunks: Buffer[] = []
  let pos = headerSize
  for (let i = 0; i < count; i++) {
    const entry = 12 + i * 24
    const end = pos + raw.readUInt32BE(entry)
    if (end > raw.length) throw new Error(`Truncated BLTE chunk ${i}`)
    const expected = raw.readUInt32BE(entry + 4)
    const decoded = decodeChunk(raw.subarray(pos, end), keys, i, depth, skipEncrypted, expected)
    if (decoded.length !== expected) throw new Error(`Incorrect BLTE chunk size at ${i}`)
    chunks.push(decoded)
    pos = end
  }
  if (pos !== raw.length) throw new Error('Unexpected data after BLTE chunks')
  return Buffer.concat(chunks)
}

function encodingLookup(buf: Buffer, index: Map<string, ArchiveEntry>): (key: Buffer) => ArchiveEntry | undefined {
  if (buf.toString('ascii', 0, 2) !== 'EN' || buf[2] !== 1 || buf[3] !== 16 || buf[4] !== 16) {
    throw new Error('Unsupported CASC encoding header')
  }
  const pageSize = buf.readUInt16BE(5) * 1024
  const pageCount = buf.readUInt32BE(9)
  const pageIndex = 22 + buf.readUInt32BE(18)
  const pages = pageIndex + pageCount * 32
  if (!pageSize || pages + pageCount * pageSize > buf.length) throw new Error('Invalid CASC encoding pages')

  return key => {
    let low = 0
    let high = pageCount
    while (low < high) {
      const mid = Math.floor((low + high) / 2)
      const pos = pageIndex + mid * 32
      if (buf.compare(key, 0, 16, pos, pos + 16) <= 0) low = mid + 1
      else high = mid
    }
    if (low === 0) return undefined
    const start = pages + (low - 1) * pageSize
    const end = start + pageSize
    for (let pos = start; pos < end;) {
      const count = buf.readUInt8(pos)
      if (count === 0) break
      const ckey = pos + 6
      const ekeys = ckey + 16
      const next = ekeys + count * 16
      if (next > end) throw new Error('Truncated CASC encoding entry')
      const order = buf.compare(key, 0, 16, ckey, ekeys)
      if (order > 0) break
      if (order === 0) {
        for (let at = ekeys; at < next; at += 16) {
          const entry = index.get(buf.toString('hex', at, at + 9))
          if (entry) return entry
        }
        return undefined
      }
      pos = next
    }
    return undefined
  }
}

const localeBits = new Map([
  ['enUS', 1], ['koKR', 2], ['frFR', 4], ['deDE', 5], ['zhCN', 6],
  ['esES', 7], ['zhTW', 8], ['enGB', 9], ['enCN', 10], ['enTW', 11],
  ['esMX', 12], ['ruRU', 13], ['ptBR', 14], ['itIT', 15], ['ptPT', 16],
])

function parseRoot(buf: Buffer, locale: number, lookup: (key: Buffer) => ArchiveEntry | undefined): Map<number, Buffer> {
  const magic = buf.toString('ascii', 0, 4)
  if (magic !== 'TSFM' && magic !== 'MFST') throw new Error('Invalid CASC root magic')
  const sizeOrTotal = buf.readUInt32LE(4)
  const versionOrNamed = buf.readUInt32LE(8)
  const extended = sizeOrTotal >= 20 && sizeOrTotal <= buf.length &&
    (versionOrNamed === 1 || versionOrNamed === 2) &&
    buf.readUInt32LE(16) <= buf.readUInt32LE(12) &&
    buf.readUInt32LE(12) <= (buf.length - sizeOrTotal) / 20
  const splitFlags = extended && versionOrNamed === 2
  const total = extended ? buf.readUInt32LE(12) : sizeOrTotal
  const root = new Map<number, Buffer>()
  const ranks = new Map<number, number>()
  let records = 0
  for (let pos = extended ? sizeOrTotal : 12; pos < buf.length;) {
    const count = buf.readUInt32LE(pos)
    const localeFlags = buf.readUInt32LE(pos + (splitFlags ? 4 : 8))
    const contentFlags = splitFlags
      ? buf.readUInt32LE(pos + 8) | buf.readUInt32LE(pos + 12) | (buf.readUInt8(pos + 16) << 17)
      : buf.readUInt32LE(pos + 4)
    const ids = pos + (splitFlags ? 17 : 12)
    const ckeys = ids + count * 4
    pos = ckeys + count * ((contentFlags & 0x10000000) ? 16 : 24)
    records += count
    if (pos > buf.length || records > total) throw new Error('Invalid CASC root block size')

    const matchesLocale = localeFlags === 0 || localeFlags === 0xffffffff || (localeFlags & locale) !== 0
    const standardContent = (contentFlags & 0x80000180) === 0
    const rank = (matchesLocale ? 2 : 0) + (standardContent ? 1 : 0)
    let fdid = 0
    for (let i = 0; i < count; i++) {
      fdid += buf.readUInt32LE(ids + i * 4)
      if (fdid > 0xffffffff) throw new Error('CASC root FileDataID overflow')
      const ckey = buf.subarray(ckeys + i * 16, ckeys + (i + 1) * 16)
      const local = lookup(ckey) ? 4 : 0
      const score = local + rank
      if (score > (ranks.get(fdid) ?? -1)) {
        root.set(fdid, ckey)
        ranks.set(fdid, score)
      }
      fdid++
    }
  }
  if (records !== total) throw new Error('Incorrect CASC root file count')
  return root
}

export function openCasc(wowDir: string, opts?: { product?: string; locale?: string }): CascReader {
  const [header, ...lines] = readFileSync(join(wowDir, '.build.info'), 'utf8').trim().split(/\r?\n/)
  const columns = header!.split('|').map(column => column.split('!')[0]!.trim())
  const rows = lines.filter(line => line.trim() && !line.startsWith('#'))
    .map(line => line.split('|').map(value => value.trim()))
  const productColumn = columns.indexOf('Product')
  const row = rows.find(row => row[productColumn] === (opts?.product ?? 'wowf'))
    ?? rows.find(row => row[columns.indexOf('Active')] === '1')
  const product = row?.[productColumn]
  const buildKey = row?.[columns.indexOf('Build Key')]?.toLowerCase()
  const version = row?.[columns.indexOf('Version')]
  if (!product || !version || !buildKey || !hashPattern.test(buildKey)) {
    throw new Error('No usable CASC build in .build.info')
  }
  const locale = opts?.locale ?? 'enUS'
  const localeBit = localeBits.get(locale)
  if (localeBit === undefined && locale !== 'All') throw new Error(`Unknown CASC locale ${locale}`)

  const dataDir = join(wowDir, 'Data')
  const config = readFileSync(join(dataDir, 'config', buildKey.slice(0, 2), buildKey.slice(2, 4), buildKey), 'utf8')
  const rootKey = /^\s*root\s*=[ \t]*(\S+)/m.exec(config)?.[1]
  const encoding = /^\s*encoding\s*=[ \t]*(\S+)[ \t]+(\S+)/m.exec(config)
  if (!rootKey || !hashPattern.test(rootKey) || !encoding ||
      !hashPattern.test(encoding[1]!) || !hashPattern.test(encoding[2]!)) {
    throw new Error('Invalid root or encoding key in CASC build config')
  }

  const archiveDir = join(dataDir, 'data')
  const index = loadIndex(archiveDir)
  const keys = new Map<bigint, Buffer>()
  const archives = new Map<number, number>()
  const stats = { failed: new Map<number, string>(), absent: new Set<number>() }
  let closed = false

  function close() {
    closed = true
    for (const fd of archives.values()) closeSync(fd)
    archives.clear()
  }

  function readEntry({ archive, offset, size }: ArchiveEntry, skipEncrypted = false): Buffer {
    if (size < 39) throw new Error('Invalid CASC archive entry size')
    let fd = archives.get(archive)
    if (fd === undefined) {
      fd = openSync(join(archiveDir, `data.${String(archive).padStart(3, '0')}`), 'r')
      archives.set(archive, fd)
    }
    const raw = Buffer.allocUnsafe(size - 30)
    for (let pos = 0; pos < raw.length;) {
      const length = readSync(fd, raw, pos, raw.length - pos, offset + 30 + pos)
      if (length === 0) throw new Error(`Truncated CASC archive entry in data archive ${archive}`)
      pos += length
    }
    return decodeBlte(raw, keys, 0, skipEncrypted)
  }

  // Load any server-sent TACT keys from local WoW hotfix cache (DBCache.bin XFTH records)
  function loadHotfixKeys(): void {
    const TACT_KEY = 0xdf2f53cf, TACT_KEY_LOOKUP = 0x5c36c077
    const keyById = new Map<number, Buffer>(), nameById = new Map<number, bigint>()
    for (const flavor of ['_forever_', '_classic_era_', '_classic_', '_retail_']) {
      const adb = join(wowDir, flavor, 'Cache', 'ADB', locale)
      if (!existsSync(adb)) continue
      for (const f of ['DBCache.bin']) {
        const p = join(adb, f)
        if (!existsSync(p)) continue
        try {
          const b = readFileSync(p)
          if (b.length < 44 || b.toString('ascii', 0, 4) !== 'XFTH') continue
          let at = 44
          while (at + 24 <= b.length && b.toString('ascii', at, at + 4) === 'XFTH') {
            const tableHash = b.readUInt32LE(at + 12) >>> 0
            const recordId = b.readUInt32LE(at + 16)
            const dataSize = b.readUInt32LE(at + 20)
            const status = b[at + 24]!
            const dataStart = at + 28
            at = dataStart + dataSize
            if (status !== 1 || at > b.length) continue
            if (tableHash === TACT_KEY && dataSize >= 16) keyById.set(recordId, Buffer.from(b.subarray(dataStart, dataStart + 16)))
            else if (tableHash === TACT_KEY_LOOKUP && dataSize >= 8) nameById.set(recordId, b.readBigUInt64LE(dataStart))
          }
        } catch {
          // ignore unreadable cache
        }
      }
    }
    for (const [id, key] of keyById) {
      const name = nameById.get(id)
      if (name !== undefined) keys.set(name, key)
    }
  }
  loadHotfixKeys()

  try {
    const encodingEntry = index.get(encoding[2]!.slice(0, 18).toLowerCase())
    if (!encodingEntry) throw new Error('CASC encoding file is missing from the local index')
    const lookup = encodingLookup(readEntry(encodingEntry), index)
    const rootEntry = lookup(Buffer.from(rootKey, 'hex'))
    if (!rootEntry) throw new Error('CASC root file is missing from local storage')
    const root = parseRoot(readEntry(rootEntry), localeBit === undefined ? -1 : 1 << localeBit, lookup)

    return {
      version, product, buildKey, count: root.size, stats, close,
      has: fdid => root.has(fdid),
      hasKey: keyName => keys.has(keyName),
      addKey(keyName, key) {
        if (key.length !== 16) throw new Error('TACT keys must be 16 bytes')
        keys.set(keyName, Buffer.from(key))
      },
      read(fdid, readOpts) {
        stats.failed.delete(fdid)
        stats.absent.delete(fdid)
        try {
          if (closed) throw new Error('CASC reader is closed')
          const ckey = root.get(fdid)
          const entry = ckey && lookup(ckey)
          if (entry) return readEntry(entry, readOpts?.skipEncrypted ?? false)
          stats.absent.add(fdid)
        } catch (error) {
          stats.failed.set(fdid, error instanceof Error ? error.message : String(error))
        }
        return null
      },
    }
  } catch (error) {
    close()
    throw error
  }
}
