// Browser match, 1 hunter and 1 prey, about a minute: decoy, breath in a locker, blackout.
// One browser for both players (one context each). Checks what each side hears:
//   D1  the decoy: the hunter hears the clang where it lands, not at the prey
//   H1  no heartbeat while the prey holds its breath (the hunter gets no pulse during the hold)
//   G1  the gasp when the hold runs out: at the locker, within 12 m of the hunter
//   P1  blackout in the prey's room: the prey hears the lamps die; P2 blackout elsewhere: the hunter hears nothing; P3 the hunter's own room: it dies there
// The blackout is delivered as a local event (net.emitLocal), since a real one needs fear above 0.8.
// Usage: DIST=<built client> node tests/decoyMatch.browser.cjs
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
const CHROME = process.env.CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const ARGS = [
    '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required',
    '--mute-audio', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows',
    '--no-first-run', '--no-default-browser-check', '--ignore-gpu-blocklist', '--enable-gpu-rasterization',
    '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost, EXCLUDE 127.0.0.1',
]

const results = []
const check = (id, text, ok, why = '') => {
    results.push({ id, ok: !!ok })
    console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${text}${why ? ' [' + why + ']' : ''}`)
}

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

// Counts every audio call; logs each playAt with its kind and place, and each pulse with the listener's distance.
const INSTALL = () => {
    const a = window.__bh.audio
    const S = window.__snd = { playAt: {}, playLog: [], pulses: [], errors: [], maxLive: 0 }
    for (const name of ['playAt']) {
        const orig = a[name]
        a[name] = (...args) => {
            const kind = args[0]
            S.playAt[kind] = (S.playAt[kind] || 0) + 1
            S.playLog.push({ kind, x: args[1], z: args[2], t: performance.now() })
            if (kind === 'pulse') {
                const c = window.__bh.engine.camera.position
                S.pulses.push({ t: performance.now(), dist: Math.hypot(args[1] - c.x, args[2] - c.z) })
            }
            return orig.apply(a, args)
        }
    }
    setInterval(() => { S.maxLive = Math.max(S.maxLive, a.nodesLive || 0) }, 50)
    window.addEventListener('error', e => S.errors.push(String(e.message)))
}

const here = (page) => page.evaluate(() => { const p = window.__bh.player.position; return { x: p.x, z: p.z } })
const roomOf = (page) => page.evaluate(() => window.__bh.engine.findRoomContaining(window.__bh.player.position))
const countKind = (page, kind) => page.evaluate((k) => window.__snd.playLog.filter(e => e.kind === k).length, kind)
const lastKind = (page, kind) => page.evaluate((k) => { const l = window.__snd.playLog.filter(e => e.kind === k); return l.length ? { x: l[l.length - 1].x, z: l[l.length - 1].z } : null }, kind)
const nearestLocker = (page) => page.evaluate(() => { const p = window.__bh.player.position; let b = null, bd = Infinity; for (const l of window.__bh.engine.lockers) { const k = Math.hypot(l.position.x - p.x, l.position.z - p.z); if (k < bd) { bd = k; b = l } } return b && { x: b.position.x, z: b.position.z } })
const sleep = (ms) => new Promise(r => setTimeout(r, ms))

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

        // The hunter walks to 6 m from the prey, so the decoy and the gasp reach it
        const P0 = await here(prey.page)
        await M.walkTo(hunter.page, P0.x + 6, P0.z, 10000).catch(() => {})

        // D1: the prey throws a decoy (G); the hunter hears the clang where it lands
        const throwAt = await here(prey.page)
        const cBefore = await countKind(hunter.page, 'clang')
        await prey.page.keyboard.press('KeyG')
        await sleep(2000)
        const cAfter = await countKind(hunter.page, 'clang')
        const land = await lastKind(hunter.page, 'clang')
        const dLand = land ? Math.hypot(land.x - throwAt.x, land.z - throwAt.z) : -1
        check('D1', 'decoy: the hunter hears the clang where it lands, not at the prey', cAfter - cBefore === 1 && dLand >= 1 && dLand <= 10.5,
            `clang sounds ${cAfter - cBefore}, landing ${dLand.toFixed(1)} m from the prey`)

        // H1 and G1: the prey hides in the nearest locker and holds its breath (Space stays down: the hold runs out on its own)
        const lk = await nearestLocker(prey.page)
        if (lk) await M.walkTo(prey.page, lk.x, lk.z, 15000).catch(() => {})
        await prey.page.keyboard.press('KeyE')
        await sleep(1200)
        const hiding = await prey.page.evaluate(() => !!window.__bh.player.isHiding)
        if (lk) await M.walkTo(hunter.page, lk.x, lk.z, 15000).catch(() => {})   // the hunter stands by the locker: within 12 m of the gasp
        const hunterNear = await here(hunter.page)
        const dHunterLocker = lk ? Math.hypot(hunterNear.x - lk.x, hunterNear.z - lk.z) : -1
        const pBefore = await countKind(hunter.page, 'pulse')
        await prey.page.keyboard.down('Space')
        const holdStart = await prey.page.evaluate(() => performance.now())
        await sleep(2000)
        const pDuring = await countKind(hunter.page, 'pulse')
        check('H1', 'no heartbeat while the prey holds its breath', hiding && pDuring - pBefore === 0, `hiding ${hiding}, pulses during hold ${pDuring - pBefore}`)

        // G1: the hold runs out: a gasp at the locker, heard by the hunter within 12 m
        let gasp = null
        for (let i = 0; i < 50 && !gasp; i++) {
            await sleep(200)
            gasp = await lastKind(hunter.page, 'gasp')
            const n = await countKind(hunter.page, 'gasp')
            if (n > 0 && gasp) break
        }
        const gaspN = await countKind(hunter.page, 'gasp')
        const dGasp = gasp && lk ? Math.hypot(gasp.x - lk.x, gasp.z - lk.z) : -1
        check('G1', 'gasp at the locker, heard within 12 m', gaspN >= 1 && dGasp >= 0 && dGasp <= 0.5 && dHunterLocker <= 12,
            `gasp sounds ${gaspN}, gasp ${dGasp.toFixed(2)} m from the locker, hunter ${dHunterLocker.toFixed(1)} m from it`)
        await prey.page.keyboard.up('Space')

        // P1-P3: the blackout, delivered as a local event on each page
        const preyRoom = await roomOf(prey.page)
        const hunterRoom = await roomOf(hunter.page)
        const preyPowerBefore = await countKind(prey.page, 'powerdown')
        const hunterPowerBefore = await countKind(hunter.page, 'powerdown')
        await prey.page.evaluate((room) => window.__bh.net.emitLocal('blackout', { room, darkMs: 6000, fadeOutMs: 500, fadeInMs: 1000 }), preyRoom)
        await hunter.page.evaluate(() => window.__bh.net.emitLocal('blackout', { room: 'elsewhere', darkMs: 6000, fadeOutMs: 500, fadeInMs: 1000 }))
        await sleep(1000)
        const preyPowerAfter = await countKind(prey.page, 'powerdown')
        const hunterPowerAfter = await countKind(hunter.page, 'powerdown')
        check('P1', `blackout in the prey's room: the prey hears the lamps die (${preyRoom})`, preyPowerAfter - preyPowerBefore === 1, `powerdown ${preyPowerAfter - preyPowerBefore}`)
        check('P2', 'blackout in another room: the hunter hears nothing', hunterPowerAfter - hunterPowerBefore === 0, `powerdown ${hunterPowerAfter - hunterPowerBefore}`)
        await hunter.page.evaluate((room) => window.__bh.net.emitLocal('blackout', { room, darkMs: 6000, fadeOutMs: 500, fadeInMs: 1000 }), hunterRoom)
        await sleep(800)
        const hunterOwn = await countKind(hunter.page, 'powerdown')
        check('P3', `blackout in the hunter's own room (${hunterRoom}): the hunter hears the lamps die`, hunterOwn - hunterPowerAfter === 1, `powerdown ${hunterOwn - hunterPowerAfter}`)

        for (const [who, p] of [['hunter', hunter], ['prey', prey]]) {
            const S = await p.page.evaluate(() => ({ live: window.__snd.maxLive, errors: window.__snd.errors }))
            check(`M-${who}`, `${who}: live audio nodes never above 24, no page errors`, S.live <= 24 && S.errors.length === 0 && p.page.__errors.length === 0, `max nodes ${S.live}, errors ${[...S.errors, ...p.page.__errors].slice(0, 2).join(' | ')}`)
        }
        void holdStart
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
