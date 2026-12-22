// tests/security-config.test.cjs: what the server does with ALLOWED_ORIGINS and TRUST_PROXY.
// The test starts two servers itself, on 127.0.0.1 only, from a copy of the server folder:
//   SEC_SERVER_DIR  folder holding server/ and shared/ (default: this project)
//   SEC_NODE_PATH   node_modules folder with express and socket.io (default: this project's node_modules)
//   CHECK_CONFIG_PORT_A / CHECK_CONFIG_PORT_B  ports for the two servers (default 3593 / 3594)
// Config A: ALLOWED_ORIGINS=https://example.test and TRUST_PROXY=1
// Config B: neither variable set
// Prints PASS / FAIL / INVALID per check. Never prints a token or a key.
const path = require('path')
const { spawn } = require('child_process')
const { io } = require('socket.io-client')

const SERVER_DIR = process.env.SEC_SERVER_DIR || path.join(__dirname, '..')
const NODE_PATH = process.env.SEC_NODE_PATH || path.join(__dirname, '..', 'node_modules')
const PORT_A = Number(process.env.CHECK_CONFIG_PORT_A || 3593)
const PORT_B = Number(process.env.CHECK_CONFIG_PORT_B || 3594)
const results = []
const pass = (id, title, ok, detail = '') => { results.push({ id, title, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${title}${detail ? ' | ' + detail : ''}`) }
const invalid = (id, title, detail = '') => { results.push({ id, title, ok: null }); console.log(`INVALID ${id} ${title}${detail ? ' | ' + detail : ''}`) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function startServer(port, extraEnv) {
    const env = { ...process.env, PORT: String(port), NODE_PATH, ...extraEnv }
    if (!('ALLOWED_ORIGINS' in extraEnv)) delete env.ALLOWED_ORIGINS
    if (!('TRUST_PROXY' in extraEnv)) delete env.TRUST_PROXY
    const child = spawn(process.execPath, ['-r', path.join(__dirname, 'helpers', 'listen127.cjs'), 'server/index.cjs'], { cwd: SERVER_DIR, env, stdio: ['ignore', 'pipe', 'pipe'] })
    return new Promise((resolve, reject) => {
        let out = ''
        const onData = (d) => { out += d; if (out.includes('running')) resolve(child) }
        child.stdout.on('data', onData)
        child.stderr.on('data', onData)
        child.on('exit', (c) => reject(new Error('server exited ' + c + ': ' + out.slice(0, 200))))
        setTimeout(() => reject(new Error('server did not start in 8 s')), 8000)
    })
}

// connects with the given transport and Origin header (or none); resolves 'connected' or 'refused: ...'
function tryConnect(port, transport, origin) {
    return new Promise((resolve) => {
        const opts = { transports: [transport], forceNew: true, reconnection: false, timeout: 3000 }
        if (origin !== undefined) opts.extraHeaders = { Origin: origin }
        const s = io(`http://127.0.0.1:${port}`, opts)
        let t
        const done = (r) => { clearTimeout(t); s.disconnect(); resolve(r) }
        s.on('connect', () => done('connected'))
        s.on('connect_error', (e) => done('refused: ' + e.message))
        t = setTimeout(() => done('timeout'), 4000)
    })
}

// a socket that sends failed joins with an X-Forwarded-For header; returns the replies
async function failedJoins(port, xff, count) {
    const opts = { transports: ['websocket'], forceNew: true, reconnection: false }
    if (xff !== undefined) opts.extraHeaders = { 'X-Forwarded-For': xff }
    const s = io(`http://127.0.0.1:${port}`, opts)
    const replies = []
    s.on('lobbyError', (d) => replies.push(d.message))
    await new Promise((r) => s.on('connect', r))
    for (let i = 0; i < count; i++) { s.emit('joinLobby', { code: 'ZZZZZZ' }); await sleep(20) }
    await sleep(200)
    s.disconnect()
    return replies
}

// one failed join on a new socket: 'blocked' when the address is already over the limit
async function oneMoreJoin(port, xff) {
    const r = await failedJoins(port, xff, 1)
    return r.some((m) => /too many attempts/.test(m)) ? 'blocked' : 'not blocked'
}

async function configA() {
    const srv = await startServer(PORT_A, { ALLOWED_ORIGINS: 'https://example.test', TRUST_PROXY: '1' })
    try {
        for (const transport of ['websocket', 'polling']) {
            const ok = await tryConnect(PORT_A, transport, 'https://example.test')
            pass(`O1-${transport}`, 'allowed origin connects', ok === 'connected', ok)
            const other = await tryConnect(PORT_A, transport, 'https://evil.test')
            pass(`O2-${transport}`, 'other origin is refused', other !== 'connected', other)
            const none = await tryConnect(PORT_A, transport, undefined)
            pass(`O3-${transport}`, 'connection with no Origin header connects (no web page can leave it out)', none === 'connected', none)
        }
        // X-Forwarded-For: two addresses counted apart, one address blocked
        await failedJoins(PORT_A, '203.0.113.10', 12)
        const sameAddr = await oneMoreJoin(PORT_A, '203.0.113.10')
        const otherAddr = await oneMoreJoin(PORT_A, '203.0.113.11')
        pass('X1', 'address from X-Forwarded-For is blocked after 10 failed joins', sameAddr === 'blocked', sameAddr)
        pass('X2', 'a second address in X-Forwarded-For is counted apart (not blocked)', otherAddr === 'not blocked', otherAddr)
    } finally { srv.kill() }
}

async function configB() {
    const srv = await startServer(PORT_B, {})
    try {
        // without TRUST_PROXY the header is ignored: both headers come from the same socket address
        await failedJoins(PORT_B, '203.0.113.20', 12)
        const other = await oneMoreJoin(PORT_B, '203.0.113.21')
        pass('X3', 'without TRUST_PROXY the header is ignored (second header is still blocked)', other === 'blocked', other)
        // no ALLOWED_ORIGINS: any origin is accepted (the server warns at start)
        const any = await tryConnect(PORT_B, 'websocket', 'https://evil.test')
        pass('O4', 'without ALLOWED_ORIGINS any origin connects (expected today: warned at start)', any === 'connected', any)
    } finally { srv.kill() }
}

;(async () => {
    console.log(`server folder ${SERVER_DIR}`)
    try { await configA() } catch (e) { invalid('A-SETUP', 'config A server', e.message) }
    try { await configB() } catch (e) { invalid('B-SETUP', 'config B server', e.message) }
    const failed = results.filter((r) => r.ok === false).length
    const invalids = results.filter((r) => r.ok === null).length
    console.log(`\n${results.length - failed - invalids} PASS, ${failed} FAIL, ${invalids} INVALID`)
    process.exitCode = failed || invalids ? 1 : 0
    process.exit()
})()
