// tests/turn.test.cjs: short-lived logins for the voice relay (server/turn.cjs, 'turnLogin' in server/index.cjs,
// and what src/voice.js does with them). Run: node --test tests/turn.test.cjs
// The secret here is an obvious dummy. No TURN server is contacted.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { io } = require('socket.io-client')
const { turnConfig, turnLogin, createAddressLimit, LIFETIME_S, ADDR_LIMIT } = require('../server/turn.cjs')

const DUMMY = 'dummy-not-a-secret'
const URLS = 'turn:relay.example:3478, turns:relay.example:5349'
const hmac = (name) => crypto.createHmac('sha1', DUMMY).update(name).digest('base64')

test('login: name = end time in seconds, credential = base64 HMAC-SHA1 of the name', () => {
    const now = 1700000000123
    const l = turnLogin(turnConfig({ TURN_URLS: URLS, TURN_SECRET: DUMMY }), now)
    assert.deepEqual(l, { urls: ['turn:relay.example:3478', 'turns:relay.example:5349'], username: String(1700000000 + LIFETIME_S), credential: hmac(String(1700000000 + LIFETIME_S)) })
    assert.ok(LIFETIME_S <= 2 * 3600)
    // known answer, worked out by openssl: printf 1700003600 | openssl dgst -sha1 -hmac dummy-not-a-secret -binary | base64
    if (LIFETIME_S === 3600) assert.equal(l.credential, '/ufvP/RUOEalcXTV6+p7AtD50MY=')
})

test('config: both variables are needed, and only turn: and turns: addresses count', () => {
    for (const env of [{}, { TURN_URLS: URLS }, { TURN_SECRET: DUMMY }, { TURN_URLS: 'https://x.example, turn:a@b', TURN_SECRET: DUMMY }]) assert.equal(turnConfig(env), null)
})

test('address limit: refuses past the limit, starts again after the window, never grows past its cap', () => {
    const l = createAddressLimit(2, 1000, 5)
    assert.deepEqual([l.allow('a', 0), l.allow('a', 1), l.allow('a', 2), l.allow('b', 2), l.allow('a', 1000)], [true, true, false, true, true])
    for (let i = 0; i < 50; i++) l.allow('x' + i, 1001)
    assert.ok(l.size() <= 5)
})

async function withServer(env, fn) {
    const port = 3180 + Math.floor(Math.random() * 60)
    const proc = spawn(process.execPath, ['-r', path.join(__dirname, 'helpers', 'listen127.cjs'), path.join(__dirname, '..', 'server', 'index.cjs')],
        { env: { ...process.env, ALLOWED_ORIGINS: 'https://example.test', TRUST_PROXY: '1', TURN_URLS: '', TURN_SECRET: '', ...env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    const socks = []
    const connect = (addr = '203.0.113.1') => new Promise((resolve, reject) => {
        const s = io(`http://127.0.0.1:${port}`, { transports: ['websocket'], forceNew: true, reconnection: false, extraHeaders: { 'x-forwarded-for': addr } })
        socks.push(s)
        s.once('connect', () => resolve(s)); s.once('connect_error', reject)
    })
    try {
        await new Promise((resolve, reject) => {
            for (const st of [proc.stdout, proc.stderr]) st.on('data', (d) => { out += d; if (out.includes('running on')) resolve() })
            proc.once('exit', () => reject(new Error('server exited: ' + out)))
        })
        await fn(connect, port)
        assert.ok(!out.includes(DUMMY), 'the secret is not logged')
        assert.ok(!out.includes('203.0.113.'), 'addresses are not logged')
    } finally { for (const s of socks) s.disconnect(); proc.kill() }
}
const ask = (s, ms = 500) => new Promise((resolve) => { const t = setTimeout(() => resolve('no answer'), ms); s.emit('turnLogin', {}, (r) => { clearTimeout(t); resolve(r) }) })
const once = (s, ev) => new Promise((r) => s.once(ev, r))
const room = async (s) => { s.emit('createLobby', {}); return once(s, 'lobbyCreated') }

test('server: a player in a room gets a login; outside a room, after leaving, and past the limit there is none', () => withServer({ TURN_URLS: URLS, TURN_SECRET: DUMMY }, async (connect) => {
    const s = await connect()
    assert.equal(await ask(s), null, 'no room: refused')
    await room(s)
    const r = await ask(s)
    assert.equal(r.iceServers.length, 1)
    const { username, credential } = r.iceServers[0]
    assert.ok(Math.abs(Number(username) - Date.now() / 1000 - LIFETIME_S) < 5)
    assert.equal(credential, hmac(username))
    assert.ok(!JSON.stringify(r).includes(DUMMY))
    s.emit('leaveLobby', {})
    assert.equal(await ask(s), null, 'left the room: refused')
    assert.equal(await ask(s), 'no answer', 'the fourth question in a minute is dropped')
    // a call with no reply function is ignored and the server lives on
    s.emit('turnLogin'); s.emit('turnLogin', 'x', 5)
    assert.ok(await room(await connect('203.0.113.2')))
}))

test('server: new connections from one address do not give more than the limit', () => withServer({ TURN_URLS: URLS, TURN_SECRET: DUMMY }, async (connect) => {
    let given = 0
    const ask3 = async () => { const s = await connect('203.0.113.9'); await room(s); for (let i = 0; i < 3; i++) if (await ask(s)) given++; s.disconnect() }
    for (let i = 0; i < Math.ceil(ADDR_LIMIT / 3) + 3; i++) await ask3()
    assert.equal(given, ADDR_LIMIT)
    const other = await connect('203.0.113.10'); await room(other)
    assert.ok(await ask(other), 'another address still gets one')
}))

test('server: without TURN_URLS and TURN_SECRET the answer is empty', () => withServer({}, async (connect) => {
    const s = await connect(); await room(s)
    assert.equal(await ask(s), null)
}))

test('HTTP: no x-powered-by, nosniff on Express and on Socket.IO answers, no file paths in errors', () => withServer({}, async (connect, port) => {
    for (const url of ['/', '/%ff', '/socket.io/?EIO=4&transport=polling', '/socket.io/socket.io.js']) {
        const r = await fetch(`http://127.0.0.1:${port}${url}`, { headers: { Origin: 'https://example.test' } })
        const body = await r.text()
        assert.equal(r.headers.get('x-powered-by'), null)
        assert.equal(r.headers.get('x-content-type-options'), 'nosniff', url)
        assert.doesNotMatch(body, /node_modules|\bat .*:\d+/, url)
        if (url.includes('polling')) { assert.equal(r.status, 200); assert.equal(r.headers.get('access-control-allow-origin'), 'https://example.test') }
    }
}))

// ---------- the page ----------
function voice(answer) {
    const noop = () => {}
    globalThis.document = { addEventListener: noop }
    const VoiceChat = new Function(fs.readFileSync(path.join(__dirname, '..', 'src', 'voice.js'), 'utf8').replace(/^export /gm, '') + '\nreturn VoiceChat')()
    const on = {}, asked = []
    const socket = { on: (t, f) => { on[t] = f }, emit: (t, d, cb) => { asked.push(t); cb?.(answer()) } }
    return { v: new VoiceChat(socket, null), on, asked }
}
const relays = (v) => v._iceServers.filter((s) => s.credential)

test('page: asks once it is in a room, uses the login, keeps it while it lasts and renews it before it ends', () => {
    let n = 0
    const { v, on, asked } = voice(() => ({ iceServers: [{ urls: ['turn:relay.example'], username: 'u' + ++n, credential: 'dummy' }], lifetimeS: 3600 }))
    assert.equal(asked.length, 0, 'nothing is asked outside a room')
    on.lobbyCreated()
    assert.equal(relays(v).length, 1)
    on.lobbyJoined()
    assert.equal(asked.length, 1, 'the login still lasts')
    v._turnEndsAt = Date.now() + 60000
    on.lobbyJoined()
    assert.equal(asked.length, 2)
    assert.deepEqual(relays(v).map((s) => s.username), ['u2'], 'the new login replaces the old one')
})

test('page: no TURN on the server leaves STUN only, and no login can come from the build', async () => {
    const { v, on } = voice(() => null)
    on.lobbyJoined()
    await v._icePromise
    assert.equal(relays(v).length, 0)
    assert.ok(v._iceServers.length > 0)
    assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', 'src', 'voice.js'), 'utf8'), /VITE_|import\.meta/)
})
