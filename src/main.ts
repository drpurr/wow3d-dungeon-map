// The route map viewer (index.html), built from the user's Claude Design mockup: the dungeon in three.js under a 2D
// layer with the route, stops, spawns and labels. Axes as src/scene.ts: three x = u, y = height, z = v.
import * as THREE from 'three'
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js'
import { DATA, loadDungeon, type Paint } from './scene'
import { matchesEncounter } from './encounters'
import { C, drawRouteRun, routeSegmentStyle } from './route-style'
import { createAuthorHelper } from './author'
import { stackBands } from '../build/router/bands'
import { SegFlag, type PrecomputedLine, type PrecomputedRoute } from '../build/router/types'
import type { Usable } from '../build/objects'

const rawMap = Number(new URLSearchParams(location.search).get('map'))
const MAP = Number.isInteger(rawMap) && rawMap > 0 ? rawMap : 36
/** Extra hover notes for objects to use (objects.json), by object name. */
const USE_NOTES: Record<string, string> = { 'The Shadowforge Lock': 'The closed doors bridge the road to General Angerforge' }
const ROLE: Record<string, { color: string; label: string }> = { boss: { color: C.red, label: 'Boss' }, rare: { color: C.sapph, label: 'Rare' }, optional: { color: C.peach, label: 'Optional' }, objective: { color: C.yellow, label: 'Quest objective' } }
const FONT = 'Inter, system-ui, sans-serif'
const TILT = (30 * Math.PI) / 180
const DIM = 0.15

interface Spawn { guid: number; name: string; minLevel: number; maxLevel: number; rank: string; u: number; v: number; z: number; verified: boolean; hidden?: boolean; pack?: number }

/** Floors as height bands (lo inclusive, hi exclusive, top to bottom) inside an area: a box [u0, v0, u1, v1] in map
 * yards, or the whole map. Baked offline into route.json (build/router/floors.ts); null bounds are unbounded. */
interface FloorArea { name: string; wing?: string; box?: [number, number, number, number]; floors: { name: string; lo: number; hi: number }[] }
const NO_BOX: [number, number, number, number] = [-1e9, -1e9, 1e9, 1e9]
/** Geometry this far over a floor's top still belongs to it (its walls); above that the roof is cut away. */
const ROOF = 8
/** Strength of the other floors when faded, and the switch's fade time. */
let GHOST = 0.35
const FADE_MS = 250

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T
const wrap = $('wrap'), ui = $<HTMLCanvasElement>('ui'), tipEl = $('tip')
const dungeon = $<HTMLSelectElement>('dungeon'), status = $('status')
let title = `Map ${MAP}`
const applyTitle = (name: string): void => {
  title = name
  $('dungeon-name').textContent = name
  document.title = `${name} - route map`
  if (status.textContent.startsWith('Loading ')) status.textContent = `Loading ${name}…`
}
dungeon.value = String(MAP)
const initialTitle = dungeon.selectedOptions[0]?.text ?? `Map ${MAP}`
applyTitle(initialTitle)
dungeon.addEventListener('change', () => {
  const url = new URL(location.href)
  url.searchParams.set('map', dungeon.value)
  url.searchParams.delete('at')
  location.href = url.href
})
// Populate the dungeon picker from public/data/maps.json when present; falls back to static <option>s otherwise.
void fetch(`${DATA}/maps.json`)
  .then((r) => (r.ok ? (r.json() as Promise<{ maps?: { id: number; name: string }[] }>) : null))
  .then((manifest) => {
    const list = manifest?.maps?.filter((m) => Number.isInteger(m.id) && m.id > 0)
    if (!list?.length) return
    const sorted = [...list].sort((a, b) => a.name.localeCompare(b.name))
    if (!sorted.some((m) => m.id === MAP)) sorted.push({ id: MAP, name: initialTitle })
    dungeon.replaceChildren(...sorted.map((m) => new Option(m.name, String(m.id))))
    dungeon.value = String(MAP)
    const chosen = dungeon.selectedOptions[0]?.text
    if (chosen) applyTitle(chosen)
    buildPicker()
  })
  .catch(() => {})

// Level ranges from the table in DUNGEONS.md, keyed by map id.
const LEVELS: Record<number, [number, number]> = {
  3065: [13, 18], 389: [13, 18], 2999: [15, 20], 43: [15, 25], 36: [18, 23], 33: [22, 30], 34: [22, 30], 2998: [24, 29],
  48: [24, 32], 2959: [28, 33], 189: [28, 45], 90: [29, 38], 47: [30, 40], 3039: [40, 45], 129: [40, 50], 70: [42, 52],
  209: [44, 54], 349: [45, 57], 109: [50, 60], 230: [52, 60], 229: [55, 60], 429: [58, 60], 289: [58, 60], 329: [58, 60],
}
/** Raids in release order. */
const RAIDS = [409, 249, 469, 309, 509, 531, 533]
const pickBtn = $('dungeon-btn'), pickPop = $('dungeon-pop'), pickSearch = $<HTMLInputElement>('dungeon-search'), pickList = $('dungeon-list')
let pickActive = -1
const pickVisible = (): HTMLElement[] => [...pickList.querySelectorAll<HTMLElement>('[role="option"]:not([hidden])')]
const setPickActive = (i: number): void => {
  const v = pickVisible()
  v.forEach((e) => e.classList.remove('active'))
  pickActive = Math.max(0, Math.min(i, v.length - 1))
  const el = v[pickActive]
  if (!el) return pickSearch.removeAttribute('aria-activedescendant')
  el.classList.add('active')
  pickSearch.setAttribute('aria-activedescendant', el.id)
  el.scrollIntoView({ block: 'nearest' })
}
const filterPicker = (): void => {
  const q = pickSearch.value.trim().toLowerCase()
  for (const g of pickList.children as HTMLCollectionOf<HTMLElement>) {
    let any = false
    for (const o of g.querySelectorAll<HTMLElement>('[role="option"]')) any = !(o.hidden = !!q && !o.dataset.name!.includes(q)) || any
    g.hidden = !any
  }
  setPickActive(0)
}
const openPicker = (open: boolean, refocus = false): void => {
  pickPop.hidden = !open
  pickBtn.setAttribute('aria-expanded', String(open))
  if (open) {
    pickSearch.value = ''
    filterPicker()
    setPickActive(pickVisible().findIndex((e) => e.dataset.id === dungeon.value))
    pickSearch.focus()
  } else if (refocus) pickBtn.focus()
}
const choosePick = (id: string | undefined): void => {
  openPicker(false, true)
  if (!id || id === dungeon.value) return
  dungeon.value = id
  dungeon.dispatchEvent(new Event('change'))
}
/** Rebuilds the list from the hidden <select>: level brackets by lowest level, then raids. */
function buildPicker(): void {
  const groups = new Map<number, { id: number; name: string; lv?: [number, number] }[]>()
  for (const o of dungeon.options) {
    const id = Number(o.value), lv = LEVELS[id], r = RAIDS.indexOf(id)
    const key = r >= 0 ? 1000 : lv ? (lv[0] <= 20 ? 20 : Math.ceil(lv[0] / 10) * 10) : 999
    groups.set(key, [...(groups.get(key) ?? []), { id, name: o.text, lv }])
  }
  const range = (lv: [number, number]): string => `${lv[0]}\u2013${lv[1]}`
  pickList.replaceChildren(...[...groups].sort((a, b) => a[0] - b[0]).map(([key, items]) => {
    if (key === 1000) items.sort((a, b) => RAIDS.indexOf(a.id) - RAIDS.indexOf(b.id))
    else items.sort((a, b) => (a.lv?.[0] ?? 0) - (b.lv?.[0] ?? 0) || (a.lv?.[1] ?? 0) - (b.lv?.[1] ?? 0) || a.name.localeCompare(b.name))
    const head = key === 1000 ? 'Raids' : key === 999 ? 'Other' : range([key === 20 ? Math.min(...items.map((i) => i.lv![0])) : key - 9, key])
    const g = document.createElement('div')
    g.className = 'dg-group'
    g.setAttribute('role', 'group')
    g.setAttribute('aria-label', head)
    const h = document.createElement('div')
    h.className = 'dg-head'
    h.setAttribute('aria-hidden', 'true')
    h.textContent = head
    g.append(h, ...items.map((it) => {
      const o = document.createElement('div')
      o.id = `dg-${it.id}`
      o.setAttribute('role', 'option')
      o.setAttribute('aria-selected', String(String(it.id) === dungeon.value))
      o.dataset.id = String(it.id)
      o.dataset.name = it.name.toLowerCase()
      const n = document.createElement('span'), l = document.createElement('span')
      n.textContent = it.name
      l.className = 'dg-lv'
      l.textContent = it.lv ? range(it.lv) : ''
      o.append(n, l)
      return o
    }))
    return g
  }))
  $('dungeon-cur').textContent = dungeon.selectedOptions[0]?.text ?? title
}
buildPicker()
pickBtn.addEventListener('click', () => openPicker(pickPop.hidden === true))
pickSearch.addEventListener('input', filterPicker)
pickSearch.addEventListener('keydown', (e) => {
  const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 5, PageUp: -5 }[e.key]
  if (step) setPickActive(pickActive + step)
  else if (e.key === 'Enter') choosePick(pickVisible()[pickActive]?.dataset.id)
  else if (e.key === 'Escape') openPicker(false, true)
  else return
  e.preventDefault()
})
pickList.addEventListener('click', (e) => {
  const o = (e.target as HTMLElement).closest<HTMLElement>('[role="option"]')
  if (o) choosePick(o.dataset.id)
})
document.addEventListener('pointerdown', (e) => {
  if (!pickPop.hidden && !$('dungeon-pick').contains(e.target as Node)) openPicker(false)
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
// Outlines: dark lines where the depth breaks (platform edges, wall tops, silhouettes), from our own depth so the
// height cut holds. The second difference is zero on any plane, so floors and slopes get none. ?edges=0 turns it off.
const EDGES = new URLSearchParams(location.search).get('edges') !== '0'
const sceneTarget = new THREE.WebGLRenderTarget(1, 1, { samples: 4, depthTexture: new THREE.DepthTexture(1, 1) })
const edgeQuad = new FullScreenQuad(new THREE.ShaderMaterial({
  uniforms: { color: { value: sceneTarget.texture }, depth: { value: sceneTarget.depthTexture }, px: { value: new THREE.Vector2() }, range: { value: 10000 }, strength: { value: EDGES ? 0.75 : 0 }, slab: { value: 0 } },
  depthTest: false,
  depthWrite: false,
  blending: THREE.NoBlending,
  vertexShader: 'varying vec2 p; void main(){ p = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
  fragmentShader: `uniform sampler2D color, depth; uniform vec2 px; uniform float range, strength, slab; varying vec2 p;
    float d(vec2 o){ return texture2D(depth, p + o * px).r * range; }
    void main(){
      vec4 c = texture2D(color, p);
      float m = d(vec2(0.0));
      float lap = abs(d(vec2(1.0, 0.0)) + d(vec2(-1.0, 0.0)) - 2.0 * m) + abs(d(vec2(0.0, 1.0)) + d(vec2(0.0, -1.0)) - 2.0 * m);
      float e = c.a > 0.0 ? smoothstep(0.8, 2.5, lap) : 0.0;
      vec4 outC = vec4(c.rgb * (1.0 - strength * e), c.a);
      if (slab >= 1.0) {
        for (int k = 1; k <= 7; k++) {
          float fk = float(k);
          if (fk > ceil(slab)) break;
          vec2 q = vec2(0.0, fk);
          vec4 cq = texture2D(color, p + q * px);
          float dq = d(q), dp = d(vec2(0.0, fk - 1.0));
          if (cq.a > 0.5 && dp - dq > 8.0 && m - dq > 8.0) {
            float t = clamp((fk - 0.5) / slab, 0.0, 1.0);
            vec3 rim = mix(mix(cq.rgb * 0.48, vec3(0.086, 0.086, 0.133), 0.45), vec3(0.055, 0.055, 0.09), t);
            float cov = clamp(slab - fk + 1.0, 0.0, 1.0);
            outC = outC.a > 0.0 ? vec4(mix(outC.rgb, rim, 0.92 * cov), outC.a) : vec4(rim * cov, cov);
            break;
          }
        }
      }
      gl_FragColor = outC; }`,
}))
const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -5000, 5000)

const fallbackSpotTex = new THREE.DataArrayTexture(new Uint8Array(1), 1, 1, 1)
fallbackSpotTex.format = THREE.RedFormat
fallbackSpotTex.type = THREE.UnsignedByteType
fallbackSpotTex.unpackAlignment = 1
fallbackSpotTex.needsUpdate = true
const uniforms = { hoverOn: { value: 1 }, cutoutOn: { value: 1 }, plateauOn: { value: 1 }, spotOn: { value: 1 }, spotLayer: { value: 0 }, spotBounds: { value: new THREE.Vector4(0, 0, 0, 0) }, spotTex: { value: fallbackSpotTex as THREE.Texture }, lo: { value: 0 }, hi: { value: 100 }, cut: { value: 1e9 }, roof: { value: 1e9 }, below: { value: -1e9 }, ghost: { value: 1 }, polish: { value: 1 }, box: { value: new THREE.Vector4(...NO_BOX) }, walls: { value: 1 }, orphanOn: { value: 1 }, viewBit: { value: 1 }, focus: { value: new THREE.Vector4(-1e9, -1e9, 1e9, 1e9) } }
// Game textures where the export has them, else the mockup's greys by height. Colours stay as stored (no sRGB
// conversion either way), like the overlay's.
const LIQUIDS: Record<number, [number, number]> = { 1: [0x2b5f86, 0.75], 2: [0xd2552a, 0.8], 3: [0x59c832, 0.8], 4: [0x15110e, 0.9] }
// focus: the xz box (x0, z0, x1, z1) of a selected stop's leg; everything outside it dims
// below: the chosen floor's bottom; with polish on, cuts get a 2px contour + AO rim and sink into abyssal fog below
const AREA_OF = 'uniform float below, ghost, roof, polish, orphanOn, hoverOn, viewBit; uniform float cutoutOn; varying float vOrphan; varying float vHoverOrphan; varying float vCutoutOrphan; bool orphaned(){ return (orphanOn > 0.5 && mod(floor((vOrphan + 0.5) / viewBit), 2.0) > 0.5) || (hoverOn > 0.5 && mod(floor((vHoverOrphan + 0.5) / viewBit), 2.0) > 0.5) || (cutoutOn > 0.5 && mod(floor((vCutoutOrphan + 0.5) / viewBit), 2.0) > 0.5); } uniform vec4 box; bool inBox(vec2 p){ return all(greaterThanEqual(p, box.xy)) && all(lessThanEqual(p, box.zw)); }'
// the chosen floor's area loses what is over its roof; other areas fade whole (DIMMED)
const OVER = '(orphaned() || w.y > cut || (w.y > roof && inBox(w.xz)))'
const sliceTop = (cutV: string, roofV: string): string => `if (polish > 0.5) {
  float dTop = (inBox(w.xz) ? min(${cutV}, ${roofV}) : ${cutV}) - w.y, fw = max(1e-3, fwidth(w.y));
  c *= mix(0.68, 1.0, smoothstep(0.0, 2.5, dTop));
  c = mix(vec3(0.067, 0.067, 0.106), c, smoothstep(fw * 0.6, fw * 2.2, dTop));
}`
const SLICE_TOP = sliceTop('cut', 'roof')
const DIMMED = `bool outBox = !inBox(w.xz); float drop = below - w.y; float fwY = fwidth(w.y);
  if (polish > 0.5) {
    if (!outBox && below > -1e8) c = mix(vec3(0.067, 0.067, 0.106), c, smoothstep(0.0, max(1e-3, fwY * 1.8), abs(drop)));
    if (drop > 0.0 || outBox) {
      if (ghost <= 0.0) {
        if (outBox || drop > 5.5) discard;
        float sink = smoothstep(0.0, 5.5, drop);
        c = mix(c * 0.72, vec3(0.067, 0.067, 0.106), sink);
        aOut *= 1.0 - sink;
      } else {
        float g = outBox ? ghost : ghost * exp(-max(0.0, drop) * 0.035);
        c = mix(vec3(0.082, 0.082, 0.128), c, g);
      }
    }
  } else if (drop > 0.0 || outBox) {
    if (ghost <= 0.0) discard;
    c = mix(vec3(0.094, 0.094, 0.145), c, ghost);
  }
  if (any(lessThan(w.xz, focus.xy)) || any(greaterThan(w.xz, focus.zw))) c = mix(vec3(0.094,0.094,0.145), c, ${DIM.toFixed(2)});`
// The outer magma wall sits roughly 60 yards above the Lyceum and occludes its playable floor from above.
const LYCEUM_CUT = MAP === 230 ? 'if (w.y > -76.0 && w.x > 17460.0 && w.x < 17620.0 && w.z > 15655.0 && w.z < 15770.0) discard;' : ''
const VERTEX = `attribute float layer; attribute float orphan; float hoverOrphan = 0.0; float cutoutOrphan = 0.0; varying float vOrphan; varying float vHoverOrphan; varying float vCutoutOrphan; varying vec3 w; varying vec3 n; varying vec3 n0; varying vec2 vUv; varying float vLayer;
  void main(){ n0 = normal; vUv = uv; vLayer = layer; vOrphan = orphan; vHoverOrphan = hoverOrphan; vCutoutOrphan = cutoutOrphan; vec4 p = modelMatrix * vec4(position,1.0); w = p.xyz; n = normalize(mat3(modelMatrix) * normal); gl_Position = projectionMatrix * viewMatrix * p; }`
// ground only: vertices above the slice plateau are clamped to it, so the cut becomes a flat cap
const GROUND_VERTEX = `precision highp sampler2DArray;
  attribute float orphan, noClamp; uniform float cut, roof, spotOn, spotLayer, plateauOn; uniform vec4 box, spotBounds; uniform sampler2DArray spotTex;
  varying vec3 w; varying vec3 n; varying vec2 vUv; varying float vOrphan; varying float vHoverOrphan; varying float vCutoutOrphan; varying float vClamped;
  void main(){
    vec4 p = modelMatrix * vec4(position, 1.0);
    float effCut = cut, effRoof = roof;
    if (spotOn > 0.5 && spotBounds.z > 0.0) {
      vec2 suv = clamp((p.xz - spotBounds.xy) * spotBounds.zw, 0.0, 1.0);
      float lift = max(0.0, texture(spotTex, vec3(suv, spotLayer)).r * 255.0 - 30.0) * 0.5;
      effCut += lift;
      effRoof += lift;
    }
    bool inB = all(greaterThanEqual(p.xz, box.xy)) && all(lessThanEqual(p.xz, box.zw));
    float capY = inB ? min(effCut, effRoof) : effCut;
    vClamped = 0.0;
    if (plateauOn > 0.5 && noClamp < 0.5 && p.y > capY) { p.y = capY; vClamped = 1.0; }
    w = p.xyz; n = normalize(mat3(modelMatrix) * normal); vUv = uv; vOrphan = orphan; vHoverOrphan = 0.0; vCutoutOrphan = 0.0;
    gl_Position = projectionMatrix * viewMatrix * p; }`
function paint(p: Paint): THREE.Material {
  if (p.liquid) {
    const [color, opacity] = LIQUIDS[p.liquid] ?? LIQUIDS[1]!
    return new THREE.ShaderMaterial({
      uniforms: { ...uniforms, color: { value: new THREE.Color(color) }, opacity: { value: opacity } },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      vertexShader: VERTEX.replace('attribute float layer;', 'float layer = 0.0;').replace('attribute float orphan;', 'float orphan = 0.0;'),
      fragmentShader: `uniform float cut, opacity; uniform vec3 color; uniform vec4 focus; varying vec3 w; ${AREA_OF}
        void main(){ if (${OVER}) discard; ${LYCEUM_CUT} vec3 c = color; float aOut = opacity; ${DIMMED} gl_FragColor = vec4(c, aOut); }`,
    })
  }
  if (p.ground) {
    // Ground splatting: a piece's four layers, the first times what the others leave, 8 repeats a piece
    return new THREE.ShaderMaterial({
      uniforms: { ...uniforms, pile: { value: p.ground.pile }, layers: { value: p.ground.layers }, mixes: { value: p.ground.mix } },
      side: THREE.DoubleSide,
      vertexShader: GROUND_VERTEX,
      fragmentShader: `precision highp sampler2DArray;
        uniform float lo, hi, cut, plateauOn; varying float vClamped; uniform vec4 focus; uniform sampler2DArray pile; uniform sampler2D layers, mixes;
        uniform float spotOn, spotLayer; uniform vec4 spotBounds; uniform sampler2DArray spotTex;
        varying vec3 w; varying vec3 n; varying vec2 vUv; ${AREA_OF}
        void main(){
          float effCut = cut, effRoof = roof;
          if (spotOn > 0.5 && spotBounds.z > 0.0) {
            vec2 suv = clamp((w.xz - spotBounds.xy) * spotBounds.zw, 0.0, 1.0);
            float lift = max(0.0, texture(spotTex, vec3(suv, spotLayer)).r * 255.0 - 30.0) * 0.5;
            effCut += lift;
            effRoof += lift;
          }
          if (orphaned() || (!(plateauOn > 0.5 && vClamped > 0.01) && (w.y > effCut || (w.y > effRoof && inBox(w.xz))))) discard;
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
          c *= mix(vec3(0.62,0.68,0.85), vec3(1.0), hf); // low ground darker and cooler
          if (polish > 0.5 && !gl_FrontFacing) {
            float hatch = 0.9 + 0.1 * smoothstep(-0.15, 0.15, sin((w.x + w.z) * 1.6 + w.y * 2.2));
            c = vec3(0.086, 0.086, 0.133) * hatch;
          }
          if (plateauOn > 0.5 && vClamped > 0.01) {
            float capHatch = 0.9 + 0.1 * smoothstep(-0.15, 0.15, sin((w.x + w.z) * 1.6 + w.y * 2.2));
            c = mix(c, vec3(0.086, 0.086, 0.133) * capHatch, smoothstep(0.0, 0.2, vClamped));
          }
          ${sliceTop('effCut', 'effRoof')}
          float aOut = 1.0;
          ${DIMMED}
          gl_FragColor = vec4(c, aOut); }`,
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
    vertexShader: `attribute float layer; attribute float orphan; attribute float hoverOrphan; attribute float cutoutOrphan; varying float vOrphan; varying float vHoverOrphan; varying float vCutoutOrphan; varying vec3 w; varying vec3 n; varying vec3 n0; varying vec2 vUv; varying float vLayer;
      void main(){ n0 = normal; vUv = uv; vLayer = layer; vOrphan = orphan; vHoverOrphan = hoverOrphan; vCutoutOrphan = cutoutOrphan; vec4 p = modelMatrix * vec4(position,1.0); w = p.xyz; n = normalize(mat3(modelMatrix) * normal); gl_Position = projectionMatrix * viewMatrix * p; }`,
    fragmentShader: `precision highp sampler2DArray;
      uniform float lo, hi, cut, walls; uniform vec4 focus; varying vec3 w; varying vec3 n; varying vec3 n0; varying vec2 vUv; varying float vLayer;
      #ifdef ARRAY
      uniform sampler2DArray map;
      #elif defined(TEX)
      uniform sampler2D map;
      #endif
      ${AREA_OF}
      void main(){
        if (${OVER} || (walls < 0.5 && abs(normalize(n).y) < 0.5)) discard;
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
        c *= mix(vec3(0.62,0.68,0.85), vec3(1.0), hf);
        #else
        float h = clamp((w.y-lo)/(hi-lo),0.0,1.0);
        vec3 c = mix(vec3(0.192,0.196,0.267), vec3(0.345,0.357,0.439), h) * light;
        #endif
        ${SLICE_TOP}
        float aOut = 1.0;
        ${DIMMED}
        gl_FragColor = vec4(c, aOut); }`,
  })
}

const [d, route, allSpawns, usables] = await Promise.all([loadDungeon(MAP, paint, { dxt: renderer.extensions.has('WEBGL_compressed_texture_s3tc') }), json<PrecomputedRoute>(`${DATA}/i${MAP}/route.json`), json<Spawn[]>(`${DATA}/i${MAP}/spawns.json`), json<Usable[]>(`${DATA}/i${MAP}/objects.json`).catch(() => [] as Usable[])]).catch((error: unknown) => {
  status.textContent = `${title} could not load. Check the local map export or select another dungeon.`
  throw error
})
scene.add(d.group)
if (d.spotlight) {
  const s = d.spotlight
  uniforms.spotBounds.value.set(s.u0, s.v0, 1 / (s.w * s.cell), 1 / (s.h * s.cell))
  uniforms.spotTex.value = s.texture
}
status.remove()
const fullLines = route.variants.full?.lines ?? Object.values(route.variants)[0]?.lines ?? []
const routeLines = Object.values(route.variants).flatMap((v) => v.lines)
let FLOOR_AREAS: FloorArea[] = []
/** Every floor of the map in picker order, with its area. */
let floors: { name: string; lo: number; hi: number; area: FloorArea; i: number; label: string }[] = []
/** The wings the bar's arrows step through (none on a map with one unnamed area). */
let areas: FloorArea[] = []
const spawns = allSpawns.filter((s) => !s.hidden)
// invisible helper objects a script also toggles (collision stand-ins) are left out of the note
const marks = usables.map((o) => ({ ...o, line1: `Interact: ${[...new Set(o.toggles.filter((t) => !/collision|dummy/i.test(t.name)).map((t) => `${t.action}s ${t.name}`))].join(', ')}`, line2: USE_NOTES[o.name] ?? 'Classic reference (DB script)' }))
const topCut = Math.ceil(route.top + 12)
uniforms.cut.value = topCut
uniforms.lo.value = d.box.min.y
uniforms.hi.value = Math.min(d.box.max.y, uniforms.cut.value)

// what the map is about: route points and spawns, for the framing and the grid
const pts: [number, number, number][] = fullLines.flatMap((l) => l.h.map((h, i) => [l.at[i * 2]!, h, l.at[i * 2 + 1]!] as [number, number, number]))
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
const describeStops = (items: PrecomputedRoute['stops']) => items.map((s) => {
  const own = spawns.filter((x) => matchesEncounter(x.name, s.name))
  const lo = Math.min(...own.map((x) => x.minLevel)), hi = Math.max(...own.map((x) => x.maxLevel))
  return { ...s, own, lvl: own.length ? (lo === hi ? `${lo}` : `${lo}–${hi}`) : '?' }
})
const allStops = describeStops(route.stops)
const fullStopNames = new Set(route.variants.full?.stopOrder ?? route.stops.map((s) => s.name))
const fullStops = allStops.filter((s) => fullStopNames.has(s.name))
const packs = new Map<number, Spawn[]>()
for (const spawn of spawns.filter((x) => !allStops.some((s) => s.own.includes(x)))) {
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
const state = { showRoute: true, normal: false, elite: false, spawnPoints: false, simplify: false, area: -1, floor: -1, others: 'faded', adjacent: false }
/** The floor switch's fade: from, to and start time of the ghost strength. */
const fade = { from: 1, to: 1, at: 0 }
let selectedStop: string | null = null
const deck = -47
const routeChoice = $<HTMLSelectElement>('route-choice')
const hasVariants = Object.keys(route.variants).length > 1
routeChoice.querySelector('option[value="bael"]')!.toggleAttribute('hidden', !route.variants.bael)
$('route-controls').hidden = !hasVariants
for (const id of ['lower-swatch', 'lower-legend']) $(id).toggleAttribute('hidden', !hasVariants)
for (const id of ['lava-swatch', 'lava-legend']) $(id).toggleAttribute('hidden', !routeLines.some((l) => l.flags.some((f) => (f & SegFlag.Lava) !== 0)))
function activeVariantName(): string {
  return route.variants[routeChoice.value] ? routeChoice.value : 'full'
}
function activeLines(): PrecomputedLine[] {
  return route.variants[activeVariantName()]?.lines ?? fullLines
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
/** The heights the chosen floor shows at full strength (with its neighbours when asked), or all. */
function band(): { lo: number; hi: number; box: [number, number, number, number] } {
  if (state.floor < 0) return { lo: -Infinity, hi: Infinity, box: areas[state.area]?.box ?? NO_BOX }
  const f = floors[state.floor]!, near = (d: number) => (state.adjacent ? f.area.floors[f.i + d] : undefined)
  return { lo: (near(1) ?? f).lo, hi: (near(-1) ?? f).hi, box: f.area.box ?? NO_BOX }
}
/** Strength of something at height h: 0 above the cut roof (or hidden below), the ghost below the floor, else 1. */
let floorA = (h: number, u: number, v: number): number => (h + u + v > Infinity ? 0 : 1)
const req = (): void => void (raf ||= requestAnimationFrame(() => ((raf = 0), draw())))

// X-ray: which route points, stops and spawns the scene hides from the camera. One GPU point per probe compares its
// depth with the scene's (sceneTarget) and writes a pixel; the read back is async, so results land a frame late.
const probes: number[] = []
const probe = (u: number, h: number, v: number): number => (probes.push(u, h, v), probes.length / 3 - 1)
const lineProbe = new Map<PrecomputedLine, number>(), stopProbe = new Map<string, number>(), spawnProbe = new Map<number, number>()
for (const l of routeLines) {
  lineProbe.set(l, probes.length / 3)
  l.h.forEach((h, i) => probe(l.at[i * 2]!, h + 0.3, l.at[i * 2 + 1]!))
}
for (const s of allStops) if (!stopProbe.has(s.name)) stopProbe.set(s.name, probe(s.u, s.h + 0.6, s.v))
for (const s of spawns) spawnProbe.set(s.guid, probe(s.u, s.z + 0.4, s.v))
const GW = 256, GH = Math.ceil(probes.length / 3 / GW)
const gatherTarget = new THREE.WebGLRenderTarget(GW, GH)
const gatherGeometry = new THREE.BufferGeometry()
gatherGeometry.setAttribute('position', new THREE.Float32BufferAttribute(probes, 3))
gatherGeometry.setAttribute('slot', new THREE.Float32BufferAttribute(Array.from({ length: probes.length / 3 }, (_, i) => i), 1))
const gather = new THREE.Points(gatherGeometry, new THREE.ShaderMaterial({
  uniforms: { depth: { value: sceneTarget.depthTexture }, grid: { value: new THREE.Vector2(GW, GH) } },
  depthTest: false,
  depthWrite: false,
  blending: THREE.NoBlending,
  vertexShader: `attribute float slot; uniform vec2 grid; varying vec3 at;
    void main(){
      vec4 c = projectionMatrix * viewMatrix * vec4(position, 1.0);
      at = c.xyz / c.w * 0.5 + 0.5;
      vec2 cell = vec2(mod(slot, grid.x), floor(slot / grid.x));
      gl_Position = vec4((cell + 0.5) / grid * 2.0 - 1.0, 0.0, 1.0);
      gl_PointSize = 1.0; }`,
  // hidden: encode occlusion depth gap in 0..80 yd when the scene is over 1.5 yd nearer than the probe
  fragmentShader: `uniform sampler2D depth; varying vec3 at;
    void main(){
      bool on = all(greaterThan(at.xy, vec2(0.0))) && all(lessThan(at.xy, vec2(1.0)));
      float gap = (at.z - texture2D(depth, at.xy).r) * 10000.0;
      gl_FragColor = vec4(on && gap > 1.5 ? clamp(gap / 80.0, 1.0 / 255.0, 1.0) : 0.0, 0.0, 0.0, 1.0); }`,
}))
gather.frustumCulled = false
const gatherScene = new THREE.Scene()
gatherScene.add(gather)
let hidden: Uint8Array = new Uint8Array(GW * GH * 4), reading = false
const buryDepth = (i: number | undefined): number => (i === undefined ? 0 : (hidden[i * 4]! / 255) * 80)
const behind = (i: number | undefined): boolean => i !== undefined && hidden[i * 4]! > 0
const ROUTE_ALPHA = 0.8, BURY_HIDE = 22, GHOST_HIDE = 25
function readHidden(): void {
  if (reading) return
  reading = true
  renderer.readRenderTargetPixelsAsync(gatherTarget, 0, 0, GW, GH, new Uint8Array(GW * GH * 4)).then((b) => {
    reading = false
    const next = b as Uint8Array
    if (next.some((x, i) => x !== hidden[i])) ((hidden = next), req())
  }, () => (reading = false))
}
/** What stays bright while something is hovered or a stop is selected: that item, and its stop and spawn points. */
function keepSet(): Set<string> | null {
  const id = hoverId ?? selectedStop
  if (!id) return null
  const stop = allStops.find((s) => s.name === id || s.own.some((sp) => `spawn${sp.guid}` === id))
  return new Set([id, ...(stop ? [stop.name, ...stop.own.map((sp) => `spawn${sp.guid}`)] : [])])
}
type Pt = [number, number, number, number] // u, h, v, line
const variantMainPoints = new Map<string, Pt[]>()
for (const [name, v] of Object.entries(route.variants)) {
  variantMainPoints.set(name, v.lines.filter((l) => !l.side).flatMap((l, k) => l.h.map((h, i) => [l.at[i * 2]!, h, l.at[i * 2 + 1]!, k] as Pt)))
}
/** The walked leg into a stop: O(1) slice of the active variant's precomputed main-line points using stop.atVertex. */
function leg(name: string, stops: (typeof allStops)[number][]): Pt[] {
  const vName = activeVariantName()
  const path = variantMainPoints.get(vName) ?? []
  const target = stops.find((s) => s.name === name)
  const end = target?.atVertex[vName]
  if (end === undefined || !path.length) return []
  let from = 0
  for (const s of stops) {
    const idx = s.atVertex[vName]
    if (idx !== undefined && idx < end && idx > from) from = idx
  }
  return path.slice(from, end + 1)
}

const author = import.meta.env.DEV || new URLSearchParams(location.search).has('author')
  ? createAuthorHelper({
      map: MAP,
      camera,
      pickTargets: () => [d.buildings, d.ground],
      maxVisibleY: () => Math.min(uniforms.cut.value, uniforms.roof.value),
      project: proj,
      redraw: req,
    })
  : null

let pruneOrphans = !import.meta.env.DEV || localStorage.getItem('devPruneOrphans') !== '0'
let pruneHover = !import.meta.env.DEV || localStorage.getItem('devPruneHover') !== '0'
let pruneCutout = !import.meta.env.DEV || localStorage.getItem('devPruneCutout') !== '0'
let plateauCaps = !import.meta.env.DEV || localStorage.getItem('devPlateauCaps') !== '0'
let spotlightOn = !import.meta.env.DEV || localStorage.getItem('devSpotlightSlice') !== '0'
function draw(): void {
  place()
  // synthetic dev floors (and floor ids past the 23 mask bits) have no baked masks
  const maskOk = !(state.floor >= 0 && !route.floors?.length) && state.floor < 23
  uniforms.orphanOn.value = maskOk && pruneOrphans ? 1 : 0
  uniforms.hoverOn.value = maskOk && pruneHover ? 1 : 0
  uniforms.cutoutOn.value = maskOk && pruneCutout ? 1 : 0
  uniforms.plateauOn.value = plateauCaps ? 1 : 0
  uniforms.spotOn.value = spotlightOn && d.spotlight ? 1 : 0
  uniforms.spotLayer.value = !d.spotlight || state.floor < 0 || !route.floors?.length ? 0 : Math.min(state.floor + 1, d.spotlight.views - 1)
  uniforms.viewBit.value = Math.pow(2, state.floor < 0 ? 0 : state.floor + 1)
  const b = band(), t = Math.min(1, (performance.now() - fade.at) / FADE_MS), ghost = fade.from + (fade.to - fade.from) * t
  if (t < 1) req()
  const cut = topCut, roof = b.hi + ROOF, [u0, v0, u1, v1] = b.box
  uniforms.cut.value = cut
  uniforms.roof.value = Math.min(roof, 1e9)
  uniforms.below.value = Math.max(b.lo - 1, -1e9)
  uniforms.ghost.value = ghost
  uniforms.box.value.set(u0, v0, u1, v1)
  ;(edgeQuad.material as THREE.ShaderMaterial).uniforms.slab!.value = EDGES && uniforms.polish.value > 0.5 ? Math.min(7, 1.8 * cam.zoom * Math.sin(cam.tilt)) : 0
  floorA = (h: number, u: number, v: number): number => {
    if (h > cut) return 0
    if (u < u0 || u > u1 || v < v0 || v > v1) return ghost
    return h > roof ? 0 : h < b.lo - 1 ? ghost : 1
  }
  const onDeck = (h: number, u: number, v: number): boolean => floorA(h, u, v) > 0
  const selected = route.variants[activeVariantName()]?.stopOrder ?? fullStops.map((s) => s.name)
  const stops = allStops.filter((s) => fullStopNames.has(s.name) || selected.includes(s.name))
  const keep = keepSet(), fo = (id: string): number => (!keep || keep.has(id) ? 1 : 0.25)
  const legPts = selectedStop ? leg(selectedStop, stops.filter((s) => selected.includes(s.name))) : []
  if (legPts.length > 1) {
    const us = legPts.map((p) => p[0]), vs = legPts.map((p) => p[2])
    uniforms.focus.value.set(Math.min(...us) - 20, Math.min(...vs) - 20, Math.max(...us) + 20, Math.max(...vs) + 20)
  } else uniforms.focus.value.set(-1e9, -1e9, 1e9, 1e9)
  renderer.setRenderTarget(sceneTarget)
  renderer.render(scene, camera)
  renderer.setRenderTarget(gatherTarget)
  renderer.render(gatherScene, camera)
  renderer.setRenderTarget(null)
  edgeQuad.render(renderer)
  readHidden()
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, W, H)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  hits = []

  const routeA = (keep ? 0.25 : 1) * ROUTE_ALPHA
  // a focused stop keeps its own level of the route bright (BRD's two levels split at deck)
  const focusStop = keep && MAP === 230 ? allStops.find((s) => keep.has(s.name)) : undefined
  const focusBand = focusStop ? focusStop.h < deck : null
  ctx.globalAlpha = routeA
  if (state.showRoute) {
    // runs of one style, so dashes stay continuous
    // gather the runs, then draw lowest first so upper paths cross over lower ones
    const runs: { s: string; points: [number, number][]; h: number }[] = []
    const activeWing = state.area >= 0 ? areas[state.area]?.wing : undefined
    for (const l of activeLines()) {
      if (activeWing && l.wing && l.wing !== activeWing) continue
      const first = lineProbe.get(l), seen = (k: number): boolean => first === undefined || !behind(first + k - 1) || !behind(first + k)
      const deeplyBuried = (k: number): boolean => first !== undefined && buryDepth(first + k - 1) > BURY_HIDE && buryDepth(first + k) > BURY_HIDE
      const style = (k: number): string => {
        const mid = (l.h[k - 1]! + l.h[k]!) / 2, mu = (l.at[k * 2 - 2]! + l.at[k * 2]!) / 2, mv = (l.at[k * 2 - 1]! + l.at[k * 2 + 1]!) / 2
        if (!onDeck(mid, mu, mv)) return 'hidden'
        if (floorA(mid, mu, mv) < 1) return b.lo - 1 - mid > GHOST_HIDE ? 'hidden' : 'ghost'
        if (deeplyBuried(k)) return 'hidden'
        const base = routeSegmentStyle(l, k, MAP === 230 && mid < deck)
        if (base === 'lava' || base === 'gap') return base
        if (base === 'side') return seen(k) ? base : 'side-behind'
        const c0 = l.cover[k - 1], c1 = l.cover[k]
        if ((c0 !== null && c0 !== undefined && c0 <= cut && c1 !== null && c1 !== undefined && c1 <= cut) || ((l.flags[k - 1] ?? 0) & SegFlag.Crossing) !== 0) return `${base}-under`
        return seen(k) ? base : `${base}-behind`
      }
      let k = 1
      while (k < l.h.length) {
        const s = style(k), run = [k - 1]
        while (k < l.h.length && style(k) === s) run.push(k++)
        if (s === 'hidden' || (s === 'side' && state.simplify)) continue
        if (s === 'ghost' && l.side && state.simplify) continue
        runs.push({ s, points: run.map((i) => proj(l.at[i * 2]!, l.h[i]! + 0.3, l.at[i * 2 + 1]!)), h: run.reduce((sum, i) => sum + l.h[i]!, 0) / run.length })
      }
    }
    for (const { s: style, points, h } of runs.sort((a, b) => a.h - b.h)) {
      const ghostFade = style === 'ghost' ? Math.min(1, ghost * 1.15) * (b.lo > -1e8 ? Math.exp(-Math.max(0, b.lo - 1 - h) * 0.035) : 1) : ghost
      drawRouteRun(ctx, points, style, {
        alpha: focusBand === null ? routeA : ((h < deck) === focusBand ? 1 : 0.25) * ROUTE_ALPHA,
        ghost: ghostFade,
        bold: state.floor >= 0 || state.area >= 0,
        arrows: MAP === 230,
      })
    }
    ctx.setLineDash([])
    ctx.globalAlpha = 1
    if (legPts.length > 1) {
      ctx.save()
      ctx.shadowColor = C.mauve
      ctx.shadowBlur = 8
      ctx.strokeStyle = C.mauve
      ctx.lineWidth = 4.5
      ctx.beginPath()
      legPts.forEach(([u, h, v, k], i) => {
        const [x, y] = proj(u, h + 0.3, v)
        i && legPts[i - 1]![3] === k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)
      })
      ctx.stroke()
      ctx.restore()
    }
  }

  const start = fullLines[0]!
  if (start.h[0]! <= cut) {
    ctx.globalAlpha = routeA
    const [x, y] = proj(start.at[0]!, start.h[0]! + 0.6, start.at[1]!)
    ctx.beginPath()
    ctx.arc(x, y, 8, 0, Math.PI * 2)
    ctx.fillStyle = '#a6e3a1'
    ctx.fill()
    label('Entrance', x + 12, y + 4, '#a6e3a1')
  }

  const showNormal = state.normal && !state.simplify, showElite = state.elite && !state.simplify
  if (showNormal || showElite) {
    const radius = Math.min(6, Math.max(3, cam.zoom * 2))
    // mobs fade in with zoom (pixels a yard): elites first, normal trash later
    const ramp = (lo: number, hi: number): number => Math.min(1, Math.max(0, (cam.zoom - lo) / (hi - lo)))
    const eliteIn = ramp(1.5, 2.5), normalIn = ramp(2.5, 4)
    const blips: { id: string; x: number; y: number; a: number; n: number; members: Spawn[] }[] = []
    for (const [packId, pack] of packs) {
      const visible = pack.filter((s) => onDeck(s.z, s.u, s.v) && (s.rank.includes('elite') ? showElite : showNormal))
      if (!visible.length) continue
      const projected = visible.map((s) => proj(s.u, s.z + 0.4, s.v))
      const x = projected.reduce((sum, p) => sum + p[0], 0) / visible.length
      const y = projected.reduce((sum, p) => sum + p[1], 0) / visible.length
      const id = visible.length > 1 ? `pack${packId}` : `t${visible[0]!.guid}`, a = floorA(visible[0]!.z, visible[0]!.u, visible[0]!.v)
      // zoomed out: fold into a nearby badge of the same dimming
      const near = cam.zoom < 2.5 ? blips.find((b) => b.a === a && Math.hypot(b.x - x, b.y - y) < 18) : undefined
      if (!near) {
        blips.push({ id, x, y, a, n: 1, members: visible })
        continue
      }
      const all = near.members.length + visible.length
      near.x = (near.x * near.members.length + x * visible.length) / all
      near.y = (near.y * near.members.length + y * visible.length) / all
      near.id += `+${id}`
      near.n++
      near.members = [...near.members, ...visible]
    }
    for (const { id, x, y, a, n, members } of blips) {
      const elite = members.some((s) => s.rank.includes('elite'))
      const zoomIn = elite ? eliteIn : normalIn, live = a === 1 && zoomIn > 0.5
      if (!zoomIn) continue
      ctx.globalAlpha = a * (elite ? 1 : 0.45) * fo(id) * zoomIn * (members.every((m) => behind(spawnProbe.get(m.guid))) ? 0.4 : 1)
      if (members.length > 1) {
        const composition = new Map<string, number>()
        for (const s of members) composition.set(s.name, (composition.get(s.name) ?? 0) + 1)
        const col = elite ? C.yellow : C.o2
        badge(x, y, members.length, 9, col)
        if (live) hits.push({ x, y, r: 13, pri: 2, id, tip: { title: `${members.length} mobs · ${n > 1 ? `${n} nearby groups` : 'linked pack'}`, color: col, line1: [...composition].map(([name, count]) => `${count} × ${name}`).join(' · '), line2: n > 1 ? 'Zoom in to split' : 'CMaNGOS Classic reference' } })
        continue
      }
      const t = members[0]!, col = rankColor(t.rank), r = radius * (elite ? 1 : 0.6)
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
      if (live) hits.push({ x, y, r: radius + 3, pri: 1, id, tip: { title: t.name, color: col, line1: `Lv ${lv} · ${rankLabel(t.rank)}`, line2: `Source: Classic reference · ${t.verified ? 'Verified' : 'Unverified'}` } })
    }
    ctx.globalAlpha = 1
  }

  const labels: { left: number; right: number; y: number }[] = []
  for (const s of [...stops].sort((a, b) => a.h - b.h)) {
    if (!onDeck(s.h, s.u, s.v)) continue
    const number = selected.indexOf(s.name) + 1
    const a = floorA(s.h, s.u, s.v)
    const [x, y] = proj(s.u, s.h + 0.6, s.v)
    for (const sp of state.spawnPoints && !state.simplify ? s.own : []) {
      if (!onDeck(sp.z, sp.u, sp.v)) continue
      ctx.globalAlpha = a * fo(`spawn${sp.guid}`) * (behind(spawnProbe.get(sp.guid)) ? 0.4 : 1)
      const [px, py] = proj(sp.u, sp.z + 0.6, sp.v)
      if (Math.hypot(px - x, py - y) <= 16) continue
      if (keep?.has(s.name)) {
        // leader lines only for the focused stop: drawn for all, they cut across the whole map
        ctx.beginPath()
        ctx.moveTo(px, py)
        ctx.lineTo(x, y)
        ctx.setLineDash([3, 3])
        ctx.strokeStyle = C.flamingo
        ctx.lineWidth = 1.2
        ctx.stroke()
        ctx.setLineDash([])
      }
      ctx.fillStyle = C.mantle
      ctx.fillRect(px - 5, py - 5, 10, 10)
      ctx.strokeStyle = C.flamingo
      ctx.lineWidth = 1.5
      ctx.strokeRect(px - 5, py - 5, 10, 10)
      ctx.beginPath()
      ctx.arc(px, py, 1.6, 0, Math.PI * 2)
      ctx.fillStyle = C.flamingo
      ctx.fill()
      if (a === 1) hits.push({ x: px, y: py, r: 9, pri: 2, id: `spawn${sp.guid}`, tip: { title: `${s.name} — spawn`, color: C.flamingo, line1: 'Classic reference spawn', line2: number && state.showRoute ? `Linked to stop ${number}` : '' } })
    }
    const col = ROLE[s.role]?.color ?? C.mauve
    ctx.globalAlpha = a * fo(s.name) * (behind(stopProbe.get(s.name)) ? 0.4 : 1)
    ctx.save()
    ctx.shadowColor = col
    ctx.shadowBlur = 12
    ctx.beginPath()
    ctx.arc(x, y, 11, 0, Math.PI * 2)
    ctx.fillStyle = C.mantle
    ctx.fill()
    ctx.restore()
    // one marker: the stop number on a disc in the role's colour; the role icon only when there is no number
    if (state.showRoute && number) badge(x, y, number, 11, col)
    else {
      ctx.beginPath()
      ctx.arc(x, y, 11, 0, Math.PI * 2)
      ctx.strokeStyle = col
      ctx.lineWidth = 1.5
      ctx.stroke()
      icon(s.role, x, y, col)
    }
    if (selectedStop === s.name) {
      ctx.beginPath()
      ctx.arc(x, y, 15, 0, Math.PI * 2)
      ctx.strokeStyle = col
      ctx.lineWidth = 2
      ctx.stroke()
    }
    ctx.globalAlpha = a * fo(s.name) // the label stays readable when the stop is behind a wall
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
    if (a === 1)
      hits.push({ x, y, r: 13, pri: 3, id: s.name, tip: { title: s.name, color: col, line1: s.role === 'objective' ? 'Turn in Ironfel for the Shadowforge Key' : `${ROLE[s.role]?.label ?? s.role} · Lv ${s.lvl}`, line2: [state.showRoute && number ? `Stop ${number}` : '', note].filter(Boolean).join(' · ') } })
  }
  // things to use on the way (Classic DB game object positions)
  for (const m of state.showRoute ? marks : []) {
    if (!onDeck(m.h, m.u, m.v)) continue
    const [x, y] = proj(m.u, m.h + 0.6, m.v)
    ctx.globalAlpha = fo(m.name)
    ctx.beginPath()
    ctx.moveTo(x, y - 10), ctx.lineTo(x + 10, y), ctx.lineTo(x, y + 10), ctx.lineTo(x - 10, y), ctx.closePath()
    ctx.fillStyle = C.mantle
    ctx.fill()
    ctx.strokeStyle = C.yellow
    ctx.lineWidth = 1.5
    ctx.stroke()
    ctx.font = `700 12px ${FONT}`
    ctx.fillStyle = C.yellow
    ctx.textAlign = 'center'
    ctx.fillText('!', x, y + 4)
    ctx.textAlign = 'left'
    hits.push({ x, y, r: 12, pri: 3, id: m.name, tip: { title: m.name, color: C.yellow, line1: m.line1, line2: m.line2 } })
  }
  author?.drawOverlay(ctx)
  ctx.globalAlpha = 1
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

function pick(mx: number, my: number): Hit | null {
  let best: Hit | null = null, bd = Infinity
  for (const h of hits) {
    const dd = Math.hypot(h.x - mx, h.y - my)
    if (dd <= h.r && h.pri * 100 - dd > (best ? best.pri * 100 - bd : -Infinity)) ((best = h), (bd = dd))
  }
  return best
}
function hover(mx: number, my: number): void {
  const best = pick(mx, my)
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
let drag: { mode: 'pan' | 'orbit'; x: number; y: number } | null = null, down = { x: 0, y: 0 }
ui.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 && e.button !== 2) return
  e.preventDefault()
  ui.setPointerCapture(e.pointerId)
  drag = { mode: e.button === 2 || e.shiftKey ? 'orbit' : 'pan', x: e.offsetX, y: e.offsetY }
  down = { x: e.offsetX, y: e.offsetY }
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
  if (Math.hypot(e.offsetX - down.x, e.offsetY - down.y) > 4) return // a drag, not a click
  if (author?.handleClick(e.offsetX, e.offsetY, W, H, e.altKey)) return
  if (e instanceof PointerEvent && e.pointerType === 'touch') hover(e.offsetX, e.offsetY)
  const id = pick(e.offsetX, e.offsetY)?.id
  selectedStop = id && allStops.some((s) => s.name === id) && selectedStop !== id ? id : null
  req()
})
addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && selectedStop) ((selectedStop = null), req())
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
d.props.visible = false
onChange('showProps', (el) => (d.props.visible = el.checked))
onChange('showWalls', (el) => {
  uniforms.walls.value = el.checked ? 1 : 0
  // with the basin walls gone the outlines would trace the holes under the liquids: let liquids give the depth instead
  d.group.traverse((o) => {
    const m = (o as THREE.Mesh).material
    for (const x of Array.isArray(m) ? m : m ? [m] : []) if ((x as THREE.ShaderMaterial).uniforms?.opacity) x.depthWrite = !el.checked
  })
})
onChange('showNormal', (el) => (state.normal = el.checked))
onChange('showElite', (el) => (state.elite = el.checked))
onChange('showSpawns', (el) => (state.spawnPoints = el.checked))
onChange('simplify', (el) => (state.simplify = el.checked))
// the floor bar: arrows step through the wings (All first), the layers button opens the grouped floor list
const floorSelect = $<HTMLSelectElement>('floor')
const setView = (area: number, floor: number): void => {
  const was = state.floor >= 0 || state.area >= 0
  state.floor = floor
  state.area = floor >= 0 ? areas.indexOf(floors[floor]!.area) : area
  floorSelect.value = String(floor)
  if (floor < 0 && area >= 0) floorSelect.selectedIndex = -1
  ;($<HTMLButtonElement>('floor-prev')).disabled = state.area <= -1
  ;($<HTMLButtonElement>('floor-next')).disabled = state.area >= areas.length - 1
  const wing = areas[state.area]?.name, f = floors[floor]
  const name = f && f.area.floors.length > 1 ? f.name : ''
  $('floor-label').innerHTML = wing ? `<b>${wing}</b>${name ? ` · ${name}` : ''}` : `<b>${f?.name ?? 'All floors'}</b>`
  // the chosen floor's number in its wing (the whole map's when it has no wings), counted from the bottom
  const own = floors.filter((x) => x.area === f?.area)
  $('floor-chips').textContent = f ? `${own.length - f.i}F` : ''
  $('floor-chips').title = f?.label ?? ''
  const on = state.floor >= 0 || state.area >= 0, target = !on ? 1 : state.others === 'hidden' ? 0 : GHOST
  if (was !== on || fade.to !== target || on) Object.assign(fade, { from: was ? fade.to : 1, to: target, at: performance.now() })
  hoverId = null
  hideTip()
  req()
}
const setFloor = (i: number): void => setView(state.area, i)
const applyFloors = (raw: NonNullable<PrecomputedRoute['floors']>): void => {
  FLOOR_AREAS = raw.map((a) => ({ ...a, floors: a.floors.map((f) => ({ name: f.name, lo: f.lo ?? -Infinity, hi: f.hi ?? Infinity })) }))
  floors = FLOOR_AREAS.flatMap((a) => a.floors.map((f, i) => ({ ...f, area: a, i, label: !a.name || a.floors.length === 1 ? f.name : `${a.name} · ${f.name}` })))
  areas = FLOOR_AREAS.filter((a) => a.name)
  floorSelect.replaceChildren(new Option('All floors', '-1'), document.createElement('hr'))
  for (const a of FLOOR_AREAS) {
    const opts = floors.flatMap((f, i) => (f.area === a ? [new Option(f.name, String(i))] : []))
    if (!a.name || opts.length === 1) {
      floorSelect.append(...opts)
      continue
    }
    const group = document.createElement('optgroup')
    group.label = a.name
    group.append(...opts)
    floorSelect.append(group)
  }
  $('floor-bar').hidden = !floors.length
  for (const id of ['floor-prev', 'floor-next']) $(id).hidden = !areas.length
  setView(-1, -1)
}
// browsers restore form values on reload: start from the defaults instead
$<HTMLSelectElement>('other-floors').value = state.others
$<HTMLInputElement>('adjacent').checked = state.adjacent
applyFloors(route.floors ?? [])
if (import.meta.env.DEV) {
  const devFloors = (): NonNullable<PrecomputedRoute['floors']> => {
    const hs = routeLines.flatMap((l) => l.h)
    for (const gap of [10, 4, 1]) {
      const bands = stackBands(hs, gap)
      if (bands.length) return [{ name: '', floors: bands }]
    }
    return []
  }
  let force = localStorage.getItem('devForceFloors') !== '0'
  if (force && !route.floors?.length) applyFloors(devFloors())
  const toggle = document.createElement('label')
  toggle.className = 'check'
  toggle.innerHTML = `<input type="checkbox"${force ? ' checked' : ''}><span>Force floors (dev)</span>`
  toggle.querySelector('input')!.addEventListener('change', (e) => {
    force = (e.target as HTMLInputElement).checked
    localStorage.setItem('devForceFloors', force ? '1' : '0')
    if (!route.floors?.length) applyFloors(force ? devFloors() : [])
  })
  const polishOn = localStorage.getItem('devSlicePolish') !== '0'
  uniforms.polish.value = polishOn ? 1 : 0
  const polishToggle = document.createElement('label')
  polishToggle.className = 'check'
  polishToggle.innerHTML = `<input type="checkbox"${polishOn ? ' checked' : ''}><span>Slice polish (dev)</span>`
  polishToggle.querySelector('input')!.addEventListener('change', (e) => {
    const on = (e.target as HTMLInputElement).checked
    localStorage.setItem('devSlicePolish', on ? '1' : '0')
    uniforms.polish.value = on ? 1 : 0
    req()
  })
  const hideTexOn = localStorage.getItem('devHideTextures') === '1'
  const hideTexToggle = document.createElement('label')
  hideTexToggle.className = 'check'
  hideTexToggle.innerHTML = `<input type="checkbox"${hideTexOn ? ' checked' : ''}><span>Hide listed textures (dev)</span>`
  hideTexToggle.querySelector('input')!.addEventListener('change', (e) => {
    localStorage.setItem('devHideTextures', (e.target as HTMLInputElement).checked ? '1' : '0')
    location.reload()
  })
  const devCheck = (label: string, on: boolean, set: (v: boolean) => void, key: string): HTMLLabelElement => {
    const el = document.createElement('label')
    el.className = 'check'
    el.innerHTML = `<input type="checkbox"${on ? ' checked' : ''}><span>${label}</span>`
    el.querySelector('input')!.addEventListener('change', (e) => {
      const v = (e.target as HTMLInputElement).checked
      set(v)
      localStorage.setItem(key, v ? '1' : '0')
      req()
    })
    return el
  }
  const hoverToggle = devCheck('Prune hovering pieces (dev)', pruneHover, (v) => (pruneHover = v), 'devPruneHover')
  const cutoutToggle = devCheck('Prune hanging cutouts (dev)', pruneCutout, (v) => (pruneCutout = v), 'devPruneCutout')
  const plateauToggle = devCheck('Plateau caps (dev)', plateauCaps, (v) => (plateauCaps = v), 'devPlateauCaps')
  const spotToggle = devCheck('Spotlight slice (dev)', spotlightOn, (v) => (spotlightOn = v), 'devSpotlightSlice')
  const pruneToggle = document.createElement('label')
  pruneToggle.className = 'check'
  pruneToggle.innerHTML = `<input type="checkbox"${pruneOrphans ? ' checked' : ''}><span>Prune orphans (dev)</span>`
  pruneToggle.querySelector('input')!.addEventListener('change', (e) => {
    pruneOrphans = (e.target as HTMLInputElement).checked
    localStorage.setItem('devPruneOrphans', pruneOrphans ? '1' : '0')
    req()
  })
  // dev only: tune the faded floors' strength live
  const row = document.createElement('label')
  row.innerHTML = `<span>Fade strength (dev): <output>${GHOST}</output></span><input type="range" min="0" max="1" step="0.05" value="${GHOST}">`
  $('adjacent').parentElement!.after(toggle, polishToggle, hideTexToggle, pruneToggle, hoverToggle, cutoutToggle, plateauToggle, spotToggle, row)
  row.querySelector('input')!.addEventListener('input', (e) => {
    GHOST = Number((e.target as HTMLInputElement).value)
    row.querySelector('output')!.textContent = String(GHOST)
    if ((state.floor >= 0 || state.area >= 0) && state.others === 'faded') Object.assign(fade, { from: GHOST, to: GHOST, at: 0 })
    req()
  })
}
floorSelect.addEventListener('change', () => setFloor(Number(floorSelect.value)))
$('floor-prev').addEventListener('click', () => setView(state.area - 1, -1))
$('floor-next').addEventListener('click', () => setView(state.area + 1, -1))
onChange('other-floors', (el) => ((state.others = el.value), setFloor(state.floor)))
onChange('adjacent', (el) => (state.adjacent = el.checked))
onChange('route-choice', () => {
  selectedStop = null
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
  sceneTarget.setSize(W * dpr, H * dpr)
  ;(edgeQuad.material as THREE.ShaderMaterial).uniforms.px!.value.set(1 / W, 1 / H) // one CSS pixel
  ui.width = Math.round(W * dpr)
  ui.height = Math.round(H * dpr)
  if (!framed) (resetCam(), (framed = true))
  draw()
}).observe(wrap)
document.fonts?.ready.then(req)
