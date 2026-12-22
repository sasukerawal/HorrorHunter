// dev/maps.js — walk through a built map. Not part of the game.
import * as THREE from 'three'
import { buildMap } from '../src/world/buildMap.js'
import { moveAndCollide } from '../src/world/collide.js'

const $ = id => document.getElementById(id)
const params = new URLSearchParams(location.search)
const state = {
    map: params.get('map') || 'hospital',
    quality: params.get('quality') || 'high',
    top: false, showCollision: false, occlusion: true, hunter: false,
    flash: params.get('flash') === '1', clean: params.get('clean') === '1',
}
if (state.clean) document.documentElement.classList.add('clean')

const renderer = new THREE.WebGLRenderer({ antialias: true })
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5))
renderer.setSize(window.innerWidth, window.innerHeight)
renderer.toneMapping = THREE.ACESFilmicToneMapping
renderer.toneMappingExposure = 1.15
document.body.appendChild(renderer.domElement)

const scene = new THREE.Scene()
scene.background = new THREE.Color(0x07090a)
const fog = new THREE.FogExp2(0x07090a, 0.03)
scene.fog = fog
const camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.05, 120)

// Engine-like non-positional lights. With the two room lights this is four in total.
const ambient = new THREE.AmbientLight(0xb9d5ff, 0.6)
const hemi = new THREE.HemisphereLight(0x2244aa, 0x3d1500, 0.8)
scene.add(ambient, hemi)
// Dev flashlight (not part of the game). Off = dim fill, so baked light shows; on = torch.
const torch = new THREE.SpotLight(0xffe9c8, 14, 30, 0.42, 0.45, 1.2)
torch.visible = state.flash
scene.add(torch, torch.target)
const setFill = () => {
    ambient.intensity = state.flash ? 0.3 : 0.1
    hemi.intensity = state.flash ? 0.35 : 0.08
}
setFill()

let map = null
let loadToken = 0
let collisionLines = null
const pos = { x: 0, y: 1.7, z: 0 }
let yaw = 0, pitch = 0
const keys = {}

function currentRoom(p) {
    if (!map) return null
    for (const r of map.rooms) {
        if (p.x >= r.x - r.w / 2 && p.x <= r.x + r.w / 2 && p.z >= r.z - r.h / 2 && p.z <= r.z + r.h / 2) return r.name
    }
    return null
}

function buildCollisionLines() {
    if (collisionLines) { scene.remove(collisionLines); collisionLines.geometry.dispose(); collisionLines = null }
    const pts = []
    for (const { box } of map.collisionMeshes) {
        const { min, max } = box
        const c = [[min.x, min.y, min.z], [max.x, min.y, min.z], [max.x, min.y, max.z], [min.x, min.y, max.z],
            [min.x, max.y, min.z], [max.x, max.y, min.z], [max.x, max.y, max.z], [min.x, max.y, max.z]]
        const e = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]]
        for (const [a, b] of e) pts.push(...c[a], ...c[b])
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3))
    collisionLines = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x33ff66, transparent: true, opacity: 0.5 }))
    collisionLines.visible = state.showCollision
    scene.add(collisionLines)
}

async function load() {
    const token = ++loadToken
    const t0 = performance.now()
    if (map) map.dispose()
    const json = await fetch(`/shared/maps/${state.map}.json`).then(r => r.json())
    if (token !== loadToken) return
    map = buildMap(scene, json, { quality: state.quality })
    map.buildMs = performance.now() - t0
    scene.background = new THREE.Color(0x07090a)
    const sp = state.hunter ? map.spawnHunter : map.spawnPrey
    pos.x = sp.x; pos.y = state.hunter ? 1.7 : 0.6; pos.z = sp.z
    buildCollisionLines()
    console.log('[maps] built', state.map, state.quality, JSON.stringify(map.stats), map.buildMs.toFixed(1) + 'ms')
}

// Keyboard and mouse.
const applyQuery = () => {
    $('map').value = state.map
    $('quality').value = state.quality
}
applyQuery()
$('map').addEventListener('change', e => { state.map = e.target.value; load() })
$('quality').addEventListener('change', e => { state.quality = e.target.value; load() })
$('reload').addEventListener('click', () => load())
$('collision').addEventListener('change', e => { state.showCollision = e.target.checked; if (collisionLines) collisionLines.visible = state.showCollision })
$('occlusion').addEventListener('change', e => { state.occlusion = e.target.checked })
$('top').addEventListener('change', e => { state.top = e.target.checked })
$('hunter').addEventListener('change', e => { state.hunter = e.target.checked; load() })

window.addEventListener('keydown', e => {
    keys[e.code] = true
    if (e.code === 'KeyT') { state.top = !state.top; $('top').checked = state.top }
    if (e.code === 'KeyC') { state.showCollision = !state.showCollision; $('collision').checked = state.showCollision }
    if (e.code === 'KeyO') { state.occlusion = !state.occlusion; $('occlusion').checked = state.occlusion }
    if (e.code === 'KeyP') { state.hunter = !state.hunter; $('hunter').checked = state.hunter; load() }
    if (e.code === 'KeyF') { state.flash = !state.flash; torch.visible = state.flash; setFill() }
    if (e.code === 'KeyQ') { state.quality = state.quality === 'high' ? 'low' : 'high'; $('quality').value = state.quality; load() }
})
window.addEventListener('keyup', e => { keys[e.code] = false })
renderer.domElement.addEventListener('click', () => renderer.domElement.requestPointerLock?.())
window.addEventListener('mousemove', e => {
    if (document.pointerLockElement !== renderer.domElement) return
    yaw -= e.movementX * 0.0025
    pitch = Math.max(-1.3, Math.min(1.3, pitch - e.movementY * 0.0025))
})

// One frame: move with the collision rules, then update occlusion and draw.
let last = performance.now()
function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000)
    last = now
    if (map) {
        const speed = state.hunter ? 3.6 : 4.5
        let mx = 0, mz = 0
        if (keys.KeyW) mz -= 1
        if (keys.KeyS) mz += 1
        if (keys.KeyA) mx -= 1
        if (keys.KeyD) mx += 1
        if (mx || mz) {
            const len = Math.hypot(mx, mz)
            const dx = (mx * Math.cos(yaw) - mz * Math.sin(yaw)) / len * speed * dt
            const dz = (mx * Math.sin(yaw) + mz * Math.cos(yaw)) / len * speed * dt
            const n = Math.max(1, Math.ceil(Math.hypot(dx, dz) / 0.05))
            for (let i = 0; i < n; i++) {
                const res = moveAndCollide(pos, { x: dx / n, y: 0, z: dz / n },
                    { entries: () => map.collisionMeshes, ventZones: map.ventZones, role: state.hunter ? 'hunter' : 'prey' })
                pos.x = res.pos.x; pos.z = res.pos.z
            }
        }
        const room = currentRoom(pos)
        if (state.top) {
            // Plan view: no fog, every room lit and visible, ceilings hidden.
            scene.fog = null
            torch.visible = false
            ambient.intensity = 0.9; hemi.intensity = 1.0
            for (const o of map.allRoomObjects) o.visible = o.userData.mat !== 'ceil' && !(o.userData.doorState && o.userData.doorState.isOpen)
            for (const l of map.roomLights) l.light.intensity = l.light.userData.baseIntensity
            camera.position.set(pos.x, state.topHeight || 75, pos.z + 0.001)
            camera.up.set(0, 0, -1)
            camera.lookAt(pos.x, 0, pos.z)
        } else {
            scene.fog = fog
            torch.visible = state.flash
            if (!state.top && map.wasTop) setFill()
            if (room && state.occlusion) map.setOcclusion(room)
            else if (!state.occlusion) {
                for (const o of map.allRoomObjects) o.visible = true
                for (const l of map.roomLights) l.light.intensity = l.light.userData.baseIntensity
            }
            // Torch follows the eye.
            camera.position.set(pos.x, pos.y, pos.z)
            camera.up.set(0, 1, 0)
            camera.rotation.order = 'YXZ'
            camera.rotation.set(pitch, yaw, 0)
            torch.position.copy(camera.position)
            torch.target.position.set(pos.x - Math.sin(yaw) * Math.cos(pitch) * 5, pos.y - Math.sin(pitch) * 5, pos.z - Math.cos(yaw) * Math.cos(pitch) * 5)
            torch.target.updateMatrixWorld()
        }
        map.wasTop = state.top
        renderer.render(scene, camera)
        const info = renderer.info.render
        $('stats').textContent =
            `${state.map} · ${state.quality} · ${state.hunter ? 'hunter' : 'prey'}\n` +
            `room ${room ?? '-'} · pos ${pos.x.toFixed(1)}, ${pos.z.toFixed(1)}\n` +
            `draw calls ${info.calls} · triangles ${info.triangles}\n` +
            `textures ${renderer.info.memory.textures} · geometries ${renderer.info.memory.geometries}`
    }
    requestAnimationFrame(frame)
}

window.addEventListener('resize', () => {
    renderer.setSize(window.innerWidth, window.innerHeight)
    camera.aspect = window.innerWidth / window.innerHeight
    camera.updateProjectionMatrix()
})

// Hooks for the test harness and for screenshots.
window.dev = {
    THREE,
    get map() { return map },
    get pos() { return pos },
    scene, camera, renderer, state,
    load,
    setView({ x, y, z, yaw: ry, pitch: pt, top, height }) {
        pos.x = x; pos.y = y ?? 1.7; pos.z = z
        if (ry !== undefined) yaw = ry
        if (pt !== undefined) pitch = pt
        if (top !== undefined) state.top = top
        if (height !== undefined) state.topHeight = height
    },
    setRole(hunter) { state.hunter = hunter },
    setFlash(on) { state.flash = !!on; torch.visible = state.flash; setFill() },
    async ready() { await load(); return true },
    renderNow() { if (map) { renderer.render(scene, camera); return renderer.info.render } return null },
}

load().then(() => requestAnimationFrame(frame))
