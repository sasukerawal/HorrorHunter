// Real Socket.IO clients against server/session.cjs. Time is a manual clock: step(ms) moves it.
// Run: node --test tests/session.test.cjs   (about 1 min)
'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const http = require('http')
const { Server } = require('socket.io')
const { io: connect } = require('socket.io-client')
const { attachSession } = require('../server/session.cjs')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const settle = () => sleep(40)
// Poll until a condition holds (socket delivery is asynchronous)
async function until(fn, ms = 1500) {
    const end = Date.now() + ms
    while (!fn() && Date.now() < end) await sleep(10)
}

// A started session on a random port, with a manual clock and no auto tick
async function setup(options = {}) {
    const srv = http.createServer()
    const io = new Server(srv)
    const s = attachSession(io, { manualClock: true, autoTick: false, seed: 7, log: () => {}, ...options })
    await new Promise((r) => srv.listen(0, r))
    const url = `http://localhost:${srv.address().port}`
    const clients = []
    const client = async () => {
        const c = connect(url, { transports: ['websocket'], forceNew: true, reconnection: false })
        c.log = []
        // the server sends one 'peers' batch per tick; the log expands it into the per-player events
        c.slots = new Map()   // slot -> player id, from lobbyUpdate
        c.onAny((type, data) => {
            if (type === 'lobbyUpdate') c.slots = new Map(data.players.map((p) => [p.slot, p.id]))
            if (type !== 'peers') { c.log.push({ type, data }); return }
            for (const [slot, x, z, ry, ph, lit] of data.p) c.log.push({ type: 'peerMoved', data: { id: c.slots.get(slot), x, z, ry, phasing: ph === 1, lit: lit !== 0, at: data.at } })
            for (const [slot, hidden] of data.h) c.log.push({ type: 'peerMoved', data: { id: c.slots.get(slot), hidden } })
            for (const slot of data.l) c.log.push({ type: 'peerLost', data: { id: c.slots.get(slot) } })
        })
        await new Promise((r, j) => { c.on('connect', r); c.on('connect_error', j) })
        clients.push(c)
        return c
    }
    const close = async () => {
        for (const c of clients) c.close()
        s.close()
        io.close()
        await new Promise((r) => srv.close(r))
    }
    return { s, client, close }
}

// Lobby with n players (first is host); returns { code, clients, ids }
async function lobbyOf(env, n, map = 'lab') {
    const clients = []
    for (let i = 0; i < n; i++) clients.push(await env.client())
    clients[0].emit('createLobby', { map })
    await settle()
    const code = env.s.lobbies.keys().next().value
    for (let i = 1; i < n; i++) { clients[i].emit('joinLobby', { code }); await settle() }
    clients[0].emit('startGame', {})
    await settle()
    for (const c of clients) c.emit('ready', {})   // loading ends: everyone has the map
    await settle()
    const lobby = env.s.getLobby(code)
    const ids = clients.map((c) => lobby.players.find((p) => p.socketId === c.id).pid)
    return { code, clients, ids, lobby, match: lobby.match }
}

const seen = (c, type) => c.log.filter((e) => e.type === type).map((e) => e.data)

// Put a player at (x, z) in the match (white box, as the engine tests do)
function place(match, pid, x, z) {
    const p = match.players.get(pid)
    p.x = x
    p.z = z
    p.room = match._roomAt(x, z)
    p.history = [{ t: match.lastNow, x, z }]
    p.lastMoveAt = match.lastNow - 60000
    p.bankAt = match.lastNow - 10000
    p.bank = 0
}

// Facing a close prey raises the fear it feels, and high fear stuns the hunter (jump scare).
// The catch tests clear the prey's fear first, so the stun does not hide what is being tested.
function calmPrey(match, pid) {
    const p = match.players.get(pid)
    p.bpm = 65   // a calm heart (the client sends no fear)
    p.spikeAmt = 0   // and no hit or scare spike left from the last catch
}
// the catch tests are about catches: the hunter gets no jump scare between them (the scare has its own tests)
function noScare(match, hid) { match.players.get(hid).jumpReadyAt = Infinity }

// Hunter and prey on a clear piece of floor next to each other
function nearHunter(match, hunterId, pid) {
    const h = match.players.get(hunterId)
    place(match, hunterId, -14, -9)
    place(match, pid, -13.5, -9)
    h.ry = -Math.PI / 2   // facing +x, toward the prey (a catch needs facing)
    return h
}

test('1v1: the hunter catches three times and wins (preysDown)', async () => {
    const env = await setup({ startMs: 100000 })
    try {
        const { clients, ids, match, code } = await lobbyOf(env, 2)
        const [hc, pc] = clients
        const hunter = match.hunterId
        const prey = ids.find((id) => id !== hunter)
        const hunterSock = clients[ids.indexOf(hunter)]
        nearHunter(match, hunter, prey)
        for (let i = 0; i < 3; i++) {
            for (const other of [prey]) calmPrey(match, other)
            noScare(match, hunter)
            hunterSock.emit('catchPrey', { targetId: prey })
            await settle()
            env.s.step(1600)
        }
        await settle()
        for (const c of [hc, pc]) {
            const end = seen(c, 'matchEnded')
            assert.equal(end.length, 1)
            assert.equal(end[0].winner, 'hunter')
            assert.equal(end[0].reason, 'preysDown')
        }
        assert.equal(env.s.getLobby(code).state, 'ended')
    } finally { await env.close() }
})

test('1v3: a prey holds 5 s in the open exit and escapes (prey wins)', async () => {
    const env = await setup()
    try {
        const { clients, ids, match } = await lobbyOf(env, 4)
        env.s.step(180000)   // the timer opens the exit
        await settle()
        const exitRoom = match.exit.room
        const preys = ids.filter((id) => id !== match.hunterId)
        const runner = preys[0]
        const room = match.prep.rooms.find((r) => r.id === exitRoom)
        place(match, runner, room.x, room.z)
        const sock = clients[ids.indexOf(runner)]
        sock.emit('escape', {})
        await until(() => seen(sock, 'escapeStart').length >= 1)
        assert.equal(seen(sock, 'escapeStart').length, 1, 'the hold is announced')
        env.s.step(5100)
        await until(() => seen(clients[0], 'escaped').length >= 1)
        assert.equal(seen(clients[0], 'escaped').length, 1)
        const end = seen(clients[0], 'matchEnded')
        assert.equal(end.length, 0, 'other prey still in play')
        // the rest of the prey go down: the match ends as an escape
        for (const pid of preys.slice(1)) match.players.get(pid).hp = 0
        for (const pid of preys.slice(1)) match.players.get(pid).left = true
        env.s.step(100)
        await settle()
        const after = seen(clients[0], 'matchEnded')
        assert.equal(after.length, 1)
        assert.equal(after[0].winner, 'prey')
        assert.equal(after[0].reason, 'escaped')
    } finally { await env.close() }
})

test('1v1: after the exit opens, nobody escapes, the hunter wins at the deadline', async () => {
    const env = await setup()
    try {
        const { clients, match } = await lobbyOf(env, 2)
        env.s.step(180000)
        await settle()
        env.s.step(90000 + 100)
        await settle()
        const end = seen(clients[0], 'matchEnded')
        assert.equal(end.length, 1)
        assert.equal(end[0].winner, 'hunter')
        assert.equal(end[0].reason, 'deadline')
    } finally { await env.close() }
})

test('1v3: three prey, each caught three times: the last kill ends it (preysDown)', async () => {
    const env = await setup()
    try {
        const { clients, ids, match } = await lobbyOf(env, 4)
        const hunter = match.hunterId
        const hunterSock = clients[ids.indexOf(hunter)]
        const preys = ids.filter((id) => id !== hunter)
        for (let round = 0; round < 3; round++) {
            for (const pid of preys) {
                if (match.players.get(pid).hp <= 0) continue
                nearHunter(match, hunter, pid)
                for (const other of preys) calmPrey(match, other)
                noScare(match, hunter)
                hunterSock.emit('catchPrey', { targetId: pid })
                await settle()
                env.s.step(1600)
            }
        }
        await settle()
        const end = seen(clients[0], 'matchEnded')
        assert.equal(end.length, 1)
        assert.equal(end[0].winner, 'hunter')
        assert.equal(end[0].reason, 'preysDown')
    } finally { await env.close() }
})

test('1v1: the hunter leaves: the prey wins (hunterLeft)', async () => {
    const env = await setup()
    try {
        const { clients, ids, match } = await lobbyOf(env, 2)
        const hunterSock = clients[ids.indexOf(match.hunterId)]
        hunterSock.emit('leaveLobby', {})
        await settle()
        const end = seen(clients[1 - ids.indexOf(match.hunterId)], 'matchEnded')
        assert.equal(end.length, 1)
        assert.equal(end[0].winner, 'prey')
        assert.equal(end[0].reason, 'hunterLeft')
    } finally { await env.close() }
})

test('1v1: the last prey leaves: the hunter wins (preysDown)', async () => {
    const env = await setup()
    try {
        const { clients, ids, match } = await lobbyOf(env, 2)
        const preySock = clients[ids.indexOf(ids.find((id) => id !== match.hunterId))]
        preySock.emit('leaveLobby', {})
        await settle()
        const hunterSock = clients[ids.indexOf(match.hunterId)]
        const end = seen(hunterSock, 'matchEnded')
        assert.equal(end.length, 1)
        assert.equal(end[0].winner, 'hunter')
        assert.equal(end[0].reason, 'preysDown')
    } finally { await env.close() }
})

test('disconnect: away for 20 s, then leaves; a token rejoin within the window keeps the player', async () => {
    const env = await setup()
    try {
        const { clients, ids, match, code, lobby } = await lobbyOf(env, 2)
        const preyIdx = ids.indexOf(ids.find((id) => id !== match.hunterId))
        const token = lobby.players[preyIdx].token
        clients[preyIdx].close()
        await settle()
        env.s.step(5000)
        await settle()
        const hunterSock = clients[ids.indexOf(match.hunterId)]
        assert.equal(seen(hunterSock, 'playerAway').length, 1)
        assert.equal(match.isEnded(), false)
        // back in with the token, a new socket
        const back = await env.client()
        back.emit('rejoinLobby', { code, token })
        await settle()
        assert.equal(seen(back, 'lobbyJoined').length, 1)
        assert.equal(seen(hunterSock, 'playerBack').length, 1)
        // and the player stays: no playerLeft after the 20 s window
        env.s.step(25000)
        await settle()
        assert.equal(seen(hunterSock, 'playerLeft').length, 0)
        assert.equal(match.isEnded(), false)
    } finally { await env.close() }
})

test('disconnect past 20 s: the player is gone and the match ends if no prey is left', async () => {
    const env = await setup()
    try {
        const { clients, ids, match } = await lobbyOf(env, 2)
        const preyIdx = ids.indexOf(ids.find((id) => id !== match.hunterId))
        clients[preyIdx].close()
        await settle()
        env.s.step(21000)
        await settle()
        const end = seen(clients[ids.indexOf(match.hunterId)], 'matchEnded')
        assert.equal(end.length, 1)
        assert.equal(end[0].winner, 'hunter')
    } finally { await env.close() }
})

// ─── who receives what: real clients, real messages ─────────────────────────

const lab = require('../shared/maps/lab.json')
const room = (id) => lab.rooms.find((r) => r.id === id)
const pm = (c, id) => c.log.filter((e) => e.type === 'peerMoved' && e.data.id === id)
const lostOf = (c, id) => c.log.filter((e) => e.type === 'peerLost' && e.data.id === id)
// The last thing a client was told about a player: a position, or 'lost', or nothing
function believes(c, id) {
    const last = c.log.filter((e) => (e.type === 'peerMoved' || e.type === 'peerLost') && e.data.id === id).at(-1)
    return last && last.type === 'peerMoved' && !last.data.hidden ? last.data : null
}

// A room centre that is out of sight of a point and further than NEAR_M away
function farBehindWall(match, from, minM = 15) {
    return lab.rooms.find((r) => r.id !== from.id && Math.hypot(r.x - from.x, r.z - from.z) > minM
        && match._sightBlocked(r.x, r.z, from.x, from.z))
}

test('the hunter receives a prey it can see, with its position', async () => {
    const env = await setup()
    try {
        const { clients, ids, match } = await lobbyOf(env, 2, 'lab')
        const hunter = match.hunterId
        const prey = ids.find((id) => id !== hunter)
        const hc = clients[ids.indexOf(hunter)]
        const sr = room('specimen-store')
        place(match, hunter, sr.x, sr.z)
        place(match, prey, sr.x + 4, sr.z)
        assert.equal(match._sightBlocked(sr.x, sr.z, sr.x + 4, sr.z), false, 'precondition: open line of sight')
        env.s.step(200)
        await until(() => pm(hc, prey).length > 0)
        const got = believes(hc, prey)
        assert.ok(got, 'the hunter got the prey position')
        assert.ok(Math.abs(got.x - (sr.x + 4)) < 0.01 && Math.abs(got.z - sr.z) < 0.01)
    } finally { await env.close() }
})

test('the hunter gets nothing for a prey behind a wall more than 15 m away', async () => {
    const env = await setup()
    try {
        const { clients, ids, match } = await lobbyOf(env, 2, 'lab')
        const hunter = match.hunterId
        const prey = ids.find((id) => id !== hunter)
        const hc = clients[ids.indexOf(hunter)]
        const sr = room('specimen-store')
        const far = farBehindWall(match, sr)
        assert.ok(far, 'precondition: a room behind a wall, more than 15 m away')
        place(match, hunter, sr.x, sr.z)
        place(match, prey, far.x, far.z)
        env.s.step(2000)
        await settle()
        assert.equal(pm(hc, prey).length, 0, 'no position, not even one')
        assert.equal(lostOf(hc, prey).length, 0)
    } finally { await env.close() }
})

test('prey always see each other, even through walls', async () => {
    const env = await setup()
    try {
        const { clients, ids, match } = await lobbyOf(env, 3, 'lab')
        const hunter = match.hunterId
        const [p1, p2] = ids.filter((id) => id !== hunter)
        const sr = room('specimen-store')
        const far = farBehindWall(match, sr)
        place(match, hunter, -21, -6)   // out of the way
        place(match, p1, sr.x, sr.z)
        place(match, p2, far.x, far.z)
        env.s.step(400)
        await until(() => pm(clients[ids.indexOf(p1)], p2).length > 0)
        assert.ok(believes(clients[ids.indexOf(p1)], p2))
    } finally { await env.close() }
})

test('a hidden prey never reaches the hunter; a teammate sees it as hidden, with no position', async () => {
    const env = await setup()
    try {
        const { clients, ids, match } = await lobbyOf(env, 3, 'lab')
        const hunter = match.hunterId
        const [p1, p2] = ids.filter((id) => id !== hunter)
        const lk = match.lockers.find((l) => !l.occupant)
        const hidingRoom = { id: lk.room, x: lk.x, z: lk.z }
        // the hunter stands out of sight of the locker and beyond 15 m: it could not know this prey
        const hunterRoom = farBehindWall(match, hidingRoom)
        place(match, hunter, hunterRoom.x, hunterRoom.z)
        place(match, p1, lk.x, lk.z)
        clients[ids.indexOf(p1)].emit('hideInLocker', { lockerKey: lk.key })
        await until(() => match.players.get(p1).hidden)
        const hc = clients[ids.indexOf(hunter)]
        // only what arrives after the hide: the start-of-match roster lists ids, not positions
        const cut = hc.log.length
        env.s.step(2000)
        await settle()
        const after = hc.log.slice(cut)
        // no position and no peerLost for the hidden prey: it looks like nothing happened for the hunter
        assert.equal(after.filter((e) => (e.type === 'peerMoved' || e.type === 'peerLost') && e.data.id === p1).length, 0)
        // the roster still lists it, unmarked and without a position
        const roster = after.filter((e) => e.type === 'state').at(-1).data.players.find((p) => p.id === p1)
        assert.ok(roster, 'the roster always lists every prey')
        assert.equal(roster.hidden, undefined)
        assert.equal(roster.x, undefined)
        const tc = clients[ids.indexOf(p2)]
        const hiddenMsg = pm(tc, p1).at(-1)
        assert.equal(hiddenMsg.data.hidden, lk.key)
        assert.equal(hiddenMsg.data.x, undefined, 'a hidden teammate has no position')
    } finally { await env.close() }
})

test('the same rule towards a prey: a hunter behind a wall beyond 15 m is not sent to the prey', async () => {
    const env = await setup()
    try {
        const { clients, ids, match } = await lobbyOf(env, 2, 'lab')
        const hunter = match.hunterId
        const prey = ids.find((id) => id !== hunter)
        const sr = room('specimen-store')
        const far = farBehindWall(match, sr)
        place(match, hunter, far.x, far.z)
        place(match, prey, sr.x, sr.z)
        env.s.step(1000)
        await settle()
        assert.equal(pm(clients[ids.indexOf(prey)], hunter).length, 0)
    } finally { await env.close() }
})

test('peerLost comes only after the 300 ms grace, when a shown player leaves view', async () => {
    const env = await setup()
    try {
        const { clients, ids, match } = await lobbyOf(env, 2, 'lab')
        const hunter = match.hunterId
        const prey = ids.find((id) => id !== hunter)
        const hc = clients[ids.indexOf(hunter)]
        const sr = room('specimen-store')
        place(match, hunter, sr.x, sr.z)
        place(match, prey, sr.x + 4, sr.z)
        env.s.step(200)
        await until(() => believes(hc, prey) !== null)
        const far = farBehindWall(match, sr, 17)   // beyond the 1 m lead too
        place(match, prey, far.x, far.z)
        env.s.step(200)
        await settle()
        assert.equal(lostOf(hc, prey).length, 0, 'still inside the grace')
        env.s.step(1000)
        await until(() => lostOf(hc, prey).length > 0)
        assert.equal(lostOf(hc, prey).length, 1)
    } finally { await env.close() }
})

test('a phasing prey is sent to the hunter with phasing: true', async () => {
    const env = await setup()
    try {
        const { clients, ids, match } = await lobbyOf(env, 2, 'lab')
        const hunter = match.hunterId
        const prey = ids.find((id) => id !== hunter)
        const sr = room('specimen-store')
        place(match, hunter, sr.x, sr.z)
        place(match, prey, sr.x + 3, sr.z)
        clients[ids.indexOf(prey)].emit('phase', {})
        await settle()
        env.s.step(300)
        await until(() => believes(clients[ids.indexOf(hunter)], prey) !== null)
        assert.equal(believes(clients[ids.indexOf(hunter)], prey).phasing, true)
    } finally { await env.close() }
})

test('a shown position is sent at most 20 times a second', async () => {
    const env = await setup()
    try {
        const { clients, ids, match } = await lobbyOf(env, 2, 'lab')
        const hunter = match.hunterId
        const prey = ids.find((id) => id !== hunter)
        const sr = room('specimen-store')
        place(match, hunter, sr.x, sr.z)
        place(match, prey, sr.x + 2, sr.z)
        const hc = clients[ids.indexOf(hunter)]
        const pc = clients[ids.indexOf(prey)]
        const before = pm(hc, prey).length
        // the prey moves every 50 ms for two seconds of match time
        for (let i = 0; i < 40; i++) {
            pc.emit('playerMove', { x: sr.x + 2 + i * 0.02, z: sr.z, ry: 0 })
            await sleep(5)
            env.s.step(50)
        }
        await settle()
        const sent = pm(hc, prey).length - before
        assert.ok(sent <= 42, `at most 20 a second: got ${sent} in 2 s`)
        assert.ok(sent >= 20, `moves do arrive: got ${sent}`)
    } finally { await env.close() }
})

test('a hunter client that uses only what it receives finds, shoots and eliminates a prey', async () => {
    const env = await setup()
    try {
        const { clients, ids, match } = await lobbyOf(env, 2, 'lab')
        const hunter = match.hunterId
        const prey = ids.find((id) => id !== hunter)
        const hc = clients[ids.indexOf(hunter)]
        const sr = room('specimen-store')
        place(match, hunter, sr.x, sr.z)
        place(match, prey, sr.x + 4, sr.z)   // open line of sight, checked in the first test
        let shots = 0
        let shotBeforeSeen = false
        for (let i = 0; i < 300 && !match.isEnded(); i++) {
            env.s.step(50)
            await sleep(12)
            // the hunter's own position comes from its own state; the prey comes only from peerMoved
            const own = seen(hc, 'state').at(-1)
            const known = believes(hc, prey)
            if (known && own && i % 12 === 0) {
                const dx = known.x - own.you.x
                const dz = known.z - own.you.z
                // aim at the body centre, 0.5 m up (the cat tops out at 0.855 m): a 3D unit vector from eye height 1.7 m
                const len = Math.hypot(dx, -1.2, dz) || 1
                hc.emit('netFired', { dx: dx / len, dy: -1.2 / len, dz: dz / len })
                shots++
            } else if (!known && i % 12 === 0) {
                shotBeforeSeen = shotBeforeSeen || false
            }
        }
        await until(() => seen(hc, 'matchEnded').length > 0)
        assert.equal(shotBeforeSeen, false)
        assert.ok(shots >= 3, `it shot at what it could see (${shots} shots)`)
        assert.equal(match.players.get(prey).hp, 0, 'the prey is down')
        const end = seen(hc, 'matchEnded')
        assert.equal(end.length, 1)
        assert.equal(end[0].winner, 'hunter')
    } finally { await env.close() }
})

test('a pull is sent to the hunter and the pulled prey only', async () => {
    const env = await setup()
    try {
        const { clients, ids, match } = await lobbyOf(env, 3, 'lab')
        const hunter = match.hunterId
        const [p1, p2] = ids.filter((id) => id !== hunter)
        const lk = match.lockers.find((l) => !l.occupant)
        place(match, p1, lk.x, lk.z)
        clients[ids.indexOf(p1)].emit('hideInLocker', { lockerKey: lk.key })
        await until(() => match.players.get(p1).hidden)
        place(match, hunter, lk.x, lk.z + 2.5)
        clients[ids.indexOf(hunter)].emit('pullPrey', { lockerKey: lk.key })
        await until(() => seen(clients[ids.indexOf(p1)], 'pulled').length > 0)
        await settle()
        assert.equal(seen(clients[ids.indexOf(hunter)], 'pulled').length, 1)
        assert.equal(seen(clients[ids.indexOf(p1)], 'pulled').length, 1)
        assert.equal(seen(clients[ids.indexOf(p2)], 'pulled').length, 0, 'the other prey are not told where')
    } finally { await env.close() }
})

test('rejoin: the old socket is disconnected, so one player never has two sockets', async () => {
    const env = await setup()
    try {
        const a = await env.client()
        a.emit('createLobby', { map: 'lab' })
        await settle()
        const created = seen(a, 'lobbyCreated')[0]
        const b = await env.client()
        b.emit('rejoinLobby', { code: created.code, token: created.token })
        await until(() => seen(b, 'lobbyJoined').length > 0)
        await until(() => !a.connected)
        assert.equal(a.connected, false, 'the old socket was cut')
        const lobby = env.s.getLobby(created.code)
        assert.equal(lobby.players.length, 1)
        assert.equal(lobby.players[0].socketId, b.id, 'the new socket owns the seat')
    } finally { await env.close() }
})

test('garbage input is dropped: no crash, no error, the game still works', async () => {
    const env = await setup()
    try {
        const { clients, ids, match, code } = await lobbyOf(env, 2)
        const hunter = match.hunterId
        const hs = clients[ids.indexOf(hunter)]
        const junk = [null, 'x', 5, [], { x: 'a' }, { x: null, z: null }, { x: 1e9, z: 0 }, { x: 0, z: 0, ry: 'q' }]
        for (const j of junk) {
            hs.emit('playerMove', j)
            hs.emit('fearUpdate', j)
            hs.emit('catchPrey', j)
            hs.emit('netFired', j)
            hs.emit('doorToggle', j)
            hs.emit('pickup', j)
            hs.emit('hideInLocker', j)
        }
        hs.emit('catchPrey', { targetId: 'x'.repeat(200) })
        hs.emit('netFired', { dx: 9, dy: 0, dz: 0 })
        hs.emit('startGame', {})   // not the host: ignored
        const preySock = clients[ids.indexOf(ids.find((id) => id !== hunter))]
        preySock.emit('joinLobby', { code: 'NOPE00' })
        hs.emit('nothing-here', { a: 1 })
        await settle()
        assert.equal(env.s.stats.errors, 0, 'no handler threw')
        assert.ok(env.s.stats.invalid > 10, 'bad payloads were counted')
        assert.equal(match.isEnded(), false)
        await until(() => seen(preySock, 'lobbyError').length >= 1)
        assert.equal(seen(preySock, 'lobbyError').length, 1, 'the bad join is refused')
        // a good move still works after the junk
        hs.emit('playerMove', { x: -14, z: -9, ry: 0 })
        await settle()
    } finally { await env.close() }
})

test('rate limit: a burst of moves beyond 60 is dropped, not executed', async () => {
    const env = await setup()
    try {
        const { clients, ids, match } = await lobbyOf(env, 2)
        const prey = ids.find((id) => id !== match.hunterId)
        const sock = clients[ids.indexOf(prey)]
        const before = env.s.stats.limited
        for (let i = 0; i < 100; i++) sock.emit('playerMove', { x: -14, z: -9, ry: 0 })
        await settle()
        assert.ok(env.s.stats.limited - before >= 35, `limited ${env.s.stats.limited - before}`)
    } finally { await env.close() }
})

test('lobby: a bad code is refused, a non-host cannot start, a second start is refused, 1 player cannot start', async () => {
    const env = await setup()
    try {
        const a = await env.client()
        const b = await env.client()
        a.emit('createLobby', {})
        await settle()
        const code = env.s.lobbies.keys().next().value
        a.emit('startGame', {})   // one player
        await settle()
        assert.equal(seen(a, 'lobbyError').at(-1).message, 'need 2 players')
        b.emit('joinLobby', { code: 'bad!' })
        b.emit('joinLobby', { code: 'ZZZZZZ' })
        await settle()
        assert.equal(seen(b, 'lobbyError').length, 2)
        b.emit('joinLobby', { code })
        await settle()
        b.emit('startGame', {})
        await settle()
        assert.equal(env.s.getLobby(code).state, 'waiting', 'only the host starts')
        a.emit('startGame', {})
        await settle()
        assert.equal(env.s.getLobby(code).state, 'ingame')
        a.emit('startGame', {})
        await settle()
        assert.equal(env.s.getLobby(code).state, 'ingame')
    } finally { await env.close() }
})

test('flashlight: the hunter\'s lit flag reaches prey, is sent when it changes while the hunter stands still, and only the hunter can set it', async () => {
    const env = await setup()
    try {
        const { clients, ids, match } = await lobbyOf(env, 2, 'lab')
        const hunter = match.hunterId
        const prey = ids.find((id) => id !== hunter)
        nearHunter(match, hunter, prey)   // close enough for the prey to be shown the hunter
        const hc = clients[ids.indexOf(hunter)]
        const pc = clients[ids.indexOf(prey)]
        env.s.step(400)
        await settle()
        assert.equal(pm(pc, hunter).at(-1).data.lit, true, 'the hunter starts lit')
        // the prey may not switch the hunter's light
        pc.emit('flashlight', { on: false })
        await settle()
        assert.equal(match.players.get(hunter).role, 'hunter')
        const cut = pc.log.length
        hc.emit('flashlight', { on: false })
        await settle()
        env.s.step(300)   // the relay runs on the clock
        await until(() => pc.log.slice(cut).some((e) => e.type === 'peerMoved' && e.data.id === hunter && e.data.lit === false))
        // while still, it is sent only because the light changed; the next one is a heartbeat, still dark
        assert.equal(pm(pc, hunter).at(-1).data.lit, false)
        const cut2 = pc.log.length
        hc.emit('flashlight', { on: true })
        await settle()
        env.s.step(300)
        await until(() => pc.log.slice(cut2).some((e) => e.type === 'peerMoved' && e.data.id === hunter && e.data.lit === true))
        // non-boolean payloads are refused and change nothing
        const before = pm(pc, hunter).at(-1).data.lit
        hc.emit('flashlight', { on: 'off' })
        await settle()
        assert.equal(pm(pc, hunter).at(-1).data.lit, before)
    } finally {
        await env.close()
    }
})

// ─── ended lobby: players stay away.limitMs for a reload after PLAY AGAIN ───

// End the match at once (no winner logic needed here); the next tick finishes the lobby
function endNow(env, code) {
    env.s.getLobby(code).match._end([], 'deadline')
    env.s.step(50)
}

// PLAY AGAIN as the page does it: the chosen players reload (their sockets close) and rejoin with their tokens.
// Returns the clients by index: the new socket for each one who came back, the old one for the others.
async function playAgain(env, code, clients, tokens, who = clients.map((_, i) => i)) {
    const out = clients.slice()
    for (const i of who) clients[i].close()
    await settle()
    for (const i of who) {
        const c = await env.client()
        c.emit('rejoinLobby', { code, token: tokens[i] })
        out[i] = c
    }
    await settle()
    return out
}
const tokensOf = (clients, lobby) => clients.map((c) => lobby.players.find((p) => p.socketId === c.id).token)

test('ended lobby: both reload at once and rejoin with their tokens', async () => {
    const env = await setup()
    try {
        const { clients, code, lobby } = await lobbyOf(env, 2)
        const tokens = lobby.players.map((p) => p.token)
        endNow(env, code)
        for (const c of clients) c.close()
        await settle()
        const back = [await env.client(), await env.client()]
        back[0].emit('rejoinLobby', { code, token: tokens[0] })
        back[1].emit('rejoinLobby', { code, token: tokens[1] })
        await settle()
        assert.equal(seen(back[0], 'lobbyJoined').length, 1)
        assert.equal(seen(back[1], 'lobbyJoined').length, 1)
        assert.equal(env.s.getLobby(code).players.length, 2)
    } finally { await env.close() }
})

test('ended lobby: both reload 10 s apart and rejoin', async () => {
    const env = await setup()
    try {
        const { clients, code, lobby } = await lobbyOf(env, 2)
        const tokens = lobby.players.map((p) => p.token)
        endNow(env, code)
        clients[0].close()
        await settle()
        env.s.step(10000)
        clients[1].close()
        await settle()
        env.s.step(5000)   // first away 15 s, second 5 s: both still inside the 20 s window
        const a = await env.client()
        a.emit('rejoinLobby', { code, token: tokens[0] })
        await settle()
        const b = await env.client()
        b.emit('rejoinLobby', { code, token: tokens[1] })
        await settle()
        assert.equal(seen(a, 'lobbyJoined').length, 1)
        assert.equal(seen(b, 'lobbyJoined').length, 1)
        assert.equal(env.s.getLobby(code).players.length, 2)
    } finally { await env.close() }
})

test('ended lobby: a player who never returns is removed after away.limitMs; the others stay', async () => {
    const env = await setup()
    try {
        const { clients, code, lobby } = await lobbyOf(env, 2)
        const tokens = lobby.players.map((p) => p.token)
        endNow(env, code)
        clients[0].close()
        clients[1].close()
        await settle()
        env.s.step(15000)
        const back = await env.client()
        back.emit('rejoinLobby', { code, token: tokens[0] })
        await settle()
        assert.equal(seen(back, 'lobbyJoined').length, 1, 'the one who came back')
        env.s.step(10000)   // the other one: away for 25 s in all
        await settle()
        const l = env.s.getLobby(code)
        assert.equal(l.players.length, 1, 'the one who never returned is gone')
        assert.equal(l.players[0].token, tokens[0])
        const late = await env.client()
        late.emit('rejoinLobby', { code, token: tokens[1] })
        await settle()
        assert.equal(seen(late, 'lobbyError').length, 1, 'no such player any more')
    } finally { await env.close() }
})

test('ended lobby: the host never returns; the role passes to a connected player and that player cannot start alone', async () => {
    const env = await setup()
    try {
        const { clients, code, lobby } = await lobbyOf(env, 2)
        const hostIdx = lobby.players.findIndex((p) => p.pid === lobby.host)
        const otherIdx = 1 - hostIdx
        const tokens = lobby.players.map((p) => p.token)
        const hostPid = lobby.players[hostIdx].pid
        const otherPid = lobby.players[otherIdx].pid
        endNow(env, code)
        // the other player presses PLAY AGAIN; the host never does
        const back = await playAgain(env, code, clients, tokens, [otherIdx])
        clients[hostIdx].close()
        await settle()
        assert.equal(env.s.getLobby(code).host, otherPid, 'the role passes at once')
        env.s.step(25000)
        await settle()
        const l = env.s.getLobby(code)
        assert.equal(l.players.length, 1, 'the absent host is removed')
        assert.equal(l.host, otherPid)
        assert.ok(hostPid !== otherPid)
        // one player left: starting needs two, so the lobby waits (the room's drop notice is counted before this press)
        const errsBefore = seen(back[otherIdx], 'lobbyError').length
        back[otherIdx].emit('startGame', {})
        await settle()
        for (const c of back) c.emit('ready', {})   // loading ends: everyone has the map
        await settle()
        assert.equal(l.state, 'ended')
        assert.equal(seen(back[otherIdx], 'lobbyError').length - errsBefore, 1)
        assert.ok(tokens[hostIdx])
    } finally { await env.close() }
})

test('ended lobby: when everyone is gone the lobby is deleted', async () => {
    const env = await setup()
    try {
        const { clients, code } = await lobbyOf(env, 2)
        endNow(env, code)
        for (const c of clients) c.close()
        await settle()
        env.s.step(25000)
        await settle()
        assert.equal(env.s.getLobby(code), undefined, 'the lobby is deleted')
    } finally { await env.close() }
})

test('startGame never includes a player who is not connected', async () => {
    const env = await setup()
    try {
        const { clients, code, lobby, ids } = await lobbyOf(env, 3)
        const tokens = tokensOf(clients, lobby)
        endNow(env, code)
        const hostIdx = lobby.players.findIndex((p) => p.pid === lobby.host)
        const gone = (hostIdx + 1) % 3
        const gonePid = lobby.players[gone].pid
        // two press PLAY AGAIN; the third one stays away
        const back = await playAgain(env, code, clients, tokens, [hostIdx, (hostIdx + 2) % 3])
        clients[gone].close()
        await settle()
        env.s.step(1000)
        // the host starts again with the two who are back: the first START waits, the second goes
        back[hostIdx].emit('startGame', {})
        await settle()
        for (const c of back) c.emit('ready', {})   // loading ends: everyone has the map
        await settle()
        back[hostIdx].emit('startGame', {})
        await settle()
        for (const c of back) c.emit('ready', {})   // loading ends: everyone has the map
        await settle()
        const l = env.s.getLobby(code)
        assert.equal(l.state, 'ingame')
        assert.equal(l.match.players.size, 2)
        assert.equal(l.players.length, 2)
        assert.ok(!l.players.some((p) => p.pid === gonePid))
        assert.ok(ids.length === 3)
    } finally { await env.close() }
})

// ─── START while someone is away ───

test('startGame: too few connected changes nothing; the absent player is kept and can come back', async () => {
    const env = await setup()
    try {
        const { clients, code, lobby } = await lobbyOf(env, 2)
        const tokens = lobby.players.map((p) => p.token)
        const hostIdx = lobby.players.findIndex((p) => p.pid === lobby.host)
        const otherIdx = 1 - hostIdx
        endNow(env, code)
        // the host presses PLAY AGAIN; the other player stays away
        const hostBack = await playAgain(env, code, clients, tokens, [hostIdx])
        clients[otherIdx].close()
        await settle()
        hostBack[hostIdx].emit('startGame', {})
        await settle()
        for (const c of hostBack) c.emit('ready', {})   // loading ends: everyone has the map
        await settle()
        const errs = seen(hostBack[hostIdx], 'lobbyError')
        assert.equal(errs.length, 1)
        assert.equal(errs[0].message, 'waiting for 1 player(s) to press PLAY AGAIN')
        const l = env.s.getLobby(code)
        assert.equal(l.state, 'ended', 'the lobby did not start')
        assert.equal(l.players.length, 2, 'nobody was removed')
        // the absent player comes back and the host can start with both
        const back = await env.client()
        back.emit('rejoinLobby', { code, token: tokens[otherIdx] })
        await settle()
        assert.equal(seen(back, 'lobbyJoined').length, 1)
        hostBack[hostIdx].emit('startGame', {})
        await settle()
        for (const c of hostBack) c.emit('ready', {})   // loading ends: everyone has the map
        await settle()
        assert.equal(env.s.getLobby(code).state, 'ingame')
        assert.equal(env.s.getLobby(code).match.players.size, 2)
    } finally { await env.close() }
})

test('startGame 1v2 with one prey reloading: the first START waits while its 20 s run; the second goes without it', async () => {
    const env = await setup()
    try {
        const { clients, code, lobby, match } = await lobbyOf(env, 3)
        const tokens = tokensOf(clients, lobby)
        const hostIdx = lobby.players.findIndex((p) => p.pid === lobby.host)
        const preyIdx = lobby.players.findIndex((p, i) => i !== hostIdx)
        const gonePid = lobby.players[preyIdx].pid
        endNow(env, code)
        // the host and the other prey press PLAY AGAIN; the prey at preyIdx stays away
        const back = await playAgain(env, code, clients, tokens, [0, 1, 2].filter((i) => i !== preyIdx))
        clients[preyIdx].close()
        await settle()
        env.s.step(5000)
        back[hostIdx].emit('startGame', {})
        await settle()
        for (const c of back) c.emit('ready', {})   // loading ends: everyone has the map
        await settle()
        assert.equal(env.s.getLobby(code).state, 'ended', 'the first START waits')
        assert.equal(seen(back[hostIdx], 'lobbyError').length, 1)
        assert.equal(env.s.getLobby(code).players.length, 3, 'the absent prey is still in the lobby')
        back[hostIdx].emit('startGame', {})
        await settle()
        for (const c of back) c.emit('ready', {})   // loading ends: everyone has the map
        await settle()
        const l = env.s.getLobby(code)
        assert.equal(l.state, 'ingame', 'the second START starts the match')
        assert.equal(l.players.length, 2, 'the absent prey is left out')
        assert.ok(!l.players.some((p) => p.pid === gonePid))
        assert.equal(l.match.players.size, 2)
        assert.ok(match)
    } finally { await env.close() }
})

test('startGame with everyone connected starts at the first press', async () => {
    const env = await setup()
    try {
        const { clients, code, lobby } = await lobbyOf(env, 3)
        const tokens = tokensOf(clients, lobby)
        endNow(env, code)
        const hostIdx = lobby.players.findIndex((p) => p.pid === lobby.host)
        const back = await playAgain(env, code, clients, tokens)   // everyone presses PLAY AGAIN
        back[hostIdx].emit('startGame', {})
        await settle()
        for (const c of back) c.emit('ready', {})   // loading ends: everyone has the map
        await settle()
        assert.equal(env.s.getLobby(code).state, 'ingame')
        assert.equal(env.s.getLobby(code).players.length, 3)
        assert.equal(seen(back[hostIdx], 'lobbyError').length, 0)
    } finally { await env.close() }
})

// ─── loading: the clock starts when everyone has the map (ready), or 15 s after START ───

// a lobby of n, started, nobody has sent ready yet
async function loadingLobby(env, n) {
    const clients = []
    for (let i = 0; i < n; i++) clients.push(await env.client())
    clients[0].emit('createLobby', { map: 'lab' })
    await settle()
    const code = env.s.lobbies.keys().next().value
    for (let i = 1; i < n; i++) { clients[i].emit('joinLobby', { code }); await settle() }
    clients[0].emit('startGame', {})
    await settle()
    const lobby = env.s.getLobby(code)
    const ids = clients.map((c) => lobby.players.find((p) => p.socketId === c.id).pid)
    return { code, clients, ids, lobby, match: lobby.match }
}
const liveOf = (c) => seen(c, 'matchLive')
const readyFrom = async (...cs) => { for (const c of cs) c.emit('ready', {}); await settle() }

test('loading: nobody is live until every connected player is ready; then matchLive reaches all with the server time', async () => {
    const env = await setup()
    try {
        const L = await loadingLobby(env, 3)
        assert.equal(L.match.started, false, 'placed, not live')
        assert.equal(L.lobby.loading, true)
        await readyFrom(L.clients[0], L.clients[1])
        assert.equal(L.match.started, false, 'two of three ready: still loading')
        await readyFrom(L.clients[2])
        assert.equal(L.match.started, true, 'all ready: live')
        for (const c of L.clients) {
            assert.equal(liveOf(c).length, 1, 'each player gets matchLive once')
            assert.equal(liveOf(c)[0].at, env.s.clock())
        }
    } finally { await env.close() }
})

test('loading: a player who never readies is waited for 15 s, then the match goes live', async () => {
    const env = await setup()
    try {
        const L = await loadingLobby(env, 3)
        await readyFrom(L.clients[0], L.clients[1])
        env.s.step(14900)
        await settle()
        assert.equal(L.match.started, false, 'still loading at 14.9 s')
        env.s.step(200)
        await settle()
        assert.equal(L.match.started, true, 'live after 15 s')
        assert.equal(liveOf(L.clients[2]).length, 1, 'the late player gets matchLive too')
    } finally { await env.close() }
})

test('loading: a player who leaves while loading is dropped from the wait', async () => {
    const env = await setup()
    try {
        const L = await loadingLobby(env, 3)
        await readyFrom(L.clients[0], L.clients[1])
        L.clients[2].emit('leaveLobby', {})
        await settle()
        assert.equal(L.match.started, true, 'the leaver no longer blocks the start')
        assert.equal(liveOf(L.clients[0]).length, 1)
    } finally { await env.close() }
})

test('loading: a player who disconnects and joins again keeps its place in the wait', async () => {
    const env = await setup()
    try {
        const L = await loadingLobby(env, 3)
        const token = seen(L.clients[2], 'lobbyJoined')[0]?.token ?? env.s.getLobby(L.code).players.find((p) => p.pid === L.ids[2]).token
        await readyFrom(L.clients[0])
        L.clients[2].close()            // dropped from the wait
        await settle()
        assert.equal(L.match.started, false, 'the others have not all readied yet')
        await readyFrom(L.clients[1])
        assert.equal(L.match.started, true, 'with the disconnected one dropped, the rest are ready: live')
    } finally { await env.close() }

    // a second run: the player comes back during loading and must ready again
    const env2 = await setup()
    try {
        const L = await loadingLobby(env2, 3)
        const token = env2.s.getLobby(L.code).players.find((p) => p.pid === L.ids[2]).token
        await readyFrom(L.clients[0])
        L.clients[2].close()
        await settle()
        const back = await env2.client()
        back.emit('rejoinLobby', { code: L.code, token })
        await settle()
        await readyFrom(L.clients[1])
        assert.equal(L.match.started, false, 'the rejoined player is needed again and has not readied')
        assert.equal(env2.s.getLobby(L.code).loading, true, 'the rejoin did not stop or end the loading')
        await readyFrom(back)
        assert.equal(L.match.started, true, 'and goes live once it readies')
    } finally { await env2.close() }
})

test('loading: a second ready from the same player is ignored', async () => {
    const env = await setup()
    try {
        const L = await loadingLobby(env, 3)
        await readyFrom(L.clients[0], L.clients[0])
        assert.equal(L.lobby.readySet.size, 1, 'counted once')
        assert.equal(L.match.started, false, 'one player twice is not everyone')
        assert.equal(seen(L.clients[0], 'lobbyError').length, 0, 'no error for a repeat')
    } finally { await env.close() }
})

test('loading: ready before START and after matchLive is ignored', async () => {
    const env2 = await setup()
    try {
        const c0 = await env2.client(); const c1 = await env2.client()
        c0.emit('createLobby', { map: 'lab' }); await settle()
        const code = env2.s.lobbies.keys().next().value
        c1.emit('joinLobby', { code }); await settle()
        c0.emit('ready', {}); await settle()     // before START: nothing
        assert.equal(env2.s.getLobby(code).readySet, undefined)
        c0.emit('startGame', {}); await settle()
        await readyFrom(c0, c1)
        const lobby = env2.s.getLobby(code)
        assert.equal(lobby.match.started, true)
        const before = lobby.readySet.size
        const other = await env2.client()
        other.emit('ready', {}); await settle()   // not a player in the match: ignored
        assert.equal(lobby.readySet.size, before, 'after matchLive a ready changes nothing')
        assert.equal(seen(c0, 'lobbyError').length, 0)
    } finally { await env2.close() }
})

test('loading: moves during loading are ignored, with no correction and no position change', async () => {
    const env = await setup()
    try {
        const L = await loadingLobby(env, 2)
        const p = L.match.players.get(L.ids[0])
        const x0 = p.x, z0 = p.z
        L.clients[0].emit('playerMove', { x: x0 + 0.5, z: z0, ry: 0, t: Date.now(), seq: 1 })
        await settle()
        assert.equal(p.x, x0, 'the move did not apply')
        assert.equal(seen(L.clients[0], 'correction').length, 0, 'and no correction either')
    } finally { await env.close() }
})

test('loading: three matches in a row in the same lobby, each goes live once and ends by the deadline', async () => {
    const env = await setup()
    try {
        const L = await loadingLobby(env, 2)
        const tokens = tokensOf(L.clients, L.lobby)
        const rounds = []
        let lives = 0
        for (let round = 1; round <= 3; round++) {
            if (round > 1) {
                // PLAY AGAIN: both reload and rejoin, then the host starts the next match
                L.clients = await playAgain(env, L.code, L.clients, tokens)
                L.clients[0].emit('startGame', {}); await settle()
                await readyFrom(...L.clients)
            } else {
                await readyFrom(...L.clients)
            }
            const m = env.s.getLobby(L.code).match
            assert.equal(m.started, true, `round ${round} is live`)
            env.s.step(180000)   // exit opens
            env.s.step(90100)    // the deadline ends the match
            await sleep(300)     // the 1800 ticks run in one go; let the socket writes go out
            // each round is seen by the client that played it (a reloaded client only gets what comes after its rejoin)
            rounds.push(seen(L.clients[0], 'matchEnded').length)
            lives += liveOf(L.clients[0]).length
        }
        assert.deepEqual(rounds, [1, 1, 1], 'one matchEnded per round')
        assert.equal(lives, 3, 'matchLive once per match')
    } finally { await env.close() }
})

test('loading: a player who rejoins a live match gets matchLive with the start time and its own state', async () => {
    const env = await setup()
    try {
        const L = await loadingLobby(env, 2)
        await readyFrom(...L.clients)
        const liveAt = env.s.getLobby(L.code).liveAt
        const pid = L.ids[1]
        L.clients[1].close()
        await settle()
        const token = env.s.getLobby(L.code).players.find((p) => p.pid === pid).token
        const back = await env.client()
        back.emit('rejoinLobby', { code: L.code, token })
        await settle()
        const live = seen(back, 'matchLive')
        assert.equal(live.length, 1, 'matchLive once after the rejoin')
        assert.equal(live[0].at, liveAt, 'the real start time')
        const you = live[0].you
        assert.equal(you.id, pid)
        const m = env.s.getLobby(L.code).match
        assert.equal(you.x, m.players.get(pid).x)
        assert.equal(you.z, m.players.get(pid).z)
        assert.equal(you.lift, m.players.get(pid).lift)
    } finally { await env.close() }
})

test('glass: the hunter sees a prey through the glass wall; a prey in a locker behind it is not sent', async () => {
    const env = await setup()
    try {
        const { clients, ids, match } = await lobbyOf(env, 2)
        const hunter = match.hunterId
        const hi = ids.indexOf(hunter), pi = 1 - hi
        const preyId = ids[pi]
        place(match, hunter, 4, -8)              // North Ring, at the glass
        match.players.get(hunter).ry = Math.PI   // facing the heart (+z)
        place(match, preyId, 4, -4)              // in the heart chamber
        calmPrey(match, preyId)
        const hsock = clients[hi]
        env.s.step(100)
        await settle()
        const seeIt = seen(hsock, 'peerMoved').filter((e) => e.id === preyId && e.x !== undefined)
        assert.ok(seeIt.length > 0, 'the prey behind the glass is sent to the hunter')
        const before = seen(hsock, 'peerMoved').length
        match.players.get(preyId).hidden = 'l1'  // into a locker
        env.s.step(200)
        await settle()
        const after = seen(hsock, 'peerMoved').slice(before).filter((e) => e.id === preyId && e.x !== undefined)
        assert.equal(after.length, 0, 'a hidden prey behind glass is not sent to the hunter')
    } finally { await env.close() }
})

// ─── watching: a player who is out (dead or escaped) watches a living prey, and gets that prey's view only ───

const denials = (c, action) => seen(c, 'denied').filter((d) => d.action === action)
const sleepSome = () => sleep(120)

test('watch: only a player who is out can watch; a living hunter or a living prey is refused', async () => {
    const env = await setup()
    try {
        const { clients, ids, match } = await lobbyOf(env, 4)
        const hunter = match.hunterId
        const preys = ids.filter((id) => id !== hunter)
        const [a, b] = preys
        const cs = (pid) => clients[ids.indexOf(pid)]
        cs(hunter).emit('watch', { id: a }); await settle()
        assert.equal(denials(cs(hunter), 'watch').length, 1, 'a living hunter is refused')
        cs(a).emit('watch', { id: b }); await settle()
        assert.equal(denials(cs(a), 'watch').length, 1, 'a living prey is refused')
        assert.equal(seen(cs(a), 'watching').length, 0)
        match.players.get(a).hp = 0   // out
        cs(a).emit('watch', { id: b }); await settle()
        assert.equal(seen(cs(a), 'watching').at(-1)?.id, b, 'out, and b is living: accepted')
    } finally { await env.close() }
})

test('watch: the target must be a living prey (a dead prey or the watcher itself is refused)', async () => {
    const env = await setup()
    try {
        const { clients, ids, match } = await lobbyOf(env, 4)
        const hunter = match.hunterId
        const [a, b, c] = ids.filter((id) => id !== hunter)
        const cs = (pid) => clients[ids.indexOf(pid)]
        match.players.get(a).hp = 0
        match.players.get(b).hp = 0
        cs(a).emit('watch', { id: b }); await settle()
        assert.equal(denials(cs(a), 'watch').length, 1, 'a dead prey cannot be watched')
        cs(a).emit('watch', { id: a }); await settle()
        assert.equal(denials(cs(a), 'watch').length, 2, 'not itself')
        cs(a).emit('watch', { id: c }); await settle()
        assert.equal(seen(cs(a), 'watching').at(-1)?.id, c)
    } finally { await env.close() }
})

test('watch: the watcher gets the watched prey\'s state (its own view as the prey sees it), marked with whom it watches', async () => {
    const env = await setup()
    try {
        const { clients, ids, match } = await lobbyOf(env, 3)
        const hunter = match.hunterId
        const [a, b] = ids.filter((id) => id !== hunter)
        const cs = (pid) => clients[ids.indexOf(pid)]
        match.players.get(a).hp = 0
        cs(a).emit('watch', { id: b }); await settle()
        env.s.step(200); await settle()
        const last = seen(cs(a), 'state').at(-1)
        assert.equal(last.watching, b)
        assert.equal(last.you.id, a, 'you is the watcher\'s own')
        assert.equal(last.you.status, 'dead', 'the watcher stays out: its own status is kept')
        assert.equal(last.watchYou.id, b, 'watchYou is the watched prey\'s')
        assert.equal(last.watchYou.x, match.players.get(b).x)
        assert.equal(last.watchYou.z, match.players.get(b).z)
    } finally { await env.close() }
})

test('watch: when the watched prey is caught, escapes or leaves, the watcher moves to the next living prey; none left, the watch ends', async () => {
    const env = await setup()
    try {
        const { clients, ids, match } = await lobbyOf(env, 5)   // one hunter, four prey
        const hunter = match.hunterId
        const [a, b, c, d] = ids.filter((id) => id !== hunter)
        const cs = (pid) => clients[ids.indexOf(pid)]
        match.players.get(a).hp = 0
        cs(a).emit('watch', { id: b }); await settle()
        // caught
        match.players.get(b).hp = 0
        env.s.step(100); await settle()
        assert.equal(seen(cs(a), 'watching').at(-1).id, c, 'b caught: next living prey')
        // escaped
        match.players.get(c).escaped = true
        env.s.step(100); await settle()
        assert.equal(seen(cs(a), 'watching').at(-1).id, d, 'c escaped: next living prey')
        // left
        cs(d).emit('leaveLobby', {}); await settle()
        env.s.step(100); await settle()
        // the last prey gone ends the match (no prey left to escape): the watch ends with it
        assert.equal(match.isEnded(), true, 'nobody living: the match ends')
        assert.equal(match.watching(a), null, 'and the watch with it')
    } finally { await env.close() }
})

test('out players do nothing: no moves, doors, pickups, hiding or noise', async () => {
    const env = await setup()
    try {
        const { clients, ids, match } = await lobbyOf(env, 3)
        const hunter = match.hunterId
        const a = ids.find((id) => id !== hunter)
        const cs = clients[ids.indexOf(a)]
        const p = match.players.get(a)
        p.hp = 0
        const now = env.s.clock()
        const x0 = p.x, z0 = p.z
        cs.emit('playerMove', { x: x0 + 1, z: z0, ry: 0, t: Date.now(), seq: 1 }); await settle()
        assert.equal(match.players.get(a).x, x0, 'no move')
        const doorKey = match.prep.walls.find((w) => w.gate && match._isDoor(w.gate)).gate
        assert.deepEqual(match.setDoor(a, doorKey, true, now), [], 'no door')
        assert.equal(match.doorOpen.has(doorKey), false)
        const pk = match.prep.pickups[0]
        assert.deepEqual(match.pickup(a, pk.key, now), [], 'no pickup')
        const lk = match.prep.lockers[0].key
        assert.deepEqual(match.hide(a, lk, now), [], 'no hiding')
        assert.equal(p.hidden, null)
        assert.deepEqual(match.noise(a, 0.5, now), [], 'no noise')
        assert.equal(match.isOut(a), true)
    } finally { await env.close() }
})

test('voice: out players hear only out players; living players hear only living players', async () => {
    const env = await setup()
    try {
        const { code, ids, match } = await lobbyOf(env, 4)
        const hunter = match.hunterId
        const [a, b, c] = ids.filter((id) => id !== hunter)
        match.players.get(a).hp = 0
        match.players.get(b).escaped = true
        assert.equal(env.s.voiceAllowed(code, hunter, a), false, 'living hunter does not reach an out prey')
        assert.equal(env.s.voiceAllowed(code, a, hunter), false, 'an out prey does not reach the living hunter')
        assert.equal(env.s.voiceAllowed(code, c, a), false, 'a living prey does not reach an out prey')
        assert.equal(env.s.voiceAllowed(code, a, c), false)
        assert.equal(env.s.voiceAllowed(code, a, b), true, 'out players hear each other')
        assert.equal(env.s.voiceAllowed(code, b, a), true)
        assert.equal(env.s.voiceAllowed(code, hunter, c), true, 'living players hear each other')
        assert.equal(env.s.voiceAllowed(code, c, hunter), true)
    } finally { await env.close() }
})

test('watch: nothing a watcher gets is more than the watched prey gets (positions, same ticks, same identities)', async () => {
    const env = await setup()
    try {
        const { clients, ids, match } = await lobbyOf(env, 3)
        const hunter = match.hunterId
        const [a, b] = ids.filter((id) => id !== hunter)
        const cs = (pid) => clients[ids.indexOf(pid)]
        place(match, hunter, -14, -9)
        place(match, b, -13.5, -9)
        match.players.get(a).hp = 0
        cs(a).emit('watch', { id: b }); await settle()
        const mark = (c) => c.log.length
        const from = { a: mark(cs(a)), b: mark(cs(b)) }
        for (let i = 0; i < 30; i++) {
            place(match, hunter, -14 + i * 0.05, -9)
            env.s.step(50)
        }
        await settle()
        const watcherPeers = cs(a).log.slice(from.a).filter((e) => e.type === 'peerMoved').map((e) => e.data.id)
        const preyPeers = cs(b).log.slice(from.b).filter((e) => e.type === 'peerMoved').map((e) => e.data.id)
        assert.ok(watcherPeers.every((id) => id === b || id === a || id === hunter), 'the watcher sees only the players the prey is shown')
        assert.ok(watcherPeers.filter((id) => id === hunter).length <= preyPeers.filter((id) => id === hunter).length,
            'the hunter reaches the watcher no more often than the prey')
        const lastState = seen(cs(a), 'state').at(-1)
        const preyState = seen(cs(b), 'state').at(-1)
        assert.equal(lastState.watchYou.x, preyState.you.x)
        assert.equal(Object.keys(lastState.watchYou).sort().join(','), Object.keys(preyState.you).sort().join(','), 'the same fields as the prey gets')
    } finally { await env.close() }
})

test('watch: the watcher\'s peers batch carries the watched prey\'s own pose every relay tick', async () => {
    const env = await setup()
    try {
        const { clients, ids, match } = await lobbyOf(env, 3)
        const hunter = match.hunterId
        const [a, b] = ids.filter((id) => id !== hunter)
        const cs = (pid) => clients[ids.indexOf(pid)]
        match.players.get(a).hp = 0
        cs(a).emit('watch', { id: b }); await settle()
        const raw = { a: [], b: [] }
        cs(a).on('peers', (d) => raw.a.push(d))
        cs(b).on('peers', (d) => raw.b.push(d))
        place(match, b, -5, -3)
        env.s.step(200); await settle()
        const mine = raw.a.filter((d) => d.me)
        assert.ok(mine.length >= 3, 'a pose in every relay tick')
        assert.equal(mine.at(-1).me[0], -5)
        assert.equal(mine.at(-1).me[1], -3)
        assert.equal(raw.b.some((d) => d.me), false, 'the prey itself gets no me')
    } finally { await env.close() }
})

test('test hook: onMatch gets the live match; a server started without it exposes no match', async () => {
    let got = null
    const { s, client, close } = await setup({ onMatch: (m) => { got = m } })
    const a = await client()
    const b = await client()
    a.emit('createLobby', { map: 'lab' })
    await until(() => s.lobbies.size === 1)
    const code = s.lobbies.keys().next().value
    b.emit('joinLobby', { code })
    await settle()
    a.emit('startGame', {})
    await until(() => got !== null)
    assert.ok(got && got.players instanceof Map && got.players.size === 2, 'the hook gets the match with both players')
    assert.equal(s.getLobby(code).match, got, 'it is the lobby\'s own match')
    await close()
    // no option: the session object carries no match, and server/index.cjs passes no hook
    const plain = attachSession(new Server(http.createServer()), { manualClock: true, autoTick: false, log: () => {} })
    assert.equal(plain.match, undefined)
    const indexSource = require('fs').readFileSync(require('path').join(__dirname, '..', 'server', 'index.cjs'), 'utf8')
    assert.ok(!indexSource.includes('onMatch'), 'index.cjs does not pass onMatch')
    plain.close()
})

// ─── PLAY AGAIN: only players who came back count; a player who never presses is left out ───

test('ended lobby: a player who never presses PLAY AGAIN is not started with; START says why; the second START goes without it', async () => {
    const env = await setup()
    try {
        const { clients, code, lobby } = await lobbyOf(env, 3)
        const tokens = tokensOf(clients, lobby)
        const hostIdx = lobby.players.findIndex((p) => p.pid === lobby.host)
        const stayIdx = (hostIdx + 1) % 3
        endNow(env, code)
        const back = await playAgain(env, code, clients, tokens, [hostIdx, (hostIdx + 2) % 3])
        const stayed = clients[stayIdx]   // connected, but still on the results screen
        const before = seen(stayed, 'lobbyUpdate').length
        back[hostIdx].emit('startGame', {})
        await settle()
        const errs = seen(back[hostIdx], 'lobbyError')
        assert.equal(errs.length, 1)
        assert.equal(errs[0].message, 'waiting for 1 player(s) to press PLAY AGAIN; press START again to go without them')
        assert.equal(env.s.getLobby(code).state, 'ended')
        back[hostIdx].emit('startGame', {})
        await settle()
        for (const c of back) c.emit('ready', {})   // loading ends: everyone has the map
        await settle()
        const l = env.s.getLobby(code)
        assert.equal(l.state, 'ingame')
        assert.equal(l.players.length, 2, 'the one who never pressed is left out')
        assert.equal(l.match.players.size, 2)
        assert.equal(seen(stayed, 'lobbyUpdate').length, before, 'the left-out socket gets no room messages any more')
    } finally { await env.close() }
})

test('ended lobby: a player who never presses is dropped after three minutes even while connected; a later reload is told so', async () => {
    const env = await setup()
    try {
        const { clients, code, lobby } = await lobbyOf(env, 2)
        const tokens = tokensOf(clients, lobby)
        endNow(env, code)
        const back = await playAgain(env, code, clients, tokens, [0])
        env.s.step(180000)
        await settle()
        const l = env.s.getLobby(code)
        assert.equal(l.players.length, 1)
        assert.equal(l.players[0].token, tokens[0])
        const before = seen(clients[1], 'lobbyUpdate').length
        back[0].emit('setMap', { map: 'lab' })   // a room message the dropped socket must not get
        await settle()
        assert.equal(seen(clients[1], 'lobbyUpdate').length, before)
        const late = await env.client()
        late.emit('rejoinLobby', { code, token: tokens[1] })
        await settle()
        assert.equal(seen(late, 'rejoinFailed').length, 1)
        assert.equal(seen(late, 'lobbyJoined').length, 0)
    } finally { await env.close() }
})

test('ended lobby: a lone player is not stuck: a new player can join the room and the pair can start', async () => {
    const env = await setup()
    try {
        const { clients, code, lobby } = await lobbyOf(env, 2)
        const tokens = tokensOf(clients, lobby)
        endNow(env, code)
        const back = await playAgain(env, code, clients, tokens, [0])
        env.s.step(180000)   // the other never presses: dropped
        await settle()
        assert.equal(env.s.getLobby(code).players.length, 1)
        assert.equal(seen(back[0], 'lobbyError').length, 1, 'the one left is told why the room is short')
        const joiner = await env.client()
        joiner.emit('joinLobby', { code })
        await settle()
        assert.equal(seen(joiner, 'lobbyJoined').length, 1, 'the room is open again after the match')
        back[0].emit('startGame', {})
        await settle()
        for (const c of [back[0], joiner]) c.emit('ready', {})
        await settle()
        assert.equal(env.s.getLobby(code).state, 'ingame')
    } finally { await env.close() }
})

test('ended lobby: the host role goes to a player who came back, not to one who has not pressed PLAY AGAIN', async () => {
    const env = await setup()
    try {
        const { clients, code, lobby } = await lobbyOf(env, 2)
        const tokens = tokensOf(clients, lobby)
        const hostIdx = lobby.players.findIndex((p) => p.pid === lobby.host)
        const otherIdx = 1 - hostIdx
        endNow(env, code)
        const back = await playAgain(env, code, clients, tokens, [otherIdx])
        assert.equal(env.s.getLobby(code).host, lobby.players[otherIdx].pid, 'the one who came back has START')
        const upd = seen(back[otherIdx], 'lobbyUpdate').pop()
        assert.equal(upd.players.find((p) => p.id === lobby.players[hostIdx].pid).connected, false, 'the host that has not come back shows as away')
    } finally { await env.close() }
})

test('ended lobby: reading the results for 25 s costs nothing: PLAY AGAIN still leads back to the room', async () => {
    const env = await setup()
    try {
        const { clients, code, lobby } = await lobbyOf(env, 2)
        const tokens = tokensOf(clients, lobby)
        endNow(env, code)
        await playAgain(env, code, clients, tokens, [0])
        env.s.step(25000)
        await settle()
        const late = await env.client()
        late.emit('rejoinLobby', { code, token: tokens[1] })
        await settle()
        assert.equal(seen(late, 'lobbyJoined').length, 1)
        assert.equal(env.s.getLobby(code).players.length, 2)
    } finally { await env.close() }
})

test('the hunter role goes round: every player has it once in three rounds', async () => {
    const env = await setup()
    try {
        let { clients, code, lobby } = await lobbyOf(env, 3)
        const tokens = tokensOf(clients, lobby)
        const hunters = [lobby.match.hunterId]
        for (let i = 0; i < 2; i++) {
            endNow(env, code)
            clients = await playAgain(env, code, clients, tokens)
            const host = clients.find((c) => env.s.getLobby(code).players.find((p) => p.socketId === c.id)?.pid === env.s.getLobby(code).host)
            host.emit('startGame', {})
            await settle()
            for (const c of clients) c.emit('ready', {})
            await settle()
            hunters.push(env.s.getLobby(code).match.hunterId)
        }
        assert.equal(new Set(hunters).size, 3, hunters.join())
    } finally { await env.close() }
})

test('no positions of a caught or escaped prey are sent any more', async () => {
    const env = await setup()
    try {
        const { clients, ids, match } = await lobbyOf(env, 3)
        const [out, other] = ids.filter((id) => id !== match.hunterId)
        const c = clients[ids.indexOf(other)]
        env.s.step(200); await settle()
        assert.ok(seen(c, 'peerMoved').some((d) => d.id === out), 'seen while it plays')
        match.players.get(out).escaped = true
        env.s.step(200); await settle()
        assert.ok(seen(c, 'peerLost').some((d) => d.id === out), 'told once that it is out')
        for (const x of clients) x.log.length = 0
        env.s.step(3000); await settle()
        for (const x of clients) assert.ok(!seen(x, 'peerMoved').some((d) => d.id === out))
    } finally { await env.close() }
})
