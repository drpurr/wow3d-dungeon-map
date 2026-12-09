import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { drawRouteRun, routeSegmentStyle } from '../src/route-style'
import { SegFlag, type PrecomputedRoute } from './router/types'

const spec = readFileSync('DESIGN.md', 'utf8')

function lineSpec(label: string) {
  const row = spec.split('\n').find((line) => line.startsWith(`| ${label} | `))
  assert.ok(row, `Missing DESIGN.md row for ${label}`)
  const [, , color, width, pattern] = row.split('|').map((cell) => cell.trim())
  const colors = color?.match(/#[0-9a-f]{6}/gi)
  assert.ok(colors?.length, `Missing color for ${label}`)
  const widths = width!.split(' over ').map(Number)
  const dash = pattern === 'Solid' ? [] : JSON.parse(pattern!.replaceAll('`', '')) as number[]
  return colors.map((color, i) => ({ color, width: widths[i]!, dash })).reverse()
}

const cases = [
  ['main', 'Main route', 1],
  ['lower', 'BRD lower route', 1],
  ['side', 'Side route', 0.8125],
  ['gap', 'Gap or break', 1],
  ['lava', 'Lava', 1],
  ['ghost', 'Faded floor or area', 0.35],
  ['main-under', 'Main route', 0.6875, [5, 5]],
  ['lower-under', 'BRD lower route', 0.6875, [5, 5]],
  ['main-behind', 'Main route', 0.5625, [4, 5]],
  ['lower-behind', 'BRD lower route', 0.5625, [4, 5]],
  ['side-behind', 'Side route', 0.5625 * 0.8125],
] as const

type Point = [number, number]

function check(points: Point[], style: string, expected: ReturnType<typeof lineSpec>, alpha: number, bold: boolean, label: string) {
  const strokes: unknown[] = []
  let path: Point[] = []
  const canvas = {
    strokeStyle: '', lineWidth: 0, globalAlpha: 1, lineCap: '', lineJoin: '', dash: [] as number[],
    setLineDash(dash: number[]) { this.dash = dash },
    beginPath() { path = [] },
    moveTo(x: number, y: number) { path.push([x, y]) },
    lineTo(x: number, y: number) { path.push([x, y]) },
    stroke() {
      strokes.push({
        color: this.strokeStyle, width: this.lineWidth, dash: this.dash,
        alpha: this.globalAlpha, cap: this.lineCap, join: this.lineJoin, path,
      })
    },
  }
  drawRouteRun(canvas as unknown as CanvasRenderingContext2D, points, style, { alpha: 0.25, ghost: 0.35, bold, arrows: false })
  assert.deepEqual(strokes, expected.map((stroke) => ({
    ...stroke, alpha: alpha * 0.25, cap: 'round', join: 'round', path: points,
  })), label)
}

const data = 'dist/data'
const maps = existsSync(data) ? readdirSync(data).filter((name) => /^i\d+$/.test(name)) : []
let samples = 0
for (const map of maps) {
  const route = JSON.parse(readFileSync(`${data}/${map}/route.json`, 'utf8')) as PrecomputedRoute
  const lines = Object.values(route.variants).flatMap((v) => v.lines)
  const segments = lines.flatMap((line, index) => line.h.slice(1).map((_, k) => ({ line, index, k })))
  assert.ok(segments.length, `${map} has no route segments`)
  const count = Math.ceil(segments.length * 0.1)
  for (let i = 0; i < count; i++) {
    const { line, index, k } = segments.splice(Math.floor(Math.random() * segments.length), 1)[0]!
    const points: Point[] = [[line.at[k * 2]!, line.at[k * 2 + 1]!], [line.at[k * 2 + 2]!, line.at[k * 2 + 3]!]]
    const lower = map === 'i230' && (line.h[k]! + line.h[k + 1]!) / 2 < -47
    const style = routeSegmentStyle(line, k + 1, lower)
    const f = line.flags[k] ?? 0
    const expectedStyle = (f & SegFlag.Lava) !== 0 ? 'lava'
      : (f & SegFlag.Gap) !== 0 ? 'gap'
      : line.side ? 'side' : lower ? 'lower' : 'main'
    assert.equal(style, expectedStyle, `${map} line ${index}, segment ${k + 1} classification`)
    const [, label, alpha] = cases.find(([name]) => name === expectedStyle)!
    check(points, style, lineSpec(label), alpha, false, `${map} line ${index}, segment ${k + 1} (${style})`)
    samples++
  }
}

// Verify zero routing/navmesh/WASM code ships into the browser bundle
const assetsDir = 'dist/assets'
if (existsSync(assetsDir)) {
  for (const file of readdirSync(assetsDir)) {
    if (!file.endsWith('.js')) continue
    const bundle = readFileSync(`${assetsDir}/${file}`, 'utf8')
    assert.ok(!/recast-navigation|generateTiledNavMesh|findGuidedCorridor|NavMeshQuery/i.test(bundle), `Unexpected routing code found in browser bundle ${file}`)
  }
}

// Exercise rare styles even when the exported routes have no matching segments.
for (const [style, label, alpha, dash] of cases) {
  const under = style.endsWith('-under'), hid = style.endsWith('-behind')
  const base = lineSpec(label)
  const expected = base.map((stroke, i) => ({
    ...stroke,
    width: (under || hid) && base.length === 2 ? (under ? (i === 0 ? 5.5 : 3) : (i === 0 ? 5 : 2.5)) : stroke.width,
    dash: dash ? [...dash] : stroke.dash,
  }))
  check([[0, 0], [12, 6]], style, expected, alpha, false, style)
  if (expected.length === 2 && !under && !hid) {
    check([[0, 0], [12, 6]], style, expected.map((stroke, i) => ({ ...stroke, width: i === 0 ? 10 : 5 })), alpha, true, `${style} with floor or area selected`)
  }
}

console.log(`Route style check passed (${samples} random exported segments across ${maps.length} maps, plus fixed style cases).`)
