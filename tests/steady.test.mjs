// The steady ring (src/steady.js): an optional bonus. No browser: the ring logic only.
// Usage: node --test tests/steady.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
const { FearSystem } = await import('../src/fear.js')
const { SteadyRing, SHOW_AT, HIDE_AT, REST_MS } = await import('../src/steady.js')

// A prey whose server heart beats at `bpm` and reads `fear`. The server clock equals the local clock.
function setup({ bpm = 60, reducedMotion = false, storage = null } = {}) {
    const fear = new FearSystem()
    const sent = []
    const ring = new SteadyRing({ fear, send: (t, d) => sent.push({ t, d }), reducedMotion, storage })
    const beatMs = 60000 / bpm
    fear.setHeart({ bpm, beatAt: fear._localMs, beatMs, beatNo: 5, at: fear._localMs })
    return { fear, ring, sent, beatMs, bpm }
}
// Run frames; the server resends the heart once a second, as it does.
function frames(env, seconds, bpm = env.bpm) {
    const beatMs = 60000 / bpm
    for (let i = 0; i < Math.round(seconds * 60); i++) {
        if (i % 60 === 0) env.fear.setHeart({ bpm, beatAt: env.fear.beatAt, beatMs, beatNo: env.fear.beatNo, at: env.fear._localMs })
        env.fear.update(1 / 60)
        env.ring.update(1 / 60)
    }
}
// Drive the fear to a target through the server's bpm, using the fear reader's own mapping (fear = (bpm-65)/95).
const bpmFor = (f) => 65 + f * 95

test('the ring is hidden below 50% fear, appears at 50%, and goes below 40%', () => {
    const env = setup({ bpm: bpmFor(0.3) })
    frames(env, 4)
    assert.equal(env.ring.view().visible, false)
    env.fear.setHeart({ bpm: bpmFor(0.55), beatAt: env.fear.beatAt, beatMs: 60000 / bpmFor(0.55), beatNo: 5, at: env.fear._localMs })
    frames(env, 6, bpmFor(0.55))
    assert.equal(env.ring.view().visible, true)
    // between 40% and 50% it stays on (hysteresis)
    env.fear.setHeart({ bpm: bpmFor(0.45), beatAt: env.fear.beatAt, beatMs: 60000 / bpmFor(0.45), beatNo: 6, at: env.fear._localMs })
    frames(env, 6, bpmFor(0.45))
    assert.equal(env.ring.view().visible, true)
    env.fear.setHeart({ bpm: bpmFor(0.2), beatAt: env.fear.beatAt, beatMs: 60000 / bpmFor(0.2), beatNo: 7, at: env.fear._localMs })
    frames(env, 8, bpmFor(0.2))
    assert.equal(env.ring.view().visible, false)
    assert.ok(SHOW_AT > HIDE_AT)
})

test('the ring fades in, it does not jump', () => {
    const env = setup({ bpm: bpmFor(0.7) })
    frames(env, 0.05)
    assert.ok(env.ring.opacity < 1, `opacity ${env.ring.opacity}`)
    frames(env, 2)
    assert.equal(env.ring.opacity, 1)
})

test('misses do nothing: no penalty, no sound, no visual change of the streak beyond zero', () => {
    const env = setup({ bpm: bpmFor(0.7) })
    frames(env, 3)
    env.ring.result({ ok: false, reason: 'early' })
    assert.equal(env.ring.streak, 0)
    assert.equal(env.ring.view().hit, false)              // a miss gives no colour
    assert.equal(env.ring.view().visible, true)            // still shown: a miss does not hide it
    assert.equal(env.ring.lastResult.ok, false)
})

test('three good presses in a row: full effect for 3 s, then rest of at least 15 s', () => {
    const env = setup({ bpm: bpmFor(0.8) })
    frames(env, 3)
    env.ring.result({ ok: true }); env.ring.result({ ok: true }); env.ring.result({ ok: true })
    assert.equal(env.ring.view().full, true)
    assert.equal(env.ring.shown, false)                     // the full effect ends with the rest
    frames(env, 3.5)
    assert.equal(env.ring.view().full, false)
    frames(env, 4)                                          // 7.5 s: still resting
    assert.equal(env.ring.view().visible, false)
    frames(env, 11)                                         // 18.5 s: rest over, fear still high
    assert.equal(env.ring.view().visible, true)
    assert.ok(REST_MS >= 15000)
})

test('a neutral tick for a good press before the third: not green, not a failure', () => {
    const env = setup({ bpm: bpmFor(0.8) })
    frames(env, 1)
    env.ring.result({ ok: true, reason: 'streak' })
    const v = env.ring.view()
    assert.equal(v.tick, true)
    assert.equal(v.hit, false)
    assert.equal(env.ring.streak, 1)
    assert.equal(env.ring.view().full, false)
})

test('a miss breaks the streak', () => {
    const env = setup({ bpm: bpmFor(0.8) })
    frames(env, 2)
    env.ring.result({ ok: true }); env.ring.result({ ok: true })
    env.ring.result({ ok: false })
    env.ring.result({ ok: true })
    assert.equal(env.ring.streak, 1)
    assert.equal(env.ring.view().full, false)
})

test('press sends the beat number: the last beat early in the interval, the next one late', () => {
    const env = setup({ bpm: 60 })
    env.fear.update(0.2); env.ring.update(0)
    env.ring.press()
    assert.equal(env.sent[0].t, 'steady')
    assert.equal(env.sent[0].d.beat, 5)
    env.fear.update(0.7); env.ring.update(0)               // phase 0.9
    env.ring.press()
    assert.equal(env.sent[1].d.beat, 6)
    assert.deepEqual(Object.keys(env.sent[1].d).sort(), ['beat', 'pingMs'])
})

test('reduced motion: the hit keeps its colour, no pulse class', () => {
    const env = setup({ bpm: bpmFor(0.8), reducedMotion: true })
    frames(env, 1)
    env.ring.result({ ok: true })
    assert.equal(env.ring.view().hit, true)
})

test('the one-time hint shows once, ever (stored in localStorage)', () => {
    const store = new Map()
    const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) }
    const a = setup({ bpm: bpmFor(0.8), storage })
    frames(a, 1)
    assert.equal(a.ring.view().hint, true)
    frames(a, 6)
    assert.equal(a.ring.view().hint, false)
    assert.equal(store.get('heartHintSeen'), '1')
    const b = setup({ bpm: bpmFor(0.8), storage })
    frames(b, 1)
    assert.equal(b.ring.view().hint, false)                // seen before: no hint again
})

test('no ring before the first heart message', () => {
    const fear = new FearSystem()
    const ring = new SteadyRing({ fear, send: () => {} })
    assert.equal(ring.update(1 / 60).visible, false)
    assert.equal(ring.press(), false)
})
