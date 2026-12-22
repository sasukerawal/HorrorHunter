// tests/voice-link.test.cjs: the direct voice link forms every time, its sound plays, and the socket relay covers
// the time before it connects. Loads the working-tree src/voice.js with stubs (no browser needed).
//   VOICE-INITIATOR: for random pairs of players, exactly one side sends the offer (decided by player ids).
//   VOICE-TRACK:     a remote audio track with no stream still gets a playback graph (Chrome gives no stream
//                    when the microphone is added after the offer).
//   VOICE-RELAY:     the relay carries a peer from the start, before its direct link has had any time to connect.
//   VOICE-HANDOVER:  when the direct link connects, relayed audio still queued for that peer is stopped (no doubling).
const fs = require('fs')
const path = require('path')
const SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'voice.js'), 'utf8')
    .replace(/^export /gm, '').replace(/import\.meta\.env/g, '({})')

const noop = () => {}
globalThis.document = { addEventListener: noop, removeEventListener: noop, getElementById: () => null,
    createElement: () => ({ style: {}, setAttribute: noop, appendChild: noop, remove: noop }), body: { appendChild: noop } }
globalThis.window = { addEventListener: noop, removeEventListener: noop }
globalThis.MediaStream = class { constructor(tracks = []) { this.tracks = tracks } getAudioTracks() { return this.tracks.filter(t => t.kind === 'audio') } getTracks() { return this.tracks } }
globalThis.Audio = class { constructor() { this.srcObject = null } play() { return Promise.resolve() } setAttribute() {} remove() {} pause() {} }
const VoiceChat = new Function(SRC + '\nreturn VoiceChat')()

// a peer connection with only what VoiceChat uses
class FakePC {
    constructor() { this.connectionState = 'new'; this.signalingState = 'stable'; this.offers = 0; FakePC.all.push(this) }
    addTransceiver() { return { sender: { replaceTrack: async () => {} }, receiver: { track: { kind: 'audio' } }, direction: 'sendrecv', stopped: false } }
    addTrack() {} getTransceivers() { return [] }
    async createOffer() { this.offers++; return { type: 'offer', sdp: 'v=0' } }
    async setLocalDescription(d) { this.localDescription = d }
    close() {}
}
FakePC.all = []
globalThis.RTCPeerConnection = FakePC

const param = () => ({ value: 0, setTargetAtTime(v) { this.value = v }, setValueAtTime(v) { this.value = v } })
const node = () => ({ connect() {}, disconnect() {}, gain: param(), frequency: param(), Q: param(), type: '', fftSize: 512, panningModel: '', distanceModel: '' })
function makeCtx(opts = {}) {
    const starts = []
    const ctx = {
        state: 'running', currentTime: 0, destination: {}, listener: {},
        createPanner: node, createBiquadFilter: node, createWaveShaper: node, createGain: node,
        createMediaStreamSource: () => ({ connect() {}, disconnect() {} }),
        createBuffer: (ch, len, rate) => ({ duration: len / rate, getChannelData: () => new Float32Array(len) }),
        createBufferSource: () => { const s = { connect: noop, buffer: null, stopped: false, started: false, start(t) { this.started = true; starts.push(t) }, stop() { this.stopped = true } }; opts.sources?.push(s); return s },
        starts,
    }
    return ctx
}
const socket = (id) => ({ id, on: noop, off: noop, emit: noop, volatile: { emit: noop } })
const IDS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-'
const randSocketId = () => Array.from({ length: 20 }, () => IDS[Math.floor(Math.random() * IDS.length)]).join('')
const randPid = () => Array.from({ length: 12 }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('')
const sleep = (ms) => new Promise(r => setTimeout(r, ms))

// the transport and the volume of a peer are updated without the game loop: the 3-second briefing at the start
// of a match runs no game loop, and talk pressed then must already be heard
async function introNoLoop() {
    const v = new VoiceChat(socket('x'), { ctx: makeCtx() })
    FakePC.all = []
    await v.start('prey', [{ id: 'peer', role: 'hunter' }], 'mine')
    const pc = v._connectPeer('peer', false)           // the offer arrives during the briefing
    pc.ontrack({ streams: [], track: { kind: 'audio' } })
    await sleep(300)                                    // no update() call: the game loop is not running
    const g = v.remoteGraphs.get('peer')
    const gain = g ? g.gain.gain.value : 0
    report(v._relayTo.includes('peer') && gain > 0, 'VOICE-INTRO',
        `no game loop for 0.3 s after start: relay to the peer ${v._relayTo.includes('peer') ? 'on' : 'OFF'}, playback gain ${gain.toFixed(2)} (needs above 0)`)
    v.stop()
}

let failed = 0
const report = (ok, id, text) => { if (!ok) failed++; process.stdout.write(`${ok ? 'PASS' : 'FAIL'} ${id} ${text}\n`) }

// two players start a match: exactly one of them must send the offer, whatever their socket ids are
async function initiator() {
    const log = console.log; console.log = noop
    const warn = console.warn; console.warn = noop
    const pairs = 200
    let bad = 0, both = 0, none = 0
    try {
        for (let i = 0; i < pairs; i++) {
            const pidA = randPid(), pidB = randPid()
            const a = new VoiceChat(socket(randSocketId()), null), b = new VoiceChat(socket(randSocketId()), null)
            FakePC.all = []
            // each page starts with the other player in its roster
            await a.start('prey', [{ id: pidB, role: 'hunter' }], pidA)
            await b.start('hunter', [{ id: pidA, role: 'prey' }], pidB)
            await sleep(0)
            const offers = FakePC.all.reduce((n, pc) => n + pc.offers, 0)
            if (offers === 0) none++
            else if (offers > 1) both++
            if (offers !== 1) bad++
            a.stop(); b.stop()
        }
    } finally { console.log = log; console.warn = warn }
    report(bad === 0, 'VOICE-INITIATOR', `${pairs} pairs of players: exactly one offer in ${pairs - bad}; no offer in ${none}, both sides offer in ${both}`)
}

// the remote track of a link is played even when Chrome gives it no stream
async function trackWithoutStream() {
    const v = new VoiceChat(socket('x'), { ctx: makeCtx() })
    FakePC.all = []
    const pc = v._connectPeer('peer', false)
    pc.ontrack({ streams: [], track: { kind: 'audio' } })
    const g = v.remoteGraphs.get('peer')
    report(!!(g && g.source), 'VOICE-TRACK', `remote audio track with no stream: playback graph ${g && g.source ? 'attached' : 'NOT attached (silent)'}`)
    v.stop()
}

// the relay carries a peer right away, not after a grace period
async function relayFromStart() {
    const v = new VoiceChat(socket('x'), null)
    v.role = 'prey'
    v.peerRoles = new Map([['peer', 'hunter']])
    v._startedAt = Date.now()
    v._updateTransportHealth()
    report(v._relayTo.includes('peer'), 'VOICE-RELAY', `no direct link yet, first instant of the match: relay to the peer ${v._relayTo.includes('peer') ? 'on' : 'OFF (waits for a grace period)'}`)
    v.stop()
}

// queued relay audio is stopped when the direct link takes over
async function handover() {
    const sources = []
    const v = new VoiceChat(socket('x'), { ctx: makeCtx({ sources }) })
    v.role = 'prey'
    v.peerRoles = new Map([['peer', 'hunter']])
    v._startedAt = Date.now() - 10000
    v._ensureGraph = () => ({ panner: node() })
    for (let i = 0; i < 3; i++) v._playRelayChunk('peer', new Int16Array(3200))
    v.peerConnections.set('peer', { connectionState: 'connected' })
    v._updateTransportHealth()
    const playing = sources.filter(s => s.started)
    const stopped = playing.filter(s => s.stopped).length
    report(playing.length > 0 && stopped === playing.length && v._webrtcLive.has('peer'), 'VOICE-HANDOVER',
        `direct link connected with ${playing.length} relayed chunks still queued: ${stopped} stopped (must be all)`)
    v.stop()
}

;(async () => {
    try {
        await initiator()
        await trackWithoutStream()
        await relayFromStart()
        await handover()
        await introNoLoop()
    } catch (e) { process.stdout.write(`CRASH ${e.stack}\n`); failed++ }
    process.exit(failed ? 1 : 0)
})()
