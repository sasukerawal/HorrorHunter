// src/fear.js — the prey's fear, read from the server's heart. The server works out the prey's bpm
// (server/heart.cjs) and sends it in `heart` events; this file only smooths it and turns it into fear.
// Method names are kept from the old camera version so sound, effects and HUD keep working.

// Copies of server RULES.heart numbers. tests/fear.test.mjs checks they still match server/match.cjs.
export const HEART = { restBpm: 65, fearBase: 65, fearSpan: 95 }

export const PREY_FEAR_SPEED_BOOST = 0.15
const CONF_GATE = 0.35          // kept for callers that import it; not used by the heart reader
const SMOOTH_HALF_S = 0.6       // the shown bpm moves half way to a new target in this time
const HEART_STALE_MS = 4000     // after this long without a heart message, the rest bpm is used

const clamp01 = (v) => Math.max(0, Math.min(1, v))

export class FearSystem {
    constructor() {
        this.targetBPM = HEART.restBpm   // the server's bpm (or the rest bpm before any message)
        this.currentBPM = HEART.restBpm  // smoothed; what is shown and used for fear
        this.currentFear = 0
        this.beatAt = null               // server ms of the last beat
        this.beatMs = null               // interval between beats, ms
        this.beatNo = null               // number of the last beat
        this._offset = null              // server clock minus local clock, ms (from the event's `at`)
        this._localMs = 0                // local clock advanced by update(), ms
        this._heardAtMs = -Infinity      // local ms of the last heart message
        this._mineAtMs = -Infinity       // local ms of the last `mine` (rest) message
    }

    /**
     * Server `heart` event for the prey: { bpm, beatAt, beatMs, beatNo, at }.
     * `at` is the server clock when it was sent; it sets the clock offset used for the beat ring.
     */
    setHeart(d) {
        if (!d || !Number.isFinite(d.bpm)) return
        this.targetBPM = Math.max(HEART.restBpm - 5, Math.min(180, d.bpm))
        if (Number.isFinite(d.beatAt)) this.beatAt = d.beatAt
        if (Number.isFinite(d.beatMs) && d.beatMs > 0) this.beatMs = d.beatMs
        if (Number.isFinite(d.beatNo)) this.beatNo = d.beatNo
        if (Number.isFinite(d.at)) this._offset = d.at - this._localMs
        this._heardAtMs = this._localMs
    }

    /** Rest-state `mine` event: the prey's own bpm, used only while no heart message has come for a while. */
    setMine(d) {
        if (!d || !Number.isFinite(d.bpm)) return
        this._mineAtMs = this._localMs
        if (this._localMs - this._heardAtMs > HEART_STALE_MS) this.targetBPM = d.bpm
    }

    /**
     * Advance the smoothing by dt seconds and return the fear (0..1).
     * Extra arguments are accepted and ignored so older callers still work.
     */
    update(dt) {
        this._localMs += dt * 1000
        if (this._localMs - this._heardAtMs > HEART_STALE_MS && this._localMs - this._mineAtMs > HEART_STALE_MS) {
            this.targetBPM = HEART.restBpm
        }
        const keep = Math.pow(0.5, dt / SMOOTH_HALF_S)
        this.currentBPM = this.targetBPM + (this.currentBPM - this.targetBPM) * keep
        this.currentFear = clamp01((this.currentBPM - HEART.fearBase) / HEART.fearSpan)
        return this.currentFear
    }

    /** 0..1 progress through the current beat, on the server clock. Null before the first heart message. */
    beatPhase() {
        if (this.beatAt === null || !this.beatMs || this._offset === null) return null
        const serverNow = this._localMs + this._offset
        const p = ((serverNow - this.beatAt) / this.beatMs) % 1
        return p < 0 ? p + 1 : p
    }

    /** The number of the current beat, counted on from the last heart message (they come only every 2 s). Null before it. */
    currentBeatNo() {
        if (this.beatNo === null || this.beatAt === null || !this.beatMs || this._offset === null) return this.beatNo
        return this.beatNo + Math.max(0, Math.floor((this._localMs + this._offset - this.beatAt) / this.beatMs))
    }

    /** Server ms of the next beat (beatAt + beatMs), or null. */
    nextBeatAt() {
        return this.beatAt === null || !this.beatMs ? null : this.beatAt + this.beatMs
    }

    // The old camera inputs: no effect now (kept so main.js and tests do not break).
    setHunterDistance() {}
    setBeingSeen() {}
    setVoiceFear() {}
    setRestingBPM() {}

    getGameplayModifiers() {
        return {
            flashlightFlicker: this.currentFear > 0.6,
            preySpeed: 1 + this.currentFear * PREY_FEAR_SPEED_BOOST,
            netAccuracy: 1 - this.currentFear * 0.4,
            dashEnabled: this.currentFear <= 0.8,
            footstepVolume: 0.2 + this.currentFear * 0.8
        }
    }

    /** The bpm shown and used for the heartbeat (smoothed server value). */
    getBPM() { return Math.round(this.currentBPM) }
    /** Same as getBPM now: the server's value is the only one. */
    getRealBPM() { return Math.round(this.currentBPM) }
    getFear() { return this.currentFear }
    /** Which source drives fear: 'Heart' while the server's heart is arriving, else 'Rest'. */
    getActiveSource() { return this._localMs - this._heardAtMs <= HEART_STALE_MS ? 'Heart' : 'Rest' }

    /** Bloom = baseBloom + (fear * maxJitter) — used by NetGun + crosshair sizing */
    getBloom(baseBloom = 0.005, maxJitter = 0.18) {
        return baseBloom + this.currentFear * maxJitter
    }
}

/** Last finite number of a value or a list; null when none. */
export function lastValid(v) {
    if (Array.isArray(v)) {
        for (let i = v.length - 1; i >= 0; i--) {
            if (Number.isFinite(v[i])) return clamp01(v[i])
        }
        return null
    }
    return Number.isFinite(v) ? clamp01(v) : null
}

export { CONF_GATE }
