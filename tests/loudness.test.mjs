// tests/loudness.test.mjs: guards how loud the game is, without a browser: the levels of the mix, the order of the output
// chain, and the sounds that must not run all the time. tests/loudness.browser.cjs measures the real loudness in Chrome.
// Run: node --test tests/loudness.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AudioSystem, LEVEL, CEILING } from '../src/audio.js'

// A pretend AudioContext: it remembers every node, its connections and the highest value each parameter was given.
function fakeCtx() {
    const param = (v = 0) => {
        const p = { v, max: 0, get value() { return p.v }, set value(x) { p.v = x; p.max = Math.max(p.max, x) } }
        for (const f of ['setValueAtTime', 'linearRampToValueAtTime', 'exponentialRampToValueAtTime', 'setTargetAtTime']) p[f] = (x) => { p.value = x }
        return p
    }
    const nodes = []
    const node = (kind, params = {}) => {
        const n = { kind, to: [], connect(d) { n.to.push(d); return d }, disconnect() { n.to = [] }, start(t) { n.at = t }, stop() {} }
        for (const [k, v] of Object.entries(params)) n[k] = param(v)
        nodes.push(n)
        return n
    }
    return {
        nodes, sampleRate: 1000, currentTime: 0, state: 'running', destination: node('speakers'),
        createGain: () => node('gain', { gain: 1 }), createOscillator: () => node('osc', { frequency: 440 }),
        createBiquadFilter: () => node('filter', { frequency: 350, Q: 1 }), createWaveShaper: () => node('shaper'),
        createDynamicsCompressor: () => node('limiter', { threshold: -24, knee: 30, ratio: 12, attack: 0.003, release: 0.25 }),
        createPanner: () => node('panner', { positionX: 0, positionY: 0, positionZ: 0 }), createStereoPanner: () => node('pan', { pan: 0 }),
        createConvolver: () => node('convolver'), createBufferSource: () => node('noise'),
        createBuffer: (ch, len) => { const d = Array.from({ length: ch }, () => new Float32Array(len)); return { getChannelData: (c) => d[c] } },
    }
}
function system(volume) {
    const ctx = fakeCtx(), a = new AudioSystem({ ctx, phone: false })
    if (volume !== undefined) a.setMasterVolume(volume)
    a._graph()
    return { ctx, a }
}
// The strongest path from any source to the bus: all gains on the way multiplied
function peakAtBus(a, ctx) {
    const best = (n) => n === a.bus ? 1 : Math.max(0, ...n.to.filter((d) => d.to).map((d) => (d.kind === 'gain' && d !== a.bus ? d.gain.max : 1) * best(d)))
    return Math.max(...ctx.nodes.filter((n) => n.kind === 'osc' || n.kind === 'noise').map(best))
}

test('the mix: the level of every sound is what was measured and approved', () => {
    // highest gain at the bus for one sound, before the limiter. Louder than this needs a new measurement (loudness.browser.cjs).
    const MAX = {
        'own step': [(a) => a.playFootstep(0.6), 0.2], 'step 5 m': [(a) => a.playAt('footstep', 5, 0), 0.3],
        'net shot': [(a) => a.playNetFire(), 6], hit: [(a) => { a.playNetHit(); a.playDamageTaken() }, 0.9],
        scare: [(a) => a.playJumpscareStinger(), 0.2], door: [(a) => a.playAt('door', 0, 0), 0.3], beep: [(a) => a.playCalmBeep(), 0.13],
        chime: [(a) => a.playHealthPickup(), 0.17], 'match end': [(a) => a.playGameOver('hunter'), 0.13], hiss: [(a) => a.setExit(0, 0, 'open'), 1.2],
        'prey heartbeat': [(a) => a.playAt('pulse', 0, 0, { vol: 0.6 }), 0.4], 'own heartbeat': [(a) => a.playHeartbeat(1, 0.035), 0.055],
    }
    for (const [name, [play, max]] of Object.entries(MAX)) {
        const { a, ctx } = system()
        play(a)
        const p = peakAtBus(a, ctx)
        assert.ok(p > 0.01 && p <= max, `${name}: ${p.toFixed(3)}, limit ${max}`)
    }
    assert.ok(CEILING <= 0.4)
    assert.ok(Object.values(LEVEL).every((v) => v <= 15))
})

test('the volume is the last node: nothing else reaches the speakers, and 0 is silent', () => {
    const { a, ctx } = system(0)
    a.startAmbientDrone()
    a.setExit(2, 0, 'powering')
    a.playNetFire(); a.playJumpscareStinger(); a.playAt('door', 3, 0)
    const last = ctx.nodes.filter((n) => n.to.includes(ctx.destination))
    assert.deepEqual(last, [a.masterGain])
    assert.equal(a.masterGain.gain.value, 0)
    assert.equal(a.masterGain.gain.max, 0)
    a.setMasterVolume(0.7)
    assert.equal(a.masterGain.gain.value, 0.7)
})

test('the ambience is quiet, goes away and comes back, and is gone before a scare', () => {
    const { a } = system()
    a.setDirected(true)
    a.startAmbientDrone()
    const seen = []
    for (let i = 0; i < 1000; i++) { a.update(0.1, 0, false, 65, Infinity, true, 0, null); seen.push(a._bedGain.gain.value) }
    const max = Math.max(...seen), min = Math.min(...seen.slice(100))
    assert.ok(max <= 0.02, `strongest ${max}`)
    assert.ok(min < max * 0.5, `weakest ${min}, strongest ${max}`)
    a.hush(true)
    a.update(0.1, 1, false, 65, Infinity, true, 0, null)
    assert.ok(a._bedGain.gain.value <= 0.0001)
})

test('nothing ticks all the time: no heartbeat when calm, a heart monitor at most every 2.4 s, fewer own steps', () => {
    const count = (bpm, fear, speed) => {
        const { a } = system(), n = {}
        a.setDirected(true)
        a.setMonitor(2, 0)
        a._play = (kind) => { n[kind] = (n[kind] || 0) + 1; return true }
        for (let i = 0; i < 1200; i++) a.update(0.05, fear, speed > 0, bpm, Infinity, true, speed, null)
        return n
    }
    const calm = count(65, 0, 6.25)
    assert.equal(calm.pulse, undefined)
    assert.ok(calm.monitor >= 15 && calm.monitor <= 25, `monitor ${calm.monitor} a minute`)
    assert.ok(calm.footstep >= 100 && calm.footstep <= 150, `steps ${calm.footstep} a minute`)
    assert.ok(count(160, 1, 0).pulse > 100)      // with high fear it does beat
})

test('no sound starts harder than 6 ms', () => {
    const { a, ctx } = system()
    const g = ctx.createGain, ramps = []
    ctx.createGain = () => { const n = g(); n.gain.linearRampToValueAtTime = (v, t) => { ramps.push(t); n.gain.value = v }; return n }
    for (const kind of Object.keys(LEVEL)) if (a['_k_' + kind]) a['_k_' + kind](0, a.bus, { freqs: [200] })
    assert.ok(ramps.length > 20)
    assert.ok(Math.min(...ramps) >= 0.006 - 1e-9, `shortest ${Math.min(...ramps)} s`)
})
