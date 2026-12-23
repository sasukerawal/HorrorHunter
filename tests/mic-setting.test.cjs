// The microphone setting in src/voice.js: off never asks for the mic, switching off closes it, and a request that is
// still open when the player switches off is thrown away. Also: the connection state the lobby waits for (src/net.js).
// Usage: node --test tests/mic-setting.test.cjs   (no browser, no microphone)
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const { pathToFileURL } = require('url')

const noop = () => {}
globalThis.document = { addEventListener: noop, getElementById: () => null }
globalThis.window = { addEventListener: noop }
const SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'voice.js'), 'utf8').replace(/^export /gm, '').replace(/import\.meta\.env/g, '({})')
const VoiceChat = new Function(SRC + '\nreturn VoiceChat')()

let asks = 0
let answer = null
const mic = () => { const track = { kind: 'audio', enabled: true, stopped: false, stop() { this.stopped = true } }; return { track, getTracks: () => [track], getAudioTracks: () => [track] } }
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: { getUserMedia: () => { asks++; return new Promise((ok, no) => { answer = { ok, no } }) } } } })
const tick = () => new Promise((r) => setImmediate(r))

function make() {
    asks = 0
    const v = new VoiceChat({ on: noop, emit: noop }, null)
    v._setupMicAnalyser = noop
    v._micAttempted = true
    const sender = { track: null, async replaceTrack(t) { this.track = t } }
    const tx = { sender }
    const pc = { getTransceivers: () => [tx], close: noop }
    v.peerConnections.set('p', pc)
    v._micSlots = new Map([['p', { pc, tx }]])
    return { v, sender }
}

test('off: a talk press never asks for the microphone', async () => {
    const { v } = make()
    v.setMicEnabled(false)
    v.pttHeld(true)
    await tick()
    assert.equal(asks, 0)
    assert.equal(v.isTransmitting(), false)
})

test('off while open: the track is stopped and taken off the link; on again uses the same slot', async () => {
    const { v, sender } = make()
    v.pttHeld(true)
    const a = mic(); answer.ok(a); await tick()
    assert.equal(sender.track, a.track)
    v.setMicEnabled(false)
    assert.equal(a.track.stopped, true)
    assert.equal(sender.track, null)
    assert.equal(v.localStream, null)
    v.setMicEnabled(true)
    v.pttHeld(true)
    const b = mic(); answer.ok(b); await tick()
    assert.equal(asks, 2)
    assert.equal(sender.track, b.track)
})

test('off, or the end of the match, while the browser is asking: the late microphone is closed', async () => {
    for (const end of [(v) => v.setMicEnabled(false), (v) => v.stop()]) {
        const { v, sender } = make()
        v.pttHeld(true)
        end(v)
        const a = mic(); answer.ok(a); await tick()
        assert.equal(a.track.stopped, true)
        assert.equal(v.localStream, null)
        assert.equal(sender.track, null)
    }
})

test('the first press waits until the player has seen what the microphone is for', async () => {
    const { v } = make()
    let seen = false
    v.mayAskMic = () => { const was = seen; seen = true; return was }
    v.pttHeld(true); await tick()
    assert.equal(asks, 0)
    v.pttHeld(false); v.pttHeld(true); await tick()
    assert.equal(asks, 1)
})

test('net.link: a saved seat is asked for before the lobby may send HOST or JOIN', async () => {
    const { createNet } = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'net.js')))
    const on = {}; let any; const sent = []
    const socket = { on: (t, f) => { on[t] = f }, onAny: (f) => { any = f }, emit: (...a) => sent.push(a) }
    const box = { 'hh.session': JSON.stringify({ code: 'ABC234', token: 't', pid: 'p' }) }
    const net = createNet({ socket, storage: { getItem: (k) => box[k] ?? null, setItem: (k, s) => { box[k] = s }, removeItem: (k) => { delete box[k] } } })
    const states = []
    net.on('link', (d) => states.push(d.state))
    assert.equal(net.link(), 'offline')
    on.connect()
    assert.equal(net.link(), 'rejoining')
    any('lobbyError', { message: 'no such player' })
    any('rejoinFailed', { message: 'gone' })
    assert.equal(net.link(), 'online')
    assert.equal(net.match.lostCode, 'ABC234')
    on.disconnect('transport close')
    on.connect()
    assert.deepEqual(states, ['rejoining', 'online', 'offline', 'online'])
    assert.equal(sent.length, 1)
})
