// src/effects/hunterPulse.js — soft directional ripple: a band at a screen angle, with a strength.
// It carries a direction and strength only, never an exact position.
// Values go into the final pass uniforms (or the CSS fallback), so it costs no draw calls.
import * as THREE from 'three'

const _cam = new THREE.Vector3()
const _right = new THREE.Vector3()
const _up = new THREE.Vector3()

// Screen angle (radians, 0 = right, PI/2 = up) of a world direction, relative to the camera's view.
export function screenAngleFor(camera, worldDir) {
    camera.updateMatrixWorld()
    _right.setFromMatrixColumn(camera.matrixWorld, 0)
    _up.setFromMatrixColumn(camera.matrixWorld, 1)
    _cam.copy(worldDir).normalize()
    return Math.atan2(_cam.dot(_up), _cam.dot(_right))
}

export function createHunterPulse(ctx) {
    const uniforms = {
        uPulseAngle: { value: 0 },
        uPulseAmp: { value: 0 },
        uPulseWidth: { value: 0.6 },
    }
    let angle = 0
    let energy = 0
    let t0 = -1e4
    let on = true

    return {
        uniforms,
        // angle: screen angle; strength: 0..1
        trigger(a, strength = 1) {
            angle = a
            energy = Math.max(0, Math.min(1, strength))
            t0 = ctx.now()
        },
        setEnabled(v) { on = v; if (!v) uniforms.uPulseAmp.value = 0 },
        update(dt, state) {
            if (!on) return
            const age = ctx.now() - t0
            // slow attack, then a long fade: no sharp edge
            const attack = Math.min(1, Math.max(0, age / 0.6))
            const env = energy * attack * attack * Math.exp(-Math.max(0, age) * 0.9)
            uniforms.uPulseAngle.value = angle
            uniforms.uPulseAmp.value = env * (state.reducedFlashing ? 0.6 : 1)
            uniforms.uPulseWidth.value = 0.6
        },
        dispose() {},
    }
}
