// src/heartSound.js — the heart as sound and screen edge. Quiet by design:
//  - silent below 35% fear; then slowly louder; never louder than 6 dB under the hunter's steps at 6 m
//    (own footsteps are 0.08-0.12; the heart is capped at 0.035, about a third of the quietest step)
//  - plays at the same level for 8 s, then fades out over 2 s; comes back only when fear has risen 10 points
//  - the screen edge: soft, at most 15% strength, never with reduced motion, no shaking
//  - setting 'full' | 'quiet' | 'off' in localStorage ('off': no sound, no edge; the HUD display stays)

export const PREF_KEY = 'heartbeat'
export const PREFS = ['full', 'quiet', 'off']
export const SOUND_FROM = 0.35     // fear below this: silent
export const MAX_VOL = 0.035       // the loudest heartbeat; footsteps are 0.08-0.12 (6 dB = half amplitude)
export const PLAY_S = 8            // plays at the same level this long
export const FADE_S = 2            // then fades out this long
export const REARM_RISE = 0.10     // comes back only when fear has risen this much since it stopped
export const EDGE_MAX = 0.15       // the screen edge never goes above 15%

export function getHeartPref(storage = globalThis.localStorage) {
    try { const v = storage?.getItem(PREF_KEY); return PREFS.includes(v) ? v : 'full' } catch { return 'full' }
}
export function setHeartPref(v, storage = globalThis.localStorage) {
    if (!PREFS.includes(v)) return false
    try { storage?.setItem(PREF_KEY, v); return true } catch { return false }
}

let live = null   // the heart of the running match; the setting changes it at once
if (typeof window !== 'undefined') window.addEventListener('heart-pref', e => live?.setPref(e.detail))

export class HeartSound {
    /**
     * @param {object} o
     * @param {{playHeartbeat(level:number, volume?:number):void}|null} o.audio
     * @param {string} [o.pref]         'full' | 'quiet' | 'off' (default: from localStorage)
     * @param {boolean} [o.reducedMotion]
     */
    constructor({ audio = null, pref = getHeartPref(), reducedMotion = false } = {}) {
        this.audio = audio
        this.pref = PREFS.includes(pref) ? pref : 'full'
        live = this
        this.reducedMotion = reducedMotion
        this._playedS = 0          // seconds of the current burst
        this._stoppedFear = null   // fear when the sound stopped; null while playing
        this._fade = 1             // 1 playing, falls to 0 over FADE_S after PLAY_S
        this._fadeLeftS = 0
        this.edge = 0              // 0..EDGE_MAX, read by the view
        this.beatsPlayed = 0
    }

    /** level 0..1 of the heart for this fear: 0 below SOUND_FROM, then slowly up to 1 */
    static level(fear) {
        return Math.max(0, Math.min(1, (fear - SOUND_FROM) / (1 - SOUND_FROM)))
    }

    /**
     * Call once per frame.
     * @param {number} dt
     * @param {number} fear      0..1
     * @param {boolean} beatFired  a server beat happened this frame
     */
    update(dt, fear, beatFired) {
        const off = this.pref === 'off'
        const gain = this.pref === 'quiet' ? 0.5 : 1
        const level = HeartSound.level(fear)
        const audible = !off && fear >= SOUND_FROM

        // re-arm: fear rose 10 points since the sound stopped
        if (this._stoppedFear !== null && fear >= this._stoppedFear + REARM_RISE && this._fade === 0) {
            this._stoppedFear = null; this._playedS = 0; this._fade = 1
        }
        if (this._stoppedFear === null && audible) {
            this._playedS += dt
            if (this._playedS >= PLAY_S) {
                this._fadeLeftS = FADE_S
                this._stoppedFear = fear
            }
        }
        // fade out over FADE_S after PLAY_S
        if (this._stoppedFear !== null) {
            this._fadeLeftS = Math.max(0, this._fadeLeftS - dt)
            this._fade = this._fadeLeftS / FADE_S
        } else {
            this._fade = 1
        }

        if (beatFired && audible && this._fade > 0 && this.audio) {
            const vol = MAX_VOL * level * gain * this._fade
            if (vol > 0) { this.audio.playHeartbeat(fear, vol); this.beatsPlayed++ }
        }

        // screen edge: soft, only with motion allowed and not off
        const edgeTarget = off || this.reducedMotion || !audible ? 0 : Math.min(EDGE_MAX, EDGE_MAX * level * gain)
        this.edge = edgeTarget * this._fade
        return this.edge
    }

    /** The setting, changed during a match (lobby or info overlay). */
    setPref(v) { if (PREFS.includes(v)) this.pref = v }

    /** Browser only: a soft edge element over the screen (no shake, no centre). */
    mount(doc) {
        if (!doc) return null
        this._el?.remove()
        const el = doc.createElement('div')
        el.id = 'heart-edge'
        el.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:3;opacity:0;' +
            'background:radial-gradient(ellipse at center, transparent 62%, rgba(120,0,0,1) 100%)'
        doc.body.appendChild(el)
        this._el = el
        return el
    }

    /** Browser only: show the edge at the current strength. */
    draw() {
        if (this._el) this._el.style.opacity = this.edge.toFixed(3)
    }
}
