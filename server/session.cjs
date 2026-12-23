// server/session.cjs — Socket.IO adapter for server/match.cjs. One Match per lobby.
// It owns lobby codes, validation, rate limits, the tick, who may know what, and which socket gets which event.
// It does not touch server/index.cjs: wire it in with attachSession(io, options).
'use strict'

const crypto = require('crypto')
const net = require('net')
const { Match, RULES } = require('./match.cjs')

const MAPS = {
    hospital: require('../shared/maps/hospital.json'),
    lab: require('../shared/maps/lab.json'),
    overgrown: require('../shared/maps/overgrown.json'),
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' // no I, O, 0, 1
const CODE_LENGTH = 6
const CODE_RE = new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`)

// Who may know where whom. The server decides; a client only gets positions it is allowed to know.
const SIGHT_M = 40        // line of sight counts up to this far
const NEAR_M = 15         // through walls, within this straight distance: footsteps and heartbeat
const round2 = (v) => Math.round(v * 100) / 100
const LEAD_M = 1          // a shown player stays shown to NEAR_M + LEAD_M, so nobody pops in at the edge
// A waiting room keeps the seat of a player whose connection dropped: a phone drops it when the host switches to
// another app to send the link. Longer than in a match, where others are being held up.
const WAITING_AWAY_MS = 120000
const GRACE_MS = 300      // a player who drops out of view stays shown this long
const RELAY_MS = 50       // a pair with line of sight: at most one position every 50 ms (20 per second)
const NEAR_RELAY_MS = 100 // a pair related by distance only (no line of sight): 10 per second
const HEARTBEAT_MS = 200  // a shown player that stands still is still re-sent 5 times a second: no gaps for clients to bridge

const DEFAULTS = {
    maps: MAPS,
    defaultMap: 'hospital',
    manualClock: false,       // tests: time moves only through step()
    startMs: 100000,
    tickMs: 50,
    snapshotEvery: 4,         // a state snapshot every 4 ticks (200 ms) to each player
    autoTick: true,
    maxLobbies: 100,
    maxLobbiesPerAddress: 40,   // one address cannot fill all the rooms (an abandoned match keeps its room for 20 s)
    maxSocketsPerAddress: 100,  // a school or a phone network shares an address, so this is generous
    maxTickErrors: 20,          // a room whose tick fails this many times in a row (1 s) is closed
    maxPlayers: RULES.players.max,
    joinFailLimit: 10,
    joinFailWindowMs: 60 * 1000,
    trustProxy: false,        // true only behind a proxy that sets x-forwarded-for (e.g. Render)
    joinFailMaxEntries: 10000, // a hard cap on the address table, so a flood cannot grow it without end
    seed: null,               // null: a random seed per match
    log: (...args) => console.error('[session]', ...args),
}

// Per-socket token buckets, refilled per second of clock time
const RATE_LIMITS = {
    playerMove: { rate: 60, burst: 60 },
    fearUpdate: { rate: 10, burst: 10 },
    default: { rate: 30, burst: 60 },
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const isNum = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi
const isId = (v) => typeof v === 'string' && v.length > 0 && v.length <= 64

const RESULTS_LIMIT_MS = 180000   // how long a player may stay on the results screen and keep the place in the room

// One IPv6 connection usually owns a whole /64 block, so its addresses count as one
function addressKey(addr) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(addr)
    if (mapped) return mapped[1]
    if (!net.isIPv6(addr)) return addr
    const [head, tail] = addr.toLowerCase().split('%')[0].split('::')
    const a = head ? head.split(':') : []
    const b = tail ? tail.split(':') : []
    const full = tail === undefined ? a : [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b]
    return full.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, '')).join(':') + '::/64'
}

function attachSession(io, options = {}) {
    const opt = { ...DEFAULTS, ...options }
    let manualNow = opt.startMs
    const clock = () => (opt.manualClock ? manualNow : Date.now())

    const lobbies = new Map()              // code -> lobby
    const socketsByAddr = new Map()        // address -> open connections
    const joinFails = new Map()            // key ('s:' + socket id, 'a:' + address) -> { count, since }
    let joinFailsPrunedAt = -Infinity
    const stats = { limited: 0, invalid: 0, errors: 0, bytes: 0, messages: 0 }
    if (opt.countPerClient) stats.bySocket = {}   // tests: payload bytes per socket id

    // ─── helpers ────────────────────────────────────────────────

    const randomCode = () => {
        let code
        do {
            code = ''
            for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)]
        } while (lobbies.has(code))
        return code
    }

    const takeToken = (socket, event) => {
        const cfg = RATE_LIMITS[event] || RATE_LIMITS.default
        const now = clock()
        if (!socket.rateBuckets) socket.rateBuckets = {}
        const b = socket.rateBuckets[event] || (socket.rateBuckets[event] = { tokens: cfg.burst, last: now })
        b.tokens = Math.min(cfg.burst, b.tokens + ((now - b.last) / 1000) * cfg.rate)
        b.last = now
        if (b.tokens < 1) return false
        b.tokens -= 1
        return true
    }

    // Every client event: rate limit, validate, catch errors. A handler returns false for bad input.
    const handle = (socket, event, fn) => {
        socket.on(event, (data) => {
            try {
                if (!takeToken(socket, event)) { stats.limited++; return }
                if (fn(data) === false) stats.invalid++
            } catch (err) {
                stats.errors++
                opt.log(`${event} from ${socket.id}: ${err.message}`)
            }
        })
    }

    const playerBy = (lobby, pid) => lobby.players.find((p) => p.pid === pid)
    const socketOf = (lobby, pid) => {
        const p = playerBy(lobby, pid)
        return p && p.socketId ? p.socketId : null
    }

    // One message to one socket. Counted in stats: type and payload JSON (socket.io framing is extra).
    const emit = (sid, type, data) => {
        const size = type.length + JSON.stringify(data).length
        stats.bytes += size
        if (stats.bySocket) stats.bySocket[sid] = (stats.bySocket[sid] || 0) + size
        stats.messages++
        io.to(sid).emit(type, data)
    }

    // the lowest free slot 0..maxPlayers-1: stable while the player stays in the lobby
    const freeSlot = (lobby) => {
        const used = new Set(lobby.players.map((p) => p.slot))
        let slot = 0
        while (used.has(slot)) slot++
        return slot
    }
    const slotOf = (lobby, pid) => {
        const p = playerBy(lobby, pid)
        return p ? p.slot : -1
    }

    // A player is "here" when its socket is connected and it has come back to the room. After a match
    // (state 'ended') nobody is back until its page has reloaded for PLAY AGAIN and rejoined by token.
    const isHere = (p) => p.socketId !== null && p.back !== false

    const lobbyUpdate = (lobby) => {
        io.to(lobby.code).emit('lobbyUpdate', {
            code: lobby.code,
            map: lobby.mapName,
            host: lobby.host,
            state: lobby.state,
            players: lobby.players.map((p) => ({ id: p.pid, slot: p.slot, connected: isHere(p) })),
        })
    }

    // the host role goes to a player who is here; a connected player who has not come back is not enough
    const passHost = (lobby) => {
        if (lobby.players.some((p) => p.pid === lobby.host && isHere(p))) return
        const next = lobby.players.find(isHere) || lobby.players.find((p) => p.socketId !== null) || lobby.players[0]
        lobby.host = next ? next.pid : null
    }

    const removePlayer = (lobby, pid) => {
        lobby.players = lobby.players.filter((p) => p.pid !== pid)
        passHost(lobby)
        if (lobby.players.length === 0) { lobbies.delete(lobby.code); return }
        lobbyUpdate(lobby)
    }

    // A player is dropped from the room (it did not come back in time, or it was not started with): its socket
    // leaves the room, so it gets no more room messages. A later rejoin with its token is refused.
    const detach = (lobby, p) => {
        const s = p.socketId ? io.sockets.sockets.get(p.socketId) : null
        if (s && s.data.lobbyCode === lobby.code) { s.leave(lobby.code); delete s.data.lobbyCode; delete s.data.pid }
    }
    const dropPlayer = (lobby, p) => {
        detach(lobby, p)
        removePlayer(lobby, p.pid)
    }

    // Deliver each engine event to the players it is for: all, one role, or one player.
    // peerMoved is not routed here: relayVisibility decides who gets each position.
    const route = (lobby, events) => {
        for (const e of events) {
            const { to, type, ...data } = e
            if (!to || type === 'peerMoved') continue
            data.at = clock()      // server time, so clients can smooth and run the match clock
            if (to.scope === 'all') {
                for (const p of lobby.players) if (p.socketId) emit(p.socketId, type, data)
            } else if (to.scope === 'player') {
                const sid = socketOf(lobby, to.id)
                if (sid) emit(sid, type, data)
            } else if (to.scope === 'role' && lobby.match) {
                for (const [pid, mp] of lobby.match.players) {
                    if (mp.role !== to.role) continue
                    const sid = socketOf(lobby, pid)
                    if (sid) emit(sid, type, data)
                }
            }
        }
    }

    // Who may know where whom. A is told about B only while B is relevant to A:
    // - prey always see other prey (a hidden one as hidden, with no position)
    // - otherwise line of sight within SIGHT_M, or straight-line within NEAR_M through walls
    // - a hidden prey is never sent to the hunter; a phasing prey is sent with phasing: true
    // Relevance ends after GRACE_MS, then peerLost. At most one peerMoved per pair per RELAY_MS, on change.
    const relayVisibility = (lobby, now) => {
        const m = lobby.match
        const batch = new Map()
        const out = (sid) => {
            if (!batch.has(sid)) batch.set(sid, { p: [], h: [], l: [] })
            return batch.get(sid)
        }
        const live = [...m.players.values()].filter((p) => !p.left && p.awayAt === null && socketOf(lobby, p.id))
        // each recipient: the viewer whose view it gets, the socket, and a key space of its own
        const views = live.map((r) => {
            const target = m.watching(r.id)
            return target ? { view: target, sid: socketOf(lobby, r.id), tag: 'watch:' + r.id + ':' + target.id }
                : { view: r, sid: socketOf(lobby, r.id), tag: r.id }
        })
        for (const { view: a, sid, tag } of views) {
            // a watcher gets the watched prey's own pose here, every relay tick (the prey itself is not in its own view)
            if (tag.startsWith('watch:')) out(sid).me = [round2(a.x), round2(a.z), round2(a.ry), a.lift | 0, a.rx | 0]
            for (const b of live) {
                if (a === b) continue
                const key = tag + '>' + b.id
                const st = lobby.vis.get(key) || { shown: false, lastRel: -Infinity, sentAt: -Infinity, sent: null }
                lobby.vis.set(key, st)
                // caught or escaped: the others hear that it is out, and get no more positions of it
                if (!m._alive(b)) {
                    if (st.shown) { out(sid).l.push(slotOf(lobby, b.id)); st.shown = false; st.sent = null }
                    continue
                }
                if (b.hidden) {
                    if (a.role === 'prey') {
                        if (!st.shown || st.sent !== b.hidden) { out(sid).h.push([slotOf(lobby, b.id), b.hidden]); st.sent = b.hidden }
                        st.shown = true
                    } else if (st.shown) {
                        out(sid).l.push(slotOf(lobby, b.id))
                        st.shown = false
                        st.sent = null
                    }
                    continue
                }
                const d = Math.hypot(b.x - a.x, b.z - a.z)
                const los = d <= SIGHT_M && !m._sightBlocked(a.x, a.z, b.x, b.z)
                let show
                if (a.role === 'prey' && b.role === 'prey') {
                    show = true
                } else {
                    const near = d <= NEAR_M || (st.shown && d <= NEAR_M + LEAD_M)
                    if (los || near) st.lastRel = now
                    show = los || near || (st.shown && now - st.lastRel <= GRACE_MS)
                }
                if (show) {
                    const phasing = b.phasingUntil > now
                    // lit: 1 unless b is the hunter with its flashlight off (prey see a dark hunter as a shadow)
                    const lit = b.id === m.hunterId && lobby.hunterLit === false ? 0 : 1
                    const pose = { x: round2(b.x), z: round2(b.z), ry: round2(b.ry), phasing, lit, lift: b.lift | 0, rx: b.rx | 0 }
                    const s = st.sent
                    const moved = !s || s.x !== pose.x || s.z !== pose.z || s.ry !== pose.ry || s.phasing !== phasing || s.lit !== lit || s.lift !== pose.lift || s.rx !== pose.rx
                    const gap = los ? RELAY_MS : NEAR_RELAY_MS
                    if (!st.shown || (moved && now - st.sentAt >= gap) || now - st.sentAt >= HEARTBEAT_MS) {
                        out(sid).p.push([slotOf(lobby, b.id), pose.x, pose.z, pose.ry, pose.phasing ? 1 : 0, pose.lit, pose.lift, pose.rx])
                        st.sent = pose
                        st.sentAt = now
                    }
                    st.shown = true
                } else if (st.shown) {
                    out(sid).l.push(slotOf(lobby, b.id))
                    st.shown = false
                    st.sent = null
                }
            }
        }
        for (const [sid, o] of batch) {
            if (o.p.length || o.h.length || o.l.length || o.me) emit(sid, 'peers', { at: now, p: o.p, h: o.h, l: o.l, ...(o.me ? { me: o.me } : {}) })
        }
    }

    // A snapshot per player: the hunter gets no prey positions, a hidden prey gets no position
    const restSent = new Map()   // pid -> { key, at }: the last rest of the state sent to that player
    const sendStates = (lobby) => {
        if (lobby.loading) return   // no positions while loading
        const m = lobby.match
        for (const pid of m.players.keys()) {
            const sid = socketOf(lobby, pid)
            const target = m.watching(pid)   // a player who is out watches a living prey: that prey's view, nothing more
            const snap = sid ? m.snapshot(pid) : null   // you is always the player's own; the watched prey's view is watchYou
            const view = target ? m.snapshot(target.id) : null
            if (!snap) continue
            // the hunter's one fear value: the nearest prey it is shown, else the highest living prey
            let preyFear
            if (pid === m.hunterId) {
                const shown = new Set()
                for (const p of m.players.values()) {
                    if (p.role !== 'prey' || p.hidden) continue
                    const st = lobby.vis.get(pid + '>' + p.id)
                    if (st && st.shown) shown.add(p.id)
                }
                preyFear = m.preyFearFor(shown)
            }
            // everything except you changes rarely: send it when it changed (or every 2 s), else only you
            const { you, ...rest } = snap
            const key = JSON.stringify(rest)
            const now = clock()
            const last = restSent.get(pid)
            const full = !last || last.key !== key || now - last.at >= 2000
            if (full) restSent.set(pid, { key, at: now })
            const body = { you, at: now }
            if (target) body.watching = target.id
            if (view) body.watchYou = view.you   // the watched prey's own you (locker key, stamina, ...): what that prey gets
            if (preyFear !== undefined) body.preyFear = preyFear
            if (full) Object.assign(body, rest, { full: true })
            emit(sid, 'state', body)
        }
    }

    // The match is over: stop ticking, and drop players who left or disconnected
    // Loading: the match is placed, the clock has not started. Goes live when every connected player is ready.
    const goLive = (lobby) => {
        const now = clock()
        lobby.loading = false
        lobby.liveAt = now
        route(lobby, lobby.match.goLive(now))
        for (const p of lobby.players) if (p.socketId) emit(p.socketId, 'matchLive', { at: now })
        sendStates(lobby)
        lobbyUpdate(lobby)
    }
    // Players still needed: connected and in the match. Live when all of them are ready.
    const checkLoaded = (lobby) => {
        if (!lobby.loading) return
        const needed = lobby.players.filter((p) => p.socketId !== null && !(lobby.match.players.get(p.pid) || {}).left)
        if (needed.length > 0 && needed.every((p) => lobby.readySet.has(p.pid))) goLive(lobby)
    }

    const finish = (lobby) => {
        if (lobby.state === 'ended') return
        lobby.state = 'ended'
        for (const p of lobby.players) restSent.delete(p.pid)
        const now = clock()
        lobby.players = lobby.players.filter((p) => !(lobby.match.players.get(p.pid) || {}).left)
        // everyone must press PLAY AGAIN (a reload that rejoins by token) before START can count them
        for (const p of lobby.players) {
            p.back = false
            p.endedAt = now
            if (p.socketId === null && p.goneAt == null) p.goneAt = now
        }
        passHost(lobby)
        if (lobby.players.length === 0) { lobbies.delete(lobby.code); return }
        lobbyUpdate(lobby)
    }

    const afterAction = (lobby) => {
        checkLoaded(lobby)
        if (lobby.match && lobby.match.isEnded()) finish(lobby)
    }

    // A match action from a socket that is in a running match. fn(m, pid, now) returns engine events.
    const act = (socket, fn) => {
        const lobby = lobbies.get(socket.data.lobbyCode)
        if (!lobby || lobby.state !== 'ingame' || !lobby.match) return false
        const events = fn(lobby.match, socket.data.pid, clock())
        route(lobby, events || [])
        afterAction(lobby)
        return true
    }

    // the keys a socket's failures count under: the socket itself and its address
    const failKeys = (socket) => ['s:' + socket.id, 'a:' + socket.data.addr]

    const joinBlocked = (socket) => {
        const now = clock()
        return failKeys(socket).some((k) => {
            const f = joinFails.get(k)
            return !!f && now - f.since <= opt.joinFailWindowMs && f.count >= opt.joinFailLimit
        })
    }

    // Drop expired entries (at most once a second of clock time) and enforce the table cap
    const pruneJoinFails = (now) => {
        if (now - joinFailsPrunedAt < 1000 && joinFails.size < opt.joinFailMaxEntries) return
        joinFailsPrunedAt = now
        for (const [k, f] of joinFails) if (now - f.since > opt.joinFailWindowMs) joinFails.delete(k)
        while (joinFails.size > opt.joinFailMaxEntries) joinFails.delete(joinFails.keys().next().value)
    }

    // the client's address: x-forwarded-for (first entry) only when trustProxy is set, else the socket's own
    // Proxies add to x-forwarded-for, so its first entry can be written by the client. cf-connecting-ip is set by
    // Cloudflare, which stands in front of Render, and a client cannot choose it there: it goes first when present.
    const clientAddress = (socket) => {
        const h = socket.handshake.headers
        const cf = opt.trustProxy ? h['cf-connecting-ip'] : undefined
        if (typeof cf === 'string' && net.isIP(cf.trim())) return addressKey(cf.trim())
        const fwd = opt.trustProxy ? h['x-forwarded-for'] : undefined
        if (typeof fwd === 'string' && fwd.length > 0) return addressKey(fwd.split(',')[0].trim().slice(0, 64))
        return addressKey(String(socket.handshake.address || ''))
    }

    const knownMap = (name) => typeof name === 'string' && Object.prototype.hasOwnProperty.call(opt.maps, name)

    const joinFailed = (socket, message) => {
        const now = clock()
        pruneJoinFails(now)
        for (const k of failKeys(socket)) {
            let f = joinFails.get(k)
            if (!f || now - f.since > opt.joinFailWindowMs) { f = { count: 0, since: now }; joinFails.set(k, f) }
            f.count++
        }
        socket.emit('lobbyError', { message })
    }

    // ─── ticking ───────────────────────────────────────────────

    const tickAll = (now) => {
        pruneJoinFails(now)   // old failed-join entries go even when nobody is failing
        for (const lobby of [...lobbies.values()]) {
            // an error in one room must not stop the server, and with it every other match
            try {
                tickLobby(lobby, now)
                lobby.tickErrors = 0
            } catch (err) {
                stats.errors++
                lobby.tickErrors = (lobby.tickErrors || 0) + 1
                if (lobby.tickErrors === 1) opt.log(`tick: ${err.stack}`)
                if (lobby.tickErrors >= opt.maxTickErrors) closeBroken(lobby)
            }
        }
    }

    const tickLobby = (lobby, now) => {
        if (lobby.state === 'waiting') {
            const gone = lobby.players.filter((p) => p.socketId === null && p.goneAt != null && now - p.goneAt >= WAITING_AWAY_MS)
            for (const p of gone) dropPlayer(lobby, p)   // deletes the room when it is empty
            return
        }
        if (lobby.state === 'ended') {
            // A closed page is dropped after away.limitMs. An open results page keeps its place much longer: it does
            // not count for START (isHere), so it holds nobody up, and it can still press PLAY AGAIN
            const over = (p) => now - (p.endedAt ?? now) >= RESULTS_LIMIT_MS
            const gone = lobby.players.filter((p) => (p.socketId === null && p.goneAt != null && now - p.goneAt >= RULES.away.limitMs)
                || (p.back === false && over(p)))
            let dropped = 0
            for (const p of gone) if (lobby.players.includes(p)) { dropPlayer(lobby, p); dropped++ }   // deletes the lobby when it is empty
            if (dropped && lobby.players.length && lobby.players.length < RULES.players.min) {
                io.to(lobby.code).emit('lobbyError', { message: 'The other player did not press PLAY AGAIN and has left. Waiting for a player to join with the room code.' })
            }
            return
        }
        if (lobby.state !== 'ingame' || !lobby.match) return
        if (lobby.loading) {
            // the wait is over at loadMs after START, whoever is still loading
            if (now - lobby.loadingSince >= RULES.start.loadMs) goLive(lobby)
            return
        }
        route(lobby, lobby.match.tick(now))
        if (lobby.match.isEnded()) { finish(lobby); return }
        relayVisibility(lobby, now)
        lobby.ticks = (lobby.ticks || 0) + 1
        if (lobby.ticks % opt.snapshotEvery === 0) sendStates(lobby)
    }

    // The match cannot go on: everyone is told that the room is gone (the page goes back to the lobby)
    const closeBroken = (lobby) => {
        for (const p of lobby.players) {
            restSent.delete(p.pid)
            if (p.socketId) io.to(p.socketId).emit('rejoinFailed', { message: 'The match stopped because of a server error. Please make a new room.' })
            detach(lobby, p)
        }
        lobbies.delete(lobby.code)
    }

    // Tests: advance the manual clock and tick in steps
    const step = (ms) => {
        for (let left = ms; left > 0; left -= opt.tickMs) {
            manualNow += opt.tickMs
            tickAll(manualNow)
        }
    }

    const timer = opt.autoTick ? setInterval(() => tickAll(clock()), opt.tickMs) : null
    if (timer && timer.unref) timer.unref()

    // ─── connections ───────────────────────────────────────────

    io.on('connection', (socket) => {
        const addr = socket.data.addr = clientAddress(socket)
        const open = (socketsByAddr.get(addr) || 0) + 1
        socketsByAddr.set(addr, open)
        socket.on('disconnect', () => {
            const left = socketsByAddr.get(addr) - 1
            if (left > 0) socketsByAddr.set(addr, left)
            else socketsByAddr.delete(addr)
        })
        if (open > opt.maxSocketsPerAddress) {
            socket.emit('lobbyError', { message: 'too many connections from your address' })
            socket.disconnect(true)
            return
        }
        handle(socket, 'createLobby', (d) => {
            if (socket.data.lobbyCode) return joinFailed(socket, 'already in a lobby')
            if (lobbies.size >= opt.maxLobbies) return joinFailed(socket, 'too many lobbies')
            const mine = [...lobbies.values()].filter((l) => l.addr === socket.data.addr).length
            if (mine >= opt.maxLobbiesPerAddress) return joinFailed(socket, 'too many lobbies from your address')
            if (d !== undefined && d !== null && !isObj(d)) return false
            const mapName = d && d.map !== undefined ? d.map : opt.defaultMap
            if (!knownMap(mapName)) return false
            const pid = crypto.randomBytes(6).toString('hex')
            const token = crypto.randomBytes(24).toString('hex')
            const lobby = { code: randomCode(), addr: socket.data.addr, mapName, host: pid, owner: pid, state: 'waiting', match: null, ticks: 0,
                vis: new Map(), players: [{ pid, token, socketId: socket.id, slot: 0, back: true }] }
            lobbies.set(lobby.code, lobby)
            socket.join(lobby.code)
            socket.data.lobbyCode = lobby.code
            socket.data.pid = pid
            socket.emit('lobbyCreated', { code: lobby.code, map: mapName, you: pid, token })
            lobbyUpdate(lobby)
        })

        handle(socket, 'joinLobby', (d) => {
            if (!isObj(d) || typeof d.code !== 'string') return false
            if (socket.data.lobbyCode) return joinFailed(socket, 'already in a lobby')
            if (joinBlocked(socket)) return joinFailed(socket, 'too many attempts, wait a minute')
            const code = d.code.toUpperCase()
            const lobby = CODE_RE.test(code) ? lobbies.get(code) : undefined
            if (!lobby) return joinFailed(socket, 'no such lobby')
            // after a match the room is open again (state 'ended'): a new player joins the lobby as usual
            if (lobby.state !== 'waiting' && lobby.state !== 'ended') return joinFailed(socket, 'match in progress')
            if (lobby.players.length >= opt.maxPlayers) return joinFailed(socket, 'lobby full')
            const pid = crypto.randomBytes(6).toString('hex')
            const token = crypto.randomBytes(24).toString('hex')
            lobby.players.push({ pid, token, socketId: socket.id, slot: freeSlot(lobby), back: true })
            socket.join(lobby.code)
            socket.data.lobbyCode = lobby.code
            socket.data.pid = pid
            socket.emit('lobbyJoined', { code: lobby.code, map: lobby.mapName, you: pid, token })
            lobbyUpdate(lobby)
        })

        // Back in after a dropped connection, by the secret token. One socket per player: an older live
        // socket for the same player is disconnected first.
        handle(socket, 'rejoinLobby', (d) => {
            if (!isObj(d) || typeof d.code !== 'string' || typeof d.token !== 'string') return false
            const lobby = lobbies.get(d.code.toUpperCase())
            const p = lobby && lobby.players.find((x) => x.token.length === d.token.length
                && crypto.timingSafeEqual(Buffer.from(x.token), Buffer.from(d.token)))
            if (!p) {
                // the room has moved on without this player (dropped after away.limitMs): the client forgets the room
                joinFailed(socket, 'no such player')
                socket.emit('rejoinFailed', { message: 'Your place in that room is gone. Join with the room code.' })
                return true
            }
            // one seat per connection: taking a second one would leave the first room behind with a player who never goes away
            if (socket.data.lobbyCode && (socket.data.lobbyCode !== lobby.code || socket.data.pid !== p.pid)) return joinFailed(socket, 'already in a lobby')
            const old = p.socketId && p.socketId !== socket.id ? io.sockets.sockets.get(p.socketId) : null
            p.socketId = socket.id
            p.goneAt = null
            p.back = true   // came back to the room (after a match: this is the PLAY AGAIN reload)
            if (lobby.state === 'waiting' && p.pid === lobby.owner) lobby.host = p.pid   // whoever made the room gets it back
            passHost(lobby) // a host that is not back yet hands over to the first player who is
            socket.join(lobby.code)
            socket.data.lobbyCode = lobby.code
            socket.data.pid = p.pid
            if (old) {
                delete old.data.lobbyCode
                delete old.data.pid
                // the old page forgets the seat; without this two open copies of the page throw each other out for ever
                old.emit('rejoinFailed', { message: 'Your place was taken over by another window.' })
                old.disconnect(true)
            }
            socket.emit('lobbyJoined', { code: lobby.code, map: lobby.mapName, you: p.pid, token: p.token })
            if (lobby.state === 'ingame' && lobby.match) {
                route(lobby, lobby.match.resume(p.pid, clock()))
                // back in a live match: the start time and the player's own state, so the client puts it back exactly there
                if (!lobby.loading && lobby.liveAt !== null) {
                    const snap = lobby.match.snapshot(p.pid)
                    socket.emit('matchLive', { at: lobby.liveAt, you: snap ? snap.you : null })
                }
            }
            lobbyUpdate(lobby)
        })

        handle(socket, 'setMap', (d) => {
            if (!isObj(d) || !knownMap(d.map)) return false
            const lobby = lobbies.get(socket.data.lobbyCode)
            if (!lobby || (lobby.state !== 'waiting' && lobby.state !== 'ended')) return false
            if (lobby.host !== socket.data.pid) return joinFailed(socket, 'only the host can change the map')
            lobby.mapName = d.map
            lobbyUpdate(lobby)
        })

        handle(socket, 'leaveLobby', () => {
            const lobby = lobbies.get(socket.data.lobbyCode)
            if (!lobby) return
            const pid = socket.data.pid
            socket.leave(lobby.code)
            delete socket.data.lobbyCode
            delete socket.data.pid
            if (lobby.state === 'ingame' && lobby.match) {
                route(lobby, lobby.match.leave(pid, clock()))
                const p = playerBy(lobby, pid)
                if (p) p.socketId = null   // gone from the match: nothing more of it is sent to this connection
                afterAction(lobby)
            } else {
                removePlayer(lobby, pid)
            }
        })

        handle(socket, 'startGame', () => {
            const lobby = lobbies.get(socket.data.lobbyCode)
            if (!lobby || lobby.host !== socket.data.pid) return false
            if (lobby.state === 'ingame') return false
            // Count the players who are here first. Too few: change nothing, the absent may still come back.
            // After a match "here" means the player has pressed PLAY AGAIN and rejoined (isHere).
            const here = lobby.players.filter(isHere)
            const waitWord = lobby.state === 'ended' ? 'to press PLAY AGAIN' : 'to come back'
            if (here.length < RULES.players.min) {
                if (here.length < lobby.players.length) {
                    socket.emit('lobbyError', { message: `waiting for ${RULES.players.min - here.length} player(s) ${waitWord}` })
                    return true
                }
                return joinFailed(socket, `need ${RULES.players.min} players`)
            }
            // Enough are here, but someone is still away: the first START waits, the second goes without them
            const away = lobby.players.length - here.length
            if (away > 0 && !lobby.startAgain) {
                lobby.startAgain = true
                socket.emit('lobbyError', { message: `waiting for ${away} player(s) ${waitWord}; press START again to go without them` })
                return true
            }
            lobby.startAgain = false
            for (const p of lobby.players) if (!here.includes(p)) detach(lobby, p)
            lobby.players = here
            const seed = opt.seed !== null ? opt.seed : crypto.randomInt(1, 2 ** 31 - 1)
            // the first hunter of a room is drawn by lot; after that the role goes round
            const order = lobby.players.map((p) => p.pid)
            lobby.lastHunter = lobby.match?.hunterId ?? lobby.lastHunter ?? null
            const next = lobby.lastHunter ? Match.nextHunter(order, lobby.lastHunter, () => crypto.randomInt(0, 1000) / 1000) : null
            lobby.match = new Match({ map: opt.maps[lobby.mapName], players: order, seed, ...(next ? { hunterId: next } : {}) })
            if (opt.onMatch) opt.onMatch(lobby.match)   // test-only hook: server/index.cjs passes no onMatch, so nothing is exposed
            lobby.state = 'ingame'
            lobby.ticks = 0
            lobby.vis = new Map()
            lobby.hunterLit = true   // the hunter starts with its flashlight on, as in the old game
            lobby.loading = true
            lobby.loadingSince = clock()
            lobby.readySet = new Set()
            lobby.liveAt = null
            route(lobby, lobby.match.place(clock()))   // spawned: each player's own position, to load the map
            lobbyUpdate(lobby)
        })

        // "ready": the client has built the map and drawn its first frame. Once per player per match, loading only.
        handle(socket, 'ready', () => {
            const lobby = lobbies.get(socket.data.lobbyCode)
            if (!lobby || lobby.state !== 'ingame' || !lobby.loading) return true
            const p = playerBy(lobby, socket.data.pid)
            if (!p || p.socketId !== socket.id || lobby.readySet.has(p.pid)) return true
            lobby.readySet.add(p.pid)
            checkLoaded(lobby)
            return true
        })

        // "watch" { id }: a player who is out watches a living prey (the engine checks both)
        handle(socket, 'watch', (d) => {
            if (!isObj(d) || typeof d.id !== 'string' || d.id.length > 32) return false
            act(socket, (m, pid, now) => m.watch(pid, d.id, now))
        })

        handle(socket, 'playerMove', (d) => {
            if (!isObj(d) || !isNum(d.x, -60, 60) || !isNum(d.z, -60, 60)) return false
            const ry = d.ry === undefined ? 0 : d.ry
            if (!isNum(ry, -10, 10)) return false
            // lift: whole cm above the floor (the engine checks the jump); rx: head pitch in degrees
            if (d.lift !== undefined && !isNum(d.lift, 0, 1000)) return false
            if (d.rx !== undefined && !isNum(d.rx, -360, 360)) return false
            if (d.ep !== undefined && !isNum(d.ep, 0, 1e9)) return false   // correction epoch: stale reports are dropped
            // t, seq, dash: optional, for the correction diagnostics only (HH_CORRECTION_LOG)
            return act(socket, (m, pid, now) => m.move(pid, { x: d.x, z: d.z, ry, lift: d.lift, rx: d.rx, ep: d.ep, t: d.t, seq: d.seq, dash: d.dash }, now))
        })

        handle(socket, 'fearUpdate', (d) => {
            if (!isObj(d) || !isNum(d.value, 0, 1)) return false
            return act(socket, (m, pid, now) => m.setFear(pid, d.value, now))
        })

        handle(socket, 'noise', (d) => {
            if (!isObj(d) || !isNum(d.amount, 0, 1)) return false
            return act(socket, (m, pid, now) => m.noise(pid, d.amount, now))
        })

        handle(socket, 'darkness', (d) => {
            if (!isObj(d) || !isNum(d.level, 0, 1)) return false
            return act(socket, (m, pid, now) => m.setDarkness(pid, d.level, now))
        })

        handle(socket, 'doorToggle', (d) => {
            if (!isObj(d) || !isId(d.key) || typeof d.open !== 'boolean') return false
            return act(socket, (m, pid, now) => m.setDoor(pid, d.key, d.open, now))
        })

        handle(socket, 'netFired', (d) => {
            if (!isObj(d) || !isNum(d.dx, -1.001, 1.001) || !isNum(d.dy, -1.001, 1.001) || !isNum(d.dz, -1.001, 1.001)) return false   // rounding overshoot is accepted; the engine checks the length
            const lagMs = d.lagMs === undefined ? 0 : d.lagMs
            if (!isNum(lagMs, 0, 1000)) return false
            if (d.at !== undefined && !isNum(d.at, 0, 1e15)) return false
            if (d.up !== undefined && !isNum(d.up, -5, 5)) return false
            if (d.target !== undefined && !isId(d.target)) return false
            if (d.stop !== undefined && !isNum(d.stop, 0, 100)) return false
            if (d.seenX !== undefined && !(isNum(d.seenX, -1000, 1000) && isNum(d.seenZ, -1000, 1000) && isNum(d.seenLift, -100, 300))) return false
            return act(socket, (m, pid, now) => m.fire(pid, { dx: d.dx, dy: d.dy, dz: d.dz, lagMs, at: d.at, up: d.up, target: d.target, stop: d.stop, seenX: d.seenX, seenZ: d.seenZ, seenLift: d.seenLift }, now))
        })

        handle(socket, 'catchPrey', (d) => {
            if (!isObj(d) || !isId(d.targetId)) return false
            const lagMs = d.lagMs === undefined ? 0 : d.lagMs
            if (!isNum(lagMs, 0, 1000)) return false
            return act(socket, (m, pid, now) => m.catchPrey(pid, d.targetId, now, lagMs))
        })

        handle(socket, 'hideInLocker', (d) => {
            if (!isObj(d) || !isId(d.lockerKey)) return false
            return act(socket, (m, pid, now) => m.hide(pid, d.lockerKey, now))
        })

        handle(socket, 'leaveLocker', () => act(socket, (m, pid, now) => m.leaveLocker(pid, now)))

        handle(socket, 'pullPrey', (d) => {
            if (!isObj(d) || !isId(d.lockerKey)) return false
            return act(socket, (m, pid, now) => m.pullPrey(pid, d.lockerKey, now))
        })

        // phase: where the prey stands and the way it goes, optional; the server checks both against its own position
        handle(socket, 'phase', (d) => {
            if (!isObj(d) || d.x === undefined) return act(socket, (m, pid, now) => m.phase(pid, now))
            if (!isNum(d.x, -200, 200) || !isNum(d.z, -200, 200) || !isNum(d.dx, -1.001, 1.001) || !isNum(d.dz, -1.001, 1.001)) return false
            return act(socket, (m, pid, now) => m.phase(pid, now, { x: d.x, z: d.z, dx: d.dx, dz: d.dz }))
        })

        // decoy: the target point only; the server clamps the landing, checks walls and glass, and counts the throw
        handle(socket, 'decoy', (d) => {
            if (!isObj(d) || !isNum(d.x, -1e4, 1e4) || !isNum(d.z, -1e4, 1e4)) return false
            return act(socket, (m, pid, now) => m.throwDecoy(pid, { x: d.x, z: d.z }, now))
        })
        handle(socket, 'breathHold', () => act(socket, (m, pid, now) => m.holdBreath(pid, now)))
        // steady: a press on a beat (the beat number and the ping, as the client measured them)
        handle(socket, 'steady', (d) => {
            if (!isObj(d) || !isNum(d.beat, 0, 1e9) || !isNum(d.pingMs, 0, 1000)) return false
            return act(socket, (m, pid, now) => m.steady(pid, { beat: d.beat, pingMs: d.pingMs }, now))
        })
        handle(socket, 'breathRelease', () => act(socket, (m, pid, now) => m.releaseBreath(pid, now)))

        handle(socket, 'pickup', (d) => {
            if (!isObj(d) || !isId(d.key)) return false
            return act(socket, (m, pid, now) => m.pickup(pid, d.key, now))
        })

        handle(socket, 'escape', () => act(socket, (m, pid, now) => m.escape(pid, now)))

        // the hunter's flashlight: relayed to prey as the lit flag of its pose (dark hunter = shadow to prey)
        handle(socket, 'flashlight', (d) => {
            if (!isObj(d) || typeof d.on !== 'boolean') return false
            const lobby = lobbies.get(socket.data.lobbyCode)
            if (!lobby || lobby.state !== 'ingame' || !lobby.match || lobby.match.hunterId !== socket.data.pid) return false
            lobby.hunterLit = d.on
            lobby.match.setHunterLight(d.on)   // the cone of a sighting counts in the prey's heart
            return true
        })

        socket.on('disconnect', () => {
            const lobby = lobbies.get(socket.data.lobbyCode)
            if (!lobby) return
            const pid = socket.data.pid
            const p = playerBy(lobby, pid)
            if (!p || p.socketId !== socket.id) return   // evicted by a rejoin, or not the live socket
            p.socketId = null
            try { disconnected(lobby, p, pid) } catch (err) { stats.errors++; opt.log(`disconnect: ${err.stack}`) }
        })
        const disconnected = (lobby, p, pid) => {
            if (lobby.state === 'ingame' && lobby.match) {
                route(lobby, lobby.match.setAway(pid, clock()))
                afterAction(lobby)
            } else {
                // waiting or ended: the player may come back with its token (WAITING_AWAY_MS, or away.limitMs after a match)
                p.goneAt = clock()
                passHost(lobby)
                lobbyUpdate(lobby)
            }
        }
    })

    // Voice between two players: out players hear only out players; living players hear only living players.
    // Outside a running match (or after it) nothing is held back.
    const voiceAllowed = (code, fromPid, toPid) => {
        const lobby = lobbies.get(code)
        if (!lobby || !lobby.match || lobby.state !== 'ingame' || lobby.match.isEnded()) return true
        if (!lobby.match.players.has(fromPid) || !lobby.match.players.has(toPid)) return false
        return lobby.match.isOut(fromPid) === lobby.match.isOut(toPid)
    }

    return {
        lobbies,
        stats,
        voiceAllowed,
        step,
        tickAll,
        clock,
        getLobby: (code) => lobbies.get(code),
        // socket id of a player in a lobby (voice relays route by player id, then translate)
        socketIdOf: (code, pid) => { const l = lobbies.get(code); return l ? socketOf(l, pid) : null },
        close: () => {
            if (timer) clearInterval(timer)
            lobbies.clear()
        },
    }
}

module.exports = { attachSession, addressKey, RATE_LIMITS, CODE_RE, MAPS, SIGHT_M, NEAR_M, GRACE_MS, RELAY_MS, NEAR_RELAY_MS }
