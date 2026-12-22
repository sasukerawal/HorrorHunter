// tests/voice-relay.test.cjs: socket voice fallback goes only to players who need it, and playback skips ahead
// when it falls behind. Clean export of one commit (HH_COMMIT, default HEAD).
//   VOICE-AUDIENCE: 3 players in a match; A sends a relay chunk; C has a working WebRTC link and asks for no relay,
//                   so C must receive nothing. B must receive it.
//   VOICE-SKIP:     relayed chunks arrive every 100 ms, each 200 ms long, for 10 s. Playback must stay close to live
//                   (lag at most 0.3 s); a scheduler that only queues never catches up.
const fs = require('fs')
const path = require('path')
const { io } = require('socket.io-client')
const { exportCommit, startServer } = require('./helpers/export-server.cjs')

const COMMIT = process.env.HH_COMMIT || 'HEAD'
const PORT = Number(process.env.CHECK_VOICE_PORT || 3597)
const { dir, sha } = exportCommit(COMMIT)
console.log(`commit ${sha} exported to ${dir}`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let failed = 0
const report = (ok, id, text) => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${text}`) }

async function audience() {
    const srv = await startServer(dir, PORT)
    const mk = () => new Promise((resolve, reject) => {
        const s = io(`http://127.0.0.1:${PORT}`, { transports: ['websocket'], forceNew: true, reconnection: false })
        s.log = []
        s.onAny((t, d) => s.log.push({ t, d }))
        s.on('connect', () => resolve(s)); s.on('connect_error', reject)
        setTimeout(() => reject(new Error('connect timeout')), 5000)
    })
    try {
        const [a, b, c] = [await mk(), await mk(), await mk()]
        a.emit('createLobby', {})
        await sleep(200)
        const code = a.log.find((e) => e.t === 'lobbyCreated').d.code
        b.emit('joinLobby', { code }); c.emit('joinLobby', { code })
        await sleep(200)
        // ids of the players in the order they joined; A has no direct connection to B only
        const bPid = a.log.filter((e) => e.d && Array.isArray(e.d.players)).pop().d.players.find((p) => p.slot === 1)?.id
        a.emit('startGame', {})
        await sleep(800)
        a.emit('voiceData', Buffer.alloc(3200, 1), [bPid])
        await sleep(300)
        const gotB = b.log.some((e) => e.t === 'voiceData')
        const gotC = c.log.some((e) => e.t === 'voiceData')
        report(gotB && !gotC, 'VOICE-AUDIENCE', `relay chunk from A: B received ${gotB}, C (WebRTC link, no relay needed) received ${gotC}`)
        for (const s of [a, b, c]) s.disconnect()
    } finally { srv.kill() }
}

// the playback scheduler of VoiceChat._playRelayChunk, with a stubbed audio context
function skip() {
    const noop = () => {}
    globalThis.document = { addEventListener: noop, removeEventListener: noop, getElementById: () => null, createElement: () => ({}) }
    globalThis.window = { addEventListener: noop, removeEventListener: noop }
    const src = fs.readFileSync(path.join(dir, 'src', 'voice.js'), 'utf8').replace(/^export /gm, '').replace(/import\.meta\.env/g, '({})')
    const VoiceChat = new Function(src + '\nreturn VoiceChat')()
    const v = new VoiceChat({ on: noop, emit: noop, off: noop }, null)
    const starts = []
    const ctx = {
        state: 'running', currentTime: 0,
        createBuffer: (ch, len, rate) => ({ duration: len / rate, getChannelData: () => new Float32Array(len) }),
        createBufferSource: () => ({ connect: noop, buffer: null, start(t) { starts.push(t) } }),
    }
    v._getAudioContext = () => ctx
    v._ensureGraph = () => ({ panner: {} })
    v._webrtcLive = new Set()
    const chunk = new Int16Array(3200)      // 0.2 s at 16 kHz
    let lagMax = 0
    for (let i = 0; i < 100; i++) {         // a chunk every 100 ms of audio time, for 10 s
        ctx.currentTime = i * 0.1
        v._playRelayChunk('peer', chunk)
        lagMax = Math.max(lagMax, starts[starts.length - 1] - ctx.currentTime)
    }
    const lastLag = starts[starts.length - 1] - ctx.currentTime
    report(lastLag <= 0.3 && lagMax <= 0.3, 'VOICE-SKIP',
        `chunks 100 ms apart, 200 ms long, 10 s: lag at the end ${lastLag.toFixed(2)} s, largest lag ${lagMax.toFixed(2)} s (limit 0.3 s)`)
}

;(async () => {
    try {
        skip()
        await audience()
    } catch (e) { console.log('CRASH', e.message); failed++ }
    process.exit(failed ? 1 : 0)
})()
