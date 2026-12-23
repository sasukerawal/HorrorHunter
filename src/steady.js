// src/steady.js — "Steady your heart": an optional bonus. A small ring at the heart display, shown only when
// fear is 50% or more (gone below 40%). It closes on each server beat. Press R (PC), tap the heart (phone) or
// Y (controller) on a beat. A hit is a soft green. A miss does nothing: no penalty, no sound, nothing the hunter
// hears. Three good presses in a row give the full effect for 3 s, then the ring rests at least 15 s.
// Ignoring it completely is fine.

export const SHOW_AT = 0.5        // the ring appears at this fear
export const HIDE_AT = 0.4        // and is gone below this one
export const STREAK_FULL = 3      // good presses in a row for the full effect
export const FULL_MS = 3000       // the full effect lasts this long
export const REST_MS = 15000      // then the ring rests at least this long
const HIT_MS = 400
const TICK_MS = 300
const FADE_MS = 600
const HINT_MS = 5000
const HINT_KEY = 'heartHintSeen'
const CSS = `
#steady-ring{position:fixed;width:44px;height:44px;margin:-22px 0 0 -22px;pointer-events:auto;cursor:pointer;
  touch-action:manipulation;z-index:61;display:none;opacity:0;transition:opacity .6s ease}
#steady-ring.on{display:block}
#steady-ring.show{opacity:.85}
#steady-ring.full{opacity:1}
#steady-ring svg{width:100%;height:100%;overflow:visible}
#steady-ring .track{fill:none;stroke:rgba(200,200,200,.22);stroke-width:2}
#steady-ring .arc{fill:none;stroke:#cfcfcf;stroke-width:3;stroke-linecap:round;transform:rotate(-90deg);transform-origin:22px 22px}
#steady-ring.hit .arc{stroke:#5fcf86}
#steady-ring.tick .arc{stroke:#bdbdbd}
#steady-ring.full .arc{stroke-width:4}
#steady-hint{position:fixed;left:50%;bottom:18%;transform:translateX(-50%);z-index:41;pointer-events:none;
  font:14px/1.3 sans-serif;color:#e8e8e8;background:rgba(0,0,0,.55);padding:6px 10px;border-radius:4px;display:none}
/* touch: between the joystick and the buttons; upright it stays above them */
body.touch-ui #steady-hint{width:max-content;max-width:250px;box-sizing:border-box}
@media (orientation:portrait){body.touch-ui #steady-hint{bottom:36%}}
`

export class SteadyRing {
    /**
     * @param {object} o
     * @param {{beatPhase():number|null, beatNo:number|null, getFear():number}} o.fear  the prey's FearSystem
     * @param {(type:string, data:object)=>void} o.send   net send (steady)
     * @param {boolean} [o.reducedMotion]                   no pulse, colour only
     * @param {object} [o.storage]                          localStorage (for the one-time hint)
     */
    constructor({ fear, send, reducedMotion = false, storage = null, clock = () => performance.now() }) {
        this.fear = fear
        this.send = send
        this.reducedMotion = reducedMotion
        this.storage = storage
        this._clock = clock        // ms, to measure the trip of a press
        this._pressedAt = null
        this._pingMs = 0
        this.phase = null
        this._lastPhase = null
        this.beatFired = false     // a server beat happened in the last update (the sound follows it)
        this.shown = false         // the ring is on (fear rule with hysteresis, and not resting)
        this.opacity = 0          // 0..1, fades in and out
        this.streak = 0            // good presses in a row
        this._fullLeft = 0         // ms of full effect left
        this._restLeft = 0         // ms of rest left
        this._hitLeft = 0          // ms of the hit colour left
        this._tickLeft = 0         // ms of the neutral tick left (a good press, streak not yet 3)
        this._hintLeft = 0
        this._hintShown = false
        this.lastResult = null
        this.presses = 0
    }

    /** Call each frame (for the prey). Returns what the view draws. */
    update(dt) {
        const ms = dt * 1000
        this.phase = this.fear.beatPhase()
        this.beatFired = false
        if (this.phase !== null) {
            if (this._lastPhase !== null && this._lastPhase > 0.5 && this.phase < 0.5) this.beatFired = true
            this._lastPhase = this.phase
        }
        const fear = this.fear.getFear()
        if (this._restLeft > 0) this._restLeft = Math.max(0, this._restLeft - ms)
        else if (!this.shown && fear >= SHOW_AT) {
            this.shown = true
            this._maybeHint()
        } else if (this.shown && fear < HIDE_AT) {
            this.shown = false
        }
        if (this._fullLeft > 0) this._fullLeft = Math.max(0, this._fullLeft - ms)
        if (this._hitLeft > 0) this._hitLeft = Math.max(0, this._hitLeft - ms)
        if (this._tickLeft > 0) this._tickLeft = Math.max(0, this._tickLeft - ms)
        if (this._hintLeft > 0) this._hintLeft = Math.max(0, this._hintLeft - ms)
        // a rest or a hidden ring fades out; a shown ring fades in
        const target = this.shown && this._restLeft === 0 && this.phase !== null ? 1 : 0
        const step = ms / FADE_MS
        this.opacity = target > this.opacity ? Math.min(target, this.opacity + step) : Math.max(target, this.opacity - step)
        return this.view()
    }

    /** Press: steady on the beat nearest now. Optional for the player; the server decides. */
    press() {
        if (this.phase === null || this.fear.beatNo === null) return false
        const no = this.fear.currentBeatNo()
        const beat = this.phase > 0.5 ? no + 1 : no
        this.presses++
        this._pressedAt = this._clock()
        this.send('steady', { beat, pingMs: this._pingMs })
        return true
    }

    /** The server's answer: { ok, beat, lowered, reason }. A miss has no effect on the player at all. */
    result(d) {
        if (!d) return
        this.lastResult = d
        // press to answer is one trip there and back: the server allows for it at the next press
        if (this._pressedAt !== null) this._pingMs = Math.min(1000, Math.round(this._clock() - this._pressedAt))
        this._pressedAt = null
        if (d.ok) {
            this.streak++
            // 'streak': a good press, the third in a row not reached yet: a neutral tick, not a reward or a failure
            if (d.reason === 'streak') this._tickLeft = TICK_MS
            else this._hitLeft = HIT_MS
            if (this.streak >= STREAK_FULL) {
                this._fullLeft = FULL_MS
                this._restLeft = REST_MS
                this.streak = 0
                this.shown = false
            }
        } else {
            this.streak = 0
        }
    }

    _maybeHint() {
        if (this._hintShown || !this.storage) return
        try { if (this.storage.getItem(HINT_KEY)) return; this.storage.setItem(HINT_KEY, '1') } catch { return }
        this._hintShown = true
        this._hintLeft = HINT_MS
    }

    /** What to draw. */
    view() {
        const full = this._fullLeft > 0
        return {
            visible: this.phase !== null && this.opacity > 0.01,
            opacity: this.opacity,
            arc: this.phase ?? 0,
            hit: this._hitLeft > 0,
            tick: this._tickLeft > 0,
            full,
            hint: this._hintLeft > 0
        }
    }

    /** Browser only: create the ring and the hint, and wire R and the tap. */
    mount(doc, heartEl, { onKey = true } = {}) {
        if (!doc || !heartEl) return null
        this.unmount()
        const style = doc.createElement('style')
        style.textContent = CSS
        doc.head.appendChild(style)
        const el = doc.createElement('div')
        el.id = 'steady-ring'
        el.setAttribute('role', 'button')
        el.setAttribute('aria-label', 'Steady your heart (optional, R)')
        el.innerHTML = '<svg viewBox="0 0 44 44"><circle class="track" cx="22" cy="22" r="18"/>' +
            '<circle class="arc" cx="22" cy="22" r="18" pathLength="1" stroke-dasharray="1 1" stroke-dashoffset="1"/></svg>'
        doc.body.appendChild(el)
        el.addEventListener('pointerdown', (e) => { e.preventDefault(); this.press() })
        const hint = doc.createElement('div')
        hint.id = 'steady-hint'
        hint.textContent = 'Press R on a beat to steady your heart. It is optional.'
        doc.body.appendChild(hint)
        this._el = el; this._hint = hint; this._arc = el.querySelector('.arc'); this._heartEl = heartEl; this._doc = doc
        this._rect = null
        this._onResize = () => { this._rect = null }
        window.addEventListener('resize', this._onResize)
        this._keyHandler = (e) => { if (onKey && e.code === 'KeyR' && !e.repeat) this.press() }
        doc.addEventListener('keydown', this._keyHandler)
        return el
    }

    unmount() {
        if (this._onResize) window.removeEventListener('resize', this._onResize)
        this._onResize = null
        this._rect = null
        if (this._keyHandler) this._doc?.removeEventListener('keydown', this._keyHandler)
        this._el?.remove(); this._hint?.remove()
        this._el = null; this._hint = null; this._keyHandler = null
    }

    /** Browser only: draw the view and place the ring on the heart. */
    draw() {
        if (!this._el) return
        const v = this.view()
        // the heart's place on screen, read once and again only after a resize: a rect read every frame forces layout
        if (!this._rect) this._rect = this._heartEl.getBoundingClientRect()
        const r = this._rect
        this._el.style.left = (r.left + r.width / 2) + 'px'
        this._el.style.top = (r.top + r.height / 2) + 'px'
        this._el.style.opacity = String(v.opacity)
        this._el.classList.toggle('on', v.visible)
        this._el.classList.toggle('hit', v.hit)
        this._el.classList.toggle('tick', v.tick)
        this._el.classList.toggle('full', v.full)
        this._arc.setAttribute('stroke-dashoffset', String(1 - v.arc))
        if (v.hint) {
            const how = this._doc.body?.classList.contains('touch-ui') ? 'Tap the heart' : this._doc.body?.classList.contains('pad-on') ? 'Press Y' : 'Press R'
            this._hint.textContent = `${how} on a beat to steady your heart. It is optional.`
        }
        this._hint.style.display = v.hint ? 'block' : 'none'
    }
}
