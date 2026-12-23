// src/mapPrebuild.js — builds the match map while the lobby waits, so START only hands it over.
// One build at a time: a different map (the host changed it) stops the old build and throws its meshes away.
import * as THREE from 'three'
import { buildRuntimeMapAsync, yieldTurn } from './mapRuntime.js'
import { prewarmEngineTextures } from './engine.js'
import { AssetManager, graphicsQuality } from './assets.js'

// ── assets: loaded once, from the lobby on ──
let assetsPromise = null
export function preloadAssets() {
    if (!assetsPromise) {
        const am = new AssetManager()
        // the four prop models stand only in the old map (?oldmap=1): the maps of today do not place them, so do not download them
        const old = new URLSearchParams(window.location.search).get('oldmap') === '1'
        assetsPromise = (old ? am.loadAll() : Promise.resolve()).then(async () => {
            await yieldTurn()
            prewarmEngineTextures()   // canvases for the exit signs: drawn here, not at START
            return am
        })
        assetsPromise.catch(() => { assetsPromise = null })   // a failure can be retried
    }
    return assetsPromise
}

// ── map build ──
let entry = null            // { mapId, holder, abort, state: 'building'|'done'|'failed'|'discarded', mapData, error, promise }
let listener = null         // (progress, entry) for the loading bar; set by main while a match loads
export function listenPrebuild(fn) { listener = fn }


export function startPrebuild(mapId) {
    if (entry && entry.mapId === mapId && entry.state !== 'failed') return entry
    discardPrebuild()
    resetPrebuildProgress()
    const e = { mapId, holder: new THREE.Group(), abort: new AbortController(), state: 'building', mapData: null, error: null, progress: null }
    e.promise = buildRuntimeMapAsync(e.holder, { quality: graphicsQuality(), mapId }, {
        signal: e.abort.signal,
        onProgress: (p) => { e.progress = p; if (listener) listener(p, e) },
    }).then((mapData) => {
        if (e.abort.signal.aborted || !mapData) return null
        e.mapData = mapData
        e.state = 'done'
        return e
    }).catch((err) => {
        if (!e.abort.signal.aborted) { e.state = 'failed'; e.error = err; console.error('[map] build failed', err) }
        return null
    })
    entry = e
    return e
}

// Stops a build in progress and disposes a finished one that was not taken.
export function discardPrebuild() {
    const e = entry
    if (!e) return
    entry = null
    e.abort.abort()
    if (e.state === 'done' && e.mapData) e.mapData.dispose?.()
    e.holder.clear()
    e.state = 'discarded'
}

// START: the map for mapId, waiting for the build if it is still running. Throws if the build failed.
export async function takeMap(mapId) {
    let e = entry
    if (!e || e.mapId !== mapId || e.state === 'failed' || e.state === 'discarded') e = startPrebuild(mapId)
    const done = await e.promise
    if (!done || e.state !== 'done') throw new Error(e.error?.message || 'the map did not finish building')
    if (entry === e) entry = null          // now owned by the engine: a later discard must not dispose it
    return { holder: e.holder, mapData: e.mapData, mapId }
}

// ── progress as one fraction 0..1, from the real steps. Textures 0–0.3, rooms 0.3–0.45, props 0.45–0.85, meshes 0.85–0.95 ──
const TEX_PASS = { noise: 0, height: 1, normal: 2, colour: 3 }
let texPasses = 0, lastPass = null
export function prebuildFraction(p) {
    if (!p) return 0
    const frac = (done, total) => (total > 0 ? Math.min(1, done / total) : 0)
    if (p.phase === 'textures') {
        if (p.pass === 'noise' && lastPass !== 'noise') texPasses++
        lastPass = p.pass
        const idx = Math.max(0, texPasses - 1) * 4 + (TEX_PASS[p.pass] ?? 0)
        return 0.3 * Math.min(1, (idx + frac(p.done, p.total)) / 8)
    }
    if (p.phase === 'rooms') return 0.3 + 0.15 * frac(p.done, p.total)
    if (p.phase === 'props') return 0.45 + 0.4 * frac(p.done, p.total)
    if (p.phase === 'mesh') return 0.85 + 0.1 * frac(p.done, p.total)
    return 0
}
export function resetPrebuildProgress() { texPasses = 0; lastPass = null }
