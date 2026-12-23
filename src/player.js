// src/player.js — FPS Player Controller (accel/friction physics, coyote, jump-buffer, wall-slide, phase, hide)
import * as THREE from 'three'
import { showHideFrame } from './hideFrame.js'
import { getSetting } from './settings.js'
import { isCalm } from './motion.js'
import { PhaseWalk } from './phase.js'

const COYOTE_TIME      = 0.10
const JUMP_BUFFER      = 0.15
export const PHASE_DURATION = 1.5
export const PHASE_COOLDOWN = 10.0
const PHASE_STAMINA    = 20
const STAMINA_REGEN    = 8     // per-second
const STAMINA_MAX      = 100
const HIDE_YAW_RANGE   = 0.35  // how far the player can pan inside a locker

// Speed constants — Prey is ALWAYS exactly 25% faster than Hunter
const HUNTER_BASE_SPEED = 5.0
const PREY_BASE_SPEED   = HUNTER_BASE_SPEED * 1.25  // = 6.25

export class Player {
    constructor(camera, engine) {
        this.camera = camera
        this.engine = engine

        this.position = new THREE.Vector3(0, 1.7, 0)
        this.velocity = new THREE.Vector3()
        this.role = 'prey'
        this.isOnGround = true
        this.isDashing = false
        this.dashTimer = 0
        this.dashCooldown = 0
        this.isLocked = false
        this.spawnSettleTimer = 0.4

        // Physics
        this.height    = 1.7
        this.radius    = 0.35
        this.gravity   = 18
        this.jumpSpeed = 7
        this.baseSpeed = HUNTER_BASE_SPEED  // overridden in setRole()
        this.speed     = this.baseSpeed
        // Acceleration model — terminal velocity = accel/friction along input direction
        this.groundFriction = 12
        this.airFriction    = 1.5
        this.groundAccelMul = 12   // accel = wishSpeed * groundAccelMul
        this.airAccelMul    = 4

        // Coyote / Jump-Buffer
        this.coyoteTimer    = 0
        this.jumpBufferTimer = 0

        // Wall-slide
        this.wallContact = false

        // Phase ability
        this.isPhasing      = false
        this.phaseTimer     = 0
        this.phaseCooldown  = 0
        this.phaseWalk      = new PhaseWalk(this, engine)   // where the prey may cross a wall, and how
        this.stamina        = STAMINA_MAX

        // Hiding (in a locker)
        this.isHiding       = false
        this.hideYawCenter  = 0
        this.hideExitPos    = null
        this._activeLocker  = null

        // HP system
        this.hp    = 3
        this.maxHp = 3

        // Camera shake
        this.shakeAmount    = 0
        this.shakeDecay     = 5
        this.shakeTimer     = 0
        this.shakeIntensity = 0
        this.stunTimer      = 0
        this._groundRaycaster = new THREE.Raycaster()
        this._downVector      = new THREE.Vector3(0, -1, 0)
        this._moveDir         = new THREE.Vector3()
        this._camForward      = new THREE.Vector3()
        this._camRight        = new THREE.Vector3()
        this._inputForce      = new THREE.Vector3()
        this._delta           = new THREE.Vector3()
        this._tempVec         = new THREE.Vector3()
        this._tempVec2        = new THREE.Vector3()
        this._nextPos         = new THREE.Vector3()
        this._testPos         = new THREE.Vector3()
        this._rayOrigin       = new THREE.Vector3()
        this._lookDir         = new THREE.Vector3()
        this._tempBox         = new THREE.Box3()
        this._tempBox2        = new THREE.Box3()
        this._groundMeshes    = []

        // Mouse look
        this.euler = new THREE.Euler(0, 0, 0, 'YXZ')
        this.mouseSensitivity = 0.002

        this.keys = { w: false, a: false, s: false, d: false, space: false, shift: false }

        // Gamepad state
        this._gpMove           = new THREE.Vector2()
        this._gpLook           = new THREE.Vector2()
        this._gpPrevButtons    = []
        this._gpCurrButtons    = []   // double-buffered with prev — no per-frame allocation
        this._gpConnected      = false
        this._gpDash           = false  // LB held; combined with Shift and the touch dash
        this._tmpStick         = new THREE.Vector2()
        // On-screen stick and dash, set by main.js
        this._touchMove        = new THREE.Vector2()
        this._touchDash        = false
        // Readable by main.js; cleared after read
        this.gpInteractJustPressed = false
        this.gpFlashJustPressed    = false
        this.gpFireJustPressed     = false  // RT, read by main.js

        // Peer
        this.peerPosition = new THREE.Vector3(0, 1.7, -5)
        this.peerMesh = null
        this.peerIsPhasing = false
        this.peerIsHiding  = false
        this._peerLastOpacity = 1.0   // skip material traversal unless phase state changes
        this.peerRole      = null   // 'hunter' | 'prey' — set by main.js after role assignment
        this.peerFlashlightOn = true

        // Phase / Hide event hooks (main.js wires these)
        this.onPhaseStart = null
        this.onPhaseEnd   = null
        this.onHideEnter  = null
        this.onHideExit   = null
        this.onJump       = null
        this.onPhaseDenied = null  // (reason: 'cooldown' | 'stamina' | 'nothing' | 'space')

        this._setupInput()
        this._createPeerMesh()
    }

    // Turn the view by radians before the player's settings (look speed, invert up and down). Mouse, touch and gamepad all come here
    _turn(yaw, pitch) {
        const k = getSetting('sensitivity')
        this.euler.y -= yaw * k
        this.euler.x -= pitch * (getSetting('invertY') ? -k : k)
        this.euler.x = Math.max(-Math.PI / 2 + 0.01, Math.min(Math.PI / 2 - 0.01, this.euler.x))
        if (this.isHiding) {
            const min = this.hideYawCenter - HIDE_YAW_RANGE
            const max = this.hideYawCenter + HIDE_YAW_RANGE
            if (this.euler.y < min) this.euler.y = min
            if (this.euler.y > max) this.euler.y = max
        }
        this.camera.quaternion.setFromEuler(this.euler)
    }

    // Public: a look movement in pixels (mouse and touch)
    applyLookDelta(dx, dy) { this._turn(dx * this.mouseSensitivity, dy * this.mouseSensitivity) }

    // Public: analogue stick from the on-screen joystick (y positive = down)
    setTouchMove(x, y) { this._radial(x, y, this._touchMove) }
    setTouchDash(on) { this._touchDash = !!on }

    // Public: drop every held input (finger lifted or lost, tab hidden, window blurred)
    releaseInputs() {
        this.keys.w = this.keys.a = this.keys.s = this.keys.d = false
        this.keys.space = this.keys.shift = false
        this._touchMove.set(0, 0)
        this._touchDash = false
    }

    // Radial dead zone that rescales so a small push starts from zero
    _radial(x, y, out) {
        const DEAD = 0.15
        const m = Math.hypot(x, y)
        if (m < DEAD) return out.set(0, 0)
        const s = Math.min(1, (m - DEAD) / (1 - DEAD)) / m
        return out.set(x * s, y * s)
    }

    // Pads are looked for twice a second; the buttons and sticks are read every frame only while one is connected
    _pollGamepad(dt = 0) {
        this._padScan = (this._padScan ?? 0) - dt
        if (this._padScan <= 0) {
            this._padScan = 0.5
            this._padLive = !!navigator.getGamepads && [...navigator.getGamepads()].some((g) => g?.connected)
        }
        if (!this._padLive && !this._gpConnected) return
        const pads = this._padLive && navigator.getGamepads ? navigator.getGamepads() : []
        const move = this._gpMove.set(0, 0)
        const look = this._gpLook.set(0, 0)
        const curr = this._gpCurrButtons
        curr.length = 17
        curr.fill(false)
        this._gpConnected = false
        // Combine all connected pads: the most deflected stick wins and buttons are OR-ed,
        // so an idle pad cannot hide input from another one
        for (const g of pads) {
            if (!g?.connected) continue
            this._gpConnected = true
            const m = this._radial(g.axes[0] ?? 0, g.axes[1] ?? 0, this._tmpStick)
            if (m.lengthSq() > move.lengthSq()) move.copy(m)
            const l = this._radial(g.axes[2] ?? 0, g.axes[3] ?? 0, this._tmpStick)
            if (l.lengthSq() > look.lengthSq()) look.copy(l)
            for (let i = 0; i < 17 && i < g.buttons.length; i++) if (g.buttons[i].pressed) curr[i] = true
        }

        const prev = this._gpPrevButtons
        const rose = i => curr[i] && !prev[i]

        this._gpDash = !!curr[4]   // LB held — dash, separate from keyboard Shift
        if (rose(0)) { this.keys.space = true; this.jumpBufferTimer = JUMP_BUFFER }  // A = jump
        if (rose(1)) this.gpInteractJustPressed = true   // B = interact
        if (rose(3)) this.gpFlashJustPressed    = true   // Y = flashlight
        if (rose(2) && this.role === 'prey') this.tryPhase(this.lastFear)  // X = phase
        if (rose(7)) this.gpFireJustPressed     = true   // RT = fire net gun (hunter, read in main.js)

        // Swap buffers instead of allocating a new array every frame
        this._gpCurrButtons = prev
        this._gpPrevButtons = curr
    }

    _setupInput() {
        document.addEventListener('click', () => {
            // Touch-ui is decided by the input actually used (see main.js), not by the device
            if (document.body.classList.contains('touch-ui')) return
            if (document.body.classList.contains('info-open')) return   // help or settings: the mouse stays free
            if (document.getElementById('ui-overlay').classList.contains('hidden')) {
                document.body.requestPointerLock()?.catch?.(() => {})   // refused right after Esc: the next click asks again
            }
        })

        window.addEventListener('blur', () => this.releaseInputs())
        document.addEventListener('visibilitychange', () => { if (document.hidden) this.releaseInputs() })

        document.addEventListener('pointerlockchange', () => {
            this.isLocked = document.pointerLockElement === document.body
        })

        document.addEventListener('mousemove', (e) => {
            if (!this.isLocked) return
            this.euler.setFromQuaternion(this.camera.quaternion)
            this.applyLookDelta(e.movementX, e.movementY)
        })

        document.addEventListener('keydown', (e) => {
            const k = e.code
            if (this.isHiding) {
                // Lock movement keys while hiding (E in main.js exits)
                if (k === 'Space') e.preventDefault()
                return
            }
            if (k === 'KeyW') this.keys.w = true
            if (k === 'KeyA') this.keys.a = true
            if (k === 'KeyS') this.keys.s = true
            if (k === 'KeyD') this.keys.d = true
            if (k === 'Space') {
                e.preventDefault()
                this.keys.space = true
                this.jumpBufferTimer = JUMP_BUFFER
            }
            if (k === 'ShiftLeft' || k === 'ShiftRight') this.keys.shift = true
            if (k === 'KeyQ' && this.role === 'prey') this.tryPhase()
        })

        document.addEventListener('keyup', (e) => {
            const k = e.code
            if (k === 'KeyW') this.keys.w = false
            if (k === 'KeyA') this.keys.a = false
            if (k === 'KeyS') this.keys.s = false
            if (k === 'KeyD') this.keys.d = false
            if (k === 'Space') this.keys.space = false
            if (k === 'ShiftLeft' || k === 'ShiftRight') this.keys.shift = false
        })
    }

    _createPeerMesh() {
        // Peer mesh is created after role is set; use a placeholder group now
        this.peerMesh = new THREE.Group()
        this.peerMesh.visible = false
        this.engine.scene.add(this.peerMesh)
    }

    /** Called after setRole — rebuilds the peer mesh for the opponent's appearance */
    _buildPeerModel() {
        // Remove old mesh children
        while (this.peerMesh.children.length) this.peerMesh.remove(this.peerMesh.children[0])
        this._peerLastOpacity = 1.0   // fresh materials start fully opaque

        const peerIsPrey = this.role === 'hunter'  // our peer is the opposite role

        if (peerIsPrey) {
            this._buildCatPeer()
        } else {
            this._buildHumanoidPeer()
        }
    }

    /** Humanoid hunter model — torso, head, arms, legs */
    _buildHumanoidPeer() {
        const matBody = new THREE.MeshStandardMaterial({ color: '#661111', roughness: 0.7, metalness: 0.2, transparent: true })
        const matSkin  = new THREE.MeshStandardMaterial({ color: '#aa8866', roughness: 0.8, transparent: true })
        const matDark  = new THREE.MeshStandardMaterial({ color: '#333333', roughness: 0.6, metalness: 0.4, transparent: true })

        // Torso
        const torso = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.7, 0.3), matBody)
        torso.position.set(0, 0.1, 0)
        torso.castShadow = true
        this.peerMesh.add(torso)

        // Head
        this.peerHead = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.35, 0.32), matSkin)
        this.peerHead.position.set(0, 0.65, 0)
        this.peerHead.castShadow = true
        this.peerMesh.add(this.peerHead)

        // Eyes (red emissive)
        const eyeMat = new THREE.MeshBasicMaterial({ color: '#ff2200' })
        const eyeL = new THREE.Mesh(new THREE.SphereGeometry(0.04, 6, 6), eyeMat)
        eyeL.position.set(-0.08, 0.68, -0.16)
        this.peerMesh.add(eyeL)
        const eyeR = new THREE.Mesh(new THREE.SphereGeometry(0.04, 6, 6), eyeMat)
        eyeR.position.set(0.08, 0.68, -0.16)
        this.peerMesh.add(eyeR)

        // Arms
        for (const side of [-1, 1]) {
            const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.05, 0.6, 6), matBody)
            arm.position.set(side * 0.35, -0.0, 0)
            arm.castShadow = true
            this.peerMesh.add(arm)
        }

        // Legs
        for (const side of [-1, 1]) {
            const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.06, 0.7, 6), matDark)
            leg.position.set(side * 0.15, -0.6, 0)
            leg.castShadow = true
            this.peerMesh.add(leg)
        }

        // Flashlight prop on right arm
        const flProp = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.02, 0.2, 6), matDark)
        flProp.rotation.x = Math.PI / 2
        flProp.position.set(0.35, -0.1, -0.15)
        this.peerMesh.add(flProp)

        this.peerNose = null  // no nose on humanoid
    }

    /** Cat-like prey model — body, head with ears, tail, four legs */
    _buildCatPeer() {
        const matBody = new THREE.MeshStandardMaterial({ color: '#1133cc', roughness: 0.6, metalness: 0.1, transparent: true })
        const matAccent = new THREE.MeshStandardMaterial({ color: '#0088ff', roughness: 0.5, transparent: true })
        const matEye = new THREE.MeshBasicMaterial({ color: '#00ffcc' })

        // Body (small low prey silhouette)
        const body = new THREE.Mesh(new THREE.SphereGeometry(0.18, 8, 6), matBody)
        body.scale.set(1, 0.55, 1.35)
        body.position.set(0, -1.18, 0)
        body.castShadow = false
        this.peerMesh.add(body)

        // Head
        this.peerHead = new THREE.Mesh(new THREE.SphereGeometry(0.11, 8, 6), matBody)
        this.peerHead.position.set(0, -1.08, -0.28)
        this.peerHead.castShadow = false
        this.peerMesh.add(this.peerHead)

        // Ears (cones)
        for (const side of [-1, 1]) {
            const ear = new THREE.Mesh(new THREE.ConeGeometry(0.035, 0.09, 4), matAccent)
            ear.position.set(side * 0.065, -0.94, -0.27)
            ear.rotation.z = side * 0.2
            this.peerMesh.add(ear)
        }

        // Eyes (glowing cyan)
        const eyeL = new THREE.Mesh(new THREE.SphereGeometry(0.018, 5, 5), matEye)
        eyeL.position.set(-0.04, -1.07, -0.38)
        this.peerMesh.add(eyeL)
        const eyeR = new THREE.Mesh(new THREE.SphereGeometry(0.018, 5, 5), matEye)
        eyeR.position.set(0.04, -1.07, -0.38)
        this.peerMesh.add(eyeR)

        // Legs (4 thin cylinders)
        const legPositions = [[-0.08, -0.16], [0.08, -0.16], [-0.08, 0.14], [0.08, 0.14]]
        for (const [lx, lz] of legPositions) {
            const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.015, 0.22, 5), matAccent)
            leg.position.set(lx, -1.36, lz)
            leg.castShadow = false
            this.peerMesh.add(leg)
        }

        // Tail (curved segments)
        const tailMat = matAccent
        for (let i = 0; i < 5; i++) {
            const seg = new THREE.Mesh(new THREE.SphereGeometry(0.022 - i * 0.0025, 5, 5), tailMat)
            seg.position.set(0, -1.17 + i * 0.035, 0.28 + i * 0.055)
            this.peerMesh.add(seg)
        }

        this.peerNose = null  // no separate nose on cat
    }

    setRole(role, spawnPos = null) {
        this.role = role
        const peerIsPrey = role === 'hunter'
        if (this.peerMesh) {
            this._buildPeerModel()
        }
        // Set deterministic role speed — never altered by fear
        this.baseSpeed = role === 'hunter' ? HUNTER_BASE_SPEED : PREY_BASE_SPEED
        const map = this.engine.mapData
        if (spawnPos) {
            this.position.copy(spawnPos)
        } else if (role === 'hunter') {
            this.position.copy(map?.spawnHunter ?? new THREE.Vector3(0, 1.7, 0))
        } else {
            this.position.copy(map?.spawnPrey ?? new THREE.Vector3(0, 1.7, 21))
        }
        this.position.y = 1.7
        if (this._isInsideAnyCollider(this.position)) {
            const safe = this._findNearestSafePos(this.position)
            if (safe) {
                safe.y = 1.7
                this.position.copy(safe)
            }
        }
        this.velocity.set(0, 0, 0)
        this.isOnGround = true
        this.spawnSettleTimer = 0.4
        this.camera.position.copy(this.position)
        console.log(`[Player] role=${role} spawn=(${this.position.x.toFixed(1)}, ${this.position.y.toFixed(1)}, ${this.position.z.toFixed(1)})`)
    }

    triggerShake(amount = 0.08) {
        this.shakeCamera(0.18, amount)
    }

    shakeCamera(duration = 0.35, intensity = 0.08) {
        if (isCalm()) return
        this.shakeTimer = Math.max(this.shakeTimer, duration)
        this.shakeIntensity = Math.max(this.shakeIntensity, intensity)
        this.shakeAmount = Math.max(this.shakeAmount, intensity)
    }

    stunHunter(duration = 2.0) {
        if (this.role !== 'hunter') return
        this.stunTimer = Math.max(this.stunTimer, duration)
        this.velocity.set(0, 0, 0)
    }

    // ─── PHASE ABILITY (Prey only) ──────────────────────────────────
    tryPhase(currentFear = null) {
        if (this.role !== 'prey' || this.isPhasing || this.isHiding) return false
        if (this.phaseCooldown > 0) {
            if (this.onPhaseDenied) this.onPhaseDenied('cooldown')
            return false
        }
        if (this.stamina < PHASE_STAMINA) {
            if (this.onPhaseDenied) this.onPhaseDenied('stamina')
            return false
        }
        // a wall in front with nothing behind it, or no place to stand there: refused, and it costs nothing
        const probe = this.phaseWalk.probe()
        if (probe.refused) {
            if (this.onPhaseDenied) this.onPhaseDenied(probe.refused)
            return false
        }
        this.phaseWalk.begin(probe)
        this.isPhasing     = true
        this.phaseTimer    = PHASE_DURATION
        this.phaseCooldown = PHASE_COOLDOWN
        this.stamina       = Math.max(0, this.stamina - PHASE_STAMINA)
        if (this.onPhaseStart) this.onPhaseStart(probe)
        return true
    }

    _endPhase() {
        this.phaseWalk.reset()
        this._unstick()
        this.isPhasing  = false
        this.phaseTimer = 0
        if (this.onPhaseEnd) this.onPhaseEnd()
    }

    // The server refused the phase we had begun: give back what it cost. Whoever is in a wall already is carried out.
    phaseRefused(reason, readyInMs = 0) {
        if (!this.isPhasing) return
        this.phaseTimer = 0
        this.phaseCooldown = readyInMs / 1000
        this.stamina = Math.min(STAMINA_MAX, this.stamina + PHASE_STAMINA)
        if (this.onPhaseDenied) this.onPhaseDenied(reason)
    }

    // Inside a collider for whatever reason: out to the nearest free place in this room
    _unstick() {
        if (!this._isInsideAnyCollider(this.position)) return
        const safe = this.phaseWalk.freeSpot()
        if (safe) { this.position.x = safe.x; this.position.z = safe.z }
    }

    _isInsideAnyCollider(pos) {
        const FOOT_LIFT = 0.1
        const playerBox = this._tempBox.set(
            this._tempVec.set(pos.x - this.radius, pos.y - this.height + FOOT_LIFT, pos.z - this.radius),
            this._tempVec2.set(pos.x + this.radius, pos.y + 0.1, pos.z + this.radius)
        )
        for (const { box } of this.engine.getCollisionEntriesNear(pos)) {
            if (box.max.y <= pos.y - this.height + 0.05) continue
            if (box.min.y >= pos.y + 0.05) continue
            if (playerBox.intersectsBox(box)) return true
        }
        return false
    }

    _findNearestSafePos(from) {
        // Spiral search outward in xz for an empty spot
        for (let r = 0.5; r <= 4.0; r += 0.5) {
            for (let a = 0; a < 16; a++) {
                const ang = (a / 16) * Math.PI * 2
                const test = this._testPos.copy(from)
                test.x += Math.cos(ang) * r
                test.z += Math.sin(ang) * r
                if (!this._isInsideAnyCollider(test)) return test
            }
        }
        return null
    }

    // ─── HIDE (Locker) ──────────────────────────────────────────────
    enterHide(locker) {
        if (this.isHiding) return false
        this.isHiding      = true
        this._activeLocker = locker
        this.hideExitPos   = this.position.clone()
        this.position.copy(locker.position)
        this.position.y    = 1.7
        this.hideYawCenter = locker.lockedYaw
        this.euler.y       = locker.lockedYaw
        this.camera.quaternion.setFromEuler(this.euler)
        this.camera.position.set(locker.viewX, this.position.y, locker.viewZ)   // just inside the front
        locker.setFrontVisible(false)
        showHideFrame(true)
        this.velocity.set(0, 0, 0)
        if (this.onHideEnter) this.onHideEnter()
        return true
    }

    exitHide() {
        if (!this.isHiding) return
        if (this.hideExitPos) this.position.copy(this.hideExitPos)
        this._activeLocker?.setFrontVisible(true)
        showHideFrame(false)
        this.isHiding      = false
        this._activeLocker = null
        this.hideExitPos   = null
        if (this.onHideExit) this.onHideExit()
    }

    // ─── PER-FRAME ──────────────────────────────────────────────────
    // realDt: uncapped real time, used for cooldowns and the stun timer (movement uses dt)
    update(dt, fearModifiers = {}, currentFear = 0, realDt = dt) {
        this._pollGamepad(realDt)
        this.lastFear = currentFear

        // Prey crouch to 0.6 m in front of a vent face; body height follows the eye so feet stay on the floor
        if (this.role === 'prey' && this.engine.eyeHeightFor) {
            const eye = this.engine.eyeHeightFor('prey', this.position.x, this.position.z)
            const step = (eye - this.height) * Math.min(1, dt * 12)   // from the body height, never from position.y:
            this.height += step                                       // that would pull jumps down and climb on raised floors
            this.position.y += step
        }

        // Stamina regen
        if (this.stamina < STAMINA_MAX) {
            this.stamina = Math.min(STAMINA_MAX, this.stamina + STAMINA_REGEN * dt)
        }
        if (this.phaseCooldown > 0) this.phaseCooldown = Math.max(0, this.phaseCooldown - realDt)
        if (this.stunTimer > 0) this.stunTimer = Math.max(0, this.stunTimer - realDt)

        // Phase tick
        if (this.isPhasing) {
            this.phaseTimer -= realDt   // real time, as on the server
            if (this.phaseTimer <= 0 && !this.phaseWalk.busy()) this._endPhase()   // in a wall: first out of it (_moveAndCollide)
        }

        // Frozen while hiding — only camera-shake decays
        if (this.isHiding) {
            if (this._activeLocker) this.camera.position.set(this._activeLocker.viewX, this.position.y, this._activeLocker.viewZ)
            else this.camera.position.copy(this.position)
            this._applyCameraShake(dt)
            return
        }

        if (this.stunTimer > 0) {
            this.velocity.set(0, 0, 0)
            this.camera.position.copy(this.position)
            this._applyCameraShake(dt)
            return
        }

        // Speed: base speed only — fear modifiers can tweak via preySpeed multiplier
        // but baseSpeed itself is role-locked (Prey is always 25% faster than Hunter)
        const wishSpeed = this.baseSpeed * (fearModifiers.preySpeed ?? 1)

        // Movement follows yaw only, so looking straight up/down never kills horizontal input.
        const dir = this._moveDir.set(0, 0, 0)
        const yaw = this.euler.y
        const camForward = this._camForward.set(-Math.sin(yaw), 0, -Math.cos(yaw))
        const camRight   = this._camRight.set(Math.cos(yaw), 0, -Math.sin(yaw))

        if (this.keys.w) dir.addScaledVector(camForward,  1)
        if (this.keys.s) dir.addScaledVector(camForward, -1)
        if (this.keys.a) dir.addScaledVector(camRight,   -1)
        if (this.keys.d) dir.addScaledVector(camRight,    1)

        // Analogue sticks (gamepad + on-screen) add to the keys. A part push gives a shorter vector, so it walks slower
        for (const v of [this._gpMove, this._touchMove]) {
            dir.addScaledVector(camForward, -v.y)
            dir.addScaledVector(camRight,    v.x)
        }
        if (dir.lengthSq() > 1) dir.normalize()
        this.phaseWalk.assist(dir)

        // Gamepad right stick — camera look
        if (this._gpLook.lengthSq() > 0.01) {
            const sens = 0.04
            this._turn(this._gpLook.x * sens, this._gpLook.y * sens)
        }

        // Dash (Prey only, disabled if fear too high)
        const dashHeld = this.keys.shift || this._gpDash || this._touchDash
        if (this.role === 'prey' && dashHeld && this.dashCooldown <= 0 && (fearModifiers.dashEnabled ?? true)) {
            this.isDashing = true
            this.dashTimer = 0.3
            this.dashCooldown = 1.5
        }
        let currentSpeed = wishSpeed
        if (this.isDashing) {
            currentSpeed = wishSpeed * 2.5
            this.dashTimer -= dt
            if (this.dashTimer <= 0) this.isDashing = false
        }
        if (this.dashCooldown > 0) this.dashCooldown -= realDt

        // ─── ACCEL/FRICTION INTEGRATION (formula: v += (input*accel - v*friction) * dt) ───
        const friction  = this.isOnGround ? this.groundFriction : this.airFriction
        const accelMul  = this.isOnGround ? this.groundAccelMul : this.airAccelMul
        const accelMag  = currentSpeed * accelMul
        const inputForce = this._inputForce.copy(dir).multiplyScalar(accelMag)
        const dragX = this.velocity.x * friction
        const dragZ = this.velocity.z * friction
        this.velocity.x += (inputForce.x - dragX) * dt
        this.velocity.z += (inputForce.z - dragZ) * dt

        // Snap tiny residuals to zero so we stop cleanly
        if (Math.abs(this.velocity.x) < 0.02) this.velocity.x = 0
        if (Math.abs(this.velocity.z) < 0.02) this.velocity.z = 0

        // ─── COYOTE TIME / JUMP BUFFER ───
        if (this.spawnSettleTimer > 0) {
            this.spawnSettleTimer -= dt
            this.velocity.y = 0
            this.position.y = 1.7
            this.coyoteTimer = COYOTE_TIME
            this.jumpBufferTimer = 0
        } else {
            if (this.isOnGround) {
                this.coyoteTimer = COYOTE_TIME
            } else {
                this.coyoteTimer = Math.max(0, this.coyoteTimer - dt)
            }
            // Jump request — buffered Space + within coyote window
            if (this.jumpBufferTimer > 0 && this.coyoteTimer > 0) {
                this.velocity.y       = this.jumpSpeed
                this.isOnGround       = false
                this.coyoteTimer      = 0
                this.jumpBufferTimer  = 0
                if (this.onJump) this.onJump()
            } else if (this.jumpBufferTimer > 0) {
                this.jumpBufferTimer -= dt
            }

            // Gravity (with wall-slide reduction)
            if (!this.isOnGround) {
                const slide = (this.wallContact && this.velocity.y < 0) ? 0.5 : 1.0
                this.velocity.y -= this.gravity * slide * dt
            } else {
                this.velocity.y = Math.max(0, this.velocity.y)
            }
        }

        // Move & collide
        const delta = this._delta.copy(this.velocity).multiplyScalar(dt)
        this._moveAndCollide(delta, dt)

        // Camera follows
        this.camera.position.copy(this.position)
        this._applyCameraShake(dt)

        this._groundCheck()
    }

    _applyCameraShake(dt) {
        if (isCalm()) { this.shakeTimer = this.shakeIntensity = this.shakeAmount = 0; return }   // also a shake that has begun
        if (this.shakeTimer > 0) {
            const amount = this.shakeIntensity
            this.camera.position.x += (Math.random() - 0.5) * amount
            this.camera.position.y += (Math.random() - 0.5) * amount
            this.camera.position.z += (Math.random() - 0.5) * amount * 0.45
            this.shakeTimer = Math.max(0, this.shakeTimer - dt)
            if (this.shakeTimer <= 0) this.shakeIntensity = 0
        } else if (this.shakeAmount > 0) {
            this.camera.position.x += (Math.random() - 0.5) * this.shakeAmount
            this.camera.position.y += (Math.random() - 0.5) * this.shakeAmount
            this.camera.position.z += (Math.random() - 0.5) * this.shakeAmount * 0.4
            this.shakeAmount = Math.max(0, this.shakeAmount - this.shakeDecay * dt)
        }
    }

    _moveAndCollide(delta, dt = 1 / 60) {
        // Phase: a wall with a room behind it lets us through (src/phase.js); everything else stays solid
        if (this.isPhasing && this.phaseWalk.step(delta, dt)) return
        const nextPos = this._nextPos.copy(this.position).add(delta)

        if (this.role === 'hunter' && this.engine.ventZones?.length) {
            const testPt = this._tempVec.set(nextPos.x, 0.5, nextPos.z)
            for (const zone of this.engine.ventZones) {
                if (zone.containsPoint(testPt)) return
            }
        }

        const FOOT_LIFT = 0.1
        const collisionCandidates = this.engine.getCollisionEntriesNear(nextPos)
        const playerBox = this._tempBox.set(
            this._tempVec.set(nextPos.x - this.radius, nextPos.y - this.height + FOOT_LIFT, nextPos.z - this.radius),
            this._tempVec2.set(nextPos.x + this.radius, nextPos.y + 0.1, nextPos.z + this.radius)
        )

        let blocked = false
        for (const { box } of collisionCandidates) {
            if (box.max.y <= nextPos.y - this.height + 0.05) continue
            if (box.min.y >= nextPos.y + 0.05) continue
            if (playerBox.intersectsBox(box)) { blocked = true; break }
        }

        this.wallContact = false
        if (!blocked) {
            this.position.copy(nextPos)
        } else {
            // Wall-slide via axis-separated movement
            const tryAxis = (dx, dz) => {
                const test = this._testPos.copy(this.position)
                test.x += dx
                test.z += dz
                const tBox = this._tempBox2.set(
                    this._tempVec.set(test.x - this.radius, nextPos.y - this.height + FOOT_LIFT, test.z - this.radius),
                    this._tempVec2.set(test.x + this.radius, nextPos.y + 0.1, test.z + this.radius)
                )
                for (const { box } of this.engine.getCollisionEntriesNear(test)) {
                    if (box.max.y <= nextPos.y - this.height + 0.05) continue
                    if (box.min.y >= nextPos.y + 0.05) continue
                    if (tBox.intersectsBox(box)) return false
                }
                this.position.x = test.x
                this.position.z = test.z
                return true
            }
            const xOk = tryAxis(delta.x, 0)
            const zOk = tryAxis(0, delta.z)
            if (!xOk && !zOk) {
                this._unstick()
                this.wallContact = true
                // Kill the velocity component pushing into the wall so we don't keep accelerating
                this.velocity.x *= 0.1
                this.velocity.z *= 0.1
            } else {
                // Partial block — still touching a surface
                this.wallContact = !(xOk && zOk)
            }
            this.position.y = nextPos.y
        }

        this.position.x = Math.max(-50, Math.min(50, this.position.x))
        this.position.z = Math.max(-50, Math.min(50, this.position.z))
    }

    _groundCheck() {
        if (this.position.y < -5) {
            const map = this.engine.mapData
            const fallback = this.role === 'hunter'
                ? (map?.spawnHunter ?? new THREE.Vector3(0, 1.7, 0))
                : (map?.spawnPrey   ?? new THREE.Vector3(0, 1.7, 21))
            this.position.copy(fallback)
            this.position.y = 1.7
            this.velocity.set(0, 0, 0)
            this.isOnGround = true
            this.spawnSettleTimer = 0.3
            console.log('[Player] Fell out of map — teleported to spawn')
            return
        }

        if (this.velocity.y > 0.05) {
            this.isOnGround = false
            return
        }

        const rayOrigin = this._rayOrigin.copy(this.position)
        rayOrigin.y += 0.3
        this._groundRaycaster.set(rayOrigin, this._downVector)
        this._groundRaycaster.near = 0
        this._groundRaycaster.far = this.height + 0.6
        this._groundMeshes.length = 0
        for (const { mesh } of this.phaseWalk.gate ? [] : this.engine.getCollisionEntriesNear(this.position)) {   // in a wall: the plain floor, not the top of the door
            if (mesh) this._groundMeshes.push(mesh)
        }
        const hits = this._groundRaycaster.intersectObjects(this._groundMeshes, false)
        if (hits.length > 0) {
            const groundY = hits[0].point.y
            const desiredY = groundY + this.height
            if (this.position.y < desiredY) {
                this.position.y = desiredY
                this.velocity.y = 0
                this.isOnGround = true
            } else if (this.position.y - desiredY < 0.15) {
                this.position.y = desiredY
                this.velocity.y = 0
                this.isOnGround = true
            } else {
                this.isOnGround = false
            }
        } else {
            if (this.position.y <= this.height) {
                this.position.y = this.height
                this.velocity.y = 0
                this.isOnGround = true
            } else {
                this.isOnGround = false
            }
        }
    }

    getLookDirection() {
        return this.camera.getWorldDirection(this._lookDir)
    }

    // A body template for one other player (built once per role by peers.js, then cloned per player)
    buildBodyTemplate(role) {
        const savedMesh = this.peerMesh, savedHead = this.peerHead
        this.peerMesh = new THREE.Group()
        this.peerHead = null
        if (role === 'hunter') this._buildHumanoidPeer()
        else this._buildCatPeer()
        const out = { group: this.peerMesh, head: this.peerHead }
        this.peerMesh = savedMesh
        this.peerHead = savedHead
        return out
    }

    getPeerDistance() {
        return this.position.distanceTo(this.peerPosition)
    }

    serialize() {
        return {
            x: this.position.x, y: this.position.y, z: this.position.z,
            ry: this.euler.y, rx: this.euler.x,
            isPhasing: this.isPhasing,
            isHiding:  this.isHiding,
        }
    }

    isMoving() {
        return !this.isHiding && (this.keys.w || this.keys.a || this.keys.s || this.keys.d)
    }

    getStamina()        { return this.stamina }
    getPhaseCooldown()  { return this.phaseCooldown }
    getHP()             { return this.hp }
    getMaxHP()          { return this.maxHp }

    takeDamage(amount = 1) {
        this.hp = Math.max(0, this.hp - amount)
        this.triggerShake(0.12)
        return this.hp <= 0  // returns true if dead
    }

    heal(amount = 1) {
        this.hp = Math.min(this.maxHp, this.hp + amount)
    }
}
