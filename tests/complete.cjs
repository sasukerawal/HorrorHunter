// tests/complete.cjs — complete 1v7 matches over real sockets on a manual clock. Every scenario must end with the
// right winner, for every client. Reports payload bytes per second to each client (the server counts the JSON of
// each message it sends to that socket; socket.io framing and lobby broadcasts are not in it) and the server's tick time.
//   LOBBIES=10 node tests/complete.cjs
// Scenarios: catch all · all escape · some escape · hunter leaves · host leaves (the expected winner depends on
// whether the host is the hunter: if so the match ends, else it goes on and the hunter catches all).
const http = require('http')
const { Server } = require('socket.io')
const { io: connect } = require('socket.io-client')
const { attachSession } = require('../server/session.cjs')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const settle = () => sleep(30)
const SCENARIOS = ['catch all', 'all escape', 'some escape', 'hunter leaves', 'host leaves']
const T0 = 100000

async function setup(seed = 7) {
    const srv = http.createServer()
    const io = new Server(srv)
    const s = attachSession(io, { manualClock: true, autoTick: false, seed, log: () => {}, startMs: T0, countPerClient: true })
    await new Promise((r) => srv.listen(0, r))
    const url = `http://localhost:${srv.address().port}`
    const clients = []
    const client = async () => {
        const c = connect(url, { transports: ['websocket'], forceNew: true, reconnection: false })
        c.log = []
        c.onAny((type, data) => { c.log.push({ type, data }) })
        await new Promise((r, j) => { c.on('connect', r); c.on('connect_error', j) })
        clients.push(c)
        return c
    }
    // the clock: every step is timed, and the manual clock is counted
    const timing = { ms: [], clockMs: 0 }
    const realStep = s.step
    s.step = (ms) => {
        for (let left = ms; left > 0; left -= 50) {
            const t = process.hrtime.bigint()
            realStep(50)
            timing.ms.push(Number(process.hrtime.bigint() - t) / 1e6)
            timing.clockMs += 50
        }
    }
    const close = async () => {
        for (const c of clients) c.close()
        s.close()
        io.close()
        await new Promise((r) => srv.close(r))
    }
    return { s, client, close, timing }
}

// one lobby of 8 on the lab map; the first client is the host; the match starts
async function startLobby(env, name) {
    const clients = []
    for (let i = 0; i < 8; i++) clients.push(await env.client())
    clients[0].emit('createLobby', { map: 'lab' })
    await settle()
    const code = [...env.s.lobbies.keys()].pop()
    for (let i = 1; i < 8; i++) { clients[i].emit('joinLobby', { code }); await settle() }
    clients[0].emit('startGame', {})
    await settle()
    for (const cl of clients) cl.emit('ready', {})   // loading ends: everyone has the map
    await settle()
    const lobby = env.s.getLobby(code)
    const sockets = new Map(clients.map((c) => [lobby.players.find((p) => p.socketId === c.id).pid, c]))
    const match = lobby.match
    const hunter = match.hunterId
    const hostPid = lobby.host
    const preys = [...sockets.keys()].filter((id) => id !== hunter)
    const expect = name === 'catch all' || name === 'host leaves' && hostPid !== hunter ? ['hunter', 'preysDown']
        : name === 'hunter leaves' || name === 'host leaves' ? ['prey', 'hunterLeft']
        : ['prey', 'escaped']
    return { name, code, clients, sockets, match, hunter, preys, hostPid, expect, startMs: env.timing.clockMs, bytes0: { ...bytesOf(env) }, endMs: null, ended: false, round: 0 }
}

const bytesOf = (env) => ({ ...(env.s.stats.bySocket || {}) })
const seen = (c, type) => c.log.filter((e) => e.type === type).map((e) => e.data)
function place(match, pid, x, z) {
    const p = match.players.get(pid)
    p.x = x
    p.z = z
    p.room = match._roomAt(x, z)
}
const calm = (match, pid) => { const p = match.players.get(pid); p.reported = 0; p.boost = 0 }

// the events one lobby needs at its start (leaves) and at the 3:00 step (escapes), then the catches
function startEvents(L) {
    if (L.name === 'hunter leaves') L.sockets.get(L.hunter).emit('leaveLobby', {})
    if (L.name === 'host leaves') L.sockets.get(L.hostPid).emit('leaveLobby', {})
}
function escapeEvents(env, L) {
    if (L.name !== 'all escape' && L.name !== 'some escape') return
    const runners = L.name === 'all escape' ? L.preys : L.preys.slice(0, 2)
    const room = L.match.prep.rooms.find((r) => r.id === L.match.exit.room)
    for (const pid of runners) { place(L.match, pid, room.x, room.z); L.sockets.get(pid).emit('escape', {}) }
}
// one round of catches: each prey still in the match is hit once
function catchEvents(L) {
    const wantsCatch = L.name === 'catch all' || L.name === 'some escape' || (L.name === 'host leaves' && L.hostPid !== L.hunter)
    if (!wantsCatch || L.ended) return
    const targets = L.name === 'some escape' ? L.preys.slice(2) : L.preys
    for (const pid of targets) {
        const p = L.match.players.get(pid)
        if (!p || p.left || p.escaped || p.hp <= 0) continue
        place(L.match, L.hunter, -14, -9)
        place(L.match, pid, -13.5, -9)
        L.match.players.get(L.hunter).ry = -Math.PI / 2
        calm(L.match, pid)
        L.sockets.get(L.hunter).emit('catchPrey', { targetId: pid })
    }
}

// drives all the lobbies together to the end of their matches
async function drive(env, lobbies) {
    for (const L of lobbies) startEvents(L)
    await settle()
    env.s.step(180000)   // the exit opens at 3:00
    await settle()
    for (const L of lobbies) escapeEvents(env, L)
    await settle()
    env.s.step(5100)     // holds finish
    await settle()
    for (let round = 0; round < 60; round++) {
        for (const L of lobbies) {
            if (!L.ended && L.match.isEnded()) { L.ended = true; L.endMs = env.timing.clockMs }
            catchEvents(L)
        }
        await settle()
        env.s.step(1600)
        await settle()
        if (lobbies.every((L) => L.ended || L.match.isEnded())) break
    }
    for (const L of lobbies) if (!L.ended && L.match.isEnded()) { L.ended = true; L.endMs = env.timing.clockMs }
    await settle()
}

function verdict(L) {
    const ends = [...L.sockets.values()].map((c) => seen(c, 'matchEnded')).filter((e) => e.length)
    const ok = ends.length === L.sockets.size && ends.every((e) => e.length === 1 && e[0].winner === L.expect[0] && e[0].reason === L.expect[1])
    const seconds = ((L.endMs ?? L.startMs) - L.startMs) / 1000
    const after = bytesOf({ s: { stats: { bySocket: null } } })
    return { name: L.name, ok, seconds, expect: L.expect, winners: [...new Set(ends.map((e) => e[0].winner))], reasons: [...new Set(ends.map((e) => e[0].reason))] }
}

function perClientRate(env, L) {
    const now = bytesOf(env)
    const seconds = ((L.endMs ?? env.timing.clockMs) - L.startMs) / 1000
    return [...L.sockets.values()].map((c) => ((now[c.id] || 0) - (L.bytes0[c.id] || 0)) / Math.max(seconds, 0.001))
}

const pct = (arr, f) => { const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(f * s.length))] }

async function main() {
    const out = { single: [], together: null }
    // each scenario once per seed: the seed picks the hunter, so 'host leaves' is run until the host is a prey
    for (const name of SCENARIOS) {
        const seeds = name === 'host leaves' ? [7, 1, 2, 3, 4, 5] : [7]
        for (const seed of seeds) {
            const env = await setup(seed)
            try {
                const L = await startLobby(env, name)
                await drive(env, [L])
                const v = verdict(L)
                const rates = perClientRate(env, L)
                out.single.push({ ...v, seed, hostIsHunter: L.hostPid === L.hunter, bytesPerClientPerSecond: { min: Math.round(Math.min(...rates)), max: Math.round(Math.max(...rates)) } })
            } finally { await env.close() }
        }
    }
    const N = Number(process.env.LOBBIES || 10)
    const env = await setup()
    try {
        const lobbies = []
        for (let i = 0; i < N; i++) lobbies.push(await startLobby(env, SCENARIOS[i % SCENARIOS.length]))
        await drive(env, lobbies)
        const verdicts = lobbies.map(verdict)
        const rates = lobbies.flatMap((L) => perClientRate(env, L))
        out.together = {
            lobbies: N,
            allRightWinners: verdicts.every((v) => v.ok),
            rightWinners: verdicts.filter((v) => v.ok).length,
            perLobby: verdicts.map((v) => ({ name: v.name, ok: v.ok, seconds: +v.seconds.toFixed(1) })),
            bytesPerClientPerSecond: { min: Math.round(Math.min(...rates)), p50: Math.round(pct(rates, 0.5)), max: Math.round(Math.max(...rates)) },
            tickMs: { count: env.timing.ms.length, p50: +pct(env.timing.ms, 0.5).toFixed(3), p99: +pct(env.timing.ms, 0.99).toFixed(3), max: +Math.max(...env.timing.ms).toFixed(3) },
        }
    } finally { await env.close() }
    console.log(JSON.stringify(out, null, 2))
}
main().catch((e) => { console.error(e); process.exit(1) })
