// src/lampFlicker.js — the one flicker for every lamp in the game: a soft waver and a rare short dip.
// Photosensitive players: never more than one dip per MIN_GAP seconds over ALL lamps together, so no picture can
// reach 3 flashes a second. Never pick random brightness per frame; use this instead.
const MIN_GAP = 0.8      // s between any two dips, whichever lamp
const DIP = 0.28         // s, one dip from start to end
let lastDip = -10

const calmQuery = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null

// One dip of all room lamps together (a scare). It keeps the same gap as every other dip; none with reduced motion.
let allDip = -10
export function dipAll(t) {
    if (calmQuery?.matches || (t >= lastDip && t - lastDip < MIN_GAP)) return false
    lastDip = allDip = t
    return true
}
export function allDipAt(t) {
    const d = (t - allDip) / DIP
    return d >= 0 && d < 1 ? 1 - 0.7 * Math.sin(d * Math.PI) : 1
}

export function createFlicker(phase = Math.random() * 100) {
    return { phase, dipAt: -10, nextDip: phase % 4 }
}

// t: seconds, the same clock for every lamp (performance.now() / 1000), because the gap is shared; strength 0..1: how deep the waver and the dips are; every: average seconds between the dips of this lamp.
export function flickerAt(f, t, strength, every = 5) {
    if (strength <= 0) return 1
    if (calmQuery?.matches) return 1 - strength * 0.25
    const waver = 0.5 + 0.3 * Math.sin((t + f.phase) * 2.9) + 0.2 * Math.sin((t + f.phase) * 5.3)
    if (t >= f.nextDip) {
        if (t < lastDip) lastDip = -10                      // the clock started again
        if (t - lastDip >= MIN_GAP) { f.dipAt = lastDip = t }
        f.nextDip = t + every * (0.6 + Math.random() * 0.8)
    }
    const d = (t - f.dipAt) / DIP
    const dip = d >= 0 && d < 1 ? Math.sin(d * Math.PI) : 0
    return (1 - strength * 0.4 * waver) * (1 - dip * Math.min(0.75, strength))
}
