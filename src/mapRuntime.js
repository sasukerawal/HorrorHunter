// src/mapRuntime.js — builds a shared map with world/buildMap.js and returns what engine.js reads from generateMap().
import * as THREE from 'three'
import { buildMapSteps, prof } from './world/buildMap.js'
import { batchStaticMeshesSteps } from './world/batches.js'
import hospital from '../shared/maps/hospital.json'
import lab from '../shared/maps/lab.json'
import overgrown from '../shared/maps/overgrown.json'

export const MAPS = { hospital, lab, overgrown }

// Vent rectangle half-thickness across the wall (wall is 0.3 m; add margin for the player box).
const VENT_HALF_DEPTH = 0.5

// The map build as a generator (see buildMapSteps). Its yields carry progress objects.
export function* buildRuntimeSteps(scene, { quality = 'high', mapId = 'hospital' } = {}) {
    const json = MAPS[mapId] ?? MAPS.hospital
    const m = yield* buildMapSteps(scene, json, { quality, heroLights: 2 })
    prof('mapRuntime: after buildMap')
    const batched = yield* batchStaticMeshesSteps(scene, m.allRoomObjects)   // one draw call per material, rooms still switch on their own
    prof('batches')
    // Vent rectangles from the map JSON: the passage runs along `axis`, `width` long.
    const vents = json.vents.map((v, i) => ({
        key: [v.a, v.b].sort().join('+'),
        index: i, a: v.a, b: v.b, x: v.x, z: v.z, axis: v.axis, width: v.width,
        zone: m.ventZones[i] ?? null,
    }))

    return {
        ...m,
        batches: batched.batches,
        dispose() {
            batched.dispose()
            m.dispose()
        },
        mapId: json.id,
        vents,
        // Eye height for a role inside a vent. Prey (0.6 m) fit the 1.2 m opening; the hunter is blocked.
        ventAt(x, z) {
            for (const v of vents) {
                const along = v.axis === 'x' ? Math.abs(x - v.x) : Math.abs(z - v.z)
                const across = v.axis === 'x' ? Math.abs(z - v.z) : Math.abs(x - v.x)
                if (along <= v.width / 2 && across <= VENT_HALF_DEPTH) return v
            }
            return null
        },
        // Vent face zone: within reach across the wall, inside the opening's width. Prey crouch here,
        // before the lintel (bottom at 1.2 m) would catch a standing body.
        ventNear(x, z, reach) {
            for (const v of vents) {
                const along = v.axis === 'x' ? Math.abs(x - v.x) : Math.abs(z - v.z)
                const across = v.axis === 'x' ? Math.abs(z - v.z) : Math.abs(x - v.x)
                if (along <= v.width / 2 + 1.0 && across <= reach) return v
            }
            return null
        },
        // Nearest monitor within range, or null.
        findNearestMonitor(pos, range = 2.5) {
            let best = null, bestD = range
            for (const mon of m.monitors) {
                const d = pos.distanceTo(mon.position)
                if (d < bestD) { best = mon; bestD = d }
            }
            return best
        },
        exits: json.exits.map(id => {
            const r = m.rooms.find(q => q.name === id)
            return { room: id, x: r.x, z: r.z }
        }),
        // Heart monitor screens: one mesh; the engine sets each one's state and ticks it.
        setMonitorState(key, state, progress = 0) {
            const i = m.monitorScreens ? m.monitorScreens.ids.indexOf(key) : -1
            if (i >= 0) m.monitorScreens.setState(i, state, progress)
        },
        tickMonitors(dt) { m.monitorScreens?.tick(dt) },
        spawnHunter: m.spawnHunter.clone(),
        spawnPrey: m.spawnPrey.clone(),
    }
}

// Synchronous build: runs the generator to the end.
function runAll(gen) { for (;;) { const s = gen.next(); if (s.done) return s.value } }
export function buildRuntimeMap(scene, opts) { return runAll(buildRuntimeSteps(scene, opts)) }

// The same build in slices: about every budgetMs the page gets control back, between two steps (MessageChannel, not a timer).
// onProgress receives each step's progress object, e.g. { phase: 'textures', pass, done, total }.
const channel = new MessageChannel()
const waiting = []   // several jobs may wait at once (map build, models, engine): one message wakes one of them, in order
channel.port1.onmessage = () => { const w = waiting.shift(); if (w) w() }
const nextTurn = () => new Promise((resolve) => { waiting.push(resolve); channel.port2.postMessage(0) })
// Gives the page a turn (use between a map build and the next heavy step, e.g. engine.init).
export const yieldTurn = nextTurn
// signal (AbortSignal): when aborted the build stops at the next slice and resolves to null; nothing is left in the scene.
export async function buildRuntimeMapAsync(scene, opts = {}, { onProgress = null, budgetMs = 40, signal = null } = {}) {
    const gen = buildRuntimeSteps(scene, opts)
    let t = performance.now()
    for (;;) {
        if (signal?.aborted) { gen.return(null); return null }
        const s = gen.next()
        if (s.done) return s.value
        if (onProgress && s.value) onProgress(s.value)
        if (performance.now() - t > budgetMs) { await nextTurn(); t = performance.now() }
    }
}
