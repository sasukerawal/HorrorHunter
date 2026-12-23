// src/features.js — the features that answer fear: a decoy throw (G, RB, touch), holding breath in a locker
// (Space or A, or the jump button on touch), and the building's blackout. The server decides everything;
// this file sends the keys, plays the sounds and shows the state. No hunter UI lives here.
import * as THREE from 'three'

const DECOY_RANGE_M = 10        // shown only; the server clamps the landing with the same number
const FLIGHT_S = 0.45           // the thrown object's arc on screen
const GASP_SOUND = 'gasp'
const DECOY_SOUND = 'clang'

const CSS = `
#breath-ring { position: fixed; left: 50%; top: 58%; width: 56px; height: 56px; margin: -28px 0 0 -28px; pointer-events: none; display: none; }
#breath-ring.on { display: block; }
#breath-ring circle { fill: none; stroke-width: 4; }
#breath-ring .track { stroke: rgba(255,255,255,0.18); }
#breath-ring .left { stroke: #d8d2c4; transform: rotate(-90deg); transform-origin: 50% 50%; }
`

// the blackout ramp: fades out over fadeOutMs, dark, fades back over fadeInMs (total darkMs)
const rampAt = (d, now) => {
    const t = now - d.start
    return t < d.fadeOutMs ? t / d.fadeOutMs
        : t < d.darkMs - d.fadeInMs ? 1
        : Math.max(0, 1 - (t - (d.darkMs - d.fadeInMs)) / d.fadeInMs)
}

export class Features {
    constructor(net, { audio = null, engine = null, hud = null } = {}) {
        this.net = net
        this.hud = hud           // the count on the decoy button, and BREATH on the jump button in a locker
        this.shownDecoys = null
        this.shownHidden = null
        this.audio = audio
        this.engine = engine
        this.hold = null          // { startAt, ms } while our breath is held
        this.holdSent = false     // a breathHold we sent and have not released
        this.flights = []         // decoy arcs on screen
        this.dims = []            // blackouts on their way: { room, start, darkMs, fadeOutMs, fadeInMs }
        this.padDown = { a: false, rb: false }
        this.ring = null
        this.touchBtn = null
        this._onKey = this._onKey.bind(this)
        this._onKeyUp = this._onKeyUp.bind(this)
        this._unsub = []
    }

    // Called once from main.js. Adds the ring and the touch button, and listens to the server events.
    bind() {
        if (typeof document !== 'undefined') {
            const style = document.createElement('style')
            style.textContent = CSS
            document.head.appendChild(style)
            this.ring = document.createElement('div')
            this.ring.id = 'breath-ring'
            this.ring.innerHTML = '<svg viewBox="0 0 56 56" width="56" height="56"><circle class="track" cx="28" cy="28" r="22"/><circle class="left" cx="28" cy="28" r="22" stroke-dasharray="138.2" stroke-dashoffset="0"/></svg>'
            document.body.appendChild(this.ring)
            // the decoy button is in the layout's action grid (#touch-decoy; shown for prey on touch by the HUD)
            const b = document.getElementById('touch-decoy')
            if (b) {
                b.addEventListener('pointerdown', (e) => { e.preventDefault(); this.throwDecoy() })
                this.touchBtn = b
            }
            // the jump button doubles as breath while hidden in a locker
            const jump = document.getElementById('m-jump')
            if (jump) {
                jump.addEventListener('pointerdown', () => { if (this._hidden()) this._holdOn() })
                jump.addEventListener('pointerup', () => { if (this.holdSent) this._holdOff() })
                jump.addEventListener('pointercancel', () => { if (this.holdSent) this._holdOff() })
            }
        }
        if (typeof window !== 'undefined') {
            window.addEventListener('keydown', this._onKey)
            window.addEventListener('keyup', this._onKeyUp)
        }
        if (typeof window !== 'undefined') window.__features = this   // for the browser test
        const on = (type, fn) => this._unsub.push(this.net.on(type, fn))
        on('decoy', (d) => this._decoy(d))
        on('breath', (d) => { this.hold = { startAt: performance.now(), ms: d.ms } })
        on('breathEnd', () => { this.hold = null; this.holdSent = false })
        on('gasp', (d) => this.audio?.playAt(GASP_SOUND, d.x, d.z))
        on('blackout', (d) => this.dims.push({ room: d.room, start: performance.now(), darkMs: d.darkMs, fadeOutMs: d.fadeOutMs, fadeInMs: d.fadeInMs }))
        on('matchEnded', () => this.reset())
    }

    reset() {
        this.hold = null
        this.holdSent = false
        this.dims.forEach((d) => this.engine?.setRoomDim?.(d.room, 0))
        this.dims = []
        if (this.ring) this.ring.classList.remove('on')
    }

    // The mirror of the server's rule: a throw aims at the floor ten metres ahead; the server clamps it anyway.
    throwDecoy() {
        const m = this.net.match
        const me = m.you
        if (!me || me.role !== 'prey' || me.status !== 'alive' || me.hidden) return
        if (!m.mine || m.mine.decoys <= 0) return
        const cam = this.engine?.camera
        if (!cam) return
        const dir = new THREE.Vector3()
        cam.getWorldDirection(dir)
        const fx = dir.x, fz = dir.z, len = Math.hypot(fx, fz) || 1
        const tx = cam.position.x + (fx / len) * DECOY_RANGE_M
        const tz = cam.position.z + (fz / len) * DECOY_RANGE_M
        this.net.decoy(tx, tz)
        this._arc(cam.position.clone(), new THREE.Vector3(tx, 0.08, tz))
    }

    // Per frame, from the prey's loop: the ring, the arcs, the blackouts and the gamepad.
    update(dt) {
        const m = this.net.match
        const me = m.you
        const hidden = this._hidden()
        const decoys = m.mine ? m.mine.decoys : null
        if (this.hud && decoys !== this.shownDecoys && decoys !== null) { this.shownDecoys = decoys; this.hud.setDecoysLeft(decoys) }
        if (this.hud && hidden !== this.shownHidden) { this.shownHidden = hidden; this.hud.setLockerBreath(hidden) }
        if (this.ring) {
            const on = !!(this.hold && hidden)
            this.ring.classList.toggle('on', on)
            if (on) {
                const left = Math.max(0, Math.min(1, 1 - (performance.now() - this.hold.startAt) / this.hold.ms))
                this.ring.querySelector('.left').setAttribute('stroke-dashoffset', String(138.2 * (1 - left)))
            }
        }
        if (!hidden && this.holdSent) this._holdOff()   // out of the locker: the hold is over
        this._pad(hidden)
        this._stepFlights(dt)
        this._stepDims()
    }

    // ─── input ──────────────────────────────────────────────

    _onKey(e) {
        if (e.repeat) return
        if (e.code === 'KeyG') { this.throwDecoy(); return }
        if (e.code === 'Space' && this._hidden()) { e.preventDefault(); this._holdOn() }
    }

    _onKeyUp(e) {
        if (e.code === 'Space' && this.holdSent) this._holdOff()
    }

    _pad(hidden) {
        const pads = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : []
        let a = false, rb = false
        for (const pad of pads) {
            if (!pad) continue
            if (pad.buttons[0] && pad.buttons[0].pressed) a = true
            if (pad.buttons[5] && pad.buttons[5].pressed) rb = true
        }
        if (rb && !this.padDown.rb) this.throwDecoy()
        if (a && !this.padDown.a && hidden) this._holdOn()
        if (!a && this.padDown.a && this.holdSent) this._holdOff()
        this.padDown = { a, rb }
    }

    _hidden() {
        const me = this.net.match.you
        return !!(me && me.role === 'prey' && me.status === 'alive' && me.hidden)
    }

    _holdOn() {
        if (this.holdSent) return
        this.holdSent = true
        this.net.breathHold()
    }

    _holdOff() {
        this.holdSent = false
        this.net.breathRelease()
    }

    // ─── what the server says ───────────────────────────────

    _decoy(d) {
        this.audio?.playAt(DECOY_SOUND, d.x, d.z, { vol: 0.9 })   // the sound where it lands: no thrower is named
    }

    _arc(from, to) {
        if (!this.engine?.scene) return
        const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 6), new THREE.MeshBasicMaterial({ color: 0x9a8f7a }))
        this.engine.scene.add(mesh)
        this.flights.push({ mesh, from, to, t: 0 })
    }

    _stepFlights(dt) {
        for (const f of this.flights) {
            f.t += dt
            const s = Math.min(1, f.t / FLIGHT_S)
            f.mesh.position.set(
                f.from.x + (f.to.x - f.from.x) * s,
                f.from.y + (f.to.y - f.from.y) * s + 1.2 * s * (1 - s),   // one simple arc, no physics
                f.from.z + (f.to.z - f.from.z) * s)
            if (s >= 1) { f.mesh.removeFromParent(); f.mesh.geometry.dispose(); f.mesh.material.dispose(); f.done = true }
        }
        this.flights = this.flights.filter((f) => !f.done)
    }

    // A blackout: fades out over fadeOutMs, stays dark, fades back over fadeInMs; the lamps' dim value is 0..1.
    _stepDims() {
        const now = performance.now()
        for (const d of this.dims) {
            const v = rampAt(d, now)
            this.engine?.setRoomDim?.(d.room, v)
            d.done = now - d.start >= d.darkMs
            if (d.done) this.engine?.setRoomDim?.(d.room, 0)
        }
        this.dims = this.dims.filter((d) => !d.done)
    }

    // the dim of a room now (0..1), for the test and the HUD: 0 when no blackout runs there
    dimAt(room) {
        const d = this.dims.find((x) => x.room === room)
        return d ? rampAt(d, performance.now()) : 0
    }
}
