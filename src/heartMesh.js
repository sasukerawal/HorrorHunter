// src/heartMesh.js: the heart as ONE mesh (one draw call), built in code, nothing to download.
// Modelled on a real heart: the muscle is the smooth union of its chambers (two ventricles, two atria, the outflow
// cone), the coronary vessels run over its surface with fat in the grooves, and the great vessels leave at the top.
// Seen from +z: the front. The point (apex) hangs down to the viewer's right, as in a real chest.
import * as THREE from 'three'
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js'

const MUSCLE = [0.17, 0.014, 0.016]
const MUSCLE_DARK = [0.045, 0.003, 0.007]
const FAT = [0.3, 0.15, 0.06]
const ARTERY = [0.3, 0.02, 0.02]
const VEIN = [0.04, 0.012, 0.045]
const AORTA = [0.24, 0.075, 0.06]
const CUT = [0.06, 0.005, 0.01]

// chambers: centre, radii, tilt around z
const CHAMBERS = {
    leftVentricle: [[0.24, -0.3, -0.06], [0.47, 0.74, 0.46], 0.5],
    rightVentricle: [[-0.13, -0.2, 0.2], [0.44, 0.6, 0.36], 0.62],
    rightAtrium: [[-0.47, 0.3, 0.02], [0.3, 0.38, 0.32], -0.15],
    leftAtrium: [[0.34, 0.42, -0.2], [0.34, 0.26, 0.32], 0.2],
    leftEar: [[0.44, 0.4, 0.12], [0.2, 0.14, 0.16], -0.5],
    cone: [[0.05, 0.36, 0.24], [0.21, 0.34, 0.2], -0.12],
}
// flat numbers, because these are read a hundred thousand times while building
const SHAPES = Object.values(CHAMBERS).map(([c, r, a]) => ({
    x: c[0], y: c[1], z: c[2], s: Math.sin(a), k: Math.cos(a), ix: 1 / r[0], iy: 1 / r[1], iz: 1 / r[2], min: Math.min(...r),
}))
const CENTRE = new THREE.Vector3(0.04, -0.05, 0.04)

// rough distance to a tilted ellipsoid (negative inside)
function ellipsoid(x, y, z, e) {
    const dx = x - e.x, dy = y - e.y
    const px = (dx * e.k + dy * e.s) * e.ix, py = (dy * e.k - dx * e.s) * e.iy, pz = (z - e.z) * e.iz
    return (Math.sqrt(px * px + py * py + pz * pz) - 1) * e.min
}
// a small blend radius keeps the grooves between the chambers
function body(x, y, z) {
    const K = 0.07
    let d = 9
    for (let i = 0; i < SHAPES.length; i++) {
        const e = ellipsoid(x, y, z, SHAPES[i]), h = Math.max(K - Math.abs(d - e), 0) / K
        d = Math.min(d, e) - h * h * K * 0.25
    }
    return d
}
const wave = (x, y, z) => Math.sin(x * 9.1 + y * 4.3) * Math.sin(y * 8.3 - z * 5.7) * Math.sin(z * 7.9 + x * 3.1)

// the outermost surface point in direction d from the centre
function surface(d, lift = 0) {
    // walk in from outside by the distance itself, which never overshoots
    let t = 1.6
    for (let i = 0; i < 40 && t > 0.05; i++) {
        const q = body(CENTRE.x + d.x * t, CENTRE.y + d.y * t, CENTRE.z + d.z * t)
        if (q < 0.002) break
        t -= q
    }
    return d.clone().multiplyScalar(t + lift).add(CENTRE)
}
const mix = (a, b, k) => a.map((v, i) => v + (b[i] - v) * k)
const clamp01 = (v) => Math.min(1, Math.max(0, v))

function muscle(detail) {
    let g = new THREE.IcosahedronGeometry(1, detail)
    g.deleteAttribute('normal'); g.deleteAttribute('uv')
    g = mergeVertices(g, 1e-4)
    const p = g.attributes.position, col = new Float32Array(p.count * 3), d = new THREE.Vector3()
    for (let i = 0; i < p.count; i++) {
        d.fromBufferAttribute(p, i).normalize()
        const s = surface(d), w = wave(s.x, s.y, s.z)
        // fat lies where two chambers meet
        let n0 = 9, n1 = 9
        for (const e of SHAPES) { const q = ellipsoid(s.x, s.y, s.z, e); if (q < n0) { n1 = n0; n0 = q } else if (q < n1) n1 = q }
        const groove = clamp01(1 - (n1 - n0) / 0.045)
        // muscle strands run obliquely to the point
        const strand = 0.5 + 0.5 * Math.sin((s.x * 0.75 + s.y) * 34 + w * 3)
        const blotch = wave(s.x * 2.3 + 1.7, s.y * 2.3, s.z * 2.3)
        let c = mix(MUSCLE, MUSCLE_DARK, clamp01(0.35 * strand + 0.4 * clamp01(0.5 + w) + 0.45 * blotch))
        c = mix(c, FAT, groove * clamp01(0.35 + 0.5 * w + 0.5 * blotch))
        s.addScaledVector(d, w * 0.014 + groove * 0.012)
        p.setXYZ(i, s.x, s.y, s.z)
        col.set(c, i * 3)
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3))
    g.computeVertexNormals()
    return g
}

// a vessel along points, thinner towards its end, closed with a dark cut
function vessel(points, r0, r1, rgb, { segs = 20, sides = 8, rings = 0 } = {}) {
    const curve = new THREE.CatmullRomCurve3(points.map((q) => q.isVector3 ? q : new THREE.Vector3(...q)))
    const f = curve.computeFrenetFrames(segs, false)
    const pos = [], nor = [], col = [], idx = [], c = new THREE.Vector3(), n = new THREE.Vector3()
    for (let i = 0; i <= segs; i++) {
        const u = i / segs
        curve.getPointAt(u, c)
        const r = (r0 + (r1 - r0) * u) * (1 + (rings ? 0.04 * Math.sin(u * rings * Math.PI * 2) : 0))
        // long vessels grow dark and blotchy away from the heart
        const age = clamp01(0.25 + 0.5 * wave(c.x * 3 + 2, c.y * 2.2, c.z * 3) + 0.35 * Math.abs(c.y) * (r0 > 0.04 ? 1 : 0))
        const shade = mix(mix(rgb, MUSCLE_DARK, 0.6 * age), MUSCLE_DARK, rings ? 0.25 * (0.5 - 0.5 * Math.sin(u * rings * Math.PI * 2)) : 0)
        for (let j = 0; j <= sides; j++) {
            const a = j / sides * Math.PI * 2
            n.copy(f.normals[i]).multiplyScalar(Math.cos(a)).addScaledVector(f.binormals[i], Math.sin(a))
            pos.push(c.x + n.x * r, c.y + n.y * r, c.z + n.z * r); nor.push(n.x, n.y, n.z); col.push(...shade)
            if (i < segs && j < sides) { const q = i * (sides + 1) + j, s = q + sides + 1; idx.push(q, q + 1, s, q + 1, s + 1, s) }
        }
    }
    const t = f.tangents[segs], start = pos.length / 3, last = segs * (sides + 1)
    pos.push(c.x, c.y, c.z); nor.push(t.x, t.y, t.z); col.push(...CUT)
    for (let j = 0; j <= sides; j++) { const q = (last + j) * 3; pos.push(pos[q], pos[q + 1], pos[q + 2]); nor.push(t.x, t.y, t.z); col.push(...CUT) }
    for (let j = 0; j < sides; j++) idx.push(start, start + 1 + j, start + 2 + j)
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3))
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3))
    g.setIndex(idx)
    return g
}
// a vessel lying on the muscle: points in front of the heart are pushed onto its surface
const onSkin = (pts, r0, r1, rgb, o) => {
    const c = new THREE.CatmullRomCurve3(pts.map((q) => new THREE.Vector3(...q))).getPoints(14)
    return vessel(c.map((q) => surface(q.sub(CENTRE).normalize(), r0 * 0.35)), r0, r1, rgb, { segs: 22, sides: 5, ...o })
}

/** The whole heart, about 2 units tall without its long vessels. hang: vessels reach the ceiling and the floor. */
export function buildHeartGeometry({ hang = true, detail = 15 } = {}) {
    const top = hang ? 2.05 : 1.25
    const parts = [
        muscle(detail),
        // aorta: up, over to the back, with three branches
        vessel([[-0.02, 0.3, 0.05], [-0.1, 0.75, 0.08], [-0.02, 1.08, 0.02], [0.24, 1.16, -0.14], [0.42, 0.95, -0.34], [0.44, 0.5, -0.5], ...(hang ? [[0.36, -0.6, -0.56], [0.2, -1.75, -0.45]] : [])], 0.17, 0.11, AORTA, { segs: hang ? 44 : 26, sides: 12 }),
        vessel([[0.0, 1.05, 0.02], [-0.06, 1.3, 0.02], [-0.16, 1.5, 0.0]], 0.075, 0.05, AORTA, { segs: 8 }),
        vessel([[0.13, 1.12, -0.06], [0.14, 1.35, -0.06], [0.1, hang ? 2.05 : 1.55, -0.08]], 0.06, 0.05, AORTA, { segs: 10 }),
        vessel([[0.27, 1.1, -0.16], [0.36, 1.32, -0.16], [0.48, 1.46, -0.14]], 0.06, 0.045, AORTA, { segs: 8 }),
        // pulmonary trunk: crosses in front of the aorta and splits
        vessel([[0.05, 0.4, 0.24], [0.12, 0.72, 0.22], [0.3, 0.88, 0.06], [0.62, 0.9, -0.1], [0.86, 0.86, -0.14]], 0.16, 0.08, VEIN, { segs: 22, sides: 12 }),
        vessel([[0.26, 0.84, 0.06], [-0.1, 0.84, -0.18], [-0.6, 0.8, -0.2]], 0.1, 0.07, VEIN, { segs: 12 }),
        // the two hollow veins into the right atrium
        vessel([[-0.44, 0.4, 0.0], [-0.42, 0.85, -0.02], [-0.4, 1.2, -0.02], [-0.3, top, 0.0]], 0.13, 0.1, VEIN, { segs: 24, sides: 10 }),
        vessel([[-0.42, 0.1, -0.12], [-0.44, -0.35, -0.24], [-0.4, -0.75, -0.28], ...(hang ? [[-0.3, -1.75, -0.3]] : [])], 0.13, 0.1, VEIN, { segs: 20, sides: 10 }),
        // coronary vessels in the grooves and over the ventricles
        onSkin([[0.2, 0.3, 0.5], [0.2, 0.05, 0.6], [0.27, -0.3, 0.6], [0.4, -0.65, 0.5], [0.56, -0.95, 0.25]], 0.034, 0.012, ARTERY),
        onSkin([[0.24, 0.22, 0.5], [0.24, 0.0, 0.6], [0.32, -0.32, 0.58], [0.47, -0.66, 0.45]], 0.024, 0.01, VEIN),
        onSkin([[0.22, -0.05, 0.6], [0.42, -0.2, 0.5], [0.6, -0.45, 0.3]], 0.022, 0.007, ARTERY),
        onSkin([[0.27, -0.3, 0.6], [0.5, -0.48, 0.45], [0.66, -0.7, 0.2]], 0.019, 0.006, ARTERY),
        onSkin([[0.24, -0.1, 0.6], [0.05, -0.3, 0.6], [-0.1, -0.42, 0.55]], 0.017, 0.006, ARTERY),
        onSkin([[-0.12, 0.42, 0.5], [-0.3, 0.12, 0.5], [-0.5, -0.1, 0.38], [-0.52, -0.32, 0.1]], 0.032, 0.014, ARTERY),
        onSkin([[-0.42, 0.0, 0.45], [-0.3, -0.35, 0.5], [-0.02, -0.66, 0.42], [0.25, -0.85, 0.3]], 0.02, 0.007, ARTERY),
        onSkin([[0.3, 0.28, 0.4], [0.62, 0.16, 0.22], [0.75, 0.0, -0.1]], 0.026, 0.012, VEIN),
    ]
    return mergeGeometries(parts, false)
}

// the beat: a double pulse per period (lub, then a weaker dub), 0..1
export function beatShape(phase) {
    const a = Math.exp(-(((phase - 0.06) / 0.05) ** 2))
    const b = 0.7 * Math.exp(-(((phase - 0.24) / 0.06) ** 2))
    return Math.min(1, a + b)
}

// Wet skin: a soft edge light and a glow from below, without another light source.
function heartMaterial(glow) {
    const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.4, metalness: 0 })
    const uniforms = { uGlow: { value: new THREE.Color(...glow) } }
    m.onBeforeCompile = (s) => {
        s.uniforms.uGlow = uniforms.uGlow
        s.fragmentShader = s.fragmentShader
            .replace('#include <common>', '#include <common>\nuniform vec3 uGlow;')
            .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
                vec3 hv = normalize(vViewPosition);
                float rim = pow(1.0 - clamp(dot(normal, hv), 0.0, 1.0), 3.0);
                float below = 0.5 - 0.5 * dot(normal, normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz));
                totalEmissiveRadiance += diffuseColor.rgb * uGlow * (0.35 + 1.1 * below * below) + uGlow * rim * 0.16;`)
    }
    m.customProgramCacheKey = () => 'heart'
    return m
}

const geometries = new Map()
/** Heart mesh for one room: one draw call, tagged to its room so it is drawn only with that room. */
export function createHeart(roomName, centre, { scale = 0.95, hang = true, glow = [0.8, 0.8, 0.8], detail = 15 } = {}) {
    const key = `${hang}|${detail}`
    if (!geometries.has(key)) geometries.set(key, buildHeartGeometry({ hang, detail }))
    const mesh = new THREE.Mesh(geometries.get(key), heartMaterial(glow))
    mesh.position.set(centre.x, centre.y, centre.z)
    mesh.scale.setScalar(scale)
    mesh.userData.rooms = [roomName]
    mesh.userData.heartBase = scale
    return mesh
}

// Sets the heart's scale for this frame: amplitude 4 % (1 % with reduced motion), period 1.2 s at rest,
// shorter as fear rises. The phase runs on, so a change of fear never makes the beat jump.
export function beatHeart(mesh, elapsed, fear, reduced) {
    const u = mesh.userData, dt = Math.min(0.1, Math.max(0, elapsed - (u.last ?? elapsed)))
    u.last = elapsed
    u.phase = ((u.phase ?? 0) + dt * (1 + 0.9 * clamp01(fear)) / 1.2) % 1
    mesh.scale.setScalar(u.heartBase * (1 + (reduced ? 0.01 : 0.04) * beatShape(u.phase)))
}
