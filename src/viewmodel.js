// src/viewmodel.js — Procedural First-Person Viewmodels (Net Gun + Flashlight)
import * as THREE from 'three'
import { handGeometry, bakedGeometry } from './figures.js'
import { netgun, flashlight } from './viewmodel.data.js'
import { getSetting } from './settings.js'
import { handScale } from './fov.js'

// The hunter's gun, flashlight and hands carry a little light of their own, so they can be seen in the dark (the room is
// not lit by it). It is shaded as if it came from above and keeps the painted colours: a flat glow would hide every edge.
const VM_GLOW = 0.5
function heldMaterial(roughness, metalness) {
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness, metalness })
    mat.onBeforeCompile = heldGlow
    return mat
}
function heldGlow(shader) {
    shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>', `
        float heldTop = 0.5 + 0.5 * dot(normal, normalize(vec3(-0.35, 0.8, 0.45)));
        vec3 heldPaint = mix(vec3(dot(diffuseColor.rgb, vec3(0.3, 0.59, 0.11))), diffuseColor.rgb, 0.5);   // grimy, not bright paint
        totalEmissiveRadiance += heldPaint * (${VM_GLOW.toFixed(2)} * (0.12 + 0.88 * heldTop * heldTop));`)
}

// The gun and hands reach further than the player's own radius, so a door or wall right in front would cover them.
// They are drawn into the nearest slice of the depth range: always in front of the room, still right among themselves.
const VM_DEPTH = 0.1
const nearDepth = (renderer) => renderer.getContext().depthRange(0, VM_DEPTH)
const fullDepth = (renderer) => renderer.getContext().depthRange(0, 1)

export class Viewmodel {
    constructor(camera, role) {
        this.camera = camera
        this.role = role
        this.group = new THREE.Group()
        this._bobPhase = 0
        // Recoil spring (metres along the gun axis). Stepped at a fixed 240 Hz so the
        // kick looks the same at any frame rate.
        this._recoilX = 0
        this._recoilV = 0
        this._muzzleFlashT = 0

        if (role === 'hunter') {
            this._buildNetGun()
            this._buildFlashlight()
            this._buildHunterHands()
        } else {
            this._buildPreyHands()
        }

        // Position the viewmodel group in front of camera
        this.group.position.set(0.35, -0.35, -0.55)
        this.group.traverse((o) => { if (o.isMesh) { o.onBeforeRender = nearDepth; o.onAfterRender = fullDepth } })
        camera.add(this.group)
    }

    // ── HUNTER: NET GUN ── (modelled in tools/models/netgun.sculta, baked by tools/bake-models.mjs; one draw, plus the glow ring)
    _buildNetGun() {
        const gunGroup = new THREE.Group()
        const mat = heldMaterial(0.45, 0.35)
        gunGroup.add(new THREE.Mesh(bakedGeometry(netgun), mat))

        // Glow ring where the shroud meets the barrel; it flashes white on a shot
        const ring = new THREE.Mesh(new THREE.TorusGeometry(0.0265, 0.0035, 6, 20), new THREE.MeshBasicMaterial({ color: '#00ffcc' }))
        ring.position.set(0, 0, -0.184)
        gunGroup.add(ring)
        this._muzzleMesh = ring

        this.group.add(gunGroup)
        this._gunGroup = gunGroup
    }

    // ── HUNTER: FLASHLIGHT (left hand) ── (tools/models/flashlight.sculta)
    _buildFlashlight() {
        const flGroup = new THREE.Group()
        const mat = heldMaterial(0.6, 0.3)
        flGroup.add(new THREE.Mesh(bakedGeometry(flashlight), mat))

        // Glass: glows softly
        const tip = new THREE.Mesh(new THREE.CylinderGeometry(0.0268, 0.0268, 0.004, 20), new THREE.MeshStandardMaterial({
            color: '#ffeecc', emissive: '#ffeeaa', emissiveIntensity: 0.8, transparent: true, opacity: 0.7, roughness: 0.1
        }))
        tip.rotation.x = Math.PI / 2
        tip.position.set(0, 0, -0.1)
        flGroup.add(tip)
        this._flashlightTip = tip

        // Offset to left hand
        flGroup.position.set(-0.55, 0.05, 0)
        this.group.add(flGroup)
        this._flGroup = flGroup
    }

    // ── HUNTER: HANDS (baked in tools/bake-figures.mjs). The gun hand is part of the gun, so it kicks back with it;
    // the lamp hand is not moved by the recoil. One mesh per hand: two draw calls.
    _buildHunterHands() {
        const mat = heldMaterial(0.9, 0)
        this._gunGroup.add(new THREE.Mesh(handGeometry('hunterHands', 'right'), mat))
        this.group.add(new THREE.Mesh(handGeometry('hunterHands', 'left'), mat))
    }

    // ── PREY: two bare hands, one mesh per hand (baked in tools/bake-figures.mjs) ──
    _buildPreyHands() {
        const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 })
        const right = new THREE.Mesh(handGeometry('preyHands', 'right'), mat)
        this.group.add(right)
        const left = new THREE.Mesh(handGeometry('preyHands', 'left'), mat)
        this.group.add(left)
        this._hands = [right, left]
    }

    // ── Fire recoil (Hunter only): short kick back, damped spring return ──
    fireRecoil() {
        if (!this._gunGroup) return
        this._recoilV += 4.5          // initial kick speed; peak ~0.058 m after ~33 ms
        this._muzzleFlashT = 0.06     // muzzle goes white for 60 ms of game time
        if (this._muzzleMesh) this._muzzleMesh.material.color.set('#ffffff')
    }

    _stepRecoil(dt) {
        const K = 900, C = 42, H = 1 / 240   // ω ≈ 30 rad/s, ζ ≈ 0.7
        let t = Math.min(dt, 0.1)
        while (t > 1e-9) {
            const h = Math.min(H, t)
            this._recoilV += (-K * this._recoilX - C * this._recoilV) * h
            this._recoilX += this._recoilV * h
            t -= h
        }
        if (this._gunGroup) this._gunGroup.position.z = this._recoilX
        if (this._muzzleFlashT > 0) {
            this._muzzleFlashT -= dt
            if (this._muzzleFlashT <= 0 && this._muzzleMesh) this._muzzleMesh.material.color.set('#00ffcc')
        }
    }

    // ── Set opacity on every mesh in the viewmodel (used for Phase fade) ──
    setOpacity(opacity) {
        const op = Math.max(0, Math.min(1, opacity))
        this.group.traverse((obj) => {
            if (!obj.material) return
            obj.material.transparent = op < 1
            obj.material.opacity     = op
            obj.material.depthWrite  = op >= 1
        })
    }

    // ── Frame update: Sway & Bob ──
    update(dt, isMoving, isDashing) {
        this._stepRecoil(dt)
        this._bobPhase += dt * (isMoving ? (isDashing ? 14 : 7) : 1.5)

        const bobAmplitude = isMoving ? (isDashing ? 0.04 : 0.02) : 0.003
        const bobX = Math.cos(this._bobPhase) * bobAmplitude
        const bobY = Math.sin(this._bobPhase * 2) * bobAmplitude

        // Another field of view: grow sideways and upwards only, so the hands stay where they are on the screen
        const k = handScale(getSetting('fov'), this.camera.aspect)
        this.group.scale.set(k, k, 1)
        this.group.position.set((0.35 + bobX) * k, (-0.35 + bobY) * k, -0.55)
        this.group.rotation.z = bobX * 2 // subtle tilt when walking

        // The flashlight tip glows with a slow waver (never a new random value per frame: that is a flicker)
        if (this._flashlightTip) this._flashlightTip.material.emissiveIntensity = 0.8 + 0.1 * Math.sin(this._bobPhase)
    }
}
