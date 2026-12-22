// src/effects/dissolve.js — the body burns away from the feet up.
// A front rises over the body's height. Below it the body is gone; just above it a hot edge glows,
// a dark char band follows, and ash drifts off the front. At full progress only a faint shimmer remains.
// Shader patch on the body's materials (chained, so the level's own patch still runs). One Points draw for ash.
import * as THREE from 'three'
import { damp, clamp01, chainPatch, unchainPatch } from './shared.js'

const TAG = 'fx-dissolve'
const ASH = { high: 160, medium: 60, low: 0 }

const GLSL_COMMON = `
varying vec3 vDsWorld;
uniform float uDsOn;
uniform float uDsProgress;
uniform float uDsMin;
uniform float uDsMax;
uniform sampler2D uDsNoise;
uniform vec3 uDsEdge;
uniform float uDsCheap;
float gRim = 0.0;
float gChar = 0.0;
`

const GLSL_CLIP = `
#include <clipping_planes_fragment>
if (uDsOn > 0.5) {
    float nz = texture2D(uDsNoise, vDsWorld.xz * 1.1 + vDsWorld.y * 0.6).r;
    float front = mix(uDsMin - 0.2, uDsMax + 0.2, uDsProgress);
    // burn > 0 is burnt away; the front is jagged by noise
    float burn = front + (nz - 0.5) * 0.22 - vDsWorld.y;
    if (burn > 0.0) {
        // low quality: a dithered fringe at the edge instead of a smooth one
        if (uDsCheap < 0.5 || burn > 0.02 || fract(dot(gl_FragCoord.xy, vec2(0.5, 0.25))) > 0.5) discard;
    }
    gRim = smoothstep(-0.07, -0.03, burn) * (1.0 - smoothstep(-0.01, 0.0, burn));
    gChar = smoothstep(-0.22, -0.07, burn) * (1.0 - smoothstep(-0.07, -0.02, burn)) * 0.9;
}
`

const GLSL_EMIT = `
#include <emissivemap_fragment>
totalEmissiveRadiance += uDsEdge * gRim * 3.2;
`

const GLSL_COLOR = `
#include <color_fragment>
diffuseColor.rgb *= 1.0 - 0.85 * gChar;
`

const ASH_VS = `
uniform float uTime;
uniform float uProgress;
uniform float uMin;
uniform float uMax;
uniform float uOn;
uniform float uShimmer;
uniform vec3 uCenter;
uniform float uProjScale;
attribute vec4 aSeed;
varying float vA;
void main() {
    float fy = mix(uMin - 0.2, uMax + 0.2, uProgress);
    float life = fract(uTime * (0.22 + 0.1 * aSeed.x) + aSeed.y);
    float ang = aSeed.z * 6.2831 + life * 2.0;
    vec3 p = uCenter + vec3(cos(ang) * (0.22 + 0.2 * aSeed.w) + life * 0.5, fy + life * 1.1, sin(ang) * 0.25 - life * 0.1);
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = min(7.0 * uProjScale / max(-mv.z, 0.1), 9.0);
    float live = uOn * step(0.02, uProgress) * step(uProgress, 0.98);
    float shimmer = uOn * uShimmer * step(0.5, fract(aSeed.x * 7.0 + uTime * 0.6));
    vA = live * (1.0 - life) * smoothstep(0.0, 0.15, life) * 0.9 + shimmer * 0.25;
}`

const ASH_FS = `
varying float vA;
void main() {
    vec2 c = gl_PointCoord * 2.0 - 1.0;
    float a = (1.0 - smoothstep(0.0, 1.0, dot(c, c))) * vA;
    if (a < 0.004) discard;
    gl_FragColor = vec4(vec3(1.0, 0.55, 0.22) * 0.9, a);
}`

export function createDissolve(ctx) {
    const uniforms = {
        uDsOn: { value: 0 },
        uDsProgress: { value: 0 },
        uDsMin: { value: 0 },
        uDsMax: { value: 1.8 },
        uDsNoise: { value: ctx.noise },
        uDsEdge: { value: new THREE.Color(1.0, 0.42, 0.1) },
        uDsCheap: { value: ctx.quality === 'low' ? 1 : 0 },
    }
    const ashN = ASH[ctx.quality] ?? 0
    const geo = new THREE.BufferGeometry()
    const pos = new Float32Array(Math.max(ashN, 1) * 3)
    const seeds = new Float32Array(Math.max(ashN, 1) * 4)
    for (let i = 0; i < seeds.length; i++) seeds[i] = Math.random()
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4))
    const ashU = {
        uTime: { value: 0 },
        uProgress: uniforms.uDsProgress,
        uMin: uniforms.uDsMin,
        uMax: uniforms.uDsMax,
        uOn: uniforms.uDsOn,
        uShimmer: { value: 0 },
        uCenter: { value: new THREE.Vector3() },
        uProjScale: { value: 600 },
    }
    const ashMat = new THREE.ShaderMaterial({
        uniforms: ashU, vertexShader: ASH_VS, fragmentShader: ASH_FS,
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    })
    const ash = new THREE.Points(geo, ashMat)
    ash.frustumCulled = false
    ash.visible = false
    ctx.scene.add(ash)
    ash.count = ashN
    geo.setDrawRange(0, ashN)

    const patched = []
    let on = true
    let manual = null   // set by setProgress() for stills
    let target = 0

    // one uniform set per prey body, so each body phases on its own; the shared set drives the ash and the stills
    const bodies = []
    function makeSet(minY, maxY) {
        return {
            uDsOn: { value: 1 }, uDsProgress: { value: 0 }, uDsMin: { value: minY }, uDsMax: { value: maxY },
            uDsNoise: uniforms.uDsNoise, uDsEdge: uniforms.uDsEdge, uDsCheap: uniforms.uDsCheap,
        }
    }

    function patch(mat, set = uniforms) {
        if (!mat || !mat.isMeshLambertMaterial && !mat.isMeshStandardMaterial) return
        chainPatch(mat, TAG, (sh) => {
            Object.assign(sh.uniforms, set)
            sh.vertexShader = sh.vertexShader
                .replace('#include <common>', '#include <common>\nvarying vec3 vDsWorld;')
                .replace('#include <project_vertex>', '#include <project_vertex>\nvDsWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;')
            sh.fragmentShader = sh.fragmentShader
                .replace('#include <common>', '#include <common>\n' + GLSL_COMMON)
                .replace('#include <clipping_planes_fragment>', GLSL_CLIP)
                .replace('#include <color_fragment>', GLSL_COLOR)
                .replace('#include <emissivemap_fragment>', GLSL_EMIT)
        })
        patched.push(mat)
    }

    return {
        patch,
        root: ash,
        // body bounds in world y (feet to head) and the centre for the ash
        setBounds(minY, maxY, centre) {
            uniforms.uDsMin.value = minY
            uniforms.uDsMax.value = maxY
            ashU.uCenter.value.copy(centre)
        },
        // stills for the sequence shots: set the progress directly (0..1)
        setProgress(p) {
            manual = p === null || p === undefined || p < 0 ? null : clamp01(p)
            if (manual !== null) uniforms.uDsProgress.value = manual
        },
        setQuality(q) {
            uniforms.uDsCheap.value = q === 'low' ? 1 : 0
        },
        setEnabled(v) { on = v },
        // a prey body: its own materials and uniforms, phased by setBodyPhasing
        addBody(mats, minY, maxY) {
            const body = { set: makeSet(minY, maxY), target: 0, mats }
            for (const m of mats) patch(m, body.set)
            bodies.push(body)
            return body
        },
        // a body that is gone (its prey left): drop it from the list and unpatch its materials
        removeBody(body) {
            const i = bodies.indexOf(body)
            if (i >= 0) bodies.splice(i, 1)
            if (body) for (const m of body.mats) unchainPatch(m, TAG)
        },
        setBodyPhasing(body, v) { if (body) body.target = v ? 0.7 : 0 },   // 0.7: a phasing prey stays faintly visible, as it always was (30 %)
        update(dt, state) {
            if (!on) target = 0
            else target = state.phasing ? 1 : 0
            if (manual === null) uniforms.uDsProgress.value = damp(uniforms.uDsProgress.value, target, 0.9, dt)
            uniforms.uDsOn.value = on ? 1 : 0
            for (const b of bodies) {
                b.set.uDsOn.value = on ? 1 : 0
                b.set.uDsProgress.value = damp(b.set.uDsProgress.value, on ? b.target : 0, 9, dt)   // fast: about 0.35 s to the end state, and back
            }
            ashU.uTime.value = ctx.now()
            ashU.uProjScale.value = Math.min(ctx.renderer.domElement.height / (2 * Math.tan((ctx.camera.fov * Math.PI) / 360)), 4000)
            // the shimmer only shows once the body is fully gone
            ashU.uShimmer.value = damp(ashU.uShimmer.value, on && uniforms.uDsProgress.value > 0.98 ? 1 : 0, 2, dt)
            ash.visible = on && ashN > 0 && (uniforms.uDsProgress.value > 0.01 || ashU.uShimmer.value > 0.05)
        },
        dispose() {
            for (const m of patched) unchainPatch(m, TAG)
            patched.length = 0
            bodies.length = 0
            geo.dispose()
            ashMat.dispose()
            ctx.scene.remove(ash)
        },
    }
}
