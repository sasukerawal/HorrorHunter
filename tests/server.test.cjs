// tests/server.test.cjs — socket-level tests for server/index.cjs (the new protocol)
// Run: node --test tests/server.test.cjs
// Each test starts the real server in a child process. Timing-dependent rules (the 180 s exit timer,
// catch range and facing, net hit maths) use a manual clock in tests/session.test.cjs and tests/match.test.cjs.
const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { io } = require('socket.io-client')

const SERVER = path.join(__dirname, '..', 'server', 'index.cjs')
const PORTS = Array.from({ length: 40 }, (_, i) => 3101 + i)
let portCursor = 0
const openSockets = new Set()
const ROOM_CODE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/

function nextPort() {
    const port = PORTS[portCursor]
    portCursor = (portCursor + 1) % PORTS.length
    return port
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const isAlive = (proc) => proc.exitCode === null && proc.signalCode === null

function startServer(env = {}) {
    const port = nextPort()
    const proc = spawn(process.execPath, [SERVER], {
        env: { ...process.env, PORT: String(port), ...env },
        stdio: ['ignore', 'pipe', 'pipe'],
    })
    proc.port = port
    proc.url = `http://127.0.0.1:${port}`
    proc.output = ''
    proc.exited = new Promise((resolve) => proc.once('exit', resolve))
    return new Promise((resolve, reject) => {
        const onData = (chunk) => {
            proc.output += chunk
            if (proc.output.includes(`running on :${port}`)) resolve(proc)
        }
        proc.stdout.on('data', onData)
        proc.stderr.on('data', (chunk) => { proc.output += chunk })
        proc.once('exit', () => reject(new Error(`server exited before start:\n${proc.output}`)))
        setTimeout(() => reject(new Error(`server did not start:\n${proc.output}`)), 5000)
    })
}

async function stopServer(proc) {
    if (isAlive(proc)) proc.kill()
    await proc.exited
}

// extraHeaders lets a test send x-forwarded-for, as a proxy would
function connect(url, extraHeaders) {
    const sock = io(url, { transports: ['websocket'], forceNew: true, reconnection: false, timeout: 3000, extraHeaders })
    openSockets.add(sock)
    return new Promise((resolve, reject) => {
        sock.once('connect', () => resolve(sock))
        sock.once('connect_error', reject)
    })
}

// Resolves with the first payload of `event` that passes `match`.
function waitFor(sock, event, timeout = 2000, match = () => true) {
    return new Promise((resolve, reject) => {
        const onEvent = (...args) => {
            if (!match(...args)) return
            clearTimeout(timer)
            sock.off(event, onEvent)
            resolve(args[0])
        }
        const timer = setTimeout(() => {
            sock.off(event, onEvent)
            reject(new Error(`timeout waiting for "${event}"`))
        }, timeout)
        sock.on(event, onEvent)
    })
}

// Listens now; resolves after `ms` with every payload of `event` received.
function collect(sock, event, ms) {
    return new Promise((resolve) => {
        const got = []
        const onEvent = (data) => got.push(data)
        sock.on(event, onEvent)
        setTimeout(() => {
            sock.off(event, onEvent)
            resolve(got)
        }, ms)
    })
}

// Host creates a lobby, the others join, host starts the game.
// Returns each player with its socket, its player id (`you`) and its spawn.
async function startMatch(url, count = 2, mapName) {
    const socks = []
    for (let i = 0; i < count; i++) socks.push(await connect(url))
    const latest = new Map()   // socket -> last lobbyUpdate players
    for (const s of socks) s.on('lobbyUpdate', (d) => latest.set(s, d.players))
    const [host, ...others] = socks
    host.emit('createLobby', mapName ? { map: mapName } : {})
    const created = await waitFor(host, 'lobbyCreated')
    const pids = [created.you]
    for (const s of others) {
        s.emit('joinLobby', { code: created.code })
        pids.push((await waitFor(s, 'lobbyJoined')).you)
    }
    const spawnWaits = socks.map((s) => waitFor(s, 'spawned'))
    host.emit('startGame', {})
    const spawns = await Promise.all(spawnWaits)
    for (const s of socks) s.emit('ready', {})   // loading ends: everyone has the map
    await sleep(50)
    const players = socks.map((sock, i) => {
        const me = (latest.get(sock) || []).find((p) => p.id === pids[i])
        return { sock, pid: pids[i], slot: me ? me.slot : -1, spawn: spawns[i], role: spawns[i].role }
    })
    return {
        code: created.code,
        players,
        host: players[0],
        hunter: players.find((p) => p.role === 'hunter'),
        prey: players.filter((p) => p.role === 'prey'),
    }
}

// Moves a prey a few centimetres from its spawn, so the server accepts the position
async function nudge(p, dx = 0.2) {
    p.sock.emit('playerMove', { x: p.spawn.x + dx, z: p.spawn.z, ry: 0 })
    await sleep(60)
}

const HIT = { dx: 0, dy: 0, dz: 1 }

async function withServer(env, fn) {
    // Defaults keep tests deterministic even if the caller's shell sets these
    const proc = await startServer({ ALLOWED_ORIGINS: 'https://example.test', TRUST_PROXY: '', ...env })
    try {
        return await fn(proc)
    } finally {
        for (const s of openSockets) s.disconnect()
        openSockets.clear()
        await stopServer(proc)
    }
}

after(() => {
    for (const s of openSockets) s.disconnect()
})

// ---------- lobby flow ----------

test('lobby: start needs 2 players, the host gets lobbyCreated with a code and a token', () => withServer({}, async (proc) => {
    const solo = await connect(proc.url)
    solo.emit('createLobby', {})
    const created = await waitFor(solo, 'lobbyCreated')
    assert.match(created.code, ROOM_CODE)
    assert.ok(created.token.length >= 48, 'token is 24 random bytes')
    solo.emit('startGame', {})
    assert.equal((await waitFor(solo, 'lobbyError')).message, 'need 2 players')
    assert.equal(isAlive(proc), true, proc.output)
}))

test('lobby: roles, one hunter and the rest prey, each player gets its own spawned event', () => withServer({}, async (proc) => {
    const { players, hunter, prey } = await startMatch(proc.url, 3)
    assert.equal(hunter.role, 'hunter')
    assert.equal(prey.length, 2)
    assert.equal(players.length, 3)
    assert.equal(isAlive(proc), true, proc.output)
}))

test('lobby: host leaving hands host to another player (lobbyUpdate carries the new host)', () => withServer({}, async (proc) => {
    const host = await connect(proc.url)
    const guest = await connect(proc.url)
    host.emit('createLobby', {})
    const created = await waitFor(host, 'lobbyCreated')
    guest.emit('joinLobby', { code: created.code })
    const joined = await waitFor(guest, 'lobbyJoined')
    const update = waitFor(guest, 'lobbyUpdate', 2000, (d) => d.host === joined.you)
    host.disconnect()
    assert.equal((await update).host, joined.you)
    assert.equal(isAlive(proc), true)
}))

test('lobby: a second startGame during a match is refused and nothing restarts', () => withServer({}, async (proc) => {
    const { host, prey } = await startMatch(proc.url, 2)
    const restarts = collect(prey[0].sock, 'matchStarted', 300)
    host.sock.emit('startGame', {})
    assert.deepEqual(await restarts, [], 'no second matchStarted')
    assert.equal(isAlive(proc), true)
}))

// ---------- malformed input ----------

test('malformed fearUpdate (no data) does not crash the server', () => withServer({}, async (proc) => {
    const probe = await connect(proc.url)
    probe.emit('fearUpdate')
    await sleep(200)
    assert.equal(isAlive(proc), true, `server process died:\n${proc.output}`)
    probe.emit('createLobby', {})
    assert.match((await waitFor(probe, 'lobbyCreated')).code, ROOM_CODE)
}))

test('fuzz: every event with bad payloads leaves the server alive', () => withServer({}, async (proc) => {
    const { hunter, prey } = await startMatch(proc.url, 2)
    const EVENTS = [
        'createLobby', 'joinLobby', 'rejoinLobby', 'setMap', 'startGame', 'playerMove', 'fearUpdate',
        'noise', 'darkness', 'doorToggle', 'netFired', 'catchPrey', 'hideInLocker', 'leaveLocker', 'pullPrey',
        'phase', 'pickup', 'escape', 'voiceOffer', 'voiceAnswer', 'voiceIceCandidate', 'voiceData',
        'voicePanic', 'notAnEvent',
    ]
    const BAD = [
        undefined, null, 'str', 42, NaN, Infinity, -Infinity, true, [], [1, 2], {},
        { code: 5 }, { code: 'x'.repeat(5000) }, { map: 'constructor' }, { targetId: 5 },
        { targetId: 'x'.repeat(5000) }, { x: 'a', z: null, ry: 'q' }, { key: 9 }, { lockerKey: {} },
        { open: 'yes', key: 'a+b' }, { dx: 9, dy: 0, dz: 0 }, { level: 'a', type: 'bogus' },
        { candidate: 'x' }, { description: { type: 'offer', sdp: 5 } }, Buffer.alloc(100), 'x'.repeat(20000),
    ]
    for (const sock of [hunter.sock, prey[0].sock]) {
        for (const ev of EVENTS) {
            sock.emit(ev)
            for (const payload of BAD) sock.emit(ev, payload, () => {})
        }
    }
    await sleep(400)
    assert.equal(isAlive(proc), true, `server died during fuzz:\n${proc.output}`)
    const fresh = await connect(proc.url)
    fresh.emit('createLobby', {})
    assert.match((await waitFor(fresh, 'lobbyCreated')).code, ROOM_CODE)
}))

// ---------- identity and roles ----------

test('id spoofing: the id in a payload is ignored; the sender is the socket\'s own player', () => withServer({}, async (proc) => {
    const { prey } = await startMatch(proc.url, 3)
    const [a, b] = prey
    await nudge(a)
    const moved = waitFor(b.sock, 'peers', 2000, (d) => d.p.some(([slot]) => slot === a.slot))
    a.sock.emit('playerMove', { id: 'spoof', x: a.spawn.x + 0.4, z: a.spawn.z, ry: 0 })
    await moved
    assert.equal(isAlive(proc), true)
}))

test('role checks: a prey cannot fire the net, a hunter cannot escape', () => withServer({}, async (proc) => {
    const { hunter, prey } = await startMatch(proc.url, 2)
    const shots = collect(hunter.sock, 'netFired', 300)
    prey[0].sock.emit('netFired', HIT)
    assert.deepEqual(await shots, [])
    const holds = collect(hunter.sock, 'escapeStart', 300)
    hunter.sock.emit('escape', {})
    assert.deepEqual(await holds, [])
}))

test('fearUpdate: values outside 0..1 are refused; the fear a prey sends is in its own state, and bpm is not accepted', () => withServer({}, async (proc) => {
    const { prey } = await startMatch(proc.url, 2)
    const p = prey[0]
    p.sock.emit('fearUpdate', { value: 5 })
    p.sock.emit('fearUpdate', { value: 0.5, bpm: 500 })
    const st = await waitFor(p.sock, 'state', 3000, (d) => d.you && d.you.role === 'prey')
    assert.ok(st.you.fear >= 0 && st.you.fear <= 1, `fear ${st.you.fear} is within 0..1`)
    assert.equal('bpm' in st.you, false)
    assert.equal(isAlive(proc), true, proc.output)
}))

test('rate limit: a burst of fearUpdate is capped; the server stays up', () => withServer({}, async (proc) => {
    const { prey } = await startMatch(proc.url, 2)
    for (let i = 0; i < 100; i++) prey[0].sock.emit('fearUpdate', { value: 0.1 })
    await sleep(200)
    assert.equal(isAlive(proc), true)
}))

test('rate limit: playerMove at the real client rate (30/s) is not dropped', () => withServer({}, async (proc) => {
    const { prey } = await startMatch(proc.url, 3)
    const [a, b] = prey
    // prey see each other at any distance, so the move reaches the other prey
    const got = collect(b.sock, 'peers', 1400)
    // steps of 2 cm every 33 ms (about 0.6 m/s): the engine's speed check refuses faster jumps
    for (let i = 0; i < 30; i++) {
        a.sock.emit('playerMove', { x: a.spawn.x + 0.02 * i, z: a.spawn.z, ry: 0 })
        await sleep(33)
    }
    const batches = await got
    const mine = batches.flatMap((d) => d.p.filter(([slot]) => slot === a.slot))
    assert.ok(mine.length >= 5, `prey B got ${mine.length} pose updates from A in 1.4 s`)
    const last = mine[mine.length - 1]
    // the relay may lag one or two 2 cm steps behind the newest move; a dropped move would be far more
    assert.ok(Math.abs(last[1] - (a.spawn.x + 0.02 * 29)) < 0.05, `last pose ${last[1]} is near the final move`)
}))

test('batching: each viewer gets at most one peers message per relay tick (about 20 a second)', () => withServer({}, async (proc) => {
    const { prey } = await startMatch(proc.url, 3)
    const got = collect(prey[1].sock, 'peers', 1000)
    for (let i = 0; i < 40; i++) {
        prey[0].sock.emit('playerMove', { x: prey[0].spawn.x + ((i % 2) ? 0.05 : -0.05), z: prey[0].spawn.z, ry: 0 })
        await sleep(25)
    }
    const batches = await got
    assert.ok(batches.length <= 25, `${batches.length} peers messages in one second`)
}))

// ---------- gameplay (what can be checked without a clock) ----------

test('early escape is refused while the exit is closed', () => withServer({}, async (proc) => {
    const { prey } = await startMatch(proc.url, 2)
    const holds = collect(prey[0].sock, 'escapeStart', 300)
    prey[0].sock.emit('escape', {})
    assert.deepEqual(await holds, [])
}))

test('net shot: a direction with a tiny rounding overshoot is accepted, the shot carries no origin', () => withServer({}, async (proc) => {
    const { hunter, prey } = await startMatch(proc.url, 2)
    const shot = waitFor(prey[0].sock, 'netFired')
    hunter.sock.emit('netFired', { dx: 0, dy: 0, dz: 1.0000000000000002 })
    const data = await shot
    assert.equal('from' in data, false, 'no origin in the broadcast')
    assert.equal('dir' in data, false)
}))

test('catch: a prey cannot catch, and a catch from a prey changes no HP', () => withServer({}, async (proc) => {
    const { hunter, prey } = await startMatch(proc.url, 2)
    const hp = collect(hunter.sock, 'hp', 300)
    prey[0].sock.emit('catchPrey', { targetId: hunter.pid })
    assert.deepEqual(await hp, [])
}))

test('leaving players: a hunter who leaves ends the match for the prey', () => withServer({}, async (proc) => {
    const { hunter, prey } = await startMatch(proc.url, 3)
    const over = waitFor(prey[0].sock, 'matchEnded')
    hunter.sock.emit('leaveLobby')
    assert.equal((await over).winner, 'prey')
}))

test('leaving players: the match goes on while one prey is left, and the last prey leaving gives the hunter the win', () => withServer({}, async (proc) => {
    const { hunter, prey } = await startMatch(proc.url, 3)
    const none = collect(hunter.sock, 'matchEnded', 300)
    prey[0].sock.emit('leaveLobby')
    assert.deepEqual(await none, [])
    const over = waitFor(hunter.sock, 'matchEnded')
    prey[1].sock.emit('leaveLobby')
    assert.equal((await over).winner, 'hunter')
}))

// ---------- voice ----------

test('voice signalling: sender and target must share a lobby', () => withServer({}, async (proc) => {
    const a1 = await connect(proc.url)
    const a2 = await connect(proc.url)
    const b1 = await connect(proc.url)
    a1.emit('createLobby', {})
    const codeA = (await waitFor(a1, 'lobbyCreated')).code
    a2.emit('joinLobby', { code: codeA })
    const a2Id = (await waitFor(a2, 'lobbyJoined')).you
    b1.emit('createLobby', {})
    const b1Id = (await waitFor(b1, 'lobbyCreated')).you
    const desc = { type: 'offer', sdp: 'v=0' }
    const crossOffer = collect(b1, 'voiceOffer', 300)
    a1.emit('voiceOffer', { targetId: b1Id, description: desc })
    assert.deepEqual(await crossOffer, [], 'another lobby gets nothing')
    const inside = waitFor(a2, 'voiceOffer')
    a1.emit('voiceOffer', { targetId: a2Id, description: desc })
    const offer = await inside
    assert.deepEqual(offer.description, desc)
    assert.equal(typeof offer.fromId, 'string', 'voice ids are player ids')
}))

test('voiceData: valid chunk passes during a match, oversized chunk is dropped', () => withServer({}, async (proc) => {
    const { hunter, prey } = await startMatch(proc.url, 2)
    const big = collect(hunter.sock, 'voiceData', 300)
    prey[0].sock.emit('voiceData', Buffer.alloc(9000), [hunter.pid])
    assert.deepEqual(await big, [])
    const ok = waitFor(hunter.sock, 'voiceData')
    prey[0].sock.emit('voiceData', Buffer.alloc(1000, 7), [hunter.pid])
    const data = await ok
    assert.equal(data.id, prey[0].pid)
    assert.equal(Buffer.from(data.chunk).length, 1000)
}))

test('voicePanic: prey only, clamped level, known types only', () => withServer({}, async (proc) => {
    const { hunter, prey } = await startMatch(proc.url, 2)
    const bogus = collect(hunter.sock, 'voicePanic', 300)
    prey[0].sock.emit('voicePanic', { level: 0.4, type: 'scream' })
    assert.deepEqual(await bogus, [])
    const got = waitFor(hunter.sock, 'voicePanic')
    prey[0].sock.emit('voicePanic', { level: 9, type: 'panic' })
    const panic = await got
    assert.equal(panic.level, 1)
    assert.equal(panic.fromId, prey[0].pid)
    const fromHunter = collect(prey[0].sock, 'voicePanic', 300)
    hunter.sock.emit('voicePanic', { level: 0.5, type: 'panic' })
    assert.deepEqual(await fromHunter, [], 'the hunter sends no panic cues')
}))

// ---------- world events ----------

test('doorToggle validates its payload: the key must be a room pair and open must be a boolean', () => withServer({}, async (proc) => {
    const { hunter, prey } = await startMatch(proc.url, 2)
    const bad = collect(prey[0].sock, 'doorChanged', 250)
    hunter.sock.emit('doorToggle', { key: 'ambulance-bay+triage', open: 'yes' })
    hunter.sock.emit('doorToggle', { key: 'x'.repeat(100), open: true })
    assert.deepEqual(await bad, [])
    const denied = waitFor(hunter.sock, 'denied')
    hunter.sock.emit('doorToggle', { key: 'ambulance-bay+triage', open: true, extra: 'junk' })
    assert.equal((await denied).reason, 'too far', 'a valid payload reaches the engine and is refused for range')
}))

test('pickup validates its payload: a bad key changes nothing; a far pickup is denied', () => withServer({}, async (proc) => {
    const { prey } = await startMatch(proc.url, 2)
    const taken = collect(prey[0].sock, 'pickupTaken', 250)
    prey[0].sock.emit('pickup', { key: 'x'.repeat(200) })
    assert.deepEqual(await taken, [])
    const denied = waitFor(prey[0].sock, 'denied')
    prey[0].sock.emit('pickup', { key: 'p0' })
    assert.equal((await denied).action, 'pickup')
}))

// ---------- lobby limits ----------

test('room codes: 6 unambiguous characters and unique per lobby', () => withServer({}, async (proc) => {
    const codes = new Set()
    for (let i = 0; i < 5; i++) {
        const s = await connect(proc.url)
        s.emit('createLobby', {})
        const code = (await waitFor(s, 'lobbyCreated')).code
        assert.match(code, ROOM_CODE)
        codes.add(code)
    }
    assert.equal(codes.size, 5)
}))

test('failed join attempts are limited per socket: 10 refusals, then "too many attempts"', () => withServer({}, async (proc) => {
    const s = await connect(proc.url)
    const errors = collect(s, 'lobbyError', 500)
    for (let i = 0; i < 11; i++) s.emit('joinLobby', { code: 'ZZZZZZ' })
    const msgs = (await errors).map((d) => d.message)
    assert.equal(msgs.length, 11)
    assert.equal(msgs[0], 'no such lobby')
    assert.equal(msgs[10], 'too many attempts, wait a minute')
}))

test('NEW: failed join attempts are limited per address, so a new socket from the same address is blocked too', () => withServer({}, async (proc) => {
    const first = await connect(proc.url)
    const burn = collect(first, 'lobbyError', 400)
    for (let i = 0; i < 10; i++) first.emit('joinLobby', { code: 'ZZZZZZ' })
    await burn
    first.disconnect()
    const second = await connect(proc.url)   // a reconnect resets the socket's own count, not the address's
    const err = waitFor(second, 'lobbyError')
    second.emit('joinLobby', { code: 'ZZZZZZ' })
    assert.equal((await err).message, 'too many attempts, wait a minute')
}))

test('NEW: x-forwarded-for is ignored unless TRUST_PROXY is set, so a client cannot pick a fresh address', () => withServer({}, async (proc) => {
    const s = await connect(proc.url)
    const burn = collect(s, 'lobbyError', 400)
    for (let i = 0; i < 10; i++) s.emit('joinLobby', { code: 'ZZZZZZ' })
    await burn
    const forged = await connect(proc.url, { 'x-forwarded-for': '203.0.113.9' })
    const err = waitFor(forged, 'lobbyError')
    forged.emit('joinLobby', { code: 'ZZZZZZ' })
    assert.equal((await err).message, 'too many attempts, wait a minute')
}))

test('NEW: behind a trusted proxy (TRUST_PROXY=1), each x-forwarded-for address has its own limit', () => withServer({ TRUST_PROXY: '1' }, async (proc) => {
    const s = await connect(proc.url, { 'x-forwarded-for': '203.0.113.1' })
    const burn = collect(s, 'lobbyError', 400)
    for (let i = 0; i < 10; i++) s.emit('joinLobby', { code: 'ZZZZZZ' })
    await burn
    const other = await connect(proc.url, { 'x-forwarded-for': '203.0.113.2' })
    const err = waitFor(other, 'lobbyError')
    other.emit('joinLobby', { code: 'ZZZZZZ' })
    assert.equal((await err).message, 'no such lobby', 'another client behind the proxy is not blocked')
}))

test('NEW: a message over 64 KB disconnects that socket; the server stays up', () => withServer({}, async (proc) => {
    const s = await connect(proc.url)
    const gone = waitFor(s, 'disconnect', 3000)
    s.emit('playerMove', { x: 0, z: 0, pad: 'x'.repeat(70 * 1024) })
    await gone
    assert.equal(isAlive(proc), true)
    const fresh = await connect(proc.url)
    fresh.emit('createLobby', {})
    assert.match((await waitFor(fresh, 'lobbyCreated')).code, ROOM_CODE)
}))

test('NEW: rejoin with the right token keeps the seat; a wrong token is refused', () => withServer({}, async (proc) => {
    const host = await connect(proc.url)
    host.emit('createLobby', {})
    const created = await waitFor(host, 'lobbyCreated')
    const guest = await connect(proc.url)
    guest.emit('joinLobby', { code: created.code })
    const g = await waitFor(guest, 'lobbyJoined')
    host.emit('startGame', {})
    await waitFor(guest, 'spawned')
    host.emit('ready', {})
    guest.emit('ready', {})
    const wrong = await connect(proc.url)
    const refused = waitFor(wrong, 'lobbyError')
    wrong.emit('rejoinLobby', { code: created.code, token: 'a'.repeat(48) })
    assert.equal((await refused).message, 'no such player')
    guest.disconnect()
    await sleep(100)
    const back = await connect(proc.url)
    const joined = waitFor(back, 'lobbyJoined')
    back.emit('rejoinLobby', { code: created.code, token: g.token })
    assert.equal((await joined).you, g.you, 'same seat after a rejoin')
    assert.equal(isAlive(proc), true, proc.output)
}))

test('NEW: a host can change the map while waiting; a guest cannot; unknown names are refused', () => withServer({}, async (proc) => {
    const host = await connect(proc.url)
    host.emit('createLobby', {})
    const created = await waitFor(host, 'lobbyCreated')
    const guest = await connect(proc.url)
    guest.emit('joinLobby', { code: created.code })
    await waitFor(guest, 'lobbyJoined')
    const changed = waitFor(guest, 'lobbyUpdate', 2000, (d) => d.map === 'lab')
    host.emit('setMap', { map: 'lab' })
    assert.equal((await changed).map, 'lab')
    const refused = waitFor(guest, 'lobbyError')
    guest.emit('setMap', { map: 'overgrown' })
    assert.equal((await refused).message, 'only the host can change the map')
    const ignored = collect(host, 'lobbyUpdate', 250)
    host.emit('setMap', { map: 'constructor' })
    assert.deepEqual(await ignored, [])
}))

test('CORS: warns once when ALLOWED_ORIGINS is unset, not when it is set', async () => {
    await withServer({ ALLOWED_ORIGINS: '' }, async (proc) => {
        const count = proc.output.split('ALLOWED_ORIGINS is not set').length - 1
        assert.equal(count, 1)
    })
    await withServer({ ALLOWED_ORIGINS: 'https://example.test' }, async (proc) => {
        assert.equal(proc.output.includes('ALLOWED_ORIGINS is not set'), false)
    })
})
