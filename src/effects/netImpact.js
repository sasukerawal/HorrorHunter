// src/effects/netImpact.js — a net that wraps the body after a hit.
// One ellipsoid around the body carries a knotted lattice. The lattice grows outward from the impact point,
// and its wavefront is the short ring. Sparks fly from the impact. Two draws in total, on every quality.
import * as THREE from 'three'

const SPARKS = 48
const LIFE = 2.4

const NET_VS = `
varying vec3 vLocal;
varying vec3 vWorld;
void main() {
    vLocal = normalize(position);
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorld = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
}`

const NET_FS = `
uniform vec3 uImpact;
uniform float uAge;
uniform float uOn;
uniform float uK;   // brightness: 1, or 0.5 in reduced flashing
varying vec3 vLocal;
varying vec3 vWorld;
void main() {
    if (uOn < 0.5 || uAge < 0.0 || uAge > ${LIFE}) discard;
    float lon = atan(vLocal.z, vLocal.x) * 0.31831;        // -0.5..0.5 around
    float lat = asin(clamp(vLocal.y, -1.0, 1.0)) * 0.63662; // -0.5..0.5 from pole to pole... scaled
    // knots: a rhombus lattice, with a small wobble so it does not look like a cog
    float wob = sin(lat * 9.0 + lon * 5.0) * 0.07;
    float gx = fract(lon * 16.0 + wob + lat * 3.0);
    float gy = fract(lat * 12.0 + wob * 0.5);
    float lx = 1.0 - smoothstep(0.0, 0.07, min(gx, 1.0 - gx));
    float ly = 1.0 - smoothstep(0.0, 0.07, min(gy, 1.0 - gy));
    float fd = fract(lon * 16.0 - lat * 12.0);
    float diag = 1.0 - smoothstep(0.0, 0.05, min(fd, 1.0 - fd));
    float strand = max(max(lx, ly), diag * 0.6);
    // the net spreads from the impact over the body; the front is the short ring
    float d = distance(vWorld, uImpact);
    float front = uAge * 2.6;
    float wave = exp(-pow((d - front) / 0.09, 2.0)) * smoothstep(0.0, 0.08, uAge) * (1.0 - smoothstep(0.0, 0.45, uAge));
    float grown = smoothstep(front + 0.05, front - 0.2, d);
    float fade = 1.0 - smoothstep(1.2, ${LIFE.toFixed(1)}, uAge);
    float a = (strand * grown * 0.85 + wave * 1.1) * fade;
    if (a < 0.004) discard;
    vec3 col = mix(vec3(0.5, 1.0, 0.85), vec3(1.0), wave);
    gl_FragColor = vec4(col, a * uK);
}`

const SPARK_VS = `
attribute vec4 aSeed;
uniform vec3 uImpact;
uniform float uAge;
uniform float uProjScale;
uniform float uOn;
varying float vA;
void main() {
    float t = uAge;
    float ang = aSeed.x * 6.2831;
    float el = (aSeed.y - 0.5) * 1.6;
    vec3 dir = vec3(cos(ang) * cos(el), sin(el) + 0.3, sin(ang) * cos(el));
    vec3 p = uImpact + dir * (1.4 * t * (0.4 + aSeed.z)) + vec3(0.0, -4.0 * t * t, 0.0);
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = min(0.06 * uProjScale / max(-mv.z, 0.1), 9.0) * (1.0 - 0.6 * t / ${LIFE.toFixed(1)});
    vA = uOn * (t > 0.0 && t < 0.9 ? exp(-t * 4.0) : 0.0) * (0.5 + 0.5 * aSeed.w);
}`

const SPARK_FS = `
uniform float uK;
varying float vA;
void main() {
    vec2 c = gl_PointCoord * 2.0 - 1.0;
    float a = (1.0 - smoothstep(0.0, 1.0, dot(c, c))) * vA;
    if (a < 0.004) discard;
    gl_FragColor = vec4(vec3(1.0, 0.8, 0.45), a * uK);
}`

export function createNetImpact(ctx) {
    const uniforms = {
        uImpact: { value: new THREE.Vector3() },
        uAge: { value: -10 },
        uK: { value: 1 },
        uOn: { value: 1 },
    }
    const netMat = new THREE.ShaderMaterial({
        uniforms, vertexShader: NET_VS, fragmentShader: NET_FS,
        transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
    })
    const netMesh = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 20), netMat)
    netMesh.frustumCulled = false
    netMesh.visible = false
    // one root for the ring and the sparks, so warmup() compiles both
    const netRoot = new THREE.Group()
    netRoot.add(netMesh)
    ctx.scene.add(netRoot)

    const seeds = new Float32Array(SPARKS * 4)
    for (let i = 0; i < seeds.length; i++) seeds[i] = Math.random()
    const sGeo = new THREE.BufferGeometry()
    sGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(SPARKS * 3), 3))
    sGeo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4))
    const sU = {
        uImpact: uniforms.uImpact,
        uAge: uniforms.uAge,
        uOn: uniforms.uOn,
        uK: uniforms.uK,
        uProjScale: { value: 600 },
    }
    const sMat = new THREE.ShaderMaterial({
        uniforms: sU, vertexShader: SPARK_VS, fragmentShader: SPARK_FS,
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    })
    const sparks = new THREE.Points(sGeo, sMat)
    sparks.frustumCulled = false
    sparks.visible = false
    netRoot.add(sparks)

    let on = true
    let start = -1e4

    const hideAll = () => { netMesh.visible = false; sparks.visible = false }

    return {
        root: netRoot,
        spawn(pos, normal, centre, radius = 0.9) {
            start = ctx.now()
            uniforms.uImpact.value.copy(pos)
            // the net sits around the body: its centre and half-height
            const c = centre ?? pos
            netMesh.position.copy(c)
            // wide and flat, lying on the low prey body (0.8 m): about 1.4 m across, 0.7 m high
            netMesh.scale.set(radius * 0.78, radius * 0.4, radius * 0.78)
            netMesh.updateMatrix()
        },
        setEnabled(v) { on = v; uniforms.uOn.value = v ? 1 : 0; if (!v) hideAll() },
        setQuality() {},
        update(dt, state) {
            const now = ctx.now()
            const age = now - start
            uniforms.uAge.value = age
            uniforms.uK.value = state?.reducedFlashing ? 0.5 : 1
            const live = on && age >= 0 && age < LIFE
            netMesh.visible = live
            sparks.visible = live && age < 0.95
            sU.uProjScale.value = Math.min(ctx.renderer.domElement.height / (2 * Math.tan((ctx.camera.fov * Math.PI) / 360)), 4000)
        },
        dispose() {
            sGeo.dispose(); sMat.dispose()
            netMesh.geometry.dispose(); netMat.dispose()
            ctx.scene.remove(netMesh, sparks)
        },
    }
}
