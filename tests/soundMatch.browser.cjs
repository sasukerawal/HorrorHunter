// Browser match, 1 hunter and 1 prey, about 60 s: what the sound system does on each side.
// One browser for both players (one context each, so their storage is separate).
// Probes: the hunter's own door press (once), the prey hiding in a locker, the prey phasing (the hunter hears nothing of
// them), the prey's heartbeat as the hunter hears it (positional, distance logged), net shots, live audio nodes, the
// audio share of the frame at 6x CPU slowdown.
// Usage: DIST=<built client> node tests/soundMatch.browser.cjs
const path = require('path')
const { startGameServer, startFrontend } = require('./helpers/servers.cjs')
const puppeteer = require('puppeteer-core')
const M = require('./helpers/match.cjs')

const ROOT = path.resolve(__dirname, '..')
const DIST = path.resolve(process.env.DIST || path.join(ROOT, 'dist'))
const PAGE_PORT = Number(process.env.CHECK_PAGE_PORT || 5601)
const SERVER_PORT = Number(process.env.CHECK_SERVER_PORT || 3601)
const URL = `http://localhost:${PAGE_PORT}?lowspec=1`
const VIEW = { width: 1280, height: 720 }
const MATCH_S = Number(process.env.MATCH_S || 30)
const CPU_S = 12                 // the last seconds of the match are measured at 6x slowdown
const CHROME = process.env.CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
// the same flags as tests/helpers/browser.cjs (fake camera and mic, outside hosts blocked)
const ARGS = [
    '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required',
    '--mute-audio', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows',
    '--no-first-run', '--no-default-browser-check', '--ignore-gpu-blocklist', '--enable-gpu-rasterization',
    '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost, EXCLUDE 127.0.0.1',
]

const results = []
const check = (id, text, ok, why = '') => {
    results.push({ id, ok: !!ok })
    console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${text}${ok || !why ? '' : ' - ' + why}`)
}

// One browser, one incognito-style context per player, each with its own page.
async function openPlayers(n) {
    const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ARGS, protocolTimeout: 120000 })
    const out = []
    for (let i = 0; i < n; i++) {
        const ctx = await browser.createBrowserContext()
        const page = await ctx.newPage()
        await page.setViewport({ ...VIEW, deviceScaleFactor: 1 })
        page.__errors = []
        page.on('pageerror', e => page.__errors.push(String(e)))
        await page.goto(URL, { waitUntil: 'load', timeout: 60000 })
        out.push({ browser, page })
    }
    return out
}

// Installed on each page: wraps the audio object so every call is counted, timed, and the peer lists and pulses are logged.
const INSTALL = () => {
    const a = window.__bh.audio
    const S = window.__snd = { calls: {}, playAt: {}, peerIds: new Set(), peerLists: 0, own: window.__bh.net.match.pid,
        log: [], pulses: [], playLog: [], maxLive: 0, samples: 0, audioMs: 0, frames: 0, errors: [] }
    const count = (k) => { S.calls[k] = (S.calls[k] || 0) + 1 }
    for (const name of ['update', 'setListener', 'setRoom', 'setMonitor', 'setBigHeart', 'setExit', 'setMap', 'updatePeers', 'playAt', 'playFootstep', 'playDoorThud', 'playDoorCreak', 'playNetFire', 'playNetHit', 'playHeartbeat', 'playJumpscareStinger', 'playDamageTaken', 'playHealthPickup', 'playVoicePanicCue', 'playGameOver']) {
        const orig = a[name]
        if (typeof orig !== 'function') continue
        a[name] = (...args) => {
            count(name)
            if (name === 'playAt') {
                const kind = args[0]
                S.playAt[kind] = (S.playAt[kind] || 0) + 1
                S.playLog.push({ kind, t: performance.now() })
                if (kind === 'pulse') {
                    const c = window.__bh.engine.camera.position
                    S.pulses.push({ t: performance.now(), dist: Math.hypot(args[1] - c.x, args[2] - c.z) })
                }
            }
            if (name === 'updatePeers') {
                S.peerLists++
                for (const p of args[0]) S.peerIds.add(p.id)
                S.log.push({ t: performance.now(), ids: args[0].map(p => p.id) })
            }
            const t0 = performance.now()
            const r = orig.apply(a, args)
            if (name === 'update' || name === 'playAt' || name === 'updatePeers' || name.startsWith('play')) S.audioMs += performance.now() - t0
            return r
        }
    }
    setInterval(() => { S.samples++; S.maxLive = Math.max(S.maxLive, a.nodesLive || 0) }, 50)
    const frame = () => { S.frames++; requestAnimationFrame(frame) }
    requestAnimationFrame(frame)
    window.addEventListener('error', e => S.errors.push(String(e.message)))
    window.addEventListener('unhandledrejection', e => S.errors.push('rejection: ' + String(e.reason)))
}

const here = (page) => page.evaluate(() => { const p = window.__bh.player.position; return { x: p.x, z: p.z } })
const count = (page, kind, from = 0, to = Infinity) => page.evaluate((k, a, b) => window.__snd.playLog.filter(e => e.kind === k && e.t >= a && e.t <= b).length, kind, from, to)
const now = (page) => page.evaluate(() => performance.now())

async function main() {
    const server = await startGameServer({ serverFile: path.join(ROOT, 'server/index.cjs'), port: SERVER_PORT, nodePath: path.join(ROOT, 'node_modules') })
    const front = await startFrontend({ distDir: DIST, port: PAGE_PORT, backendPort: SERVER_PORT })
    let opened = []
    try {
        opened = await openPlayers(2)
        const pages = opened.map(o => ({ browser: o.browser, page: o.page }))
        await M.lobbyUp(pages)
        await M.startMatch(pages)
        const hunter = pages.find(p => p.role === 'hunter')
        const prey = pages.find(p => p.role === 'prey')
        check('M1', 'one hunter and one prey in the match', !!hunter && !!prey)
        if (!hunter || !prey) return
        for (const p of [hunter, prey]) await p.page.evaluate(INSTALL)
        await M.ensureFrames(pages)

        // 1. The hunter walks to the prey: each side is sent the other's position (only then can it hear them)
        const at = await here(prey.page)
        const walk = await M.walkTo(hunter.page, at.x, at.z, 20000).catch(e => ({ ok: false, why: String(e && e.message) }))
        console.log('hunter walk to prey:', walk.ok, walk.why || '')

        // 2. Heartbeat at 8 m: the hunter walks to a spot about 8 m from the prey (prey stands still); pulses are counted there
        const P = await here(prey.page)
        let at8 = null
        for (const ang of [0, 1.57, 3.14, 4.71, 0.8, 2.4, 5.5]) {
            if (at8 !== null) break
            await M.walkTo(hunter.page, P.x + 8 * Math.cos(ang), P.z + 8 * Math.sin(ang), 8000).catch(() => {})
            const h = await here(hunter.page)
            const dd = Math.hypot(h.x - P.x, h.z - P.z)
            if (dd >= 7 && dd <= 9) at8 = dd
        }
        const pb = await hunter.page.evaluate(() => window.__snd.pulses.length)
        await new Promise(r => setTimeout(r, 3000))
        const p8 = await hunter.page.evaluate((n) => window.__snd.pulses.slice(n).map(p => p.dist), pb)
        check('M5', 'heartbeat at 8 m: the hunter hears the prey heart (positional pulse)', at8 !== null && p8.length >= 1, `hunter ${at8 === null ? 'did not reach 8 m' : at8.toFixed(1) + ' m'}, pulses ${p8.length}, distances ${p8.map(x => x.toFixed(1)).join(' ')}`)

        // 3. Phasing: the prey phases out; the hunter must not hear the prey while they are phasing
        const pre = await prey.page.evaluate(() => ({ stamina: window.__bh.player.stamina, cooldown: window.__bh.player.phaseCooldown, hiding: window.__bh.player.isHiding }))
        const phStart = await now(hunter.page)
        await prey.page.keyboard.press('KeyQ')
        let phased = 0, phEnd = null
        for (let i = 0; i < 100; i++) {
            const ph = await prey.page.evaluate(() => !!window.__bh.player.isPhasing)
            if (ph) phased++
            else if (phased && phEnd === null) { phEnd = await now(hunter.page) }
            if (phEnd !== null) break
            await new Promise(r => setTimeout(r, 50))
        }
        if (phEnd === null) phEnd = await now(hunter.page)
        const phaseWin = { start: phStart, end: phEnd }
        const pid = await prey.page.evaluate(() => window.__bh.net.match.pid)
        const heardInPhase = await hunter.page.evaluate((a, b, id) => window.__snd.log.filter(e => e.t >= a + 500 && e.t <= b - 300 && e.ids.includes(id)).length, phaseWin.start, phaseWin.end, pid)
        const heardBefore = await hunter.page.evaluate((a, id) => window.__snd.log.filter(e => e.t < a && e.ids.includes(id)).length, phaseWin.start, pid)
        const phaseMs = Math.round(phaseWin.end - phaseWin.start)
        check('M4', 'phasing: the prey phases and the hunter hears nothing of them while they phase', phased > 0 && heardInPhase === 0 && heardBefore > 0, `phasing frames ${phased} (~${phaseMs} ms), prey before press stamina ${pre.stamina.toFixed(0)} cooldown ${pre.cooldown.toFixed(1)}, lists with prey during phase ${heardInPhase}, before ${heardBefore}`)

        // 4. Own door, once: the hunter walks to the nearest door and presses E; the server echo must not play a second sound
        const door = await hunter.page.evaluate(() => { const p = window.__bh.player.position; let b = null, bd = Infinity; for (const d of window.__bh.engine.doors) { const k = Math.hypot(d.position.x - p.x, d.position.z - p.z); if (k < bd) { bd = k; b = d } } return b && { x: b.position.x, z: b.position.z } })
        if (door) await M.walkTo(hunter.page, door.x, door.z, 15000).catch(() => {})
        const dBefore = await count(hunter.page, 'door')
        await hunter.page.keyboard.press('KeyE')
        await new Promise(r => setTimeout(r, 2000))
        const dAfter = await count(hunter.page, 'door')
        check('M2', 'own door: the hunter hears its own door press once (server echo skipped)', dAfter - dBefore === 1, `door sounds ${dAfter - dBefore}`)

        // 5. Locker: the prey walks to the nearest locker and presses E
        const lock = await prey.page.evaluate(() => { const p = window.__bh.player.position; let b = null, bd = Infinity; for (const l of window.__bh.engine.lockers) { const k = Math.hypot(l.position.x - p.x, l.position.z - p.z); if (k < bd) { bd = k; b = l } } return b && { x: b.position.x, z: b.position.z, bd } })
        if (lock) await M.walkTo(prey.page, lock.x, lock.z, 20000).catch(() => {})
        const lBefore = await count(prey.page, 'locker')
        await prey.page.keyboard.press('KeyE')
        await new Promise(r => setTimeout(r, 2000))
        const hidden = await prey.page.evaluate(() => !!window.__bh.player.isHiding)
        const lAfter = await count(prey.page, 'locker')
        check('M3', 'locker: the prey hides and hears the locker sound', hidden && lAfter - lBefore >= 1, `hiding ${hidden}, locker sounds ${lAfter - lBefore}`)

        // 6. Nets: the hunter fires for 25 s; the prey is measured at 6x for the last CPU_S seconds
        // the hunter goes back to the prey before firing (nets are heard from the shooter's place near the prey)
        const hp = await here(prey.page)
        await M.walkTo(hunter.page, hp.x, hp.z, 15000).catch(() => {})
        const cdp = await prey.page.target().createCDPSession()
        const t0 = Date.now()
        let throttled = false
        while ((Date.now() - t0) / 1000 < MATCH_S) {
            const elapsed = (Date.now() - t0) / 1000
            if (!throttled && elapsed >= MATCH_S - CPU_S) {
                await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 })
                await prey.page.evaluate(() => { window.__cpuStart = { ms: window.__snd.audioMs, t: performance.now() } })
                throttled = true
            }
            if (elapsed < 25) await M.fire(hunter.page).catch(() => {})
            await new Promise(r => setTimeout(r, 1000))
        }
        const cpu = await prey.page.evaluate(() => {
            const s = window.__cpuStart
            const wall = performance.now() - s.t
            return { audioMs: window.__snd.audioMs - s.ms, wallMs: wall, share: (window.__snd.audioMs - s.ms) / wall }
        })
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })

        for (const [who, p] of [['hunter', hunter], ['prey', prey]]) {
            const S = await p.page.evaluate(() => ({
                calls: window.__snd.calls, playAt: window.__snd.playAt, peerIds: [...window.__snd.peerIds],
                own: window.__snd.own, peerLists: window.__snd.peerLists, maxLive: window.__snd.maxLive,
                samples: window.__snd.samples, frames: window.__snd.frames, errors: window.__snd.errors,
            }))
            console.log(`${who} calls: ${JSON.stringify(S.calls)}`)
            console.log(`${who} playAt: ${JSON.stringify(S.playAt)}`)
            console.log(`${who} updatePeers lists: ${S.peerLists}, ids heard: ${JSON.stringify(S.peerIds)}, own id ${S.own}`)
            console.log(`${who} live nodes max: ${S.maxLive} (${S.samples} samples), frames: ${S.frames}`)
            check(`M6-${who}`, `${who}: live audio nodes never above 24`, S.maxLive <= 24, `max ${S.maxLive}`)
            check(`M7-${who}`, `${who}: no page errors`, S.errors.length === 0 && p.page.__errors.length === 0, [...S.errors, ...p.page.__errors].slice(0, 3).join(' | '))
            check(`M8-${who}`, `${who}: never hears itself through the peer path`, !S.peerIds.includes(S.own), `own ${S.own}`)
            if (who === 'prey') check('M9', 'prey heard the hunter\'s nets (netshot played at a place)', (S.playAt.netshot || 0) >= 1, `netshot ${S.playAt.netshot || 0}`)
        }
        const hid = await hunter.page.evaluate(() => window.__snd.peerIds.size)
        check('M10', 'the hunter heard the prey as a sent player', hid >= 1, `ids ${hid}`)
        console.log(`CPU at 6x slowdown (prey, last ${CPU_S} s): audio calls ${cpu.audioMs.toFixed(1)} ms of ${cpu.wallMs.toFixed(0)} ms wall = ${(cpu.share * 100).toFixed(2)}% of the page's time`)
        check('M11', 'audio share of the page at 6x below 5%', cpu.share < 0.05, `${(cpu.share * 100).toFixed(2)}%`)
    } finally {
        for (const o of opened) { try { await o.browser.close() } catch {} }
        front.close && front.close()
        server.child && server.child.kill()
    }
}

main().then(() => {
    const failed = results.filter(r => !r.ok).length
    console.log(`checks: ${results.length}, failed: ${failed}`)
    process.exit(failed ? 1 : 0)
}).catch(e => { console.log('FAIL run threw:', e && e.message); process.exit(2) })
