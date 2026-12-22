// The heart as sound and screen edge (src/heartSound.js). No browser. Usage: node --test tests/heartSound.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
const H = await import('../src/heartSound.js')

function make(pref = 'full') {
    const plays = []
    const audio = { playHeartbeat: (fear, vol) => plays.push({ fear, vol }) }
    return { hs: new H.HeartSound({ audio, pref }), plays }
}
// one beat every 0.8 s for `seconds`, at a fixed fear
function beats(hs, fear, seconds) {
    let t = 0
    for (let i = 0; i < Math.round(seconds * 60); i++) {
        const beat = i % 48 === 0
        hs.update(1 / 60, fear, beat)
        t += 1 / 60
    }
}

test('silent below 35% fear', () => {
    const { hs, plays } = make()
    beats(hs, 0.34, 10)
    assert.equal(plays.length, 0)
    assert.equal(hs.edge, 0)
})

test('the loudest heart is at most 6 dB under the quietest footstep (0.08)', () => {
    const { hs, plays } = make()
    beats(hs, 1, 3)
    const loudest = Math.max(...plays.map(p => p.vol))
    assert.ok(loudest <= 0.08 / 2 + 1e-9, `loudest heart ${loudest}`)      // 6 dB = half the amplitude
    assert.ok(loudest > 0)
})

test('gets slowly louder as fear rises above 35%', () => {
    const a = make(); beats(a.hs, 0.4, 2)
    const b = make(); beats(b.hs, 0.9, 2)
    const va = Math.max(...a.plays.map(p => p.vol)), vb = Math.max(...b.plays.map(p => p.vol))
    assert.ok(vb > va, `${va} vs ${vb}`)
})

test('plays at the same level for 8 s, then fades out over 2 s', () => {
    const { hs, plays } = make()
    beats(hs, 0.8, 8)
    const atEight = plays.length
    const levelAt8 = plays[plays.length - 1].vol
    beats(hs, 0.8, 1)
    const after = plays.slice(atEight)
    assert.ok(after.length > 0, 'a beat still plays in the fade')
    assert.ok(after[after.length - 1].vol < levelAt8, 'fading')
    beats(hs, 0.8, 3)
    const last = plays.length
    beats(hs, 0.8, 2)
    assert.equal(plays.length, last, 'silent after the fade')
})

test('comes back only when fear has risen 10 points', () => {
    const { hs, plays } = make()
    beats(hs, 0.8, 11)                          // stopped (8 s + fade)
    const n = plays.length
    beats(hs, 0.85, 3)                          // +5 points: stays quiet
    assert.equal(plays.length, n)
    beats(hs, 0.95, 3)                          // +15 points: back
    assert.ok(plays.length > n)
})

test('off: no sound and no edge, at any fear', () => {
    const { hs, plays } = make('off')
    beats(hs, 1, 5)
    assert.equal(plays.length, 0)
    assert.equal(hs.edge, 0)
})

test('quiet: half the volume of full', () => {
    const full = make('full'); beats(full.hs, 1, 2)
    const quiet = make('quiet'); beats(quiet.hs, 1, 2)
    const vf = Math.max(...full.plays.map(p => p.vol)), vq = Math.max(...quiet.plays.map(p => p.vol))
    assert.ok(Math.abs(vq - vf / 2) < 1e-9, `${vq} vs ${vf / 2}`)
})

test('the screen edge is soft: at most 15%, and none with reduced motion', () => {
    const { hs } = make()
    beats(hs, 1, 1)
    assert.ok(hs.edge > 0 && hs.edge <= H.EDGE_MAX + 1e-9, `edge ${hs.edge}`)
    const rm = new H.HeartSound({ audio: null, pref: 'full', reducedMotion: true })
    beats(rm, 1, 2)
    assert.equal(rm.edge, 0)
})

test('the preference is kept in localStorage and defaults to full', () => {
    const store = new Map()
    const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) }
    assert.equal(H.getHeartPref(storage), 'full')
    assert.equal(H.setHeartPref('quiet', storage), true)
    assert.equal(H.getHeartPref(storage), 'quiet')
    assert.equal(H.setHeartPref('loud', storage), false)
    assert.equal(H.getHeartPref(storage), 'quiet')
})

test('the setting changes during a match: off silences at once', () => {
    const { hs, plays } = make('full')
    beats(hs, 1, 2)
    const n = plays.length
    hs.setPref('off')
    beats(hs, 1, 3)
    assert.equal(plays.length, n)
    hs.setPref('nonsense')
    assert.equal(hs.pref, 'off')
})
