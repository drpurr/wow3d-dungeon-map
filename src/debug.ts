// Bare export check (plan A6/B6): the meshes only, colored by height, straight down or tilted.
// ?tilt=<deg from straight down>&turn=<deg>&ground=0&props=0&route=0&zoom=<scale>&cx=<u>&cz=<v>
import * as THREE from 'three'
import { loadDungeon } from './scene'
import { SegFlag, type PrecomputedRoute } from '../build/router/types'

const q = new URLSearchParams(location.search)
const num = (k: string, d: number): number => (q.has(k) ? Number(q.get(k)) : d)
const map = num('map', 36)

const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })
renderer.setSize(innerWidth, innerHeight)
document.body.append(renderer.domElement)
const scene = new THREE.Scene()

const lo = { value: 0 }, hi = { value: 100 }, cut = { value: num('cut', 1e9) }
const material = new THREE.ShaderMaterial({
  uniforms: { lo, hi, cut },
  side: THREE.DoubleSide,
  vertexShader: `varying float h; varying vec3 n; varying vec3 n0;
    void main(){ n0 = normal; vec4 w = modelMatrix * vec4(position,1.0); h = w.y; n = normalize(mat3(modelMatrix) * normal); gl_Position = projectionMatrix * viewMatrix * w; }`,
  fragmentShader: `uniform float lo, hi, cut; varying float h; varying vec3 n; varying vec3 n0;
    void main(){ float t = clamp((h-lo)/(hi-lo),0.0,1.0); vec3 c = mix(vec3(0.15,0.25,0.9), vec3(1.0,0.85,0.2), t);
    if (t > 0.5) c = mix(vec3(0.2,0.8,0.3), vec3(1.0,0.3,0.2), (t-0.5)*2.0); else c = mix(vec3(0.15,0.25,0.9), vec3(0.2,0.8,0.3), t*2.0);
    if (h > cut) discard;
    #ifdef OPEN
    if (n0.y < -0.25) discard;
    #endif
    float l = 0.45 + 0.55*abs(normalize(n).y); gl_FragColor = vec4(c*l,1.0); }`,
})

const open = material.clone()
open.defines = { OPEN: '' }
const d = await loadDungeon(map, (p) => (p.open && num('open', 1) === 1 ? open : material), null)
d.props.visible = num('props', 1) === 1
d.ground.visible = num('ground', 1) === 1
scene.add(d.group)
const box = d.box, size = box.getSize(new THREE.Vector3()), mid = box.getCenter(new THREE.Vector3())
lo.value = num('lo', box.min.y)
if (q.has('cx')) mid.x = num('cx', mid.x)
if (q.has('cz')) mid.z = num('cz', mid.z)

const route = (await (await fetch(`./data/i${map}/route.json`)).json()) as PrecomputedRoute
const lines = route.variants.full?.lines ?? Object.values(route.variants)[0]?.lines ?? []
if (!q.has('cut')) cut.value = route.top + 12 // shell cut over the highest walked floor
hi.value = num('hi', Math.min(box.max.y, cut.value))
if (num('route', 1) === 1) {
  for (const l of lines) {
    for (let k = 1; k < l.h.length; k++) {
      const gap = ((l.flags[k - 1] ?? 0) & SegFlag.Gap) !== 0
      const pts = [k - 1, k].map((i) => new THREE.Vector3(l.at[i * 2]!, l.h[i]! + 1, l.at[i * 2 + 1]!))
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: gap ? 0xff8800 : l.side ? 0xff66ff : 0xffffff, depthTest: num('xray', 0) === 0 }))
      line.renderOrder = 2
      scene.add(line)
    }
  }
  for (const st of route.stops) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(2.5), new THREE.MeshBasicMaterial({ color: 0xff0000, depthTest: num('xray', 0) === 0 }))
    m.position.set(st.u, st.h + 1, st.v)
    m.renderOrder = 3
    scene.add(m)
  }
}
if (num('spawns', 0) === 1) {
  const spawns = (await (await fetch(`./data/i${map}/spawns.json`)).json()) as { u: number; v: number; z: number }[]
  for (const sp of spawns) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(1.2), new THREE.MeshBasicMaterial({ color: 0x00ffff }))
    m.position.set(sp.u, sp.z + 1, sp.v)
    scene.add(m)
  }
}

const span = Math.max(size.x, size.z) / num('zoom', 1)
const aspect = innerWidth / innerHeight
const camera = new THREE.OrthographicCamera((-span / 2) * aspect, (span / 2) * aspect, span / 2, -span / 2, -5000, 5000)
const tilt = THREE.MathUtils.degToRad(num('tilt', 0)), turn = THREE.MathUtils.degToRad(num('turn', 0))
// north (-z) up on screen when not turned
const dir = new THREE.Vector3(Math.sin(tilt) * Math.sin(turn), Math.cos(tilt), Math.sin(tilt) * Math.cos(turn))
camera.position.copy(mid).addScaledVector(dir, 1000)
camera.up.set(0, 0, -1)
if (tilt > 0) camera.up.set(0, 1, 0)
camera.lookAt(mid)
renderer.render(scene, camera)
document.title = `ready ${box.min.toArray().map(Math.round)} ${box.max.toArray().map(Math.round)} b${d.buildings.children.length} p${d.props.children.length} g${d.ground.children.length}`
