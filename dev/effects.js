// dev/effects.js — effects inside the real maps (buildMap), with the real monster model. Not part of the game.
// ?map=hospital|lab|overgrown&room=icu-ward&quality=high|low&clean=1&cam=x,y,z,yawDeg,pitchDeg
// ?view=exit (camera across the door, 6 m away)  ?view=exit15 (15 m away)
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { buildMap } from '../src/world/buildMap.js'
import { createEffects } from '../src/effects/index.js'

const $ = (id) => document.getElementById(id)
const params = new URLSearchParams(location.search)
const MAP_ID = params.get('map') || 'hospital'
const ROOM_ID = params.get('room') || 'icu-ward'
let quality = params.get('quality') || 'high'
if (params.get('clean') === '1') document.documentElement.classList.add('clean')
if (params.get('clean') === '1') { $('panel').style.display = 'none'; $('stats').style.display = 'none' }

const renderer = new THREE.WebGLRenderer({ canvas: $('c'), antialias: false, preserveDrawingBuffer: true })
renderer.setPixelRatio(1)
renderer.setSize(window.innerWidth, window.innerHeight, false)
renderer.toneMapping = THREE.ACESFilmicToneMapping
renderer.toneMappingExposure = 1.15
renderer.info.autoReset = false

const scene = new THREE.Scene()
scene.background = new THREE.Color(0x07090a)
scene.fog = new THREE.FogExp2(0x07090a, 0.022)
const camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.05, 120)

// Fill lights like the game's, plus the dev flashlight (not part of the game).
const ambient = new THREE.AmbientLight(0xb9d5ff, 0.3)
const hemi = new THREE.HemisphereLight(0x2244aa, 0x3d1500, 0.35)
const torch = new THREE.SpotLight(0xffe9c8, 14, 30, 0.42, 0.45, 1.2)
torch.visible = true
scene.add(ambient, hemi, torch, torch.target)

const state = {
    fear: 0.1, bpm: 65, matchProgress: 0.3, phasing: false, exitOpen: false,
    flashlight: true, coldRoom: 0, reducedFlashing: false, quality, movers: [], phasePos: null,
}
let fx = null
let map = null
let prey = null
let room = null
let moverT = 0
const movers = [{ x: 0, z: 0, speed: 0 }, { x: 0, z: 0, speed: 0 }]
let paused = false
let lastDraws = 0
let baseline = null
let loaded = false

const json = await fetch(`/shared/maps/${MAP_ID}.json`).then((r) => r.json())
map = buildMap(scene, json, { quality })
room = map.rooms.find((r) => r.name === ROOM_ID) || map.rooms[0]

// The level's lit materials (buildMap's baked-light patch) get our patches chained on top.
const lit = new Set()
scene.traverse((o) => {
    if (o.isMesh && o.material && o.material.isMeshLambertMaterial && o.material.customProgramCacheKey) lit.add(o.material)
})

// The monster: the real model from public/models, scaled to about 1.9 m.
const gltf = await new Promise((res, rej) => new GLTFLoader().load('/models/horror_monster.glb', res, undefined, rej))
prey = gltf.scene
{
    const box = new THREE.Box3().setFromObject(prey)
    const size = box.getSize(new THREE.Vector3())
    prey.scale.setScalar(1.9 / Math.max(size.y, 0.01))
    prey.updateMatrixWorld(true)
    const b2 = new THREE.Box3().setFromObject(prey)
    prey.position.set(room.x - 0.4, -b2.min.y, room.z - room.h * 0.12)
    prey.updateMatrixWorld(true)
}
scene.add(prey)
const preyBox = () => new THREE.Box3().setFromObject(prey)
const preyMats = []
prey.traverse((o) => {
    if (o.isMesh) {
        const m = Array.isArray(o.material) ? o.material[0] : o.material
        if (m && !preyMats.includes(m)) preyMats.push(m)
    }
})

// Seeds for the vein growth: floor corners of the room, its doors, and the heart if this is a heart room.
const seeds = []
{
    const hw = room.w / 2, hh = room.h / 2
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        seeds.push(new THREE.Vector3(room.x + sx * hw, 0.05, room.z + sz * hh))
        seeds.push(new THREE.Vector3(room.x + sx * hw, 2.3, room.z + sz * hh))
    }
    for (const d of json.doors || []) {
        if (d.a === room.name || d.b === room.name) seeds.push(new THREE.Vector3(d.x, 0.05, d.z))
    }
    if (/heart/.test(room.name)) seeds.push(new THREE.Vector3(room.x, 1.4, room.z))
}

// The door used for the exit scene: the first door of this room, facing into it.
const exitDoor = (json.doors || []).find((d) => d.a === room.name || d.b === room.name) || { x: room.x, z: room.z - room.h / 2, axis: 'z' }
const exitN = (() => {
    const cx = room.x, cz = room.z
    if (exitDoor.axis === 'z') return new THREE.Vector3(Math.sign(cx - exitDoor.x) || 1, 0, 0)
    return new THREE.Vector3(0, 0, Math.sign(cz - exitDoor.z) || 1)
})()
const exitPos = new THREE.Vector3(exitDoor.x, 0, exitDoor.z)

fx = createEffects({
    scene, camera, renderer, quality, reducedFlashing: false,
    exit: { position: exitPos.clone().addScaledVector(exitN, 0.02).setY(2.3), normal: exitN.clone(), steamPos: exitPos.clone().addScaledVector(exitN, 0.7), lampPos: exitPos.clone().add(new THREE.Vector3(0, 2.7, 0)).addScaledVector(exitN, 0.5) },
})
for (const m of lit) {
    fx.addVeinMaterial(m)
    fx.addPulseMaterial(m, 1)
    fx.addWetMaterial(m)
}
for (const m of preyMats) fx.addDissolveMaterial(m)
{
    const b = preyBox()
    fx.setDissolveBounds(b.min.y, b.max.y, b.getCenter(new THREE.Vector3()))
}
fx.setVeinSeeds(seeds)
fx.setLamps((map.roomLights || []).map((l) => l.position ?? l).filter(Boolean))
fx.setQuality(quality)
fx.warmup()

// Camera: the default is near the room's far side looking across it; cam= and view= override.
function placeCamera() {
    const v = params.get('view')
    const c = params.get('cam')
    if (c) {
        const [x, y, z, yaw, pitch] = c.split(',').map(Number)
        setCam({ x, y, z, yaw: yaw * Math.PI / 180, pitch: (pitch || 0) * Math.PI / 180 })
        return
    }
    if (v === 'exit' || v === 'exit15') {
        const dist = v === 'exit15' ? 15 : 6
        const p = exitPos.clone().addScaledVector(exitN, dist)
        p.y = 1.6
        const look = exitPos.clone().setY(1.6)
        const yaw = Math.atan2(-(look.x - p.x), -(look.z - p.z))
        setCam({ x: p.x, y: 1.6, z: p.z, yaw, pitch: 0 })
        return
    }
    setCam({ x: room.x, y: 1.6, z: room.z + room.h * 0.34, yaw: 0, pitch: -0.04 })
}
function setCam({ x, y, z, yaw, pitch }) {
    camera.position.set(x, y, z)
    camera.rotation.set(pitch, yaw, 0, 'YXZ')
}
placeCamera()

const readUI = () => {
    if (!$('fear')) return
    state.fear = +$('fear').value
    state.bpm = +$('bpm').value
    state.matchProgress = +$('match').value
    state.phasing = $('phasing').checked
    state.exitOpen = $('exitOpen').checked
    state.flashlight = $('flashlight').checked
    state.coldRoom = +$('cold').value
    state.reducedFlashing = $('reduced').checked
    state.quality = $('quality').value
}
const drawUI = () => {
    if (!$('fearV')) return
    $('fearV').textContent = (+$('fear').value).toFixed(2)
    $('bpmV').textContent = $('bpm').value
    $('matchV').textContent = (+$('match').value).toFixed(2)
    $('coldV').textContent = (+$('cold').value).toFixed(2)
}
const sliders = { fear: 'fearV', bpm: 'bpmV', match: 'matchV', cold: 'coldV' }
const sliderSet = (id, v) => { if ($(id)) $(id).value = v }

// Quality switch from the UI (the dev page only; the game passes quality to the manager on load)
$('quality') && ($('quality').value = quality)
$('quality') && ($('quality').onchange = () => {
    quality = $('quality').value
    state.quality = quality
    fx.setQuality(quality)
})

// Hunter's direction pulse and the blood trail, from the camera's point of view.
const hunterAt = (sign) => {
    const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0)
    fx.hunterPulse(right.multiplyScalar(sign).add(new THREE.Vector3(0, 0, -1)), 1)
}
// A net hit on the monster: the point on its side facing the camera.
function shootNet() {
    const b = preyBox()
    const c = b.getCenter(new THREE.Vector3())
    const toCam = camera.position.clone().sub(c).setY(0).normalize()
    const hit = new THREE.Vector3(c.x + toCam.x * (b.max.x - b.min.x) * 0.35, c.y + 0.1, c.z + toCam.z * (b.max.z - b.min.z) * 0.35)
    fx.netImpact(hit, toCam, c, Math.max((b.max.y - b.min.y) * 0.55, 0.9))
}
// A path of drops and smears across the floor in front of the monster.
function bloodPath() {
    const cx = room.x + 1.1, cz = room.z - room.h * 0.25
    for (let i = 0; i < 12; i++) {
        const t = i / 11
        const p = new THREE.Vector3(cx + Math.sin(t * 3.1) * 0.6 + (Math.random() - 0.5) * 0.25, 0, cz + t * 2.4 + (Math.random() - 0.5) * 0.2)
        const dir = i % 3 === 0 ? new THREE.Vector3(0, 0, 1) : null
        fx.bloodDrop(p, dir, 0.07 + Math.random() * 0.13)
    }
}

// Movers: two points that walk past the room (ripples on the wet floor).
function stepMovers(dt) {
    moverT += dt
    movers[0].x = room.x + Math.cos(moverT * 0.8) * room.w * 0.25
    movers[0].z = room.z + Math.sin(moverT * 0.8) * room.h * 0.2
    movers[0].speed = 2
    movers[1].x = room.x + room.w * 0.3 * Math.sin(moverT * 0.3)
    movers[1].z = room.z - room.h * 0.3
    movers[1].speed = 0
    state.movers = movers
}
// Heart rooms and the lamp positions from the map keep the torch and camera in sync.
function syncTorch() {
    torch.position.copy(camera.position)
    const fwd = new THREE.Vector3()
    camera.getWorldDirection(fwd)
    torch.target.position.copy(camera.position).addScaledVector(fwd, 10)
    torch.visible = state.flashlight
    ambient.intensity = state.flashlight ? 0.3 : 0.1
    hemi.intensity = state.flashlight ? 0.35 : 0.08
    state.phasePos = prey.position.clone().setY(1)
}

// One frame with a fixed step (for sequences and the flash probe).
function stepOnce(dt) {
    stepMovers(dt)
    syncTorch()
    fx.update(dt, state)
    renderer.info.reset()
    fx.render(scene, camera)
    lastDraws = renderer.info.render.calls
}

// Real-time loop
let last = performance.now()
function frame(now) {
    const dt = Math.min((now - last) / 1000, 0.05)
    last = now
    if (!paused) {
        readUI()
        drawUI()
        stepOnce(dt)
    }
    requestAnimationFrame(frame)
}
requestAnimationFrame(frame)
loaded = true

// ---- test hooks (used by scratchpad scripts) ----
const T = THREE
window.__fx = fx
window.__state = state
window.__renderer = renderer
window.__scene = scene
window.__camera = camera
window.__prey = prey
window.__map = map
window.__room = room
window.__ready = () => loaded
window.__draws = () => lastDraws
window.__pause = (on) => { paused = !!on }
window.__stepFrames = (n, dt = 1 / 60) => { for (let i = 0; i < n; i++) stepOnce(dt) }
window.__setup = (cfg = {}) => {
    paused = true
    const only = cfg.only ?? 'all'
    for (const n of ['heartbeat', 'veins', 'dust', 'breath', 'dissolve', 'net', 'blood', 'wet', 'exit', 'pulse', 'post']) {
        fx.setEnabled(n, only === 'all' || only.includes(n))
    }
    if (cfg.quality) { quality = cfg.quality; fx.setQuality(quality); state.quality = quality; if ($('quality')) $('quality').value = quality }
    Object.assign(state, {
        fear: cfg.fear ?? 0.1, bpm: cfg.bpm ?? 65, reducedFlashing: !!cfg.reduced,
        phasing: !!cfg.phasing, exitOpen: !!cfg.exitOpen, coldRoom: cfg.cold ?? 0,
        matchProgress: cfg.match ?? 0.3, flashlight: cfg.flash ?? true,
    })
    sliderSet('fear', state.fear); sliderSet('bpm', state.bpm); sliderSet('match', state.matchProgress); sliderSet('cold', state.coldRoom)
    if ($('phasing')) { $('phasing').checked = state.phasing; $('exitOpen').checked = state.exitOpen; $('flashlight').checked = state.flashlight; $('reduced').checked = state.reducedFlashing }
    if (cfg.view) placeCamera()
    if (cfg.cam) { const [x, y, z, yaw, pitch] = cfg.cam; setCam({ x, y, z, yaw: yaw * Math.PI / 180, pitch: (pitch || 0) * Math.PI / 180 }) }
    fx.setDissolveProgress(cfg.dissolve ?? null)   // null: follow the phase state
    drawUI()
    const settle = cfg.settle ?? 2
    for (let i = 0; i < Math.round(settle * 60); i++) stepOnce(1 / 60)
    if (cfg.trig?.includes('net')) shootNet()
    if (cfg.trig?.includes('blood')) bloodPath()
    if (cfg.trig?.includes('pulse')) hunterAt(1)
    return true
}
// Step (fixed 1/240 s) until the heartbeat is at the top of a beat.
window.__peakStep = () => {
    for (let i = 0; i < 240 * 3; i++) {
        stepOnce(1 / 240)
        if (fx.modules.heartbeat.value > 0.97) return true
    }
    return false
}
// Real GPU frame time: CPU submit plus gl.finish, averaged over n frames (includes GPU time).
window.__gpuMs = (n = 60) => {
    const gl = renderer.getContext()
    const t0 = performance.now()
    for (let i = 0; i < n; i++) { stepOnce(1 / 60); gl.finish() }
    return (performance.now() - t0) / n
}

// ---- flash probe: fixed 1/60 s steps, full-frame luminance, real GPU readback ----
window.__analyseFlashes = analyseFlashes
window.__flashProbe = (cfg = {}) => {
    const seconds = cfg.seconds ?? 10
    window.__setup({ only: cfg.only ?? 'all', fear: cfg.fear ?? 1, bpm: cfg.bpm ?? 180, reduced: !!cfg.reduced, quality: cfg.quality ?? 'high', phasing: !!cfg.phasing, exitOpen: !!cfg.exitOpen, settle: 4 })
    paused = true
    const gl = renderer.getContext()
    const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight
    const buf = new Uint8Array(w * h * 4)
    const mean = [], bright = []
    const n = Math.round(seconds * 60)
    const vals = []
    for (let i = 0; i < n; i++) {
        stepOnce(1 / 60)
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf)
        vals.length = 0
        let s = 0, c = 0
        for (let p = 0; p < buf.length; p += 16) {
            const L = (0.2126 * buf[p] + 0.7152 * buf[p + 1] + 0.0722 * buf[p + 2]) / 255
            vals.push(L); s += L; c++
        }
        vals.sort((a, b) => b - a)
        const q = vals.slice(0, Math.floor(vals.length / 4))
        bright.push(q.reduce((a, b) => a + b, 0) / q.length)
        mean.push(s / c)
    }
    const maxRef = Math.max(...mean)
    return {
        mean: analyseFlashes(mean, 60, maxRef),
        brightQuarter: analyseFlashes(bright, 60, Math.max(...bright)),
        modulationPct: +((Math.max(...mean) - Math.min(...mean)) / Math.max(...mean) * 100).toFixed(1),
    }
}

// Opposing changes of >= 10% of maxRef, darker side < 0.8 maxRef, one flash per peak. Max flashes in any 1 s.
function analyseFlashes(series, fps, maxRef = Math.max(...series)) {
    const th = 0.1 * maxRef
    const turns = []
    let trend = 0, ext = series[0], extI = 0
    for (let i = 1; i < series.length; i++) {
        const v = series[i]
        if (trend >= 0) {
            if (v > ext) { ext = v; extI = i }
            else if (ext - v >= th) { turns.push({ i: extI, v: ext, max: true }); trend = -1; ext = v; extI = i }
        }
        if (trend <= 0) {
            if (v < ext) { ext = v; extI = i }
            else if (v - ext >= th) { turns.push({ i: extI, v: ext, max: false }); trend = 1; ext = v; extI = i }
        }
    }
    const flashes = []
    for (let k = 1; k < turns.length; k++) {
        const a = turns[k - 1], b = turns[k]
        const dark = Math.min(a.v, b.v)
        if (b.max && dark < 0.8 * maxRef) flashes.push(b.i)
    }
    let maxIn1s = 0
    for (let i = 0; i < flashes.length; i++) {
        let j = i
        while (j < flashes.length && flashes[j] - flashes[i] < fps) j++
        maxIn1s = Math.max(maxIn1s, j - i)
    }
    return { flashes: flashes.length, maxIn1s, seconds: +(series.length / fps).toFixed(2) }
}

// Dispose check on a second manager in its own scene. Reports every GPU object before, built and after.
window.__disposeTest = () => {
    const mem = renderer.info.memory
    const snap = () => ({ geometries: mem.geometries, textures: mem.textures, programs: renderer.info.programs?.length ?? -1 })
    const before = snap()
    const s2 = new T.Scene()
    const m = new T.MeshStandardMaterial()
    s2.add(new T.Mesh(new T.BoxGeometry(), m))
    const fx2 = createEffects({ scene: s2, camera, renderer, quality: 'high' })
    fx2.update(1 / 60, state)
    fx2.render(s2, camera)
    fx2.warmup()
    const built = snap()
    fx2.dispose()
    m.dispose()
    const after = snap()
    return { before, built, after }
}

