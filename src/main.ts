// The route map viewer (index.html), built from the user's Claude Design mockup: the dungeon in three.js under a 2D
// layer with the route, stops, spawns and labels. Axes as src/scene.ts: three x = u, y = height, z = v.
import * as THREE from 'three'
import { DATA, loadDungeon, type Paint } from './scene'
import { matchesEncounter } from './encounters'
import type { HeightedRoute, RouteLine } from '../build/route'

const MAP = new URLSearchParams(location.search).get('map') === '230' ? 230 : 36
const C = { mantle: '#181825', crust: '#11111b', text: '#cdd6f4', sub0: '#a6adc8', o2: '#9399b2', lav: '#b4befe', sapph: '#74c7ec', yellow: '#f9e2af', peach: '#fab387', red: '#f38ba8', mauve: '#cba6f7', flamingo: '#f2cdcd' }
const ROLE: Record<string, { color: string; label: string }> = { boss: { color: C.red, label: 'Boss' }, rare: { color: C.sapph, label: 'Rare' }, optional: { color: C.peach, label: 'Optional' }, objective: { color: C.yellow, label: 'Quest objective' } }
const FONT = 'Inter, system-ui, sans-serif'
const TILT = (30 * Math.PI) / 180
const DIM = 0.15

interface Spawn { guid: number; name: string; minLevel: number; maxLevel: number; rank: string; u: number; v: number; z: number; verified: boolean; hidden?: boolean; pack?: number }

// shortcut: areas by map position (same split as build/report.ts), not real floor layers; replace when extraction has layers
const AREAS = ['all', 'mine', 'works', 'cove'] as const
type Area = (typeof AREAS)[number]
const areaOf = (u: number, v: number): Area => (u < 17620 ? 'mine' : u < 17700 && v > 17200 ? 'works' : 'cove')

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T
const wrap = $('wrap'), ui = $<HTMLCanvasElement>('ui'), tipEl = $('tip')
const dungeon = $<HTMLSelectElement>('dungeon'), status = $('status')
dungeon.value = String(MAP)
const title = dungeon.selectedOptions[0]!.text
$('dungeon-name').textContent = title
$('floor-control').hidden = MAP !== 36
document.title = `${title} - route map`
status.textContent = `Loading ${title}…`
dungeon.addEventListener('change', () => {
  const url = new URL(location.href)
  url.searchParams.set('map', dungeon.value)
  url.searchParams.delete('at')
  location.href = url.href
})
const ctx = ui.getContext('2d')!

const json = async <T>(url: string): Promise<T> => {
  const r = await fetch(url)
  if (!r.ok) throw new Error(`${url}: ${r.status}`)
  return (await r.json()) as T
}

// --- 3D scene ---
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
renderer.setClearColor(0, 0)
wrap.prepend(renderer.domElement)
const scene = new THREE.Scene()
const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -5000, 5000)

const uniforms = { lo: { value: 0 }, hi: { value: 100 }, cut: { value: 1e9 }, area: { value: 0 } }
// Game textures where the export has them, else the mockup's greys by height. Colours stay as stored (no sRGB
// conversion either way), like the overlay's.
const LIQUIDS: Record<number, [number, number]> = { 1: [0x2b5f86, 0.75], 2: [0xd2552a, 0.8], 3: [0x59c832, 0.8], 4: [0x15110e, 0.9] } // Twinmap buildings3d.ts
const DIMMED = `if (area != 0 && areaOf(w.xz) != area) c = mix(vec3(0.094,0.094,0.145), c, ${DIM.toFixed(2)});`
const AREA_OF = 'int areaOf(vec2 uv){ return uv.x < 17620.0 ? 1 : (uv.x < 17700.0 && uv.y > 17200.0 ? 2 : 3); }'
// The outer magma wall sits roughly 60 yards above the Lyceum and occludes its playable floor from above.
const LYCEUM_CUT = MAP === 230 ? 'if (w.y > -76.0 && w.x > 17460.0 && w.x < 17620.0 && w.z > 15655.0 && w.z < 15770.0) discard;' : ''
const VERTEX = `attribute float layer; varying vec3 w; varying vec3 n; varying vec3 n0; varying vec2 vUv; varying float vLayer;
  void main(){ n0 = normal; vUv = uv; vLayer = layer; vec4 p = modelMatrix * vec4(position,1.0); w = p.xyz; n = normalize(mat3(modelMatrix) * normal); gl_Position = projectionMatrix * viewMatrix * p; }`
function paint(p: Paint): THREE.Material {
  if (p.liquid) {
    const [color, opacity] = LIQUIDS[p.liquid] ?? LIQUIDS[1]!
    return new THREE.ShaderMaterial({
      uniforms: { ...uniforms, color: { value: new THREE.Color(color) }, opacity: { value: opacity } },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      vertexShader: VERTEX.replace('attribute float layer;', 'float layer = 0.0;'),
      fragmentShader: `uniform float cut, opacity; uniform vec3 color; uniform int area; varying vec3 w; ${AREA_OF}
        void main(){ if (w.y > cut) discard; ${LYCEUM_CUT} vec3 c = color; ${DIMMED} gl_FragColor = vec4(c, opacity); }`,
    })
  }
  if (p.ground) {
    // Twinmap ground3d.ts: a piece's four layers, the first times what the others leave, 8 repeats a piece
    return new THREE.ShaderMaterial({
      uniforms: { ...uniforms, pile: { value: p.ground.pile }, layers: { value: p.ground.layers }, mixes: { value: p.ground.mix } },
      side: THREE.DoubleSide,
      vertexShader: VERTEX.replace('attribute float layer;', 'float layer = 0.0;'),
      fragmentShader: `precision highp sampler2DArray;
        uniform float lo, hi, cut; uniform int area; uniform sampler2DArray pile; uniform sampler2D layers, mixes;
        varying vec3 w; varying vec3 n; varying vec2 vUv; ${AREA_OF}
        void main(){
          if (w.y > cut) discard;
          vec2 inBlock = vUv * 16.0, laid = inBlock * 8.0, dx = dFdx(laid), dy = dFdy(laid);
          vec2 piece = min(floor(inBlock), 15.0);
          vec4 ids = texelFetch(layers, ivec2(piece), 0);
          vec3 m = textureLod(mixes, (piece + clamp(inBlock - piece, 0.0078, 0.9922)) / 16.0, 0.0).rgb;
          vec4 share = vec4(1.0 - min(1.0, m.r + m.g + m.b), m) * step(0.0, ids);
          float whole = max(share.x + share.y + share.z + share.w, 1e-4);
          ids = max(ids, 0.0);
          vec3 own = (share.x * textureGrad(pile, vec3(laid, ids.x), dx, dy).rgb + share.y * textureGrad(pile, vec3(laid, ids.y), dx, dy).rgb
            + share.z * textureGrad(pile, vec3(laid, ids.z), dx, dy).rgb + share.w * textureGrad(pile, vec3(laid, ids.w), dx, dy).rgb) / whole;
          vec3 c = own * (0.45 + 0.7*abs(normalize(n).y)) * 0.9;
          float hf = clamp((w.y-lo)/(hi-lo),0.0,1.0);
          c *= 0.7 + 0.3*hf;
          ${DIMMED}
          gl_FragColor = vec4(c, 1.0); }`,
    })
  }
  const defines: Record<string, string> = {}
  if (p.open) defines.OPEN = ''
  if (p.texture) defines[p.array ? 'ARRAY' : 'TEX'] = ''
  if (p.cutout) defines.CUTOUT = ''
  return new THREE.ShaderMaterial({
    uniforms: { ...uniforms, map: { value: p.texture } },
    defines,
    side: THREE.DoubleSide,
    vertexShader: `attribute float layer; varying vec3 w; varying vec3 n; varying vec3 n0; varying vec2 vUv; varying float vLayer;
      void main(){ n0 = normal; vUv = uv; vLayer = layer; vec4 p = modelMatrix * vec4(position,1.0); w = p.xyz; n = normalize(mat3(modelMatrix) * normal); gl_Position = projectionMatrix * viewMatrix * p; }`,
    fragmentShader: `precision highp sampler2DArray;
      uniform float lo, hi, cut; uniform int area; varying vec3 w; varying vec3 n; varying vec3 n0; varying vec2 vUv; varying float vLayer;
      #ifdef ARRAY
      uniform sampler2DArray map;
      #elif defined(TEX)
      uniform sampler2D map;
      #endif
      int areaOf(vec2 uv){ return uv.x < 17620.0 ? 1 : (uv.x < 17700.0 && uv.y > 17200.0 ? 2 : 3); }
      void main(){
        if (w.y > cut) discard;
        ${LYCEUM_CUT}
        #ifdef OPEN
        if (n0.y < -0.25) discard;
        #endif
        float light = 0.45 + 0.7*abs(normalize(n).y);
        #if defined(ARRAY)
        vec4 t = texture(map, vec3(vUv, vLayer));
        #elif defined(TEX)
        vec4 t = texture(map, vUv);
        #endif
        #if defined(ARRAY) || defined(TEX)
        #ifdef CUTOUT
        if (t.a < 0.5) discard;
        #endif
        vec3 c = t.rgb * light * 0.9;
        float hf = clamp((w.y-lo)/(hi-lo),0.0,1.0);
        c *= 0.7 + 0.3*hf;
        #else
        float h = clamp((w.y-lo)/(hi-lo),0.0,1.0);
        vec3 c = mix(vec3(0.192,0.196,0.267), vec3(0.345,0.357,0.439), h) * light;
        #endif
        if (area != 0 && areaOf(w.xz) != area) c = mix(vec3(0.094,0.094,0.145), c, ${DIM.toFixed(2)});
        gl_FragColor = vec4(c,1.0); }`,
  })
}

const [d, route, allSpawns] = await Promise.all([loadDungeon(MAP, paint, { dxt: renderer.extensions.has('WEBGL_compressed_texture_s3tc') }), json<HeightedRoute>(`${DATA}/i${MAP}/route.json`), json<Spawn[]>(`${DATA}/i${MAP}/spawns.json`)]).catch((error: unknown) => {
  status.textContent = `${title} could not load. Check the local map export or select another dungeon.`
  throw error
})
scene.add(d.group)
status.remove()
const spawns = allSpawns.filter((s) => !s.hidden)
const topCut = Math.ceil(route.top + 12)
uniforms.cut.value = topCut
uniforms.lo.value = d.box.min.y
uniforms.hi.value = Math.min(d.box.max.y, uniforms.cut.value)

// what the map is about: route points and spawns, for the framing and the grid
const pts: [number, number, number][] = route.lines.flatMap((l) => l.h.map((h, i) => [l.at[i * 2]!, h, l.at[i * 2 + 1]!] as [number, number, number]))
const focus = new THREE.Box3()
for (const p of pts) focus.expandByPoint(new THREE.Vector3(...p))
for (const s of spawns) focus.expandByPoint(new THREE.Vector3(s.u, s.z, s.v))
const fSize = focus.getSize(new THREE.Vector3()), fMid = focus.getCenter(new THREE.Vector3())

const span = Math.ceil(Math.max(fSize.x, fSize.z) / 100) * 100 + 100
const grid = new THREE.GridHelper(span, span / 10, 0x45475a, 0x45475a)
;(grid.material as THREE.Material).transparent = true
;(grid.material as THREE.Material).opacity = 0.45
grid.position.set(fMid.x, d.box.min.y - 8, fMid.z)
scene.add(grid)

// --- data for the overlay ---
const describeStops = (items: HeightedRoute['stops']) => items.map((s) => {
  const own = spawns.filter((x) => matchesEncounter(x.name, s.name))
  const lo = Math.min(...own.map((x) => x.minLevel)), hi = Math.max(...own.map((x) => x.maxLevel))
  return { ...s, area: areaOf(s.u, s.v), own, lvl: own.length ? (lo === hi ? `${lo}` : `${lo}–${hi}`) : '?' }
})
const fullStops = describeStops(route.stops)
const keyStops = describeStops(route.keyRun?.stops ?? [])
const packs = new Map<number, Spawn[]>()
for (const spawn of spawns.filter((x) => !fullStops.some((s) => s.own.includes(x)))) {
  const id = spawn.pack ?? spawn.guid
  const pack = packs.get(id)
  if (pack) pack.push(spawn)
  else packs.set(id, [spawn])
}
const rankColor = (r: string): string => (r.includes('elite') ? C.yellow : C.o2)
const rankLabel = (r: string): string => (r.includes('elite') ? 'Elite' : r === 'normal' ? 'Normal' : r)

// --- camera: orbit around a target on the ground, orthographic, zoom in pixels per yard ---
const cam = { target: new THREE.Vector3(), zoom: 1, tilt: TILT, yaw: 0 }
let W = 800, H = 500, dpr = 1
const state = { showRoute: true, showTrash: true, floor: 'all' as Area }
const elevation = $<HTMLSelectElement>('elevation'), deck = -47
const routeChoice = $<HTMLSelectElement>('route-choice')
routeChoice.querySelector('option[value="bael"]')!.toggleAttribute('hidden', !route.keyRun?.bael)
$('route-controls').hidden = !route.keyRun
for (const id of ['lower-swatch', 'lower-legend']) $(id).toggleAttribute('hidden', !route.keyRun)
for (const id of ['lava-swatch', 'lava-legend']) $(id).toggleAttribute('hidden', !route.lines.some((l) => l.lava?.length))
function activeLines(): RouteLine[] {
  if (!route.keyRun || routeChoice.value === 'full') return route.lines
  if (routeChoice.value === 'prison' && route.keyRun.prison) return [route.keyRun.prison]
  if (routeChoice.value === 'bael' && route.keyRun.bael) return [route.keyRun.bael]
  return [route.keyRun.lines[routeChoice.value === 'inbound' ? 1 : 0]]
}

function resetCam(): void {
  cam.tilt = TILT
  cam.yaw = 0
  const box = routeChoice.value === 'full' ? focus : new THREE.Box3().setFromPoints(activeLines().flatMap((l) =>
    l.h.map((h, i) => new THREE.Vector3(l.at[i * 2], h, l.at[i * 2 + 1]))))
  const size = box.getSize(new THREE.Vector3())
  box.getCenter(cam.target)
  cam.zoom = Math.min(W / size.x, H / (size.z * Math.cos(TILT) + size.y * Math.sin(TILT))) * 0.9
  // ?at=u,v,zoom[,tilt degrees]: a starting view for screenshots (README)
  const at = new URLSearchParams(location.search).get('at')?.split(',').map(Number)
  if (at && at.length >= 3 && !framed) {
    cam.target.set(at[0]!, fMid.y, at[1]!)
    cam.zoom = at[2]!
    if (at[3] !== undefined) cam.tilt = (at[3] * Math.PI) / 180
  }
}
function place(): void {
  const { tilt, yaw, target, zoom } = cam
  camera.left = -W / 2 / zoom
  camera.right = W / 2 / zoom
  camera.top = H / 2 / zoom
  camera.bottom = -H / 2 / zoom
  camera.position.copy(target).add(new THREE.Vector3(Math.sin(tilt) * Math.sin(yaw), Math.cos(tilt), Math.sin(tilt) * Math.cos(yaw)).multiplyScalar(1000))
  camera.up.set(-Math.sin(yaw), 0, -Math.cos(yaw)) // north up when not turned
  camera.lookAt(target)
  camera.updateProjectionMatrix()
  camera.updateMatrixWorld()
}
const v3 = new THREE.Vector3()
function proj(u: number, h: number, v: number): [number, number] {
  v3.set(u, h, v).project(camera)
  return [((v3.x + 1) / 2) * W, ((1 - v3.y) / 2) * H]
}
/** The point on the target's height plane under a screen pixel. */
function ground(sx: number, sy: number): THREE.Vector3 {
  const ray = new THREE.Raycaster()
  ray.setFromCamera(new THREE.Vector2((sx / W) * 2 - 1, 1 - (sy / H) * 2), camera)
  return ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -cam.target.y), new THREE.Vector3()) ?? cam.target.clone()
}

// --- drawing ---
interface Hit { x: number; y: number; r: number; pri: number; id: string; tip: { title: string; color: string; line1: string; line2: string } }
let hits: Hit[] = [], hoverId: string | null = null, raf = 0
const fa = (a: Area): number => (state.floor === 'all' || state.floor === a ? 1 : DIM)
const req = (): void => void (raf ||= requestAnimationFrame(() => ((raf = 0), draw())))

function draw(): void {
  place()
  uniforms.area.value = AREAS.indexOf(state.floor)
  const cut = elevation.value === 'lower' ? deck : topCut
  const onDeck = (h: number): boolean => h <= cut && (elevation.value !== 'upper' || h >= deck)
  uniforms.cut.value = cut
  renderer.render(scene, camera)
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, W, H)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  hits = []

  if (state.showRoute) {
    // runs of one style, so dashes stay continuous
    for (const l of activeLines()) {
      const style = (k: number): string => {
        if (!onDeck((l.h[k - 1]! + l.h[k]!) / 2)) return 'hidden'
        if (l.lava?.includes(k)) return 'lava'
        if (l.breaks?.includes(k) || l.gaps.includes(k) || l.gaps.includes(k - 1)) return 'gap'
        return l.side ? 'side' : MAP === 230 && (l.h[k - 1]! + l.h[k]!) / 2 < deck ? 'lower' : 'main'
      }
      let k = 1
      while (k < l.h.length) {
        const s = style(k), run = [k - 1]
        while (k < l.h.length && style(k) === s) run.push(k++)
        if (s === 'hidden') continue
        const points = run.map((i) => proj(l.at[i * 2]!, l.h[i]! + 0.3, l.at[i * 2 + 1]!))
        ctx.beginPath()
        points.forEach(([x, y], j) => {
          j ? ctx.lineTo(x, y) : ctx.moveTo(x, y)
        })
        if (s === 'main' || s === 'lower') {
          ctx.setLineDash([])
          ctx.strokeStyle = C.crust
          ctx.lineWidth = 7
          ctx.stroke()
          ctx.strokeStyle = s === 'main' ? C.mauve : C.sapph
          ctx.lineWidth = 3.5
        } else if (s === 'side') {
          ctx.globalAlpha = 0.7
          ctx.setLineDash([6, 5])
          ctx.strokeStyle = C.lav
          ctx.lineWidth = 2
        } else {
          ctx.setLineDash(s === 'lava' ? [2, 6] : [0.5, 6])
          ctx.strokeStyle = s === 'lava' ? C.peach : C.o2
          ctx.lineWidth = 2.5
        }
        ctx.stroke()
        if (MAP === 230 && (s === 'main' || s === 'lower' || s === 'side')) arrows(points)
        ctx.globalAlpha = 1
      }
    }
    ctx.setLineDash([])
  }

  const start = route.lines[0]!
  if (start.h[0]! <= cut) {
    const [x, y] = proj(start.at[0]!, start.h[0]! + 0.6, start.at[1]!)
    ctx.beginPath()
    ctx.arc(x, y, 8, 0, Math.PI * 2)
    ctx.fillStyle = '#a6e3a1'
    ctx.fill()
    label('Entrance', x + 12, y + 4, '#a6e3a1')
  }

  if (state.showTrash) {
    const radius = Math.min(6, Math.max(3, cam.zoom * 2))
    for (const [packId, pack] of packs) {
      const visible = pack.filter((s) => onDeck(s.z))
      if (!visible.length) continue
      if (visible.length > 1) {
        const projected = visible.map((s) => proj(s.u, s.z + 0.4, s.v))
        const x = projected.reduce((sum, p) => sum + p[0], 0) / visible.length
        const y = projected.reduce((sum, p) => sum + p[1], 0) / visible.length
        const lead = visible[0]!
        const composition = new Map<string, number>()
        for (const s of visible) composition.set(s.name, (composition.get(s.name) ?? 0) + 1)
        const elite = visible.some((s) => s.rank.includes('elite'))
        const a = fa(areaOf(lead.u, lead.v)), col = elite ? C.yellow : C.o2
        ctx.globalAlpha = a * (elite ? 1 : 0.45)
        badge(x, y, visible.length, 9, col)
        if (a === 1) hits.push({ x, y, r: 13, pri: 2, id: `pack${packId}`, tip: { title: `${visible.length} mobs · linked pack`, color: col, line1: [...composition].map(([name, count]) => `${count} × ${name}`).join(' · '), line2: 'CMaNGOS Classic reference' } })
        continue
      }
      const t = visible[0]!
      const a = fa(areaOf(t.u, t.v)), col = rankColor(t.rank), id = `t${t.guid}`
      const elite = t.rank.includes('elite'), r = radius * (elite ? 1 : 0.6)
      ctx.globalAlpha = a * (elite ? 1 : 0.45)
      const [x, y] = proj(t.u, t.z + 0.4, t.v)
      if (hoverId === id) {
        ctx.beginPath()
        ctx.arc(x, y, r + 4, 0, Math.PI * 2)
        ctx.strokeStyle = col
        ctx.lineWidth = 1.5
        ctx.stroke()
      }
      ctx.beginPath()
      ctx.arc(x, y, r, 0, Math.PI * 2)
      ctx.fillStyle = col
      ctx.save()
      ctx.shadowColor = 'rgba(0,0,0,0.8)'
      ctx.shadowBlur = 4
      ctx.fill()
      ctx.restore()
      ctx.strokeStyle = C.crust
      ctx.lineWidth = 1.5
      ctx.stroke()
      const lv = t.minLevel === t.maxLevel ? `${t.minLevel}` : `${t.minLevel}–${t.maxLevel}`
      if (a === 1) hits.push({ x, y, r: radius + 3, pri: 1, id, tip: { title: t.name, color: col, line1: `Lv ${lv} · ${rankLabel(t.rank)}`, line2: `Source: Classic reference · ${t.verified ? 'Verified' : 'Unverified'}` } })
    }
    ctx.globalAlpha = 1
  }

  const objective = keyStops.find((s) => s.role === 'objective')
  const stops = objective && ['inbound', 'bael'].includes(routeChoice.value) ? [...fullStops, objective] : fullStops
  const selected = routeChoice.value === 'outbound' ? keyStops.slice(0, 2).map((s) => s.name)
    : routeChoice.value === 'inbound' ? keyStops.slice(1).map((s) => s.name)
    : routeChoice.value === 'bael' ? [objective?.name, 'Lord Incendius', "Bael'Gar"]
    : routeChoice.value === 'prison' ? ['High Interrogator Gerstahn'] : fullStops.map((s) => s.name)
  const labels: { left: number; right: number; y: number }[] = []
  for (const s of [...stops].sort((a, b) => a.h - b.h)) {
    if (!onDeck(s.h)) continue
    const number = selected.indexOf(s.name) + 1
    ctx.globalAlpha = fa(s.area)
    const [x, y] = proj(s.u, s.h + 0.6, s.v)
    for (const sp of s.own) {
      if (!onDeck(sp.z)) continue
      const [px, py] = proj(sp.u, sp.z + 0.6, sp.v)
      if (Math.hypot(px - x, py - y) <= 16) continue
      ctx.beginPath()
      ctx.moveTo(px, py)
      ctx.lineTo(x, y)
      ctx.setLineDash([3, 3])
      ctx.strokeStyle = C.flamingo
      ctx.lineWidth = 1.2
      ctx.stroke()
      ctx.setLineDash([])
      ctx.fillStyle = C.mantle
      ctx.fillRect(px - 5, py - 5, 10, 10)
      ctx.strokeStyle = C.flamingo
      ctx.lineWidth = 1.5
      ctx.strokeRect(px - 5, py - 5, 10, 10)
      ctx.beginPath()
      ctx.arc(px, py, 1.6, 0, Math.PI * 2)
      ctx.fillStyle = C.flamingo
      ctx.fill()
      if (ctx.globalAlpha === 1) hits.push({ x: px, y: py, r: 9, pri: 2, id: `spawn${sp.guid}`, tip: { title: `${s.name} — spawn`, color: C.flamingo, line1: 'Classic reference spawn', line2: number && state.showRoute ? `Linked to stop ${number}` : '' } })
    }
    const col = ROLE[s.role]?.color ?? C.mauve
    ctx.save()
    ctx.shadowColor = col
    ctx.shadowBlur = 12
    ctx.beginPath()
    ctx.arc(x, y, 11, 0, Math.PI * 2)
    ctx.fillStyle = C.mantle
    ctx.fill()
    ctx.restore()
    ctx.beginPath()
    ctx.arc(x, y, 11, 0, Math.PI * 2)
    ctx.strokeStyle = col
    ctx.lineWidth = 1.5
    ctx.stroke()
    icon(s.role, x, y, col)
    if (state.showRoute && number) badge(x - 12, y - 12, number, 8)
    if (MAP === 36) label(s.name, x + 16, y + 4, C.text)
    else {
      ctx.font = `500 12px ${FONT}`
      const width = ctx.measureText(s.name).width
      const left = x + 16 + width <= W ? x + 16 : x - width - 16
      const right = left + width
      if (left >= 0 && right <= W && !labels.some((l) => Math.abs(l.y - y) < 14 && l.left < right + 4 && l.right > left - 4)) {
        label(s.name, left, y + 4, C.text)
        labels.push({ left, right, y })
      }
    }
    const note = s.role === 'rare' ? 'Rare spawn — not always up' : ''
    if (ctx.globalAlpha === 1)
      hits.push({ x, y, r: 13, pri: 3, id: s.name, tip: { title: s.name, color: col, line1: s.role === 'objective' ? 'Turn in Ironfel for the Shadowforge Key' : `${ROLE[s.role]?.label ?? s.role} · Lv ${s.lvl}`, line2: [state.showRoute && number ? `Stop ${number}` : '', note].filter(Boolean).join(' · ') } })
  }
  ctx.globalAlpha = 1
}

function arrows(points: [number, number][]): void {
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

function icon(role: string, x: number, y: number, col: string): void {
  ctx.save()
  ctx.translate(x, y)
  ctx.beginPath()
  const poly = (p: number[][]): void => p.forEach(([a, b], i) => (i ? ctx.lineTo(a!, b!) : ctx.moveTo(a!, b!)))
  if (role === 'boss' || role === 'rare') {
    poly(role === 'boss' ? [[-5, 3.5], [-5, -2.5], [-2.5, 0], [0, -4.5], [2.5, 0], [5, -2.5], [5, 3.5]] : [[0, -5.5], [1.5, -1.5], [5.5, 0], [1.5, 1.5], [0, 5.5], [-1.5, 1.5], [-5.5, 0], [-1.5, -1.5]])
    ctx.closePath()
    ctx.fillStyle = col
    ctx.fill()
  } else {
    poly([[0, -4.5], [4.5, 0], [0, 4.5], [-4.5, 0]])
    ctx.closePath()
    ctx.strokeStyle = col
    ctx.lineWidth = 1.6
    ctx.stroke()
  }
  ctx.restore()
}
function badge(x: number, y: number, n: number, r: number, color = C.mauve): void {
  ctx.beginPath()
  ctx.arc(x, y, r, 0, Math.PI * 2)
  ctx.fillStyle = color
  ctx.save()
  ctx.shadowColor = 'rgba(0,0,0,0.8)'
  ctx.shadowBlur = 4
  ctx.fill()
  ctx.restore()
  ctx.strokeStyle = C.crust
  ctx.lineWidth = 1.5
  ctx.stroke()
  ctx.fillStyle = C.crust
  ctx.font = `600 ${r > 8 ? 11 : 10}px ${FONT}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(String(n), x, y + 0.5)
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
}
function label(text: string, x: number, y: number, col: string): void {
  ctx.font = `500 12px ${FONT}`
  const { width, actualBoundingBoxAscent: ascent, actualBoundingBoxDescent: descent } = ctx.measureText(text)
  ctx.beginPath()
  ctx.roundRect(x - 4, y - ascent - 2, width + 8, ascent + descent + 4, 4)
  ctx.save()
  ctx.globalAlpha *= 0.85
  ctx.fillStyle = C.crust
  ctx.fill()
  ctx.restore()
  ctx.fillStyle = col
  ctx.fillText(text, x, y)
}

function hover(mx: number, my: number): void {
  let best: Hit | null = null, bd = Infinity
  for (const h of hits) {
    const dd = Math.hypot(h.x - mx, h.y - my)
    if (dd <= h.r && h.pri * 100 - dd > (best ? best.pri * 100 - bd : -Infinity)) ((best = h), (bd = dd))
  }
  const id = best?.id ?? null
  if (id === hoverId) return
  hoverId = id
  req()
  if (!best) return hideTip()
  let tx = best.x + 16
  if (tx + 220 > W - 8) tx = best.x - 16 - 220
  tipEl.style.left = `${Math.max(8, tx)}px`
  tipEl.style.top = `${Math.min(H - 86, Math.max(8, best.y - 24))}px`
  ;(tipEl.querySelector('.dot') as HTMLElement).style.background = best.tip.color
  tipEl.querySelector('.title')!.textContent = best.tip.title
  tipEl.querySelector('.l1')!.textContent = best.tip.line1
  tipEl.querySelector('.l2')!.textContent = best.tip.line2
  tipEl.style.display = 'flex'
  ui.style.cursor = 'pointer'
}
function hideTip(): void {
  tipEl.style.display = 'none'
  ui.style.cursor = 'grab'
}

// --- input ---
let drag: { mode: 'pan' | 'orbit'; x: number; y: number } | null = null
ui.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 && e.button !== 2) return
  e.preventDefault()
  ui.setPointerCapture(e.pointerId)
  drag = { mode: e.button === 2 || e.shiftKey ? 'orbit' : 'pan', x: e.offsetX, y: e.offsetY }
  hoverId = null
  hideTip()
  ui.style.cursor = drag.mode === 'pan' ? 'grabbing' : 'ns-resize'
})
ui.addEventListener('pointermove', (e) => {
  if (!drag) return hover(e.offsetX, e.offsetY)
  const dx = e.offsetX - drag.x, dy = e.offsetY - drag.y
  if (drag.mode === 'pan') cam.target.add(ground(drag.x, drag.y).sub(ground(e.offsetX, e.offsetY)))
  else {
    cam.tilt = Math.min(1.15, Math.max(0, cam.tilt + dy * 0.006))
    cam.yaw += dx * 0.006
  }
  drag.x = e.offsetX
  drag.y = e.offsetY
  req()
})
const up = (): void => {
  if (drag) ((drag = null), (ui.style.cursor = 'grab'))
}
ui.addEventListener('pointerup', up)
ui.addEventListener('click', (e) => {
  if (e instanceof PointerEvent && e.pointerType === 'touch') hover(e.offsetX, e.offsetY)
})
ui.addEventListener('pointercancel', up)
ui.addEventListener('pointerleave', () => {
  if (!drag && hoverId) ((hoverId = null), hideTip(), req())
})
ui.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault()
    const before = ground(e.offsetX, e.offsetY)
    cam.zoom = Math.min(60, Math.max(0.3, cam.zoom * Math.exp(-e.deltaY * 0.0015)))
    place()
    cam.target.add(before.sub(ground(e.offsetX, e.offsetY)))
    req()
  },
  { passive: false },
)
ui.addEventListener('contextmenu', (e) => e.preventDefault())

const onChange = (id: string, f?: (el: HTMLInputElement) => void): void =>
  $(id).addEventListener('change', (e) => {
    f?.(e.target as HTMLInputElement)
    hoverId = null
    hideTip()
    req()
  })
onChange('showRoute', (el) => (state.showRoute = el.checked))
onChange('showTrash', (el) => (state.showTrash = el.checked))
onChange('floor', (el) => (state.floor = el.value as Area))
onChange('elevation')
onChange('route-choice', () => {
  const note = $('route-note')
  note.hidden = routeChoice.value === 'full'
  note.textContent = routeChoice.value === 'outbound'
    ? 'Accept Dark Iron Legacy from Franclorn’s ghost outside the instance. Clear the arena, then loot Ironfel from Fineous.'
    : routeChoice.value === 'bael' ? 'After receiving the Shadowforge Key, head through the Hall of Crafting and past Lord Incendius to Bael’Gar.'
    : routeChoice.value === 'prison' ? 'Kill High Interrogator Gerstahn to loot the Prison Cell Key.'
      : 'Bring Ironfel back through the Domicile to Franclorn’s monument.'
  resetCam()
})
$('reset').addEventListener('click', () => (resetCam(), req()))

let framed = false
new ResizeObserver(() => {
  const r = wrap.getBoundingClientRect()
  W = Math.max(50, r.width)
  H = Math.max(50, r.height)
  dpr = devicePixelRatio || 1
  renderer.setPixelRatio(dpr)
  renderer.setSize(W, H, false)
  ui.width = Math.round(W * dpr)
  ui.height = Math.round(H * dpr)
  if (!framed) (resetCam(), (framed = true))
  draw()
}).observe(wrap)
document.fonts?.ready.then(req)
