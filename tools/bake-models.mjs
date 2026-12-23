// tools/bake-models.mjs: turns models made with Sculta into a small data file for the game (one mesh each, colours per vertex).
//   1. node <sculta-3d>/bin/sculta.mjs eval --strict --scene --out NAME.glb tools/models/NAME.sculta
//   2. node tools/bake-models.mjs src/viewmodel.data.js netgun=netgun.glb flashlight=flashlight.glb
//      node tools/bake-models.mjs src/world/models.data.js monitor=... lockerBody=... lockerFront=... gurney=...
// Sculta (npm sculta-3d, GPL-3.0) is only the modelling tool: nothing of it is in the game. The models are our own.
import fs from 'node:fs'
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { mergeGeometries, mergeVertices, toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js'

const b64 = (a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('base64')
async function bake(file) {
    const buf = fs.readFileSync(file)
    const { scene } = await new GLTFLoader().parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '')
    scene.updateMatrixWorld(true)
    const parts = [], fine = []
    scene.traverse((o) => {
        if (!o.isMesh) return
        let g = new THREE.BufferGeometry()
        g.setAttribute('position', o.geometry.attributes.position.clone())
        g.setIndex(o.geometry.index)
        g.applyMatrix4(o.matrixWorld)
        g = toCreasedNormals(g, THREE.MathUtils.degToRad(35))
        const c = o.material.color.clone().convertLinearToSRGB(), n = g.attributes.position.count, col = new Float32Array(n * 3)
        for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b], i * 3)
        g.setAttribute('color', new THREE.BufferAttribute(col, 3))
        ;(/_x/.test(o.material.name) ? fine : parts).push(g)
    })
    const core = parts.reduce((n, q) => n + q.attributes.position.count, 0)   // parts painted with a name ending in _x are left out on low quality
    const g = mergeVertices(mergeGeometries([...parts, ...fine]), 1e-5), { position: p, normal: nor, color: col } = g.attributes
    if (p.count > 65535) throw new Error('too many vertices')
    g.computeBoundingBox()
    console.log(file, parts.length + fine.length, 'parts, low quality', core / 3, 'triangles;', p.count, 'vertices', g.index.count / 3, 'triangles', JSON.stringify(g.boundingBox))
    return {
        core, pos: b64(Int16Array.from(p.array, (v) => Math.round(v * 1e4))), nor: b64(Int8Array.from(nor.array, (v) => Math.round(v * 127))),
        col: b64(Uint8Array.from(col.array, (v) => Math.round(v * 255))), idx: b64(Uint16Array.from(g.index.array)),
    }
}
const [out, ...list] = process.argv.slice(2)
let js = '// Made by tools/bake-models.mjs: do not edit by hand. pos: 0.1 mm, normals and colours: 8 bit.\n'
for (const item of list) {
    const [name, file] = item.split('=')
    js += `export const ${name} = ${JSON.stringify(await bake(file))}\n`
}
fs.writeFileSync(out, js)
console.log(out, (js.length / 1024).toFixed(0), 'KB')
