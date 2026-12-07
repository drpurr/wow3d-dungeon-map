// Milestone gate checks on the real export (npm run extract first). The landmarks are classic-db spawns: independent
// of Twinmap, so they test the world -> map transform and the axes, not Twinmap against itself.
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { beforeAll, describe, expect, test } from 'vitest'
import { surfaces, type Surfaces } from './floors'
import { crossings, walls } from './walls'
import type { Spawn } from './spawns'
import type { HeightedRoute } from './route'
import type { Usable } from './objects'
import { matchesEncounter } from '../src/encounters'

const DATA = resolve(import.meta.dirname, '..', 'public', 'data'), MAP = 36
const TOL = 3
let s: Surfaces, spawns: Spawn[], route: HeightedRoute
const one = (name: string): Spawn => {
  const found = spawns.filter((x) => x.name === name)
  expect(found, name).toHaveLength(1)
  return found[0]!
}
const nearest = (list: number[], z: number): number => list.reduce((a, b) => (Math.abs(b - z) < Math.abs(a - z) ? b : a))

beforeAll(() => {
  if (!existsSync(join(DATA, `i${MAP}`, 'spawns.json'))) throw new Error('no export: run npm run extract')
  s = surfaces(DATA, MAP)
  spawns = JSON.parse(readFileSync(join(DATA, `i${MAP}`, 'spawns.json'), 'utf8')) as Spawn[]
  route = JSON.parse(readFileSync(join(DATA, `i${MAP}`, 'route.json'), 'utf8')) as HeightedRoute
})

describe('B4 landmarks: spawn z lies on a mesh surface', () => {
  const names = ["Rhahk'Zor", 'Miner Johnson', "Sneed's Shredder", 'Gilnid', 'Mr. Smite', 'Captain Greenskin', 'Cookie', 'Edwin VanCleef']
  test.each(names)('%s', (name) => {
    const sp = one(name), at = s.at(sp.u, sp.v)
    expect(Math.abs(nearest(at, sp.z) - sp.z)).toBeLessThanOrEqual(TOL)
  })
  test('landmarks are widely spaced (mine to ship)', () => {
    const pts = names.map(one)
    const far = Math.max(...pts.flatMap((a) => pts.map((b) => Math.hypot(a.u - b.u, a.v - b.v))))
    expect(far).toBeGreaterThan(250)
  })
  test('a swapped transform would fail: x/y exchanged lands off the mesh', () => {
    const sp = one('Edwin VanCleef'), at = s.at(17066.6667 - sp.x, 17066.6667 - sp.y)
    expect(at.length === 0 || Math.abs(nearest(at, sp.z) - sp.z) > TOL).toBe(true)
  })
})

describe('B5 stacked surfaces resolve to the right deck', () => {
  test('VanCleef stands under two higher decks and resolves to his own', () => {
    const sp = one('Edwin VanCleef'), at = s.at(sp.u, sp.v)
    expect(at.filter((h) => h > sp.z + TOL).length).toBeGreaterThanOrEqual(2)
    expect(at.filter((h) => Math.abs(h - sp.z) <= TOL)).toHaveLength(1)
  })
  test.each([['Cookie', 'Edwin VanCleef'], ['Mr. Smite', 'Captain Greenskin']])('%s and %s are on different decks', (a, b) => {
    const A = one(a), B = one(b)
    const ha = nearest(s.at(A.u, A.v), A.z), hb = nearest(s.at(B.u, B.v), B.z)
    expect(Math.abs(ha - hb)).toBeGreaterThan(15)
    expect(Math.abs(ha - A.z)).toBeLessThanOrEqual(TOL)
    expect(Math.abs(hb - B.z)).toBeLessThanOrEqual(TOL)
  })
})

describe('B3 route heights', () => {
  test('every point has a height', () => {
    for (const l of route.lines) {
      expect(l.h).toHaveLength(l.at.length / 2)
      for (const h of l.h) expect(Number.isFinite(h)).toBe(true)
    }
  })
  test('the route reaches each stop on its floor', () => {
    // some point within 15 yards at the stop's height: the route passes above or below some stops too (Gilnid)
    for (const st of route.stops) {
      const near = route.lines.flatMap((l) => l.h.filter((h, k) => Math.hypot(l.at[k * 2]! - st.u, l.at[k * 2 + 1]! - st.v) < 15 && Math.abs(h - st.h) <= TOL))
      expect(near.length, st.name).toBeGreaterThan(0)
    }
  })
  test('each stop height is a surface at the stop', () => {
    for (const st of route.stops) expect(Math.abs(nearest(s.at(st.u, st.v), st.h) - st.h), st.name).toBeLessThanOrEqual(0.1)
  })
  test('main and side ways stay separate', () => {
    expect(route.lines.filter((l) => !l.side)).toHaveLength(2)
    expect(route.lines.filter((l) => l.side)).toHaveLength(2)
  })
})

const brdPath = join(DATA, 'i230', 'route.json')
test.skipIf(process.env.MAP !== '230' && !existsSync(brdPath))('Blackrock Depths keeps its entrance, lower passage and side path on the right floors', () => {
  const brd = JSON.parse(readFileSync(brdPath, 'utf8')) as HeightedRoute
  expect(brd.map).toBe(230)
  expect(brd.stops).toHaveLength(22)
  const main = brd.lines.filter((line) => !line.side)
  const side = brd.lines.filter((line) => line.side)
  expect(main).toHaveLength(2)
  expect(side).toHaveLength(2)
  expect(main[0]!.gaps).not.toContain(0)
  expect(side[1]!.gaps).not.toContain(0)
  expect(Math.abs(side[0]!.h.at(-1)! - side[1]!.h[0]!)).toBeLessThan(TOL)
  expect(brd.stops.find((stop) => stop.name === 'Houndmaster Grebmar')?.h).toBeLessThan(-80)
  const brdSpawns = JSON.parse(readFileSync(join(DATA, 'i230', 'spawns.json'), 'utf8')) as Spawn[]
  expect(brdSpawns.filter((spawn) => matchesEncounter(spawn.name, 'The Seven'))).toHaveLength(7)
  expect(brdSpawns.filter((spawn) => matchesEncounter(spawn.name, 'Warder Stilgiss & Verek'))).toHaveLength(2)
  expect(brdSpawns.find((spawn) => spawn.guid === 2300459)?.pack).toBe(2300458)
  expect(brdSpawns.find((spawn) => spawn.guid === 2300448)?.pack).toBe(2300448)
  const key = brd.keyRun!
  for (const leg of [...key.lines, key.prison, key.bael!]) {
    expect(leg.gaps).toEqual([])
    expect(leg.breaks).toEqual([])
    expect(leg.lava).toEqual([])
  }
  expect(key.lines[0].at.slice(-2)).toEqual([17436.3, 16074.1])
  expect(key.lines[1].at.slice(-2)).toEqual([17306, 16542])
  expect(key.prison.at.slice(-2)).toEqual([17213.2, 16746.5])
  expect(key.bael!.at.slice(0, 2)).toEqual(key.lines[1].at.slice(-2))
  expect(key.bael!.at.slice(-2)).toEqual([16900.6, 16373.2])
  const lyceum = main[1]!
  const detour = lyceum.at.findIndex((u, i) => i % 2 === 0 && u === 17522 && lyceum.at[i + 1] === 15692) / 2
  expect(detour).toBeGreaterThan(0)
  expect(lyceum.breaks).not.toContain(detour)
  expect(lyceum.lava).not.toContain(detour)
})

// Today's counts of solid (non-gap) route segments through a wall, per map: fixes may lower them, nothing may raise them.
const WALL_BASELINE: Record<number, number> = { 36: 4, 230: 2 }
describe('route segments through walls stay at or under the baseline', () => {
  test.each(Object.keys(WALL_BASELINE).map(Number))('map %i', (map) => {
    const file = join(DATA, `i${map}`, 'route.json')
    if (!existsSync(file)) return
    const r = JSON.parse(readFileSync(file, 'utf8')) as HeightedRoute
    const lines = [...r.lines, ...(r.keyRun ? [...r.keyRun.lines, r.keyRun.prison, ...(r.keyRun.bael ? [r.keyRun.bael] : [])] : [])]
    expect(crossings(lines, walls(DATA, map)).filter((c) => !c.gap).length).toBeLessThanOrEqual(WALL_BASELINE[map]!)
  }, 60000)
})

// Objects to use, from the classic-db door scripts (objects.ts): the ones the routes depend on must be found.
describe('objects to use', () => {
  const load = (map: number): Usable[] | null => {
    const file = join(DATA, `i${map}`, 'objects.json')
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Usable[]) : null
  }
  test('BRD: the Shadowforge Lock closes the Giant Doors', () => {
    const lock = load(230)?.find((o) => o.name === 'The Shadowforge Lock')
    if (load(230)) expect(lock?.toggles).toContainEqual(expect.objectContaining({ name: 'Giant Doors', action: 'close', startOpen: true }))
  })
  test('Deadmines: four door levers', () => {
    const list = load(36)
    if (list) expect(list.filter((o) => o.name === 'Door Lever')).toHaveLength(4)
  })
})
