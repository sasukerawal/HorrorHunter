// src/effects/breath.js — visible mist in cold rooms (morgue, cryo). It fills the air around the player
// while coldRoom is above zero, and drifts up and out slowly. One puff layer draw. Off on low.
import { clamp01 } from './shared.js'
import { createPuffLayer } from './puffs.js'
import * as THREE from 'three'

const COUNT = { high: 90, medium: 40, low: 0 }
const UP = new THREE.Vector3(0, 1, 0)

export function createBreath(ctx) {
    const n = COUNT[ctx.quality] ?? 0
    const layer = createPuffLayer(ctx, {
        count: n, size: 0.9, life: 4.5, rise: 0.25, spread: 2.2,
        color: 0xc9d4dc, alpha: 0.032, additive: false,
    })
    layer.setDrawCount(n)
    let on = true
    let cold = 0
    return {
        root: layer.root,
        setQuality(q) {
            const k = COUNT[q] ?? 0
            layer.setDrawCount(k)
        },
        setEnabled(v) { on = v },
        update(dt, state) {
            cold = clamp01(state.coldRoom ?? 0)
            const active = on && cold > 0.05 && n > 0
            layer.update(dt, active, ctx.camera.position, UP)
            layer.root.visible = active
        },
        dispose() { layer.dispose() },
    }
}
