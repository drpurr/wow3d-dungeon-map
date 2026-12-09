// Guide files: the drawn routes from Forever Dungeon Routes (MIT, Checkov23), one per map in data/guides/i<map>.json.
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { GuideFile } from './types'

const DIR = resolve(import.meta.dirname, '..', '..', 'data', 'guides')

export function loadGuide(map: number): GuideFile {
  const g = JSON.parse(readFileSync(join(DIR, `i${map}.json`), 'utf8')) as GuideFile
  if (g.version !== 1 || g.map !== map || !g.guides?.length) throw new Error(`data/guides/i${map}.json: not a version 1 guide for map ${map}`)
  return g
}

export function listGuideMaps(): number[] {
  return readdirSync(DIR).flatMap((f) => /^i(\d+)\.json$/.exec(f)?.[1] ?? []).map(Number).sort((a, b) => a - b)
}
