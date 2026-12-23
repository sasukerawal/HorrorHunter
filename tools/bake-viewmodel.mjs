// tools/bake-viewmodel.mjs: turns the modelled net gun and flashlight into src/viewmodel.data.js (one mesh each, colours per vertex).
//   1. node <sculta-3d>/bin/sculta.mjs eval --strict --scene --out netgun.glb tools/netgun.sculta   (same for flashlight)
//   2. node tools/bake-viewmodel.mjs netgun.glb flashlight.glb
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
    const parts = []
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
        parts.push(g)
    })
    const g = mergeVertices(mergeGeometries(parts), 1e-5), { position: p, normal: nor, color: col } = g.attributes
    if (p.count > 65535) throw new Error('too many vertices')
    g.computeBoundingBox()
    console.log(file, parts.length, 'parts', p.count, 'vertices', g.index.count / 3, 'triangles', JSON.stringify(g.boundingBox))
    return {
        pos: b64(Int16Array.from(p.array, (v) => Math.round(v * 1e4))), nor: b64(Int8Array.from(nor.array, (v) => Math.round(v * 127))),
        col: b64(Uint8Array.from(col.array, (v) => Math.round(v * 255))), idx: b64(Uint16Array.from(g.index.array)),
    }
}
const [gun, lamp] = process.argv.slice(2)
let js = '// Made by tools/bake-viewmodel.mjs: do not edit by hand. pos: 0.1 mm, normals and colours: 8 bit.\n'
js += `export const netgun = ${JSON.stringify(await bake(gun))}\nexport const flashlight = ${JSON.stringify(await bake(lamp))}\n`
fs.writeFileSync(new URL('../src/viewmodel.data.js', import.meta.url), js)
console.log('src/viewmodel.data.js', (js.length / 1024).toFixed(0), 'KB')
