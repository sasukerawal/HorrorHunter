// Layout, touch wording, locker hint and flash test for HorrorHunter.
// Usage: node layout.test.cjs <frozenCopyDir> [outDir]
// Only ever runs on a frozen copy (never the live folder). Starts its own Vite dev server on
// port 5521 and game server on port 3521 from that copy, and stops exactly those processes by PID.
// Every measurement first checks that the match is running with the right role and buttons,
// and reports INVALID instead of a result when it is not.
const path = require('path')
const fs = require('fs')
const net = require('net')
const crypto = require('crypto')
const { spawn } = require('child_process')

const PROJECT = process.env.HH_PROJECT || path.resolve(__dirname, '..')
const req = name => require(require.resolve(name, { paths: [PROJECT] }))
const puppeteer = req('puppeteer-core')
const sharp = req('sharp')
// Chrome for puppeteer-core: set CHROME_PATH to a Chrome executable (no default path is built in)
const CHROME = process.env.CHROME_PATH
const PAGE_PORT = 5521
const GAME_PORT = 3521
const PHONES = [[360, 640], [390, 844], [667, 375], [844, 390]]
const SIX = [[844, 390], [667, 375], [390, 844], [360, 640], [1024, 768], [1920, 1080]]
const sleep = ms => new Promise(r => setTimeout(r, ms))
const results = []
const record = (section, id, status, detail = '') => {
    results.push({ section, id, status, detail })
    console.log(`${status.padEnd(7)} ${section} | ${id}${detail ? ' | ' + detail : ''}`)
}

const COPY = process.argv[2] ? path.resolve(process.argv[2]) : null
if (!COPY) { console.error('usage: node layout.test.cjs <frozenCopyDir> [outDir]'); process.exit(64) }
// outputs go to a temp folder, never the repo
const OUT = process.argv[3] ? path.resolve(process.argv[3]) : path.join(require('os').tmpdir(), 'layout-test-' + Date.now())

function fail(msg) { console.error('REFUSED: ' + msg); process.exit(64) }
if (path.resolve(COPY).toLowerCase() === path.resolve(PROJECT).toLowerCase()) fail('given the live project folder; give a frozen copy')
for (const f of ['index.html', 'src/hud.js', 'src/main.js', 'server/index.cjs']) if (!fs.existsSync(path.join(COPY, f))) fail('copy is missing ' + f)
fs.mkdirSync(OUT, { recursive: true })

function portFree(port) {
    return new Promise(res => {
        const s = net.createServer()
        s.once('error', () => res(false))
        s.once('listening', () => s.close(() => res(true)))
        s.listen(port, 'localhost')
    })
}

async function startGame() {
    return new Promise((res, rej) => {
        const child = spawn(process.execPath, ['server/index.cjs'], { cwd: COPY, env: { ...process.env, PORT: String(GAME_PORT) }, stdio: ['ignore', 'pipe', 'pipe'] })
        let out = ''
        const timer = setTimeout(() => rej(new Error('game server did not start')), 20000)
        child.stdout.on('data', d => { out += d; if (/running/.test(out)) { clearTimeout(timer); res(child) } })
        child.stderr.on('data', d => { out += d })
        child.on('exit', c => { clearTimeout(timer); rej(new Error('game server exited ' + c)) })
    })
}

async function startPage() {
    const { createServer } = req('vite')
    const server = await createServer({
        root: COPY, configFile: false, logLevel: 'warn', cacheDir: path.join(OUT, 'vite-cache'),
        server: { port: PAGE_PORT, strictPort: true, host: 'localhost',
            proxy: { '/socket.io': { target: `http://localhost:${GAME_PORT}`, ws: true, changeOrigin: true } } },
    })
    await server.listen()
    return server
}

// ---------- flash analysis (per-pixel luminance from real screencast frames) ----------
const lin = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4) }
async function pixels(b64) {
    const { data, info } = await sharp(Buffer.from(b64, 'base64')).resize(96, 96, { fit: 'fill' }).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    const n = info.width * info.height, out = new Float32Array(n)
    for (let i = 0, p = 0; p < n; i += info.channels, p++) out[p] = 0.2126 * lin(data[i]) + 0.7152 * lin(data[i + 1]) + 0.0722 * lin(data[i + 2])
    return out
}
function analyse(ts, maps, areaMin, restEnd) {
    const n = maps[0].length, m = maps.length
    // rest = median of the frames before the event (restEnd), so a long event cannot become the rest level
    const rf = restEnd >= 3 ? restEnd : m
    const rest = new Float32Array(n), col = new Float32Array(rf)
    for (let p = 0; p < n; p++) { for (let f = 0; f < rf; f++) col[f] = maps[f][p]; col.sort(); rest[p] = col[rf >> 1] }
    const flashing = maps.map(map => {
        let c = 0
        for (let p = 0; p < n; p++) {
            const r = (map[p] + 0.05) / (rest[p] + 0.05), q = (rest[p] + 0.05) / (map[p] + 0.05)
            if (Math.max(r, q) >= 1.1 && map[p] > rest[p]) c++
        }
        return c / n >= areaMin
    })
    const starts = []
    for (let f = 0; f < m; f++) if (flashing[f] && (f === 0 || !flashing[f - 1])) starts.push(ts[f])
    let maxPerSec = 0
    for (const t0 of starts) maxPerSec = Math.max(maxPerSec, starts.filter(t => t >= t0 && t < t0 + 1).length)
    return { flashStarts: starts.length, maxInAnySecond: maxPerSec, seconds: +(ts[m - 1] - ts[0]).toFixed(2), frames: m }
}
async function recorder(page) {
    const cdp = await page.createCDPSession()
    const raw = []
    let mark = -1
    cdp.on('Page.screencastFrame', ev => { raw.push({ t: ev.metadata.timestamp, data: ev.data }); cdp.send('Page.screencastFrameAck', { sessionId: ev.sessionId }).catch(() => {}) })
    return {
        mark: () => { mark = raw.length },
        start: async () => { raw.length = 0; mark = -1; await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 80, everyNthFrame: 1 }) },
        stop: async () => {
            await cdp.send('Page.stopScreencast').catch(() => {})
            const ts = [], maps = []
            for (const f of raw) { ts.push(f.t); maps.push(await pixels(f.data)) }
            if (maps.length < 3) return { frames: maps.length, tooFew: true }
            // a run fails when 3 or more flashes fall in one second at either the 5% or the WCAG 25% area
            return { strict: analyse(ts, maps, 0.05, mark), wcag: analyse(ts, maps, 0.25, mark) }
        },
    }
}

// ---------- page helpers ----------
const LAUNCH_ARGS = ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost, EXCLUDE 127.0.0.1', '--no-first-run',
    '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required',
    '--mute-audio', '--use-gl=swiftshader', '--ignore-gpu-blocklist']
async function newPage(browser, W, H, { touch, reduced }) {
    const p = await browser.newPage()
    await p.setViewport({ width: W, height: H, deviceScaleFactor: 1, isMobile: touch, hasTouch: touch })
    // phones report a coarse pointer from the start, as real phones do; no touch is sent by the test here
    const cdp = await p.createCDPSession()
    await cdp.send('Emulation.setEmulatedMedia', { features: [
        { name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' },
        { name: 'pointer', value: touch ? 'coarse' : 'fine' },
        { name: 'hover', value: touch ? 'none' : 'hover' },
    ] })
    await p.goto(`http://localhost:${PAGE_PORT}/`, { waitUntil: 'domcontentloaded', timeout: 60000 })
    await sleep(1000)
    return p
}

// Containment: no element's box spills out of its own panel; main actions on screen without scrolling
const PANELS = ['.gameover-box', '.lobby-container', '#room-code-panel', '#lobby-test-panel', '.credits-box', '.load-box', '#controls-intro-box']
function containment(page, label) {
    return page.evaluate((PANELS, label) => {
        const out = []
        const vis = el => { const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0 && !el.closest('.hidden') }
        for (const sel of PANELS) for (const p of document.querySelectorAll(sel)) {
            if (!vis(p)) continue
            const P = p.getBoundingClientRect()
            const scrollsV = getComputedStyle(p).overflowY !== 'visible' && p.scrollHeight > p.clientHeight + 1
            for (const c of p.querySelectorAll('*')) {
                if (!vis(c)) continue
                const C = c.getBoundingClientRect()
                const bad = C.left < P.left - 1 || C.right > P.right + 1 || (!scrollsV && (C.top < P.top - 1 || C.bottom > P.bottom + 1))
                if (bad) out.push(`${label}: ${sel} > ${c.id || c.className || c.tagName} spills out of its panel`)
            }
        }
        for (const id of ['btn-start-game', 'btn-host', 'room-code']) {
            const el = document.getElementById(id)
            if (el && vis(el)) { const r = el.getBoundingClientRect(); if (r.bottom > innerHeight + 1 || r.top < -1) out.push(`${label}: #${id} cut off (${Math.round(r.top)}..${Math.round(r.bottom)} of ${innerHeight})`) }
        }
        return out
    }, PANELS, label)
}

// phones: a real tap (touch) on the element; desktop: a mouse click
async function tap(page, sel, touch) {
    await page.bringToFront()   // a background page gets no frames, so touch input would wait
    if (!touch) return page.click(sel)
    const c = await page.$eval(sel, el => { const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2] })
    await page.touchscreen.tap(c[0], c[1])
}

// ---------- match state: checked before and after every measurement ----------
function matchState(page, role, touched) {
    return page.evaluate((role, touched) => {
        const bad = []
        const vis = el => { if (!el) return false; const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0 }
        const hidden = id => document.getElementById(id)?.classList.contains('hidden')
        if (hidden('hud')) bad.push('HUD hidden')
        if (!hidden('ui-overlay')) bad.push('lobby still shown')
        if (!hidden('controls-intro')) bad.push('how-to-play still open')
        if (document.getElementById('gameover-overlay') && !hidden('gameover-overlay')) bad.push('match over')
        if (!window.__bh?.player) bad.push('no player object')
        if (!window.__bh?.socket?.connected) bad.push('socket disconnected')
        const got = (document.getElementById('hud-role')?.textContent || '').replace(/[^A-Za-z]/g, '').toUpperCase()
        if (got !== role) bad.push(`role shown is ${got || 'none'}, expected ${role}`)
        const dash = document.getElementById('btn-mobile-dash'), fire = document.getElementById('m-fire')
        if (role === 'PREY') { if (!vis(dash)) bad.push('DASH button missing for prey'); if (vis(fire)) bad.push('FIRE button shown to prey') }
        else { if (!vis(fire)) bad.push('FIRE button missing for hunter'); if (vis(dash)) bad.push('DASH button shown to hunter') }
        if (touched) {
            if (!vis(document.getElementById('mobile-controls'))) bad.push('mobile controls hidden after touch')
            for (const id of ['m-jump', 'm-interact']) if (!vis(document.getElementById(id))) bad.push(`${id} button missing`)
        }
        return bad
    }, role, touched)
}

// ---------- HUD layout: every box on screen, no overlaps, buttons at least 44 px ----------
const HUD_SELS = ['#extraction-hud', '#hud-topleft', '#hud-topright', '#fear-panel', '#ability-panel', '#mic-indicator', '#joy-left-base', '#interact-prompt', '#calm-hint', '#extraction-arrow', '#hide-hint']
// prey-only items that appear by game state: forced visible for one measurement (classes restored afterwards)
const PREY_FORCED = ['#calm-hint', '#hide-hint', '#extraction-arrow', '#extraction-hud']
function hudLayout(page, forced = false) {
    return page.evaluate((SELS, forced, FORCED) => {
        const saved = []
        if (forced) for (const s of FORCED) { const e = document.querySelector(s); if (!e) continue; saved.push([e, e.className]); if (s === '#calm-hint' || s === '#hide-hint') e.classList.add('visible'); e.classList.remove('hidden') }
        if (forced) { const h = document.querySelector('#hide-hint'); if (h && !h.textContent.trim()) h.textContent = '[E] HIDE IN LOCKER' }
        const boxes = {}
        for (const s of SELS) {
            const el = document.querySelector(s)
            if (!el) continue
            const cs = getComputedStyle(el)
            if (cs.display === 'none' || cs.visibility === 'hidden' || +cs.opacity === 0) continue
            const r = el.getBoundingClientRect()
            if (r.width > 0) boxes[s] = [r.left, r.top, r.right, r.bottom].map(Math.round)
        }
        const btns = [...document.querySelectorAll('#mobile-action-btns button')].filter(b => b.offsetParent && getComputedStyle(b).display !== 'none').map(b => {
            const r = b.getBoundingClientRect()
            return { id: b.id, box: [r.left, r.top, r.right, r.bottom].map(Math.round), w: Math.round(r.width), h: Math.round(r.height) }
        })
        for (const [e, cls] of saved) e.className = cls
        return { boxes, btns, W: innerWidth, H: innerHeight }
    }, HUD_SELS, forced, PREY_FORCED)
}
// screenshot of the prey HUD with the prey-only items forced visible (hold bar, arrow, calm hint, locker hint)
async function forcedShot(page, file) {
    await page.evaluate((FORCED) => {
        const saved = []
        for (const s of FORCED) { const e = document.querySelector(s); if (!e) continue; saved.push([e, e.className]); if (s === '#calm-hint' || s === '#hide-hint') e.classList.add('visible'); e.classList.remove('hidden') }
        window.__forcedSaved = saved
    }, PREY_FORCED)
    await sleep(200)
    await page.screenshot({ path: file })
    await page.evaluate(() => { for (const [e, c] of window.__forcedSaved || []) e.className = c })
}
const overlap = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]
function hudIssues(m) {
    const issues = []
    const all = Object.entries(m.boxes)
    const sz = b => `${b[2] - b[0]}x${b[3] - b[1]} at ${b.join(',')}`
    for (const [k, b] of all) if (b[0] < -1 || b[1] < -1 || b[2] > m.W + 1 || b[3] > m.H + 1) issues.push(`${k} cut off (${sz(b)}, screen ${m.W}x${m.H})`)
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) if (overlap(all[i][1], all[j][1])) issues.push(`${all[i][0]} (${sz(all[i][1])}) overlaps ${all[j][0]} (${sz(all[j][1])})`)
    for (const b of (m.btns || [])) {
        if (b.w < 44 || b.h < 44) issues.push(`${b.id} is ${b.w}x${b.h}, under 44 px`)
        if (b.box[0] < 0 || b.box[1] < 0 || b.box[2] > m.W || b.box[3] > m.H) issues.push(`${b.id} cut off (${sz(b.box)}, screen ${m.W}x${m.H})`)
        for (const [k, bb] of all) if (overlap(b.box, bb)) issues.push(`${b.id} (${sz(b.box)}) overlaps ${k} (${sz(bb)})`)
    }
    for (let i = 0; i < (m.btns || []).length; i++) for (let j = i + 1; j < (m.btns || []).length; j++) if (overlap((m.btns || [])[i].box, (m.btns || [])[j].box)) issues.push(`${(m.btns || [])[i].id} overlaps ${(m.btns || [])[j].id}`)
    return issues
}

// ---------- exit countdown: forced visible for one synchronous measurement ----------
function exitCountdown(page, label) {
    return page.evaluate((SELS, label) => {
        const el = document.getElementById('extraction-hud')
        if (!el) return { label, missing: true }
        const wasHidden = el.classList.contains('hidden')
        el.classList.remove('hidden')
        const boxes = {}
        for (const s of SELS) { const e = document.querySelector(s); if (!e) continue; const cs = getComputedStyle(e); if (cs.display === 'none' || cs.visibility === 'hidden' || +cs.opacity === 0) continue; const r = e.getBoundingClientRect(); if (r.width > 0) boxes[s] = [r.left, r.top, r.right, r.bottom].map(Math.round) }
        const text = el.innerText.trim()
        if (wasHidden) el.classList.add('hidden')
        return { label, boxes, text, W: innerWidth, H: innerHeight }
    }, HUD_SELS, label)
}

// ---------- how-to-play: touch wording before any touch, and continue always visible ----------
const KB_WORDS = /SPACE|(?<!PHASE )SHIFT|WASD|Mouse|\bLB\b|\bRB\b|\bLT\b|\bRT\b|\[[A-Z]\]| \/ [A-Z]\b/
function introState(page) {
    return page.evaluate((KB) => {
        const box = document.getElementById('controls-intro-box'), sk = document.getElementById('ci-skip')
        const r = box.getBoundingClientRect(), k = sk.getBoundingClientRect()
        const listText = document.getElementById('ci-body').innerText
        return {
            touchUiBeforeTouch: document.body.classList.contains('touch-ui'),
            coarse: matchMedia('(pointer: coarse)').matches,
            keyboardWords: (listText.match(new RegExp(KB, 'g')) || []),
            touchWordsPresent: /DASH|Left stick|▲/.test(listText),
            boxOnScreen: r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth,
            continueOnScreen: k.top >= 0 && k.bottom <= innerHeight && k.left >= 0 && k.right <= innerWidth,
            role: document.getElementById('ci-role').textContent,
        }
    }, KB_WORDS.source)
}

// ---------- locker hint: readable on its background, clear of crosshair and buttons ----------
function luminance([r, g, b]) { const f = c => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4) }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b) }
function contrast(a, b) { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) }
const parseRgb = s => s.match(/[\d.]+/g).map(Number)
async function lockerHint(page, label, shotPath) {
    const out = { label, issues: [] }
    await page.evaluate(() => { const st = document.createElement('style'); st.id = 'hint-force'; st.textContent = '#hide-hint{opacity:1 !important}'; document.head.appendChild(st) })
    await page.evaluate(async () => {
        const m = await import('/src/hud.js')
        window.__hudT = window.__hudT || new m.HUD()
        window.__hudT.setHideHint(true, false)
    })
    await sleep(100)
    const geo = await page.evaluate(() => {
        const el = document.getElementById('hide-hint')
        const cs = getComputedStyle(el)
        const rect = el.getBoundingClientRect()
        const rr = e => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom] }
        const crosshair = document.getElementById('crosshair')
        const others = {}
        if (crosshair) others.crosshair = rr(crosshair)
        for (const b of document.querySelectorAll('#mobile-action-btns button')) if (b.offsetParent && getComputedStyle(b).display !== 'none') others[b.id] = rr(b)
        const joy = document.getElementById('joy-left-base')
        if (joy && getComputedStyle(joy).display !== 'none') others.joy = rr(joy)
        return { text: el.textContent, color: cs.color, bg: cs.backgroundColor, box: [rect.left, rect.top, rect.right, rect.bottom], others, W: innerWidth, H: innerHeight }
    })
    const b = geo.box.map(Math.round)
    if (b[0] < 0 || b[1] < 0 || b[2] > geo.W || b[3] > geo.H) out.issues.push('hint is off screen')
    for (const [k, o] of Object.entries(geo.others)) if (overlap(b, o.map(Math.round))) out.issues.push(`hint overlaps ${k}`)
    await page.screenshot({ path: shotPath })
    // backdrop: sample the real pixels behind the box with the hint hidden, then composite the hint's own background over them
    await page.evaluate(() => { document.getElementById('hint-force').textContent = '#hide-hint{opacity:0 !important}' })
    await sleep(100)
    const fg = parseRgb(geo.color), bgRgba = parseRgb(geo.bg), a = bgRgba[3] === undefined ? 1 : bgRgba[3]
    let worst = Infinity, worstWhite = Infinity
    if (b[2] > b[0] && b[3] > b[1]) {
        const shot = await page.screenshot({ clip: { x: b[0], y: b[1], width: b[2] - b[0], height: b[3] - b[1] }, encoding: 'base64' })
        const { data, info } = await sharp(Buffer.from(shot, 'base64')).removeAlpha().raw().toBuffer({ resolveWithObject: true })
        for (let i = 0; i < data.length; i += info.channels) {
            const px = [data[i], data[i + 1], data[i + 2]]
            const bg = px.map(c => c * (1 - a) + bgRgba[0] * a)
            worst = Math.min(worst, contrast(fg, bg))
        }
        const white = [255, 255, 255].map(c => c * (1 - a) + bgRgba[0] * a)
        worstWhite = contrast(fg, white)
    } else out.issues.push('hint has no box to measure')
    await page.evaluate(() => { document.getElementById('hint-force')?.remove(); window.__hudT.setHideHint(false, false) })
    out.text = geo.text
    out.contrastWorstPixel = +worst.toFixed(2)
    out.contrastIfWhiteBehind = +worstWhite.toFixed(2)
    if (!(worst >= 4.5)) out.issues.push(`contrast ${worst.toFixed(2)} below 4.5`)
    if (!/HIDE IN LOCKER|TAP E/.test(geo.text)) out.issues.push(`unexpected text "${geo.text}"`)
    return out
}

// ---------- results screen after the match ends: four result lines, all on screen ----------
// Results screen after a real end: the hunter leaves, the server ends the match (hunterLeft),
// and the prey page shows the overlay.
async function resultsCheck(page, sec, shot) {
    await page.waitForFunction(() => !document.getElementById('gameover-overlay').classList.contains('hidden'), { polling: 100, timeout: 60000 }).catch(() => {})
    const r = await page.evaluate(() => {
        const box = document.querySelector('#gameover-overlay .gameover-box')
        if (!box || document.getElementById('gameover-overlay').classList.contains('hidden')) return null
        const lines = box.innerText.split('\n').map(t => t.trim()).filter(t => t && !/PLAY AGAIN/.test(t))
        const btn = box.querySelector('button').getBoundingClientRect()
        return { lines, btnOnScreen: btn.top >= 0 && btn.bottom <= innerHeight && btn.left >= 0 && btn.right <= innerWidth }
    })
    if (!r) return record(sec, 'results screen after a real server end', 'FAIL', 'game over overlay did not appear within 60 s')
    await sleep(1200)   // the box fades in over 0.5 s; the picture is taken after the fade
    const op = await page.evaluate(() => getComputedStyle(document.querySelector('#gameover-overlay .gameover-box')).opacity)
    if (op !== '1') return record(sec, 'results fade finished', 'FAIL', 'box opacity ' + op)
    if (shot) await page.screenshot({ path: shot })
    // the game sends two lines: the result (msg) and one stats line with survived time, peak BPM and peak fear (hud.js showGameOver)
    const statsOk = r.lines.length === 2 && /^SURVIVED \d+:\d\d\s+·\s+PEAK ♥ \d+ BPM\s+·\s+PEAK FEAR \d+%$/.test(r.lines[1])
    record(sec, 'results screen after a real server end: lines', statsOk ? 'PASS' : 'FAIL', r.lines.length + ' lines: ' + r.lines.join(' | '))
    const issues = await containment(page, 'results')
    record(sec, 'results fit the screen', issues.length || !r.btnOnScreen ? 'FAIL' : 'PASS', issues.slice(0, 3).join('; ') || (r.btnOnScreen ? 'button on screen' : 'play again button cut off'))
}

// ---------- detector self-test: a page that flashes on purpose must be counted ----------
async function detectorSelfTest(browser) {
    const page = await browser.newPage()
    await page.setViewport({ width: 390, height: 844 })
    await page.setContent('<body style="margin:0;background:#000"><div id="tick" style="position:fixed;left:0;top:0;width:10px;height:10px;background:#000"></div></body>')
    // a tiny dot toggles all the time so the screencast keeps sending frames (it covers far less than 5% of the view)
    await page.evaluate(() => {
        let on = false
        setInterval(() => { on = !on; document.getElementById('tick').style.background = on ? '#fff' : '#000' }, 50)
        // known flashing page: the whole view goes white for onMs, hz times a second
        window.__pulse = (hz, onMs) => { window.__stop(); window.__pt = setInterval(() => { document.body.style.background = '#fff'; setTimeout(() => { document.body.style.background = '#000' }, onMs) }, 1000 / hz) }
        window.__stop = () => { clearInterval(window.__pt); document.body.style.background = '#000' }
    })
    const rec = await recorder(page)
    const run = async (fn, ms) => { await rec.start(); await sleep(300); rec.mark(); await fn(); await sleep(ms); return rec.stop() }
    const known5 = await run(() => page.evaluate(() => window.__pulse(5, 40)), 2500)
    await page.evaluate(() => window.__stop())
    const known2 = await run(() => page.evaluate(() => window.__pulse(2, 100)), 2500)
    await page.evaluate(() => window.__stop())
    const cut = await run(() => page.evaluate(() => { document.body.style.background = '#fff'; return new Promise(r => setTimeout(() => { document.body.style.background = '#000'; r() }, 150)) }), 1200)
    await page.close()
    const m5 = known5.strict?.maxInAnySecond, m2 = known2.strict?.maxInAnySecond, mc = cut.strict?.flashStarts
    const ok5 = m5 >= 4 && m5 <= 6, ok2 = m2 >= 2 && m2 <= 3, okc = mc >= 1 && mc <= 2
    record('detector', 'known 5 Hz flashing page counted', ok5 ? 'PASS' : 'FAIL', `counted ${m5} per second (expected 5, within 1)`)
    record('detector', 'known 2 Hz flashing page counted', ok2 ? 'PASS' : 'FAIL', `counted ${m2} per second (expected 2, within 1)`)
    record('detector', 'single full-screen cut counted once', okc ? 'PASS' : 'FAIL', `counted ${mc} (expected 1; 2 allowed, frame timing)${cut.tooFew ? " too few frames" : ""}`)
    return ok5 && ok2 && okc
}

// ---------- measured flash runs ----------
async function flashRun(page, role, label, action, ms, reduced, endsMatch = false) {
    const pre = await matchState(page, role, true)
    if (pre.length) return record('flash', label, 'INVALID', 'before: ' + pre.join('; '))
    await page.bringToFront()
    const rec = await recorder(page)
    await rec.start()
    await sleep(400)
    rec.mark()
    await action()
    await sleep(ms)
    const r = await rec.stop()
    const post = endsMatch ? [] : await matchState(page, role, true)
    if (post.length) return record('flash', label, 'INVALID', 'after: ' + post.join('; '))
    if (r.tooFew) return record('flash', label, 'INVALID', `too few frames (${r.frames})`)
    const s = r.strict, w = r.wcag
    const detail = `${reduced ? 'reduced motion, ' : ''}max ${s.maxInAnySecond}/s at 5% of view (total ${s.flashStarts}); at WCAG 25% max ${w.maxInAnySecond}/s`
    if (s.maxInAnySecond >= 3 || w.maxInAnySecond >= 3) return record('flash', label, 'FAIL', detail)
    if (s.flashStarts === 0) return record('flash', label, 'PASS', detail + ' (no change seen)')
    return record('flash', label, 'PASS', detail)
}

// ---------- a real 2-player match ----------
async function openMatch(browser, W, H, reduced) {
    const touch = W < 900
    const host = await newPage(browser, W, H, { touch, reduced })
    await tap(host, '#btn-host', touch)
    await host.waitForFunction(() => document.getElementById('room-code').textContent.length === 6, { polling: 100, timeout: 20000 })
    const code = await host.$eval('#room-code', el => el.textContent)
    const joiner = await newPage(browser, W, H, { touch, reduced })
    // phones: fill the code without key events, so the touch wording under test is not cleared by typing (see keyCheck)
    if (touch) await joiner.$eval('#code-input', (el, c) => { el.value = c; el.dispatchEvent(new Event('input', { bubbles: true })) }, code)
    else await joiner.type('#code-input', code)
    await tap(joiner, '#btn-join', touch)
    await host.waitForFunction(() => /2\//.test(document.getElementById('player-count').textContent), { polling: 100, timeout: 30000 })
    await host.waitForFunction(() => !document.getElementById('btn-start-game').disabled, { polling: 100, timeout: 20000 })
    await host.evaluate(() => document.getElementById('btn-start-game').click())
    return [host, joiner]
}

async function matchLayout(browser, W, H, reduced, tag, flashes) {
    const sec = `match ${W}x${H}${reduced ? ' reduced' : ''}`
    const touch = W < 900
    let pages
    try { pages = await openMatch(browser, W, H, reduced) } catch (e) { return record(sec, 'match starts', 'INVALID', e.message) }
    const [host, joiner] = pages
    // how-to-play screen: before any touch, touch wording and the continue line on screen
    const intros = []
    for (const [i, p] of [host, joiner].entries()) {
        await p.waitForFunction(() => !document.getElementById('controls-intro').classList.contains('hidden'), { timeout: 200000, polling: 50 })
        await sleep(500)
        const st = await introState(p)
        await p.screenshot({ path: path.join(OUT, `${tag}-intro-${'AB'[i]}-${W}x${H}.png`) })
        intros.push(st)
        if (touch) {
            if (!st.touchUiBeforeTouch) record(sec, `how-to-play ${'AB'[i]} touch wording before any touch`, 'FAIL', `body has no touch-ui (pointer coarse: ${st.coarse})`)
            else if (st.keyboardWords.length) record(sec, `how-to-play ${'AB'[i]} touch wording before any touch`, 'FAIL', 'keyboard words: ' + st.keyboardWords.join(', '))
            else record(sec, `how-to-play ${'AB'[i]} touch wording before any touch`, 'PASS', `${st.role}; touch words present: ${st.touchWordsPresent}`)
        }
        record(sec, `how-to-play ${'AB'[i]} box and continue line on screen`, st.boxOnScreen && st.continueOnScreen ? 'PASS' : 'FAIL', `box ${st.boxOnScreen}, continue ${st.continueOnScreen}`)
    }
    // wait for the match, then identify the roles from the screen itself
    for (const p of [host, joiner]) await p.waitForFunction(() => !document.getElementById('hud').classList.contains('hidden') && document.getElementById('controls-intro').classList.contains('hidden'), { polling: 100, timeout: 200000 })
    await sleep(800)
    const roleOf = p => p.evaluate(() => (document.getElementById('hud-role').textContent || '').replace(/[^A-Za-z]/g, '').toUpperCase())
    const roles = { A: await roleOf(host), B: await roleOf(joiner) }
    const pairs = [['A', host, roles.A], ['B', joiner, roles.B]]
    if (!((roles.A === 'PREY' && roles.B === 'HUNTER') || (roles.A === 'HUNTER' && roles.B === 'PREY'))) {
        for (const [n, , r] of pairs) record(sec, `roles`, 'INVALID', `page ${n} shows ${r}; need one prey and one hunter`)
        return
    }
    record(sec, 'roles', 'PASS', `A ${roles.A}, B ${roles.B}`)
    // real touch on each phone: shows the touch controls (main.js sets touch-ui on touch)
    for (const [n, p, role] of pairs) {
        const pre = await matchState(p, role, false)
        if (pre.length) { record(sec, `${n} ${role} HUD`, 'INVALID', pre.join('; ')); continue }
        await p.bringToFront()
        if (touch) await p.touchscreen.tap(Math.round(W * 0.2), Math.round(H * 0.85))
        await sleep(900)
        const post = await matchState(p, role, touch)
        if (post.length) { record(sec, `${n} ${role} HUD`, 'INVALID', post.join('; ')); continue }
        const issues = hudIssues(await hudLayout(p))
        record(sec, `${n} ${role} HUD no overlaps, on screen, buttons >= 44 px`, issues.length ? 'FAIL' : 'PASS', issues.join('; ') || 'ok')
        if (role === 'PREY') { const f = hudIssues(await hudLayout(p, true)); record(sec, `${n} prey calm hint, locker hint, exit arrow, hold bar: no overlaps, on screen (forced visible)`, f.length ? 'FAIL' : 'PASS', f.join('; ') || 'ok') }
        if (role === 'PREY') await forcedShot(p, path.join(OUT, `${tag}-forced-prey-${W}x${H}.png`))
        await p.screenshot({ path: path.join(OUT, `${tag}-${n}-${role}-${W}x${H}.png`) })
    }
    // locker hint on the prey page
    const prey = pairs.find(([, , r]) => r === 'PREY')
    { const e = await exitCountdown(prey[1], sec); const iss = e.missing ? ['no exit countdown element'] : hudIssues(e); record(sec, 'exit countdown on screen, clear of HUD (forced visible)', iss.length ? 'FAIL' : 'PASS', iss.join('; ') || `text '${e.text}'`) }
    const hint = await lockerHint(prey[1], `${W}x${H} prey`, path.join(OUT, `${tag}-hint-${W}x${H}.png`))
    record(sec, 'locker hint readable and clear', hint.issues.length ? 'FAIL' : 'PASS', `"${hint.text}" contrast ${hint.contrastWorstPixel} (worst pixel; ${hint.contrastIfWhiteBehind} if white behind); ${hint.issues.join('; ') || 'clear of crosshair and buttons'}`)
    if (flashes) await runFlashes(prey[1], reduced, sec)
    // real end: the hunter leaves and the server ends the match
    const hunterPage = pairs.find(([, , r]) => r === 'HUNTER')?.[1]
    if (hunterPage) await hunterPage.close().catch(() => {})
    await resultsCheck(prey[1], sec, path.join(OUT, `${tag}-results-${W}x${H}.png`))
}

async function runFlashes(prey, reduced, sec) {
    const hitPayload = () => ({ hit: { hitPrey: true }, from: { x: 0, y: 1.6, z: 0 }, dir: { x: 0, y: 0, z: -1 }, shooterId: 'hunter' })
    const netHits = (n, gap) => async () => {
        await prey.evaluate(async (n, gap, payload) => {
            for (let i = 0; i < n; i++) {
                for (const fn of window.__bh.socket.listeners('netHit')) fn(payload)
                await new Promise(r => setTimeout(r, gap))
            }
        }, n, gap, hitPayload())
    }
    const tag = reduced ? 'reduced motion' : 'normal motion'
    await flashRun(prey, 'PREY', `${tag}: no events, 3.5 s baseline`, async () => {}, 3500, reduced)
    await flashRun(prey, 'PREY', `${tag}: two hits 100 ms apart (server netHit path)`, netHits(2, 100), 1600, reduced)
    await flashRun(prey, 'PREY', `${tag}: hud.hitFlash() x6 at 100 ms (rate limit)`, () => prey.evaluate(async () => {
        const m = await import('/src/hud.js')
        window.__hudT = window.__hudT || new m.HUD()
        for (let i = 0; i < 6; i++) { window.__hudT.hitFlash(); await new Promise(r => setTimeout(r, 100)) }
    }), 1600, reduced)
    await flashRun(prey, 'PREY', `${tag}: jump scare (hud.showJumpscare)`, () => prey.evaluate(() => window.__hudT.showJumpscare(1800, 0)), 2600, reduced)
    await flashRun(prey, 'PREY', `${tag}: voice pulse x6 every 300 ms`, () => prey.evaluate(async () => {
        for (let i = 0; i < 6; i++) { window.__hudT.showVoicePanicPulse(); await new Promise(r => setTimeout(r, 300)) }
    }), 2400, reduced)
    // last: three hits 150 ms apart, the third ends the match for this prey (3 HP)
    if (!reduced) await flashRun(prey, 'PREY', `${tag}: three hits 150 ms apart (third ends the match)`, netHits(3, 150), 2500, reduced, true)
}

// ---------- a single key press on a phone page must keep the touch wording ----------
async function keyCheck(browser) {
    const p = await newPage(browser, 390, 844, { touch: true, reduced: false })
    const before = await p.evaluate(() => document.body.classList.contains('touch-ui'))
    await p.keyboard.press('KeyA')
    await sleep(200)
    const after = await p.evaluate(() => document.body.classList.contains('touch-ui'))
    await p.close()
    record('phone', 'one key press keeps touch wording', before && after ? 'PASS' : 'FAIL', `touch-ui before ${before}, after a key press ${after} (main.js keydown listener sets it false)`)
}

// ---------- lobby, room code, START GAME and credits at six sizes ----------
async function lobbySizes(browser, fontsBlocked) {
    for (const [W, H] of SIX) {
        const sec = `lobby ${W}x${H}${fontsBlocked ? ' (web fonts blocked)' : ''}`
        const touch = W < 900
        const p = await browser.newPage()
        await p.setViewport({ width: W, height: H, deviceScaleFactor: 1, isMobile: touch, hasTouch: touch })
        if (fontsBlocked) {
            await p.setRequestInterception(true)
            p.on('request', r => /fonts\.g(oogleapis|static)/.test(r.url()) ? r.abort() : r.continue())
        }
        await p.goto(`http://localhost:${PAGE_PORT}/`, { waitUntil: 'domcontentloaded', timeout: 60000 })
        await sleep(1000)
        const issues = []
        issues.push(...await containment(p, 'lobby'))
        // the portrait tip (once per device) must not cover the Host button; it is then dismissed like a player would
        const tip = await p.evaluate(() => { const h = document.getElementById('rotate-hint'); if (!h) return null; const b = document.getElementById('btn-host').getBoundingClientRect(); const r = h.getBoundingClientRect(); return { tip: [r.left, r.top, r.right, r.bottom].map(Math.round), host: [b.left, b.top, b.right, b.bottom].map(Math.round) } })
        if (tip) {
            issues.push(...(overlap(tip.tip, tip.host) ? [`tip ${tip.tip.join(',')} covers Host ${tip.host.join(',')}`] : []))
            await p.click('#rotate-hint-close').catch(() => {})
            await sleep(200)
        }
        await p.click('#btn-credits')
        await sleep(300)
        const top = await p.evaluate(() => document.querySelector('.credits-box').scrollTop)
        issues.push(...await containment(p, 'credits'))
        if (top !== 0) issues.push(`credits opened scrolled to ${top}`)
        await p.screenshot({ path: path.join(OUT, `lobby-credits-${W}x${H}${fontsBlocked ? '-nofonts' : ''}.png`) })
        await p.click('#btn-credits-close')
        await sleep(200)
        await p.click('#btn-host')
        await p.waitForFunction(() => document.getElementById('room-code').textContent.length === 6, { polling: 100, timeout: 20000 })
        await sleep(600)
        issues.push(...await containment(p, 'hosted'))
        // the title must be reachable by scrolling to the top (a centred lobby taller than the screen cut it off)
        const reach = await p.evaluate(() => {
            const ov = document.getElementById('ui-overlay'); ov.scrollTop = 0
            const ids = ['.glitch-title', '#room-code', '#map-select', '#btn-start-game', '#btn-leave-lobby']
            const bad = []
            for (const s of ids) {
                const e = document.querySelector(s); if (!e) { bad.push(s + ' missing'); continue }
                const r = e.getBoundingClientRect()
                if (r.top < 0 || r.bottom > innerHeight) bad.push(`${s} at ${Math.round(r.top)}..${Math.round(r.bottom)} of ${innerHeight}`)
            }
            return { bad, scrollH: ov.scrollHeight, clientH: ov.clientHeight }
        })
        if (reach.bad.length) issues.push('not reachable at top: ' + reach.bad.join('; '))
        record(sec, 'lobby title, room code, map, START and LEAVE reachable (scroll to top)', reach.bad.length ? 'FAIL' : 'PASS', reach.bad.length ? reach.bad.join('; ') : 'all in view without scrolling; overlay scroll ' + reach.scrollH + ' px in ' + reach.clientH + ' px')
        await p.screenshot({ path: path.join(OUT, `lobby-hosted-${W}x${H}${fontsBlocked ? '-nofonts' : ''}.png`) })
        const lobbyPieces = await p.evaluate(() => { const r = id => { const e = document.getElementById(id); if (!e) return null; const b = e.getBoundingClientRect(); return b.width > 0 && b.top >= 0 && b.bottom <= innerHeight && b.left >= 0 && b.right <= innerWidth }; return { list: r('player-list'), map: r('map-select') } })
        if (!lobbyPieces.list || !lobbyPieces.map) issues.push('player list or map choice not fully on screen')
        record(sec, 'lobby, room code, START GAME, credits fit', issues.length ? 'FAIL' : 'PASS', issues.slice(0, 4).join('; ') || 'no spill-out, START GAME on screen')
        await p.close()
    }
}

// ---------- main ----------
;(async () => {
    const started = Date.now()
    const hash = f => crypto.createHash('sha256').update(fs.readFileSync(path.join(COPY, f))).digest('hex').slice(0, 16)
    console.log('copy under test:', COPY)
    for (const f of ['src/main.js', 'src/hud.js', 'src/lobby.js', 'src/netgun.js', 'index.html', 'style.css']) console.log(`  sha256 ${hash(f)}  ${f}`)
    if (!(await portFree(PAGE_PORT)) || !(await portFree(GAME_PORT))) { console.error('INVALID: port 5521 or 3521 is already in use; not touching it'); process.exit(2) }
    let vite = null, game = null, browser = null
    try {
        const nm = path.join(COPY, 'node_modules')
        if (!fs.existsSync(nm)) fs.symlinkSync(path.join(PROJECT, 'node_modules'), nm, 'junction')
        game = await startGame()
        console.log('game server pid', game.pid, 'started by this test')
        vite = await startPage()
        console.log('page server started by this test on', PAGE_PORT)
        browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: LAUNCH_ARGS, protocolTimeout: 240000 })
        const selfOk = await detectorSelfTest(browser)
        await keyCheck(browser)
        await lobbySizes(browser, false)
        await lobbySizes(browser, true)
        if (!selfOk) record('flash', 'flash measurements', 'INVALID', 'detector self-test failed; not measured')
        for (const [W, H] of PHONES) await matchLayout(browser, W, H, false, 'normal', W === 390 && H === 844)
        await matchLayout(browser, 390, 844, true, 'reduced', true)
    } catch (e) {
        record('run', 'test run', 'INVALID', e.message)
    } finally {
        if (browser) await browser.close().catch(() => {})
        if (vite) await vite.close().catch(() => {})
        if (game) { console.log('stopping game server pid', game.pid); game.kill() }
    }
    const count = s => results.filter(r => r.status === s).length
    console.log(`\nSUMMARY: ${count('PASS')} pass, ${count('FAIL')} fail, ${count('INVALID')} invalid, in ${((Date.now() - started) / 1000).toFixed(0)} s`)
    fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(results, null, 2))
    process.exit(count('FAIL') ? 1 : count('INVALID') ? 2 : 0)
})()
