// Reusable browser performance measurement for Bio-Horror.
//
// Usage:
//   node tests/measure.cjs [serverFile] [distDir] [outJson] [--headful]
//        [--rooms=<rooms.json>] [--shots=<dir>] [--run=<id>]
//
//   serverFile / distDir / outJson  default to <project>/server/index.cjs, <project>/dist, none.
//   --rooms  JSON array of { name, x, z } room centres for the fixed-viewpoint sweep.
//            Take it from the map source of the build you measure. Without it the sweep is skipped.
//   --shots  directory for one screenshot per role from the worst viewpoint.
//   --run    label used in screenshot file names.
//
// For each profile (desktop 1920x1080; emulated phone 844x390 @3x, touch, 4x CPU) it:
//   1. Starts the game server on PORT 3201 (NODE_PATH = project node_modules).
//   2. Serves distDir with `vite preview --outDir <dist> --port 5201 --strictPort`
//      and BIO_HORROR_BACKEND=http://localhost:3201, so /socket.io is proxied.
//   3. Opens two Chrome windows (host + joiner). Outside hosts are blocked with
//      --host-resolver-rules, so Google Fonts, CDN libraries and cloud APIs fail.
//      Their bytes and load time are NOT counted.
//   4. Hosts, joins and starts a match. Times Start-click -> intro dismissed.
//   5. Fixed-viewpoint sweep: for every room, the player stands at the room centre
//      (eye height 1.7) and looks in 8 directions 45 degrees apart. Each view waits
//      5 frames, then samples 10 frames. Draw calls and triangles per frame include both passes.
//   6. Opponent test: at the worst view, the opponent model is hidden, then shown 4 m ahead.
//      The triangle delta is compared with the model's own triangle count.
//   7. Turn test: at the worst view, the player turns 360 deg every 8 s for 15 s, and fps and
//      1% low are measured.
//   8. Prints tables and optionally writes JSON. It kills only the processes it started.
//
// Frame numbers come from wrapping renderer.render (per pass) and engine.render (per frame).
// The game loop caps at ~60 fps and headless rAF runs at ~60 Hz, so fps above ~60 is impossible here.

'use strict'

const { spawn } = require('child_process')
const fs = require('fs')
const http = require('http')
const net = require('net')
const path = require('path')
const puppeteer = require('puppeteer-core')

const PROJECT = path.resolve(__dirname, '..')
const CHROME = process.env.CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const GAME_PORT = 3201
const PAGE_PORT = 5201
const PAGE_URL = `http://localhost:${PAGE_PORT}/`
const SETTLE_MS = 2000
const TURN_WINDOW_MS = 15000
const TURN_PERIOD_MS = 8000
const VIEW_WARM_FRAMES = 5
const VIEW_SAMPLE_FRAMES = 10
const OPP_DIST = 4
const EYE_Y = 1.7

const argv = process.argv.slice(2)
const flags = new Set(argv.filter(a => a.startsWith('--') && !a.includes('=')))
const pos = argv.filter(a => !a.startsWith('--'))
const opt = name => { const a = argv.find(x => x.startsWith(`${name}=`)); return a ? a.slice(name.length + 1) : null }
const SERVER_FILE = path.resolve(pos[0] || path.join(PROJECT, 'server', 'index.cjs'))
const DIST_DIR = path.resolve(pos[1] || path.join(PROJECT, 'dist'))
const OUT_JSON = pos[2] ? path.resolve(pos[2]) : null
const HEADFUL = flags.has('--headful')
const ROOMS_FILE = opt('--rooms') ? path.resolve(opt('--rooms')) : null
const SHOTS_DIR = opt('--shots') ? path.resolve(opt('--shots')) : null
const RUN_ID = opt('--run') || '0'

const PROFILES = [
    {
        key: 'desktop',
        label: 'Desktop 1920x1080 @1x, no CPU throttle',
        viewport: { width: 1920, height: 1080, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
        cpu: 1, mobile: false,
    },
    {
        key: 'phone',
        label: 'EMULATED phone 844x390 @3x, touch, 4x CPU (NOT a real phone)',
        viewport: { width: 844, height: 390, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
        cpu: 4, mobile: true,
    },
]

// Same fake media flags as tests/voicetest.cjs. Outside hosts are blocked.
const CHROME_ARGS = [
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
    '--mute-audio',
    '--no-first-run', '--no-default-browser-check',
    '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost, EXCLUDE 127.0.0.1',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--ignore-gpu-blocklist',
    '--enable-gpu-rasterization',
    '--window-size=1920,1080',
    ...(HEADFUL ? ['--disable-features=CalculateNativeWinOcclusion'] : []),
]

const sleep = ms => new Promise(r => setTimeout(r, ms))
const avg = a => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN)
const median = a => { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2 }
const pctl = (a, q) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))] }
// Nothing that looks like a key or token is ever printed or saved.
const redact = s => String(s).replace(/[A-Za-z0-9_\-]{28,}/g, '<redacted>').slice(0, 300)
const hostOf = u => { try { return new URL(u).host } catch { return '?' } }

// ─── child processes (only the ones this script starts) ───
const children = []
const openBrowsers = []

function spawnChild(label, cmd, args, opts) {
    const child = spawn(cmd, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    const log = []
    const keep = d => { log.push(String(d)); if (log.length > 300) log.shift() }
    child.stdout.on('data', keep)
    child.stderr.on('data', keep)
    children.push({ label, child, log })
    return child
}

function killChildren() {
    for (const { child } of children) {
        if (child.exitCode === null && !child.killed) { try { child.kill() } catch {} }
    }
}

async function closeBrowsers() {
    for (const b of openBrowsers.splice(0)) {
        const closed = b.close().then(() => true, () => false)
        const timeout = sleep(10000).then(() => false)
        if (!(await Promise.race([closed, timeout]))) { try { b.process()?.kill() } catch {} }
    }
}

async function cleanup() {
    await closeBrowsers()
    killChildren()
}

process.on('SIGINT', () => { cleanup().finally(() => process.exit(130)) })

function printChildLogs() {
    for (const { label, log } of children) {
        const tail = log.join('').split('\n').slice(-12).join('\n').trim()
        if (tail) console.error(`--- last output of ${label} ---\n${redact(tail)}`)
    }
}

// ─── network helpers ───
function httpGet(url, ms = 3000) {
    return new Promise((resolve, reject) => {
        const req = http.get(url, { timeout: ms }, res => {
            let body = ''
            res.setEncoding('utf8')
            res.on('data', c => { if (body.length < 300) body += c })
            res.on('end', () => resolve({ status: res.statusCode, body }))
        })
        req.on('timeout', () => req.destroy(new Error('timeout')))
        req.on('error', reject)
    })
}

async function waitFor(fn, label, ms) {
    const start = Date.now()
    let lastErr = null
    while (Date.now() - start < ms) {
        try { if (await fn()) return } catch (e) { lastErr = e }
        await sleep(250)
    }
    throw new Error(`${label} not ready after ${ms} ms${lastErr ? ` (${lastErr.message})` : ''}`)
}

function portFree(port) {
    return new Promise(resolve => {
        const srv = net.createServer()
        srv.once('error', () => resolve(false))
        srv.once('listening', () => srv.close(() => resolve(true)))
        srv.listen(port)
    })
}

async function startStack() {
    for (const p of [GAME_PORT, PAGE_PORT]) {
        if (!(await portFree(p))) throw new Error(`port ${p} is already in use; refusing to touch it`)
    }
    if (!fs.existsSync(SERVER_FILE)) throw new Error(`server file not found: ${SERVER_FILE}`)
    if (!fs.existsSync(path.join(DIST_DIR, 'index.html'))) throw new Error(`dist has no index.html: ${DIST_DIR}`)

    spawnChild('game-server', process.execPath, [SERVER_FILE], {
        cwd: path.dirname(SERVER_FILE),
        env: { ...process.env, PORT: String(GAME_PORT), NODE_PATH: path.join(PROJECT, 'node_modules') },
    })
    await waitFor(async () => (await httpGet(`http://localhost:${GAME_PORT}/socket.io/?EIO=4&transport=polling`)).body.startsWith('0{'), 'game server :3201', 20000)

    const viteBin = path.join(PROJECT, 'node_modules', 'vite', 'bin', 'vite.js')
    spawnChild('vite-preview', process.execPath, [viteBin, 'preview', '--outDir', DIST_DIR, '--port', String(PAGE_PORT), '--strictPort'], {
        cwd: PROJECT,
        env: { ...process.env, BIO_HORROR_BACKEND: `http://localhost:${GAME_PORT}` },
    })
    await waitFor(async () => (await httpGet(PAGE_URL)).status === 200, 'vite preview :5201', 30000)

    const proxied = await httpGet(`${PAGE_URL}socket.io/?EIO=4&transport=polling`)
    if (!proxied.body.startsWith('0{')) throw new Error('vite preview did not proxy /socket.io to the game server')
    return { proxyOk: true }
}

// ─── page-side code (serialised by puppeteer; must not use Node variables) ───
function installWatcher() {
    const intro = document.getElementById('controls-intro')
    // peerMode controls the opponent model right before each render: 'hidden' (default, so the
    // opponent never adds triangles to map views), or 'at' (forced to peerAt). Network updates
    // overwrite peerMesh every frame, so forcing it here is the only way to place it.
    window.__perf = { passes: 0, calls: 0, tris: 0, frames: 0, ts: [], introShown: null, introHidden: null, turnTimer: null, peerMode: 'hidden', peerAt: null }
    const P = window.__perf
    const checkIntro = () => {
        const hidden = intro.classList.contains('hidden')
        if (!hidden && P.introShown === null) P.introShown = Date.now()
        if (hidden && P.introShown !== null && P.introHidden === null) P.introHidden = Date.now()
    }
    new MutationObserver(checkIntro).observe(intro, { attributes: true, attributeFilter: ['class'] })
    checkIntro()
    // The renderer exists only once the game has started (engine.init), so wait for it.
    // Nothing is rendered before the intro, so no frame is missed.
    const iv = setInterval(() => {
        const eng = window.__bh && window.__bh.engine
        if (!eng || !eng.renderer) return
        clearInterval(iv)
        const r = eng.renderer
        const origPass = r.render
        // Each renderer.render call is one pass. Three.js resets info per call, so read it right after.
        r.render = function (scene, camera) {
            const out = origPass.call(this, scene, camera)
            P.passes++
            P.calls += this.info.render.calls
            P.tris += this.info.render.triangles
            return out
        }
        const origFrame = eng.render
        eng.render = function (scene, camera) {
            P.frames++
            P.ts.push(performance.now())
            const peer = window.__bh.player && window.__bh.player.peerMesh
            if (peer) {
                if (P.peerMode === 'hidden') peer.visible = false
                else if (P.peerMode === 'at') { peer.visible = true; peer.position.set(P.peerAt.x, P.peerAt.y, P.peerAt.z) }
            }
            return origFrame.call(this, scene, camera)
        }
    }, 20)
    return true
}

function framesAhead(n) {
    const P = window.__perf
    const target = P.frames + n
    return new Promise(res => { const chk = () => (P.frames >= target ? res() : setTimeout(chk, 2)); chk() })
}

function counters() {
    const P = window.__perf
    return { t: performance.now(), f: P.frames, c: P.calls, tri: P.tris, p: P.passes }
}

function placeAt(v) {
    const p = window.__bh.player
    p.position.set(v.x, v.y, v.z)
    p.euler.set(0, v.yaw, 0)
    p.camera.quaternion.setFromEuler(p.euler)
    return { pos: p.position.toArray().map(n => +n.toFixed(2)), yawDeg: +(p.euler.y * 180 / Math.PI).toFixed(1) }
}

function readPlayer() {
    const p = window.__bh.player
    return { pos: p.position.toArray().map(n => +n.toFixed(2)), camPos: p.camera.position.toArray().map(n => +n.toFixed(2)), yawDeg: +(p.euler.y * 180 / Math.PI).toFixed(1) }
}

// Fixed-viewpoint sweep: each room centre, 8 yaw directions, a few warm-up frames, then sampling.
async function sweepPage(a) {
    // Helpers are local: puppeteer serialises only this function, not the file's other functions.
    const P = window.__perf
    const p = window.__bh.player
    const framesAhead = n => { const target = P.frames + n; return new Promise(res => { const chk = () => (P.frames >= target ? res() : setTimeout(chk, 2)); chk() }) }
    const counters = () => ({ t: performance.now(), f: P.frames, c: P.calls, tri: P.tris, p: P.passes })
    const placeAt = v => { p.position.set(v.x, v.y, v.z); p.euler.set(0, v.yaw, 0); p.camera.quaternion.setFromEuler(p.euler); return { pos: p.position.toArray().map(n => +n.toFixed(2)) } }
    const readPlayer = () => ({ pos: p.position.toArray().map(n => +n.toFixed(2)), yawDeg: +(p.euler.y * 180 / Math.PI).toFixed(1) })
    const out = []
    for (const room of a.rooms) {
        for (let k = 0; k < 8; k++) {
            const yaw = k * Math.PI / 4
            const placed = placeAt({ x: room.x, y: a.eyeY, z: room.z, yaw })
            await framesAhead(a.warm)
            const s0 = counters()
            await framesAhead(a.sample)
            const s1 = counters()
            const frames = s1.f - s0.f
            const read = readPlayer()
            out.push({
                room: room.name, yawDeg: k * 45,
                drawCalls: (s1.c - s0.c) / frames,
                tris: (s1.tri - s0.tri) / frames,
                passes: (s1.p - s0.p) / frames,
                frames,
                placedPos: placed.pos, readPos: read.pos, readYawDeg: read.yawDeg,
            })
        }
    }
    return out
}

// Opponent-model test: same viewpoint with the opponent hidden, then shown DIST metres ahead.
async function opponentPage(a) {
    const P = window.__perf
    const p = window.__bh.player
    const framesAhead = n => { const target = P.frames + n; return new Promise(res => { const chk = () => (P.frames >= target ? res() : setTimeout(chk, 2)); chk() }) }
    const counters = () => ({ t: performance.now(), f: P.frames, c: P.calls, tri: P.tris, p: P.passes })
    const placeAt = v => { p.position.set(v.x, v.y, v.z); p.euler.set(0, v.yaw, 0); p.camera.quaternion.setFromEuler(p.euler) }
    const peer = p.peerMesh
    if (!peer) return { error: 'no peerMesh on this client' }
    let modelTris = 0, meshes = 0
    peer.traverse(o => {
        if (o.isMesh) { meshes++; const g = o.geometry; modelTris += (g.index ? g.index.count : g.attributes.position.count) / 3 }
    })
    const yaw = a.view.yaw
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw)
    const want = { x: a.view.x + fx * a.dist, y: 0, z: a.view.z + fz * a.dist }

    placeAt(a.view)
    P.peerMode = 'hidden'
    await framesAhead(a.warm)
    const h0 = counters(); await framesAhead(a.sample); const h1 = counters()
    const hiddenTris = (h1.tri - h0.tri) / (h1.f - h0.f)

    P.peerAt = want
    P.peerMode = 'at'
    placeAt(a.view)                                  // same viewpoint as the hidden sample
    await framesAhead(a.warm)
    const v0 = counters(); await framesAhead(a.sample); const v1 = counters()
    const visibleTris = (v1.tri - v0.tri) / (v1.f - v0.f)
    const readBack = { pos: peer.position.toArray().map(n => +n.toFixed(2)), visible: peer.visible }
    P.peerMode = 'hidden'
    return {
        hiddenTrisPerFrame: hiddenTris, visibleTrisPerFrame: visibleTris,
        deltaTris: visibleTris - hiddenTris, modelTris, meshCount: meshes,
        wantedPos: [want.x, want.y, want.z].map(n => +n.toFixed(2)), readPos: readBack.pos, readVisible: readBack.visible,
    }
}

function startTurning(periodMs) {
    const P = window.__perf
    const p = window.__bh.player
    const t0 = performance.now()
    P.turnTimer = setInterval(() => {
        p.euler.y = ((performance.now() - t0) / periodMs) * 2 * Math.PI
        p.camera.quaternion.setFromEuler(p.euler)
    }, 16)
}

function stopTurning() {
    const P = window.__perf
    if (P.turnTimer) clearInterval(P.turnTimer)
    P.turnTimer = null
}

function beginWindow() {
    const P = window.__perf
    P.ts = []
    return { t: performance.now(), frames: P.frames, passes: P.passes, calls: P.calls, tris: P.tris }
}

function endWindow() {
    const P = window.__perf
    return { t: performance.now(), frames: P.frames, passes: P.passes, calls: P.calls, tris: P.tris, ts: P.ts.slice() }
}

function readRendererState() {
    const eng = window.__bh.engine
    const r = eng.renderer
    const gl = r.getContext()
    const dbg = gl.getExtension('WEBGL_debug_renderer_info')
    const renderer = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)
    let lights = 0
    eng.scene.traverse(o => { if (o.isLight) lights++ })
    const t = window.__bh.socket && window.__bh.socket.io && window.__bh.socket.io.engine
    return {
        renderer,
        lights,
        pixelRatio: r.getPixelRatio(),
        devicePixelRatio: window.devicePixelRatio,
        pixelTier: eng._pixelTier,
        transport: t && t.transport ? t.transport.name : null,
        role: window.__bh.voice ? window.__bh.voice.role : null,
        flashlightOn: !!eng.flashlightOn,
    }
}

// ─── per-client setup ───
async function openClient(tag, prof) {
    const browser = await puppeteer.launch({
        executablePath: CHROME,
        headless: !HEADFUL,
        args: CHROME_ARGS,
        defaultViewport: null,
        protocolTimeout: 120000,
    })
    openBrowsers.push(browser)
    const page = (await browser.pages())[0] || await browser.newPage()
    const client = {
        tag, browser, page,
        bytes: new Map(), externalOk: new Set(), blockedHosts: new Set(),
        pageErrors: [], consoleErrors: [], netErrors: 0, wsBytes: 0,
    }

    await page.setCacheEnabled(false)            // uncached transfer sizes
    await page.setViewport(prof.viewport)
    if (prof.mobile) {
        const v = (await browser.version()).split('/')[1]
        await page.setUserAgent(`Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${v} Mobile Safari/537.36`)
    }
    if (prof.cpu > 1) await page.emulateCPUThrottling(prof.cpu)

    const cdp = await page.createCDPSession()
    await cdp.send('Network.enable')
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true })
    const reqUrl = new Map()
    cdp.on('Network.requestWillBeSent', e => reqUrl.set(e.requestId, e.request.url))
    cdp.on('Network.loadingFinished', e => {
        const url = reqUrl.get(e.requestId)
        if (!url || url.startsWith('data:')) return
        const u = new URL(url)
        const key = `${u.host}${u.pathname}`           // query strings are dropped on purpose
        client.bytes.set(key, (client.bytes.get(key) || 0) + e.encodedDataLength)
        const isHttp = u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'ws:' || u.protocol === 'wss:'
        if (isHttp && u.hostname && u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') client.externalOk.add(u.host)
    })
    cdp.on('Network.loadingFailed', e => {
        const url = reqUrl.get(e.requestId)
        if (url) client.blockedHosts.add(hostOf(url))
    })
    cdp.on('Network.webSocketFrameReceived', e => { client.wsBytes += (e.response.payloadData || '').length })
    cdp.on('Network.webSocketFrameSent', e => { client.wsBytes += (e.response.payloadData || '').length })

    page.on('pageerror', e => client.pageErrors.push(redact(e.message || e)))
    page.on('console', m => {
        if (m.type() !== 'error') return
        const t = m.text()
        if (/ERR_NAME_NOT_RESOLVED|net::ERR|Failed to load resource/.test(t)) client.netErrors++
        else client.consoleErrors.push(redact(t))
    })
    return client
}

// ─── frame statistics ───
function frameStats(ts, frames, wallMs) {
    const dts = []
    for (let i = 1; i < ts.length; i++) dts.push(ts[i] - ts[i - 1])
    if (!dts.length || !frames) return { fpsAvg: NaN, fps1Low: NaN, frameMsAvg: NaN, frameMsP99: NaN }
    const desc = dts.slice().sort((a, b) => b - a)
    const n = Math.max(1, Math.ceil(desc.length * 0.01))
    return {
        fpsAvg: frames / (wallMs / 1000),
        frameMsAvg: avg(dts),
        frameMsP99: desc[Math.floor(desc.length * 0.01)],
        fps1Low: 1000 / avg(desc.slice(0, n)),   // 1% low = 1000 / mean of the slowest 1% of frames
    }
}

function loadRooms() {
    if (!ROOMS_FILE) return null
    const rooms = JSON.parse(fs.readFileSync(ROOMS_FILE, 'utf8'))
    if (!Array.isArray(rooms) || !rooms.length) throw new Error(`rooms file is empty or not an array: ${ROOMS_FILE}`)
    for (const r of rooms) if (typeof r.name !== 'string' || typeof r.x !== 'number' || typeof r.z !== 'number') throw new Error('each room needs name, x, z')
    return rooms
}

function sweepSummary(views) {
    const dc = views.map(v => v.drawCalls), tr = views.map(v => v.tris)
    const worst = views.reduce((w, v) => (v.tris > w.tris || (v.tris === w.tris && v.drawCalls > w.drawCalls) ? v : w))
    return {
        views: views.length,
        drawCalls: { median: median(dc), p95: pctl(dc, 0.95), max: Math.max(...dc) },
        tris: { median: median(tr), p95: pctl(tr, 0.95), max: Math.max(...tr) },
        worst: { room: worst.room, yawDeg: worst.yawDeg, tris: worst.tris, drawCalls: worst.drawCalls },
    }
}

// ─── one profile: host + joiner, one match ───
async function runProfile(prof, rooms) {
    const run = { profile: prof.key, label: prof.label, clients: [] }
    const clients = []
    try {
        clients.push(await openClient('host', prof))
        clients.push(await openClient('joiner', prof))
        for (const c of clients) await c.page.goto(PAGE_URL, { waitUntil: 'load', timeout: 60000 })
        for (const c of clients) await c.page.evaluate(installWatcher)

        // Lobby: host creates, joiner joins. Lobby buttons use DOM click(), because the phone-sized
        // lobby puts them off-screen. DOM click still runs the same handlers.
        const domClick = (page, sel) => page.$eval(sel, el => el.click())
        const [host, joiner] = clients
        await domClick(host.page, '#btn-host')
        await host.page.waitForFunction(() => document.getElementById('room-code').textContent.trim() !== '----', { timeout: 20000 })
        const code = await host.page.$eval('#room-code', el => el.textContent.trim())
        await joiner.page.click('#code-input')
        await joiner.page.type('#code-input', code)
        await domClick(joiner.page, '#btn-join')
        await host.page.waitForFunction(() => /2\//.test(document.getElementById('player-count')?.textContent || ''), { timeout: 20000 })

        // Start the match. Time from the Start click until the intro is dismissed on each client.
        const t0 = await host.page.evaluate(() => Date.now())
        await domClick(host.page, '#btn-start-game')
        for (const c of clients) {
            await c.page.waitForFunction(() => window.__perf && window.__perf.introHidden !== null, { timeout: 180000, polling: 200 })
        }
        for (const c of clients) {
            const timing = await c.page.evaluate(() => ({ shown: window.__perf.introShown, hidden: window.__perf.introHidden }))
            c.playableMs = timing.hidden - t0
            c.loadToIntroMs = timing.shown - t0
        }
        await sleep(SETTLE_MS)

        // Fixed-viewpoint sweep for every room and 8 yaws (both clients in parallel).
        const origin = { x: 0, y: EYE_Y, z: 0 }
        if (rooms) {
            const sweeps = await Promise.all(clients.map(c => c.page.evaluate(sweepPage, { rooms, warm: VIEW_WARM_FRAMES, sample: VIEW_SAMPLE_FRAMES, eyeY: EYE_Y })))
            clients.forEach((c, i) => { c.views = sweeps[i]; c.sweep = sweepSummary(sweeps[i]) })
        }

        for (const c of clients) {
            // Worst view = most triangles per frame (both passes). Ties go to more draw calls.
            const worst = c.sweep ? c.sweep.worst : null
            const v = worst ? { x: rooms.find(r => r.name === worst.room).x, y: EYE_Y, z: rooms.find(r => r.name === worst.room).z, yaw: worst.yawDeg * Math.PI / 180 } : { ...origin, yaw: 0 }
            c.worstView = v
            c.worstLabel = worst ? `${worst.room}, yaw ${worst.yawDeg} deg` : 'none (no room list; room-centre origin used)'
        }

        // Screenshot of the worst view, one per client (role-labelled after the state read).
        const shots = []
        for (const c of clients) {
            if (!SHOTS_DIR) break
            await c.page.evaluate(placeAt, c.worstView)
            await c.page.evaluate(framesAhead, 15)
            const st = await c.page.evaluate(readRendererState)
            const file = path.join(SHOTS_DIR, `worst-run${RUN_ID}-${prof.key}-${st.role || c.tag}.png`)
            fs.mkdirSync(SHOTS_DIR, { recursive: true })
            await c.page.screenshot({ path: file })
            c.shot = file
            shots.push(file)
        }

        // Opponent-model test at each client's worst view.
        for (const c of clients) c.opp = await c.page.evaluate(opponentPage, { view: c.worstView, warm: VIEW_WARM_FRAMES, sample: VIEW_SAMPLE_FRAMES, dist: OPP_DIST })

        // Turn test: fixed worst room, one full turn every 8 s for 15 s.
        for (const c of clients) { await c.page.evaluate(placeAt, c.worstView); await c.page.evaluate(framesAhead, 5) }
        for (const c of clients) await c.page.evaluate(startTurning, TURN_PERIOD_MS)
        const starts = await Promise.all(clients.map(c => c.page.evaluate(beginWindow)))
        await sleep(TURN_WINDOW_MS)
        const ends = await Promise.all(clients.map(c => c.page.evaluate(endWindow)))
        for (const c of clients) await c.page.evaluate(stopTurning)

        for (let i = 0; i < clients.length; i++) {
            const c = clients[i], s = starts[i], e = ends[i]
            const frames = e.frames - s.frames
            const wallMs = e.t - s.t
            const fst = frameStats(e.ts, frames, wallMs)
            const state = await c.page.evaluate(readRendererState)
            const mem = await c.page.metrics()
            const bytesTotal = [...c.bytes.values()].reduce((a, b) => a + b, 0)
            const after = await c.page.evaluate(readPlayer)
            run.clients.push({
                tag: c.tag,
                role: state.role,
                flashlightOn: state.flashlightOn,
                playableMs: c.playableMs,
                loadToIntroMs: c.loadToIntroMs,
                bytesTotal,
                wsBytesApprox: c.wsBytes,
                topFiles: [...c.bytes.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5)
                    .map(([k, val]) => ({ file: k.replace(/^localhost:\d+/, ''), bytes: val })),
                externalBytesAllowed: [...c.externalOk],
                blockedHosts: [...c.blockedHosts],
                blockedRequestErrors: c.netErrors,
                heapMB: mem.JSHeapUsedSize / 1048576,
                sweep: c.sweep || null,
                views: c.views || null,
                worstView: c.worstLabel,
                screenshot: c.shot || null,
                placement: { placed: c.worstView, readAfterTurn: after },
                opponent: c.opp || null,
                turn: {
                    framesInWindow: frames,
                    windowSec: wallMs / 1000,
                    fpsAvg: fst.fpsAvg,
                    fps1Low: fst.fps1Low,
                    frameMsAvg: fst.frameMsAvg,
                    frameMsP99: fst.frameMsP99,
                    drawCallsPerFrame: (e.calls - s.calls) / frames,
                    trianglesPerFrame: (e.tris - s.tris) / frames,
                    passesPerFrame: (e.passes - s.passes) / frames,
                },
                lights: state.lights,
                pixelRatio: state.pixelRatio,
                devicePixelRatio: state.devicePixelRatio,
                pixelTier: state.pixelTier,
                transport: state.transport,
                rendererString: redact(state.renderer),
                softwareRenderer: /swiftshader|llvmpipe|software/i.test(state.renderer),
                pageErrors: c.pageErrors,
                consoleErrors: c.consoleErrors,
            })
        }
    } finally {
        await closeBrowsers()
    }
    return run
}

// ─── output ───
const fmt = {
    mb: v => (v / 1048576).toFixed(2) + ' MB',
    num: (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : 'n/a'),
    s: v => (Number.isFinite(v) ? (v / 1000).toFixed(2) + ' s' : 'n/a'),
}

function printRun(run) {
    console.log(`\n=== ${run.label} ===`)
    if (run.error) { console.log(`RUN FAILED: ${run.error}`); return }
    const cs = run.clients
    const rows = [
        ['role (flashlight)', c => `${c.role || 'n/a'} (${c.flashlightOn ? 'on' : 'off'})`],
        ['bytes transferred (uncached)', c => fmt.mb(c.bytesTotal)],
        ['playable (Start -> intro gone)', c => fmt.s(c.playableMs)],
        ['JS heap used', c => fmt.num(c.heapMB, 1) + ' MB'],
        ['sweep draw calls/frame med / p95 / max', c => c.sweep ? `${fmt.num(c.sweep.drawCalls.median, 1)} / ${fmt.num(c.sweep.drawCalls.p95, 1)} / ${fmt.num(c.sweep.drawCalls.max, 1)}` : 'skipped'],
        ['sweep triangles/frame med / p95 / max', c => c.sweep ? `${fmt.num(c.sweep.tris.median, 0)} / ${fmt.num(c.sweep.tris.p95, 0)} / ${fmt.num(c.sweep.tris.max, 0)}` : 'skipped'],
        ['worst view (triangles)', c => c.sweep ? `${c.sweep.worst.tris.toFixed(0)} tris, ${c.sweep.worst.drawCalls.toFixed(1)} calls` : 'skipped'],
        ['worst view room, yaw', c => c.worstView],
        ['opponent model: triangles (model / measured delta)', c => c.opponent && !c.opponent.error ? `${c.opponent.modelTris.toFixed(0)} / ${c.opponent.deltaTris.toFixed(0)}` : 'n/a'],
        ['turn: avg fps', c => fmt.num(c.turn.fpsAvg, 1)],
        ['turn: 1% low fps', c => fmt.num(c.turn.fps1Low, 1)],
        ['turn: avg frame time', c => fmt.num(c.turn.frameMsAvg, 2) + ' ms'],
        ['turn: draw calls / triangles per frame', c => `${fmt.num(c.turn.drawCallsPerFrame, 1)} / ${fmt.num(c.turn.trianglesPerFrame, 0)}`],
        ['render passes / frame', c => fmt.num(c.turn.passesPerFrame, 2)],
        ['lights in scene', c => String(c.lights)],
        ['pixel ratio (final)', c => `${fmt.num(c.pixelRatio, 2)} (dpr ${c.devicePixelRatio}, tier ${c.pixelTier})`],
        ['GPU path', c => (c.softwareRenderer ? 'SOFTWARE (SwiftShader)' : 'hardware')],
        ['page errors / console errors', c => `${c.pageErrors.length} / ${c.consoleErrors.length}`],
    ]
    const col0 = Math.max(...rows.map(r => r[0].length)) + 2
    const colW = cs.map(c => Math.max(`${c.tag}`.length, ...rows.map(r => String(r[1](c)).length)) + 2)
    const head = ['metric'.padEnd(col0), ...cs.map((c, i) => `${c.tag}`.padEnd(colW[i]))].join('| ')
    console.log(head)
    console.log('-'.repeat(head.length))
    for (const [name, fn] of rows) console.log([name.padEnd(col0), ...cs.map((c, i) => String(fn(c)).padEnd(colW[i]))].join('| '))
    for (const c of cs) {
        console.log(`\n[${c.tag}] renderer: ${c.rendererString}`)
        console.log(`[${c.tag}] placement: placed ${JSON.stringify(c.placement.placed.x)},${c.placement.placed.z} yaw ${(c.placement.placed.yaw * 180 / Math.PI).toFixed(0)}; read back after turn pos ${JSON.stringify(c.placement.readAfterTurn.pos)}`)
        if (c.opponent && c.opponent.error) console.log(`[${c.tag}] opponent: ${c.opponent.error}`)
        if (c.opponent && !c.opponent.error) console.log(`[${c.tag}] opponent: hidden ${c.opponent.hiddenTrisPerFrame.toFixed(0)} tris/frame, shown ${c.opponent.visibleTrisPerFrame.toFixed(0)}; meshes ${c.opponent.meshCount}; read pos ${JSON.stringify(c.opponent.readPos)} (wanted ${JSON.stringify(c.opponent.wantedPos)})`)
        if (c.screenshot) console.log(`[${c.tag}] screenshot: ${c.screenshot}`)
        console.log(`[${c.tag}] top files: ` + c.topFiles.map(f => `${f.file} ${(f.bytes / 1024).toFixed(0)} KB`).join('; '))
        if (c.blockedHosts.length) console.log(`[${c.tag}] blocked outside hosts (not counted): ${c.blockedHosts.join(', ')}`)
        if (c.externalBytesAllowed.length) console.log(`[${c.tag}] WARNING outside hosts answered: ${c.externalBytesAllowed.join(', ')}`)
        for (const e of c.pageErrors) console.log(`[${c.tag}] PAGE ERROR: ${e}`)
        for (const e of c.consoleErrors.slice(0, 5)) console.log(`[${c.tag}] console error: ${e}`)
    }
}

async function main() {
    const results = {
        meta: {
            when: new Date().toISOString(),
            serverFile: SERVER_FILE,
            distDir: DIST_DIR,
            roomsFile: ROOMS_FILE,
            chrome: CHROME,
            headful: HEADFUL,
            node: process.version,
            viewWarmFrames: VIEW_WARM_FRAMES,
            viewSampleFrames: VIEW_SAMPLE_FRAMES,
            turnPeriodMs: TURN_PERIOD_MS,
            turnWindowMs: TURN_WINDOW_MS,
            notes: [
                'Outside hosts are blocked (host-resolver-rules). Google Fonts, CDN libraries and cloud APIs are not loaded, so their bytes, load time and work are NOT counted.',
                'Phone profile is Chrome device emulation (viewport, DPR 3, touch, UA, 4x CPU). It is NOT a real phone.',
                'Both clients run on one GPU at the same time, so each client competes with the other.',
                'Sweep and turn tests place the player with direct field writes (position, euler). No movement keys are held.',
                'Lobby buttons are triggered with DOM click() because the phone-sized lobby puts them off-screen.',
                'Sweep viewpoints are the exact room centres at eye height 1.7; props at the centre are not checked.',
            ],
        },
        runs: [],
    }
    let failed = false
    try {
        const rooms = loadRooms()
        if (!rooms) console.log('No --rooms file given: the fixed-viewpoint sweep is SKIPPED.')
        const stack = await startStack()
        results.meta.proxyOk = stack.proxyOk
        console.log(`Stack up: game server :${GAME_PORT}, vite preview :${PAGE_PORT} (/socket.io proxy ok).`)
        console.log(`Measuring server=${SERVER_FILE}\n          dist=${DIST_DIR}`)
        for (const prof of PROFILES) {
            let run
            try {
                run = await runProfile(prof, rooms)
            } catch (e) {
                failed = true
                run = { profile: prof.key, label: prof.label, error: redact(e.message) }
            }
            results.runs.push(run)
            printRun(run)
        }
    } catch (e) {
        failed = true
        console.error('FAILED:', redact(e.message))
        printChildLogs()
    } finally {
        await cleanup()
    }
    if (OUT_JSON) {
        fs.mkdirSync(path.dirname(OUT_JSON), { recursive: true })
        fs.writeFileSync(OUT_JSON, JSON.stringify(results, null, 2))
        console.log(`\nJSON written: ${OUT_JSON}`)
    }
    process.exitCode = failed ? 1 : 0
}

main().catch(async e => {
    console.error('UNEXPECTED:', redact(e.message))
    await cleanup()
    process.exitCode = 1
})
