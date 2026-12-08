// Integration report on the real export (plan C3): spawn import, encounter coverage, spawns off the mesh, route gaps.
// Also writes docs/spawn-verification.md rows for what is not there yet (plan C5). Usage: README.md.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { surfaces } from './floors'
import { crossings, walls } from './walls'
import { loadSpawns, type Spawn } from './spawns'
import { loadObjects } from './objects'
import type { HeightedRoute, RouteLine } from './route'
import { matchesEncounter } from '../src/encounters'

const ROOT = resolve(import.meta.dirname, '..'), DATA = join(ROOT, 'public', 'data'), MAP = Number(process.env.MAP ?? 36)
const ON = 3, LINK = 15
if (!existsSync(join(DATA, `i${MAP}`, 'route.json'))) throw new Error('no export: run npm run extract')
const route = JSON.parse(readFileSync(join(DATA, `i${MAP}`, 'route.json'), 'utf8')) as HeightedRoute
const s = surfaces(DATA, MAP)
const { spawns, stats } = await loadSpawns(MAP)

console.log(`map ${MAP}: ${stats.rows} classic-db spawn rows, ${stats.joined} joined to a template, ${stats.unresolved} unresolved`)
console.log(`  random entry: ${spawns.filter((x) => x.choices).length}, in a pool: ${stats.poolRows}, event-only: ${stats.eventRows}, hidden: ${stats.hidden}`)
for (const x of spawns.filter((x) => x.unresolved)) console.log(`  UNRESOLVED guid ${x.guid} entry ${x.entry}`)

console.log('\nencounter coverage (route stop -> classic-db spawns by name):')
for (const st of route.stops) {
  const found = spawns.filter((x) => matchesEncounter(x.name, st.name))
  const desc = found.map((x) => `guid ${x.guid} ${Math.hypot(x.u - st.u, x.v - st.v).toFixed(0)}yd away, ${(x.z - st.h).toFixed(1)}yd ${x.z >= st.h ? 'up' : 'down'}${Math.hypot(x.u - st.u, x.v - st.v) > LINK ? ' (shown apart, linked)' : ''}`)
  console.log(`  ${st.role.padEnd(8)} ${st.name.padEnd(18)} ${found.length === 0 ? 'NO SPAWN' : found.length === 1 ? '1 spawn ' : `${found.length} spawns`}  ${desc.join('; ')}`)
}

const off = spawns.filter((x) => {
  const at = s.at(x.u, x.v)
  return !at.some((h) => Math.abs(h - x.z) <= ON)
})
console.log(`\nspawns on a mesh surface (within ${ON}yd): ${spawns.length - off.length}/${spawns.length}`)
for (const x of off) {
  const at = s.at(x.u, x.v).filter((h) => h < route.top + 12)
  console.log(`  OFF guid ${x.guid} ${x.name} z ${x.z.toFixed(1)} surfaces ${at.map((h) => h.toFixed(1)).join(' ') || 'none'}${x.movement ? ' (moves)' : ''}`)
}

const name = (l: RouteLine, i: number): string => `line ${i}${l.wing ? ` (${l.wing}, level ${l.level})` : ''}${l.side ? ' (side)' : ''}`
const wings = [...new Set(route.lines.map((l) => l.wing))].filter((w) => w)
if (wings.length) {
  console.log('\nwing start heights (no entrance pin: the floor at the first point nearest the first boss pin):')
  for (const w of wings) {
    const l = route.lines.find((x) => x.wing === w)!, st = route.stops.find((x) => x.wing === w && x.pin !== undefined)
    console.log(`  ${w}: ${l.h[0]} at ${l.at[0]!.toFixed(0)}, ${l.at[1]!.toFixed(0)}; floors there ${s.at(l.at[0]!, l.at[1]!).map((h) => h.toFixed(1)).join(' ')}; ${st?.name} pin ${st?.pin}`)
  }
}

console.log('\nroute points with no surface in climb reach (height interpolated):')
route.lines.forEach((l, i) => l.gaps.length && console.log(`  ${name(l, i)}: points ${l.gaps.join(', ')}`))

console.log('\nroute breaks (segments mostly off any floor):')
route.lines.forEach((l, i) => l.breaks?.length && console.log(`  ${name(l, i)}: points ${l.breaks.join(', ')}`))
console.log(`  total: ${route.lines.reduce((n, l) => n + (l.breaks?.length ?? 0), 0)} breaks, ${route.lines.reduce((n, l) => n + l.gaps.length, 0)} gaps`)

// a break near a door something toggles, or near the thing used: the level may change in game (BRD's Giant Doors
// close into a bridge; the old cliff break there was 75 yd from the lock)
const NEAR_DOOR = 80, doors = (await loadObjects(MAP)).flatMap((o) => [
  ...o.toggles.map((d) => ({ ...d, note: `${d.action === 'open' ? 'opened' : 'closed'} by ${o.name}${d.startOpen ? ', starts open' : ''}` })),
  { ...o, note: `used to ${[...new Set(o.toggles.map((d) => `${d.action} ${d.name}`))].join(', ')}` },
])
console.log(`\nroute breaks within ${NEAR_DOOR} yd of a door something opens or closes, or of the thing used (CLAUDE.md procedure 1):`)
route.lines.forEach((l, i) => {
  for (const k of l.breaks ?? []) {
    const near = doors.filter((d) => [k - 1, k].some((j) => j >= 0 && Math.hypot(l.at[j * 2]! - d.u, l.at[j * 2 + 1]! - d.v) <= NEAR_DOOR))
    for (const d of near) console.log(`  ${name(l, i)} point ${k}: ${d.name} (${d.note}) at ${d.u.toFixed(0)}, ${d.v.toFixed(0)}, ${d.h.toFixed(0)}`)
  }
})

const tris = walls(DATA, MAP)
console.log('\nroute segments crossing a wall at chest height (gap: height interpolated; door frames count too):')
const routes: [string, RouteLine[]][] = [['full', route.lines]]
if (route.keyRun) routes.push(['shadowforge', [...route.keyRun.lines]], ['prison', [route.keyRun.prison]], ['bael', route.keyRun.bael ? [route.keyRun.bael] : []])
for (const [name, lines] of routes) {
  const found = crossings(lines, tris)
  console.log(`  ${name}: ${found.filter((c) => !c.gap).length} solid, ${found.filter((c) => c.gap).length} in gaps`)
  for (const c of found) console.log(`    line ${c.line} point ${c.point} at ${c.u.toFixed(0)}, ${c.v.toFixed(0)}, ${c.h.toFixed(0)}${c.gap ? ' (gap)' : ''}`)
}

if (MAP !== 36) process.exit(0)

// verification table rows: every named encounter, plus the 3 biggest packs (8-yard clusters) in each area
const area = (x: { u: number; v: number }): string => (x.u < 17620 ? 'mine' : x.u < 17700 && x.v > 17200 ? 'foundry' : 'ship/cove')
const packs: Spawn[][] = []
for (const x of spawns.filter((y) => !route.stops.some((st) => matchesEncounter(y.name, st.name)))) {
  const p = packs.find((pk) => pk.some((y) => Math.hypot(y.u - x.u, y.v - x.v) < 8 && Math.abs(y.z - x.z) < 5))
  if (p) p.push(x)
  else packs.push([x])
}
const rows: string[] = []
for (const st of route.stops) for (const x of spawns.filter((y) => matchesEncounter(y.name, st.name))) rows.push(`| ${st.name} (${st.role}) | ${x.guid} | ${x.x.toFixed(1)}, ${x.y.toFixed(1)}, ${x.z.toFixed(1)} | ${area(x)} | | unverified | |`)
for (const a of ['mine', 'foundry', 'ship/cove'])
  for (const p of packs.filter((pk) => area(pk[0]!) === a).sort((p, q) => q.length - p.length).slice(0, 3)) {
    const c = p[0]!
    rows.push(`| pack of ${p.length}: ${[...new Set(p.map((x) => x.name))].join(', ')} | ${p.map((x) => x.guid).join(' ')} | ${c.x.toFixed(1)}, ${c.y.toFixed(1)}, ${c.z.toFixed(1)} | ${a} | | unverified | |`)
  }
const apart = route.stops.flatMap((st) =>
  spawns
    .filter((x) => matchesEncounter(x.name, st.name) && (Math.hypot(x.u - st.u, x.v - st.v) > LINK || Math.abs(x.z - st.h) > ON))
    .map((x) => `- ${st.name}: route stop and classic-db spawn ${Math.hypot(x.u - st.u, x.v - st.v).toFixed(0)} yd apart, spawn ${(x.z - st.h).toFixed(1)} yd ${x.z >= st.h ? 'higher' : 'lower'}; shown apart, linked.`),
)
const gapLines = route.lines.flatMap((l, i) => (l.gaps.length ? [`- Route line ${i}${l.side ? ' (side way)' : ''}: points ${l.gaps.join(', ')} have no walkable surface within climb reach; height interpolated, drawn as a gap.`] : []))
const doc = join(ROOT, 'docs', 'spawn-verification.md')
if (!existsSync(doc)) {
  writeFileSync(
    doc,
    `# Deadmines spawn verification (classic-db vs Forever)

Spawn data is CMaNGOS classic-db (WoW 1.12, commit 04bc476). Nothing here is confirmed for Forever until a row has a
Forever observation. Fill in "Forever observed" (x, y, z or "same spot", "missing", "different mob") and "Date", then
set "Result" to match / mismatch. The viewer labels every spawn "Classic reference spawn" until its guid is marked
verified in public/data/i36/spawns.json.

How positions are observed in game is not settled yet (Twinmap's live position, or UnitPosition, which is unverified
inside instances).

| Encounter / pack | classic-db guid(s) | classic-db x, y, z | Area | Forever observed | Result | Date |
|---|---|---|---|---|---|---|
${rows.join('\n')}

## Forever mismatches

None recorded yet: no Forever observations so far.

## Known route vs classic-db differences (from npm run report)

${[...apart, ...gapLines].join('\n') || 'None.'}
`,
  )
  console.log(`\nwrote ${doc} (${rows.length} rows)`)
} else console.log(`\n${doc} exists, left as is (${rows.length} rows would be listed)`)
