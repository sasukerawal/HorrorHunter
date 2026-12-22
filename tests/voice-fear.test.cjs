// tests/voice-fear.test.cjs: voice fear rises from loud speech with V not held, in push-to-talk and in the default mode.
// Reads VoiceChat from src/voice.js of a clean export (HH_COMMIT, default HEAD). The mic analyser is stubbed:
// loud speech (sustained) and silence as the control. No browser, no microphone.
const fs = require('fs')
const path = require('path')
const { exportCommit } = require('./helpers/export-server.cjs')

const COMMIT = process.env.HH_COMMIT || 'HEAD'
const { dir, sha } = exportCommit(COMMIT)
console.log(`commit ${sha} exported to ${dir}`)
// import.meta.env (TURN settings) is replaced by an empty object: the fear logic does not use it
const src = fs.readFileSync(path.join(dir, 'src', 'voice.js'), 'utf8').replace(/^export /gm, '').replace(/import\.meta\.env/g, '({})')
// no DOM in Node: the constructor only attaches listeners, so no-op stubs are enough
const noop = () => {}
globalThis.document = { addEventListener: noop, removeEventListener: noop, getElementById: () => null, createElement: () => ({}) }
globalThis.window = { addEventListener: noop, removeEventListener: noop }
const VoiceChat = new Function(src + '\nreturn VoiceChat')()

function fearAfter({ pushToTalk, level }) {
    const socket = { on() {}, emit() {}, off() {} }
    const v = new VoiceChat(socket, null)
    v.role = 'hunter'             // no panic events; the fear value does not depend on role
    v._pushToTalk = pushToTalk
    v._pttHeld = false            // V is not held
    v.localStream = null
    const data = new Uint8Array(1024)
    v.analyser = { getByteTimeDomainData(arr) { arr.fill(level) } }
    v.analyserData = data
    v._getAudioContext = () => ({ state: 'running' })
    for (let i = 0; i < 100; i++) v._updateMicLevel(0.1)
    return v.getVoiceFear()
}

// byte 200 is +0.56 full-scale, a loud sustained voice; 128 is silence
const rows = [
    ['VFEAR-PTT', 'push-to-talk on, V not held, loud speech for 10 s', fearAfter({ pushToTalk: true, level: 200 }), 0.3, true],
    ['VFEAR-DEFAULT', 'default (voice on, no V), loud speech for 10 s', fearAfter({ pushToTalk: false, level: 200 }), 0.3, true],
    ['VFEAR-SILENCE', 'control: silence for 10 s stays low', fearAfter({ pushToTalk: false, level: 128 }), 0.05, false],
]
let failed = 0
for (const [id, text, f, limit, above] of rows) {
    const ok = above ? f > limit : f <= limit
    if (!ok) failed++
    console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${text}: voice fear ${f.toFixed(3)} (${above ? 'needs above' : 'needs at most'} ${limit})`)
}
process.exitCode = failed ? 1 : 0
