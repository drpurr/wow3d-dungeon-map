// The recommended route of a dungeon, from Twinmap's shared/dungeon-routes.ts (itself from Forever Dungeon Routes, MIT),
// with a height for every point taken from the walkable surfaces (floors.ts). Main line and side ways stay separate;
// stops stay separate from spawns.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { twinmap } from './twinmap'
import type { Surfaces } from './floors'
import { repath } from './repath'
import { wallIndex, walls, type WallIndex } from './walls'

export interface Route {
  key: string
  map: number
  rough?: boolean
  lines: { side?: boolean; level: number; at: number[] }[]
  stops: ['boss' | 'rare' | 'optional', string, number, number, number][]
}

export interface HeightedRoute {
  key: string
  map: number
  rough?: boolean
  source: string
  /** h: one height per point of at; gaps: points with no surface within the climb limit (kept at the last height). */
  lines: RouteLine[]
  /** h: the surface at the stop; pin: Twinmap's height for the encounter (its spawn's floor), which picks the deck. */
  stops: RouteStop[]
  keyRun?: { lines: [RouteLine, RouteLine]; stops: RouteStop[]; prison: RouteLine; bael?: RouteLine }
  /** Highest walked height: everything above it is cave shell or surface (the viewer's shell line). */
  top: number
}
/** wing: the Twinmap route a line or stop comes from, on maps with several (Dire Maul); level: Twinmap's floor level. */
export interface RouteLine { side: boolean; at: number[]; h: number[]; gaps: number[]; lava?: number[]; breaks?: number[]; wing?: string; level?: number }
export interface RouteStop { role: 'boss' | 'rare' | 'optional' | 'objective'; name: string; u: number; v: number; h: number; pin?: number; from: 'surface' | 'route'; wing?: string }

/** Yards walked between two height samples. */
const SAMPLE = 2
/** Most a path climbs between samples: a step, plus one yard per yard (45 degrees, the steepest stairs). */
const CLIMB_STEP = 1.5
const CLIMB_PER_YARD = 1
/** Yards from a stop within which the nearest route point is pinned to the stop's floor. */
const ANCHOR = 5

const { DUNGEON_ROUTES } = await twinmap<{ DUNGEON_ROUTES: Route[] }>('shared/dungeon-routes')
const { PIN_HEIGHTS } = await twinmap<{ PIN_HEIGHTS: Record<number, Record<string, number>> }>('shared/pin-heights')

/** Every Twinmap route of a map: one per wing on Dire Maul, one elsewhere. */
export function routesOf(map: number): Route[] {
  const found = DUNGEON_ROUTES.filter((r) => r.map === map)
  if (!found.length) throw new Error(`map ${map} has no route in Twinmap`)
  // BRD's and Deadmines' hand fixes and key run cut a single route by point number
  if ((map === 230 || map === 36) && found.length !== 1) throw new Error(`map ${map} has ${found.length} routes in Twinmap, expected 1`)
  return found
}

/** The surface nearest to `from` within the climb limit for `dist` yards walked, or null. */
export function pick(candidates: number[], from: number, dist: number): number | null {
  const limit = CLIMB_STEP + CLIMB_PER_YARD * dist
  let best: number | null = null
  for (const c of candidates) if (Math.abs(c - from) <= limit && (best === null || Math.abs(c - from) < Math.abs(best - from))) best = c
  return best
}

/**
 * Heights along one line, walked from `start`, sampled every SAMPLE yards. A point with no surface within the climb
 * limit is a gap: its height is filled in a straight slope (by distance) between the known heights either side.
 */
export function walkLine(at: number[], start: number, s: Surfaces, end?: number, anchors: Map<number, number> = new Map()): { h: number[]; gaps: number[] } {
  const n = at.length / 2, known: (number | null)[] = [], walked: number[] = [0]
  let cur = start, carried = 0
  for (let k = 0; k < n; k++) {
    const u = at[k * 2]!, v = at[k * 2 + 1]!
    if (k === 0) {
      const got = pick(s.at(u, v), cur, SAMPLE)
      if (got === null) carried = SAMPLE
      else cur = got
    } else {
      const pu = at[k * 2 - 2]!, pv = at[k * 2 - 1]!, len = Math.hypot(u - pu, v - pv), steps = Math.max(1, Math.ceil(len / SAMPLE))
      walked.push(walked[k - 1]! + len)
      for (let i = 1; i <= steps; i++) {
        const got = pick(s.at(pu + ((u - pu) * i) / steps, pv + ((v - pv) * i) / steps), cur, len / steps + carried)
        if (got === null) carried += len / steps
        else ((cur = got), (carried = 0))
      }
    }
    const pinned = anchors.get(k)
    if (pinned !== undefined) {
      // the route is on the stop's floor at the stop; points before it that cannot reach it become gaps
      for (let j = k - 1; j >= 0; j--) {
        const kj = known[j]
        if (kj !== null && kj !== undefined && Math.abs(kj - pinned) <= CLIMB_STEP + CLIMB_PER_YARD * (walked[k]! - walked[j]!)) break
        known[j] = null
      }
      ;((cur = pinned), (carried = 0))
    }
    known.push(carried > 0 ? null : cur)
  }
  fillGaps(at, known, s)
  const gaps = known.flatMap((h, k) => (h === null ? [k] : []))
  const h = known.map((x, k) => {
    if (x !== null) return x
    let a = k - 1, b = k + 1
    while (a >= 0 && known[a] === null) a--
    while (b < n && known[b] === null) b++
    const ha = a >= 0 ? known[a]! : start, hb = b < n ? known[b]! : (end ?? ha), wa = a >= 0 ? walked[a]! : 0, wb = b < n ? walked[b]! : walked[k]!
    return wb > wa ? ha + ((hb - ha) * (walked[k]! - wa)) / (wb - wa) : ha
  })
  return { h: h.map((x) => Math.round(x * 10) / 10), gaps }
}

/** Yards either side of the drawn line a gap walk may stray, and its grid step. */
const CORRIDOR = 4, GRID = 2

/**
 * Heights for gap runs between two known points, from a walk over the floor model: a breadth-first search on a GRID
 * grid kept within CORRIDOR of the drawn line, climbing as walkLine does. Each gap point takes the height of the
 * walk's nearest step. A run the walk cannot cross stays a gap. The floor model has no walls, so a walk can join two
 * rooms through one at the same height: npm run report lists what still crosses a wall.
 */
function fillGaps(at: number[], known: (number | null)[], s: Surfaces): void {
  for (let a = 0; a < known.length; a++) {
    if (known[a] === null || known[a + 1] !== null || a + 1 >= known.length) continue
    let b = a + 1
    while (b < known.length && known[b] === null) b++
    if (b >= known.length) return
    const ha = known[a]!, hb = known[b]!
    const pts = Array.from({ length: b - a + 1 }, (_, i) => [at[(a + i) * 2]!, at[(a + i) * 2 + 1]!] as const)
    const near = (u: number, v: number): boolean => pts.some(([pu, pv], i) => {
      if (i === 0) return Math.hypot(u - pu, v - pv) <= CORRIDOR
      const [qu, qv] = pts[i - 1]!, du = pu - qu, dv = pv - qv, len = du * du + dv * dv
      const t = len ? Math.max(0, Math.min(1, ((u - qu) * du + (v - qv) * dv) / len)) : 0
      return Math.hypot(u - qu - du * t, v - qv - dv * t) <= CORRIDOR
    })
    const snap = (x: number): number => Math.round(x / GRID) * GRID
    const key = (u: number, v: number, h: number): string => `${u},${v},${Math.round(h * 2)}`
    const [su, sv] = pts[0]!, [eu, ev] = pts.at(-1)!
    const start = [snap(su), snap(sv), pick(s.at(snap(su), snap(sv)), ha, GRID)] as const
    if (start[2] === null) continue
    const parent = new Map<string, [number, number, number] | null>([[key(start[0], start[1], start[2]), null]])
    const queue: [number, number, number][] = [[start[0], start[1], start[2]]]
    let end: [number, number, number] | null = null
    for (let qi = 0; qi < queue.length && !end; qi++) {
      const [u, v, h] = queue[qi]!
      for (const [du, dv] of [[GRID, 0], [-GRID, 0], [0, GRID], [0, -GRID]] as const) {
        const nu = u + du, nv = v + dv
        if (!near(nu, nv)) continue
        for (const nh of s.at(nu, nv)) {
          if (Math.abs(nh - h) > CLIMB_STEP + CLIMB_PER_YARD * GRID || parent.has(key(nu, nv, nh))) continue
          parent.set(key(nu, nv, nh), [u, v, h])
          queue.push([nu, nv, nh])
          if (Math.hypot(nu - eu, nv - ev) <= GRID && Math.abs(nh - hb) <= CLIMB_STEP) end = [nu, nv, nh]
        }
      }
    }
    if (!end) continue
    const path: [number, number, number][] = []
    for (let p: [number, number, number] | null | undefined = end; p; p = parent.get(key(p[0], p[1], p[2]))) path.push(p)
    for (let k = a + 1; k < b; k++) {
      const u = at[k * 2]!, v = at[k * 2 + 1]!
      known[k] = path.reduce((x, y) => (Math.hypot(y[0] - u, y[1] - v) < Math.hypot(x[0] - u, x[1] - v) ? y : x))[2]
    }
  }
}

/** Segment flags use interior samples too, since the source polyline can skip over a hazard entirely. */
function checkSegments(line: RouteLine, s: Surfaces): void {
  const lava: number[] = [], breaks: number[] = []
  for (let i = 1; i < line.h.length; i++) {
    const u = line.at[i * 2 - 2]!, v = line.at[i * 2 - 1]!
    const du = line.at[i * 2]! - u, dv = line.at[i * 2 + 1]! - v
    const steps = Math.max(1, Math.ceil(Math.hypot(du, dv)))
    let missing = 0
    for (let k = 0; k <= steps; k++) {
      const t = k / steps, x = u + du * t, y = v + dv * t
      const h = line.h[i - 1]! * (1 - t) + line.h[i]! * t
      const nearby = s.at(x, y).filter((z) => Math.abs(z - h) <= 3)
      if (!nearby.length) missing++
      const floor = nearby.reduce((a, b) => Math.abs(a - h) < Math.abs(b - h) ? a : b, Infinity)
      const base = Number.isFinite(floor) ? floor : h
      if (s.lava(x, y).some((level) => level >= base - 0.3 && level <= base + 12)) {
        lava.push(i)
        break
      }
    }
    if (missing > Math.max(2, steps * 0.10)) breaks.push(i)
  }
  line.lava = lava
  line.breaks = breaks
}

const climb = (yards: number): number => CLIMB_STEP + CLIMB_PER_YARD * yards

function shadowforgeRun(r: Route, s: Surfaces, start: number, stops: RouteStop[], walls?: WallIndex): NonNullable<HeightedRoute['keyRun']> {
  const portion = (line: number, first: number, last: number): number[] => r.lines[line]!.at.slice(first * 2, (last + 1) * 2)
  const reverse = (at: number[]): number[] => Array.from({ length: at.length / 2 }, (_, i) => at.slice(at.length - 2 * i - 2, at.length - 2 * i)).flat()
  // Ring of Law west exit and ramp -> Domicile -> Shadowforge City -> Hall of Crafting.
  // The connector was traced on the exported mesh. The ring and hall reuse the pinned route.
  const domicile = [
    17344, 16480, 17344, 16460, 17348, 16456, 17348, 16352,
    17346, 16350, 17346, 16336, 17344, 16334, 17344, 16290,
    17346, 16288, 17346, 16268, 17348, 16266, 17348, 16264,
    17346, 16262, 17346, 16260, 17342, 16256, 17340, 16256,
    17338, 16254, 17336, 16254, 17334, 16252, 17332, 16252,
    17318, 16238, 17318, 16226, 17314, 16222, 17322, 16214,
    17328, 16214, 17338, 16204, 17342, 16204, 17344, 16202,
    17350, 16202, 17352, 16200, 17354, 16200, 17356, 16198,
    17358, 16198, 17384, 16172, 17388, 16172,
  ]
  const hall = [...domicile, ...reverse(portion(3, 0, 3)), ...reverse(portion(2, 0, 6))]
  const monument = { role: 'objective', name: 'Monument of Franclorn Forgewright', u: 17306, v: 16542, h: -43.1, from: 'surface' } as const
  const line = (at: number[], h: number): RouteLine => {
    const result = { side: false, at, ...walkLine(at, h, s) }
    if (walls) repath(result, s, walls, climb)
    checkSegments(result, s)
    return result
  }
  const approach = [...portion(0, 0, 7), 17046, 16482, 17048, 16480]
  const outbound = line([
    ...approach,
    ...portion(0, 48, 56), 17176, 16610, 17176, 16608, 17188, 16596, 17188, 16588, 17192, 16584,
    ...portion(0, 74, 96), 17296, 16538, 17290, 16538, 17288, 16536, 17284, 16536, 17278, 16530,
    ...portion(0, 98, 103), 17206, 16480, 17176, 16480, 17174, 16478, 17176, 16476,
    ...portion(1, 0, 15), ...hall,
  ], start)
  const shrine = [...portion(1, 15, 20), 17306, 16540, monument.u, monument.v]
  const inbound = line([...reverse(hall), ...shrine], outbound.h.at(-1)!)
  return {
    lines: [outbound, inbound],
    stops: ['Ring of Law', 'Fineous Darkvire'].map((name) => stops.find((stop) => stop.name === name)!).concat(monument),
    prison: line([...approach, ...portion(0, 48, 60), 17206, 16734, 17209, 16740, ...portion(0, 61, 61)], start),
    // Continue from the shrine after completing Dark Iron Legacy.
    bael: line([...reverse(shrine), ...hall, ...reverse(portion(0, 14, 33)), 16900.6, 16373.2], monument.h),
  }
}

/** BRD's Giant Doors (a game object, not in the export), closed by the Shadowforge Lock: a bridge over the road
 * between the -46 ledges on either side, toward Angerforge. */
const GATE = { a: [17158, 16328], b: [17189, 16355], h: -46.2, half: 5 } as const
function withGate(s: Surfaces): Surfaces {
  const [au, av] = GATE.a, du = GATE.b[0] - au, dv = GATE.b[1] - av, len2 = du * du + dv * dv
  return {
    ...s,
    at(u, v) {
      const found = s.at(u, v), t = Math.max(0, Math.min(1, ((u - au) * du + (v - av) * dv) / len2))
      if (Math.hypot(u - au - du * t, v - av - dv * t) > GATE.half || found.some((z) => Math.abs(z - GATE.h) < 1)) return found
      return [...found, GATE.h].sort((a, b) => b - a)
    },
  }
}

/** Twinmap's floor for the start of a wing: its named entrance pin, else the floor at the wing's first point nearest
 * its first boss's pin (Dire Maul has no entrance pins). */
function entranceOf(map: number, r: Route, s: Surfaces, pins: Record<string, number>): number {
  if (map === 230) return pins['Blackrock Depths']!
  const named = Object.entries(pins).find(([k]) => !r.stops.some((st) => st[1] === k) && /^The /.test(k))?.[1]
  if (named !== undefined) return named
  const first = r.stops.find(([, name]) => pins[name] !== undefined), at = s.at(r.lines[0]!.at[0]!, r.lines[0]!.at[1]!)
  if (!first || !at.length) throw new Error(`no entrance height for ${r.key}: no pinned stop or no floor at its first point`)
  const pin = pins[first[1]]!
  return at.reduce((a, b) => (Math.abs(b - pin) < Math.abs(a - pin) ? b : a))
}

export function heightRoute(map: number, s: Surfaces, walls?: WallIndex): HeightedRoute {
  if (map === 230) s = withGate(s)
  const routes = routesOf(map), pins = PIN_HEIGHTS[map] ?? {}, lines: RouteLine[] = [], stops: RouteStop[] = []
  for (const r of routes) {
    const wing = routes.length > 1 ? { wing: r.key } : {}
    const got = walkRoute(map, r, s, pins, walls)
    lines.push(...got.lines.map((l) => ({ ...l, ...wing })))
    stops.push(...got.stops.map((st) => ({ ...st, ...wing })))
  }
  const top = Math.max(...lines.flatMap((l) => l.h), ...stops.map((x) => x.h))
  const keyRun = map === 230 ? shadowforgeRun(routes[0]!, s, entranceOf(map, routes[0]!, s, pins), stops, walls) : undefined
  lines.forEach((line) => checkSegments(line, s))
  const r = routes[0]!, key = routes.length > 1 ? r.key.replace(/_[^_]*$/, '') : r.key
  return { key, map, ...(r.rough ? { rough: true } : {}), source: 'Forever Dungeon Routes via twinmap shared/dungeon-routes.ts', lines, stops, top, keyRun }
}

/** Heights for one Twinmap route (one wing). */
function walkRoute(map: number, r: Route, s: Surfaces, pins: Record<string, number>, walls?: WallIndex): { lines: RouteLine[]; stops: RouteStop[] } {
  const entrance = entranceOf(map, r, s, pins)
  // a stop is where the route stops for the encounter, not where the creature spawns (Sneed's Shredder: 23 yards
  // apart and 8 yards lower): its height is the surface at the stop, the pin only choosing between stacked decks
  const stops = r.stops.map(([role, name, u, v]): RouteStop => {
    const pin = pins[name] ?? (map === 230 ? pins[name === 'The Seven' ? "Doom'rel" : name.split(' & ')[0]!] : undefined)
    // A nearby upper deck is not a floor for the lower passage under it.
    const at = s.at(u, v).filter((h) => map !== 230 || pin === undefined || Math.abs(h - pin) <= 12)
    if (pin !== undefined && at.length) return { role, name, u, v, h: at.reduce((a, b) => (Math.abs(b - pin) < Math.abs(a - pin) ? b : a)), pin, from: 'surface' }
    return { role, name, u, v, h: NaN, ...(pin !== undefined ? { pin } : {}), from: 'route' }
  })
  const anchorsOf = (at: number[]): Map<number, number> => {
    const m = new Map<number, number>()
    for (const st of stops) {
      if (Number.isNaN(st.h)) continue
      let best = ANCHOR, k0 = -1
      for (let k = 0; k < at.length / 2; k++) {
        const d = Math.hypot(at[k * 2]! - st.u, at[k * 2 + 1]! - st.v)
        if (d < best) ((best = d), (k0 = k))
      }
      if (k0 >= 0) m.set(k0, st.h)
    }
    return m
  }
  // the main lines are one path cut in pieces (each starts where the last ended): walked as one, then cut again
  const mains = r.lines.filter((x) => !x.side)
  if (map === 230) {
    // Cross the Lyceum on its exposed floor, north of the overlapping magma wall.
    const l = mains[1]!
    mains[1] = { ...l, at: [...l.at.slice(0, 99 * 2), 17478, 15724, 17494, 15708, 17504, 15708, 17506, 15706,
      17508, 15706, 17522, 15692, 17524, 15692, 17532, 15684, 17590, 15684, ...l.at.slice(104 * 2)] }
    // From the Shadowforge Lock (point 43) to Angerforge (50) over the Giant Doors it closes, not up the cliff.
    mains[1].at = [...mains[1].at.slice(0, 44 * 2), 17124, 16488, 17146, 16470, 17194, 16410, 17204, 16386, 17190, 16362,
      17154, 16326, 17130, 16310, 17106, 16310, 17052, 16370, 17028, 16394, ...mains[1].at.slice(50 * 2)]
  }
  const all = mains.flatMap((l) => l.at), walked = walkLine(all, entrance, s, undefined, anchorsOf(all))
  const lines: RouteLine[] = []
  let first = 0
  for (const l of mains) {
    const n = l.at.length / 2
    lines.push({ side: false, at: l.at, h: walked.h.slice(first, first + n), gaps: walked.gaps.filter((k) => k >= first && k < first + n).map((k) => k - first), level: l.level })
    first += n
  }
  // A side way can continue a previously walked side way, including across an in-game map layer boundary.
  for (const l of r.lines.filter((x) => x.side)) {
    let best = Infinity, from = entrance
    const startAt = s.at(l.at[0]!, l.at[1]!)
    for (const m of lines) for (let k = 0; k < m.h.length; k++) {
      const h = m.h[k]!
      const dz = startAt.length ? Math.min(...startAt.map((z) => Math.abs(z - h))) : 0
      const d = Math.hypot(m.at[k * 2]! - l.at[0]!, m.at[k * 2 + 1]! - l.at[1]!, dz)
      if (d < best) ((best = d), (from = m.h[k]!))
    }
    const eu = l.at.at(-2)!, ev = l.at.at(-1)!
    const stop = r.stops.find(([, name, u, v]) => pins[name] !== undefined && Math.hypot(u - eu, v - ev) < 10)
    const endAt = stop ? s.at(eu, ev) : [], end = stop && endAt.length ? endAt.reduce((a, b) => (Math.abs(b - pins[stop[1]]!) < Math.abs(a - pins[stop[1]]!) ? b : a)) : undefined
    lines.push({ side: true, at: l.at, ...walkLine(l.at, from, s, end, anchorsOf(l.at)), level: l.level })
  }
  if (walls) for (const line of lines) repath(line, s, walls, climb)
  // a stop with no surface takes the route's height nearest it
  for (const st of stops.filter((x) => Number.isNaN(x.h))) {
    let best = Infinity
    for (const m of lines) for (let k = 0; k < m.h.length; k++) {
      const dz = st.pin === undefined ? 0 : m.h[k]! - st.pin
      const d = Math.hypot(m.at[k * 2]! - st.u, m.at[k * 2 + 1]! - st.v, dz)
      if (d < best) ((best = d), (st.h = m.h[k]!))
    }
  }
  return { lines, stops }
}

/** Every line of a route, key run included, sampled about every 2 yards as [u, v, h]. */
export function routePoints(r: HeightedRoute): [number, number, number][] {
  const lines = [...r.lines, ...(r.keyRun ? [...r.keyRun.lines, r.keyRun.prison, ...(r.keyRun.bael ? [r.keyRun.bael] : [])] : [])]
  const out: [number, number, number][] = []
  for (const l of lines) for (let k = 0; k < l.h.length; k++) {
    const u = l.at[k * 2]!, v = l.at[k * 2 + 1]!, h = l.h[k]!
    if (k) {
      const pu = l.at[k * 2 - 2]!, pv = l.at[k * 2 - 1]!, ph = l.h[k - 1]!, steps = Math.ceil(Math.hypot(u - pu, v - pv) / 2)
      for (let i = 1; i < steps; i++) out.push([pu + ((u - pu) * i) / steps, pv + ((v - pv) * i) / steps, ph + ((h - ph) * i) / steps])
    }
    out.push([u, v, h])
  }
  return out
}

export function writeRoute(map: number, dir: string, s: Surfaces): HeightedRoute {
  const r = heightRoute(map, s, wallIndex(walls(dir, map, {})))
  writeFileSync(join(dir, `i${map}`, 'route.json'), JSON.stringify(r))
  return r
}
