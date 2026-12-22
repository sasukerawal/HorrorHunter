// src/effects/heartbeat.js — one shared pulse (0..1) driven by bpm.
// Surfaces get a dark red tint and existing lights get a few percent more intensity.
// Visual rate is capped, and the pulse is one smooth bump per beat (no double beat).
import * as THREE from 'three'
import { HEARTBEAT_MAX_HZ, damp } from './shared.js'

// Tint is small on purpose: whole-screen swing must stay under the flash limit in a dark room
const TINT = new THREE.Color(0.05, 0.003, 0.003)

export function createHeartbeat(ctx) {
    const uniforms = { uPulse: { value: 0 } }
    const mats = []
    const lights = []
    let phase = 0
    let shaped = 0
    let amount = 0.05
    let active = true

    const restore = () => {
        for (const m of mats) m.mat.emissive.copy(m.base)
        for (const l of lights) l.light.intensity = l.base
    }

    return {
        uniforms,
        get value() { return shaped },
        addMaterial(mat, gain = 1) {
            if (!mat.emissive) return
            mats.push({ mat, base: mat.emissive.clone(), gain })
        },
        // Only changes intensity of an existing light; never adds or removes one.
        addLight(light, gain = 1) { lights.push({ light, base: light.intensity, gain }) },
        setEnabled(on) {
            active = on
            if (!on) {
                shaped = 0
                uniforms.uPulse.value = 0
                restore()
            }
        },
        update(dt, state) {
            if (!active) return
            const reduced = !!state.reducedFlashing
            const fear = state.fear ?? 0
            const bpm = Math.min(220, Math.max(30, state.bpm ?? 75))
            const maxHz = reduced ? 0.8 : HEARTBEAT_MAX_HZ
            const hz = Math.min(bpm / 60, maxHz)
            phase = (phase + dt * hz) % 1
            const raw = 0.5 - 0.5 * Math.cos(phase * Math.PI * 2)
            shaped = raw * raw * raw
            // calm: subtle; fear: stronger. Reduced flashing halves the strength.
            const target = (reduced ? 0.4 : 1) * (0.02 + fear * 0.12)
            amount = damp(amount, target, 3, dt)
            uniforms.uPulse.value = shaped * (0.35 + 0.65 * fear) * (reduced ? 0.4 : 1)
            for (const m of mats) {
                const k = shaped * amount * m.gain
                m.mat.emissive.setRGB(m.base.r + TINT.r * k, m.base.g + TINT.g * k, m.base.b + TINT.b * k)
            }
            // Light level: at most about 5% at full fear, so the whole-screen brightness stays under the flash threshold.
            for (const l of lights) l.light.intensity = l.base * (1 + shaped * amount * 0.05 * l.gain)
        },
        dispose() { restore() },
    }
}
