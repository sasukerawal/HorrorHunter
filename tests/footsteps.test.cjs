// tests/footsteps.test.cjs: no footstep for a player who stands still, hides, or whose position is not sent.
// Reads AudioSystem from src/audio.js of a clean export (HH_COMMIT, default HEAD); the playback calls are counted,
// not played. 60 frames a second for 20 s. Controls: a walking player and a walking peer do make steps.
const fs = require('fs')
const path = require('path')
const { exportCommit } = require('./helpers/export-server.cjs')

const COMMIT = process.env.HH_COMMIT || 'HEAD'
const { dir, sha } = exportCommit(COMMIT)
console.log(`commit ${sha} exported to ${dir}`)
let src = fs.readFileSync(path.join(dir, 'src', 'audio.js'), 'utf8')
src = src.replace(/^export /gm, '')
const AudioSystem = new Function(src + '\nreturn AudioSystem')()

function run({ localSpeed, peerDist, peerSpeed }) {
    const a = new AudioSystem()
    a.enabled = true
    a.ctx = { currentTime: 0 }   // the clock that update() reads
    let local = 0, peer = 0
    a.playFootstep = () => { local++ }
    a.playPeerFootstep = () => { peer++ }
    a.playHeartbeat = () => {}
    for (let f = 0; f < 60 * 20; f++) a.update(1 / 60, 0.3, localSpeed > 0, 75, peerDist, true, localSpeed, peerSpeed)
    return { local, peer }
}

const rows = [
    ['FOOT-STILL', 'standing still (speed 0), no peer', run({ localSpeed: 0, peerDist: Infinity, peerSpeed: null })],
    ['FOOT-HIDE', 'hiding: main.js passes speed 0 for the local player; peer 5 m away and hidden (peer speed 0)', run({ localSpeed: 0, peerDist: 5, peerSpeed: 0 })],
    ['FOOT-NOTSENT', 'peer not sent: peer speed 0 (main.js peerSpeedOut), peer 5 m away', run({ localSpeed: 0, peerDist: 5, peerSpeed: 0 })],
    ['FOOT-CTRL-WALK', 'control: local player walks 4 m/s (must step)', run({ localSpeed: 4, peerDist: Infinity, peerSpeed: null })],
    ['FOOT-CTRL-PEER', 'control: peer walks 4 m/s 5 m away (must step)', run({ localSpeed: 0, peerDist: 5, peerSpeed: 4 })],
]
let failed = 0
for (const [id, text, r] of rows) {
    const control = id.startsWith('FOOT-CTRL')
    const ok = control ? (id === 'FOOT-CTRL-WALK' ? r.local > 0 : r.peer > 0) : (r.local === 0 && r.peer === 0)
    if (!ok) failed++
    console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${text}: local steps ${r.local}, peer steps ${r.peer}`)
}
process.exitCode = failed ? 1 : 0
