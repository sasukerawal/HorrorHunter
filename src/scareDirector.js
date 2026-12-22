// src/scareDirector.js: decides WHEN a small scare happens (a noise close behind you, a dip of the lamps).
// It never picks a random moment: it waits for a calm stretch, takes the background sound away for a moment, then
// strikes. Never in a chase, never soon after a hit or a real jump scare, never two of the same kind in a row.
// Pure logic, no sound or picture here. It is local to one player and has no effect on the rules or the heart.
export const TIMING = {
    startS: 20,            // nothing in the first seconds of a match
    calmMinS: 22, calmMaxS: 45,   // calm needed before a scare (picked anew each time)
    restS: 25,             // quiet time after a hit, a chase or a jump scare
    hushS: 2.5,            // the background fades before the strike
    fearMax: 0.45,         // above this the player is frightened enough
}
const KINDS = {
    hospital: ['knock', 'clang', 'whisper', 'creak'],
    lab: ['glass', 'clang', 'whisper', 'knock'],
    overgrown: ['wood', 'creak', 'whisper', 'knock'],
}

export function createScareDirector({ onHush = () => {}, onStrike = () => {}, random = Math.random, timing = TIMING } = {}) {
    let t, calm, need, hush, restUntil, last, chasing, count
    const pickNeed = () => timing.calmMinS + random() * (timing.calmMaxS - timing.calmMinS)
    function reset() { if (hush > 0) onHush(false); t = 0; calm = 0; need = pickNeed(); hush = 0; restUntil = timing.startS; last = null; chasing = false; count = 0 }
    function cancel() { if (hush > 0) onHush(false); hush = 0; calm = 0 }
    hush = 0; reset()
    return {
        reset,
        chase(on) { chasing = !!on; cancel(); restUntil = Math.max(restUntil, t + timing.restS) },
        // something frightening really happened: be quiet for a while
        shock() { cancel(); restUntil = Math.max(restUntil, t + timing.restS) },
        // s: { fear 0..1, map, paused } paused: watching, help open, match over
        update(dt, s) {
            t += dt
            if (chasing || s.paused || s.fear > timing.fearMax) { cancel(); return }
            if (t < restUntil) return
            calm += dt
            if (hush > 0) {
                hush -= dt
                if (hush > 0) return
                hush = 0; calm = 0; need = pickNeed(); count++
                const list = (KINDS[s.map] ?? KINDS.hospital).filter((k) => k !== last)
                last = list[Math.min(list.length - 1, Math.floor(random() * list.length))]
                onHush(false)
                // behind the player, a little to one side, 3 to 5 m away; every second one also dips the lamps
                onStrike({ kind: last, angle: Math.PI + (random() - 0.5) * 1.4, dist: 3 + random() * 2, lamps: count % 2 === 0 })
            } else if (calm >= need) { hush = timing.hushS; onHush(true) }
        },
    }
}
