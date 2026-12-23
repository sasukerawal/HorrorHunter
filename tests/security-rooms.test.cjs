// tests/security-rooms.test.cjs: seats, limits per address and broken rooms (server/session.cjs), with real clients.
// Run: node --test tests/security-rooms.test.cjs
// SEC_SERVER_DIR: folder holding another copy of server/ and shared/ (to show what an older server does).
const { test } = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const path = require('node:path')
const { Server } = require('socket.io')
const { io: connect } = require('socket.io-client')
const { attachSession, addressKey } = require(path.join(process.env.SEC_SERVER_DIR || path.join(__dirname, '..'), 'server', 'session.cjs'))

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function setup(options, fn) {
    const srv = http.createServer()
    const io = new Server(srv)
    const logs = []
    const s = attachSession(io, { manualClock: true, autoTick: false, seed: 7, log: (...a) => logs.push(a.join(' ')), ...options })
    await new Promise((r) => srv.listen(0, '127.0.0.1', r))
    const socks = []
    const client = async (headers) => {
        const c = connect(`http://127.0.0.1:${srv.address().port}`, { transports: ['websocket'], forceNew: true, reconnection: false, extraHeaders: headers })
        c.log = []
        c.onAny((type, data) => c.log.push({ type, data }))
        socks.push(c)
        await new Promise((r, j) => { c.on('connect', r); c.on('connect_error', j) })
        return c
    }
    try { await fn({ s, client, logs }) } finally {
        for (const c of socks) c.close()
        s.close(); io.close()
        await new Promise((r) => srv.close(r))
    }
}
const last = (c, type) => c.log.filter((e) => e.type === type).at(-1)?.data
const errors = (c) => c.log.filter((e) => e.type === 'lobbyError').map((e) => e.data.message)
async function make(c) { c.emit('createLobby', { map: 'lab' }); await sleep(40); return last(c, 'lobbyCreated') }
async function match(client, n) {
    const cs = []
    for (let i = 0; i < n; i++) cs.push(await client())
    const { code } = await make(cs[0])
    for (const c of cs.slice(1)) { c.emit('joinLobby', { code }); await sleep(30) }
    cs[0].emit('startGame', {}); await sleep(50)
    for (const c of cs) c.emit('ready', {})
    await sleep(50)
    return { cs, code }
}

test('one connection cannot hold two seats, so no room is left behind when it closes', () => setup({}, async ({ s, client }) => {
    const a = await client(), b = await client()
    const ra = await make(a)
    await make(b)
    b.emit('rejoinLobby', { code: ra.code, token: ra.token })
    await sleep(60)
    a.close(); b.close()
    await sleep(80)
    s.step(200000)
    assert.equal(s.lobbies.size, 0, 'rooms still there with nobody connected')
}))

test('a seat taken over by another window: the old page is told, so it does not come back and throw the new one out', () => setup({}, async ({ client }) => {
    const a = await client(), b = await client()
    const ra = await make(a)
    b.emit('rejoinLobby', { code: ra.code, token: ra.token })
    await sleep(80)
    assert.equal(a.connected, false)
    assert.ok(last(a, 'rejoinFailed'), 'the client forgets its seat on this event (src/net.js)')
    assert.equal(b.connected, true)
}))

test('two copies of a page with the same seat (a duplicated tab): the newest stays in, with no fight over the seat', () => setup({}, async ({ s, client }) => {
    const { createNet } = await import('../src/net.js')
    const page = async (saved) => {
        const store = new Map(saved)
        const c = await client()
        let connects = 1
        c.on('connect', () => connects++)
        createNet({ socket: c, storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) } })
        return { c, store, connects: () => connects }
    }
    const a = await page()
    await make(a.c)
    assert.ok(a.store.size > 0, 'the page has saved its seat')
    const b = await page(a.store)
    b.c.disconnect(); b.c.connect()   // the copy connects with the saved seat, as after a page load
    await sleep(2500)
    assert.equal(b.c.connected, true)
    assert.equal(a.c.connected, false)
    assert.deepEqual([a.connects(), b.connects()], [1, 2], 'connections made by each page')
    assert.equal([...s.lobbies.values()][0].players[0].socketId, b.c.id)
}))

test('a player who leaves a running match gets nothing more of it', () => setup({}, async ({ s, client }) => {
    const { cs, code } = await match(client, 3)
    const lobby = s.getLobby(code)
    const prey = cs.find((c) => lobby.players.find((p) => p.socketId === c.id).pid !== lobby.match.hunterId)
    prey.emit('leaveLobby', {})
    await sleep(60)
    prey.log.length = 0
    s.step(3000)
    await sleep(60)
    assert.deepEqual([...new Set(prey.log.map((e) => e.type))], [])
    assert.equal(lobby.state, 'ingame', 'the others play on')
}))

test('an error in one match does not stop the server; that room is closed and the others go on', () => setup({}, async ({ s, client, logs }) => {
    const one = await match(client, 2), two = await match(client, 2)
    s.getLobby(one.code).match.tick = () => { throw new Error('test fault') }
    s.step(2000)
    await sleep(60)
    assert.equal(s.getLobby(one.code), undefined)
    assert.ok(one.cs.every((c) => last(c, 'rejoinFailed')))
    assert.equal(s.getLobby(two.code).state, 'ingame')
    assert.equal(logs.length, 1, 'one log line, not one per tick')
    assert.ok(await make(one.cs[0]), 'its players can make a new room')
}))

test('one address can neither fill all the rooms nor open connections without end', () => setup({ maxLobbiesPerAddress: 2, maxSocketsPerAddress: 4, trustProxy: true }, async ({ s, client }) => {
    const from = (ip) => client({ 'x-forwarded-for': ip })
    const cs = []
    for (let i = 0; i < 4; i++) { cs.push(await from('203.0.113.5')); await make(cs[i]) }
    assert.equal(cs.filter((c) => last(c, 'lobbyCreated')).length, 2)
    assert.match(errors(cs[2])[0], /too many lobbies/)
    const fifth = await from('203.0.113.5'); await sleep(50)
    assert.equal(fifth.connected, false)
    const other = await from('203.0.113.6')
    assert.ok(await make(other), 'another address is not touched')
    cs[0].close(); await sleep(50)
    const again = await from('203.0.113.5')
    assert.ok(!(await make(again)), 'a dropped room still counts while its seat is kept: no endless rooms by dropping out')
    s.step(125000)
    assert.ok(await make(again), 'after two minutes it counts no more')
}))

test('the address: Cloudflare\'s own header goes before x-forwarded-for, which a client can start itself', () => setup({ maxLobbiesPerAddress: 1, trustProxy: true }, async ({ client }) => {
    const a = await client({ 'cf-connecting-ip': '203.0.113.7', 'x-forwarded-for': '198.51.100.1' })
    const b = await client({ 'cf-connecting-ip': '203.0.113.7', 'x-forwarded-for': '198.51.100.2' })
    await make(a)
    assert.equal(await make(b), undefined, 'a made-up x-forwarded-for does not give a new address')
}))

test('the address: IPv6 counts by /64 block, IPv4 as it is', () => {
    assert.equal(addressKey('2001:db8:1:2:aaaa::1'), addressKey('2001:0db8:1:2::ffff'))
    assert.notEqual(addressKey('2001:db8:1:2::1'), addressKey('2001:db8:1:3::1'))
    assert.equal(addressKey('::ffff:203.0.113.5'), '203.0.113.5')
    assert.notEqual(addressKey('203.0.113.5'), addressKey('203.0.113.6'))
    assert.equal(addressKey('not an address'), 'not an address')
})

test('seat tokens and addresses reach nobody else: every message to the others is searched', () => setup({ trustProxy: true }, async ({ s, client }) => {
    const { cs, code } = await match(() => client({ 'x-forwarded-for': '203.0.113.77' }), 3)
    s.step(1000); await sleep(60)
    const lobby = s.getLobby(code)
    for (const c of cs) {
        const text = JSON.stringify(c.log)
        for (const p of lobby.players) if (p.socketId !== c.id) assert.ok(!text.includes(p.token), 'a token of another player')
        assert.ok(!text.includes('203.0.113.77'), 'an address')
    }
}))

test('a host alone who loses the connection (app switch to send the link) keeps the room, and a friend can join meanwhile', () => setup({}, async ({ s, client }) => {
    const a = await client(), ra = await make(a)
    a.close(); await sleep(60)
    s.step(60000)
    const b = await client()
    b.emit('joinLobby', { code: ra.code }); await sleep(60)
    assert.ok(last(b, 'lobbyJoined'), JSON.stringify(errors(b)))
    const back = await client()
    back.emit('rejoinLobby', { code: ra.code, token: ra.token }); await sleep(60)
    assert.equal(last(back, 'lobbyJoined')?.you, ra.you)
    assert.equal(last(b, 'lobbyUpdate').host, ra.you, 'the maker of the room is host')
    back.emit('startGame', {}); await sleep(60)
    assert.ok(last(b, 'spawned'))
}))

test('the maker of a room gets the host role back after a short drop with a guest in the room', () => setup({}, async ({ client }) => {
    const a = await client(), b = await client(), ra = await make(a)
    b.emit('joinLobby', { code: ra.code }); await sleep(40)
    a.close(); await sleep(60)
    assert.notEqual(last(b, 'lobbyUpdate').host, ra.you, 'the guest can go on meanwhile')
    const back = await client()
    back.emit('rejoinLobby', { code: ra.code, token: ra.token }); await sleep(60)
    assert.equal(last(b, 'lobbyUpdate').host, ra.you)
}))

test('a waiting room whose players never come back is gone after two minutes', () => setup({}, async ({ s, client }) => {
    const a = await client(); await make(a)
    a.close(); await sleep(60)
    s.step(100000); assert.equal(s.lobbies.size, 1)
    s.step(25000); assert.equal(s.lobbies.size, 0)
}))
