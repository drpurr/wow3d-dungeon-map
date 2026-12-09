import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { beforeAll, describe, expect, test } from 'vitest'
import { surfaces, type Surfaces } from './geometry'
import { crosses, crossings, wallIndex, walls } from './walls'
import type { Spawn } from './spawns'
import { SegFlag, type GuideFile, type PrecomputedRoute } from './router/types'
import { buildNavHandle } from './router/navmesh'
import type { Usable } from './objects'
import { matchesEncounter } from '../src/encounters'

const ROOT = resolve(import.meta.dirname, '..')
const DATA = resolve(ROOT, process.env.SOURCE_DIR ?? 'public/data'), MAP = 36
const TOL = 3
let s: Surfaces, spawns: Spawn[], route: PrecomputedRoute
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
  route = JSON.parse(readFileSync(join(DATA, `i${MAP}`, 'route.json'), 'utf8')) as PrecomputedRoute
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
  test('every v2 route point has a height and cover, and every segment has flags', () => {
    expect(route.version).toBe(2)
    for (const { lines } of Object.values(route.variants)) for (const l of lines) {
      expect(l.h).toHaveLength(l.at.length / 2)
      expect(l.cover).toHaveLength(l.h.length)
      expect(l.flags).toHaveLength(Math.max(0, l.h.length - 1))
      expect(l.h.every(Number.isFinite)).toBe(true)
    }
  })
  test('the route reaches each stop on its floor and records a valid full-route vertex', () => {
    const { lines } = route.variants.full!
    const mainVertices = lines.filter((l) => !l.side).reduce((n, l) => n + l.h.length, 0)
    for (const st of route.stops) {
      const i = st.atVertex.full ?? -1
      expect(Number.isInteger(i) && i >= 0 && i < mainVertices, st.name).toBe(true)
      expect(lines.some((l) => l.h.some((h, k) =>
        Math.abs(h - st.h) <= TOL && Math.hypot(l.at[k * 2]! - st.u, l.at[k * 2 + 1]! - st.v) <= 15,
      )), st.name).toBe(true)
    }
  })
  test('each stop height matches a surface at the stop or nearby navmesh', async () => {
    const offSurface = route.stops.filter((st) => !s.at(st.u, st.v).some((h) => Math.abs(h - st.h) <= 0.5))
    if (!offSurface.length) return
    const guide = JSON.parse(readFileSync(resolve(ROOT, 'data/guides/i36.json'), 'utf8')) as GuideFile
    const nav = await buildNavHandle(DATA, MAP, guide)
    try {
      for (const st of offSurface) {
        expect(nav.findColumn(st.u, st.v, 6).some(({ h }) => Math.abs(h - st.h) <= 0.5), st.name).toBe(true)
      }
    } finally {
      nav.destroy()
    }
  }, 60000)
  test('main and side ways stay separate', () => {
    const { lines } = route.variants.full!
    expect(lines.filter((l) => !l.side)).toHaveLength(2)
    expect(lines.filter((l) => l.side)).toHaveLength(2)
  })
})

const brdPath = join(DATA, 'i230', 'route.json')
test('Blackrock Depths keeps its stops and run endpoints', () => {
  const brd = JSON.parse(readFileSync(brdPath, 'utf8')) as PrecomputedRoute
  expect(brd.version).toBe(2)
  expect(brd.map).toBe(230)
  expect(brd.stops).toHaveLength(23)
  const { full, outbound, inbound, prison, bael } = brd.variants
  expect(Object.keys(brd.variants)).toEqual(expect.arrayContaining(['full', 'outbound', 'inbound', 'prison', 'bael']))
  expect(full!.stopOrder).toHaveLength(22)
  expect(brd.stops.map((stop) => stop.name)).toEqual(expect.arrayContaining([
    ...full!.stopOrder, 'Monument of Franclorn Forgewright',
  ]))
  expect(brd.stops.find((stop) => stop.name === 'Houndmaster Grebmar')?.h).toBeLessThan(-80)
  const brdSpawns = JSON.parse(readFileSync(join(DATA, 'i230', 'spawns.json'), 'utf8')) as Spawn[]
  expect(brdSpawns.filter((spawn) => matchesEncounter(spawn.name, 'The Seven'))).toHaveLength(7)
  expect(brdSpawns.filter((spawn) => matchesEncounter(spawn.name, 'Warder Stilgiss & Verek'))).toHaveLength(2)
  expect(brdSpawns.find((spawn) => spawn.guid === 2300459)?.pack).toBe(2300458)
  expect(brdSpawns.find((spawn) => spawn.guid === 2300448)?.pack).toBe(2300448)
  for (const [name, { lines }] of Object.entries(brd.variants)) {
    const forbidden = SegFlag.Gap | (name === 'full' ? SegFlag.None : SegFlag.Lava)
    expect(lines.flatMap((l) => l.flags).filter((flag) => (flag & forbidden) !== 0), name).toHaveLength(0)
  }

  const expectNear = ([u, v]: number[], targetU: number, targetV: number): void => {
    expect(Math.hypot(u! - targetU, v! - targetV)).toBeLessThanOrEqual(5)
  }
  expectNear(outbound!.lines.at(-1)!.at.slice(-2), 17436.3, 16074.1)
  expectNear(inbound!.lines.at(-1)!.at.slice(-2), 17306, 16542)
  expectNear(prison!.lines.at(-1)!.at.slice(-2), 17213.2, 16746.5)
  expectNear(bael!.lines[0]!.at.slice(0, 2), 17306, 16542)
  expectNear(bael!.lines.at(-1)!.at.slice(-2), 16900.6, 16373.2)

  // Pyromancer Loregrain sits on the upper ring (-43) after Ring of Law; line 1 must visit him and not drop underneath.
  const ring = brd.stops.find((stop) => stop.name === 'Ring of Law')!
  const lore = brd.stops.find((stop) => stop.name === 'Pyromancer Loregrain')!
  expect(lore.atVertex.full).toBeGreaterThan(ring.atVertex.full!)
  const upper = full!.lines[1]!
  const nearLore = upper.h.some((h, i) => Math.hypot(upper.at[i * 2]! - 17309.5, upper.at[i * 2 + 1]! - 16538.7, h - -43.1) <= 3)
  const underLore = upper.h.some((h, i) => Math.hypot(upper.at[i * 2]! - 17309.5, upper.at[i * 2 + 1]! - 16538.7) < 25 && h < -55)
  expect(nearLore).toBe(true)
  expect(underLore).toBe(false)

  // Ring of Law exit must not climb the parapet wall at (17287.3, 16491.2, -37.3)
  const parapetClip = [...full!.lines, ...outbound!.lines].some((l) =>
    l.h.some((h, i) => Math.hypot(l.at[i * 2]! - 17287.3, l.at[i * 2 + 1]! - 16491.2) < 4 && h > -37.8))
  expect(parapetClip).toBe(false)
})

const WALL_BASELINE: Record<number, number> = { 36: 0, 230: 0, 429: 0 }
const GAP_BASELINE: Record<number, number> = { 36: 0, 230: 0, 429: 0 }
const CLEARANCE_HEIGHTS = [0.7, 1.1, 1.5] as const
const MAX_STEP_DH = 2.0
const MAX_SLOPE_DEG = 55

describe('wall crossings, terrain clipping, gaps and breaks stay at or under the baseline', () => {
  test.each([36, 230, 429])('map %i', (map) => {
    const file = join(DATA, `i${map}`, 'route.json')
    const r = JSON.parse(readFileSync(file, 'utf8')) as PrecomputedRoute
    const lines = Object.values(r.variants).flatMap((v) => v.lines)
    const gaps = lines.flatMap((l) => l.flags).filter((flag) => (flag & SegFlag.Gap) !== 0).length
    expect(r.stats.gaps).toBe(gaps)
    expect(gaps).toBeLessThanOrEqual(GAP_BASELINE[map]!)
    expect(r.stats.breaks).toBeLessThanOrEqual(GAP_BASELINE[map]!)

    const tris = walls(DATA, map)
    expect(crossings(lines, tris).filter((c) => !c.gap).length).toBeLessThanOrEqual(WALL_BASELINE[map]!)

    // Multi-height ray check (waist 0.7 yd, torso 1.1 yd, chest 1.5 yd) + max vertical step & slope check
    const idx = wallIndex(tris)
    const surf = surfaces(DATA, map)
    const waistHits: string[] = []
    const steepHits: string[] = []
    const unsupported: string[] = []
    for (const l of lines) {
      for (let k = 1; k < l.h.length; k++) {
        const flag = l.flags[k - 1] ?? 0
        if ((flag & SegFlag.Gap) !== 0) continue
        const u0 = l.at[(k - 1) * 2]!, v0 = l.at[(k - 1) * 2 + 1]!, h0 = l.h[k - 1]!
        const u1 = l.at[k * 2]!, v1 = l.at[k * 2 + 1]!, h1 = l.h[k]!
        const d2 = Math.hypot(u1 - u0, v1 - v0), dh = Math.abs(h1 - h0)
        const deg = Math.atan2(dh, Math.max(0.01, d2)) * 180 / Math.PI
        if (dh > MAX_STEP_DH || (dh > 0.5 && deg > MAX_SLOPE_DEG)) {
          steepHits.push(`${l.id}[${k}] (${u1},${v1},${h1}) dh=${dh.toFixed(1)} deg=${deg.toFixed(1)}`)
        }
        const near = idx.around(u0, v0, u1, v1)
        for (const off of CLEARANCE_HEIGHTS) {
          if (crosses([u0, h0 + off, v0], [u1, h1 + off, v1], near)) {
            waistHits.push(`${l.id}[${k}] @+${off}yd (${u1},${v1},${h1})`)
          }
        }
        if ((flag & SegFlag.Bridge) === 0) {
          const mu = (u0 + u1) / 2, mv = (v0 + v1) / 2, mh = (h0 + h1) / 2
          const onFloor = surf.at(mu, mv).some((z) => Math.abs(z - mh) <= 2.5)
          if (!onFloor) unsupported.push(`${l.id}[${k}] mid (${mu.toFixed(1)},${mv.toFixed(1)},${mh.toFixed(1)})`)
        }
      }
    }
    expect(waistHits, `multi-height wall hits on map ${map}`).toEqual([])
    expect(steepHits, `unwalkable slope/step jumps on map ${map}`).toEqual([])
    expect(unsupported.length, `unsupported midpoints on map ${map}: ${unsupported.slice(0, 5).join(', ')}`).toBeLessThanOrEqual(Math.ceil(lines.reduce((n, l) => n + l.h.length, 0) * 0.01))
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
