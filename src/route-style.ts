import { SegFlag, type PrecomputedLine } from '../build/router/types'

export function routeSegmentStyle(line: PrecomputedLine, k: number, lower: boolean): string {
  const f = line.flags[k - 1] ?? 0
  if ((f & SegFlag.Lava) !== 0) return 'lava'
  if ((f & SegFlag.Gap) !== 0) return 'gap'
  if (line.side) return 'side'
  return lower ? 'lower' : 'main'
}

export const C = { mantle: '#181825', crust: '#11111b', text: '#cdd6f4', sub0: '#a6adc8', o2: '#9399b2', lav: '#b4befe', sapph: '#74c7ec', yellow: '#f9e2af', peach: '#fab387', red: '#f38ba8', mauve: '#cba6f7', flamingo: '#f2cdcd' }

export function drawRouteRun(
  ctx: CanvasRenderingContext2D,
  points: [number, number][],
  style: string,
  options: { alpha: number; ghost: number; bold: boolean; arrows: boolean },
): void {
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  const under = style.endsWith('-under'), hid = style.endsWith('-behind'), s = style.replace(/-(under|behind)$/, '')
  ctx.globalAlpha = options.alpha
  if (under) ctx.globalAlpha *= 0.6875
  if (s === 'ghost') {
    ctx.globalAlpha *= options.ghost
    ctx.setLineDash([])
    ctx.strokeStyle = C.mauve
    ctx.lineWidth = 2
    ctx.beginPath()
    points.forEach(([x, y], j) => (j ? ctx.lineTo(x, y) : ctx.moveTo(x, y)))
    ctx.stroke()
    return
  }
  if (hid) ctx.globalAlpha *= 0.5625
  ctx.beginPath()
  points.forEach(([x, y], j) => {
    j ? ctx.lineTo(x, y) : ctx.moveTo(x, y)
  })
  if (s === 'main' || s === 'lower') {
    ctx.setLineDash(under ? [5, 5] : hid ? [4, 5] : [])
    const bold = options.bold ? 1.5 : 0
    ctx.strokeStyle = C.crust
    ctx.lineWidth = under ? 5.5 : hid ? 5 : 7 + bold * 2
    ctx.stroke()
    ctx.strokeStyle = s === 'main' ? C.mauve : C.sapph
    ctx.lineWidth = under ? 3 : hid ? 2.5 : 3.5 + bold
  } else if (s === 'side') {
    ctx.globalAlpha *= 0.8125
    ctx.setLineDash([6, 5])
    ctx.strokeStyle = C.lav
    ctx.lineWidth = 2
  } else {
    ctx.setLineDash(s === 'lava' ? [2, 6] : [0.5, 6])
    ctx.strokeStyle = s === 'lava' ? C.peach : C.o2
    ctx.lineWidth = 2.5
  }
  ctx.stroke()
  if (options.arrows && !under && !hid && (s === 'main' || s === 'lower' || s === 'side')) arrows(ctx, points)
}

function arrows(ctx: CanvasRenderingContext2D, points: [number, number][]): void {
  ctx.setLineDash([])
  ctx.fillStyle = ctx.strokeStyle
  let next = 26
  for (let i = 1; i < points.length; i++) {
    const [x, y] = points[i - 1]!, [tx, ty] = points[i]!
    const dx = tx - x, dy = ty - y, len = Math.hypot(dx, dy)
    for (; next < len; next += 78) {
      const ux = dx / len, uy = dy / len, a = x + ux * next, b = y + uy * next
      ctx.beginPath()
      ctx.moveTo(a + ux * 7, b + uy * 7)
      ctx.lineTo(a - ux * 5 + uy * 4, b - uy * 5 - ux * 4)
      ctx.lineTo(a - ux * 5 - uy * 4, b - uy * 5 + ux * 4)
      ctx.fill()
    }
    next -= len
  }
}
