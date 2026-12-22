// A player who is out (caught or escaped) watches a living prey. The camera is at that prey's eyes, moved by the
// poses the server sends (the same view the prey has). One line of text and one button: click, touch or gamepad.
import * as THREE from 'three'
import { showHideFrame } from './hideFrame.js'

const EYE_M = 1.7            // eye height above the floor (as the living player's camera)
const FOLLOW_PER_S = 12      // how fast the camera follows the 20 Hz poses (1/s, exponential)
const SNAP_M = 3             // a jump this far (a door, a locker, a new target) is not smoothed

const CSS = `
body.spectating #hud { display: none !important; }
body.spectating #mobile-controls { display: none !important; }   /* no role controls (touch) */
#spectate { position: fixed; left: 0; right: 0; bottom: 24px; display: flex; flex-direction: column; align-items: center; gap: 10px; z-index: 40; pointer-events: none; font-family: system-ui, sans-serif; }
#spectate[hidden] { display: none; }
#spectate-line { color: #e8e8e8; background: rgba(0,0,0,0.55); padding: 6px 14px; border-radius: 4px; font-size: 16px; letter-spacing: 0.04em; }
#spectate-next { pointer-events: auto; min-width: 180px; min-height: 48px; padding: 10px 18px; font-size: 16px; color: #fff; background: rgba(20,20,20,0.85); border: 1px solid #9aa; border-radius: 4px; cursor: pointer; touch-action: manipulation; }
#spectate-next:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
`

export class Spectate {
    constructor(net) {
        this.net = net
        this.active = false
        this.pos = new THREE.Vector3()
        this.quat = new THREE.Quaternion()
        this.hasPose = false
        this.padWasDown = false
        this.lineEl = null
        this.nextEl = null
        this.rootEl = null
        this.lastTarget = undefined
    }

    // build the overlay once (no CSS file needed: the style is added to the page)
    build() {
        if (this.rootEl) return
        const style = document.createElement('style')
        style.textContent = CSS
        document.head.appendChild(style)
        const root = document.createElement('div')
        root.id = 'spectate'
        root.hidden = true
        const line = document.createElement('div')
        line.id = 'spectate-line'
        line.setAttribute('role', 'status')
        const next = document.createElement('button')
        next.id = 'spectate-next'
        next.type = 'button'
        next.textContent = 'Next player'
        next.addEventListener('click', () => this.next())
        root.append(line, next)
        document.body.appendChild(root)
        this.rootEl = root
        this.lineEl = line
        this.nextEl = next
    }

    enter() {
        if (this.active) return
        this.active = true
        this.hasPose = false
        this.build()
        document.body.classList.add('spectating')
        this.rootEl.hidden = false
        if (!this.net.match.watching) this.next()
    }

    leave() {
        if (!this.active) return
        this.active = false
        this._frontLocker?.setFrontVisible(true)
        this._frontLocker = null
        showHideFrame(false)
        document.body.classList.remove('spectating')
        if (this.rootEl) this.rootEl.hidden = true
    }

    // the living prey, in roster order
    livingPrey() {
        const players = this.net.match.players
        const order = (this.net.match.roster || []).map((p) => p.id)
        const alive = [...players.values()].filter((p) => p.role === 'prey' && (p.status ?? 'alive') === 'alive').map((p) => p.id)
        return order.filter((id) => alive.includes(id)).concat(alive.filter((id) => !order.includes(id)))
    }

    // the next living prey after the one watched now (the first, when none is watched)
    next() {
        const ids = this.livingPrey()
        if (ids.length === 0) return
        const cur = this.net.match.watching
        const i = ids.indexOf(cur)
        const id = i < 0 ? ids[0] : ids[(i + 1) % ids.length]
        if (id !== cur) this.net.watch(id)
    }

    // the number shown to the player: the prey's place in the lobby, from 1
    numberOf(id) {
        const r = (this.net.match.roster || []).find((p) => p.id === id)
        return r && typeof r.slot === 'number' ? r.slot + 1 : null
    }

    // called every frame while spectating: the camera follows the watched prey's eyes, smoothed
    // lockerAt(key) gives the locker's floor position: a hidden prey is watched from its locker
    update(camera, dt, lockerAt = null) {
        if (!this.active) return
        const m = this.net.match
        if (m.watching !== this.lastTarget) { this.lastTarget = m.watching; this.hasPose = false }
        this.label()
        this.gamepad()
        const pose = m.watchPose
        const hid = m.watchYou && m.watchYou.hidden ? lockerAt && lockerAt(m.watchYou.hidden) : null
        // the watched prey's own view from inside: its locker front is not drawn and the frame is shown (as on its screen)
        const inLocker = hid && hid.locker ? hid.locker : null
        if (inLocker !== this._frontLocker) { this._frontLocker?.setFrontVisible(true); inLocker?.setFrontVisible(false); this._frontLocker = inLocker; showHideFrame(!!inLocker) }
        if (!m.watching || (!pose && !hid)) return
        // a hidden prey looks along its locker's yaw (as on its own screen), not along the pose
        const at = hid ? { x: hid.x, z: hid.z, lift: 0, rx: 0, ry: hid.ry } : pose
        const target = new THREE.Vector3(at.x, EYE_M + (at.lift || 0) / 100, at.z)
        const euler = new THREE.Euler(THREE.MathUtils.degToRad(at.rx || 0), at.ry || 0, 0, 'YXZ')
        const q = new THREE.Quaternion().setFromEuler(euler)
        if (!this.hasPose || this.pos.distanceTo(target) > SNAP_M) {
            this.pos.copy(target)
            this.quat.copy(q)
            this.hasPose = true
        } else {
            const k = 1 - Math.exp(-FOLLOW_PER_S * Math.max(0, dt))
            this.pos.lerp(target, k)
            this.quat.slerp(q, k)
        }
        camera.position.copy(this.pos)
        camera.quaternion.copy(this.quat)
    }

    label() {
        if (!this.lineEl) return
        const id = this.net.match.watching
        if (!id) { this.lineEl.textContent = 'No living player to watch'; this.nextEl.hidden = true; return }
        const n = this.numberOf(id)
        this.lineEl.textContent = n ? `Watching player ${n}` : 'Watching a player'
        this.nextEl.hidden = this.livingPrey().length < 2   // one living prey: nothing to switch to, so no button
    }

    // gamepad: A (button 0) or RB (button 5) moves to the next player, on the press
    gamepad() {
        const pads = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : []
        let down = false
        for (const pad of pads) {
            if (!pad) continue
            if ((pad.buttons[0] && pad.buttons[0].pressed) || (pad.buttons[5] && pad.buttons[5].pressed)) down = true
        }
        if (down && !this.padWasDown) this.next()
        this.padWasDown = down
    }
}
