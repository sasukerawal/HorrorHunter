// src/minimap.js: the building plan with your own position. It never shows other players.
// Light: the plan is drawn once and again only when something on it changes; the arrow is a moved DOM element.
const PAD = 6            // px around the plan
const STEP_MS = 100      // the arrow moves at most 10 times a second, CSS smooths it

import { floorKind, floorLoudness } from './floors.js'

export class Minimap {
    // parent: the element it is appended to
    constructor(parent) {
        this.el = document.createElement('div')
        this.el.id = 'minimap'
        this.el.setAttribute('role', 'img')
        this.el.setAttribute('aria-label', 'Map of the building with your position')
        this.canvas = document.createElement('canvas')
        this.me = document.createElement('div')
        this.me.className = 'mm-me'
        this.name = document.createElement('div')
        this.name.className = 'mm-room'
        const plan = this.plan = document.createElement('div')
        plan.className = 'mm-plan'
        plan.append(this.canvas, this.me)
        this.el.append(plan, this.name)
        parent.append(this.el)
        this.map = null
        this.key = ''
        this.at = 0
        this._onKey = (e) => {
            if (e.code !== 'KeyM' || e.repeat || /INPUT|SELECT|TEXTAREA/.test(e.target?.tagName ?? '')) return
            this.el.classList.toggle('mm-off')
        }
        document.addEventListener('keydown', this._onKey)
    }

    setMap(json) {
        this.map = json
        this.key = ''
        const r = json.rooms
        this.x0 = Math.min(...r.map((q) => q.x - q.w / 2)); this.x1 = Math.max(...r.map((q) => q.x + q.w / 2))
        this.z0 = Math.min(...r.map((q) => q.z - q.d / 2)); this.z1 = Math.max(...r.map((q) => q.z + q.d / 2))
        this.plan.style.aspectRatio = `${this.x1 - this.x0} / ${this.z1 - this.z0}`
    }

    // s: { x, z, ry, room, monitors: [{ x, z, calmed }], exitRoom, exitOpen }
    update(s, now = performance.now()) {
        if (!this.map || now - this.at < STEP_MS || this.el.classList.contains('mm-off')) return
        this.at = now
        const w = this.plan.clientWidth, h = this.plan.clientHeight
        if (!w || !h) return
        const k = Math.min((w - 2 * PAD) / (this.x1 - this.x0), (h - 2 * PAD) / (this.z1 - this.z0))
        const ox = (w - k * (this.x1 - this.x0)) / 2, oy = (h - k * (this.z1 - this.z0)) / 2
        const px = (x) => ox + (x - this.x0) * k, py = (z) => oy + (z - this.z0) * k
        const key = [w, h, s.room, s.exitRoom, s.exitOpen, s.monitors.map((m) => (m.calmed ? 1 : 0)).join('')].join('|')
        if (key !== this.key) { this.key = key; this._draw(s, w, h, k, px, py) }
        // turn the short way round
        const deg = -s.ry * 180 / Math.PI
        this.deg = this.deg === undefined ? deg : this.deg + ((deg - this.deg) % 360 + 540) % 360 - 180
        this.me.style.transform = `translate(${px(s.x).toFixed(1)}px, ${py(s.z).toFixed(1)}px) rotate(${this.deg.toFixed(0)}deg)`
    }

    _draw(s, w, h, k, px, py) {
        const dpr = Math.min(2, window.devicePixelRatio || 1)
        this.canvas.width = Math.round(w * dpr); this.canvas.height = Math.round(h * dpr)
        const c = this.canvas.getContext('2d')
        c.scale(dpr, dpr)
        for (const r of this.map.rooms) {
            const here = r.id === s.room, exit = r.id === s.exitRoom
            const a = [px(r.x - r.w / 2), py(r.z - r.d / 2), r.w * k, r.d * k]
            c.fillStyle = exit ? (s.exitOpen ? '#1f7a3f' : '#7a5316') : here ? '#5d6b73' : '#262d31'
            c.fillRect(...a)
            c.strokeStyle = here ? '#d5e0e5' : '#75838a'
            c.lineWidth = 1
            c.strokeRect(...a)
        }
        // doors: gaps in the walls. axis 'z' = the wall runs along z
        c.fillStyle = '#aebac0'
        for (const d of this.map.doors) {
            const l = Math.max(3, d.width * k)
            if (d.axis === 'z') c.fillRect(px(d.x) - 1, py(d.z) - l / 2, 2, l)
            else c.fillRect(px(d.x) - l / 2, py(d.z) - 1, l, 2)
        }
        for (const m of s.monitors) {   // a square: still to calm; a ring: calmed (not by colour alone)
            c.beginPath()
            if (m.calmed) { c.arc(px(m.x), py(m.z), 3, 0, 7); c.strokeStyle = '#5dff9b'; c.lineWidth = 1.5; c.stroke() }
            else { c.fillStyle = '#ff5a4d'; c.fillRect(px(m.x) - 3, py(m.z) - 3, 6, 6) }
        }
        const here = this.map.rooms.find((r) => r.id === s.room)
        const loud = here ? floorLoudness(floorKind(this.map.id, here.id)) : 'normal'
        this.name.textContent = here ? here.name : ''
        this.name.dataset.floor = loud === 'normal' ? '' : loud === 'loud' ? 'LOUD FLOOR' : 'QUIET FLOOR'
        this.name.classList.toggle('mm-loud', loud === 'loud')
    }

    dispose() { document.removeEventListener('keydown', this._onKey); this.el.remove() }
}
