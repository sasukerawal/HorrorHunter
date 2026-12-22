// tests/soak.cjs — load test: LOBBIES lobbies of PLAYERS fake players each, MINUTES long, against a real server process.
// Run: node tests/soak.cjs            (defaults: 20 lobbies, 8 players, 5 minutes)
//      SOAK_MINUTES=0.5 SOAK_LOBBIES=4 node tests/soak.cjs   (quick check)
// Fake players are honest by default (tests/helpers/honest-walk.cjs): they walk where the map allows, at the speeds
// of src/player.js, adopt the server's position after a correction, and jump only from the ground and not in a vent.
//   SOAK_DELAY_MS=300     uplink delay for every move
//   SOAK_BUNCH_MS=100     moves leave on this grid (bunched packets)
//   SOAK_STALL_MS=100 SOAK_STALL_EVERY_MS=5000   the server's event loop is blocked for SOAK_STALL_MS now and then
//   SOAK_CYCLE_MIN / SOAK_CLOSE_MIN       match restarts, then all lobbies closed
// The server process reports its memory, CPU share, event-loop delay and correction tally (tests/helpers/soak-monitor.cjs).
const path = require('node:path')
const fs = require('node:fs')
const { spawn } = require('node:child_process')
const { io } = require('socket.io-client')
const { Match } = require('../server/match.cjs')
const { HonestWalker, cheatFor } = require('./helpers/honest-walk.cjs')
// SOAK_CHEAT=<kind>: the first prey of every lobby cheats (kinds: see tests/helpers/honest-walk.cjs KIND)
// SOAK_FEAR=random: honest prey claim random fear (off by default: the speed allowance counts server-known fear only)
const CHEAT = process.env.SOAK_CHEAT || null
const FEAR_RANDOM = process.env.SOAK_FEAR === 'random'

const ROOT = path.join(__dirname, '..')
const LOBBIES = Number(process.env.SOAK_LOBBIES || 20)
const PLAYERS = Number(process.env.SOAK_PLAYERS || 8)
const MINUTES = Number(process.env.SOAK_MINUTES || 5)
const PORT = Number(process.env.SOAK_PORT || 3900)
const CYCLE_MIN = Number(process.env.SOAK_CYCLE_MIN || 0)   // 0 = no restarts
const CLOSE_MIN = Number(process.env.SOAK_CLOSE_MIN || 0)   // minutes with every lobby closed, after the run
const DELAY_MS = Number(process.env.SOAK_DELAY_MS || 0)
const BUNCH_MS = Number(process.env.SOAK_BUNCH_MS || 0)
const MOVE_MS = 50          // a position report every 50 ms per player
const FEAR_MS = 2000        // prey update fear every 2 s
const MAP_NAME = process.env.SOAK_MAP || 'hospital'
const OUT = process.env.SOAK_OUT || null
const GC_FILE = process.env.SOAK_GC && OUT ? OUT + '.gcflag' : null   // SOAK_GC=1: collect after the closed wait
const MAP = require(path.join(ROOT, 'shared', 'maps', `${MAP_NAME}.json`))

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
// the epoch a player sends: its own, or a cheat's always-old or made-up future one
function epochFor(p) {
    const mode = p.cheat && p.cheat.epoch
    if (mode === 'stale') return 0
    if (mode === 'future') return 1e6
    return p.ep
}
const url = `http://127.0.0.1:${PORT}`

function startServer() {
    const env = {
        ...process.env,
        PORT: String(PORT),
        ALLOWED_ORIGINS: 'https://example.test',
        SOAK_EVERY_MS: process.env.SOAK_EVERY_MS || '10000',
    }
    const proc = spawn(process.execPath, [...(GC_FILE ? ['--expose-gc'] : []), '-r', path.join(ROOT, 'tests', 'helpers', 'soak-monitor.cjs'), path.join(ROOT, 'server', 'index.cjs')], {
        cwd: ROOT,
        env: GC_FILE ? { ...env, SOAK_GC_FILE: GC_FILE } : env,
        stdio: ['ignore', 'pipe', 'pipe'],
    })
    proc.samples = []
    proc.log = ''
    const onChunk = (chunk) => {
        const text = chunk.toString()
        proc.log += text
        for (const line of text.split('\n')) {
            if (line.startsWith('SOAK ')) proc.samples.push(JSON.parse(line.slice(5)))
        }
    }
    proc.stdout.on('data', onChunk)
    proc.stderr.on('data', onChunk)
    proc.exited = new Promise((resolve) => proc.once('exit', resolve))
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('server did not start: ' + proc.log)), 8000)
        const check = () => {
            if (proc.log.includes(`running on :${PORT}`)) { clearTimeout(timer); resolve(proc) } else setTimeout(check, 50)
        }
        check()
    })
}

function connect() {
    return new Promise((resolve, reject) => {
        const sock = io(url, { transports: ['websocket'], forceNew: true, reconnection: false, timeout: 5000 })
        sock.once('connect', () => resolve(sock))
        sock.once('connect_error', reject)
    })
}

const once = (sock, event) => new Promise((resolve) => sock.once(event, resolve))

// seeded random, so a run can be repeated
function rngFrom(seed) {
    let s = seed >>> 0 || 1
    return () => {
        s ^= s << 13; s >>>= 0
        s ^= s >>> 17
        s ^= s << 5; s >>>= 0
        return s / 4294967296
    }
}

async function buildLobby(stats, seed) {
    const players = []
    const host = await connect()
    players.push(host)
    host.emit('createLobby', { map: MAP_NAME })
    const created = await once(host, 'lobbyCreated')
    for (let i = 1; i < PLAYERS; i++) {
        const s = await connect()
        players.push(s)
        s.emit('joinLobby', { code: created.code })
        await once(s, 'lobbyJoined')
    }
    const spawned = players.map((s) => once(s, 'spawned'))
    host.emit('startGame', {})
    const spawns = await Promise.all(spawned)
    for (const p of players) p.emit('ready', {})   // loading ends: the map is built
    stats.started++
    // the geometry the honest clients walk on: a match on the same map, never started
    const geo = new Match({ map: MAP, players: players.map((_, i) => 'p' + i), hunterId: 'p0', seed })
    const rng = rngFrom(seed * 7919 + 1)
    let cheated = false
    return players.map((sock, i) => {
        const role = spawns[i].role
        const cheatKind = CHEAT && role === 'prey' && !cheated ? CHEAT : null
        if (cheatKind) cheated = true
        const spec = cheatKind ? cheatFor(cheatKind) : null
        return {
            sock,
            role,
            cheat: spec,
            walker: new HonestWalker(geo, MAP, role, { x: spawns[i].x, z: spawns[i].z }, rng, spec ? spec.cheat : null),
            sentLift: 0,
            lastSend: 0,
            seq: 0,
            ep: 0,
            out: [],
            outTimer: null,
        }
    })
}

// uplink: delay each move, and put them on a grid (bunched packets), keeping the order
function sendMove(p, data, stats) {
    stats.outbound++
    if (DELAY_MS === 0 && BUNCH_MS === 0) { p.sock.emit('playerMove', data); return }
    let at = Date.now() + DELAY_MS
    if (BUNCH_MS > 0) at = Math.ceil(at / BUNCH_MS) * BUNCH_MS
    at = Math.max(at, p.lastSend)
    p.lastSend = at
    // one FIFO per player: a network does not reorder, so the packets leave in the order they were made
    p.out.push({ at, data })
    flushOut(p)
}

function flushOut(p) {
    const now = Date.now()
    while (p.out.length && p.out[0].at <= now) p.sock.emit('playerMove', p.out.shift().data)
    if (p.out.length && !p.outTimer) {
        p.outTimer = setTimeout(() => { p.outTimer = null; flushOut(p) }, Math.max(0, p.out[0].at - now))
    }
}

async function main() {
    const stats = {
        started: 0, errors: 0, inbound: 0, outbound: 0, disconnects: 0, cycles: 0,
        corrections: 0, correctionsOver03m: 0, correctionsWhileJumping: 0, correctionsOver03mNote: '',
    }
    const marks = []
    const proc = await startServer()
    const t0 = Date.now()
    const mark = (name) => marks.push({ name, t: Date.now() })
    mark('start')
    console.log(`server up on :${PORT} (pid ${proc.pid}); ${LOBBIES} lobbies x ${PLAYERS} players for ${MINUTES} min, cycle ${CYCLE_MIN || 'none'} min, then close ${CLOSE_MIN} min; delay ${DELAY_MS} ms, bunch ${BUNCH_MS} ms`)

    let lobbies = []
    let timers = []
    let seedNo = 1
    const openAll = async () => {
        lobbies = []
        for (let i = 0; i < LOBBIES; i++) {
            try {
                lobbies.push(await buildLobby(stats, seedNo++))
            } catch (err) {
                stats.errors++
                console.log('lobby ' + i + ' failed: ' + err.message)
            }
        }
        for (const lobby of lobbies) {
            for (const p of lobby) {
                p.sock.onAny(() => { stats.inbound++ })
                p.sock.on('disconnect', () => { stats.disconnects++ })
                p.sock.on('correction', (d) => {
                    stats.corrections++
                    // how far the server's position is from ours, before we adopt it
                    const dev = Math.hypot(p.walker.x - d.x, p.walker.z - d.z)
                    if (dev > 0.3) stats.correctionsOver03m++
                    if (p.sentLift > 0) stats.correctionsWhileJumping++
                    if (p.cheat) stats.cheaterCorrections = (stats.cheaterCorrections || 0) + 1
                    p.ep = d.ep ?? p.ep   // reports from now on carry the new epoch
                    p.walker.adopt(d.x, d.z)
                })
                timers.push(setInterval(() => {
                    const pos = p.walker.step(Date.now())
                    p.sentLift = pos.lift
                    // t: the client clock at this step; seq and dash are for the server diagnostics only
                    sendMove(p, { x: pos.x, z: pos.z, ry: pos.ry, lift: pos.lift, rx: pos.rx, t: Date.now(), seq: ++p.seq, dash: p.walker.dashing ? 1 : 0, ep: epochFor(p) }, stats)
                }, MOVE_MS))
                if (p.role === 'prey') {
                    timers.push(setInterval(() => {
                        const v = p.cheat && p.cheat.claimFear !== undefined ? p.cheat.claimFear : FEAR_RANDOM ? Math.random() * 0.5 : 0
                        p.walker.fear = v
                        p.sock.emit('fearUpdate', { value: v })
                    }, FEAR_MS))
                }
            }
        }
    }
    const closeAll = () => {
        for (const t of timers) clearInterval(t)
        timers = []
        for (const lobby of lobbies) for (const p of lobby) p.sock.disconnect()
        lobbies = []
    }

    await openAll()
    console.log(`started ${stats.started} lobbies`)
    const endAt = Date.now() + MINUTES * 60 * 1000
    const progress = setInterval(() => {
        const left = Math.max(0, Math.round((endAt - Date.now()) / 1000))
        console.log(`  ${left}s left: cycles ${stats.cycles}, inbound ${stats.inbound}, outbound ${stats.outbound}, disconnects ${stats.disconnects}, corrections ${stats.corrections}`)
    }, 30000)
    let nextCycle = CYCLE_MIN > 0 ? Date.now() + CYCLE_MIN * 60000 : Infinity
    while (Date.now() < endAt) {
        const wait = Math.min(endAt, nextCycle) - Date.now()
        await sleep(Math.max(0, wait))
        if (Date.now() >= endAt) break
        // matches end and new ones start
        closeAll()
        stats.cycles++
        mark('cycle ' + stats.cycles)
        await sleep(1000)
        stats.started = 0
        await openAll()
        console.log(`cycle ${stats.cycles}: ${stats.started} lobbies started again`)
        nextCycle = Date.now() + CYCLE_MIN * 60000
    }
    clearInterval(progress)
    closeAll()
    mark('all lobbies closed')
    console.log('all lobbies closed; waiting ' + CLOSE_MIN + ' min')
    await sleep(CLOSE_MIN * 60000)
    mark('after closing')
    if (GC_FILE) {
        fs.writeFileSync(GC_FILE, '')
        await sleep(2000)   // the server runs global.gc() and logs before and after
        mark('after global.gc')
    }

    // the server still answers after the run
    let alive = false
    try {
        const probe = await connect()
        probe.emit('createLobby', {})
        alive = typeof (await once(probe, 'lobbyCreated')).code === 'string'
        probe.disconnect()
    } catch (err) {
        alive = false
    }
    proc.kill()
    await proc.exited

    const s = proc.samples
    const pick = (key, fn) => (s.length ? fn(s.map((x) => x[key])) : null)
    const at = (ms) => {
        let best = null
        for (const x of s) if (best === null || Math.abs(x.t - ms) < Math.abs(best.t - ms)) best = x
        return best ? { rssMB: best.rssMB, heapMB: best.heapMB, cpuPct: best.cpuPct, loopMaxMs: best.loopMaxMs, minutes: +((best.t - t0) / 60000).toFixed(1) } : null
    }
    const memoryAtMarks = marks.map((m) => ({ mark: m.name, ...at(m.t) }))
    const last = s.length ? s[s.length - 1] : null
    const summary = {
        lobbiesPerCycle: LOBBIES,
        playersPerLobby: PLAYERS,
        minutes: MINUTES,
        cycleMinutes: CYCLE_MIN,
        closeMinutes: CLOSE_MIN,
        delayMs: DELAY_MS,
        bunchMs: BUNCH_MS,
        stallMs: process.env.SOAK_STALL_MS || 0,
        cycles: stats.cycles,
        samples: s.length,
        serverAlive: alive,
        connectErrors: stats.errors,
        clientInbound: stats.inbound,
        clientOutbound: stats.outbound,
        clientCorrections: stats.corrections,
        clientCorrectionsOver03m: stats.correctionsOver03m,
        cheat: CHEAT,
        cheaterCorrections: stats.cheaterCorrections || 0,
        clientCorrectionsWhileJumping: stats.correctionsWhileJumping,
        serverCorrectionsByReason: last ? last.corrections : null,
        memoryAtMarks,
        rssMB: { first: pick('rssMB', (a) => a[0]), max: pick('rssMB', (a) => Math.max(...a)), last: pick('rssMB', (a) => a[a.length - 1]) },
        heapMB: { first: pick('heapMB', (a) => a[0]), max: pick('heapMB', (a) => Math.max(...a)), last: pick('heapMB', (a) => a[a.length - 1]) },
        cpuPct: { avg: pick('cpuPct', (a) => +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(1)), max: pick('cpuPct', (a) => Math.max(...a)) },
        loopMaxMs: { max: pick('loopMaxMs', (a) => Math.max(...a)) },
        serverLog: proc.log.split('\n').filter((l) => l && !l.startsWith('SOAK ') && !l.includes('Connected')).slice(0, 20),
    }
    const text = JSON.stringify(summary, null, 2)
    console.log(text)
    if (OUT) fs.writeFileSync(OUT, text + '\n' + s.map((x) => JSON.stringify(x)).join('\n') + '\n')
    if (OUT) fs.writeFileSync(OUT + '.server.log', proc.log)
    process.exit(alive && stats.errors === 0 ? 0 : 1)
}

main().catch((err) => { console.error(err); process.exit(1) })
