// Streams a mysqldump (.sql.gz) and hands back the rows of the tables asked for, with their column names
// read from the dump's own CREATE TABLE, so a column added or moved upstream is not misread.
import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { createGunzip } from 'node:zlib'

export type Value = string | number | null
export type Row = Record<string, Value>

/** The tuples of one `INSERT INTO ... VALUES (...),(...);` line. Strings keep their text; numbers become numbers. */
export function parseValues(line: string): Value[][] {
  const at0 = line.indexOf(' VALUES ')
  if (at0 < 0) throw new Error('not an INSERT ... VALUES line')
  const rows: Value[][] = []
  let i = at0 + 8, row: Value[] | null = null
  const n = line.length
  while (i < n) {
    const c = line[i]!
    if (c === '(' && !row) {
      row = []
      i++
    } else if (c === ')' && row) {
      rows.push(row)
      row = null
      i++
    } else if (c === "'" && row) {
      let s = ''
      i++
      for (;;) {
        const d = line[i]
        if (d === undefined) throw new Error('unterminated string')
        if (d === '\\') {
          const e = line[i + 1]!
          s += e === 'n' ? '\n' : e === 'r' ? '\r' : e === 't' ? '\t' : e === '0' ? '\0' : e
          i += 2
        } else if (d === "'" && line[i + 1] === "'") {
          s += "'"
          i += 2
        } else if (d === "'") {
          i++
          break
        } else {
          s += d
          i++
        }
      }
      row.push(s)
    } else if (row && c !== ',' && c !== ' ') {
      let j = i
      while (j < n && line[j] !== ',' && line[j] !== ')') j++
      const tok = line.slice(i, j)
      if (tok === 'NULL') row.push(null)
      else {
        const v = Number(tok)
        if (Number.isNaN(v)) throw new Error(`bad token ${tok}`)
        row.push(v)
      }
      i = j
    } else i++
  }
  if (row) throw new Error('unterminated tuple')
  return rows
}

/** Rows of the wanted tables, by table. keep: filter applied while streaming (to keep memory small). */
export async function readTables(file: string, keep: Record<string, (r: Row) => boolean>): Promise<Record<string, Row[]>> {
  const out: Record<string, Row[]> = {}, columns: Record<string, string[]> = {}
  for (const t of Object.keys(keep)) out[t] = []
  let creating: string | null = null
  const lines = createInterface({ input: createReadStream(file).pipe(createGunzip()), crlfDelay: Infinity })
  for await (const line of lines) {
    if (creating) {
      const m = /^ {2}`(\w+)` /.exec(line)
      if (m) columns[creating]!.push(m[1]!)
      else if (line.startsWith(')')) creating = null
      continue
    }
    const c = /^CREATE TABLE `(\w+)` \(/.exec(line)
    if (c && c[1]! in keep) {
      creating = c[1]!
      columns[creating] = []
      continue
    }
    const ins = /^INSERT INTO `(\w+)` VALUES /.exec(line)
    if (!ins || !(ins[1]! in keep)) continue
    const t = ins[1]!, cols = columns[t]
    if (!cols) throw new Error(`INSERT into ${t} before its CREATE TABLE`)
    for (const v of parseValues(line)) {
      if (v.length !== cols.length) throw new Error(`${t}: row has ${v.length} values, table has ${cols.length} columns`)
      const r: Row = {}
      cols.forEach((name, k) => (r[name] = v[k]!))
      if (keep[t]!(r)) out[t]!.push(r)
    }
  }
  for (const t of Object.keys(keep)) if (!columns[t]) throw new Error(`table ${t} not in the dump`)
  return out
}
