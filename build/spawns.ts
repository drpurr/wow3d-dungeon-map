// Spawns of a map from the pinned CMaNGOS classic-db dump (WoW 1.12 server data: a reference for Forever, not proof).
import { existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { readTables, type Row } from './sqldump'

export const DUMP_COMMIT = '04bc47631b680b99cdfeee88488dafb5e871c207'
export const DUMP_NAME = 'ClassicDB_1_12_1_z2815.sql.gz'
export const SOURCE = `classic-db@${DUMP_COMMIT.slice(0, 7)}`
const CACHE = resolve(import.meta.dirname, '..', '.cache', 'classic-db')

/** Twinmap's map yards (README "Coordinates"): u east and v south of the world's north-west corner, h = world z. */
export const MIDDLE = (64 / 2) * (1600 / 3)
export const toMap = (x: number, y: number): [number, number] => [MIDDLE - y, MIDDLE - x]
export const toWorld = (u: number, v: number): [number, number] => [MIDDLE - v, MIDDLE - u]

const RANKS = ['normal', 'elite', 'rare elite', 'boss', 'rare'] as const
const NOT_SELECTABLE = 0x02000000

export interface Spawn {
  guid: number
  entry: number
  name: string
  subName?: string
  minLevel: number
  maxLevel: number
  rank: (typeof RANKS)[number] | 'unknown'
  x: number
  y: number
  z: number
  u: number
  v: number
  /** 0 standing, 1 wanders within `wander` yards, 2 walks a waypoint path. */
  movement: number
  wander: number
  /** Not drawn by default: unselectable or a trigger, as the template says. */
  hidden?: boolean
  /** Only during these game events. */
  events?: number[]
  /** One of a random pool. */
  pool?: number
  /** Chosen per spawn group (entry 0 rows): the possible entries. */
  group?: { id: number; entries: number[] }
  /** Shared aggro or formation, identified by a member's GUID. */
  pack?: number
  /** Entry 0: one of these entries spawns (creature_spawn_entry). */
  choices?: number[]
  /** An entry with no template, or entry 0 with nothing to pick from. */
  unresolved?: boolean
  source: string
  verified: boolean
}

export async function dumpFile(): Promise<string> {
  const file = join(CACHE, DUMP_NAME)
  if (existsSync(file)) return file
  mkdirSync(CACHE, { recursive: true })
  const url = `https://raw.githubusercontent.com/cmangos/classic-db/${DUMP_COMMIT}/Full_DB/${DUMP_NAME}`
  console.log(`downloading ${url}`)
  execFileSync('curl', ['-sSfL', '-o', file, url], { stdio: 'inherit' })
  execFileSync('gzip', ['-t', file])
  return file
}

export interface SpawnStats { rows: number; joined: number; unresolved: number; hidden: number; groupRows: number; eventRows: number; poolRows: number }

export async function loadSpawns(map: number): Promise<{ spawns: Spawn[]; stats: SpawnStats }> {
  const guids = new Set<number>()
  const t = await readTables(await dumpFile(), {
    creature: (r) => r.map === map && (guids.add(r.guid as number), true),
    creature_template: () => true,
    spawn_group: (r) => r.Type === 0, // 1 = gameobject groups, whose guids overlap creature guids
    spawn_group_spawn: (r) => guids.has(r.Guid as number),
    spawn_group_entry: () => true,
    spawn_group_formation: () => true,
    creature_linking: (r) => guids.has(r.guid as number) && guids.has(r.master_guid as number),
    creature_spawn_entry: (r) => guids.has(r.guid as number),
    game_event_creature: (r) => guids.has(Math.abs(r.guid as number)),
    pool_creature: (r) => guids.has(r.guid as number),
  })
  const templates = new Map<number, Row>(t.creature_template!.map((r) => [r.Entry as number, r]))
  const creatureGroups = new Map(t.spawn_group!.map((r) => [r.Id as number, r]))
  const groupOf = new Map(t.spawn_group_spawn!.filter((r) => creatureGroups.has(r.Id as number)).map((r) => [r.Guid as number, r.Id as number]))
  const parents = new Map<number, number>()
  const root = (guid: number): number => {
    while (parents.has(guid)) guid = parents.get(guid)!
    return guid
  }
  const link = (a: number, b: number): void => {
    const first = root(a), second = root(b)
    if (first !== second) parents.set(Math.max(first, second), Math.min(first, second))
  }
  // The low two bits mean aggro assistance. Respawn-only and follow-only links do not define pulls.
  for (const r of t.creature_linking!) if ((r.flag as number) & 3) link(r.guid as number, r.master_guid as number)
  const formationLeaders = new Map(t.spawn_group_formation!.map((r) => [r.Id as number, undefined as number | undefined]))
  for (const [guid, id] of groupOf) {
    if (!formationLeaders.has(id)) continue
    const leader = formationLeaders.get(id)
    if (leader === undefined) formationLeaders.set(id, guid)
    else link(guid, leader)
  }
  const packRoots = new Set([...parents.keys()].map(root))
  const groupEntries = new Map<number, number[]>()
  for (const r of t.spawn_group_entry!) groupEntries.set(r.Id as number, [...(groupEntries.get(r.Id as number) ?? []), r.Entry as number])
  // entry-0 spawns pick one of these entries each time they spawn
  const choices = new Map<number, number[]>()
  for (const r of t.creature_spawn_entry!) choices.set(r.guid as number, [...(choices.get(r.guid as number) ?? []), r.entry as number])
  const events = new Map<number, number[]>()
  for (const r of t.game_event_creature!) events.set(Math.abs(r.guid as number), [...(events.get(Math.abs(r.guid as number)) ?? []), r.event as number])
  const pools = new Map(t.pool_creature!.map((r) => [r.guid as number, r.pool_entry as number]))

  const spawns = t.creature!.map((c): Spawn => {
    const guid = c.guid as number, x = c.position_x as number, y = c.position_y as number
    const groupId = groupOf.get(guid), entries = groupId === undefined ? [] : (groupEntries.get(groupId) ?? [])
    const entry = c.id as number, picks = choices.get(guid) ?? []
    const options = entry ? [entry] : picks.length ? picks : entries
    const tpls = options.map((e) => templates.get(e)).filter((x): x is Row => !!x)
    const tpl = tpls[0]
    const [u, v] = toMap(x, y)
    const s: Spawn = {
      guid,
      entry,
      name: tpls.length ? [...new Set(tpls.map((r) => r.Name as string))].join(' or ') : '?',
      minLevel: tpls.length ? Math.min(...tpls.map((r) => r.MinLevel as number)) : 0,
      maxLevel: tpls.length ? Math.max(...tpls.map((r) => r.MaxLevel as number)) : 0,
      rank: tpl ? (RANKS[tpl.Rank as number] ?? 'unknown') : 'unknown',
      x,
      y,
      z: c.position_z as number,
      u: Math.round(u * 100) / 100,
      v: Math.round(v * 100) / 100,
      movement: c.MovementType as number,
      wander: c.spawndist as number,
      source: SOURCE,
      verified: false,
    }
    if (tpl?.SubName) s.subName = tpl.SubName as string
    if (tpl && ((tpl.UnitFlags as number) & NOT_SELECTABLE || /trigger/i.test(tpl.Name as string))) s.hidden = true
    if (events.has(guid)) s.events = events.get(guid)!
    if (pools.has(guid)) s.pool = pools.get(guid)!
    if (groupId !== undefined) s.group = { id: groupId, entries }
    if (packRoots.has(root(guid))) s.pack = root(guid)
    if (picks.length) s.choices = picks
    if (!tpl || tpls.length !== options.length) s.unresolved = true
    return s
  })
  const stats: SpawnStats = {
    rows: spawns.length,
    joined: spawns.filter((s) => !s.unresolved).length,
    unresolved: spawns.filter((s) => s.unresolved).length,
    hidden: spawns.filter((s) => s.hidden).length,
    groupRows: spawns.filter((s) => s.group).length,
    eventRows: spawns.filter((s) => s.events).length,
    poolRows: spawns.filter((s) => s.pool !== undefined).length,
  }
  return { spawns, stats }
}
