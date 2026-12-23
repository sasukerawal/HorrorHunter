// src/viewmodel.js — Procedural First-Person Viewmodels (Net Gun + Flashlight)
import * as THREE from 'three'
import { handGeometry } from './figures.js'
import { getSetting } from './settings.js'
import { handScale } from './fov.js'

// Share of its own light for the hunter's gun and flashlight: a dim, faint body in the dark (the room is not lit by it)
const VM_EMISSIVE = 0.25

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

    // ── HUNTER: NET GUN ──
    _buildNetGun() {
        const gunGroup = new THREE.Group()

        // Barrel — long dark cyan cylinder
        const barrelGeo = new THREE.CylinderGeometry(0.025, 0.03, 0.45, 8)
        // A faint light of their own (emissive: no light reaches the room; the hunter sees the gun in the dark)
        const barrelMat = new THREE.MeshStandardMaterial({
            color: '#115566',
            emissive: '#1d4d59',
            emissiveIntensity: VM_EMISSIVE,
            roughness: 0.4,
            metalness: 0.7
        })
        const barrel = new THREE.Mesh(barrelGeo, barrelMat)
        barrel.rotation.x = Math.PI / 2
        barrel.position.set(0, 0, -0.1)
        gunGroup.add(barrel)

        // Muzzle cage — wireframe torus at the tip
        const muzzleGeo = new THREE.TorusGeometry(0.04, 0.01, 6, 8)
        const muzzleMat = new THREE.MeshBasicMaterial({
            color: '#00ffcc',
            wireframe: true
        })
        const muzzle = new THREE.Mesh(muzzleGeo, muzzleMat)
        muzzle.position.set(0, 0, -0.34)
        gunGroup.add(muzzle)
        this._muzzleMesh = muzzle

        // Stock / grip — small box behind
        const gripGeo = new THREE.BoxGeometry(0.04, 0.08, 0.06)
        const gripMat = new THREE.MeshStandardMaterial({ color: '#222222', emissive: '#2a2a2a', emissiveIntensity: VM_EMISSIVE, roughness: 0.9 })
        const grip = new THREE.Mesh(gripGeo, gripMat)
        grip.position.set(0, -0.04, 0.12)
        gunGroup.add(grip)

        // Cyan glow ring on barrel
        const ringGeo = new THREE.TorusGeometry(0.032, 0.005, 6, 12)
        const ringMat = new THREE.MeshBasicMaterial({ color: '#00ffcc' })
        const ring = new THREE.Mesh(ringGeo, ringMat)
        ring.position.set(0, 0, -0.06)
        gunGroup.add(ring)

        this.group.add(gunGroup)
        this._gunGroup = gunGroup
    }

    // ── HUNTER: FLASHLIGHT (left hand) ──
    _buildFlashlight() {
        const flGroup = new THREE.Group()

        // Body — rugged grey cylinder
        const bodyGeo = new THREE.CylinderGeometry(0.025, 0.02, 0.2, 8)
        const bodyMat = new THREE.MeshStandardMaterial({
            color: '#555555',
            emissive: '#3a3a3a',
            emissiveIntensity: VM_EMISSIVE,
            roughness: 0.7,
            metalness: 0.4
        })
        const body = new THREE.Mesh(bodyGeo, bodyMat)
        body.rotation.x = Math.PI / 2
        flGroup.add(body)

        // Glass tip — semi-transparent emissive cap
        const tipGeo = new THREE.CylinderGeometry(0.026, 0.026, 0.03, 8)
        const tipMat = new THREE.MeshStandardMaterial({
            color: '#ffeecc',
            emissive: '#ffeeaa',
            emissiveIntensity: 0.8,
            transparent: true,
            opacity: 0.7,
            roughness: 0.1
        })
        const tip = new THREE.Mesh(tipGeo, tipMat)
        tip.rotation.x = Math.PI / 2
        tip.position.set(0, 0, -0.11)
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
        const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, emissive: '#2a1210', emissiveIntensity: VM_EMISSIVE })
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
