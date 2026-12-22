// src/effects/exitOpen.js — only what the phase2 exit door does not already draw: a soft spill on the floor in
// front of the door (under the engine's green floor quad, fading past its edge) and low steam at the threshold.
// The door leaf, frame, sign and floor quad are drawn by phase2 engine.js _buildExitIndicators.
// Draws: spill 1 + steam 1 on high; low: spill only.
import * as THREE from 'three'
import { damp } from './shared.js'
import { createPuffLayer } from './puffs.js'

const SPILL_FS = `
uniform float uStrength;
uniform vec3 uColor;
varying vec2 vUv;
void main() {
    vec2 p = vUv * 2.0 - 1.0;
    // soft elliptic falloff, brighter toward the door (uv.y = 1 at the door side)
    float r = length(vec2(p.x * 0.8, p.y * 0.9));
    float a = exp(-r * r * 2.2) * uStrength;
    if (a < 0.002) discard;
    gl_FragColor = vec4(uColor, a);
}`

const SPILL_VS = `
varying vec2 vUv;
void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`

// door states agreed with the maps agent: closed red, powering amber, open green
const STATE = {
    closed: { col: [1.0, 0.12, 0.08], level: 0.12 },
    powering: { col: [1.0, 0.6, 0.12], level: 0.35 },
    open: { col: [0.3, 1.0, 0.45], level: 1.0 },
}

export function createExitOpen(ctx, anchor = {}) {
    // the anchor can move (the active exit changes per round); null hides spill and steam
    let hasAnchor = !!anchor.position
    const pos = anchor.position ?? new THREE.Vector3(0, 0, 0)
    const normal = anchor.normal ?? new THREE.Vector3(0, 0, 1)
    let steamPos = anchor.steamPos ?? pos.clone().addScaledVector(normal, 0.8)
    const up = new THREE.Vector3(0, 1, 0)

    // floor spill: in front of the door, lying flat
    const floorU = { uStrength: { value: 0 }, uColor: { value: new THREE.Color(1.0, 0.86, 0.66) } }
    const floorMat = new THREE.ShaderMaterial({ uniforms: floorU, vertexShader: SPILL_VS, fragmentShader: SPILL_FS, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })
    const floorGeo = new THREE.PlaneGeometry(3.0, 3.2)
    const floor = new THREE.Mesh(floorGeo, floorMat)
    floor.rotation.set(-Math.PI / 2, 0, 0)
    floor.position.copy(pos).addScaledVector(normal, 1.0)
    floor.position.y = 0.02
    const floorBase = new THREE.Vector3()

    const steam = createPuffLayer(ctx, { count: 40, size: 0.55, life: 5, rise: 0.8, spread: 0.7, color: 0xc8ccd2, alpha: 0.4, additive: false })
    let openAge = -1   // seconds since the door opened; -1 while it is not open

    const group = new THREE.Group()
    group.add(floor)
    ctx.scene.add(group)

    let on = true
    let amount = 0

    function setAnchor(a) {
        hasAnchor = !!a
        if (!a) return
        floorBase.copy(a.position).addScaledVector(a.normal, 1.0)
        floor.position.set(floorBase.x, 0.02, floorBase.z)
        steamPos = a.steamPos ?? a.position.clone().addScaledVector(a.normal, 0.8)
    }
    setAnchor(hasAnchor ? anchor : null)

    function setQ(q) {
        const hi = q !== 'low'
        steam.setDrawCount(hi ? 40 : 0)
        steam.root.visible = hi
        // floor spill: one draw on every quality
    }
    setQ(ctx.quality)

    return {
        root: group,
        setAnchor,
        setQuality: setQ,
        setEnabled(v) { on = v; group.visible = v },
        update(dt, state) {
            const st = STATE[state.exitState] ? state.exitState : (state.exitOpen ? 'open' : 'closed')
            const target = STATE[st]
            amount = damp(amount, on ? target.level : 0, 1.2, dt)
            // colour eases toward the state colour, so a change reads as a fade
            for (const u of [floorU]) u.uColor.value.lerp(new THREE.Color(...target.col), 1 - Math.exp(-3 * dt))
            const reducedK = state.reducedFlashing ? 0.6 : 1
            // spill kept low: at 6 m it was a white carpet
            floorU.uStrength.value = amount * 0.2 * reducedK
            group.visible = on && hasAnchor && amount > 0.002
            // steam: a burst for the first 3 s after opening, then calm; reduced motion: a thin haze only
            openAge = st === 'open' ? (openAge < 0 ? 0 : openAge + dt) : -1
            const gain = state.reducedFlashing ? 0.12 : (openAge >= 0 && openAge < 3 ? 1 : 0.3)
            steam.update(dt, on && hasAnchor && ctx.quality !== 'low' ? amount * gain : 0, steamPos, up)
        },
        dispose() {
            floorGeo.dispose(); floorMat.dispose()
            steam.dispose()
            ctx.scene.remove(group)
        },
    }
}
