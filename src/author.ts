import * as THREE from 'three'
import type { GuidePatch } from '../build/router/types'
import { C } from './route-style'

export interface AuthorHooks {
  map: number
  camera: THREE.OrthographicCamera
  pickTargets: () => THREE.Object3D[]
  maxVisibleY: () => number
  project: (u: number, h: number, v: number) => [number, number]
  redraw: () => void
}

export interface AuthorController {
  active(): boolean
  handleClick(offsetX: number, offsetY: number, width: number, height: number, altKey: boolean): boolean
  drawOverlay(ctx: CanvasRenderingContext2D): void
}

type Coordinate = [number, number, number]
type Patch = Extract<GuidePatch, { kind: 'bridge' | 'jump' }>

const disabled: AuthorController = {
  active: () => false,
  handleClick: () => false,
  drawOverlay: () => {},
}

export function createAuthorHelper(hooks: AuthorHooks): AuthorController {
  if (!(import.meta.env.DEV || new URLSearchParams(location.search).has('author'))) return disabled

  let editing = false
  let start: Coordinate | undefined
  let toastTimer: number | undefined
  const items: (Coordinate | Patch)[] = []
  const ray = new THREE.Raycaster()
  const cursor = new THREE.Vector2()

  const panel = document.createElement('details')
  panel.style.cssText = `position:fixed;right:12px;bottom:12px;z-index:20;padding:8px;border:1px solid ${C.mauve};border-radius:6px;background:${C.mantle};color:${C.text};font:12px system-ui`
  panel.innerHTML = `
    <summary style="cursor:pointer;color:${C.mauve}">Guide author</summary>
    <div style="display:grid;gap:6px;padding-top:6px">
      <button type="button" aria-pressed="false">Author mode: Off</button>
      <select aria-label="Guide item type">
        <option value="point">Point [u, v, h]</option>
        <option value="bridge">Bridge (2 clicks)</option>
        <option value="jump">Jump (2 clicks)</option>
      </select>
      <output aria-live="polite"></output>
      <div>
        <button type="button">Undo</button>
        <button type="button">Clear</button>
        <button type="button">Copy JSON</button>
      </div>
    </div>`
  const [toggle, undo, clear, copy] = Array.from(panel.querySelectorAll('button')) as HTMLButtonElement[]
  const mode = panel.querySelector('select')!
  const count = panel.querySelector('output')!
  for (const control of panel.querySelectorAll<HTMLElement>('button, select')) {
    control.style.cssText = `background:${C.crust};color:${C.text};border:1px solid ${C.sub0};border-radius:4px;padding:3px 5px;font:inherit`
  }

  const toast = document.createElement('div')
  toast.hidden = true
  toast.setAttribute('role', 'status')
  toast.style.cssText = `position:fixed;left:12px;bottom:12px;z-index:20;pointer-events:none;padding:4px 8px;border-radius:4px;background:${C.mantle};color:${C.text};font:12px system-ui`
  document.body.append(panel, toast)

  function notify(message: string): void {
    toast.textContent = message
    toast.hidden = false
    window.clearTimeout(toastTimer)
    toastTimer = window.setTimeout(() => { toast.hidden = true }, 2200)
  }

  async function copyText(value: string, message: string): Promise<void> {
    try {
      if (!navigator.clipboard) throw new Error('Clipboard unavailable')
      await navigator.clipboard?.writeText(value)
      notify(message)
    } catch {
      notify(`${message} · clipboard unavailable`)
    }
  }

  function refresh(): void {
    const points = items.filter(Array.isArray).length
    count.textContent = `${points} points · ${items.length - points} patches${start ? ' · click endpoint' : ''}`
    undo!.disabled = clear!.disabled = !items.length && !start
    copy!.disabled = !items.length
    hooks.redraw()
  }

  toggle!.onclick = () => {
    editing = !editing
    toggle!.textContent = `Author mode: ${editing ? 'On' : 'Off'}`
    toggle!.setAttribute('aria-pressed', String(editing))
    if (!editing && start) {
      start = undefined
      refresh()
    }
  }
  mode.onchange = () => {
    start = undefined
    refresh()
  }
  undo!.onclick = () => {
    if (start) start = undefined
    else items.pop()
    refresh()
  }
  clear!.onclick = () => {
    items.length = 0
    start = undefined
    refresh()
  }
  copy!.onclick = () => {
    const points: Coordinate[] = []
    const patches: Patch[] = []
    for (const item of items) {
      if (Array.isArray(item)) points.push([item[0], item[2], item[1]])
      else patches.push(item)
    }
    void copyText(JSON.stringify({ points, patches }, null, 2), `Guide JSON for data/guides/i${hooks.map}.json`)
  }
  refresh()

  return {
    active: () => editing,
    handleClick(offsetX, offsetY, width, height, altKey) {
      if (!altKey && !editing) return false
      if (width <= 0 || height <= 0) return true
      cursor.set(offsetX / width * 2 - 1, 1 - offsetY / height * 2)
      ray.setFromCamera(cursor, hooks.camera)
      const maxY = hooks.maxVisibleY()
      let point: THREE.Vector3 | undefined
      for (const hit of ray.intersectObjects(hooks.pickTargets())) {
        if (hit.point.y <= maxY && (!point || hit.point.y > point.y)) point = hit.point
      }
      if (!point) return true

      const rounded = (value: number) => Number(value.toFixed(1))
      const end: Coordinate = [rounded(point.x), rounded(point.y), rounded(point.z)]
      if (altKey) {
        void copyText(JSON.stringify([end[0], end[2], end[1]]), `u ${end[0]}, v ${end[2]}, h ${end[1]}`)
        return true
      }

      if (mode.value === 'point') items.push(end)
      else if (!start) start = end
      else {
        const name = `author-${mode.value}-${items.length + 1}`
        items.push(mode.value === 'bridge'
          ? { kind: 'bridge', name, a: start, b: end, halfWidth: 1 }
          : { kind: 'jump', name, from: start, to: end })
        start = undefined
      }
      refresh()
      return true
    },
    drawOverlay(ctx) {
      if (!items.length && !start) return
      ctx.save()
      ctx.font = 'bold 10px system-ui'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      let index = 0
      function dot(point: Coordinate, label: string, color: string): void {
        const [x, y] = hooks.project(...point)
        ctx.beginPath()
        ctx.arc(x, y, 8, 0, Math.PI * 2)
        ctx.fillStyle = color
        ctx.fill()
        ctx.fillStyle = C.crust
        ctx.fillText(label, x, y)
      }
      for (const item of items) {
        if (Array.isArray(item)) continue
        const bridge = item.kind === 'bridge'
        const [x, y] = hooks.project(...(bridge ? item.a : item.from))
        const [tx, ty] = hooks.project(...(bridge ? item.b : item.to))
        ctx.strokeStyle = bridge ? C.sapph : C.yellow
        ctx.lineWidth = bridge ? 5 : 3
        ctx.setLineDash(bridge ? [7, 5] : [])
        ctx.beginPath()
        ctx.moveTo(x, y)
        ctx.lineTo(tx, ty)
        if (!bridge) {
          const angle = Math.atan2(ty - y, tx - x)
          for (const wing of [angle - Math.PI / 6, angle + Math.PI / 6]) {
            ctx.moveTo(tx - 9 * Math.cos(wing), ty - 9 * Math.sin(wing))
            ctx.lineTo(tx, ty)
          }
        }
        ctx.stroke()
      }
      for (const item of items) if (Array.isArray(item)) dot(item, String(++index), '#a6e3a1')
      if (start) dot(start, '1', mode.value === 'bridge' ? C.sapph : C.yellow)
      ctx.restore()
    },
  }
}
