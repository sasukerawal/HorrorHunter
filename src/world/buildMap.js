// src/world/buildMap.js — builds one of the three maps from shared/maps JSON.
// Returns the same fields engine.js reads from generateMap(), plus dispose() and setOcclusion().
import * as THREE from 'three'
import { computeLayout, WALL_H, WALL_T, DOOR_H } from './layout.js'
import { Emitter } from './emitter.js'
import { makeSurfaceSteps } from './textures.js'
import { floorKind } from '../floors.js'
import { THEMES, LANDMARKS, DRESS, COVER } from './themes.js'
import { zonesOf, inZone } from '../../shared/exit-door.js'
import { PROPS, dressRoom, coverRoom } from './props.js'
import { GRIME, addGrime } from './grime.js'
import { createMonitorScreens, monitorFrame, buildMonitorCart } from './monitorScreens.js'
import { growthSetupSteps, tagRooms, growthPatch, growthDriver } from './growth.js'

// One value per role, shared by every lit material: the baked lamp light is multiplied by it (prey 1, hunter about 0.06).
// engine.js sets it in _setRoleMapLights. Name is unique in the code base.
export const ROLE_LIGHT = { value: 1 }
// The blackout of one room (engine.setRoomDim): the box x0,z0,x1,z1 and the amount 0..1. One at a time.
export const DARK_UNI = { uDarkBox: { value: new THREE.Vector4() }, uDarkAmount: { value: 0 } }

export const QUALITY = {
    high: { tex: 512, segs: 10, step: 0.45, trims: true, pipes: true, detail: true, lampSpacing: 3.2 },
    low:  { tex: 256, segs: 6,  step: 1.2, trims: false, pipes: false, detail: false, lampSpacing: 4.5 },
}

const UV = 2 // metres per texture tile
const mul = (a, b) => [a[0] * b[0], a[1] * b[1], a[2] * b[2]]
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s]

// Bucket keys look like "material|room+room". The material picks the shared material.
const matOf = key => key.slice(0, key.indexOf('|'))
const roomsOf = key => key.slice(key.indexOf('|') + 1).split('+').filter(Boolean)

// Step timing for profiling: window.__mapProf(label, ms) gets each step. Costs nothing when not set.
let profLast = 0
export const profBegin = () => { if (globalThis.__mapProf) profLast = performance.now() }
export const prof = (label) => { const f = globalThis.__mapProf; if (!f) return; const now = performance.now(); f(label, now - profLast); profLast = now }

// Synchronous build: runs the generator below to the end.
export function buildMap(scene, mapJson, opts = {}) {
    const g = buildMapSteps(scene, mapJson, opts)
    for (;;) { const s = g.next(); if (s.done) return s.value }
}

// The same build as a generator. It yields between small steps (texture rows, rooms, queued props, emitter buckets)
// with a progress object { phase, ... }, so the caller can hand the page back. The return value is the map.
export function* buildMapSteps(scene, mapJson, opts = {}) {
    profBegin()
    const quality = opts.quality === 'low' ? 'low' : 'high'
    const q = QUALITY[quality]
    const theme = THEMES[mapJson.id]
    if (!theme) throw new Error(`[buildMap] no theme for map "${mapJson.id}"`)
    const L = computeLayout(mapJson)
    prof('layout')
    const pal = theme.pal
    const styleOf = id => theme.rooms[id] || { lamp: [1, 1, 1], level: 0.5, tint: [1, 1, 1] }

    // Everything created here is tracked so dispose() can free it all.
    const owned = { geos: [], mats: [], texs: [], meshes: [], lights: [] }
    const trackGeo = g => { owned.geos.push(g); return g }

    // ── Textures and materials (shared by every room) ──
    const seed = mapJson.id.length * 13
    // Colour + normal map per surface, both from one height field. Swap these two for real art later.
    const fl = yield* makeSurfaceSteps(theme.tex.floor, q.tex, seed + 1)
    const wl = yield* makeSurfaceSteps(theme.tex.wall, q.tex, seed + 2)
    const floorTex = fl.map, wallTex = wl.map
    owned.texs.push(fl.map, fl.normalMap, wl.map, wl.normalMap)
    prof('textures (canvas)')
    const M = (m) => { owned.mats.push(m); return m }
    // Adds the baked lamp light (attribute aBake) as real light, like a lightmap without a texture.
    // Grooves in the normal map darken it a little, so tiles and seams stay visible.
    const lit = (m) => {
        m.onBeforeCompile = (sh) => {
            sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec3 aBake;\nvarying vec3 vBake;')
                .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBake = aBake;')
            sh.uniforms.uRoleLight = ROLE_LIGHT
            Object.assign(sh.uniforms, DARK_UNI)
            sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vDarkXZ;')
                .replace('#include <begin_vertex>', '#include <begin_vertex>\nvDarkXZ = (modelMatrix * vec4(transformed, 1.0)).xz;')
            sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vBake;\nuniform float uRoleLight;\nuniform vec4 uDarkBox;\nuniform float uDarkAmount;\nvarying vec2 vDarkXZ;\nfloat darkK(vec2 p) {\n    vec4 b = uDarkBox;\n    float e = 0.3;\n    float ix = smoothstep(b.x - e, b.x + e, p.x) * (1.0 - smoothstep(b.z - e, b.z + e, p.x));\n    float iz = smoothstep(b.y - e, b.y + e, p.y) * (1.0 - smoothstep(b.w - e, b.w + e, p.y));\n    return ix * iz;\n}')
                .replace('#include <lights_fragment_maps>', '#include <lights_fragment_maps>\nfloat bakeN = abs(dot(normal, normalize(vNormal)));\nirradiance += vBake * uRoleLight * (1.0 - 0.95 * uDarkAmount * darkK(vDarkXZ)) * (bakeN * bakeN * bakeN * PI);')
        }
        m.customProgramCacheKey = () => 'baked-lamps'
        return M(m)
    }
    // Unlit glow (lamp housings, glass): dimmed by the same role value, so the hunter sees no lamp glow.
    const dimByRole = (m) => {
        m.onBeforeCompile = (sh) => {
            sh.uniforms.uRoleLight = ROLE_LIGHT
            Object.assign(sh.uniforms, DARK_UNI)
            sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vDarkXZ;')
                .replace('#include <begin_vertex>', '#include <begin_vertex>\nvDarkXZ = (modelMatrix * vec4(transformed, 1.0)).xz;')
            sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uRoleLight;\nuniform vec4 uDarkBox;\nuniform float uDarkAmount;\nvarying vec2 vDarkXZ;\nfloat darkK(vec2 p) {\n    vec4 b = uDarkBox;\n    float e = 0.3;\n    float ix = smoothstep(b.x - e, b.x + e, p.x) * (1.0 - smoothstep(b.z - e, b.z + e, p.x));\n    float iz = smoothstep(b.y - e, b.y + e, p.y) * (1.0 - smoothstep(b.w - e, b.w + e, p.y));\n    return ix * iz;\n}')
                .replace('#include <opaque_fragment>', '#include <opaque_fragment>\ngl_FragColor.rgb *= uRoleLight * (1.0 - 0.95 * uDarkAmount * darkK(vDarkXZ));')
        }
        m.customProgramCacheKey = () => 'role-dim'
        return m
    }
    const mats = {
        floor: lit(new THREE.MeshLambertMaterial({ map: floorTex, normalMap: fl.normalMap, vertexColors: true, side: THREE.DoubleSide })),
        wall: lit(new THREE.MeshLambertMaterial({ map: wallTex, normalMap: wl.normalMap, vertexColors: true, side: THREE.DoubleSide })),
        glass: M(dimByRole(new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.3, depthWrite: false, side: THREE.DoubleSide }))),
        ceil: lit(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide })),
        prop: addGrime(lit(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide })), GRIME[mapJson.id] ?? GRIME.hospital),
        lamp: M(dimByRole(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }))),
        water: M(new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: 0.6, depthWrite: false, side: THREE.DoubleSide })),
        door: addGrime(lit(new THREE.MeshLambertMaterial({ color: new THREE.Color(...pal.door) })), GRIME[mapJson.id] ?? GRIME.hospital),
        pickup: M(new THREE.MeshBasicMaterial({ vertexColors: true })),
        pickupGlow: M(new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide })),
        proxy: M(new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false })),
        shade: M(new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, color: 0x000000 })),
        monitor: M(new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide })),
    }

    // Growth (only themes that set one: Overgrown) is drawn by these three materials
    let setGrowth = null
    if (theme.growth) {
        const steps = growthSetupSteps(L, theme.growth.origin, quality)
        let st = steps.next()
        while (!st.done) { yield { phase: 'textures', part: 'growth' }; st = steps.next() }
        for (const m of [mats.wall, mats.ceil, mats.floor]) growthPatch(m, st.value.U, quality)
        setGrowth = growthDriver(st.value.U)
    }

    prof('materials')
    // Room-corner points for occlusion at corners.
    const corners = []
    // One shade bucket for the whole map: tagged with every room, so it is drawn in one call.
    const ALL_ROOM_IDS = L.rooms.map(r => r.id).join('+')
    for (const r of L.rooms) corners.push([r.x0, r.z0], [r.x1, r.z0], [r.x0, r.z1], [r.x1, r.z1])
    const em = new Emitter({ segs: q.segs, cornerPts: corners })
    em.uvScale = UV

    // Emitter calls queued by run() while landmarks are described. The room loop runs them in the order they were queued.
    const work = []
    let draining = false
    const run = (fn) => { if (draining) fn(); else work.push(fn) }
    const colliders = []      // { mesh, box, rooms } — same shape as engine collisionMeshes
    const propColliders = []  // solid landmark props
    const proxyFor = (min, max, rooms) => {
        const size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]]
        const g = trackGeo(new THREE.BoxGeometry(size[0], size[1], size[2]))
        const mesh = new THREE.Mesh(g, mats.proxy)
        mesh.position.set((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2)
        mesh.updateMatrixWorld(true)
        mesh.userData.rooms = rooms
        const box = new THREE.Box3(new THREE.Vector3(...min), new THREE.Vector3(...max))
        return { mesh, box, rooms }
    }
    const addCollider = (min, max, rooms, kind = null) => {
        const e = proxyFor(min, max, rooms)
        e.kind = kind           // 'prop' marks furniture (cover checks read it)
        colliders.push(e)
        return e
    }

    prof('setup')
    // ── Light spots: every lamp, baked into vertex colours as pools with falloff ──
    const spots = []
    const shadowBoxes = new Map()   // room id -> [[x0, y0, z0, x1, y1, z1]] of props and lockers
    const spotsIn = new Map()       // room id -> lamps in that room
    // Does the segment from p to a lamp cross a prop? Boxes around p itself are ignored.
    // Plain numbers only: this runs for every vertex and lamp, so no arrays are made here.
    const shaded = (px, py, pz, sp) => {
        const dx = sp.x - px, dy = sp.y - py, dz = sp.z - pz
        const boxes = shadowBoxes.get(sp.room)
        if (!boxes) return false
        for (const b of boxes) {
            if (px > b[0] && px < b[3] && py > b[1] && py < b[4] && pz > b[2] && pz < b[5]) continue
            let t0 = 0, t1 = 1
            for (let a = 0; a < 3 && t0 <= t1; a++) {
                const da = a === 0 ? dx : a === 1 ? dy : dz
                const pa = a === 0 ? px : a === 1 ? py : pz
                if (Math.abs(da) < 1e-6) { if (pa < b[a] || pa > b[a + 3]) t0 = 2; continue }
                const u = (b[a] - pa) / da, w = (b[a + 3] - pa) / da
                t0 = Math.max(t0, Math.min(u, w)); t1 = Math.min(t1, Math.max(u, w))
            }
            if (t0 <= t1) return true
        }
        return false
    }
    // Lamp light at a surface point: direction, distance, colour, soft bounce, prop shadows.
    const lightAt = (pt, n, rooms) => {
        const px = pt[0] + n[0] * 0.12, py = pt[1] + n[1] * 0.04, pz = pt[2] + n[2] * 0.12
        let r = 0, g = 0, bl = 0
        for (const rid of (rooms || [])) {
            const list = spotsIn.get(rid)
            if (!list) continue
            for (const sp of list) {
                const dx = sp.x - px, dy = sp.y - py, dz = sp.z - pz
                const d2 = dx * dx + dy * dy + dz * dz, d = Math.sqrt(d2) || 0.01
                const facing = Math.max(0, (dx * n[0] + dy * n[1] + dz * n[2]) / d)
                const fall = 1 / (1 + d2 / 5)
                // Lamps shine down in a cone, so there are pools of light with darkness between them.
                const c = Math.min(1, Math.max(0, (dy / d - 0.42) / 0.45))
                let direct = facing * fall * c * c * (3 - 2 * c)
                if (direct > 0.03 && q.detail && shaded(px, py, pz, sp)) direct *= 0.12 // faint light skips the shadow test
                const v = sp.k * (direct + 0.05 * fall + 0.004)
                r += sp.rgb[0] * v; g += sp.rgb[1] * v; bl += sp.rgb[2] * v
            }
        }
        return [r, g, bl]
    }
    em.light = lightAt
    // Lamps grouped by room, so each vertex only checks its own room.
    const addSpot = (sp) => { spots.push(sp); if (!spotsIn.has(sp.room)) spotsIn.set(sp.room, []); spotsIn.get(sp.room).push(sp) }
    const lampCount = (r) => Math.max(1, Math.floor((Math.max(r.w, r.d) - 1.5) / q.lampSpacing) + 1)
    // One clear source per room: some lamps are off, so dark gaps stay real.
    function lampOn(r, i, st) {
        if (st.hero || lampCount(r) === 1) return true
        // Every second or third lamp works, and one near the middle always does.
        const per = st.level >= 0.6 ? 2 : 3
        return i % per === Math.floor((lampCount(r) - 1) / 2) % per
    }
    for (const r of L.rooms) {
        const st = styleOf(r.id)
        if (theme.heroLights.includes(r.id)) st.hero = true
        const longX = r.w >= r.d
        const span = longX ? r.w : r.d
        const n = Math.max(1, Math.floor((span - 1.5) / q.lampSpacing) + 1)
        for (let i = 0; i < n; i++) {
            const t = (i - (n - 1) / 2) * q.lampSpacing
            const cx = longX ? r.x + t : r.x, cz = longX ? r.z : r.z + t
            const hanging = i % 2 === 1 && q.detail
            if (!lampOn(r, i, st)) continue
            addSpot({ x: cx, y: hanging ? 3.15 : 3.85, z: cz, k: (0.9 + 0.7 * st.level) * (theme.lampPower ?? 1), rgb: st.lamp.map(v => v ** 1.6), room: r.id })
        }
    }

    prof('lamp spots')
    // ── Floors, ceilings and ceiling lamps, per room ──
    const roomById = new Map()
    for (const r of L.rooms) {
        yield { phase: 'rooms', room: r.id, done: L.rooms.indexOf(r) + 1, total: L.rooms.length }
        roomById.set(r.id, r)
        const st = styleOf(r.id)
        const level = 0.6 + 0.4 * st.level
        const kind = floorKind(mapJson.id, r.id)
        const floorRGB = scale(mul(mul(pal.floor, st.tint), FLOOR_TINT[kind] ?? [1, 1, 1]), level)
        const ceilRGB = scale(pal.ceil, 0.7 + 0.3 * st.level)
        grid(em, 'floor|' + r.id, r, 0, [0, 1, 0], floorRGB, q.step, 0.55, UV)
        grid(em, 'ceil|' + r.id, r, WALL_H, [0, -1, 0], ceilRGB, q.step * 1.4, 0.7, UV)

        const longX = r.w >= r.d
        dressFloor(em, r, kind, longX, q.detail)

        // Lamp panels along the long axis.
        const span = longX ? r.w : r.d
        const n = Math.max(1, Math.floor((span - 1.5) / q.lampSpacing) + 1)
        const lampRGB = scale(st.lamp, 0.9 + 0.5 * st.level)
        for (let i = 0; i < n; i++) {
            const t = (i - (n - 1) / 2) * q.lampSpacing
            const cx = longX ? r.x + t : r.x, cz = longX ? r.z : r.z + t
            const hx = longX ? 0.6 : 0.22, hz = longX ? 0.22 : 0.6
            const on = lampOn(r, i, st)
            const hangs = i % 2 === 1 && q.detail
            // Recessed panel with a dark frame, or a hanging lamp. Never both in one place.
            if (!hangs) em.box('prop|' + r.id, [cx - hx - 0.08, WALL_H - 0.04, cz - hz - 0.08], [cx + hx + 0.08, WALL_H - 0.02, cz + hz + 0.08], pal.metal)
            if (!hangs) em.box('lamp|' + r.id, [cx - hx, WALL_H - 0.05, cz - hz], [cx + hx, WALL_H - 0.03, cz + hz], on ? lampRGB : scale(pal.metal, 0.5))
            if (hangs) {
                // Hanging lamp: cable from the ceiling and a small shade.
                em.tube('prop|' + r.id, [cx, WALL_H - 0.02, cz], [cx, 3.35, cz], 0.02, pal.metal)
                em.box('lamp|' + r.id, [cx - 0.16, 3.2, cz - 0.16], [cx + 0.16, 3.24, cz + 0.16], on ? lampRGB : scale(pal.metal, 0.4))
                em.box('prop|' + r.id, [cx - 0.24, 3.24, cz - 0.24], [cx + 0.24, 3.38, cz + 0.24], scale(pal.metal, 0.7))
            }
        }
        // Stains and debris on the floor.
        const rnd = seededRng(r.id.length * 131 + Math.round(r.x * 7 + r.z * 3))
        if (q.detail) {
            for (let i = 0; i < Math.round(r.w * r.d / 30); i++) {
                const x = r.x0 + 0.8 + rnd() * (r.w - 1.6), z = r.z0 + 0.8 + rnd() * (r.d - 1.6)
                const sz = 0.08 + rnd() * 0.22
                em.box('prop|' + r.id, [x, 0, z], [x + sz, sz * 0.5, z + sz * 0.8], pal.prop, { ao: true })
            }
            // Cable run along the floor by the back wall.
            em.tube('prop|' + r.id, [r.x0 + 0.2, 0.03, r.z0 + 0.3], [r.x1 - 0.5, 0.03, r.z0 + 0.3 + rnd() * 0.2], 0.018, [0.08, 0.08, 0.08])
        }

        // Pipes along the ceiling (high quality only).
        if (q.pipes) {
            const off = longX ? [r.x0 + 0.35, WALL_H - 0.45, r.z0 + 0.35] : [r.x0 + 0.35, WALL_H - 0.45, r.z0 + 0.35]
            const a = longX ? [r.x0 + 0.3, off[1], r.z0 + 0.35] : [r.x0 + 0.35, off[1], r.z0 + 0.3]
            const b = longX ? [r.x1 - 0.3, off[1], r.z0 + 0.35] : [r.x0 + 0.35, off[1], r.z1 - 0.3]
            em.tube('prop|' + r.id, a, b, 0.05, pal.metal)
        }
    }

    // Floor and ceiling colliders, so the player can stand and cannot pass through.
    for (const r of L.rooms) {
        yield { phase: 'rooms', room: r.id, done: L.rooms.indexOf(r) + 1, total: L.rooms.length }
        addCollider([r.x0, -0.2, r.z0], [r.x1, 0, r.z1], [r.id])
        addCollider([r.x0, WALL_H, r.z0], [r.x1, WALL_H + 0.2, r.z1], [r.id])
    }

    prof('floors and ceilings')
    // ── Walls: one box per run piece, lintels over openings ──
    const solidPieces = L.solids
    for (const s of solidPieces) {
        const rk = s.rooms.slice().sort().join('+')
        const glass = theme.glassRooms.some(g => s.rooms.includes(g))
        const tint = s.rooms.reduce((acc, id) => mul(acc, styleOf(id).tint), [1, 1, 1])
        const wallRGB = scale(mul(pal.wall, tint), 0.6 + 0.4 * styleOf(s.rooms[0]).level)
        if (glass) {
            em.box('glass|' + rk, s.min, s.max, [0.4, 0.75, 0.85])
            // Streaks: brighter strips down the pane, so the glass reads.
            const along = s.axis === 'x' ? 0 : 2
            const len = s.max[along] - s.min[along]
            for (const f of [0.2, 0.55, 0.8]) {
                const a0 = s.min[along] + len * f
                const mn = s.min.slice(), mx = s.max.slice()
                mn[along] = a0; mx[along] = a0 + 0.05
                em.box('glass|' + rk, mn, mx, [0.85, 1, 1])
            }
            em.box('lamp|' + rk, [s.min[0], WALL_H - 0.08, s.min[2]], [s.max[0], WALL_H, s.max[2]], [0.6, 0.95, 1])
            em.box('lamp|' + rk, [s.min[0], 0, s.min[2]], [s.max[0], 0.1, s.max[2]], [0.6, 0.95, 1])
            em.box('prop|' + rk, [s.min[0], 0.1, s.min[2]], [s.max[0], 0.14, s.max[2]], pal.metal)
        } else {
            em.box('wall|' + rk, s.min, s.max, wallRGB, { ao: true })
            if (q.trims) skirting(s, rk, s.axis)
        }
        addCollider(s.min, s.max, s.rooms)
    }
    for (const s of L.lintels) {
        const rk = s.rooms.slice().sort().join('+')
        const glass = theme.glassRooms.some(g => s.rooms.includes(g))
        const tint = s.rooms.reduce((acc, id) => mul(acc, styleOf(id).tint), [1, 1, 1])
        em.box((glass ? 'glass|' : 'wall|') + rk, s.min, s.max, glass ? [0.55, 0.85, 0.95] : scale(mul(pal.wall, tint), 0.7), { ao: true })
        addCollider(s.min, s.max, s.rooms)
    }

    function skirting(s, rk, axis) {
        const c = axis === 'x' ? (s.min[2] + s.max[2]) / 2 : (s.min[0] + s.max[0]) / 2
        for (const id of s.rooms) {
            const r = roomById.get(id)
            const side = (axis === 'x' ? r.z - c : r.x - c) >= 0 ? 1 : -1
            const off = c + side * (WALL_T / 2 + 0.02)
            if (axis === 'x') em.box('prop|' + rk, [s.min[0], 0, off - 0.02], [s.max[0], 0.12, off + 0.02], pal.trim)
            else em.box('prop|' + rk, [off - 0.02, 0, s.min[2]], [off + 0.02, 0.12, s.max[2]], pal.trim)
        }
    }

    prof('walls')
    // ── Doors: hinged panel, collider, and a mesh the engine hides when open ──
    const doors = []
    for (const d of L.doors) {
        const key = [d.a, d.b].sort().join('+')
        const h = DOOR_H
        const along = d.width - 0.05
        const panelGeo = trackGeo(d.axis === 'z'
            ? new THREE.BoxGeometry(0.1, h, along)
            : new THREE.BoxGeometry(along, h, 0.1))
        const mesh = new THREE.Mesh(panelGeo, mats.door)
        mesh.position.set(d.x, h / 2, d.z)
        mesh.userData.rooms = [d.a, d.b]
        const collider = d.axis === 'z'
            ? addCollider([d.x - 0.05, 0, d.z - along / 2], [d.x + 0.05, h, d.z + along / 2], [d.a, d.b])
            : addCollider([d.x - along / 2, 0, d.z - 0.05], [d.x + along / 2, h, d.z + 0.05], [d.a, d.b])
        const door = {
            mesh, collider, position: new THREE.Vector3(d.x, h / 2, d.z), isOpen: false,
            rooms: [d.a, d.b], axis: d.axis, width: d.width, kind: 'door', key,
        }
        mesh.userData.doorState = door
        owned.meshes.push(mesh)
        doors.push(door)
        // Handle on both faces; every second door gets a lit window on both faces.
        const side = styleOf(d.a)
        const onZ = d.axis === 'z'
        for (const f of [-1, 1]) {
            const fx = onZ ? d.x + f * 0.05 : d.x
            const fz = onZ ? d.z : d.z + f * 0.05
            // handle: small box on the face, 1 m up
            const hx = onZ ? [fx, fx + f * 0.09] : [d.x - 0.12, d.x + 0.12]
            const hz = onZ ? [d.z + 0.18, d.z + 0.3] : [fz, fz + f * 0.09]
            em.box('prop|' + key, [Math.min(hx[0], hx[1]), 0.95, Math.min(hz[0], hz[1])], [Math.max(hx[0], hx[1]), 1.05, Math.max(hz[0], hz[1])], pal.metal, { ao: true })
            if (q.detail && (Math.round(d.x * 3 + d.z) % 2 === 0)) {
                if (onZ) em.box('lamp|' + key, [Math.min(fx, fx + f * 0.012), 1.5, d.z - 0.25], [Math.max(fx, fx + f * 0.012), 2.1, d.z + 0.25], scale(side.lamp, 0.35))
                else em.box('lamp|' + key, [d.x - 0.25, 1.5, Math.min(fz, fz + f * 0.012)], [d.x + 0.25, 2.1, Math.max(fz, fz + f * 0.012)], scale(side.lamp, 0.35))
            }
        }
        // Door frame jambs, drawn with the room's trim.
        const jt = WALL_T + 0.08
        for (const sgn of [-1, 1]) {
            const p = along / 2 + 0.05
            if (d.axis === 'z') em.box('prop|' + key, [d.x - jt / 2, 0, d.z + sgn * p - 0.05], [d.x + jt / 2, h, d.z + sgn * p + 0.05], pal.trim)
            else em.box('prop|' + key, [d.x + sgn * p - 0.05, 0, d.z - jt / 2], [d.x + sgn * p + 0.05, h, d.z + jt / 2], pal.trim)
        }
    }

    prof('doors')
    // ── Vents: tall gap for prey, framed, with louvres above head height ──
    // Prey pass under the 1.2 m opening. Hunters are stopped by the vent zones below.
    for (const t of L.ventTops) {
        const rk = t.rooms.slice().sort().join('+')
        const tint = t.rooms.reduce((acc, id) => mul(acc, styleOf(id).tint), [1, 1, 1])
        em.box('wall|' + rk, t.min, t.max, scale(mul(pal.wall, tint), 0.75), { ao: true })
        addCollider(t.min, t.max, t.rooms)
    }
    for (const v of L.vents) {
        const key = [v.a, v.b].sort().join('+')
        const jt = WALL_T + 0.1
        const half = v.width / 2
        for (const sgn of [-1, 1]) {
            const p = half + 0.05
            if (v.axis === 'z') em.box('prop|' + key, [v.x - jt / 2, 0, v.z + sgn * p - 0.05], [v.x + jt / 2, 2.6, v.z + sgn * p + 0.05], pal.metal)
            else em.box('prop|' + key, [v.x + sgn * p - 0.05, 0, v.z - jt / 2], [v.x + sgn * p + 0.05, 2.6, v.z + jt / 2], pal.metal)
        }
        // Grille on the solid part, so it reads as a vent at 1.2 m. Visual only.
        for (let i = 0; i < 3; i++) {
            const y = 1.45 + i * 0.22
            if (v.axis === 'z') em.box('prop|' + key, [v.x - 0.07, y, v.z - half * 0.8], [v.x + 0.07, y + 0.05, v.z + half * 0.8], pal.metal)
            else em.box('prop|' + key, [v.x - half * 0.8, y, v.z - 0.07], [v.x + half * 0.8, y + 0.05, v.z + 0.07], pal.metal)
        }
    }
    const ventZones = L.ventZones.map(z => new THREE.Box3(new THREE.Vector3(...z.min), new THREE.Vector3(...z.max)))

    // Props never become colliders next to a door or vent, so the way through stays open.
    const openings = [...L.doors, ...L.vents]
    const nearOpening = (ct) => openings.some(o => Math.hypot(o.x - ct[0], o.z - ct[2]) < 1.8)

    prof('vents')
    // ── Landmark props per room ──
    const landmarks = LANDMARKS[mapJson.id] || {}
    const kinds = DRESS[mapJson.id] || ['crate', 'barrel']
    let coverCount = 0
    prof('exit zones')
    // Keep-clear zone in front of each exit door: no furniture, cover, pickups or landmarks there.
    const exitZones = zonesOf(mapJson)
    let profRoom = 'start'
    for (const r of L.rooms) {
        prof('props: ' + profRoom); profRoom = r.id
        yield { phase: 'props', room: r.id, done: L.rooms.indexOf(r) + 1, total: L.rooms.length }
        const fn = landmarks[r.id]
        const pk = 'prop|' + r.id
        const marks = []   // landmark spots that cover must keep clear of
        const zones = exitZones.filter(z => z.room === r.id)
        const zoned = (x0, x1, z0, z1, m = 0) => zones.some(z => inZone(z, x0, x1, z0, z1, m))
        const MARK = new Set(['shelves', 'lightBox', 'serverRack', 'pod', 'organ'])
        // Emitter calls are queued while the landmark is described; drainWork() runs them in the same order.
        const c = {
            x0: r.x0, x1: r.x1, z0: r.z0, z1: r.z1, cx: r.x, cz: r.z, w: r.w, d: r.d,
            detail: q.detail, pal,
            glass(ct, sz) {
                run(() => {
                    em.cbox('glass|' + r.id, ct, sz, [0.6, 0.9, 1])
                    em.cbox('lamp|' + r.id, [ct[0], ct[1] + sz[1] / 2, ct[2]], [sz[0], 0.03, sz[2]], [0.6, 0.95, 1])
                    em.cbox('lamp|' + r.id, [ct[0], ct[1] - sz[1] / 2, ct[2]], [sz[0], 0.03, sz[2]], [0.6, 0.95, 1])
                })
            },
            glassCyl(ct, rad, h) { run(() => em.cyl('glass|' + r.id, ct, rad, h, [0.6, 0.9, 1], { ao: false })) },
            organ(ct, rad, rgb, o) { run(() => { if (!zoned(ct[0] - rad, ct[0] + rad, ct[2] - rad, ct[2] + rad)) em.organ(pk, ct, rad, rgb, o) }) },
            spline(pts, r0, r1, rgb, o) {
                run(() => {
                    const xs = pts.map(p => p[0]), zs = pts.map(p => p[2])
                    if (!zoned(Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs), Math.max(r0, r1))) em.spline(pk, pts, r0, r1, rgb, o)
                })
            },
            heart(ct, rad, rgb, o) {
                marks.push({ x: ct[0], z: ct[2], r: 3 })
                run(() => { if (!zoned(ct[0] - rad, ct[0] + rad, ct[2] - rad, ct[2] + rad)) em.heartBody(pk, ct, rad, rgb, o) })
            },
            cloth(top, along, w, h, rgb, o) { run(() => { const s = Math.max(w, h); if (!zoned(top[0] - s, top[0] + s, top[2] - s, top[2] + s)) em.cloth(pk, top, along, w, h, rgb, o) }) },
            // Flat pool-edge tiles or other floor patches, at floor height.
            patch(x0, x1, z0, z1, rgb) { run(() => { if (!zoned(x0, x1, z0, z1)) em.quad('prop|' + r.id, [[x0, 0.03, z0], [x1, 0.03, z0], [x1, 0.03, z1], [x0, 0.03, z1]], [0, 1, 0], rgb, { noSub: true }) }) },
            dress(name, ...args) {
                if (MARK.has(name)) marks.push({ x: args[0], z: args[1], r: name === 'organ' ? 3 : 2 })
                // Probe first: a prop with any part in the keep-clear zone is left out whole (no cut-off shelves).
                if (zones.length && probeHits(name, args)) return
                run(() => PROPS[name](c, ...args))
            },
            // Facing that points at the nearest door or vent: 'x+', 'x-', 'z+' or 'z-'.
            toward(x, z) {
                let best = null
                for (const o of [...L.doors, ...L.vents]) { const d = Math.hypot(o.x - x, o.z - z); if (!best || d < best.d) best = { o, d } }
                if (!best) return 'z+'
                const dx = best.o.x - x, dz = best.o.z - z
                return Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? 'x+' : 'x-') : (dz > 0 ? 'z+' : 'z-')
            },
            box(ct, sz, rgb, o) {
                run(() => {
                    if (zoned(ct[0] - sz[0] / 2, ct[0] + sz[0] / 2, ct[2] - sz[2] / 2, ct[2] + sz[2] / 2)) return
                    em.cbox(pk, ct, sz, rgb, { ao: true, ...(o ?? {}) })
                    // o.solid === false: visual only, no collider (props that the player may cross)
                    if (o?.solid !== false && Math.min(...sz) >= 0.3 && ct[1] - sz[1] / 2 <= 0.25 && !nearOpening(ct)) {
                        propColliders.push(addCollider([ct[0] - sz[0] / 2, ct[1] - sz[1] / 2, ct[2] - sz[2] / 2],
                            [ct[0] + sz[0] / 2, ct[1] + sz[1] / 2, ct[2] + sz[2] / 2], [r.id], 'prop'))
                    }
                })
            },
            cyl(ct, rad, h, rgb) {
                run(() => {
                    if (zoned(ct[0] - rad, ct[0] + rad, ct[2] - rad, ct[2] + rad)) return
                    em.cyl(pk, ct, rad, h, rgb, { ao: true })
                    if (rad >= 0.15 && ct[1] - h / 2 <= 0.25 && !nearOpening(ct)) {
                        propColliders.push(addCollider([ct[0] - rad, ct[1] - h / 2, ct[2] - rad], [ct[0] + rad, ct[1] + h / 2, ct[2] + rad], [r.id], 'prop'))
                    }
                })
            },
            tube(a, b, rad, rgb, o, r1) { run(() => { if (!zoned(Math.min(a[0], b[0]) - rad, Math.max(a[0], b[0]) + rad, Math.min(a[2], b[2]) - rad, Math.max(a[2], b[2]) + rad)) em.tube(pk, a, b, rad, rgb, o, r1) }) },
            blob(ct, rad, rgb, o) { run(() => { if (!zoned(ct[0] - rad, ct[0] + rad, ct[2] - rad, ct[2] + rad)) em.blob(pk, ct, rad, rgb, o) }) },
            // Sloped and tilted faces: visual only, never a collider
            quad(corners, n, rgb, o) {
                run(() => {
                    const xs = corners.map(p => p[0]), zs = corners.map(p => p[2])
                    if (!zoned(Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs))) em.quad('prop|' + r.id, corners, n, rgb, o)
                })
            },
            // Soft contact shadow under a prop (one draw call for the whole map)
            shade(centre, w, d, strength) { run(() => { if (!zoned(centre[0] - w / 2, centre[0] + w / 2, centre[2] - d / 2, centre[2] + d / 2)) em.shade(centre, w, d, strength, 10, ALL_ROOM_IDS) }) },
            lamp(ct, sz, rgb) { run(() => em.cbox('lamp|' + r.id, ct, sz, rgb)) },
            water(x0, x1, z0, z1, rgb) { run(() => em.quad('water|' + r.id, [[x0, 0.03, z0], [x1, 0.03, z0], [x1, 0.03, z1], [x0, 0.03, z1]], [0, 1, 0], rgb)) },
        }
        // Records every primitive a prop would draw; true if one of them lands in the keep-clear zone.
        function probeHits(name, args) {
            let hit = false
            const rec = (x0, x1, z0, z1, m = 0) => { if (zoned(x0, x1, z0, z1, m)) hit = true }
            const P = {
                ...c,
                box: (ct, sz) => rec(ct[0] - sz[0] / 2, ct[0] + sz[0] / 2, ct[2] - sz[2] / 2, ct[2] + sz[2] / 2),
                cyl: (ct, rad) => rec(ct[0] - rad, ct[0] + rad, ct[2] - rad, ct[2] + rad),
                tube: (a, b, rad) => rec(Math.min(a[0], b[0]) - rad, Math.max(a[0], b[0]) + rad, Math.min(a[2], b[2]) - rad, Math.max(a[2], b[2]) + rad),
                blob: (ct, rad) => rec(ct[0] - rad, ct[0] + rad, ct[2] - rad, ct[2] + rad),
                organ: (ct, rad) => rec(ct[0] - rad, ct[0] + rad, ct[2] - rad, ct[2] + rad),
                heart: (ct, rad) => rec(ct[0] - rad, ct[0] + rad, ct[2] - rad, ct[2] + rad),
                quad: (cs) => rec(Math.min(...cs.map(p => p[0])), Math.max(...cs.map(p => p[0])), Math.min(...cs.map(p => p[2])), Math.max(...cs.map(p => p[2]))),
                patch: (x0, x1, z0, z1) => rec(x0, x1, z0, z1),
                cloth: (top, al, w, h) => { const s = Math.max(w, h); rec(top[0] - s, top[0] + s, top[2] - s, top[2] + s) },
                spline: (pts, r0, r1) => rec(Math.min(...pts.map(p => p[0])), Math.max(...pts.map(p => p[0])), Math.min(...pts.map(p => p[2])), Math.max(...pts.map(p => p[2])), Math.max(r0, r1)),
                shade: (ce, w, d) => rec(ce[0] - w / 2, ce[0] + w / 2, ce[2] - d / 2, ce[2] + d / 2),
                water: (x0, x1, z0, z1) => rec(x0, x1, z0, z1),
                lamp() {}, glass() {}, glassCyl() {},
            }
            P.dress = (n, ...a) => PROPS[n](P, ...a)
            PROPS[name](P, ...args)
            return hit
        }
        if (fn) fn(c, pal)
        else dressRoom(c, r, kinds, [...L.doors, ...L.vents], r.x * 31 + r.z * 17 + r.w, 6)
        // Big rooms get cover that breaks long views.
        if (r.w * r.d > 80) coverCount += coverRoom(c, r, COVER[mapJson.id] || kinds, [...L.doors, ...L.vents], r.x * 13 + r.z * 7 + r.d, 14, marks)
        // Cover pieces from map JSON "cover" ({room, x, z, kind, along}): solid, 0.8 to 1.2 m high. Barrel, crate, roots
        // (on a crate) and specimenJars collide from props.js; gurney, bed and benchSink get a collider of their footprint here.
        for (const t of mapJson.cover ?? []) {
            if (t.room !== r.id) continue
            const xa = t.along === 'x'
            if (t.kind === 'barrel') c.dress('barrel', t.x, t.z)
            else if (t.kind === 'crate') c.dress('crate', t.x, t.z, 0.9)
            else if (t.kind === 'roots') { c.dress('crate', t.x, t.z, 0.9); c.dress('roots', t.x, t.z) }
            else if (t.kind === 'specimenJars') c.dress('specimenJars', t.x, t.z, t.along)
            else {
                const fp = { gurney: [0.95, 0.31, 0.83], bed: [1.0, 0.45, 0.94], benchSink: [0.8, 0.4, 0.9] }[t.kind]
                if (!fp) continue
                c.dress(t.kind, t.x, t.z, t.along)
                const hx = xa ? fp[0] : fp[1], hz = xa ? fp[1] : fp[0]
                run(() => addCollider([t.x - hx, 0, t.z - hz], [t.x + hx, fp[2], t.z + hz], [r.id], 'prop'))
            }
        }
        // Run this room's queued emitter work in order. The page gets control back between items.
        for (let i = 0; i < work.length; i++) {
            draining = true
            work[i]()
            draining = false
            yield { phase: 'props', room: r.id, done: i + 1, total: work.length }
        }
        work.length = 0
    }

    prof('props: ' + profRoom)
    // ── Lockers: from JSON if given, else one per room that has a free wall ──
    const lockers = []
    const doorPts = [...L.doors, ...L.vents].map(d => [d.x, d.z])
    const spawnPts = []
    // Locker frame: ry turns the front. fx,fz points out of the front (ry 0 faces -z); rx,rz points across it.
    // The body is open at the front (the hidden player looks out through it); the front plate is its own mesh,
    // hidden for the player inside (setFrontVisible). The collider is the closed box, as before.
    const lockerFronts = []
    const addLocker = (room, x, z, ry, w = 0.9, dpt = 0.6) => {
        const fx = -Math.sin(ry), fz = -Math.cos(ry), rx = Math.cos(ry), rz = -Math.sin(ry)
        const A = w / 2, B = dpt / 2, T = 0.03
        // a box in front-frame units: u across, d out of the front (B is the front face), v up
        const lbox = (E, key, u0, u1, d0, d1, v0, v1, col, o) => {
            const pts = [[u0, d0, v0], [u1, d0, v0], [u0, d1, v0], [u1, d1, v0], [u0, d0, v1], [u1, d0, v1], [u0, d1, v1], [u1, d1, v1]]
                .map(([u, d, v]) => [x + rx * u + fx * d, v, z + rz * u + fz * d])
            const min = [0, 1, 2].map(k => Math.min(...pts.map(p => p[k]))), max = [0, 1, 2].map(k => Math.max(...pts.map(p => p[k])))
            E.box(key, min, max, col, o)
        }
        const body = 'prop|' + room
        const bodyOpts = { ao: true }
        lbox(em, body, -A, A, -B, -B + T, 0, 1.9, pal.metal, bodyOpts)            // back
        lbox(em, body, -A, -A + T, -B, B, 0, 1.9, pal.metal, bodyOpts)           // one side
        lbox(em, body, A - T, A, -B, B, 0, 1.9, pal.metal, bodyOpts)             // the other side
        lbox(em, body, -A, A, -B, B, 1.9 - T, 1.9, pal.metal, bodyOpts)          // top
        lbox(em, body, -A, A, -B, B, 0, T, pal.metal, bodyOpts)                  // bottom
        // front plate: panel, door seam, handle, three vent slots, a dent
        const fe = new Emitter({ segs: 4 })
        lbox(fe, 'front', -0.8 * A, 0.8 * A, B - 0.02, B + 0.01, 0.1, 1.8, scale(pal.metal, 1.2))
        lbox(fe, 'front', -0.004, 0.004, B, B + 0.025, 0.08, 1.82, scale(pal.metal, 0.35))
        lbox(fe, 'front', 0.55 * A, 0.55 * A + 0.05, B, B + 0.03, 0.95, 1.1, scale(pal.metal, 1.6))
        for (const vy of [1.5, 1.58, 1.66]) lbox(fe, 'front', -0.5 * A, -0.1 * A, B - 0.005, B + 0.002, vy, vy + 0.035, [0.03, 0.03, 0.03])
        lbox(fe, 'front', -0.45 * A, -0.1 * A, B - 0.008, B + 0.002, 0.45, 0.62, scale(pal.metal, 0.7))
        const plate = new THREE.Mesh(trackGeo(fe.finish()[0].geometry), mats.prop)
        plate.userData.rooms = [room]
        plate.matrixAutoUpdate = false; plate.updateMatrix()
        owned.meshes.push(plate)
        lockerFronts.push({ mesh: plate, room })
        // collider: the closed box (same size and place as before)
        const hx = Math.abs(fz) > 0.5 ? A : B, hz = Math.abs(fz) > 0.5 ? B : A
        const c = addCollider([x - hx, 0, z - hz], [x + hx, 1.9, z + hz], [room])
        lockers.push({
            position: new THREE.Vector3(x, 1.7, z), lockedYaw: ry, roomName: room, mesh: c.mesh, collider: c,
            key: room + '#' + lockers.filter(o => o.roomName === room).length,
            front: plate,
            viewX: x + fx * (B - 0.12), viewZ: z + fz * (B - 0.12),   // the hidden eye: 12 cm inside the front
            // gone: the room culling runs again when the view turns in the locker, and must not bring the plate back
            setFrontVisible(v) { plate.userData.gone = !v; plate.visible = v },
        })
        spawnPts.push([x, z])
    }
    if (Array.isArray(mapJson.lockers) && mapJson.lockers.length) {
        for (const l of mapJson.lockers) addLocker(l.room, l.x, l.z, l.ry ?? 0)
    } else {
        for (const r of L.rooms) {
            if (r.w * r.d < 30) continue
            // Candidate walls: back of the room, away from doors. ry 0 faces -z.
            const cands = [
                { x: r.x, z: r.z0 + 0.5, ry: Math.PI },
                { x: r.x, z: r.z1 - 0.5, ry: 0 },
                { x: r.x0 + 0.5, z: r.z, ry: -Math.PI / 2 },
                { x: r.x1 - 0.5, z: r.z, ry: Math.PI / 2 },
            ]
            const ok = cands.find(c => doorPts.every(([dx, dz]) => Math.hypot(dx - c.x, dz - c.z) > 3))
            if (ok) addLocker(r.id, ok.x, ok.z, ok.ry)
        }
    }

    prof('lockers')
    // ── Health pickups and optional heart monitors ──
    const pickupEm = new Emitter({ segs: 4 })
    // First aid box: white body with a green cross on every side (green, because the red cross is a protected emblem)
    const BODY = [0.62, 0.66, 0.62], CROSS = [0.05, 0.62, 0.22], EDGE = [0.3, 0.34, 0.31]
    pickupEm.box('pick|', [-0.2, -0.14, -0.09], [0.2, 0.14, 0.09], BODY)
    pickupEm.box('pick|', [-0.205, -0.015, -0.095], [0.205, 0.0, 0.095], EDGE)       // lid gap
    pickupEm.box('pick|', [-0.06, 0.14, -0.015], [0.06, 0.18, 0.015], EDGE)          // handle
    pickupEm.box('pick|', [-0.1, -0.034, -0.1], [0.1, 0.034, 0.1], CROSS)
    pickupEm.box('pick|', [-0.034, -0.1, -0.1], [0.034, 0.1, 0.1], CROSS)
    pickupEm.box('pick|', [-0.21, -0.03, -0.075], [0.21, 0.03, 0.075], CROSS)
    pickupEm.box('pick|', [-0.21, -0.08, -0.028], [0.21, 0.08, 0.028], CROSS)
    const crossGeo = trackGeo(pickupEm.finish()[0].geometry)
    const healthPickups = []
    const rng = seededRng(mapJson.id.length * 977 + 5)
    const pickupList = Array.isArray(mapJson.pickups) && mapJson.pickups.length
        ? mapJson.pickups.map(p => ({ room: p.room, x: p.x, z: p.z }))
        : L.rooms.filter(r => r.w * r.d >= 40).map(r => {
            for (let t = 0; t < 20; t++) {
                const x = r.x + (rng() - 0.5) * (r.w - 3), z = r.z + (rng() - 0.5) * (r.d - 3)
                if (doorPts.every(([dx, dz]) => Math.hypot(dx - x, dz - z) > 2.5)) return { room: r.id, x, z }
            }
            return null
        }).filter(Boolean)
    // Soft green glow on the floor under the box, so it can be spotted from the door
    const GLOW_SEG = 20, glowPos = [0, 0, 0], glowCol = [0.025, 0.1, 0.05], glowIdx = []
    for (const [rad, k] of [[0.45, 0.45], [0.95, 0]]) for (let s = 0; s < GLOW_SEG; s++) {
        const a = (s / GLOW_SEG) * Math.PI * 2
        glowPos.push(Math.cos(a) * rad, 0, Math.sin(a) * rad)
        glowCol.push(0.025 * k, 0.1 * k, 0.05 * k)
    }
    for (let s = 0; s < GLOW_SEG; s++) {
        const a = 1 + s, b = 1 + (s + 1) % GLOW_SEG
        glowIdx.push(0, b, a, a, b, b + GLOW_SEG, a, b + GLOW_SEG, a + GLOW_SEG)
    }
    const glowGeo = trackGeo(new THREE.BufferGeometry())
    glowGeo.setAttribute('position', new THREE.Float32BufferAttribute(glowPos, 3))
    glowGeo.setAttribute('color', new THREE.Float32BufferAttribute(glowCol, 3))
    glowGeo.setIndex(glowIdx)
    // One small mesh per box: rooms out of sight are hidden, so only one or two are drawn at a time
    for (const p of pickupList) {
        const mesh = new THREE.Mesh(crossGeo, mats.pickup)
        mesh.position.set(p.x, 0.6, p.z)
        const glow = new THREE.Mesh(glowGeo, mats.pickupGlow)
        glow.position.y = -0.58            // the engine keeps it on the floor while the box bobs
        glow.renderOrder = 2
        mesh.add(glow)
        mesh.userData.rooms = [p.room]     // without this the room culling hides it for good
        owned.meshes.push(mesh)
        healthPickups.push({ mesh, glow, position: new THREE.Vector3(p.x, 0.6, p.z), roomName: p.room, collected: false, phaseOffset: rng() * Math.PI * 2 })
    }
    // Heart monitors: a cart with a screen, built into the room's prop buckets (one collider on its base),
    // plus ONE additive mesh for every screen, glow and pulse line (see monitorScreens.js).
    const monitors = []
    const monitorList = []
    ;(mapJson.monitors || []).forEach((m, i) => {
        const room = L.rooms.find((q) => q.id === m.room)
        const rect = { x0: room.x0, x1: room.x1, z0: room.z0, z1: room.z1 }
        const fr = monitorFrame(m, rect)
        const id = 'm' + i   // same key as server/match.cjs (key: 'm' + i)
        buildMonitorCart(fr, (min, max, rgb) => em.box('prop|' + m.room, min, max, rgb, { ao: true }),
            (min, max) => addCollider(min, max, [m.room]), pal)
        monitorList.push({ id, frame: fr, room: m.room })
        monitors.push({ id, position: new THREE.Vector3(m.x, 1.0, m.z), roomName: m.room })
    })
    const monitorScreens = monitorList.length ? createMonitorScreens(monitorList, mats.monitor) : null
    if (monitorScreens) {
        monitorScreens.mesh.userData.rooms = [...new Set(monitorList.map((m) => m.room))]
        owned.meshes.push(monitorScreens.mesh)
    }

    prof('pickups and monitors')
    // ── Spawns, exit and extraction centre ──
    const adj = new Map(L.rooms.map(r => [r.id, []]))
    for (const d of [...L.doors, ...L.vents]) { adj.get(d.a).push(d.b); adj.get(d.b).push(d.a) }
    const exitId = opts.exitRoom || (mapJson.exits && mapJson.exits[0]) || L.rooms[0].id
    const dist = bfs(adj, exitId)
    const far = [...dist.entries()].sort((a, b) => b[1] - a[1])
    const preyRoom = roomById.get(far[0][0])
    const hunterRoomId = (far.find(([id]) => id !== preyRoom.id && Math.hypot(roomById.get(id).x - preyRoom.x, roomById.get(id).z - preyRoom.z) > 10) || far[1] || far[0])[0]
    const spawnOf = (room) => {
        // Centre of the room, moved to a free spot so the player never starts inside a prop.
        for (const [dx, dz] of [[0, 0], [2, 0], [-2, 0], [0, 2], [0, -2], [3, 3], [-3, -3]]) {
            const p = { x: room.x + dx, y: 1.7, z: room.z + dz }
            if (!colliderHit(p)) return new THREE.Vector3(p.x, p.y, p.z)
        }
        return new THREE.Vector3(room.x, 1.7, room.z)
    }
    const colliderHit = (p) => {
        const b = { x0: p.x - 0.35, x1: p.x + 0.35, y0: p.y - 1.6, y1: p.y + 0.1, z0: p.z - 0.35, z1: p.z + 0.35 }
        for (const { box } of colliders) {
            if (b.x1 <= box.min.x || b.x0 >= box.max.x || b.y1 <= box.min.y || b.y0 >= box.max.y || b.z1 <= box.min.z || b.z0 >= box.max.z) continue
            return true
        }
        return false
    }
    const spawnHunter = spawnOf(roomById.get(hunterRoomId))
    const spawnPrey = spawnOf(preyRoom)
    const exitRoom = roomById.get(exitId)

    prof('spawns and exit')
    // ── Baked shadows: props and lockers block lamp light ──
    for (const c of [...propColliders, ...lockers.map(l => l.collider)]) {
        const { min, max } = c.box
        for (const rid of c.rooms) {
            if (!shadowBoxes.has(rid)) shadowBoxes.set(rid, [])
            shadowBoxes.get(rid).push([min.x, min.y, min.z, max.x, max.y, max.z])
        }
    }
    for (const d of doors) {
        const g = d.mesh.geometry, gp = g.attributes.position, gn = g.attributes.normal
        const bake = new Float32Array(gp.count * 3)
        for (let i = 0; i < gp.count; i++) {
            bake.set(lightAt([gp.getX(i) + d.position.x, gp.getY(i) + d.position.y, gp.getZ(i) + d.position.z], [gn.getX(i), gn.getY(i), gn.getZ(i)], d.rooms), i * 3)
        }
        g.setAttribute('aBake', new THREE.BufferAttribute(bake, 3))
    }

    prof('door light bake')
    // ── Build the merged meshes, one per bucket ──
    const roomObjects = new Map(L.rooms.map(r => [r.id, []]))
    const allRoomObjects = new Set()
    let triangles = 0
    // One emitter bucket per step. finish() works on em.buckets, so each bucket is handed over alone; the order is the same.
    const finished = []
    const allBuckets = em.buckets
    let bucketNo = 0
    for (const [bk, bv] of allBuckets) {
        em.buckets = new Map([[bk, bv]])
        for (const o of em.finish()) finished.push(o)
        prof('bucket ' + bk)
        yield { phase: 'mesh', done: ++bucketNo, total: allBuckets.size }
    }
    em.buckets = allBuckets
    for (const { key, geometry, tris } of finished) {
        const mat = mats[matOf(key)]
        if (!mat) throw new Error('[buildMap] no material for ' + key)
        trackGeo(geometry)
        if (setGrowth && ['wall', 'ceil', 'floor'].includes(matOf(key))) tagRooms(geometry, L)
        const mesh = new THREE.Mesh(geometry, mat)
        mesh.matrixAutoUpdate = false
        mesh.updateMatrix()
        mesh.userData.rooms = roomsOf(key)
        mesh.userData.mat = matOf(key)
        if (matOf(key) === 'glass') mesh.renderOrder = 2
        if (matOf(key) === 'water') mesh.renderOrder = 1
        owned.meshes.push(mesh)
        triangles += tris
        for (const id of mesh.userData.rooms) roomObjects.get(id)?.push(mesh)
        allRoomObjects.add(mesh)
    }
    for (const d of doors) {
        for (const id of d.rooms) roomObjects.get(id)?.push(d.mesh)
        allRoomObjects.add(d.mesh)
    }
    for (const { mesh, room } of lockerFronts) {
        roomObjects.get(room)?.push(mesh)
        allRoomObjects.add(mesh)
    }
    for (const p of healthPickups) {
        roomObjects.get(p.roomName)?.push(p.mesh)
        allRoomObjects.add(p.mesh)
    }

    prof('merged meshes')
    // ── Lights: at most two point lights per map, added to the scene ──
    const roomLights = []
    for (const id of (theme.heroLights || []).slice(0, opts.heroLights ?? 2)) {
        const st = theme.rooms[id]?.light
        if (!st) continue
        const r = roomById.get(id)
        const light = new THREE.PointLight(st.color, st.intensity, st.distance, 1.5)
        light.position.set(r.x, WALL_H - 0.4, r.z)
        light.userData.baseIntensity = st.intensity
        light.userData.flickerMultiplier = 1.0
        light.userData.flickerStrength = 0.35
        scene.add(light)
        owned.lights.push(light)
        roomLights.push({ light, name: id })
    }

    // Everything static goes into the scene.
    for (const m of owned.meshes) if (!m.parent) scene.add(m)

    // Occlusion: same rule as engine.js updateOcclusion. Current room plus rooms behind open doors.
    const setOcclusion = (roomId) => {
        const visible = new Set([roomId])
        for (const d of doors) {
            if (!d.isOpen) continue
            if (d.rooms[0] === roomId) visible.add(d.rooms[1])
            if (d.rooms[1] === roomId) visible.add(d.rooms[0])
        }
        for (const obj of allRoomObjects) {
            const inV = (obj.userData.rooms || []).some(id => visible.has(id))
            const ds = obj.userData.doorState
            obj.visible = ds ? (!ds.isOpen && inV) : inV
        }
        for (const { light, name } of roomLights) {
            light.intensity = visible.has(name) ? light.userData.baseIntensity : 0
        }
        return visible
    }

    let disposed = false
    const dispose = () => {
        if (disposed) return
        disposed = true
        for (const m of owned.meshes) { scene.remove(m); m.geometry?.dispose?.() }
        for (const l of owned.lights) scene.remove(l)
        for (const g of owned.geos) g.dispose()
        for (const m of owned.mats) m.dispose()
        for (const t of owned.texs) t.dispose()
        for (const c of colliders) c.mesh.geometry.dispose()
        colliders.length = 0
        owned.meshes.length = 0
    }

    prof('hero lights')
    // Engine sees one number per collider, plus the proxy meshes.
    return {
        collisionMeshes: colliders,
        roomLights,
        roomBoxes: new Map(L.rooms.map(r => [r.id, [r.x0, r.z0, r.x1, r.z1]])),
        doors,
        ventZones,
        lockers,
        healthPickups,
        monitors,
        monitorScreens,
        rooms: L.rooms.map(r => ({ name: r.id, label: r.label, x: r.x, z: r.z, w: r.w, h: r.d })),
        roomObjects,
        allRoomObjects,
        spawnHunter,
        spawnPrey,
        extractionCenter: new THREE.Vector3(exitRoom.x, 0, exitRoom.z),
        extractionRadius: 3,
        exitRoom: exitId,
        setOcclusion,
        setGrowth,            // (elapsed, fear, bpm, reduced) per frame; null on maps without growth
        dispose,
        stats: {
            cover: coverCount,
            quality, buckets: em.buckets.size, meshes: owned.meshes.length, triangles,
            textures: owned.texs.length, materials: owned.mats.length, lights: roomLights.length,
            colliders: colliders.length, propColliders: propColliders.length,
            textureSize: q.tex,
        },
    }
}

// What the floor of a room shows, so players see loud and quiet rooms (src/floors.js): flat, no colliders, same draw call as the props.
const FLOOR_TINT = { water: [0.46, 0.6, 0.62], soil: [0.6, 0.47, 0.33], grate: [0.4, 0.42, 0.45] }
function dressFloor(em, r, kind, longX, detail) {
    const key = 'prop|' + r.id
    const flat = (x0, x1, z0, z1, y, rgb) => em.quad(key, [[x0, y, z0], [x0, y, z1], [x1, y, z1], [x1, y, z0]], [0, 1, 0], rgb)   // corner order: seen from above
    if (kind === 'carpet') {
        flat(r.x0 + 0.5, r.x1 - 0.5, r.z0 + 0.5, r.z1 - 0.5, 0.012, [0.3, 0.22, 0.12])
        flat(r.x0 + 0.75, r.x1 - 0.75, r.z0 + 0.75, r.z1 - 0.75, 0.022, [0.3, 0.07, 0.08])
    } else if (kind === 'grate') {
        const step = detail ? 0.4 : 0.8, rgb = [0.36, 0.38, 0.4]
        const a0 = longX ? r.x0 : r.z0, a1 = longX ? r.x1 : r.z1
        for (let a = a0 + 0.3; a < a1 - 0.3; a += step) {
            if (longX) flat(a, a + 0.09, r.z0 + 0.2, r.z1 - 0.2, 0.022, rgb)
            else flat(r.x0 + 0.2, r.x1 - 0.2, a, a + 0.09, 0.022, rgb)
        }
    } else if (kind === 'glass') {
        const rnd = seededRng(r.id.length * 977 + 5)
        for (let i = 0; i < (detail ? 150 : 70); i++) {
            const x = r.x0 + 0.5 + rnd() * (r.w - 1), z = r.z0 + 0.5 + rnd() * (r.d - 1), s = 0.05 + rnd() * 0.13, a = rnd() * 6.28
            const p = (k, m) => [x + Math.cos(a + k) * s * m, 0.02 + (k ? 0 : s * 0.25), z + Math.sin(a + k) * s * m]
            em.quad(key, [p(4.9, 0.4), p(3.3, 0.8), p(1.9, 0.5), p(0, 1)], [0, 1, 0], [0.75, 0.9, 0.92], { noSub: true })
        }
    }
}

// Floor or ceiling: a grid of quads with darker edges next to the walls (baked AO).
function grid(em, key, r, y, up, rgb, step, edgeAO, uvScale) {
    const nx = Math.max(1, Math.round(r.w / step)), nz = Math.max(1, Math.round(r.d / step))
    const dx = r.w / nx, dz = r.d / nz
    const b = em.bucket(key)
    const n = up
    const ao = (x, z) => {
        const d = Math.min(x - r.x0, r.x1 - x, z - r.z0, r.z1 - z)
        return edgeAO + (1 - edgeAO) * Math.min(1, d / 0.9)
    }
    for (let i = 0; i < nx; i++) {
        for (let j = 0; j < nz; j++) {
            const x0 = r.x0 + i * dx, x1 = x0 + dx, z0 = r.z0 + j * dz, z1 = z0 + dz
            const v = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]]
            // Winding must match the normal: the materials are double-sided and would flip it (no flashlight on the floor)
            for (const idx of up[1] > 0 ? [0, 2, 1, 0, 3, 2] : [0, 1, 2, 0, 2, 3]) {
                const [x, z] = v[idx]
                em._vert(b, [x, y, z], n, [x / uvScale, z / uvScale], rgb, ao(x, z))
            }
        }
    }
}

function bfs(adj, start) {
    const dist = new Map([[start, 0]])
    const queue = [start]
    while (queue.length) {
        const cur = queue.shift()
        for (const nb of adj.get(cur) || []) {
            if (!dist.has(nb)) { dist.set(nb, dist.get(cur) + 1); queue.push(nb) }
        }
    }
    return dist
}

function seededRng(seed) {
    let s = seed >>> 0 || 7
    return () => {
        s ^= s << 13; s >>>= 0
        s ^= s >> 17
        s ^= s << 5; s >>>= 0
        return s / 4294967296
    }
}
