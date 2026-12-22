// server/heart.cjs — the prey's heart rate, worked out on the server (nobody can send it). Pure functions:
// match.cjs keeps the state and calls these with its RULES.heart numbers. Fear is the bpm above rest.
'use strict'

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))

// The bpm moves toward the target: half way in riseHalfS going up, in fallHalfS going down. dt in seconds.
function follow(bpm, target, dt, H) {
    const half = target > bpm ? H.riseHalfS : H.fallHalfS
    return bpm + (target - bpm) * (1 - Math.pow(0.5, dt / half))
}

// Fear 0..1 from bpm: 0 at fearBase, 1 at fearBase + fearSpan
const fearOf = (bpm, H) => clamp((bpm - H.fearBase) / H.fearSpan, 0, 1)

// The hunter's distance: distMax at distFullM or closer, 0 at distZeroM or farther, halved behind a wall
function distanceTerm(d, behindWall, H) {
    const t = clamp((H.distZeroM - d) / (H.distZeroM - H.distFullM), 0, 1)
    return H.distMax * t * (behindWall ? H.wallFactor : 1)
}

// The target bpm from the inputs (all worked out by match.cjs). inp: d (hunter distance or null), behindWall,
// seen (sighted in the flashlight cone), running, dark (blackout in the room), heartsLost, spike (decayed hits and
// jumps), still, locker, lockerNearHunter, monitorCalm, steadyCut (the steady presses so far, in bpm)
function targetOf(inp, H) {
    let t = H.restBpm
    if (inp.d !== null) t += distanceTerm(inp.d, inp.behindWall, H)
    if (inp.seen) t += H.seenBoost
    if (inp.running) t += H.runBoost
    if (inp.dark) t += H.darkBoost
    t += H.lostBoost * inp.heartsLost
    t += inp.spike
    if (inp.still) t -= H.stillCalm
    if (inp.locker && !inp.lockerNearHunter) t -= H.lockerCalm
    if (inp.monitorCalm) t -= H.monitorCalm
    t -= inp.steadyCut
    return clamp(t, H.minBpm, H.maxBpm)
}

// A spike (a hit, a jump, a miss) decays by half every spikeHalfS
const spikeNow = (amount, at, now, H) => (amount > 0 ? amount * Math.pow(0.5, Math.max(0, now - at) / (H.spikeHalfS * 1000)) : 0)

// A press at time adj (server ms, minus half the ping) against a beat at time b: ok within beatTolMs plus
// min(pingTolMs, half the ping). Outside it: 'early' or 'late'.
function beatOk(adj, b, pingHalfMs, H) {
    const tol = H.beatTolMs + Math.min(H.pingTolMs, pingHalfMs)
    const dt = adj - b
    if (Math.abs(dt) <= tol) return { ok: true }
    return { ok: false, reason: dt < 0 ? 'early' : 'late' }
}

module.exports = { clamp, follow, fearOf, distanceTerm, targetOf, spikeNow, beatOk }
