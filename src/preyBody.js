// src/preyBody.js: the prey, a small hare-like test subject in a torn gown. Its heart glows through the cloth with the
// fear, its eyes shine back in the flashlight. The shape comes from src/figures.js (sculpted in tools/bake-figures.mjs);
// this file gives it eyes and movement. 2 draw calls, about 3.2k triangles. The origin is the 1.7 m eye, feet on the
// floor, ears up to about 0.83 m (hit volume top: 0.855 m, shared/prey-body.json).
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { buildFigure, standHipY, EDGE_GLSL } from './figures.js'

let eyeGeo = null
function eyesGeometry() {
    if (eyeGeo) return eyeGeo
    const one = (r, x, y, z, sz, colour) => {
        const g = new THREE.SphereGeometry(r, 10, 8)
        g.scale(1, 1.12, sz); g.translate(x, y, z)
        g.deleteAttribute('uv')
        const c = new Float32Array(g.attributes.position.count * 3)
        for (let i = 0; i < c.length; i += 3) c.set(colour, i)
        g.setAttribute('color', new THREE.BufferAttribute(c, 3))
        return g
    }
    // relative to the head joint (0, 0.50, -0.02); over 1 = shines back when the beam hits it, dark without light
    const parts = []
    for (const s of [-1, 1]) parts.push(one(0.0235, s * 0.046, 0.112, -0.103, 0.8, [1.7, 1.5, 1.2]), one(0.0172, s * 0.0485, 0.111, -0.1105, 0.78, [0.012, 0.006, 0.008]))
    return (eyeGeo = mergeGeometries(parts, false))
}

export function buildPreyBody() {
    const group = new THREE.Group()
    const uHeart = { value: 0.25 }, uDark = { value: 0 }
    const bodyMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, metalness: 0, transparent: true })
    bodyMat.color.setScalar(0.45)   // the beam is strong: brighter skin would lose all shape
    bodyMat.onBeforeCompile = (shader) => {
        shader.uniforms.uDark = uDark
        shader.uniforms.uHeart = uHeart
        shader.fragmentShader = shader.fragmentShader
            .replace('#include <common>', '#include <common>\nuniform float uDark;\nuniform float uHeart;')
            .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= 1.0 - 0.6 * uDark;')
            .replace('#include <normal_fragment_maps>', EDGE_GLSL)
            .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
float heartMask = smoothstep(0.35, 0.8, vColor.r - 1.5 * vColor.g);
totalEmissiveRadiance += vec3(1.0, 0.16, 0.1) * uHeart * heartMask * 1.6;
totalEmissiveRadiance += vec3(0.3, 0.55, 0.8) * 0.008 * uDark * pow(1.0 - abs(dot(normal, normalize(vViewPosition))), 3.0);`)
    }
    bodyMat.customProgramCacheKey = () => 'prey-body-v5'
    const { mesh: body, bones: B, dispose } = buildFigure('prey', bodyMat)
    group.add(body)
    const eyes = new THREE.Mesh(eyesGeometry(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.08, metalness: 0 }))
    B.head.add(eyes)
    const look = new THREE.Object3D()     // the player's look: rotation.x is set from outside
    group.add(look)
    Object.assign(group.userData, { head: look, eyes, body, bones: B })

    // poses: 'idle' (shiver), 'run', 'locker' (curled up), 'hit' (a jolt, 0.6 s), 'jump' (0.5 s); the speed drives the gait
    const timed = { hit: 0.6, jump: 0.5 }
    let t = Math.random() * 9, phase = 0, dark = 0, pose = 'idle', poseT = 0, heart = 0.25, run = 0, walk = 0, curl = 0, still = 1, blink = 2
    group.userData.setPose = (name) => { pose = name; poseT = 0 }
    group.userData.setHeartGlow = (f) => { heart = 0.25 + 0.75 * Math.min(1, Math.max(0, f || 0)) }
    group.userData.update = (dt, speed = 0, flashlightOn = true) => {
        t += dt; poseT += dt
        if (timed[pose] && poseT > timed[pose]) { pose = 'idle'; poseT = 0 }
        const to = (v, goal, rate) => v + (goal - v) * Math.min(1, dt * rate)
        dark = to(dark, flashlightOn ? 0 : 1, 8); uDark.value = dark
        uHeart.value = to(uHeart.value, heart * (0.85 + 0.15 * Math.sin(t * 5)), 6)
        run = to(run, pose === 'run' || speed > 2.8 ? 1 : 0, 6)
        walk = to(walk, Math.min(1, speed / 1.5), 8)
        curl = to(curl, pose === 'locker' ? 1 : 0, 5)
        still = 1 - walk
        phase += dt * (speed * 3.4 + 0.001)
        const jump = pose === 'jump' ? Math.sin(Math.min(1, poseT / 0.5) * Math.PI) : 0
        const hit = pose === 'hit' ? Math.sin(Math.min(1, poseT / 0.6) * Math.PI) : 0
        const shiver = Math.sin(t * 41) * 0.014 * still, breath = Math.sin(t * (3 + run * 5))
        // legs: a careful walk, a bounding run
        const swing = walk * (0.5 + 0.35 * run), a = Math.sin(phase), b = Math.sin(phase + Math.PI * (1 - 0.65 * run))
        const bend = curl * 1.0 + jump * 0.9
        B.legL.rotation.x = a * swing + bend; B.legR.rotation.x = b * swing + bend
        B.shinL.rotation.x = -Math.max(0, Math.cos(phase)) * swing * 0.9 - bend * 1.2
        B.shinR.rotation.x = -Math.max(0, Math.cos(phase + Math.PI * (1 - 0.65 * run))) * swing * 0.9 - bend * 1.2
        B.hip.position.y = standHipY(B)     // the lowest sole stands on the floor in every pose
        // body: leans into the run, breathes, shakes when still
        B.chest.rotation.set(-0.42 * run - 0.1 * walk - curl * 0.35 + hit * 0.5 + breath * 0.012 + shiver, Math.sin(phase) * 0.08 * walk, shiver * 1.3)
        B.chest.scale.setScalar(1 + breath * 0.014)
        // head: the player's look, and nervous glances when still
        const glance = still * (Math.sin(t * 0.9) > 0.55 ? 0.5 : Math.sin(t * 0.63 + 2) > 0.7 ? -0.5 : 0)
        B.head.rotation.x = look.rotation.x * 0.8 + 0.36 * run + curl * 0.1 + hit * 0.5 + shiver
        B.head.rotation.y = to(B.head.rotation.y, glance, 7)
        // ears: up when listening, flat on the run or when afraid
        const flat = Math.max(run, hit, curl * 0.7)
        B.earL.rotation.x = to(B.earL.rotation.x, flat * 1.15 + Math.sin(t * 1.7) * 0.05, 9)
        B.earR.rotation.x = to(B.earR.rotation.x, flat * 1.0 + (Math.sin(t * 2.3) > 0.93 ? 0.35 : 0), 14)
        // arms: held to the chest, swung a little, thrown up on a hit
        B.armL.rotation.set(-a * swing * 0.5 + curl * 0.35 + hit * 1.3 + shiver * 3, 0, -hit * 0.7)
        B.armR.rotation.set(a * swing * 0.5 + curl * 0.35 + hit * 1.3 - shiver * 3, 0, hit * 0.7)
        B.foreL.rotation.x = B.foreR.rotation.x = 0.25 * curl + hit * 0.4 + breath * 0.02
        // a blink now and then
        blink -= dt; if (blink < -0.12) blink = 1.5 + Math.random() * 3
        eyes.scale.y = blink < 0 ? 0.12 : 1; eyes.position.y = blink < 0 ? 0.1 : 0
    }
    group.update = group.userData.update
    group.dispose = group.userData.dispose = () => { dispose(); body.material.dispose(); eyes.material.dispose() }
    return group
}
