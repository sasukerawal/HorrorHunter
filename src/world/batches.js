// src/world/batches.js — one draw call per material instead of one per room.
// Each room keeps its own meshes (walls, floor, ceiling, props, lamps, glass). The engine still switches them on and off
// through mesh.visible. They move to a layer the camera does not see, and one BatchedMesh per material draws the visible ones.
import * as THREE from 'three'

export const SOURCE_LAYER = 31   // raycasters that must hit the room meshes enable this layer

const signature = (g) => (g.index ? 'i' : 'n') + Object.keys(g.attributes).sort().map((k) => k + g.attributes[k].itemSize + g.attributes[k].array.constructor.name).join()

// Static meshes only (matrixAutoUpdate off). Returns { batches, dispose }. Sync wrapper of batchStaticMeshesSteps.
export function batchStaticMeshes(scene, meshes) {
    const g = batchStaticMeshesSteps(scene, meshes)
    for (;;) { const s = g.next(); if (s.done) return s.value }
}

// The same work as a generator: it yields after each material group, so the caller can give the page a turn.
export function* batchStaticMeshesSteps(scene, meshes) {
    const groups = new Map()
    for (const m of meshes) {
        if (m.matrixAutoUpdate || Array.isArray(m.material) || !m.userData.mat) continue
        const key = m.material.uuid + signature(m.geometry) + m.renderOrder
        if (!groups.has(key)) groups.set(key, [])
        groups.get(key).push(m)
    }
    const batches = []
    for (const list of groups.values()) {
        if (list.length < 2) continue
        let verts = 0, idx = 0
        for (const m of list) { verts += m.geometry.attributes.position.count; idx += m.geometry.index ? m.geometry.index.count : 0 }
        const batch = new THREE.BatchedMesh(list.length, verts, idx || undefined, list[0].material)
        for (const m of list) {
            const id = batch.addGeometry(m.geometry)
            m.updateMatrixWorld(true)
            batch.setMatrixAt(id, m.matrixWorld)
            m.layers.set(SOURCE_LAYER)
        }
        batch.userData.mat = list[0].userData.mat
        batch.userData.batchOf = list
        batch.renderOrder = list[0].renderOrder
        batch.matrixAutoUpdate = false
        batch.frustumCulled = false                       // each room is tested on its own instead
        const draw = batch.onBeforeRender
        batch.onBeforeRender = function (...args) {
            for (let i = 0; i < list.length; i++) if (this.getVisibleAt(i) !== list[i].visible) this.setVisibleAt(i, list[i].visible)
            draw.apply(this, args)
        }
        scene.add(batch)
        batches.push(batch)
        yield { phase: 'batches', done: batches.length, total: groups.size }
    }
    return {
        batches,
        dispose() { for (const b of batches) { b.removeFromParent(); b.dispose() } },
    }
}
