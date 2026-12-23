// src/effectsHook.js — attaches the visual effects (src/effects/) to the engine.
// main.js: attach once after engine.init(), update(dt, state) each frame, events from netgun / hunter / prey.
// attach() sets engine.fx so the engine's render() calls render() in place of renderer.render().
import { EFFECT_NAMES } from './effects/index.js'
import * as THREE from 'three'
import { createEffects } from './effects/index.js'

const MAX_VEIN_SEEDS = 24
const FLOOR_Y = 0.05

let fx = null
let eng = null
let renderHook = null
let activeExit = null     // the exit group of the room the server picked (engine._exitRoom), or null
const bodies = new Map()  // prey group -> dissolve body
const litMats = []        // the map materials this hook patched

// Vein seeds: the door frames (start at fear 0) and room centres (start at fear 0.25), at most MAX_VEIN_SEEDS.
function veinSeeds(rooms, doors) {
    const out = []
    for (const d of doors) out.push({ x: d.position.x, y: 1.2, z: d.position.z, t: 0 })
    for (const r of rooms) out.push({ x: r.x, y: FLOOR_Y, z: r.z, t: 0.25 })
    return out.slice(0, MAX_VEIN_SEEDS)
}

// Exit anchor from an engine exit door group (same wall, same normal, same position).
function exitAnchor(group) {
    const n = new THREE.Vector3(Math.sin(group.rotation.y), 0, Math.cos(group.rotation.y))
    const p = group.position.clone()
    return {
        position: p.clone().addScaledVector(n, 0.02).setY(2.3),
        normal: n,
        steamPos: p.clone().addScaledVector(n, 0.7),
    }
}

// The exit that the server picked (powering or open), from the engine. No exit known: null.
function findActiveExit(engine) {
    if (!engine._exitRoom) return null   // no room known: show nothing
    return engine.activeExit?.()?.group ?? null
}

let reduced = false   // the player's flashing setting, from attach() and setReducedFlashing()

export function attach(engine, mapData, quality = 'high', reducedFlashing = false) {
    detach()
    reduced = !!reducedFlashing
    eng = engine
    fx = createEffects({ scene: engine.scene, camera: engine.camera, renderer: engine.renderer, quality, reducedFlashing, exit: {} })

    // materials: the map's own (Lambert or Standard, opaque). Floor, wall and door get veins.
    const seen = new Set()
    engine.scene.traverse((o) => {
        if (!o.isMesh || !o.userData.mat) return
        const m = o.material
        if (!m || Array.isArray(m) || seen.has(m) || m.transparent) return
        if (!(m.isMeshLambertMaterial || m.isMeshStandardMaterial)) return
        seen.add(m)
        litMats.push(m)
        if (['floor', 'wall', 'door'].includes(o.userData.mat)) fx.addVeinMaterial(m)
        fx.addPulseMaterial(m, 1)
        fx.addWetMaterial(m)
    })
    fx.setVeinSeeds(veinSeeds(engine.rooms ?? [], engine.doors ?? []))
    fx.setLamps((mapData?.roomLights ?? []).map((l) => l.light.position))
    fx.setEnabled('exit', false)
    // fx.warmup() runs in Engine.compileAll, when every light of the match exists

    // the engine calls this from its render() instead of drawing the scene itself
    renderHook = { render: () => render(), target: () => fx?.target() ?? null, warm: () => fx?.warmup() }
    engine.fx = renderHook
    return fx
}

// A prey body (the client's peer mesh): its own uniforms, so one body can phase without the others.
// Call once per body after its model is built.
// The prey body is gone: drop it from the hook and from the dissolve list
export function forgetPrey(group) {
    if (!fx || !bodies.has(group)) return
    fx.removeDissolveBody(bodies.get(group))
    bodies.delete(group)
}

export function setPrey(group) {
    if (!fx || !group || bodies.has(group)) return
    const mats = []
    group.traverse((o) => { if (o.isMesh && !mats.includes(o.material)) mats.push(o.material) })
    const box = new THREE.Box3().setFromObject(group)
    bodies.set(group, fx.addDissolveBody(mats, box.min.y, box.max.y))
}

// Phasing for one prey body: on dissolves it, off brings it back.
// Returns true when the dissolve shows it; false: the caller fades the body itself.
export function setPhasing(group, on) {
    if (!fx || !bodies.has(group) || !fx.stats().enabled.dissolve) return false
    fx.setDissolveBodyPhasing(bodies.get(group), on)
    return true
}

// One failure switches the effects off for the rest of the session: the game keeps going, and the error is logged once.
let reported = false
function fail(where, e) {
    if (!reported) { reported = true; console.error(`[fx] ${where} failed, effects are off for this session:`, e) }
    detach()
}

// ?fx=0 switches every effect off; ?fx=veins,net keeps only the named ones (names from effects/index.js).
export function parseFxParam(search) {
    const v = new URLSearchParams(search).get('fx')
    if (v === null) return { off: false, only: null }
    if (v === '0') return { off: true, only: null }
    return { off: false, only: new Set(v.split(',').map((s) => s.trim()).filter(Boolean)) }
}

export function applyOnly(only) {
    if (!fx || !only) return
    for (const k of EFFECT_NAMES) fx.setEnabled(k, only.has(k))
}

export function update(dt, state = {}) {
    if (!fx || eng?.contextLost) return
    try { updateNow(dt, state) } catch (e) { fail('update', e) }
}

function updateNow(dt, state) {
    // the exit that the server picked: spill and steam follow it, and nothing shows while no room is known
    const g = findActiveExit(eng)
    if (g !== activeExit) {
        activeExit = g
        fx.setExitAnchor(g ? exitAnchor(g) : null)
    }
    fx.setEnabled('exit', !!g && g.visible)
    fx.update(dt, {
        fear: state.fear ?? 0,
        viewFear: state.viewFear ?? state.fear ?? 0,
        bpm: state.bpm ?? 75,
        phasing: !!state.phasing,
        matchProgress: state.matchProgress ?? 0,
        exitState: eng?._exitState ?? 'closed',
        quality: fx.quality,
        reducedFlashing: state.reducedFlashing ?? reduced,
        flashlight: !!eng?.flashlightOn,
        coldRoom: state.coldRoom ?? 0,
        movers: state.movers ?? [],
        phasePos: state.phasePos ?? null,
    })
}

// The engine calls this from its render(): the scene, then the post pass, into the default framebuffer.
export function render() {
    if (!fx || eng?.contextLost) return false
    try { return fx.render(eng.scene, eng.camera) } catch (e) {
        // draw this frame without effects, then the hook is gone
        const ctx = eng
        fail('render', e)
        if (ctx) { ctx.renderer.setRenderTarget(null); ctx.renderer.render(ctx.scene, ctx.camera) }
        return true
    }
}

// Events
export function netHit(point, normal, centre, radius) { fx?.netImpact(point, normal, centre, radius) }
export function blood(pos, dir = null, size = 0.1) { fx?.bloodDrop(pos, dir, size) }
export function pulse(dirWorld, strength = 1) { fx?.hunterPulse(dirWorld, strength) }
export function setQuality(q) { fx?.setQuality(q) }
export function setReducedFlashing(v) { reduced = !!v; fx?.setReducedFlashing(v) }

export function detach() {
    if (eng && eng.fx === renderHook) eng.fx = null
    if (fx) fx.dispose()     // each module unchains its own patches
    fx = null
    eng = null
    renderHook = null
    activeExit = null
    bodies.clear()
    litMats.length = 0
}
