// src/effects/wetFloor.js — wet floor with a fake lamp reflection and ripples from moving players.
// The reflection is analytic (mirror lamp positions as uniforms), so there is no second scene render.
// Ripples: one loop over up to 8 movers in the floor shader.
import * as THREE from 'three'
import { damp, chainPatch, unchainPatch } from './shared.js'
import { ROLE_LIGHT } from '../world/buildMap.js'   // the hunter sees no lamp light, so no lamp reflections either

const MAX_LAMPS = 4
const MAX_RIPPLES = 8

export function createWetFloor(ctx) {
    const uniforms = {
        uTime: { value: 0 },
        uWet: { value: 1 },
        uWetLamp: ROLE_LIGHT,
        uLamps: { value: Array.from({ length: MAX_LAMPS }, () => new THREE.Vector3()) },
        uLampCount: { value: 0 },
        uRipples: { value: Array.from({ length: MAX_RIPPLES }, () => new THREE.Vector4()) },
        uRippleCount: { value: 0 },
        uRippleSpeed: { value: 5 },
    }
    const patched = []
    let wetAmt = 1
    let on = true
    const lampCap = (q) => (q === 'high' ? 4 : q === 'medium' ? 2 : 1)
    const rippleCap = (q) => (q === 'high' ? 8 : q === 'medium' ? 4 : 2)
    let lampCount = 0
    let lampLimit = lampCap(ctx.quality)
    let rippleLimit = rippleCap(ctx.quality)

    function patch(mat) {
        if (!mat || !(mat.isMeshStandardMaterial || mat.isMeshLambertMaterial)) return
        if (mat.isMeshStandardMaterial) mat.roughness = Math.min(mat.roughness, 0.22)
        chainPatch(mat, 'fx-wet', (shader) => {
            Object.assign(shader.uniforms, uniforms)
            shader.vertexShader = shader.vertexShader
                .replace('#include <common>', '#include <common>\nvarying vec3 vWetPos;')
                .replace('#include <project_vertex>', '#include <project_vertex>\nvWetPos = (modelMatrix * vec4(transformed, 1.0)).xyz;')
            shader.fragmentShader = shader.fragmentShader
                .replace('#include <common>', `#include <common>
varying vec3 vWetPos;
uniform float uTime;
uniform float uWet;
uniform float uWetLamp;
uniform vec3 uLamps[${MAX_LAMPS}];
uniform int uLampCount;
uniform vec4 uRipples[${MAX_RIPPLES}];
uniform int uRippleCount;
uniform float uRippleSpeed;`)
                .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
{
    vec3 camP = cameraPosition;
    vec3 refl = vec3(0.0);
    for (int i = 0; i < ${MAX_LAMPS}; i++) {
        if (i >= uLampCount) break;
        vec3 L = uLamps[i];
        vec3 M = vec3(L.x, -L.y, L.z);              // mirror image of the lamp under the floor
        float t = camP.y / max(camP.y - M.y, 0.001);
        vec3 F = camP + (M - camP) * t;             // where the reflection sits on the floor
        float d = length(vWetPos.xz - F.xz);
        refl += vec3(1.0, 0.9, 0.75) * exp(-d * d * 6.0) * 0.35;
    }
    float rip = 0.0;
    for (int i = 0; i < ${MAX_RIPPLES}; i++) {
        if (i >= uRippleCount) break;
        vec4 r = uRipples[i];
        float d = length(vWetPos.xz - r.xy);
        rip += sin(d * 9.0 - uTime * uRippleSpeed) * exp(-d * 1.8) * r.z;
    }
    // floor only: the reflection and ripples need an up-facing surface
    float fm = smoothstep(0.6, 0.85, abs(normalize(cross(dFdx(vWetPos), dFdy(vWetPos))).y));
    totalEmissiveRadiance += uWet * fm * (refl * uWetLamp + vec3(0.25, 0.32, 0.4) * rip * 0.12);
}`)
        })
        patched.push(mat)
    }

    return {
        patch,
        setEnabled(v) { on = v },
        setQuality(q) {
            lampLimit = lampCap(q)
            rippleLimit = rippleCap(q)
        },
        // Lamp positions for the reflection (world space). Up to 4 used.
        setLamps(list) {
            // only real vectors: a NaN here blanks every lit surface
            const ok = (list || []).filter((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z))
            lampCount = Math.min(ok.length, MAX_LAMPS)
            for (let i = 0; i < lampCount; i++) uniforms.uLamps.value[i].copy(ok[i])
        },
        update(dt, state) {
            uniforms.uTime.value = ctx.now()
            uniforms.uRippleSpeed.value = state.reducedFlashing ? 2 : 5
            const want = on ? 1 : 0
            wetAmt = damp(wetAmt, want, 4, dt)
            uniforms.uWet.value = wetAmt
            uniforms.uLampCount.value = Math.min(lampCount, lampLimit)
            // Movers: speed sets ripple strength. No allocations; the vectors are reused.
            const movers = state.movers || []
            let n = 0
            for (let i = 0; i < movers.length && n < rippleLimit; i++) {
                const m = movers[i]
                const sp = m.speed ?? 0
                if (sp <= 0.05) continue
                uniforms.uRipples.value[n].set(m.x, m.z, Math.min(1, sp / 4), 0)
                n++
            }
            uniforms.uRippleCount.value = n
        },
        dispose() {
            for (const m of patched) unchainPatch(m, 'fx-wet')
            patched.length = 0
        },
    }
}
