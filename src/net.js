// src/net.js — network layer for the game. No Three.js, no DOM.
// createNet({ socket, storage, now }): socket is a socket.io-client Socket (or any object with
// emit, onAny, connect, connected, on), storage is sessionStorage-like (getItem, setItem, removeItem).
// It owns: typed client events, the local copy of the match, smoothing of other players,
// corrections for our own player, the match clock, and rejoin after a drop.

const SESSION_KEY = 'hh.session'
const INTERP_MS = 100          // other players are drawn this far behind server time (at least)
const INTERP_MAX_MS = 400      // ...and up to this far, when packets arrive in bursts
const EXTRAP_MAX_MS = 80       // short extrapolation past the newest sample; its speed fades out over this time
const STALE_MS = 1000          // no news this long: stop extrapolating
const SNAP_M = 2.5             // a jump bigger than this between samples is a teleport: no blending across it
const CORRECT_SNAP_M = 0.5     // corrections bigger than this snap; smaller ones blend
const CORRECT_RATE = 8         // per second: how fast a small correction blends
const CLOCK_WINDOW_MS = 2000   // server-time estimate uses the samples of the last 2 s
const MOVE_GAP_MS = 50         // at most 20 position reports a second

const lerpAngle = (a, b, f) => {
    let d = b - a
    while (d > Math.PI) d -= 2 * Math.PI
    while (d < -Math.PI) d += 2 * Math.PI
    return a + d * f
}

export function createNet({ socket, storage = null, now = () => Date.now() } = {}) {
    const listeners = new Map()
    const stats = { messages: 0, corrections: 0, snaps: 0, rejoins: 0 }

    const match = {
        code: null, map: null, pid: null, token: null,
        host: null, roster: [], state: 'out',
        hunterId: null, startedAt: null, ended: false, winner: null, reason: null,
        you: null, mine: null, watching: null, watchYou: null, watchPose: null,   // mine: the prey's decoys left and breath hold (rest of state)   // a player who is out watches a living prey: its id, and its pose
        exit: { open: false, room: null, powerAt: null, finalLeftMs: null },
        monitors: [], calmed: 0,
        players: new Map(),          // id -> { id, role, hp, status }
        doors: new Map(),            // key -> isOpen
    }

    const peers = new Map()          // id -> { samples: [{t, x, z, ry, phasing}], hidden, phasing }
    const clockSamples = []          // { diff, local }: server time minus local arrival time
    let lastDraw = null              // local time of the last picture drawn (peerPose)
    let correction = null            // { x, z } the server says our position should be
    let epoch = 0                    // the server's correction count: reports carry it, so stale ones are dropped
    let lastMoveAt = -Infinity

    // ─── local listeners ─────────────────────────────────────────

    const on = (type, fn) => {
        if (!listeners.has(type)) listeners.set(type, new Set())
        listeners.get(type).add(fn)
        return () => listeners.get(type).delete(fn)
    }
    const emitLocal = (type, data) => {
        for (const fn of listeners.get(type) || []) fn(data)
        for (const fn of listeners.get('*') || []) fn(type, data)
    }

    // The connection as the lobby needs it: 'offline' | 'rejoining' (a saved seat is being asked for) | 'online'.
    // HOST and JOIN are sent only when 'online', so they never cross a rejoin of the saved seat.
    let link = 'offline'
    let rejoinTimer = null
    const setLink = (state) => {
        clearTimeout(rejoinTimer)
        if (state === 'rejoining') { rejoinTimer = setTimeout(() => setLink('online'), 8000); rejoinTimer.unref?.() }   // no answer: do not wait for ever
        if (state === link) return
        link = state
        emitLocal('link', { state })
    }

    // ─── session storage (rejoin) ────────────────────────────────

    const saveSession = () => {
        if (storage && match.code) storage.setItem(SESSION_KEY, JSON.stringify({ code: match.code, token: match.token, pid: match.pid }))
    }
    const loadSession = () => {
        if (!storage) return null
        try { return JSON.parse(storage.getItem(SESSION_KEY) || 'null') } catch { return null }
    }
    const clearSession = () => { if (storage) storage.removeItem(SESSION_KEY) }

    // ─── server time ─────────────────────────────────────────────

    // Server time now. Each message carries server time `at`; the largest (at - arrival) over the
    // window is the least-delayed sample, so bunched or late packets do not skew it.
    const serverNow = (t = now()) => {
        while (clockSamples.length && t - clockSamples[0].local > CLOCK_WINDOW_MS) clockSamples.shift()
        if (!clockSamples.length) return t
        let best = -Infinity
        for (const s of clockSamples) if (s.diff > best) best = s.diff
        return t + best
    }

    // ─── other players: interpolation buffer ─────────────────────

    // How far behind to draw a player: long enough to cover the gap between arrivals (bursts), never less than INTERP_MS
    const renderDelay = (id) => {
        const p = peers.get(id)
        return p ? p.delayMs : INTERP_MS
    }

    const addSample = (id, data) => {
        const p = peers.get(id) || { samples: [], hidden: null, phasing: false, gapMax: 0, lastArrival: null, delayMs: INTERP_MS }
        peers.set(id, p)
        const arrived = now()
        // gaps over 400 ms are stillness, not network: they do not widen the buffer
        if (p.lastArrival !== null && arrived - p.lastArrival < 400) p.gapMax = Math.max(arrived - p.lastArrival, p.gapMax * 0.97)
        p.lastArrival = arrived
        const target = Math.min(INTERP_MAX_MS, Math.max(INTERP_MS, Math.round(p.gapMax * 1.2 + 20)))
        p.delayMs += (target - p.delayMs) * 0.2   // smoothed: the buffer never jumps
        p.hidden = null
        p.phasing = !!data.phasing
        const s = { t: data.at, x: data.x, z: data.z, ry: data.ry || 0, phasing: !!data.phasing, lit: data.lit !== false, lift: data.lift || 0, rx: data.rx || 0 }
        const last = p.samples[p.samples.length - 1]
        if (last && s.t <= last.t) return
        if (last && Math.hypot(s.x - last.x, s.z - last.z) > SNAP_M) {
            p.samples = []           // teleport (pull, reconnect): do not blend across it
            stats.snaps++
        }
        p.samples.push(s)
        if (p.samples.length > 30) p.samples.shift()
    }

    // Where to draw another player right now: interpolated 100 ms behind server time,
    // short extrapolation past the newest sample, hold when stale. null when not shown.
    function peerPose(id, t = now()) {
        lastDraw = t   // the frame's time: the picture a shot is aimed at
        const p = peers.get(id)
        if (!p || p.hidden || p.samples.length === 0) return null
        const s = p.samples
        const r = serverNow(t) - renderDelay(id)
        if (r <= s[0].t) return { x: s[0].x, z: s[0].z, ry: s[0].ry, phasing: s[0].phasing, lit: s[0].lit, lift: s[0].lift, rx: s[0].rx, mode: 'hold' }
        const last = s[s.length - 1]
        if (r >= last.t) {
            if (r - last.t > STALE_MS) return { x: last.x, z: last.z, ry: last.ry, phasing: last.phasing, lit: last.lit, lift: last.lift, rx: last.rx, mode: 'stale' }
            // velocity fades linearly to zero over EXTRAP_MAX_MS: displacement = v * (dt - dt^2 / 2T)
            const T = EXTRAP_MAX_MS / 1000
            const dt = Math.min(r - last.t, EXTRAP_MAX_MS) / 1000
            const k = dt - (dt * dt) / (2 * T)
            let vx = 0
            let vz = 0
            if (s.length >= 2) {
                const prev = s[s.length - 2]
                const kv = 1000 / ((last.t - prev.t) || 1)
                vx = (last.x - prev.x) * kv
                vz = (last.z - prev.z) * kv
            }
            return { x: last.x + vx * k, z: last.z + vz * k, ry: last.ry, phasing: last.phasing, lit: last.lit, lift: last.lift, rx: last.rx, mode: 'extrapolate' }
        }
        let i = s.length - 2
        while (i > 0 && s[i].t > r) i--
        const a = s[i]
        const b = s[i + 1]
        const f = (r - a.t) / ((b.t - a.t) || 1)
        // lift (cm) and head pitch (deg) are interpolated like the position, so a jump is drawn as a curve
        return { x: a.x + (b.x - a.x) * f, z: a.z + (b.z - a.z) * f, ry: lerpAngle(a.ry, b.ry, f), phasing: b.phasing, lit: b.lit, lift: a.lift + (b.lift - a.lift) * f, rx: a.rx + (b.rx - a.rx) * f, mode: 'interp' }
    }

    // Players currently shown to us (not hidden, not lost)
    const shownPeers = () => [...peers.keys()].filter((id) => peerPose(id) !== null)

    // ─── our own position: corrections ───────────────────────────

    // Call every frame with our predicted position. Small corrections blend in; large ones snap.
    // The player's input is never overridden: the blend only moves toward the server's position.
    function reconcile(pos, dt = 1 / 60) {
        if (!correction) return { x: pos.x, z: pos.z }
        const c = correction
        const d = Math.hypot(c.x - pos.x, c.z - pos.z)
        if (d > CORRECT_SNAP_M) {
            correction = null
            stats.snaps++
            return { x: c.x, z: c.z }
        }
        const k = Math.min(1, dt * CORRECT_RATE)
        const x = pos.x + (c.x - pos.x) * k
        const z = pos.z + (c.z - pos.z) * k
        if (Math.hypot(c.x - x, c.z - z) < 0.02) correction = null
        return { x, z }
    }

    // ─── the match copy ──────────────────────────────────────────

    const setRoster = (list) => {
        match.players = new Map()
        for (const p of list) match.players.set(p.id, { id: p.id, role: p.role, hp: p.hp, status: p.status })
    }
    const rosterSet = (id, patch) => {
        const p = match.players.get(id)
        if (p) Object.assign(p, patch)
    }

    const handlers = {
        lobbyCreated: (d) => { Object.assign(match, { code: d.code, map: d.map, pid: d.you, token: d.token, state: 'waiting' }); saveSession() },
        lobbyJoined: (d) => { Object.assign(match, { code: d.code, map: d.map, pid: d.you, token: d.token, state: 'waiting' }); saveSession() },
        lobbyUpdate: (d) => {
            match.host = d.host; match.roster = d.players; match.state = d.state; match.map = d.map
            match.slots = new Map(d.players.map((p) => [p.slot, p.id]))   // peers messages carry slots
        },
        matchStarted: (d) => { match.hunterId = d.hunter; match.ended = false; match.state = 'ingame' },   // placed; the clock starts at matchLive
        matchLive: (d) => { match.startedAt = d.at },   // loading is over: everyone has the map (or 15 s passed)
        spawned: (d) => { match.you = { ...(match.you || {}), role: d.role, x: d.x, z: d.z, room: d.room } },
        // you and preyFear come every time; the rest only when it changed (d.full), so keep what is not sent
        // watching: the id of the prey whose view this is (null: none); a new target starts with no pose
        watching: (d) => { match.watching = d.id ?? null; match.watchPose = null },
        state: (d) => {
            match.you = d.you
            match.watching = d.watching ?? null
            match.watchYou = d.watchYou ?? null   // the watched prey's own you (locker key for a hidden prey)
            if (d.preyFear !== undefined) match.preyFear = d.preyFear   // hunter only: one value, 5 % steps
            if (!d.full) return
            match.hunterId = d.hunterId
            match.exit = { ...match.exit, ...d.exit }
            match.monitors = d.monitors || match.monitors
            match.calmed = d.calmed
            match.ended = d.ended
            if (d.mine !== undefined) match.mine = d.mine
            if (d.started && match.startedAt === null) match.startedAt = d.at
            setRoster([{ id: d.you.id, role: d.you.role, hp: d.you.hp, status: d.you.status }, ...d.players])
        },
        // one batch per relay tick: p = [slot, x, z, ry, phasing], h = [slot, lockerKey], l = [slot]
        peers: (d) => {
            const idOf = (slot) => (match.slots || new Map()).get(slot)
            for (const [slot, x, z, ry, ph, lit, lift, rx] of d.p || []) {
                const id = idOf(slot)
                if (id) addSample(id, { x, z, ry, phasing: ph === 1, lit: lit !== 0, lift: lift | 0, rx: rx | 0, at: d.at })
            }
            for (const [slot, key] of d.h || []) { const id = idOf(slot); if (id) handlers.peerMoved({ id, hidden: key }) }
            for (const slot of d.l || []) { const id = idOf(slot); if (id) handlers.peerLost({ id }) }
            if (d.me) match.watchPose = { x: d.me[0], z: d.me[1], ry: d.me[2], lift: d.me[3], rx: d.me[4], at: d.at }   // a watcher's pose: the watched prey's own
        },
        peerMoved: (d) => {
            if (d.hidden) {
                const p = peers.get(d.id) || { samples: [], hidden: null, phasing: false }
                peers.set(d.id, p)
                p.samples = []
                p.hidden = d.hidden
                return
            }
            addSample(d.id, d)
        },
        // Shown players that drop out of view or hide: the same message, so the client cannot tell the difference
        peerLost: (d) => { peers.delete(d.id) },
        correction: (d) => { correction = { x: d.x, z: d.z }; epoch = d.ep ?? epoch; stats.corrections++ },
        hp: (d) => rosterSet(d.id, { hp: d.hp }),
        playerEliminated: (d) => rosterSet(d.id, { status: 'dead' }),
        escaped: (d) => rosterSet(d.id, { status: 'escaped' }),
        playerAway: (d) => rosterSet(d.id, { status: 'away' }),
        playerBack: (d) => rosterSet(d.id, { status: 'alive' }),
        playerLeft: (d) => { rosterSet(d.id, { status: 'left' }); peers.delete(d.id) },
        exitOpened: (d) => { match.exit = { ...match.exit, open: true, room: d.room, powerAt: null } },
        exitPowering: (d) => { match.exit = { ...match.exit, powerAt: serverNow() + d.ms } },
        monitorCalmed: (d) => { match.calmed = d.calmed },
        doorChanged: (d) => { match.doors.set(d.key, d.isOpen) },
        matchEnded: (d) => { match.ended = true; match.winner = d.winner; match.reason = d.reason; match.state = 'ended' },
        resumed: () => {},
        // the room has moved on without us (we were dropped): the saved room is no longer ours to rejoin
        rejoinFailed: () => { match.lostCode = loadSession()?.code ?? null; clearSession() },
    }

    // ─── inbound ────────────────────────────────────────────────

    const dispatch = (type, data) => {
        stats.messages++
        if (data && typeof data === 'object' && typeof data.at === 'number') {
            clockSamples.push({ diff: data.at - now(), local: now() })
        }
        if (handlers[type]) handlers[type](data)
        emitLocal(type, data)
        if (link === 'rejoining' && (type === 'lobbyJoined' || type === 'rejoinFailed')) setLink('online')
    }

    if (socket) {
        socket.onAny((type, data) => dispatch(type, data))
        socket.on('connect', () => {
            // after a drop (or a reload) the same player comes back with the same token
            const s = loadSession()
            if (s && s.code && s.token) {
                stats.rejoins++
                socket.emit('rejoinLobby', { code: s.code, token: s.token })
            }
            setLink(s && s.code && s.token ? 'rejoining' : 'online')
        })
        socket.on('disconnect', (reason) => {
            setLink('offline')
            // the server kicked us: socket.io does not reconnect by itself, so do it here
            if (reason === 'io server disconnect' && loadSession()) setTimeout(() => socket.connect(), 500)
        })
    }

    // ─── outbound: typed client events ───────────────────────────

    const send = (type, data) => { if (socket) socket.emit(type, data) }

    const out = {
        createLobby: (map) => send('createLobby', map ? { map } : {}),
        joinLobby: (code) => send('joinLobby', { code }),
        leaveLobby: () => { send('leaveLobby', {}); clearSession() },
        startGame: () => send('startGame', {}),
        ready: () => send('ready', {}),   // the map is built and the first frame is drawn
        watch: (id) => send('watch', { id }),   // a player who is out: the living prey to watch
        decoy: (x, z) => send('decoy', { x, z }),   // a prey throws at a floor point: the server clamps and checks it
        breathHold: () => send('breathHold', {}),   // a hidden prey holds its breath (up to the server's limit)
        breathRelease: () => send('breathRelease', {}),
        // Position reports: at most 20 a second, extra calls are dropped
        // extra: { lift, rx } = jump height in whole cm above the floor, and head pitch in whole degrees
        move: (x, z, ry, t = now(), extra = {}) => {
            if (t - lastMoveAt < MOVE_GAP_MS) return false
            lastMoveAt = t
            send('playerMove', { x, z, ry, ep: epoch, ...extra })
            return true
        },
        playerMove: (x, z, ry = 0, extra = {}) => send('playerMove', { x, z, ry, ep: epoch, ...extra }),
        doorToggle: (key, open) => send('doorToggle', { key, open }),
        steady: (data) => send('steady', data),   // the prey presses on a beat: { beat, pingMs }
        // A shot: unit vector from eye height. info: { from: {x,z,ry}, up, target }. The server hears where we stand first,
        // then at which server time we saw the target, so it can test the shot against that same picture.
        netFired: (dx, dy, dz, info = {}) => {
            if (info.from) { lastMoveAt = now(); send('playerMove', { x: info.from.x, z: info.from.z, ry: info.from.ry, ep: epoch }) }
            const id = info.target ?? info.near
            const drawT = lastDraw ?? now()   // the picture on screen, not the moment of the click
            const at = Math.max(0, Math.round((serverNow(drawT) - renderDelay(id)) * 10) / 10)
            // where the target was drawn: past the newest message this is a guess the server cannot know (peerPose extrapolates)
            const seen = info.target ? peerPose(info.target, drawT) : null
            send('netFired', { dx, dy, dz, at, up: info.up || 0,
                ...(info.target ? { target: info.target } : {}),
                ...(seen ? { seenX: Math.round(seen.x * 100) / 100, seenZ: Math.round(seen.z * 100) / 100, seenLift: Math.round(seen.lift) } : {}),
                 ...(Number.isFinite(info.stop) ? { stop: Math.round(info.stop * 100) / 100 } : {}) })
        },
        setMap: (map) => send('setMap', { map }),
        setFlashlight: (on) => send('flashlight', { on: !!on }),
        catchPrey: (targetId) => send('catchPrey', { targetId, lagMs: Math.min(1000, Math.round(renderDelay(targetId))) }),
        hideInLocker: (lockerKey) => send('hideInLocker', { lockerKey }),
        leaveLocker: () => send('leaveLocker', {}),
        pullPrey: (lockerKey) => send('pullPrey', { lockerKey }),
        // from: { x, z, dx, dz } = where we stand and the way we go, so the server tests the same wall
        phase: (from) => send('phase', from ? { x: from.x, z: from.z, dx: from.dx, dz: from.dz } : {}),
        pickup: (key) => send('pickup', { key }),
        escape: () => send('escape', {}),
    }

    return {
        match,
        stats,
        on,
        emitLocal,   // test hook: deliver a local event as the server would
        ...out,
        link: () => link,
        serverNow,
        matchClock: (t = now()) => (match.startedAt === null ? 0 : serverNow(t) - match.startedAt),
        peerPose,
        renderDelay,
        shownPeers,
        reconcile,
        // after a hidden tab or a long stall: buffered positions are old; draw the newest, do not replay
        resync: () => { for (const p of peers.values()) p.samples = p.samples.slice(-1) },
        close: () => { if (socket && socket.disconnect) socket.disconnect(); listeners.clear() },
    }
}
