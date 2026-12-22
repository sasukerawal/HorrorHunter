// src/net.js against the real session server, with delay, jitter and packet bunching on the inbound path.
// Run: node --test tests/net.test.mjs   (about 1 min)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import http from 'node:http'
import { Server } from 'socket.io'
import { io as connect } from 'socket.io-client'
import { createNet } from '../src/net.js'

const require = createRequire(import.meta.url)
const { attachSession } = require('../server/session.cjs')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (fn, ms = 2000) => { const end = Date.now() + ms; while (!fn() && Date.now() < end) await sleep(10) }

// Inbound messages arrive late: fixed delay, jitter, and optionally bunched into bursts.
// Order is kept (a websocket never reorders). Uplink is not delayed.
class Link {
    constructor(real, { delay = 0, jitter = 0, bunch = 0 }) {
        Object.assign(this, { real, delay, jitter, bunch, last: 0 })
    }
    onAny(fn) { this.real.onAny((type, data) => this.later(() => fn(type, data))) }
    on(ev, fn) { this.real.on(ev, fn) }
    emit(type, data) { this.real.emit(type, data) }
    connect() { this.real.connect() }
    disconnect() { this.real.disconnect() }
    get connected() { return this.real.connected }
    later(fn) {
        let at = Date.now() + this.delay + (Math.random() * 2 - 1) * this.jitter
        if (this.bunch) at = Math.ceil(at / this.bunch) * this.bunch   // releases land on the same tick: bursts
        at = Math.max(at, this.last)
        this.last = at
        setTimeout(fn, Math.max(0, at - Date.now()))
    }
}

function memoryStorage() {
    const m = new Map()
    return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }
}

async function world(n, network) {
    const srv = http.createServer()
    const io = new Server(srv)
    const s = attachSession(io, { seed: 11, log: () => {} })   // real time: the server uses Date.now
    await new Promise((r) => srv.listen(0, r))
    const url = `http://localhost:${srv.address().port}`
    const nets = []
    const raws = []
    for (let i = 0; i < n; i++) {
        const raw = connect(url, { transports: ['websocket'], forceNew: true, reconnection: false })
        raws.push(raw)
        await new Promise((r) => raw.on('connect', r))
        const link = new Link(raw, network)
        nets.push(createNet({ socket: link, storage: memoryStorage() }))
    }
    const close = async () => {
        for (const r of raws) r.close()
        s.close()
        io.close()
        await new Promise((r) => srv.close(r))
    }
    return { s, nets, raws, close }
}

// Lobby, start, and wait until every client has its own id and the match has started
async function startMatch(w) {
    w.nets[0].createLobby('lab')
    await until(() => w.nets[0].match.code)
    for (const n of w.nets.slice(1)) n.joinLobby(w.nets[0].match.code)
    await until(() => w.nets.every((n) => n.match.pid))
    w.nets[0].startGame()
    await until(() => w.nets.every((n) => n.match.you))
    for (const n of w.nets) n.ready()   // loading ends when everyone has the map
    await until(() => w.nets.every((n) => n.match.startedAt !== null))
    const lobby = w.s.getLobby(w.nets[0].match.code)
    return { lobby, match: lobby.match, code: lobby.code }
}

// Walk the walker: a velocity profile along x, a move report every 50 ms, truth recorded on the server
async function drive(w, { walkerIdx, profile, seconds, onTick }) {
    const net = w.nets[walkerIdx]
    const lobby = w.s.getLobby(net.match.code)
    const pid = net.match.pid
    const truth = []
    const start = lobby.match.players.get(pid)
    let x = start.x
    const z = start.z
    const t0 = Date.now()
    let stopped = false
    const truthTimer = setInterval(() => {
        const p = lobby.match.players.get(pid)
        truth.push({ t: Date.now(), x: p.x, z: p.z, phasing: p.phasingUntil > Date.now() })
    }, 10)
    const moveTimer = setInterval(() => {
        const t = (Date.now() - t0) / 1000
        if (t >= seconds) { stopped = true; return }
        x += profile(t) * 0.05
        net.move(x, z, 0)
        if (onTick) onTick(t, net)
    }, 50)
    while (!stopped) await sleep(20)
    clearInterval(moveTimer)
    await sleep(50)
    clearInterval(truthTimer)
    return { truth, t0 }
}

// Truth at a server time, by interpolating the recorded positions
function truthAt(truth, t) {
    if (truth.length === 0) return null
    if (t <= truth[0].t) return truth[0]
    const last = truth[truth.length - 1]
    if (t >= last.t) return last
    let i = 0
    while (i < truth.length - 2 && truth[i + 1].t < t) i++
    const a = truth[i]
    const b = truth[i + 1]
    const f = (t - a.t) / ((b.t - a.t) || 1)
    return { x: a.x + (b.x - a.x) * f, z: a.z + (b.z - a.z) * f }
}

// The observer draws the walker every frame; compare with where the walker really was at the same moment
async function observe(w, walkerPid, observerIdx, { profile, seconds, onTick }) {
    const obs = w.nets[observerIdx]
    const frames = []
    const deniedBy = w.nets[1 - observerIdx]
    let denied = 0
    const offDenied = deniedBy.on('denied', () => { denied++ })
    const frameTimer = setInterval(() => {
        const t = Date.now()
        const pose = obs.peerPose(walkerPid, t)
        // the delay this frame was drawn with: it ramps up when the connection is bunched, so read it per frame
        if (pose) frames.push({ t, x: pose.x, z: pose.z, phasing: pose.phasing, mode: pose.mode, rd: obs.renderDelay(walkerPid) })
    }, 16)
    const { truth } = await drive(w, { walkerIdx: 1 - observerIdx, profile, seconds, onTick })
    clearInterval(frameTimer)
    offDenied()
    // error at the moment each frame was drawn: the truth at the server time the frame shows
    const errors = []
    const jumps = []
    for (let i = 0; i < frames.length; i++) {
        const f = frames[i]
        const rt = obs.serverNow(f.t) - f.rd
        const tr = truthAt(truth, rt)
        if (tr && f.mode === 'interp') errors.push(Math.hypot(f.x - tr.x, f.z - tr.z))
        if (i > 0) jumps.push(Math.hypot(f.x - frames[i - 1].x, f.z - frames[i - 1].z))
    }
    return { errors, jumps, frames, denied }
}

const mean = (a) => a.reduce((s, v) => s + v, 0) / (a.length || 1)
const max = (a) => a.reduce((m, v) => Math.max(m, v), 0)

// Honest walking at 5 m/s back and forth (sine), and a dash of 12 m/s for 0.3 s after a still second
const walk = (t) => 5 * Math.cos(2.5 * t)
const dash = (t) => (t > 1 && t < 1.3 ? 12 : 0)

const NETWORKS = {
    'delay 50 ms, jitter 20': { delay: 50, jitter: 20 },
    'delay 150 ms, jitter 50': { delay: 150, jitter: 50 },
    'delay 300 ms, bunched every 300 ms': { delay: 300, bunch: 300 },
}

for (const [label, network] of Object.entries(NETWORKS)) {
    test(`honest walk at 5 m/s stays smooth and close to the truth (${label})`, async () => {
        const w = await world(2, network)
        try {
            const { match } = await startMatch(w)
            const hunter = match.hunterId
            const observerIdx = w.nets.findIndex((n) => n.match.pid === hunter)
            const walkerIdx = 1 - observerIdx
            const walker = w.nets[walkerIdx].match.pid
            // put both on open floor, the walker 2 m from the observer
            const room = { x: -11, z: -16 }
            match.players.get(hunter).x = room.x - 3; match.players.get(hunter).z = room.z; match.players.get(hunter).room = 'specimen-store'
            const wp = match.players.get(walker)
            wp.x = room.x; wp.z = room.z; wp.room = 'specimen-store'; wp.history = [{ t: Date.now(), x: room.x, z: room.z }]; wp.bank = 0; wp.bankAt = Date.now() - 5000
            const r = await observe(w, walker, observerIdx, { profile: walk, seconds: 3 })
            assert.ok(r.errors.length > 20, `frames drawn from the interpolation: ${r.errors.length}`)
            assert.ok(mean(r.errors) < 0.25, `mean error ${mean(r.errors).toFixed(2)} m`)
            assert.ok(max(r.errors) < 0.9, `max error ${max(r.errors).toFixed(2)} m`)
            assert.ok(max(r.jumps) < 0.5, `largest frame-to-frame jump ${max(r.jumps).toFixed(2)} m`)
            assert.equal(w.nets[walkerIdx].stats.corrections, 0, 'no false corrections for an honest walk')
            assert.equal(r.denied, 0, 'no action refused')
            console.log(`  [${label}] walk: mean error ${mean(r.errors).toFixed(3)} m, max ${max(r.errors).toFixed(3)} m, largest frame jump ${max(r.jumps).toFixed(3)} m, render delay ${w.nets[observerIdx].renderDelay(walker)} ms`)
        } finally { await w.close() }
    })

    test(`honest dash (12 m/s for 0.3 s) gives no correction and no jump (${label})`, async () => {
        const w = await world(2, network)
        try {
            const { match } = await startMatch(w)
            const hunter = match.hunterId
            const observerIdx = w.nets.findIndex((n) => n.match.pid === hunter)
            const walkerIdx = 1 - observerIdx
            const walker = w.nets[walkerIdx].match.pid
            match.players.get(hunter).x = -14; match.players.get(hunter).z = -16; match.players.get(hunter).room = 'specimen-store'
            const wp = match.players.get(walker)
            wp.x = -11; wp.z = -16; wp.room = 'specimen-store'; wp.history = [{ t: Date.now(), x: -11, z: -16 }]; wp.bank = 0; wp.bankAt = Date.now() - 5000
            const r = await observe(w, walker, observerIdx, { profile: dash, seconds: 2.5 })
            assert.equal(w.nets[walkerIdx].stats.corrections, 0, 'a dash is legal: no correction')
            assert.equal(r.denied, 0, 'no action refused')
            console.log(`  [${label}] dash: largest frame jump ${max(r.jumps).toFixed(3)} m, max error ${max(r.errors).toFixed(3)} m`)
            assert.equal(w.nets[walkerIdx].stats.snaps, 0, 'no snap for our own player')
            assert.ok(max(r.jumps) < 0.9, `largest jump ${max(r.jumps).toFixed(2)} m during a 12 m/s dash`)
            assert.ok(max(r.errors) < 1.2, `max error ${max(r.errors).toFixed(2)} m`)
        } finally { await w.close() }
    })
}

test('honest phase: the observer sees phasing: true while it lasts, with no correction for the walker', async () => {
    const w = await world(2, NETWORKS['delay 50 ms, jitter 20'])
    try {
        const { match } = await startMatch(w)
        const hunter = match.hunterId
        const observerIdx = w.nets.findIndex((n) => n.match.pid === hunter)
        const walkerIdx = 1 - observerIdx
        const walker = w.nets[walkerIdx].match.pid
        match.players.get(hunter).x = -14; match.players.get(hunter).z = -16; match.players.get(hunter).room = 'specimen-store'
        const wp = match.players.get(walker)
        wp.x = -11; wp.z = -16; wp.room = 'specimen-store'; wp.history = [{ t: Date.now(), x: -11, z: -16 }]; wp.bank = 0; wp.bankAt = Date.now() - 5000
        // the phase is asked for on the first tick at or after 0.5 s: under load the ticks are 50-70 ms apart,
        // so a window around 0.5 s could be skipped and the phase never asked for
        let asked = false
        const r = await observe(w, walker, observerIdx, {
            profile: walk,
            seconds: 2.5,
            onTick: (t, net) => { if (!asked && t >= 0.5) { asked = true; net.phase() } },
        })
        assert.ok(asked, 'the phase was asked for')
        assert.equal(r.denied, 0, 'the server refused no action')
        const phasing = r.frames.filter((f) => f.phasing).length
        assert.ok(phasing > 20, `phasing frames seen by the observer: ${phasing}`)
        assert.equal(w.nets[walkerIdx].stats.corrections, 0, 'a phase move is legal: no correction')
    } finally { await w.close() }
})

test('the hidden-prey roster and peerLost look the same to the hunter (no marking)', async () => {
    const w = await world(3, { delay: 20, jitter: 5 })
    try {
        const { match } = await startMatch(w)
        const hunterIdx = w.nets.findIndex((n) => n.match.pid === match.hunterId)
        const hunterNet = w.nets[hunterIdx]
        const preyNet = w.nets[(hunterIdx + 1) % 3]
        const prey = preyNet.match.pid
        const lab = require("../shared/maps/lab.json")
        const hr = lab.rooms.find((r) => r.id === "specimen-store")
        const far = lab.rooms.find((r) => Math.hypot(r.x - hr.x, r.z - hr.z) > 17 && match._sightBlocked(r.x, r.z, hr.x, hr.z))
        match.players.get(match.hunterId).x = hr.x; match.players.get(match.hunterId).z = hr.z; match.players.get(match.hunterId).room = "specimen-store"
        match.players.get(prey).x = far.x; match.players.get(prey).z = far.z; match.players.get(prey).room = far.id
        await until(() => hunterNet.match.players.has(prey))
        const roster = hunterNet.match.players.get(prey)
        assert.ok(roster, 'every prey stays in the roster')
        assert.equal(roster.hidden, undefined)
        await sleep(800)   // the 300 ms grace, then peerLost
        assert.equal(hunterNet.shownPeers().includes(prey), false, 'nothing shown for a prey the hunter cannot see')
    } finally { await w.close() }
})

test('rejoin: after a dropped connection the same player comes back with the stored token', async () => {
    const w = await world(2, { delay: 10, jitter: 0 })
    try {
        const { match } = await startMatch(w)
        const preyIdx = w.nets.findIndex((n) => n.match.pid !== match.hunterId)
        const before = w.nets[preyIdx].match.pid
        w.nets[preyIdx].stats.rejoins = 0
        w.raws[preyIdx].disconnect()
        await sleep(50)
        w.raws[preyIdx].connect()
        const code = w.nets[0].match.code
        await until(() => w.nets[preyIdx].stats.rejoins === 1 && w.s.getLobby(code).players.every((p) => p.socketId))
        assert.equal(w.nets[preyIdx].match.pid, before, 'the same player id')
        assert.equal(w.s.getLobby(code).players.filter((p) => p.socketId).length, 2)
    } finally { await w.close() }
})

test('jump and head pitch: the pose is interpolated between two batches (lift in cm, rx in degrees)', () => {
    let clock = 1000   // arrival clock: the batches are delivered when their server time says they were sent
    const sent = []
    const handlers = []
    const socket = {
        connected: false,
        onAny: (fn) => handlers.push(fn),
        on: () => {},
        emit: (type, data) => sent.push([type, data]),
        connect: () => {},
        disconnect: () => {},
    }
    const net = createNet({ socket, storage: memoryStorage(), now: () => clock })
    const deliver = (type, data) => handlers.forEach((fn) => fn(type, data))
    deliver('lobbyUpdate', {
        code: 'ABCDEF', map: 'hospital', host: 'a', state: 'ingame',
        players: [{ id: 'a', slot: 0, connected: true }, { id: 'b', slot: 1, connected: true }],
    })
    // b jumps: lift 0 at 1000 ms, 100 cm at 1100 ms; head pitch -10 then 20 degrees
    deliver('peers', { at: 1000, p: [[1, 0, 0, 0, 0, 1, 0, -10]] })
    clock = 1100
    deliver('peers', { at: 1100, p: [[1, 0, 0, 0, 0, 1, 100, 20]] })
    // render times scan the gap between the two batches: some pose is an interpolation, lift and pitch between the ends
    const seen = []
    for (let t = 1100; t <= 1300; t += 10) {
        clock = t
        const pose = net.peerPose('b', t)
        if (pose && pose.mode === 'interp') seen.push(pose)
    }
    assert.ok(seen.some((p) => p.lift > 5 && p.lift < 95), 'a lift between 0 and 100 cm is drawn')
    assert.ok(seen.some((p) => p.rx > 0 && p.rx < 20), 'a head pitch between -10 and 20 degrees is drawn')
    assert.ok(seen.every((p) => p.lift >= 0 && p.lift <= 100))
})
