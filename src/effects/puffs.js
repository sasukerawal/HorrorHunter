// src/effects/puffs.js — soft point-sprite puffs (breath fog, steam).
// Motion is computed in the vertex shader from elapsed time; CPU only writes uniforms.
import * as THREE from 'three'
import { damp, projScale } from './shared.js'

const VS = `
attribute vec4 aSeed;
uniform float uTime;
uniform float uLife;
uniform float uRise;
uniform float uSpread;
uniform float uSize;
uniform float uAlpha;
uniform float uActive;
uniform float uProjScale;
uniform vec3 uOrigin;
uniform vec3 uDir;
varying float vA;
void main() {
    float age = fract(uTime / uLife + aSeed.x);
    vec3 p = uOrigin + uDir * (age * uRise) + aSeed.yzw * uSpread * (0.4 + age);
    p.xz += vec2(sin(uTime * 0.6 + aSeed.x * 40.0), cos(uTime * 0.45 + aSeed.y * 30.0)) * 0.25 * age;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = min(uSize * (0.6 + age) * uProjScale / max(-mv.z, 0.1), 256.0);
    vA = sin(age * 3.14159) * uAlpha * uActive;
}`

const FS = `
uniform vec3 uColor;
varying float vA;
void main() {
    vec2 c = gl_PointCoord * 2.0 - 1.0;
    float a = pow(1.0 - smoothstep(0.0, 1.0, dot(c, c)), 2.0) * vA;
    if (a < 0.003) discard;
    gl_FragColor = vec4(uColor, a);
}`

// opts: { count, size, life, rise, spread, color, alpha, additive }
export function createPuffLayer(ctx, opts) {
    const { count, size, life, rise, spread, color, alpha, additive = false } = opts
    const seeds = new Float32Array(count * 4)
    for (let i = 0; i < count; i++) {
        seeds[i * 4] = Math.random()
        seeds[i * 4 + 1] = Math.random() * 2 - 1
        seeds[i * 4 + 2] = Math.random() * 2 - 1
        seeds[i * 4 + 3] = Math.random() * 2 - 1
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3))
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4))
    const uniforms = {
        uTime: { value: 0 },
        uLife: { value: life },
        uRise: { value: rise },
        uSpread: { value: spread },
        uSize: { value: size },
        uAlpha: { value: alpha },
        uActive: { value: 0 },
        uProjScale: { value: 600 },
        uColor: { value: new THREE.Color(color) },
        uOrigin: { value: new THREE.Vector3() },
        uDir: { value: new THREE.Vector3(0, 1, 0) },
    }
    const mat = new THREE.ShaderMaterial({
        vertexShader: VS,
        fragmentShader: FS,
        uniforms,
        transparent: true,
        depthWrite: false,
        blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    })
    const points = new THREE.Points(geo, mat)
    points.frustumCulled = false
    const root = new THREE.Group()
    root.add(points)
    ctx.scene.add(root)

    let amount = 0
    return {
        root,
        setDrawCount(n) { geo.setDrawRange(0, n) },
        update(dt, active, origin, dir) {
            amount = damp(amount, active, 2, dt)
            if (amount < 0.003) amount = 0
            root.visible = amount > 0
            if (!root.visible) return
            uniforms.uActive.value = amount
            uniforms.uTime.value = ctx.now()
            uniforms.uProjScale.value = projScale(ctx.renderer, ctx.camera)
            if (origin) uniforms.uOrigin.value.copy(origin)
            if (dir) uniforms.uDir.value.copy(dir)
        },
        dispose() {
            ctx.scene.remove(root)
            geo.dispose()
            mat.dispose()
        },
    }
}
