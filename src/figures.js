// src/figures.js: the sculpted figures (tools/bake-figures.mjs) as skinned meshes with real joints.
// Geometry is shared between players; every figure has its own bones. The origin is the 1.7 m eye, feet on the floor.
import * as THREE from 'three'
import * as DATA from './figures.data.js'

const EYE_H = 1.7
const cache = new Map()
const bytes = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

function geometry(name) {
    if (cache.has(name)) return cache.get(name)
    const d = DATA[name], pos = Float32Array.from(new Int16Array(bytes(d.pos).buffer), (v) => v / 1e4)
    for (let i = 1; i < pos.length; i += 3) pos[i] -= EYE_H
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    g.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(bytes(d.nor).buffer), 3, true))
    const col = Float32Array.from(bytes(d.col), (v) => (v / 255) ** 2.2)
    g.setAttribute('color', new THREE.BufferAttribute(col, 3))
    g.setAttribute('skinIndex', new THREE.BufferAttribute(bytes(d.si), 4))
    g.setAttribute('skinWeight', new THREE.BufferAttribute(bytes(d.sw), 4, true))
    g.setIndex(new THREE.BufferAttribute(new Uint16Array(bytes(d.idx).buffer), 1))
    g.computeBoundingSphere()
    cache.set(name, g)
    return g
}

// A first-person hand (viewmodel space, metres): a static, unskinned piece of the baked hands. name is 'preyHands' or 'hunterHands', side 'left' or 'right'.
export function handGeometry(name, side) { return bakedGeometry(DATA[name][side]) }

// Any static baked piece (hands, viewmodel.data.js)
export function bakedGeometry(d) {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(new Int16Array(bytes(d.pos).buffer), (v) => v / 1e4), 3))
    g.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(bytes(d.nor).buffer), 3, true))
    g.setAttribute('color', new THREE.BufferAttribute(Float32Array.from(bytes(d.col), (v) => (v / 255) ** 2.2), 3))
    g.setIndex(new THREE.BufferAttribute(new Uint16Array(bytes(d.idx).buffer), 1))
    g.computeBoundingSphere()
    return g
}

// Soft dark edges on a lit figure: shape stays readable in a beam that comes from the viewer
export const EDGE_GLSL = `#include <normal_fragment_maps>
diffuseColor.rgb *= 0.12 + 0.88 * smoothstep(0.05, 0.75, abs(dot(normal, normalize(vViewPosition))));`

// The lowest point of the two legs (feet included), relative to the hip (metres, negative: below the hip) at the current
// joint angles. The points are the lower-leg vertices measured once from the sculpt (measureLeg): the toe is the lowest
// point when the shin pitches forward, the heel at rest, so every point is tested each frame.
const _m = new THREE.Matrix4()
export function legReach(bones) {
    let lo = Infinity
    for (const s of ['L', 'R']) {
        const leg = bones['leg' + s], shin = bones['shin' + s], pts = shin.userData.legPts
        leg.updateMatrix(); shin.updateMatrix()
        _m.multiplyMatrices(leg.matrix, shin.matrix).elements
        const e = _m.elements
        for (let i = 0; i < pts.length; i += 3) lo = Math.min(lo, e[1] * pts[i] + e[5] * pts[i + 1] + e[9] * pts[i + 2] + e[13])
    }
    return lo
}

// Hip height that puts the lowest sole on the floor (the floor is at -EYE_H in the figure's own coordinates).
// Used every frame: a foot never sinks into the floor nor floats above it, in any pose.
export function standHipY(bones) { return -EYE_H - legReach(bones) }

// The lower-leg vertices of one shin (the shin bone carries them, so they move with it), below the knee, in the shin's frame
function measureLeg(mesh, shin, boneIndex) {
    const g = mesh.geometry, p = g.attributes.position, si = g.attributes.skinIndex, sw = g.attributes.skinWeight
    const inv = shin.matrixWorld.clone().invert(), knee = new THREE.Vector3().setFromMatrixPosition(shin.matrixWorld).y, out = []
    const v = new THREE.Vector3()
    for (let i = 0; i < p.count; i++) {
        let w = 0
        for (let k = 0; k < 4; k++) if (si.getComponent(i, k) === boneIndex) w += sw.getComponent(i, k)
        if (w <= 0.5 || p.getY(i) > knee) continue
        v.fromBufferAttribute(p, i).applyMatrix4(inv)
        out.push(v.x, v.y, v.z)
    }
    if (!out.length) throw new Error(`no lower-leg vertices for ${shin.name}`)
    return Float32Array.from(out)
}

// { mesh, bones: { name: Bone } }: turn a bone to move everything that hangs on it
export function buildFigure(name, material) {
    const spec = DATA[name].bones, bones = {}, list = []
    for (const [n, [parent, p]] of Object.entries(spec)) {
        const b = new THREE.Bone()
        b.name = n
        const o = parent ? spec[parent][1] : [0, EYE_H, 0]
        b.position.set(p[0] - o[0], p[1] - o[1], p[2] - o[2])
        if (parent) bones[parent].add(b)
        bones[n] = b
        list.push(b)
    }
    const mesh = new THREE.SkinnedMesh(geometry(name), material)
    mesh.add(bones.hip)
    mesh.updateMatrixWorld(true)
    mesh.bind(new THREE.Skeleton(list))
    mesh.frustumCulled = false
    const names = Object.keys(spec)
    for (const s of ['L', 'R']) bones['shin' + s].userData.legPts = measureLeg(mesh, bones['shin' + s], names.indexOf('shin' + s))
    return { mesh, bones, dispose: () => mesh.skeleton.dispose() }
}
