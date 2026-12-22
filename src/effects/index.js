// src/effects/index.js — one manager for every visual effect.
//
// const fx = createEffects({ scene, camera, renderer, quality: 'high', reducedFlashing: false, exit })
// fx.addVeinMaterial(wallMat); fx.addPulseMaterial(wallMat, 1); fx.addPulseLight(lamp, 1)
// fx.addWetMaterial(floorMat); fx.addDissolveMaterial(preyMat); fx.setLamps([lampPos])
// fx.update(dt, state)   state: { fear, bpm, phasing, matchProgress, exitState, exitOpen, quality, reducedFlashing,
//                                 flashlight, coldRoom, movers:[{x,z,speed}], phasePos }
//                          exitState: 'closed' (red) | 'powering' (amber) | 'open' (green); exitOpen is the fallback
// fx.render(scene, camera)  — replaces renderer.render for the main scene
// fx.warmup(); fx.dispose()
// Triggers: fx.netImpact(pos, normal, centre, radius), fx.bloodDrop(pos, dirOrNull, size), fx.hunterPulse(dirWorld, strength), fx.setEnabled(name, on)
// Veins: fx.setVeinSeeds([corners, door frames, heart]); only floor, wall and door materials get addVeinMaterial
//
// No lights are added or removed. The only light touched is an existing one (intensity only).
import * as THREE from 'three'
import { makeNoiseTexture, EventBudget } from './shared.js'
import { createHeartbeat } from './heartbeat.js'
import { createVeins } from './veins.js'
import { createDust } from './dust.js'
import { createBreath } from './breath.js'
import { createDissolve } from './dissolve.js'
import { createNetImpact } from './netImpact.js'
import { createBloodTrail } from './bloodTrail.js'
import { createWetFloor } from './wetFloor.js'
import { createExitOpen } from './exitOpen.js'
import { createHunterPulse, screenAngleFor } from './hunterPulse.js'
import { createFinalPass } from './postfx.js'

const NAMES = ['heartbeat', 'veins', 'dust', 'breath', 'dissolve', 'net', 'blood', 'wet', 'exit', 'pulse', 'post']
export const EFFECT_NAMES = NAMES   // for ?fx=name,name

export function createEffects({ scene, camera, renderer, quality = 'high', reducedFlashing = false, exit = {} }) {
    let q = quality
    let elapsed = 0
    const noise = makeNoiseTexture(THREE, 128)
    const budget = new EventBudget()
    const ctx = { scene, camera, renderer, noise, budget, quality: q, now: () => elapsed }

    const heartbeat = createHeartbeat(ctx)
    const veins = createVeins(ctx, heartbeat)
    const dust = createDust(ctx)
    const breath = createBreath(ctx)
    const dissolve = createDissolve(ctx)
    const net = createNetImpact(ctx)
    const blood = createBloodTrail(ctx)
    const wet = createWetFloor(ctx)
    const exitFx = createExitOpen(ctx, exit)
    const pulse = createHunterPulse(ctx)
    const post = createFinalPass(ctx, heartbeat.uniforms, pulse.uniforms)

    const modules = {
        heartbeat, veins, dust, breath, dissolve, net, blood, wet, exit: exitFx, pulse, post,
    }
    const enabled = {}
    for (const k of NAMES) enabled[k] = true

    // Warm one object per module so every program compiles before the first frame that needs it.
    const everyRoot = () => [dust.root, breath.root, dissolve.root, net.root, blood.root, exitFx.root]

    function applyQuality(next) {
        q = next
        ctx.quality = next
        for (const k of Object.keys(modules)) modules[k].setQuality?.(next)
        dissolve.setQuality(next)
        wet.setQuality(next)
        post.setQuality(next)
    }

    const state = {
        fear: 0, bpm: 75, phasing: false, matchProgress: 0, exitOpen: false,
        reducedFlashing: !!reducedFlashing, flashlight: true, coldRoom: 0, movers: [], phasePos: null,
    }

    return {
        modules,
        get quality() { return q },
        addVeinMaterial: (mat) => veins.patch(mat),
        addPulseMaterial: (mat, gain = 1) => heartbeat.addMaterial(mat, gain),
        addPulseLight: (light, gain = 1) => heartbeat.addLight(light, gain),
        addWetMaterial: (mat) => wet.patch(mat),
        addDissolveMaterial: (mat) => dissolve.patch(mat),
        addDissolveBody: (mats, minY, maxY) => dissolve.addBody(mats, minY, maxY),
        setDissolveBodyPhasing: (body, v) => dissolve.setBodyPhasing(body, v),
        removeDissolveBody: (body) => dissolve.removeBody(body),
        setExitAnchor: (a) => exitFx.setAnchor(a),
        setVeinSeeds: (list) => veins.setSeeds(list),
        setDissolveBounds: (minY, maxY, centre) => dissolve.setBounds(minY, maxY, centre),
        setDissolveProgress: (p) => dissolve.setProgress(p),
        setLamps: (list) => wet.setLamps(list),
        setQuality: applyQuality,
        setReducedFlashing(v) { state.reducedFlashing = !!v },
        setEnabled(name, on) {
            if (!(name in enabled)) return
            enabled[name] = !!on
            const m = modules[name]
            m.setEnabled?.(!!on)
        },
        netImpact(pos, normal, centre, radius) { if (enabled.net) net.spawn(pos, normal, centre, radius) },
        bloodDrop(pos, dir = null, size = 0.1) { if (enabled.blood) blood.drop(pos, dir, size) },
        hunterPulse(dirWorld, strength = 1) {
            if (!enabled.pulse) return
            pulse.trigger(screenAngleFor(camera, dirWorld), strength)
        },

        update(dt, incoming = {}) {
            // Copy fields, so callers keep their own object.
            Object.assign(state, incoming)
            if (incoming.quality && incoming.quality !== q) applyQuality(incoming.quality)
            if (incoming.reducedFlashing !== undefined) state.reducedFlashing = !!incoming.reducedFlashing
            elapsed += dt
            budget.update(dt)
            // Every module always updates, so a disabled effect settles to zero instead of freezing.
            heartbeat.update(dt, state)
            veins.update(dt, state)
            dust.update(dt, state)
            breath.update(dt, state)
            dissolve.update(dt, state)
            net.update(dt, state)
            blood.update(dt, state)
            wet.update(dt, state)
            exitFx.update(dt, state)
            pulse.update(dt, state)
            post.update(dt, state)
        },

        // Main scene render. Returns true when the final pass ran.
        render(s = scene, c = camera) {
            if (!enabled.post || q === 'low') {
                post.render(s, c)            // low: direct render, no target
                return false
            }
            return post.render(s, c)
        },

        target() { return enabled.post && q !== 'low' ? post.target() : null },

        // Compiles every program now (visible objects only), so the first use does not stutter.
        // Async compile (compileAsync when available) so the first use of an effect does not stutter.
        warmup() {
            // every object of every effect is shown and attached for the compile, then put back as it was
            const roots = everyRoot()
            const saved = []
            const added = []
            for (const r of roots) {
                r.traverse((o) => { saved.push([o, o.visible]); o.visible = true })
                if (!r.parent) { scene.add(r); added.push(r) }
            }
            // sync compile: compileAsync threw an isReady error in this three build
            try {
                post.warm(scene, camera)
                renderer.compile(post.quadScene, post.quadCam)
            } finally {
                for (const [o, v] of saved) o.visible = v
                for (const r of added) scene.remove(r)
            }
        },

        stats() {
            return { elapsed, quality: q, enabled: { ...enabled } }
        },

        dispose() {
            for (const k of Object.keys(modules)) modules[k].dispose?.()
            noise.dispose()
        },
    }
}
