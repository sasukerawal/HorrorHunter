// tests/audio.schedule.test.mjs — the ambience schedule as plain logic (no audio is rendered).
// Ten minutes of simulated time at fear 0, 0.5 and 1 on each map: which one-shot plays at which second.
// Run: node --test tests/audio.schedule.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AudioSystem } from '../src/audio.js'

const KINDS = {
    hospital: ['clang', 'knock'],
    lab: ['glass', 'clang'],
    overgrown: ['drip', 'wood'],
}

// Runs the schedule and returns the one-shot events with their times (seconds).
function schedule(map, fear, secs = 600, dt = 0.1) {
    const sys = new AudioSystem({ ctx: null, phone: false })
    sys.enabled = true
    sys._bed = true
    sys.mapId = map
    sys.fear = fear
    sys.listener = { x: 0, z: 0, yaw: 0 }
    sys._evLeft = 20 + 5 * 0.5                      // same start as startAmbientDrone()
    const events = []
    sys._emit = (kind, x, z, o) => { events.push({ t: sys._clock, kind, x, z, o }); return true }
    for (let t = 0; t < secs; t = +(t + dt).toFixed(6)) {
        sys._clock = t
        sys.update(dt, fear, false, 75, Infinity, true, 0, null)
    }
    return events
}

test('ambience: at most one one-shot every 20 s, on every map and fear level', () => {
    for (const map of Object.keys(KINDS)) {
        for (const fear of [0, 0.5, 1]) {
            const ev = schedule(map, fear)
            for (let i = 1; i < ev.length; i++) {
                const gap = ev[i].t - ev[i - 1].t
                assert.ok(gap >= 20 - 1e-6, `${map} fear ${fear}: gap ${gap.toFixed(2)} s`)
            }
        }
    }
})

test('ambience: fear makes events come faster, but never closer than 20 s', () => {
    for (const map of Object.keys(KINDS)) {
        const calm = schedule(map, 0).length
        const scared = schedule(map, 1).length
        assert.ok(scared > calm, `${map}: fear 1 gives ${scared} events, fear 0 gives ${calm}`)
    }
})

test('ambience: each map uses only its own sounds, never a footstep or a door', () => {
    for (const map of Object.keys(KINDS)) {
        for (const e of schedule(map, 0.5)) {
            assert.ok(KINDS[map].includes(e.kind), `${map}: got ${e.kind}`)
        }
    }
})

test('ambience: events sit 9 to 18 m from the listener, not at the listener', () => {
    for (const e of schedule('hospital', 1)) {
        const d = Math.hypot(e.x, e.z)
        assert.ok(d >= 9 - 1e-6 && d <= 18 + 1e-6, `distance ${d.toFixed(2)} m`)
    }
})

test('schedule: count per ten minutes, for the report', () => {
    const rows = []
    for (const map of Object.keys(KINDS)) {
        for (const fear of [0, 0.5, 1]) {
            const ev = schedule(map, fear)
            rows.push(`${map} fear ${fear}: ${ev.length} one-shots, first at ${ev[0]?.t.toFixed(1)} s`)
        }
    }
    console.log(rows.join('\n'))
    assert.ok(rows.length === 9)
})
