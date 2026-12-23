// The prey's steady presses against the real server rules: FearSystem + SteadyRing on the page side, Match on the
// server side, with a delay each way. A player who presses exactly on the shown beat must be accepted.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { FearSystem } from '../src/fear.js'
import { SteadyRing } from '../src/steady.js'
const require = createRequire(import.meta.url)
const { Match } = require('../server/match.cjs')
const map = require('../shared/maps/hospital.json')

// Plays 20 s at a steady 120 beats a minute; presses on every third shown beat. Returns the server's answers.
function play(delayMs) {
    const m = new Match({ map, players: ['h', 'p'], hunterId: 'h', seed: 3 })
    m.start(0)
    const prey = m.players.get('p')
    const fear = new FearSystem()
    const wire = []        // { at, fn }: what is on its way
    const answers = []
    let now = 0
    const deliver = (events) => {
        for (const e of events) {
            if (e.to.scope !== 'player' || e.to.id !== 'p') continue
            const at = now
            if (e.type === 'heart') wire.push({ at: now + delayMs, fn: () => fear.setHeart({ ...e, at }) })
            if (e.type === 'steadyResult') wire.push({ at: now + delayMs, fn: () => { answers.push(e); ring.result(e) } })
        }
    }
    const ring = new SteadyRing({ fear, clock: () => now, send: (_t, d) => wire.push({ at: now + delayMs, fn: () => deliver(m.steady('p', d, now)) }) })
    let beats = 0
    for (now = 10; now < 20000; now += 10) {
        prey.bpm = 120
        prey.steadyLockUntil = 0
        if (now % 50 === 0) deliver(m.tick(now))
        for (const w of wire.filter((q) => q.at <= now)) { wire.splice(wire.indexOf(w), 1); w.fn() }
        fear.update(0.01)
        ring.update(0.01)
        if (ring.beatFired && ++beats % 3 === 0) ring.press()
    }
    return answers
}

for (const delay of [0, 50, 100]) {
    test(`presses on the shown beat are accepted, ${delay} ms each way`, () => {
        const answers = play(delay)
        assert.ok(answers.length >= 8, `${answers.length} presses`)
        // the first press measures the delay, so it may miss on a slow connection
        const missed = answers.slice(1).filter((a) => !a.ok)
        assert.deepEqual(missed.map((a) => a.reason), [])
    })
}
