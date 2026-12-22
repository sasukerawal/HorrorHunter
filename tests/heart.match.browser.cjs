// tests/heart.match.browser.cjs — one browser match of about a minute with the server's heart.
// The prey is a real page in one browser (keys by real keyboard input: R). The hunter is a Node socket client
// (no second browser). The game server runs in this process so the test can read the match.
// Needs a built front end: DIST=<folder with index.html>. Ports: 5621 (game), 3621 (front end).
// Usage: DIST=<dist> node tests/heart.match.browser.cjs
'use strict'
const path = require('path')
const SERVER_DIR = path.join(__dirname, '..', 'server')
const { Match } = require(path.join(SERVER_DIR, 'match.cjs'))
const place = Match.prototype.place
Match.prototype.place = function (now) { global.__match = this; return place.call(this, now) }
// the server's own beats for the prey, in server clock ms (for the heard-vs-server check)
const serverBeats = []
const tickOrig = Match.prototype.tick
Match.prototype.tick = function (now) {
    const out = tickOrig.call(this, now)
    for (const p of this.players.values()) {
        if (p.role === 'prey' && p.lastBeatAt && p.lastBeatAt !== serverBeats[serverBeats.length - 1]) serverBeats.push(p.lastBeatAt)
    }
    return out
}
process.env.PORT = process.env.PORT || '5621'
require(path.join(SERVER_DIR, 'index.cjs'))

const { openPage, closeAll } = require('./helpers/browser.cjs')
const { waitUntil, sleep } = require('./helpers/match.cjs')
const { startFrontend } = require('./helpers/servers.cjs')
const { io } = require('socket.io-client')

const GAME = Number(process.env.PORT)
const FRONT = 3621
const DIST = process.env.DIST
if (!DIST) { console.error('set DIST to the built front end'); process.exit(2) }
const M = () => global.__match
const results = []
const check = (ok, text) => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${text}`) }

async function main() {
    const front = await startFrontend({ distDir: DIST, port: FRONT, backendPort: GAME })
    const hunter = io(`http://127.0.0.1:${GAME}`, { transports: ['websocket'], reconnection: false })
    const got = { loudBeat: [], steadyResult: [] }
    hunter.on('loudBeat', (d) => got.loudBeat.push({ d, at: Date.now() }))
    hunter.on('steadyResult', (d) => got.steadyResult.push(d))
    await new Promise((res, rej) => { hunter.once('connect', res); hunter.once('connect_error', rej) })

    let page = null, browser = null, code = null, roleOk = false
    for (let attempt = 1; attempt <= 6 && !roleOk; attempt++) {
        if (page) { await closeAll(); page = null }
        const created = new Promise(r => hunter.once('lobbyCreated', r))
        hunter.emit('createLobby', {})
        const lobby = await created
        code = lobby.code
        const p = await openPage(`http://127.0.0.1:${FRONT}/`, { width: 1280, height: 720 })
        page = p.page; browser = p.browser
        await waitUntil(page, () => !!(window.__bh && window.__bh.net), null, 60000, 'page client')
        await page.evaluate(() => { window.__ev = []; window.__bh.net.on('*', (t, d) => { window.__ev.push({ t, d: JSON.parse(JSON.stringify(d ?? null)) }) }) })
        await page.type('#code-input', code)
        await page.evaluate(() => document.getElementById('btn-join').click())
        await sleep(1500)
        hunter.emit('startGame', {})
        await waitUntil(page, () => !!(window.__bh.player && window.__bh.player.role), null, 60000, 'page role')
        const role = await page.evaluate(() => window.__bh.player.role)
        if (role === 'prey') roleOk = true
        else console.log(`  attempt ${attempt}: the page is ${role}; trying a new room`)
    }
    if (!roleOk) throw new Error('the page was never the prey in 6 rooms')
    await waitUntil(page, () => window.__bh.fear && window.__bh.fear.beatPhase() !== null, null, 30000, 'first heart')
    await page.evaluate(() => {
        window.__wraps = []
        let prev = null
        const loop = () => {
            const f = window.__bh.fear
            if (f && f.beatAt !== null && f._offset !== null) {
                const ph = f.beatPhase()
                if (prev !== null && prev > 0.5 && ph < 0.5) window.__wraps.push({ local: f._localMs, beatAt: f.beatAt, beatMs: f.beatMs, off: f._offset })
                prev = ph
            }
            requestAnimationFrame(loop)
        }
        requestAnimationFrame(loop)
    })

    const preyPid = [...M().players.keys()].find(id => M().players.get(id).role === 'prey')
    const hunterPid = [...M().players.keys()].find(id => M().players.get(id).role === 'hunter')
    const prey = () => M().players.get(preyPid)
    // Fixture: the hunter stands 3 m from the prey on the server (a walk stalled on the map in an earlier run;
    // the walk is not what this test checks). The hunter sends no moves after this.
    { const pp = prey(), hp = M().players.get(hunterPid); hp.x = pp.x + 3; hp.z = pp.z }

    const fearAt = async () => page.evaluate(() => window.__bh.fear.getFear())
    const series = []
    const hitsSent = []
    const readPhase = () => page.evaluate(() => window.__bh.fear.beatPhase())
    const start = Date.now()
    // ~60 s: 0-12 s calm close to the hunter; 12-40 s steady on beats; 40-44 s one miss; 44-60 s watch
    let phase = 'calm'
    let nextSample = 0
    while (Date.now() - start < 60000) {
        const t = (Date.now() - start) / 1000
        if (t >= nextSample) { series.push({ t, fear: await fearAt() }); nextSample += 1 }
        if (t >= 12 && t < 40) {
            phase = 'steady'
            const ph = await readPhase()
            if (ph !== null && (ph > 0.96 || ph < 0.04)) {                 // on the beat
                await page.keyboard.press('KeyR'); hitsSent.push(Date.now())
                await sleep(400)
            }
        } else if (t >= 40 && t < 44 && phase !== 'miss') {
            phase = 'miss'
            const ph = await readPhase()
            if (ph !== null) {
                // off the beat (about half way)
                while ((await readPhase()) < 0.45 || (await readPhase()) > 0.55) await sleep(5)
                await page.keyboard.press('KeyR'); hitsSent.push(Date.now())
            }
        }
        if (Math.round(t) % 10 === 0 && Math.round(t * 10) % 10 === 0 && global.__lastDiag !== Math.round(t)) {
            global.__lastDiag = Math.round(t)
            const hp = M().players.get(hunterPid), pp = prey()
            const ev = await page.evaluate(() => { const c = {}; for (const e of window.__ev || []) c[e.t] = (c[e.t] || 0) + 1; return c })
            console.log(`  t=${Math.round(t)}s hunter(${hp.x.toFixed(1)},${hp.z.toFixed(1)}) prey(${pp.x.toFixed(1)},${pp.z.toFixed(1)}) dist ${Math.hypot(hp.x - pp.x, hp.z - pp.z).toFixed(1)} srvBpm ${pp.bpm && pp.bpm.toFixed ? pp.bpm.toFixed(0) : pp.bpm} page fear ${(await fearAt()).toFixed(2)} events ${JSON.stringify(ev)}`)
        }
        await sleep(100)
    }
    const res = await page.evaluate(() => (window.__ev || []).filter(e => e.t === 'steadyResult').map(e => e.d))
    const oks = res.filter(r => r.ok).length
    const misses = res.filter(r => !r.ok).length
    console.log(`  presses ${hitsSent.length}; steadyResult on the page ok ${oks}, miss ${misses}; loudBeat to hunter ${got.loudBeat.length}`)

    const f = series.map(s => s.fear)
    const early = Math.max(...f.slice(0, 12)), peak = Math.max(...f.slice(0, 40))
    check(peak > early + 0.02 || peak > 0.2, `fear rises with the hunter near (${f.slice(0,3).map(x=>x.toFixed(2)).join(', ')} … peak ${peak.toFixed(2)})`)
    const midSteady = f[Math.floor(12 + (40 - 12) * 0.6)] ?? f[30]
    check(oks >= 3, `steadying gives hits (${oks} ok)`)
    check(f[38] < peak - 0.02 || f[38] < f[20], `fear falls while steadying (peak ${peak.toFixed(2)}, at 38 s ${f[38]?.toFixed(2)})`)
    check(misses >= 1, `a miss is reported (${misses})`)
    check(got.loudBeat.length === 0, `the hunter hears nothing of a miss (loudBeat ${got.loudBeat.length}; the server rule is being changed)`)

    // Beat sync: each beat the page heard (ring wrap, the same frame as the sound) against the server's beat.
    const wraps = await page.evaluate(() => window.__wraps)
    const errs = []
    for (const w of wraps) {
        const heardServer = w.local + w.off                    // the page's frame, on the server clock
        let best = Infinity
        for (const b of serverBeats) best = Math.min(best, Math.abs(heardServer - b))
        if (Number.isFinite(best)) errs.push(best)
    }
    errs.sort((a, b) => a - b)
    const within = errs.filter(e => e <= 40).length
    const worst = errs.length ? errs[errs.length - 1] : NaN
    console.log(`  beats heard ${wraps.length}; server beats ${serverBeats.length}; heard vs server: worst ${worst.toFixed(1)} ms, ${within}/${errs.length} within 40 ms`)
    check(errs.length >= 10 && within / errs.length >= 0.95, `heard beat = server beat within 40 ms (${within}/${errs.length})`)
    await closeAll(); hunter.close(); await new Promise(r => front.close(r))
    const passed = results.filter(Boolean).length
    console.log(`${passed}/${results.length} checks passed`)
    process.exit(passed === results.length ? 0 : 1)
}
main().catch(async (e) => { console.error('TEST ERROR', e.message); await closeAll().catch(() => {}); process.exit(1) })
