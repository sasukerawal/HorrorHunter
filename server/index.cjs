// server/index.cjs — HTTP and Socket.IO server. Lobbies and matches live in session.cjs (the rules
// are in match.cjs). This file keeps the origin setup and the voice signalling relays.
const express = require('express')
const http = require('http')
const { Server } = require('socket.io')
const { attachSession } = require('./session.cjs')
const { turnConfig, turnLogin, createAddressLimit, LIFETIME_S } = require('./turn.cjs')

const app = express()
app.disable('x-powered-by')
const server = http.createServer(app)

// Set ALLOWED_ORIGINS=https://your.site,https://other.site in production
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim().replace(/\/+$/, '').toLowerCase()).filter(Boolean)
if (ALLOWED_ORIGINS.length === 0) {
    console.warn('[WARN] ALLOWED_ORIGINS is not set: accepting connections from ANY origin')
}

// Browsers do not apply CORS to WebSockets, so the server checks the origin of every connection itself.
// A request without an Origin is let through: a page on another site cannot leave it out, and programs
// that are not browsers could send any value anyway.
function originAllowed(req, done) {
    const origin = req.headers.origin
    done(null, ALLOWED_ORIGINS.length === 0 || origin === undefined || ALLOWED_ORIGINS.includes(origin.toLowerCase()))
}

const io = new Server(server, {
    allowRequest: originAllowed,
    cors: { origin: ALLOWED_ORIGINS.length > 0 ? ALLOWED_ORIGINS : '*', methods: ['GET', 'POST'] },
    maxHttpBufferSize: 64 * 1024,
    serveClient: false,   // the page brings its own client
})
// This server gives out no pages: nothing it answers may be guessed as another type or framed.
// Set before Express and Socket.IO see the request, so their error answers have it too.
server.prependListener('request', (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Referrer-Policy', 'no-referrer')
})

// Bad requests (e.g. a broken % code) get a short answer. Express would show the error with file paths outside production.
app.use((req, res) => { res.status(404).type('txt').send('Not found') })
app.use((err, req, res, next) => {
    if (res.headersSent) return next(err)
    res.status(err.status >= 400 && err.status < 500 ? err.status : 500).type('txt').send('Bad request')
})

const MAX_VOICE_CHUNK = 8 * 1024
const MAX_SDP = 32 * 1024
const MAX_CANDIDATE = 2 * 1024
const SDP_TYPES = ['offer', 'answer', 'pranswer', 'rollback']

// Per-socket token buckets for the voice events: refill per second and burst size
const RATE_LIMITS = {
    voiceData: { rate: 30, burst: 30 },
    voiceIceCandidate: { rate: 50, burst: 150 },
    turnLogin: { rate: 1 / 60, burst: 3 },
    default: { rate: 30, burst: 60 },
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && !Buffer.isBuffer(v)
const isNum = (v, min = -Infinity, max = Infinity) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max
const clamp = (v, min, max) => Math.min(max, Math.max(min, v))

function takeToken(socket, event) {
    const cfg = RATE_LIMITS[event] || RATE_LIMITS.default
    const now = Date.now()
    if (!socket.rateBuckets) socket.rateBuckets = {}
    const b = socket.rateBuckets[event] || (socket.rateBuckets[event] = { tokens: cfg.burst, last: now })
    b.tokens = Math.min(cfg.burst, b.tokens + ((now - b.last) / 1000) * cfg.rate)
    b.last = now
    if (b.tokens < 1) return false
    b.tokens -= 1
    return true
}

// Every voice event goes through here: rate limit, catch errors, never crash.
function handle(socket, event, fn) {
    socket.on(event, (...args) => {
        try {
            if (!takeToken(socket, event)) return
            fn(args[0], args[1])
        } catch (err) {
            console.error(`[ERR] ${event} from ${socket.id}: ${err.message}`)
        }
    })
}

function pickDescription(d) {
    if (!isObj(d) || !SDP_TYPES.includes(d.type) || typeof d.sdp !== 'string' || d.sdp.length > MAX_SDP) return null
    return { type: d.type, sdp: d.sdp }
}

function pickCandidate(c) {
    if (!isObj(c) || typeof c.candidate !== 'string' || c.candidate.length > MAX_CANDIDATE) return null
    const out = { candidate: c.candidate }
    if (typeof c.sdpMid === 'string' && c.sdpMid.length <= 64) out.sdpMid = c.sdpMid
    if (Number.isInteger(c.sdpMLineIndex) && c.sdpMLineIndex >= 0 && c.sdpMLineIndex < 256) out.sdpMLineIndex = c.sdpMLineIndex
    if (typeof c.usernameFragment === 'string' && c.usernameFragment.length <= 256) out.usernameFragment = c.usernameFragment
    return out
}

// Voice ids are player ids (the same ids the match uses). The server finds the target's socket.
function voiceRelay(socket, data, event, field, pick) {
    const code = socket.data.lobbyCode
    const pid = socket.data.pid
    if (!code || !isObj(data) || typeof data.targetId !== 'string' || data.targetId === pid) return
    if (!attached.voiceAllowed(code, pid, data.targetId)) return   // out players and living players do not hear each other
    const sid = attached.socketIdOf(code, data.targetId)
    if (!sid) return
    const payload = pick(data[field])
    if (!payload) return
    io.to(sid).emit(event, { fromId: pid, [field]: payload })
}

// TRUST_PROXY=1 only behind a proxy (Render) that sets x-forwarded-for: otherwise any client could fake its address
const attached = attachSession(io, { maxPlayers: 8, trustProxy: process.env.TRUST_PROXY === '1' })

// Voice relay logins (see turn.cjs). Without TURN_URLS and TURN_SECRET there are none and voice works as before.
const turn = turnConfig(process.env)
if (!turn && (process.env.TURN_URLS || process.env.TURN_SECRET)) {
    console.warn('[WARN] TURN is off: TURN_URLS (turn: or turns: addresses) and TURN_SECRET must both be set')
}
const turnByAddress = createAddressLimit()

io.on('connection', (socket) => {
    console.log(`[+] Connected: ${socket.id}`)

    handle(socket, 'voiceOffer', (data) => {
        voiceRelay(socket, data, 'voiceOffer', 'description', pickDescription)
    })

    handle(socket, 'voiceAnswer', (data) => {
        voiceRelay(socket, data, 'voiceAnswer', 'description', pickDescription)
    })

    handle(socket, 'voiceIceCandidate', (data) => {
        voiceRelay(socket, data, 'voiceIceCandidate', 'candidate', pickCandidate)
    })

    // A login for the voice relay: only for a player who has a seat in a room. The answer goes to the asker alone.
    handle(socket, 'turnLogin', (data, reply) => {
        if (typeof reply !== 'function') return
        const { lobbyCode, pid, addr } = socket.data
        const seated = !!lobbyCode && attached.socketIdOf(lobbyCode, pid) === socket.id
        if (!turn || !seated || !turnByAddress.allow(addr, Date.now())) return reply(null)
        reply({ iceServers: [turnLogin(turn, Date.now())], lifetimeS: LIFETIME_S })
    })

    // PCM audio relay — fallback voice transport when peers' WebRTC can't connect.
    // Only while the sender is in a running match and is talking.
    // `to` lists the players the sender has no direct connection to; only they get the sound.
    handle(socket, 'voiceData', (chunk, to) => {
        const code = socket.data.lobbyCode
        const lobby = code ? attached.getLobby(code) : undefined
        if (!lobby || lobby.state !== 'ingame' || !Buffer.isBuffer(chunk) || chunk.length === 0 || chunk.length > MAX_VOICE_CHUNK) return
        if (!Array.isArray(to) || to.length > 16) return
        for (const pid of new Set(to)) {
            if (typeof pid !== 'string' || !attached.voiceAllowed(code, socket.data.pid, pid)) continue
            const sid = pid !== socket.data.pid ? attached.socketIdOf(code, pid) : null
            if (sid) io.to(sid).volatile.emit('voiceData', { id: socket.data.pid, chunk })
        }
    })

    // Only prey send panic cues, and only the hunter receives them
    handle(socket, 'voicePanic', (data) => {
        const code = socket.data.lobbyCode
        const lobby = code ? attached.getLobby(code) : undefined
        if (!lobby || lobby.state !== 'ingame' || !lobby.match || !isObj(data) || !isNum(data.level)) return
        const me = lobby.match.players.get(socket.data.pid)
        if (!me || me.role !== 'prey' || lobby.match.isOut(socket.data.pid)) return   // a player who is out does not speak to the hunter
        const type = data.type === undefined ? 'panic' : data.type
        if (type !== 'panic' && type !== 'breathing') return
        const sid = attached.socketIdOf(code, lobby.match.hunterId)
        if (sid) io.to(sid).emit('voicePanic', { fromId: socket.data.pid, level: clamp(data.level, 0, 1), type })
    })

    socket.on('disconnect', () => {
        console.log(`[-] Disconnected: ${socket.id}`)
    })
})

const PORT = Number(process.env.PORT || 3001)
server.listen(PORT, () => {
    console.log(`\n🎃 BIO-HORROR server running on :${PORT}\n`)
})
