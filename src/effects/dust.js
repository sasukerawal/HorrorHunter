// src/effects/dust.js — dust motes that show only inside the flashlight beam. Tiny, sharp dots, no soft discs.
// The motes drift in a box around the camera and wrap. One Points draw. Off on low.
import * as THREE from 'three'
import { damp, projScale } from './shared.js'

const COUNT = { high: 320, medium: 140, low: 0 }
const BOX = 14

const VS = `
uniform float uTime;
uniform vec3 uCenter;
uniform vec3 uDir;
uniform float uCos;
uniform float uAmount;
uniform float uProj;
attribute vec4 aSeed;
varying float vA;
vec3 wrapBox(vec3 p) { return mod(p - uCenter + ${BOX.toFixed(1)} * 0.5, ${BOX.toFixed(1)}) - ${BOX.toFixed(1)} * 0.5 + uCenter; }
void main() {
    vec3 base = vec3(aSeed.x, aSeed.y, aSeed.z) * ${BOX.toFixed(1)};
    vec3 drift = vec3(sin(uTime * 0.2 + aSeed.w * 6.28), sin(uTime * 0.15 + aSeed.x * 9.0) * 0.4, cos(uTime * 0.18 + aSeed.z * 6.28)) * 0.25;
    vec3 p = wrapBox(base + drift + uCenter * 0.0);
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    float depth = max(-mv.z, 0.1);
    gl_PointSize = clamp(0.018 * uProj / depth, 1.0, 3.0);
    vec3 toP = normalize(p - uCenter);
    float inBeam = smoothstep(uCos - 0.02, uCos + 0.02, dot(toP, uDir)) * (1.0 - smoothstep(6.0, 9.0, length(p - uCenter)));
    vA = inBeam * uAmount * (0.45 + 0.55 * aSeed.w);
}`

const FS = `
varying float vA;
void main() {
    vec2 c = gl_PointCoord * 2.0 - 1.0;
    float d = dot(c, c);
    float a = (1.0 - smoothstep(0.35, 0.6, d)) * vA;
    if (a < 0.01) discard;
    gl_FragColor = vec4(vec3(0.95, 0.9, 0.8), a);
}`

export function createDust(ctx) {
    const n = COUNT[ctx.quality] ?? 0
    const geo = new THREE.BufferGeometry()
    const seeds = new Float32Array(Math.max(n, 1) * 4)
    for (let i = 0; i < seeds.length; i++) seeds[i] = Math.random()
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(Math.max(n, 1) * 3), 3))
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4))
    geo.setDrawRange(0, n)
    const u = {
        uTime: { value: 0 }, uCenter: { value: new THREE.Vector3() }, uDir: { value: new THREE.Vector3(0, 0, -1) },
        uCos: { value: Math.cos(Math.PI / 6) }, uAmount: { value: 0 }, uProj: { value: 600 },
    }
    const mat = new THREE.ShaderMaterial({ uniforms: u, vertexShader: VS, fragmentShader: FS, transparent: true, depthWrite: false })
    const points = new THREE.Points(geo, mat)
    points.frustumCulled = false
    points.visible = false
    ctx.scene.add(points)
    let on = true
    let amount = 0
    const fwd = new THREE.Vector3()

    return {
        root: points,
        setQuality(q) { geo.setDrawRange(0, COUNT[q] ?? 0); points.visible = false },
        setEnabled(v) { on = v },
        update(dt, state) {
            const lit = on && state.flashlight && n > 0 ? 1 : 0
            amount = damp(amount, lit, 3, dt)
            u.uTime.value = ctx.now()
            u.uCenter.value.copy(ctx.camera.position)
            ctx.camera.getWorldDirection(fwd)
            u.uDir.value.copy(fwd)
            u.uAmount.value = amount
            u.uProj.value = projScale(ctx.renderer, ctx.camera)
            points.visible = amount > 0.01
        },
        dispose() {
            geo.dispose(); mat.dispose()
            ctx.scene.remove(points)
        },
    }
}
