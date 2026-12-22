// src/effects/bloodTrail.js — separate drops and smears on the floor, one instanced draw.
// Each drop has its own size, irregular edge and seed. A drop with a direction is stretched into a smear
// along that direction (a dragged foot or a hand on the wall). Drops dry and darken over their life.
import * as THREE from 'three'

const MAX = 256
const LIFE = 12

const VS = `
uniform float uNow;
attribute float aBorn;
attribute vec4 aSeed;
varying vec2 vUv;
varying float vAge;
varying vec4 vSeed;
void main() {
    vUv = uv;
    vSeed = aSeed;
    vAge = uNow - aBorn;
    vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
    gl_Position = (vAge < 0.0 || vAge > ${LIFE.toFixed(1)}) ? vec4(2.0, 2.0, 2.0, 1.0) : projectionMatrix * viewMatrix * wp;
}`

const FS = `
uniform float uNow;
varying vec2 vUv;
varying float vAge;
varying vec4 vSeed;
void main() {
    vec2 c = vUv * 2.0 - 1.0;
    float r = length(c);
    float ang = atan(c.y, c.x);
    // irregular edge: a few lobes with their own phase
    float lobes = 0.14 * sin(ang * 3.0 + vSeed.x * 6.28) + 0.08 * sin(ang * 7.0 + vSeed.y * 6.28) + 0.05 * sin(ang * 13.0 + vSeed.z * 6.28);
    float edge = 1.0 - smoothstep(0.82 + lobes - 0.06, 0.9 + lobes, r);
    float wet = smoothstep(0.0, ${LIFE.toFixed(1)} * 0.6, vAge);
    float dry = clamp(vAge / ${LIFE.toFixed(1)}, 0.0, 1.0);
    // darkens as it dries; the fade is dithered, not smooth
    float t = 1.0 - dry;
    float dither = fract(dot(gl_FragCoord.xy, vec2(0.5, 0.25)));
    if (edge < 0.5 || dry > 0.8 && dither > t * 5.0) discard;
    // dark red-black when fresh, nearly black when dry
    vec3 col = mix(vec3(0.20, 0.012, 0.012), vec3(0.05, 0.004, 0.004), dry);
    col *= 0.85 + 0.15 * sin(r * 30.0 + vSeed.w * 6.28);
    gl_FragColor = vec4(col, 0.95 * edge * (1.0 - wet * 0.1));
}`

export function createBloodTrail(ctx) {
    const geo = new THREE.CircleGeometry(1, 20)
    geo.rotateX(-Math.PI / 2)
    const born = new Float32Array(MAX).fill(-1e4)
    const seeds = new Float32Array(MAX * 4)
    for (let i = 0; i < seeds.length; i++) seeds[i] = Math.random()
    geo.setAttribute('aBorn', new THREE.InstancedBufferAttribute(born, 1))
    geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4))
    const mat = new THREE.ShaderMaterial({
        uniforms: { uNow: { value: 0 } },
        vertexShader: VS,
        fragmentShader: FS,
        transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2,
    })
    const mesh = new THREE.InstancedMesh(geo, mat, MAX)
    mesh.count = MAX
    mesh.frustumCulled = false
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    mesh.visible = false
    ctx.scene.add(mesh)

    const m = new THREE.Matrix4()
    const q = new THREE.Quaternion()
    const s = new THREE.Vector3()
    const p = new THREE.Vector3()
    const up = new THREE.Vector3(0, 1, 0)
    let head = 0
    let on = true

    return {
        root: mesh,
        // pos: floor point. dir (optional): horizontal drag direction -> smear. size: radius in metres.
        drop(pos, dir = null, size = 0.08 + Math.random() * 0.1) {
            const i = head
            head = (head + 1) % MAX
            const stretch = dir ? 1.6 + Math.random() * 2.4 : 1
            p.set(pos.x, pos.y + 0.012, pos.z)
            if (dir) {
                const yaw = Math.atan2(dir.x, dir.z) + Math.PI / 2
                q.setFromAxisAngle(up, yaw)
            } else {
                q.setFromAxisAngle(up, Math.random() * Math.PI * 2)
            }
            s.set(size * stretch, 1, size)
            m.compose(p, q, s)
            mesh.setMatrixAt(i, m)
            geo.attributes.aBorn.setX(i, ctx.now())
            mesh.instanceMatrix.needsUpdate = true
            geo.attributes.aBorn.needsUpdate = true
            mesh.visible = on
        },
        setEnabled(v) { on = v; mesh.visible = v && born.some((b) => b > -1e3) },
        update(dt, state) {
            mat.uniforms.uNow.value = ctx.now()
            // hide the whole trail once every drop has dried
            const now = ctx.now()
            let any = false
            for (let i = 0; i < MAX; i++) if (now - born[i] < LIFE) { any = true; break }
            mesh.visible = on && any
        },
        dispose() {
            geo.dispose()
            mat.dispose()
            ctx.scene.remove(mesh)
        },
    }
}
