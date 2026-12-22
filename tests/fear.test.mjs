// Fear tests: the prey's fear read from the server's heart (src/fear.js). No camera, no network.
// Usage: node --test tests/fear.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const { FearSystem, HEART, PREY_FEAR_SPEED_BOOST } = await import('../src/fear.js')
const { RULES } = createRequire(import.meta.url)('../server/match.cjs')

test('client copies of the heart numbers equal the server RULES (cannot drift)', () => {
    assert.equal(HEART.restBpm, RULES.heart.restBpm)
    assert.equal(HEART.fearBase, RULES.heart.fearBase)
    assert.equal(HEART.fearSpan, RULES.heart.fearSpan)
    assert.equal(PREY_FEAR_SPEED_BOOST, RULES.speed.fearBoost)
})


// Run seconds of game time while the server keeps sending the same heart (one message a second, as on the server).
// Server clock = local clock here (offset 0); test-only peek at the local clock.
function run(f, seconds, bpm) {
    const beatMs = 60000 / bpm
    for (let i = 0; i < Math.round(seconds * 60); i++) {
        if (i % 60 === 0) f.setHeart({ bpm, beatAt: f._localMs, beatMs, beatNo: 1, at: f._localMs })
        f.update(1 / 60)
    }
}

test('no heart yet: rest bpm and no fear', () => {
    const f = new FearSystem()
    for (let i = 0; i < 60; i++) f.update(1 / 60)
    assert.equal(f.getBPM(), HEART.restBpm)
    assert.equal(f.getFear(), 0)
    assert.equal(f.getActiveSource(), 'Rest')
})

test('fear follows the server bpm: (bpm - 65) / 95', () => {
    const f = new FearSystem()
    run(f, 10, 110)
    assert.equal(f.getBPM(), 110)
    assert.ok(Math.abs(f.getFear() - 45 / 95) < 0.01, `fear ${f.getFear()}`)
    assert.equal(f.getActiveSource(), 'Heart')
})

test('fear is clamped to 0..1 at the edges of the server range', () => {
    const f = new FearSystem()
    run(f, 10, 170)
    assert.equal(f.getFear(), 1)
    const g = new FearSystem()
    run(g, 10, 60)
    assert.equal(g.getFear(), 0)
})

test('smoothing: a new bpm is reached gradually, not in one step', () => {
    const f = new FearSystem()
    f.update(1)                                          // settle at rest
    f.setHeart({ bpm: 105, beatAt: f._localMs, beatMs: 571, beatNo: 2, at: f._localMs })
    f.update(1 / 60)
    assert.ok(f.currentBPM < 70, `jumped to ${f.currentBPM}`)
    f.update(0.6)                                        // half-life 0.6 s: roughly half way
    assert.ok(f.currentBPM > 80 && f.currentBPM < 92, `half-way bpm ${f.currentBPM}`)
    run(f, 6, 105)                                       // six half-lives: settled
    assert.equal(f.getBPM(), 105)
})

test('steadying: a lower server bpm lowers fear, monotonically, with no overshoot', () => {
    const f = new FearSystem()
    run(f, 10, 120)
    const before = f.getFear()
    let last = f.getFear(), dropped = true
    for (let i = 0; i < 600; i++) {
        if (i % 60 === 0) f.setHeart({ bpm: 96, beatAt: f._localMs, beatMs: 625, beatNo: 2, at: f._localMs })
        f.update(1 / 60)
        if (f.getFear() > last + 1e-9) dropped = false
        last = f.getFear()
    }
    assert.ok(dropped, 'fear rose while steadying')
    assert.ok(last < before, `fear ${before} -> ${last}`)
    assert.ok(Math.abs(last - (96 - 65) / 95) < 0.01)
})

test('heart stops arriving: after 4 s the rest bpm is used again', () => {
    const f = new FearSystem()
    run(f, 10, 130)
    assert.ok(f.getFear() > 0.5)
    for (let i = 0; i < 60 * 12; i++) f.update(1 / 60)
    assert.equal(f.getBPM(), HEART.restBpm)
    assert.ok(f.getFear() < 0.001, `fear ${f.getFear()}`)
    assert.equal(f.getActiveSource(), 'Rest')
})

test('rest bpm from `mine` is used only while no heart message is fresh', () => {
    const f = new FearSystem()
    f.update(1)
    for (let i = 0; i < 60 * 8; i++) { if (i % 60 === 0) f.setMine({ bpm: 72 }); f.update(1 / 60) }   // rest messages each second
    assert.equal(f.getBPM(), 72)
    f.setHeart({ bpm: 100, beatAt: f._localMs, beatMs: 600, beatNo: 3, at: f._localMs })
    f.setMine({ bpm: 70 })                                // ignored: the heart is fresh
    run(f, 10, 100)
    assert.equal(f.getBPM(), 100)
})

test('beat ring: phase on the server clock (0 at a beat, 0.5 half way)', () => {
    const f = new FearSystem()
    f.update(1)                                           // local 1000 ms
    f.setHeart({ bpm: 80, beatAt: 1000 + 4000, beatMs: 750, beatNo: 9, at: 5000 })  // server runs 4000 ms ahead
    assert.ok(Math.abs(f.beatPhase() - 0) < 1e-9)
    f.update(0.375)                                       // +375 ms: half a beat
    assert.ok(Math.abs(f.beatPhase() - 0.5) < 1e-6, `phase ${f.beatPhase()}`)
    f.update(0.375)                                       // next beat
    assert.ok(Math.abs(f.beatPhase() - 0) < 1e-6 || Math.abs(f.beatPhase() - 1) < 1e-6)
    assert.equal(f.nextBeatAt(), 5000 + 750)
})

test('beat ring is null before any heart message', () => {
    const f = new FearSystem()
    assert.equal(f.beatPhase(), null)
    assert.equal(f.nextBeatAt(), null)
})

test('bad messages are ignored', () => {
    const f = new FearSystem()
    f.setHeart({ bpm: 'high' })
    f.setHeart(null)
    f.setMine({})
    f.update(1)
    assert.equal(f.getBPM(), HEART.restBpm)
})

test('gameplay modifiers follow the fear from the heart', () => {
    const f = new FearSystem()
    run(f, 10, 170)
    const m = f.getGameplayModifiers()
    assert.ok(Math.abs(m.preySpeed - (1 + PREY_FEAR_SPEED_BOOST)) < 1e-9)
    assert.equal(m.dashEnabled, false)
    assert.equal(m.flashlightFlicker, true)
})
