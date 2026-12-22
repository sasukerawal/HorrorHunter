// src/hunterBody.js: the hunter as the others see it. A tall, hunched orderly the building has grown into: a bandaged
// face with hollow eyes, a long stained coat, branches out of the back, a net gun in the left hand and a lamp in the
// right. The shape comes from src/figures.js (tools/bake-figures.mjs); this file gives it movement.
// 2 draw calls, about 4.9k triangles. The origin is the 1.7 m eye, feet on the floor.
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { buildFigure, standHipY, EDGE_GLSL } from './figures.js'

let lampGeo = null
export function buildHunterBody() {
    const group = new THREE.Group()
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0 })
    mat.onBeforeCompile = (sh) => { sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_maps>', EDGE_GLSL) }
    mat.customProgramCacheKey = () => 'hunter-body-v2'
    const { mesh: body, bones: B, dispose } = buildFigure('hunter', mat)
    group.add(body)
    // the lamp in the right fist, relative to the elbow joint (0.4, 1.2, 0.1); bright by itself, no light in the scene
    if (!lampGeo) {
        const tube = new THREE.CylinderGeometry(0.024, 0.024, 0.2, 10).rotateX(Math.PI / 2).translate(-0.11, -0.085, -0.53)
        const head = new THREE.CylinderGeometry(0.03, 0.05, 0.07, 12).rotateX(Math.PI / 2).translate(-0.11, -0.085, -0.66)
        const glass = new THREE.CircleGeometry(0.045, 14).rotateY(Math.PI).translate(-0.11, -0.085, -0.697)
        const tint = (g, c) => { const n = g.attributes.position.count, a = new Float32Array(n * 3); for (let i = 0; i < n; i++) a.set(c, i * 3); g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g }
        lampGeo = mergeGeometries([tint(tube, [0.012, 0.012, 0.014]), tint(head, [0.02, 0.02, 0.023]), tint(glass, [1.6, 1.4, 0.95])], false)
    }
    const lamp = new THREE.Mesh(lampGeo, new THREE.MeshBasicMaterial({ vertexColors: true }))
    B.foreR.add(lamp)
    const look = new THREE.Object3D()
    group.add(look)
    Object.assign(group.userData, { head: look, body, lamp, bones: B })

    const timed = { fire: 0.35, grab: 0.6, stunned: 1.4 }
    let t = Math.random() * 9, phase = 0, pose = 'walk', poseT = 0, run = 0, walk = 0
    group.userData.setPose = (name) => { pose = name; poseT = 0 }
    group.userData.update = (dt, speed = 0) => {
        t += dt; poseT += dt
        if (timed[pose] && poseT > timed[pose]) { pose = 'walk'; poseT = 0 }
        const to = (v, goal, rate) => v + (goal - v) * Math.min(1, dt * rate), arc = (n) => (pose === n ? Math.sin(Math.min(1, poseT / timed[n]) * Math.PI) : 0)
        run = to(run, speed > 3.6 ? 1 : 0, 5); walk = to(walk, Math.min(1, speed / 1.8), 7)
        phase += dt * speed * 1.75
        const fire = arc('fire'), grab = arc('grab'), stun = arc('stunned'), breath = Math.sin(t * 1.5)
        const swing = walk * (0.42 + 0.25 * run), a = Math.sin(phase), c = Math.cos(phase)
        B.legL.rotation.x = a * swing; B.legR.rotation.x = -a * swing
        B.shinL.rotation.x = -Math.max(0, c) * swing * 1.1 - 0.05; B.shinR.rotation.x = -Math.max(0, -c) * swing * 1.1 - 0.05
        B.hip.position.y = standHipY(B)     // the lowest sole stands on the floor
        B.hip.rotation.y = a * 0.1 * walk
        // a heavy, uneven gait: the shoulders roll and one side drops
        B.chest.rotation.set(-0.1 - 0.22 * run - 0.25 * grab + 0.35 * stun + breath * 0.012, -a * 0.16 * walk, Math.sin(phase + 0.6) * 0.055 * walk + 0.03)
        // the head stays on its goal; a slow tilt and now and then a twitch
        const twitch = Math.sin(t * 0.8) > 0.97 ? Math.sin(t * 50) * 0.09 : 0
        B.head.rotation.set(look.rotation.x * 0.8 + 0.1 + 0.2 * run - 0.4 * stun, a * 0.1 * walk + twitch, 0.12 * Math.sin(t * 0.43) + twitch + stun * Math.sin(poseT * 16) * 0.2)
        // gun arm: steady, kicks back on a shot; lamp arm: sways; both reach out for a grab
        B.armL.rotation.set(-a * 0.1 * walk + fire * 0.25 + grab * 0.7 - stun * 0.5, 0, -grab * 0.15)
        B.foreL.rotation.x = fire * 0.35 + grab * 0.35 - stun * 0.5
        B.armR.rotation.set(a * 0.14 * walk + grab * 0.8 - stun * 0.4 + breath * 0.02, 0, grab * 0.15)
        B.foreR.rotation.x = look.rotation.x * 0.7 + breath * 0.02 + grab * 0.3
    }
    group.update = group.userData.update
    group.dispose = group.userData.dispose = () => { dispose(); body.material.dispose(); lamp.material.dispose() }
    return group
}
