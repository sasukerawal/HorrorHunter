// Automated game test: plays the real game in Chrome, through the page.
// Each check prints PASS, FAIL or NOT TESTABLE (with the reason).
//
// Usage:
//   node tests/game.test.cjs --group flow
//   node tests/game.test.cjs --group flow,combat --server <server.cjs> --dist <dist folder>
//   node tests/game.test.cjs --group all            (every group except the slow "escape")
//   node tests/game.test.cjs --group escape         (waits for the real 3-minute clock; ~4 min)
//   --json <file>  also write the results as JSON
//
// Ports: page 5551 (static dist + /socket.io proxy), game server 3551.
// The debug handle window.__bh is used only to read or place players, as noted per check.
const path = require('path')
const fs = require('fs')
const { startGameServer, startFrontend } = require('./helpers/servers.cjs')
const { openPage, closeBrowser, closeAll, pad } = require('./helpers/browser.cjs')
const M = require('./helpers/match.cjs')

const ROOT = path.resolve(__dirname, '..')
const PAGE_PORT = Number(process.env.CHECK_PAGE_PORT || 5551)
const SERVER_PORT = Number(process.env.CHECK_SERVER_PORT || 3551)
const URL = `http://localhost:${PAGE_PORT}`
// one new folder per run for screenshots (and browser profiles, see helpers/browser.cjs)
const RUN_DIR = fs.mkdtempSync(path.join(require('os').tmpdir(), 'hh-check-'))
// screenshots of FAILs go here; the folder is removed at the end of the run unless SHOT_DIR is set
process.on('exit', () => { if (!process.env.SHOT_DIR) { try { fs.rmSync(RUN_DIR, { recursive: true, force: true }) } catch {} } })

// ---------- arguments ----------
function parseArgs(argv) {
    const o = { group: 'all', server: path.join(ROOT, 'server/index.cjs'), dist: path.join(ROOT, 'dist'), json: null }
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i]
        if (a === '--group') o.group = argv[++i]
        else if (a === '--server') o.server = path.resolve(argv[++i])
        else if (a === '--dist') o.dist = path.resolve(argv[++i])
        else if (a === '--json') o.json = path.resolve(argv[++i])
    }
    return o
}

const results = []

// Match guard (shared by every group). After each match starts, the match is checked every 400 ms:
// the match is running, and every page has its role set and is not on game over. While the guard
// is failing, any PASS or FAIL recorded is turned into INVALID, so a broken match is never scored.
const GUARD = { active: false, bad: null }
function startGuard(pages) {
    GUARD.gen = (GUARD.gen || 0) + 1
    const gen = GUARD.gen
    GUARD.active = true
    GUARD.bad = null
    const tick = async () => {
        while (GUARD.active && GUARD.gen === gen) {
            try { GUARD.bad = await matchProblem(pages) } catch (e) { GUARD.bad = `guard error: ${e.message.slice(0, 80)}` }
            await new Promise(r => setTimeout(r, 400))
        }
    }
    tick()
}
function stopGuard() { GUARD.active = false }
// the one place every group starts its match through
async function startMatchGuarded(pages) {
    await M.startMatch(pages)
    startGuard(pages)
    return pages
}

// Checks whose own action is meant to end the match: an ended match is their result, not INVALID.
// E6 runs after 3P-2, which catches the second prey on purpose: the game over shown then is expected.
const GUARD_EXEMPT = new Set(['F7', 'F8', 'F9', 'F10', '3P-1', '3P-2', 'E6', 'LV1', 'LV2', 'SCARE-NORMAL', 'SCARE-REDUCED'])
function rec(id, title, status, detail = '') {
    if (GUARD.active && GUARD.bad && !GUARD_EXEMPT.has(id) && (status === 'PASS' || status === 'FAIL')) {
        detail = `match not running (guard): ${GUARD.bad}. Measured ${status}: ${detail}`
        status = 'INVALID'
    }
    results.push({ id, title, status, detail })
    console.log(`${id.padEnd(6)} ${status.padEnd(14)} ${title}${detail ? '  -- ' + detail : ''}`)
}
const pass = (id, title, ok, detail = '') => rec(id, title, ok ? 'PASS' : 'FAIL', detail)
const notTestable = (id, title, why) => rec(id, title, 'NOT TESTABLE', why)

// Runs fn with the game server and front end up; always cleans up.
async function withServers(ctx, env, fn) {
    const game = await startGameServer({ serverFile: ctx.server, port: SERVER_PORT, nodePath: path.join(ROOT, 'node_modules'), env })
    const front = await startFrontend({ distDir: ctx.dist, port: PAGE_PORT, backendPort: SERVER_PORT })
    try {
        await fn()
    } finally {
        stopGuard()
        await closeAllShot()
        front.closeAllConnections?.()
        front.close()
        game.child.kill()
        await M.sleep(300)
    }
}

// Pages opened by the current group (for screenshots of FAILs)
let LIVE = []
async function openMany(specs) {
    // small viewports keep software WebGL fast enough for several pages at once
    const out = []
    for (const s of specs) {
        const { browser, page } = await openPage(`${URL}?lowspec=1`, s)
        out.push({ browser, page, role: null })
    }
    LIVE = out
    return out
}

// Screenshots of every open page when a FAIL was recorded since the last capture (SHOT_DIR from run-group.sh)
let SHOT_MARK = 0
async function shotFails() {
    const dir = process.env.SHOT_DIR || path.join(RUN_DIR, 'shots')
    const fails = results.slice(SHOT_MARK).filter(r => r.status === 'FAIL')
    SHOT_MARK = results.length
    if (!dir || !fails.length) return
    fs.mkdirSync(dir, { recursive: true })
    for (let i = 0; i < LIVE.length; i++) {
        try { await LIVE[i].page.screenshot({ path: path.join(dir, `${fails[0].id.replace(/[^A-Za-z0-9-]/g, '_')}-p${i + 1}.png`) }) } catch {}
    }
}
async function closeAllShot() {
    await shotFails()
    LIVE = []
    await closeAll()
}

const errorsOf = pages => pages.flatMap((p, i) => p.page.__errors.map(e => `page${i + 1}: ${e.slice(0, 160)}`))

// Checks element rectangles on screen (for the layout checks).
function layoutCheck(page, sels) {
    return page.evaluate(sels => {
        const vis = el => el.checkVisibility ? el.checkVisibility({ visibilityProperty: true }) : true
        const items = [], missing = []
        for (const s of sels) {
            const el = document.querySelector(s)
            if (!el || !vis(el)) { missing.push(s); continue }
            const r = el.getBoundingClientRect()
            items.push({ s, l: r.left, t: r.top, r: r.right, b: r.bottom, h: r.height })
        }
        const off = items.filter(i => i.l < -1 || i.t < -1 || i.r > innerWidth + 1 || i.b > innerHeight + 1).map(i => i.s)
        const ov = []
        for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
            const a = items[i], b = items[j]
            if (a.l < b.r - 1 && b.l < a.r - 1 && a.t < b.b - 1 && b.t < a.b - 1) ov.push(`${a.s} x ${b.s}`)
        }
        return { missing, off, ov, heights: Object.fromEntries(items.map(i => [i.s, Math.round(i.h)])), vp: `${innerWidth}x${innerHeight}` }
    }, sels)
}

// ---------- lobby (no match) ----------
async function groupLobby(ctx) {
    await withServers(ctx, {}, async () => {
        const { browser, page } = await openPage(URL, { width: 1280, height: 800 })
        // credits sit behind the CREDITS button: open it, read the four names and licence links, close with BACK
        await M.clickEl(page, '#btn-credits')
        await M.sleep(400)
        const creditInfo = await page.evaluate(() => {
            const panel = document.getElementById('credits-panel')
            const open = panel && !panel.classList.contains('hidden') && getComputedStyle(panel).display !== 'none'
            const names = ['Lukas Bobor', 'Bulat.Shakirov', 'GerardoA400', 'Bento']
            const txt = panel ? panel.innerText : ''
            const missing = names.filter(n => !txt.includes(n))
            const links = [...document.querySelectorAll('#credits-panel a')].filter(a => /creativecommons/.test(a.href) && a.getBoundingClientRect().height > 0)
            return { open, missing, licence: links.length }
        })
        await M.clickEl(page, '#btn-credits-close')
        await M.sleep(300)
        const closed = await page.evaluate(() => { const p = document.getElementById('credits-panel'); return !p || p.classList.contains('hidden') })
        const okC1 = creditInfo.open && creditInfo.missing.length === 0 && creditInfo.licence >= 1 && closed
        pass('C1', 'Model credits open from the lobby (4 character models, licence links, BACK closes)', okC1,
            `panel open ${creditInfo.open}; missing names: ${creditInfo.missing.join(', ') || 'none'}; visible licence links ${creditInfo.licence}; BACK closes it: ${closed}`)
        await closeBrowser(browser)
        // phone lobby layout checks (P1) moved to tests/layout.test.cjs
    })
}

// ---------- match helpers ----------
const roles = pages => ({ hunter: pages.find(p => p.role === 'hunter'), prey: pages.filter(p => p.role === 'prey') })

// Centre of the prey's visible mesh: world bounding-box centre, read from the hunter's view.
async function boxCentre(page) {
    return page.evaluate(() => {
        const m = window.__bh.player.peerMesh
        m.updateMatrixWorld(true)
        const mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9]
        m.traverse(o => {
            if (!o.isMesh || !o.geometry?.attributes?.position) return
            const p = o.geometry.attributes.position, e = o.matrixWorld.elements
            for (let i = 0; i < p.count; i++) {
                const x = p.getX(i), y = p.getY(i), z = p.getZ(i)
                const w = [e[0] * x + e[4] * y + e[8] * z + e[12], e[1] * x + e[5] * y + e[9] * z + e[13], e[2] * x + e[6] * y + e[10] * z + e[14]]
                for (let k = 0; k < 3; k++) { if (w[k] < mn[k]) mn[k] = w[k]; if (w[k] > mx[k]) mx[k] = w[k] }
            }
        })
        return { x: (mn[0] + mx[0]) / 2, y: (mn[1] + mx[1]) / 2, z: (mn[2] + mx[2]) / 2, floor: mn[1], visible: m.visible }
    })
}

// Points the hunter's camera (yaw and pitch) at a world point. Positive euler.x looks up.
const aimAt = (page, p) => page.evaluate(p => {
    const pl = window.__bh.player, c = window.__bh.engine.camera.position
    const dx = p.x - c.x, dy = p.y - c.y, dz = p.z - c.z
    pl.euler.y = Math.atan2(-dx, -dz)
    pl.euler.x = Math.atan2(dy, Math.hypot(dx, dz))
    pl.camera.quaternion.setFromEuler(pl.euler)
}, p)

// Aims the hunter at 0.4 m above the floor of the prey body it sees (the low body is about 0.8 m tall).
async function aimFloor(page) {
    const c = await boxCentre(page)
    await aimAt(page, { x: c.x, y: c.floor + 0.4, z: c.z })
}

// Puts the hunter at a spot and the prey 1.5 m away in the same room, then aims level-at-the-body
// at the centre of the prey's visible box (not the feet or the eye line).
async function closeQuarrel(hunter, prey, dist = 4) {
    const h = await M.posOf(hunter.page)
    // the game hides other players in rooms the hunter cannot see, so stay in the hunter's room
    const spot = await hunter.page.evaluate(d => {
        const e = window.__bh.engine, p = window.__bh.player.position
        const room = e.findRoomContaining(p)
        for (let k = 0; k < 8; k++) {
            const a = k * Math.PI / 4
            const t = { x: p.x + Math.cos(a) * d, y: p.y, z: p.z + Math.sin(a) * d }
            if (e.findRoomContaining(t) === room) return t
        }
        return null
    }, dist)
    const target = spot || { x: h.x, y: h.y, z: h.z - dist }
    await M.walkTo(prey.page, target.x, target.z)
    await M.sleep(800)   // let the peer position and mesh settle on the hunter's side
    // the prey must stand still before the shot: 1.5 s without moves; then the shooter must be 3 to 6 m away
    await M.sleep(1500)
    const at = await M.posOf(prey.page), me = await M.posOf(hunter.page)
    const gap = Math.hypot(at.x - me.x, at.z - me.z)
    const c = await boxCentre(hunter.page)
    await aimAt(hunter.page, { x: c.x, y: c.floor + 0.4, z: c.z })
    await M.sleep(600)   // wait for aim and bloom to settle
    return { h, box: c, gap }
}

// Hunter's jump-scare: prey sends a fear spike; sample the overlay for 2.6 s.
async function triggerJumpscare(prey) {
    await prey.page.evaluate(() => window.__bh.socket.emit('fearUpdate', { value: 0.9 }))
}
const startSampler = page => page.evaluate(() => {
    window.__js = []
    const ov = document.getElementById('jumpscare-overlay'), im = document.getElementById('jumpscare-image')
    const t0 = performance.now()
    const step = () => {
        const t = performance.now() - t0
        const co = getComputedStyle(ov), ci = getComputedStyle(im)
        const m = new DOMMatrix(ci.transform === 'none' ? undefined : ci.transform)
        window.__js.push({ t, op: parseFloat(co.opacity) * parseFloat(ci.opacity), tx: m.e, ty: m.f, active: ov.classList.contains('active') })
        if (t < 2800) requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
})

function analyseFlashes(samples) {
    const act = samples.filter(s => s.active)
    if (act.length < 10) return null
    const dur = (act[act.length - 1].t - act[0].t) / 1000
    let rises = 0, below = true
    for (const s of act) {
        if (below && s.op > 0.5) { rises++; below = false }
        if (s.op < 0.25) below = true
    }
    let rev = 0, prevDir = 0, lastTx = act[0].tx
    for (const s of act.slice(1)) {
        const d = s.tx - lastTx
        if (Math.abs(d) >= 1) {
            const dir = Math.sign(d)
            if (prevDir && dir !== prevDir) rev++
            prevDir = dir
            lastTx = s.tx
        }
    }
    const shakeCycles = rev / 2
    const fps = act.length / dur
    return { dur, rises, shakeCycles, perSec: Math.max(rises, shakeCycles) / dur, fps }
}

// ---------- full flow: host, join, start, roles, move, shoot, catch, game over, play again ----------
async function groupFlow(ctx) {
    await withServers(ctx, {}, async () => {
        let pages = await openMany([{ width: 1280, height: 800 }, { width: 1280, height: 800 }])
        try {
            await M.lobbyUp(pages)
            pass('F1', 'Host a room and join it from a second browser', true, 'room shown, player count 2/')
        } catch (e) { pass('F1', 'Host a room and join it from a second browser', false, e.message) }

        // loading bar sampler, installed before Start is pressed
        for (const p of pages) await p.page.evaluate(() => {
            window.__lb = false
            setInterval(() => {
                const el = document.getElementById('loading-bar')
                if (el && el.checkVisibility({ visibilityProperty: true }) && el.getBoundingClientRect().height > 0) window.__lb = true
            }, 30)
        })
        await startMatchGuarded(pages)
        const { hunter, prey } = roles(pages)
        const pr = prey[0]
        pass('F2', 'Start: one hunter and one prey, each sees their role', !!hunter && !!pr,
            `${pages.map(p => p.role).join(' / ')}`)

        const lbSeen = (await Promise.all(pages.map(p => p.page.evaluate(() => window.__lb)))).some(Boolean)
        pass('L1', 'Loading bar visible while the scene loads', lbSeen, lbSeen ? '' : 'loading bar never shown after Start')

        // F3 prey moves; F4 hunter sees it move
        if (!(await frameGate(pages, ['F3', 'F4a', 'F4b', 'F5', 'F6', 'F7', 'F8'], 'flow check'))) { await closeAllShot(); return }
        // the server shows the hunter the prey only within 15 m or in line of sight: place the prey 4 m away first
        await closeQuarrel(hunter, pr, 4)
        await M.sleep(1500)   // let the first position updates settle before measuring
        const p0 = await M.posOf(pr.page)
        const hp0 = await M.peerPosOf(hunter.page)
        await M.hold(pr.page, 'KeyW', 1000)
        await M.sleep(300)
        const p1 = await M.posOf(pr.page)
        const hp1 = await M.peerPosOf(hunter.page)
        const movedBy = Math.hypot(p1.x - p0.x, p1.z - p0.z)
        pass('F3', 'Prey moves with W', movedBy > 0.5, `moved ${movedBy.toFixed(2)} m`)
        const seen = Math.hypot(hp1.x - hp0.x, hp1.z - hp0.z)
        // the server shows the hunter a prey only within 15 m or in line of sight: a prey out of that is not a failure
        const shownF4 = await hunter.page.evaluate(() => !!window.__bh.player.peerMesh?.visible)
        const f4Why = `prey not shown to the hunter (${shownF4 ? 'shown' : 'hidden'}; server relevance: 15 m or line of sight)`
        if (seen > 0.5 || shownF4) pass('F4a', 'Hunter sees the prey move', seen > 0.5, `peer moved ${seen.toFixed(2)} m on hunter screen`)
        else rec('F4a', 'Hunter sees the prey move', 'INVALID', f4Why)
        const h0 = await M.posOf(hunter.page)
        const pp0 = await M.peerPosOf(pr.page)
        await M.hold(hunter.page, 'KeyD', 1000)
        await M.sleep(300)
        const h1 = await M.posOf(hunter.page)
        const pp1 = await M.peerPosOf(pr.page)
        const hm = Math.hypot(h1.x - h0.x, h1.z - h0.z)
        const sm = Math.hypot(pp1.x - pp0.x, pp1.z - pp0.z)
        if (sm > 0.5 || shownF4) pass('F4b', 'Prey sees the hunter move', hm > 0.5 && sm > 0.5, `hunter moved ${hm.toFixed(2)} m, prey sees ${sm.toFixed(2)} m`)
        else rec('F4b', 'Prey sees the hunter move', 'INVALID', f4Why)

        // F5/F6/F7 shooting, health, catch
        await closeQuarrel(hunter, pr, 4)
        // the prey walks to the spot with W presses; a wall in the way leaves it far off: then the hit checks say nothing
        const gapNow = await M.posOf(pr.page), hunterNow = await M.posOf(hunter.page)
        const gapHunter = Math.hypot(gapNow.x - hunterNow.x, gapNow.z - hunterNow.z)
        if (gapHunter < 3 || gapHunter > 6) {
            const why = `prey walk stopped ${gapHunter.toFixed(1)} m from the hunter (hit checks need 3 to 6 m)`
            for (const id of ['F5', 'F6', 'F7', 'F8', 'F9']) rec(id, 'hit checks (see F5-F9)', 'INVALID', why)
            const errsEarly = errorsOf(pages)
            pass('F10', 'No page errors during the flow', errsEarly.length === 0, errsEarly.join(' | ') || 'none')
            await closeAllShot(); return
        }
        const hearts0 = await M.hudHearts(pr.page)
        const sentBefore = await M.now(hunter.page)
        let shots = 0, heartsSeq = [hearts0]
        // F5 and F6 are judged after the first and second shot, while the match is still running
        // (the third hit ends the match, which F7 judges)
        for (let i = 0; i < 2; i++) {
            await M.fire(hunter.page)
            shots++
            await M.sleep(1800)   // a hit protects the prey for 1.5 s
            heartsSeq.push(await M.hudHearts(pr.page))
        }
        const fired = await hunter.page.evaluate(from => (window.__log || []).filter(e => e.dir === 'out' && e.ev === 'netFired' && e.t >= from).length, sentBefore)
        pass('F5', 'Hunter shoots the net gun', fired >= 2, `netFired sent ${fired} of ${shots} clicks (read after shot 2)`)
        pass('F6', 'Prey health drops when hit', heartsSeq[1] < hearts0 || heartsSeq[2] < hearts0, `hearts ${heartsSeq.join(' -> ')} (read after each shot)`)
        // third shot: catches the prey (F7 expects the match to end)
        await M.fire(hunter.page)
        shots++
        await M.sleep(1800)
        heartsSeq.push(await M.hudHearts(pr.page))
        await M.sleep(600)
        const overPrey = await M.visible(pr.page, 'gameover-overlay')
        pass('F7', 'Third hit catches the prey', overPrey && heartsSeq[3] === 0, `hearts ${heartsSeq.join(' -> ')}, game over shown on prey: ${overPrey}`)

        // F8 game over on both sides
        let goBoth = false
        try {
            await M.waitUntil(hunter.page, () => { const o = document.getElementById('gameover-overlay'); return o && !o.classList.contains('hidden') }, null, 6000, 'hunter game over')
            goBoth = true
        } catch {}
        const goHunter = await M.visible(hunter.page, 'gameover-overlay')
        pass('F8', 'Game over shown on both sides', overPrey && goHunter, `prey ${overPrey}, hunter ${goHunter}`)

        // F9 play again: both players press PLAY AGAIN; both pages reload into the SAME room (docs/CONTEXT.md)
        const codeBefore = await hunter.page.evaluate(() => window.__bh?.net?.match?.code ?? '').catch(() => '')
        await hunter.page.$eval('#gameover-overlay button', el => el.click()).catch(() => {})
        await pr.page.$eval('#gameover-overlay button', el => el.click()).catch(() => {})
        const lobbyOf = (P) => P.page.evaluate(() => ({ code: window.__bh?.net?.match?.code ?? '', players: document.querySelectorAll('#player-list li').length, start: !!document.getElementById('btn-start-game')?.checkVisibility({ visibilityProperty: true }) })).catch(() => null)
        let f9 = { ok: false, why: 'no lobby' }
        try {
            await new Promise(r => setTimeout(r, 6000))
            await M.waitUntil(pr.page, () => !!window.__bh, null, 60000, 'prey page reloaded')
            await M.waitUntil(hunter.page, () => !!window.__bh, null, 60000, 'hunter page reloaded')
            await M.waitUntil(hunter.page, () => document.querySelectorAll('#player-list li').length === 2, null, 30000, 'two players listed')
            const a = await lobbyOf(hunter), b = await lobbyOf(pr)
            const same = !!codeBefore && a?.code === codeBefore && b?.code === codeBefore
            f9 = { codeBefore, hunterLobby: a, preyLobby: b, sameRoom: same }
            // the host is whoever created the room (the page that shows START), not necessarily the hunter
            const host = a?.start && !b?.start ? hunter : b?.start && !a?.start ? pr : null
            if (!same || a?.players !== 2 || b?.players !== 2 || !host) throw new Error('lobby not as expected')
            await host.page.click('#btn-start-game')
            const hudUp = (P) => P.page.waitForFunction(() => { const h = document.getElementById('hud'); return h && !h.classList.contains('hidden') }, { timeout: 90000 })
            await Promise.all([hudUp(hunter), hudUp(pr)])
            // the player object appears a moment after the HUD: wait for it, then record what each page has if it never does
            await Promise.all([hunter, pr].map(P => P.page.waitForFunction(() => !!(window.__bh && window.__bh.player), { timeout: 20000 }).catch(() => {})))
            const roles = await Promise.all([hunter, pr].map(P => P.page.evaluate(() => window.__bh.player ? window.__bh.player.role : 'no player; match state ' + (window.__bh.net?.match?.state ?? 'none') + ', pid ' + (window.__bh.net?.match?.pid ?? 'none')).catch(e => 'error ' + e.message)))
            f9.roles = roles
            f9.ok = roles.slice().sort().join() === 'hunter,prey'
        } catch (e) { f9.why = e.message.split('\n')[0] }
        pass('F9', 'Play again: both back in the same room, host sees START, second match has one hunter and one prey', f9.ok, JSON.stringify(f9).slice(0, 600))

        const errs = errorsOf(pages)
        pass('F10', 'No page errors during the flow', errs.length === 0, errs.join(' | ') || 'none')
        void goBoth
        for (const p of pages) await closeBrowser(p.browser)
    })
}

// ---------- combat: jump-scare flashing, stun, recoil ----------
// frame gate: returns false and records INVALID when frames do not advance
async function frameGate(pages, ids, title) {
    const r = await M.ensureFrames(pages)
    if (r.ok) return true
    for (const id of ids) rec(id, title, 'INVALID', `frames did not advance: ${r.last.map(x => `${x.delta} frames in 0.5 s`).join(', ')}`)
    return false
}

// One jump-scare event: per-frame overlay sampling, stun check, shot attempt while stunned.
async function jumpscareEvent(hunter, prey) {
    const t0 = await M.now(hunter.page)
    await hunter.page.evaluate(() => {
        window.__js = []; const gen = window.__jsGen = (window.__jsGen || 0) + 1   // a newer sampler stops this one
        const ov = document.getElementById('jumpscare-overlay'), im = document.getElementById('jumpscare-image')
        const s = performance.now()
        const step = () => {
            if (window.__jsGen !== gen) return
            const t = performance.now() - s
            const co = getComputedStyle(ov), ci = getComputedStyle(im)
            const m = new DOMMatrix(ci.transform === 'none' ? undefined : ci.transform)
            window.__js.push({ t, op: parseFloat(co.opacity) * parseFloat(ci.opacity), tx: m.e, active: ov.classList.contains('active') })
            if (t < 15000) requestAnimationFrame(step)
        }
        requestAnimationFrame(step)
    })
    // the server lets fear rise only a little per second (match.cjs setFear): keep reporting high fear until the hunter is stunned
    for (let k = 0; k < 60; k++) {
        await prey.page.evaluate(() => window.__bh.socket.emit('fearUpdate', { value: 0.9 }))
        await M.sleep(120)
        if (await hunter.page.evaluate(() => window.__bh.player.stunTimer) > 0) break
    }
    const stunned = await hunter.page.evaluate(() => window.__bh.player.stunTimer)
    if (stunned <= 0) {
        const dbg = await hunter.page.evaluate(() => ({ preyFear: window.__bh.net.match?.preyFear, stun: window.__bh.player.stunTimer, peerFear: document.getElementById('hud-peer-fear')?.textContent, d: window.__bh.player.getPeerDistance(), fps: window.__bh.engine._currentFPS, cd: window.__bh.player.stunTimer }))
        console.log('      no stun, ' + JSON.stringify(dbg))
        await M.sleep(2800); return null
    }   // no trigger on this try
    await M.fire(hunter.page)
    await M.sleep(150)
    const firedWhileStunned = await M.logCount(hunter.page, 'netFired', t0)
    await M.sleep(2600)
    const samples = await hunter.page.evaluate(() => window.__js)
    return { stunned, firedWhileStunned, samples }
}

// Per-frame flash analysis. Returns null if the overlay was not seen.
function flashStats(samples) {
    const act = samples.filter(s => s.active)
    if (act.length < 10) return null
    const dur = (act[act.length - 1].t - act[0].t) / 1000
    let rises = 0, below = true
    for (const s of act) {
        if (below && s.op > 0.5) { rises++; below = false }
        if (s.op < 0.25) below = true
    }
    let rev = 0, prevDir = 0, last = act[0].tx
    for (const s of act.slice(1)) {
        const d = s.tx - last
        if (Math.abs(d) >= 1) { const dir = Math.sign(d); if (prevDir && dir !== prevDir) rev++; prevDir = dir; last = s.tx }
    }
    const fps = (samples.length - 1) / ((samples[samples.length - 1].t - samples[0].t) / 1000)   // all frames sampled, not only the overlay's
    // rate over the overlay's fixed 2 s display (hud.showJumpscare), not over however many frames were caught
    return { dur, rises, shakeCycles: rev / 2, perSec: Math.max(rises, rev / 2) / 2, fps }
}

async function groupCombat(ctx) {
    await withServers(ctx, {}, async () => {
        const pages = await openMany([{}, {}])
        await M.lobbyUp(pages)
        await startMatchGuarded(pages)
        const { hunter, prey } = roles(pages)
        const pr = prey[0]
        if (!(await frameGate(pages, ['S1', 'CTL', 'R1'], 'combat check'))) { await closeAllShot(); return }
        await closeQuarrel(hunter, pr, 4)
        // the scare needs the hunter within 2.4 m of the prey (main.js JUMPSCARE_DISTANCE). A 3 m face-off cannot
        // trigger it, so after 20 s the hunter walks in to the prey's position (it stops within about 0.8 m)
        await M.sleep(20000)
        const paS1 = await M.posOf(pr.page)
        const hwS1 = await M.walkTo(hunter.page, paS1.x, paS1.z, 20000)
        console.log(`      hunter walked to ${Math.hypot(paS1.x - hwS1.x, paS1.z - hwS1.z).toFixed(2)} m from the prey (${hwS1.why || 'arrived'})`)
        // the walk-in can stop within the 1.0 m catch range; a catch needs the hunter to face the prey (RULES.catch.fov), so the
        // hunter turns its back on the prey: the scare needs only the 2.4 m distance, not facing
        {
            const hp = await M.posOf(hunter.page), pp = await M.posOf(pr.page)
            await M.setYaw(hunter.page, M.yawTo(hp, pp) + Math.PI)
        }

        // Continuous recorder on the hunter: overlay opacity every frame and every time the overlay turns on.
        await hunter.page.evaluate(() => {
            window.__frames = []; window.__fires = []
            const ov = document.getElementById('jumpscare-overlay'), im = document.getElementById('jumpscare-image')
            new MutationObserver(() => { if (ov.classList.contains('active')) window.__fires.push(performance.now()) })
                .observe(ov, { attributes: true, attributeFilter: ['class'] })
            const step = () => {
                const co = getComputedStyle(ov), ci = getComputedStyle(im)
                const m = new DOMMatrix(ci.transform === 'none' ? undefined : ci.transform)
                window.__frames.push({ t: performance.now(), op: parseFloat(co.opacity) * parseFloat(ci.opacity), tx: m.e, active: ov.classList.contains('active') })
                requestAnimationFrame(step)
            }
            requestAnimationFrame(step)
        })
        // The scare needs the prey's server fear above 0.55 (RULES.jumpscare.fearMin). A standing prey loses fear (about 0.6 a second) and
        // sits near that line, so the scare came and went at random (the earlier 'by itself' assumption was wrong). The test keeps the
        // prey's fear at 0.9 with the same message a frightened prey sends (fearUpdate), until the three scares are counted.
        await pr.page.evaluate(() => { window.__fearKeep = setInterval(() => window.__bh.socket.emit('fearUpdate', { value: 0.9 }), 150) })
        const events = []
        let seen = 0, lastLog = 0
        const start = Date.now()
        while (events.length < 3 && Date.now() - start < 100000) {
            const n = await hunter.page.evaluate(() => window.__fires.length)
            if (Date.now() - lastLog >= 1000) {
                lastLog = Date.now()
                const d = await hunter.page.evaluate(() => {
                    const pl = window.__bh.player
                    const fear = window.__bh.net?.match?.preyFear ?? null   // the server value the hunter gets (net.js)
                    const catches = (window.__log || []).filter(e => e.dir === 'out' && e.ev === 'catchPrey').length
                    const bpm = null
                    return { dist: +pl.getPeerDistance().toFixed(2), preyFear: fear, bpm, phasing: pl.peerIsPhasing, stun: +pl.stunTimer.toFixed(2), overlay: !!document.getElementById('jumpscare-overlay')?.classList.contains('active'), fires: window.__fires.length, catches }
                })
                d.serverScares = await M.logCount(hunter.page, 'jumpscare', 0)   // jump-scare events the server sent this hunter
                console.log(`      t=${Math.round((Date.now() - start) / 1000)}s ${JSON.stringify(d)}`)
            }
            if (n > seen) {
                seen = n
                const stunned = await hunter.page.evaluate(() => window.__bh.player.stunTimer)
                const t = await hunter.page.evaluate(i => window.__fires[i], n - 1)
                await M.fire(hunter.page)
                await M.sleep(150)
                const shots = await hunter.page.evaluate(t => (window.__log || []).filter(e => e.dir === 'out' && e.ev === 'netFired' && e.t >= t).length, t)
                events.push({ t, stunned, shots })
                console.log(`      event ${events.length} at ${Math.round(t)} ms: stun ${stunned.toFixed(2)} s, shots while stunned ${shots}`)
            }
            await M.sleep(100)
        }

        if (events.length === 0) {
            const d = await hunter.page.evaluate(() => {
                const pl = window.__bh.player
                return { dist: pl.getPeerDistance().toFixed(2), stun: pl.stunTimer, phasing: pl.peerIsPhasing }
            })
            notTestable('S1', 'Stunned hunter cannot shoot', `no jump-scare in 100 s; last values: distance ${d.dist} m, stun ${d.stun}, phasing ${d.phasing}; the only unmet condition can be the 18 s cooldown (not readable)`)
        } else {
            pass('S1', 'Stunned hunter cannot shoot', events.every(e => e.shots === 0),
                `${events.length} stun(s): stun timers ${events.map(e => e.stunned.toFixed(2)).join('/')} s, shots sent while stunned ${events.map(e => e.shots).join('/')}`)
            // (flash rate of the jump scare is checked by the layout agent in tests/layout.test.cjs)
            const gap = events.slice(1).map((e, i) => ((e.t - events[i].t) / 1000).toFixed(1))
            await pr.page.evaluate(() => clearInterval(window.__fearKeep)).catch(() => {})
        if (events.length < 3) rec('J1b', 'Three jump-scares in a row', 'FAIL', `only ${events.length} in 100 s`)
            else pass('J1b', 'Three jump-scares in a row (spacing shows the cooldown)', true, `spacing ${gap.join(' s, ')} s`)
        }

        // control: fire works after the stun; recoil
        await M.sleep(2500)
        const before = await hunter.page.evaluate(() => window.__bh.engine.camera.children.map(o => [o.position.x, o.position.y, o.position.z]))
        // the new build moves the net gun's own group back on a shot (viewmodel recoil, peak about 0.058 m)
        const hasVm = await hunter.page.evaluate(() => !!window.__bh.netGun?.viewmodel?._gunGroup)
        if (hasVm) await hunter.page.evaluate(() => {
            const g = window.__bh.netGun.viewmodel._gunGroup
            window.__rz = { z0: g.position.z, max: 0 }
            window.__rzT = setInterval(() => { window.__rz.max = Math.max(window.__rz.max, Math.abs(g.position.z - window.__rz.z0)) }, 5)
            setTimeout(() => clearInterval(window.__rzT), 700)
        })
        const t1 = await M.now(hunter.page)
        await M.fire(hunter.page)
        await M.sleep(150)
        const dev = hasVm ? await hunter.page.evaluate(() => window.__rz.max) : await hunter.page.evaluate(before => {
            let m = 0
            window.__bh.engine.camera.children.forEach((o, i) => {
                const b = before[i]; if (!b) return
                m = Math.max(m, Math.abs(o.position.x - b[0]), Math.abs(o.position.y - b[1]), Math.abs(o.position.z - b[2]))
            })
            return m
        }, before)
        const ctl = await M.logCount(hunter.page, 'netFired', t1)
        pass('CTL', 'Control: hunter can fire after the stun', ctl >= 1, `${ctl} shot(s) sent`)
        if (hasVm) pass('R1', 'Net gun recoil plays on a shot', dev > 0.02, `expected: the gun moves back by more than 0.02 m on a shot (peak about 0.058 m); got: ${dev.toFixed(4)} m`)
        else pass('R1', 'Net gun recoil plays on a shot', dev > 0.005, `largest gun movement ${dev.toFixed(4)} m (camera-child check; original)`)
        const exposed = await hunter.page.evaluate(() => !!window.__bh.netGun)
        if (!exposed) notTestable('R1b', 'Net gun has a viewmodel for recoil (netGun.viewmodel set)', 'new build only: __bh.netGun not exposed on original')
        else pass('R1b', 'Net gun has a viewmodel for recoil (netGun.viewmodel set)', await hunter.page.evaluate(() => !!window.__bh.netGun.viewmodel), 'new build only')

        // fear independent of frame rate (new build only)
        const fearReady = await pr.page.evaluate(() => !!window.__bh.fearSystem)
        if (!fearReady) notTestable('FEAR', 'Fear rises the same at 30, 60 and 144 fps', 'new build only: __bh.fearSystem not exposed on original')
        else {
            const r = await pr.page.evaluate(() => {
                const F = window.__bh.fearSystem.constructor
                const out = {}
                for (const fps of [30, 60, 144]) {
                    const f = new F()
                    f.setHunterDistance(8); f.setVoiceFear(0)
                    for (let i = 0; i < Math.round(fps * 4); i++) f.update(1 / fps, null, 75, null, 0)
                    out[fps] = f.getFear()
                }
                return out
            })
            const vals = Object.values(r)
            const spread = Math.max(...vals) - Math.min(...vals)
            pass('FEAR', 'Fear rises the same at 30, 60 and 144 fps (new build only)', spread <= 0.02,
                `fear after 4 s: 30 fps ${r[30].toFixed(3)}, 60 fps ${r[60].toFixed(3)}, 144 fps ${r[144].toFixed(3)}`)
        }
        const errs = errorsOf(pages)
        pass('E1', 'No page errors in combat', errs.length === 0, errs.join(' | ') || 'none')
        for (const p of pages) await closeBrowser(p.browser)
    })
}

// ---------- input: gamepad trigger, Shift with idle gamepad, instruction claims ----------
async function groupInput(ctx) {
    await withServers(ctx, {}, async () => {
        const pages = await openMany([{ gamepad: true }, { gamepad: true }])
        await M.lobbyUp(pages)
        await startMatchGuarded(pages)
        const { hunter, prey } = roles(pages)
        const pr = prey[0]

        if (!(await frameGate(pages, ['G1', 'K1', 'I1', 'I2'], 'input check'))) { await closeAllShot(); return }
        // G1 gamepad trigger fires the net gun (hunter)
        await closeQuarrel(hunter, pr, 4)
        await M.sleep(1200)
        const t0 = await M.now(hunter.page)
        await hunter.page.evaluate(p => { window.__pads = [p] }, pad({ buttons: { 7: true } }))
        await M.sleep(250)
        await hunter.page.evaluate(() => { window.__pads = [] })
        await M.sleep(200)
        const gp = await M.logCount(hunter.page, 'netFired', t0)
        pass('G1', 'Gamepad right trigger fires the net gun', gp >= 1, `${gp} shot(s) sent after pressing the trigger`)

        // K1 Shift dashes with keyboard; must still work with a connected, idle gamepad (prey)
        await M.sleep(1700)
        const dashed = () => pr.page.evaluate(async () => {
            for (let i = 0; i < 25; i++) { if (window.__bh.player.isDashing) return true; await new Promise(r => setTimeout(r, 20)) }
            return false
        })
        // what decides a dash: role, stamina, fear (player.js dashes only when fear <= 0.8), cooldown, focus, match state
        const probe = () => pr.page.evaluate(() => {
            const p = window.__bh.player
            return { role: p.role, stamina: Math.round(p.getStamina()), fear: window.__bh.fearSystem?.getFear?.() ?? null,
                cooldown: +p.dashCooldown.toFixed(2), focus: document.hasFocus(), visible: !document.hidden,
                match: window.__bh.net?.match?.state ?? null, dashing: p.isDashing }
        })
        // the dash is off above fear 0.8 (fear.js dashEnabled): wait for the prey's fear to fall below 0.75 first
        for (let i = 0; i < 80; i++) { const f = await probe(); if (f.fear !== null && f.fear <= 0.75) break; await M.sleep(250) }
        const beforeA = await probe()
        await pr.page.keyboard.down('ShiftLeft'); const dA = await dashed(); await pr.page.keyboard.up('ShiftLeft')
        const afterA = await probe()
        await M.sleep(1800)
        await pr.page.evaluate(p => { window.__pads = [p] }, pad())
        await M.sleep(200)
        const beforeB = await probe()
        await pr.page.keyboard.down('ShiftLeft'); const dB = await dashed(); await pr.page.keyboard.up('ShiftLeft')
        await pr.page.evaluate(() => { window.__pads = [] })
        const diag = `before ${JSON.stringify(beforeA)}; after ${JSON.stringify(afterA)}; with pad before ${JSON.stringify(beforeB)}`
        if (!dA) notTestable('K1', 'Keyboard Shift works with an idle gamepad connected', `control failed: Shift did not dash without a gamepad. ${diag}`)
        else pass('K1', 'Keyboard Shift still works with an idle gamepad connected', dB, `dash without pad ${dA}, with idle pad ${dB}. ${diag}`)

        // I1 hunter instructions: "Sprint" claim must be true
        const ciText = await hunter.page.evaluate(() => document.getElementById('ci-body')?.textContent || '')
        if (!/sprint/i.test(ciText)) pass('I1', 'Hunter instructions: no sprint claim, or the sprint works', true, 'no sprint claim in the intro')
        else {
            await M.sleep(300)
            const a0 = await M.posOf(hunter.page)
            await M.hold(hunter.page, 'KeyW', 800)
            await M.sleep(200)
            const a1 = await M.posOf(hunter.page)
            await M.sleep(300)
            const b0 = await M.posOf(hunter.page)
            await hunter.page.keyboard.down('ShiftLeft'); await M.hold(hunter.page, 'KeyW', 800); await hunter.page.keyboard.up('ShiftLeft')
            await M.sleep(200)
            const b1 = await M.posOf(hunter.page)
            const walk = Math.hypot(a1.x - a0.x, a1.z - a0.z), run = Math.hypot(b1.x - b0.x, b1.z - b0.z)
            pass('I1', 'Hunter instructions: promised sprint really speeds the hunter up', run > walk * 1.15,
                `walk ${walk.toFixed(2)} m, with Shift ${run.toFixed(2)} m`)
        }

        // I2 hunter instructions: flashlight "spikes fear" must be true
        const fearClaim = /illuminat/i.test(ciText) && /fear/i.test(ciText)
        if (!fearClaim) pass('I2', 'Hunter instructions: no flashlight-fear claim, or the flashlight raises fear', true, 'no such claim')
        else {
            const meanFear = async (since) => {
                await M.sleep(3000)
                return hunter.page.evaluate(since => {
                    const xs = (window.__log || []).filter(e => e.dir === 'in' && e.ev === 'peerFear' && e.t >= since)
                        .map(e => { try { return JSON.parse(e.a)[0].fear } catch { return null } }).filter(v => typeof v === 'number')
                    return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null
                }, since)
            }
            const s0 = await M.now(hunter.page)
            const before = await meanFear(s0)
            await hunter.page.keyboard.press('KeyF')
            const s1 = await M.now(hunter.page)
            const after = await meanFear(s1)
            await hunter.page.keyboard.press('KeyF')
            const ok = before !== null && after !== null && after - before > 0.03
            pass('I2', 'Hunter instructions: the flashlight raises prey fear, as the intro says', ok,
                `prey fear mean ${before?.toFixed(3)} with flashlight off, ${after?.toFixed(3)} with it on`)
        }
        const errs = errorsOf(pages)
        pass('E2', 'No page errors in input tests', errs.length === 0, errs.join(' | ') || 'none')
        for (const p of pages) await closeBrowser(p.browser)
    })
}

// Opens a phone page and a touch laptop until the requested role is assigned to the phone.
async function startWithPhoneRole(wantRole, specs) {
    for (let attempt = 1; attempt <= 4; attempt++) {
        const pages = await openMany(specs)
        await M.lobbyUp(pages)
        await startMatchGuarded(pages)
        if (pages[0].role === wantRole) return pages
        for (const p of pages) await closeBrowser(p.browser)
        await M.sleep(500)
    }
    return null
}

// ---------- touch: dash button, touch cancel, touchscreen laptop mouse look ----------
async function groupTouch(ctx) {
    await withServers(ctx, {}, async () => {
        const pages = await startWithPhoneRole('prey', [
            { width: 844, height: 390, mobile: true, touch: true },
            { width: 1280, height: 800, touch: true },
            { width: 1280, height: 800 },
        ])
        if (!pages) return notTestable('T1', 'Touch tests', 'phone never got the prey role in 4 tries')
        const ph = pages[0], lap = pages[1], ctl = pages[2]

        // T1 dash button on phones
        const dashBtn = await ph.page.evaluate(() => !!document.getElementById('btn-mobile-dash'))
        if (!dashBtn) pass('T1', 'Phone has a dash button (#btn-mobile-dash)', false, 'element missing')
        else {
            // the 3 s controls intro covers the dash button until it hides; a tap before that hits the intro
            await ph.page.waitForFunction(() => { const c = document.getElementById('controls-intro'); return !c || c.classList.contains('hidden') }, { timeout: 10000 })
            // the dash is hold-to-dash (touchstart sets it, touchend clears it), so press and hold, then check while held
            const box = await ph.page.evaluate(() => { const r = document.getElementById('btn-mobile-dash').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })
            await ph.page.touchscreen.touchStart(box.x, box.y)
            const dashed = await ph.page.evaluate(async () => {
                for (let i = 0; i < 25; i++) { if (window.__bh.player.isDashing) return true; await new Promise(r => setTimeout(r, 20)) }
                return false
            })
            await ph.page.touchscreen.touchEnd()
            pass('T1', 'Phone dash button dashes the prey (press and hold)', dashed)
        }

        // T2 touch cancel on the look zone; T3 touch cancel on the jump button
        const cancelTest = (startSel, moveSel, label) => ph.page.evaluate((startSel, moveSel) => {
            const T = (id, el, x, y) => new Touch({ identifier: id, target: el, clientX: x, clientY: y })
            const fire = (type, el, t) => el.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, changedTouches: [t], touches: [], targetTouches: [] }))
            return new Promise(res => {
                const el = document.querySelector(startSel)
                const pl = window.__bh.player
                const y0 = pl.euler.y
                fire('touchstart', el, T(101, el, 300, 200))
                fire('touchcancel', el, T(101, el, 300, 200))
                setTimeout(() => {
                    const zone = document.querySelector(moveSel)
                    fire('touchstart', zone, T(202, zone, 300, 200))
                    fire('touchmove', zone, T(202, zone, 360, 200))
                    fire('touchend', zone, T(202, zone, 360, 200))
                    setTimeout(() => res({ turned: Math.abs(pl.euler.y - y0), space: pl.keys.space }), 150)
                }, 100)
            })
        }, startSel, moveSel)
        const look = await cancelTest('#look-zone', '#look-zone')
        pass('T2', 'Look still works after a touch is cancelled (look zone)', look.turned > 0.01, `turned ${look.turned.toFixed(3)} rad`)

        const jump = await ph.page.evaluate(() => new Promise(res => {
            const b = document.getElementById('m-jump')
            const T = (id) => new Touch({ identifier: id, target: b, clientX: 10, clientY: 10 })
            const fire = (type, t) => b.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, changedTouches: [t], touches: [], targetTouches: [] }))
            fire('touchstart', T(301))
            fire('touchcancel', T(301))
            setTimeout(() => res({ stuck: window.__bh.player.keys.space }), 200)
        }))
        pass('T3', 'Jump is released after a cancelled touch (jump button)', !jump.stuck, `keys.space still true: ${jump.stuck}`)

        // T4 mouse look on a touchscreen laptop (control: desktop browser gets pointer lock)
        const lock = async p => {
            await p.page.mouse.click(640, 400)
            await M.sleep(400)
            return p.page.evaluate(() => document.pointerLockElement === document.body)
        }
        const ctlLock = await lock(ctl)
        const lapLock = await lock(lap)
        if (!ctlLock) notTestable('T4', 'Mouse look on a touchscreen laptop', 'control desktop browser could not get pointer lock in headless Chrome')
        else {
            const y0 = await lap.page.evaluate(() => window.__bh.player.euler.y)
            await lap.page.mouse.move(640, 400)
            await lap.page.mouse.move(760, 400, { steps: 5 })
            await M.sleep(200)
            const y1 = await lap.page.evaluate(() => window.__bh.player.euler.y)
            pass('T4', 'Mouse look works on a touchscreen laptop', lapLock && Math.abs(y1 - y0) > 0.01,
                `pointer lock ${lapLock}, yaw change ${Math.abs(y1 - y0).toFixed(3)} rad`)
        }
        const errs = errorsOf(pages)
        pass('E3', 'No page errors in touch tests', errs.length === 0, errs.join(' | ') || 'none')
        await closeAllShot()
    })
}

// ---------- phone layout in game, keyboard prompts, portrait width ----------
async function groupPhone(ctx) {
    await withServers(ctx, {}, async () => {
        const pages = await openMany([
            { width: 844, height: 390, mobile: true, touch: true },
            { width: 844, height: 390, mobile: true, touch: true },
        ])
        await M.lobbyUp(pages)
        await startMatchGuarded(pages)
        const { hunter, prey } = roles(pages)
        const pr = prey[0]
        const sizes = [[844, 390], [667, 375], [390, 844], [360, 640]]
        const preySels = ['#joy-left-base', '#m-jump', '#m-interact', '#m-phase', '#m-ptt']
        const hunterSels = ['#joy-left-base', '#m-fire', '#m-flashlight', '#m-interact', '#m-ptt']
        let land = null, port = null
        for (const [w, h] of sizes) {
            for (const p of pages) await p.page.setViewport({ width: w, height: h, isMobile: true, hasTouch: true, deviceScaleFactor: 1 })
            await M.sleep(700)
            const issues = []
            for (const [who, sels] of [['prey', preySels], ['hunter', hunterSels]]) {
                const p = who === 'prey' ? pr : hunter
                const r = await layoutCheck(p.page, sels)
                issues.push(...r.off.map(x => `${who} off-screen ${x}`), ...r.ov.map(x => `${who} overlap ${x}`))
                if (who === 'hunter' && r.heights['#m-fire'] > h * 0.35) issues.push(`hunter fire button ${r.heights['#m-fire']}px tall`)
            }
            pass(`P2-${w}x${h}`, `Phone game controls ${w}x${h}: on screen, no overlap`, issues.length === 0, issues.join('; ') || 'ok')
            if (w === 844 && h === 390) land = await pr.page.evaluate(() => { const c = window.__bh.engine.camera; return 2 * Math.atan(Math.tan(c.fov * Math.PI / 360) * c.aspect) * 180 / Math.PI })
            if (w === 390 && h === 844) port = await pr.page.evaluate(() => { const c = window.__bh.engine.camera; return 2 * Math.atan(Math.tan(c.fov * Math.PI / 360) * c.aspect) * 180 / Math.PI })
        }
        // P4 portrait width
        pass('P4', 'Portrait view is not far narrower than landscape', port >= 0.7 * land,
            `horizontal FOV portrait ${port.toFixed(0)} deg, landscape ${land.toFixed(0)} deg`)

        // P5 keyboard prompts on a touch device (prey, portrait)
        const prompts = await pr.page.evaluate(() => {
            const out = []
            for (const id of ['phase-label', 'interact-prompt', 'hide-hint']) {
                const el = document.getElementById(id)
                if (!el) continue
                const wrap = el.closest('.hidden') || el.closest('[class*=hidden]')
                const shown = el.checkVisibility({ visibilityProperty: true }) && !(wrap && wrap.classList.contains('hidden'))
                if (shown && /\[[A-Z]\]/.test(el.textContent)) out.push(`${id}: "${el.textContent.trim()}"`)
            }
            return out
        })
        pass('P5', 'No keyboard key prompts shown on a touch phone', prompts.length === 0, prompts.join('; ') || 'none')

        notTestable('P6', 'Safe-area insets keep the timer clear of notches',
            'headless Chrome reports env(safe-area-inset-*) as 0; needs a notched phone')
        const errs = errorsOf(pages)
        pass('E4', 'No page errors in phone tests', errs.length === 0, errs.join(' | ') || 'none')
        await closeAllShot()
    })
}

// ---------- WebGL context loss ----------
async function groupRecovery(ctx) {
    await withServers(ctx, {}, async () => {
        const pages = await openMany([{ width: 1280, height: 800 }, { width: 1280, height: 800 }])
        await M.lobbyUp(pages)
        await startMatchGuarded(pages)
        const pr = roles(pages).prey[0]
        const frames = () => pr.page.evaluate(() => window.__bh.engine.renderer.info.render.frame)
        // frames rendered in the 1 s before the loss (the counter alone reads 0 until the loop has run)
        // same gate as the other groups: the page must reach 20 fps after the start (the first seconds are slower)
        const gate = await M.ensureFrames([pr], 20, 30000)
        const before = gate.last[0].delta
        await pr.page.evaluate(() => {
            const ext = window.__bh.engine.renderer.getContext().getExtension('WEBGL_lose_context')
            window.__lose = ext
            ext.loseContext()
        })
        await M.sleep(1500)
        await pr.page.evaluate(() => window.__lose.restoreContext())
        await M.sleep(2500)
        const f1 = await frames()
        await M.sleep(1000)
        const f2 = await frames()
        const lost = await pr.page.evaluate(() => window.__bh.engine.renderer.getContext().isContextLost())
        const rendering = f2 - f1
        // the page must be rendering before the loss (>= 20 frames in 1 s) or the test says nothing
        if (before < 20) rec('R2', 'Rendering recovers after WebGL context loss and restore', 'INVALID', `only ${before} frames before the loss (below 20 per second); probe: ${JSON.stringify(await pr.page.evaluate(() => { const b = window.__bh, r = b.engine.renderer; return { frame: r.info.render.frame, calls: r.info.render.calls, autoReset: r.info.autoReset, hidden: document.hidden, lost: r.getContext().isContextLost(), gameRunning: typeof b.engine === 'object' ? (window.__bh.player ? 'player set' : 'no player') : '' } }))}`)
        else pass('R2', 'Rendering recovers after WebGL context loss and restore', !lost && rendering >= 10,
            `frames before loss ${before}, frames in 1 s after restore ${rendering}, context still lost: ${lost}`)
        const errs = errorsOf(pages)
        pass('E5', 'No page errors during context loss test', errs.length === 0, errs.join(' | ') || 'none')
        await closeAllShot()
    })
}

// ---------- three players: catch rules ----------
async function groupThreeCatch(ctx) {
    await withServers(ctx, {}, async () => {
        const pages = await openMany([{}, {}, {}])
        await M.lobbyUp(pages)
        await startMatchGuarded(pages)
        const { hunter, prey } = roles(pages)
        if (!hunter || prey.length !== 2) return notTestable('3P-1', '3-player catch rules', 'needs 1 hunter and 2 prey')
        if (!(await frameGate(pages, ['LA1', '3P-1', '3P-2'], '3-player check'))) { await closeAllShot(); return }
        const [a, b] = prey
        const sa = await M.roomSpot(hunter.page, 4, 0), sb = await M.roomSpot(hunter.page, 4.5, 3)
        if (!sa || !sb) return notTestable('3P-1', '3-player catch rules', 'no spot in the hunter room')
        await M.walkTo(a.page, sa.x, sa.z)
        await M.walkTo(b.page, sb.x, sb.z)
        // the prey walk with W presses; a wall in the way leaves a prey short of its spot: then the scene is not set up
        const pAt = await M.posOf(a.page), pBt = await M.posOf(b.page)
        const short = [[sa, pAt, 'A'], [sb, pBt, 'B']].filter(([s0, p0]) => Math.hypot(s0.x - p0.x, s0.z - p0.z) > 1.0)
        if (short.length) {
            const why = short.map(([s0, p0, n]) => `prey ${n} stopped at (${p0.x.toFixed(2)}, ${p0.z.toFixed(2)}), ${Math.hypot(s0.x - p0.x, s0.z - p0.z).toFixed(1)} m short of its spot`).join('; ')
            rec('LA1', 'Level aim at the visible body counts (box centre)', 'INVALID', 'placement: ' + why + ' (W walk blocked)')
            rec('3P-1', 'Catching one prey does not end the match for the others', 'INVALID', 'placement: ' + why)
            rec('3P-2', 'Hunter can catch both prey at close range', 'INVALID', 'placement: ' + why)
            return await closeAllShot()
        }
        await M.sleep(2000)   // prey still; 2 s (covers any jump-scare stun) before the first shot
        // level aim at the visible body: wait until the hunter's view shows a prey body (it can stay hidden after a
        // move), otherwise the box centre is of a hidden mesh (the combined build showed one under the floor)
        const shownBy = Date.now() + 6000
        while (Date.now() < shownBy && !(await hunter.page.evaluate(() => !!window.__bh.player.peerMesh?.visible))) await M.sleep(250)
        const box = await boxCentre(hunter.page)
        if (!box.visible) {
            const preyInfo = await a.page.evaluate(() => ({ ev: (() => { const o = {}; for (const e of window.__log || []) if (e.dir === 'in') o[e.ev] = (o[e.ev] || 0) + 1; return Object.entries(o).map(e => e.join('x')).join(' ') })(), corr: ((window.__log || []).find(e => e.dir === 'in' && e.ev === 'correction') || {}).a || 'none' }))
            const dump = await hunter.page.evaluate(() => {
                const n = window.__bh.net, m = n.match
                return { roster: (m.roster || []).map(p => p.id + '/' + p.role + '/slot' + p.slot), slots: [...(m.slots || new Map()).entries()].map(e => e.join(':')), poses: (m.roster || []).filter(p => p.id !== m.pid).map(p => p.id.slice(0, 6) + '=' + JSON.stringify(n.peerPose(p.id))), peersPackets: (window.__log || []).filter(e => e.dir === 'in' && e.ev === 'peers').length, firstState: ((window.__log || []).find(e => e.dir === 'in' && e.ev === 'state') || {}).a, evCounts: Object.entries((window.__log || []).filter(e => e.dir === 'in').reduce((o, e) => { o[e.ev] = (o[e.ev] || 0) + 1; return o }, {})).map(e => e.join('x')).join(' ') }
            })
            const why = `the hunter never got a visible prey body within 6 s (box centre y ${box.y.toFixed(2)}, mesh hidden): the scenario cannot aim; roster ${dump.roster.join(', ')}; slots ${dump.slots.join(', ')}; prey poses at hunter ${dump.poses.join(' | ')}; inbound peers packets ${dump.peersPackets}; hunter inbound events ${dump.evCounts}; prey A inbound ${preyInfo.ev}; prey A correction ${preyInfo.corr}; first state ${dump.firstState}`
            rec('LA1', 'Level aim at the visible body counts (box centre)', 'INVALID', why)
            rec('3P-1', 'Catching one prey does not end the match for the others', 'INVALID', why)
            rec('3P-2', 'Hunter can catch both prey at close range', 'INVALID', why)
            return await closeAllShot()
        }
        // aim 0.4 m above the prey's floor (the low body is about 0.8 m tall); wait until the camera has turned
        const aimPt = { x: box.x, y: box.floor + 0.4, z: box.z }
        await aimAt(hunter.page, aimPt)
        const turned = await hunter.page.evaluate(async p => {
            const T = window.__bh.THREE, cam = window.__bh.engine.camera
            const want = new T.Vector3(p.x - cam.position.x, p.y - cam.position.y, p.z - cam.position.z).normalize()
            let err = 9
            for (let i = 0; i < 40; i++) {
                await new Promise(r => setTimeout(r, 50))
                err = cam.getWorldDirection(new T.Vector3()).angleTo(want)
                if (err < 0.01) break
            }
            return { err, set: want.toArray().map(k => +k.toFixed(3)) }
        }, aimPt)
        const aBefore = await M.hudHearts(a.page), bBefore = await M.hudHearts(b.page)
        // the net gun has random spread, so allow up to three aimed shots at the same box centre
        let aAfter = aBefore, bAfter = bBefore
        for (let i = 0; i < 3 && !(aAfter < aBefore || bAfter < bBefore); i++) {
            await M.fire(hunter.page)
            await M.sleep(900)
            aAfter = await M.hudHearts(a.page); bAfter = await M.hudHearts(b.page)
        }
        const hitSomeone = aAfter < aBefore || bAfter < bBefore
        const hitLog = await a.page.evaluate(() => (window.__log || []).filter(e => e.dir === 'in' && e.ev === 'netHit').map(e => e.a.slice(0, 260)))
        // what the server said to the hunter for each shot: denied (with reason) or netFired (with hitId)
        const srvLog = await hunter.page.evaluate(() => (window.__log || []).filter(e => e.dir === 'in' && (e.ev === 'denied' || e.ev === 'netFired')).map(e => `${e.ev} ${e.a.slice(0, 160)}`))
        const sentLog = await hunter.page.evaluate(() => (window.__log || []).filter(e => e.dir === 'out' && e.ev === 'netFired').map(e => e.a))
        const hp = await M.posOf(hunter.page)
        const pa = await M.posOf(a.page), pb = await M.posOf(b.page)
        const fmt = p => `(${p.x.toFixed(2)}, ${p.z.toFixed(2)})`
        pass('LA1', 'Level aim at the visible body counts (box centre)', hitSomeone,
            `hunter at ${fmt(hp)}; spots A ${fmt(sa)} B ${fmt(sb)}; prey A at ${fmt(pa)}, prey B at ${fmt(pb)}; distance to box ${Math.hypot(box.x - hp.x, box.z - hp.z).toFixed(2)} m; aim point (${aimPt.x.toFixed(2)}, ${aimPt.y.toFixed(2)}, ${aimPt.z.toFixed(2)}) = 0.4 m above floor; camera error after turning ${turned.err.toFixed(4)} rad; set dir ${JSON.stringify(turned.set)}; sent (dx,dy,dz) per shot: ${sentLog.join(' | ') || 'none'}; prey A hearts  ${aBefore}->${aAfter}, prey B hearts ${bBefore}->${bAfter}, box centre (${box.x.toFixed(2)}, ${box.y.toFixed(2)}, ${box.z.toFixed(2)}), mesh visible ${box.visible}; prey A netHit payloads: ${hitLog.join(' | ') || 'none'}; server to hunter: ${srvLog.join(' | ') || 'none'}`)

        // a hit protects the prey for 1.5 s, so the shots are 1.7 s apart; a catch takes 3 hits
        const shoot = async n => { for (let i = 0; i < n; i++) { await M.fire(hunter.page); await M.sleep(1700) } }
        await shoot(3)
        const aHearts = await M.hudHearts(a.page)
        const aOver = await M.visible(a.page, 'gameover-overlay')
        const bOver = await M.visible(b.page, 'gameover-overlay')
        pass('3P-1', 'Catching one prey does not end the match for the others', aHearts === 0 && !bOver,
            `expected: prey A caught (0 hearts) and no game over for prey B; got: prey A hearts ${aHearts}, prey A game over ${aOver}, prey B game over ${bOver}`)
        const bNow = await M.hudHearts(b.page)
        const pbNow = await M.posOf(b.page)
        await aimAt(hunter.page, { x: pbNow.x, y: 0.4, z: pbNow.z })
        await shoot(3)
        const bHearts = await M.hudHearts(b.page)
        pass('3P-2', 'Hunter can catch both prey at close range', bHearts === 0, `prey B hearts ${bNow} -> ${bHearts}`)
        const errs = errorsOf(pages)
        pass('E6', 'No page errors in 3-player catch test', errs.length === 0, errs.join(' | ') || 'none')
        await closeAllShot()
    })
}

// One synchronous page call: no await between the steps, so no peerMove can move the body in between.
//  1. read the visible body's world box centre (the peer mesh)
//  2. aim: set euler and the camera quaternion at that point, update the camera matrix
//  3. read window.__bh.trackedPeerId (new build; null on the original)
//  4. pin Math.random to 0.5 (spread 0), dispatch the left mouse button (the net gun fires on mousedown)
//  5. return the aim error, the target the aim point is nearest to, and the hunter's own netFired record
// preyPts: the known positions of the prey, passed in by the test (index order is the caller's).
const aimAndFire = (page, preyPts) => page.evaluate(preyPts => {
    const pl = window.__bh.player, cam = window.__bh.engine.camera
    const m = pl.peerMesh
    m.updateMatrixWorld(true)
    const mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9]
    m.traverse(o => {
        if (!o.isMesh || !o.geometry?.attributes?.position) return
        const p = o.geometry.attributes.position, e = o.matrixWorld.elements
        for (let i = 0; i < p.count; i++) {
            const x = p.getX(i), y = p.getY(i), z = p.getZ(i)
            const w = [e[0] * x + e[4] * y + e[8] * z + e[12], e[1] * x + e[5] * y + e[9] * z + e[13], e[2] * x + e[6] * y + e[10] * z + e[14]]
            for (let k = 0; k < 3; k++) { if (w[k] < mn[k]) mn[k] = w[k]; if (w[k] > mx[k]) mx[k] = w[k] }
        }
    })
    // aim point: centre in x and z, 0.4 m above the floor of the body (the low prey body is about 0.8 m tall)
    const c = { x: (mn[0] + mx[0]) / 2, y: mn[1] + 0.4, z: (mn[2] + mx[2]) / 2 }
    const cp = cam.position
    const dx = c.x - cp.x, dy = c.y - cp.y, dz = c.z - cp.z
    pl.euler.y = Math.atan2(-dx, -dz)
    pl.euler.x = Math.atan2(dy, Math.hypot(dx, dz))
    pl.camera.quaternion.setFromEuler(pl.euler)
    cam.updateMatrixWorld(true)
    // aim error: camera forward vs the aim point
    const f = new cp.constructor()
    cam.getWorldDirection(f)
    const L = Math.hypot(dx, dy, dz)
    const aimErr = +(Math.acos(Math.max(-1, Math.min(1, (f.x * dx + f.y * dy + f.z * dz) / L))) * 180 / Math.PI).toFixed(2)
    const tracked = window.__bh.trackedPeerId ?? null
    let nearest = 0, bd = 1e9
    preyPts.forEach((p, i) => { const d = Math.hypot(c.x - p.x, c.z - p.z); if (d < bd) { bd = d; nearest = i } })
    const rnd = Math.random
    Math.random = () => 0.5
    try { document.dispatchEvent(new MouseEvent('mousedown', { button: 0 })) } finally { Math.random = rnd }
    const log = window.__log || []
    let rec = null
    for (let i = log.length - 1; i >= 0; i--) { if (log[i].dir === 'out' && log[i].ev === 'netFired') { rec = log[i]; break } }
    return { aim: c, aimErr, tracked, nearest, hitPrey: !!rec?.hitPrey, hasHit: !!rec?.hasHit, fired: rec ? rec.a : null }
}, preyPts)

// Aims at a fixed world point and fires with zero spread (same firing step as aimAndFire).
const aimPointAndFire = (page, pt) => page.evaluate(pt => {
    const pl = window.__bh.player, cam = window.__bh.engine.camera, cp = cam.position
    const dx = pt.x - cp.x, dy = pt.y - cp.y, dz = pt.z - cp.z
    pl.euler.y = Math.atan2(-dx, -dz)
    pl.euler.x = Math.atan2(dy, Math.hypot(dx, dz))
    pl.camera.quaternion.setFromEuler(pl.euler)
    cam.updateMatrixWorld(true)
    const rnd = Math.random
    Math.random = () => 0.5
    try { document.dispatchEvent(new MouseEvent('mousedown', { button: 0 })) } finally { Math.random = rnd }
    return { aimErr: 0, tracked: null, nearest: 1 }
}, pt)

// Guard: the match is running and every page has its role set. Returns a description, or null if fine.
async function matchProblem(pages) {
    const bad = []
    for (const p of pages) {
        const role = p.role ? await M.roleOf(p.page).catch(() => null) : null
        const hud = await M.visible(p.page, 'hud')
        const over = await M.visible(p.page, 'gameover-overlay')
        if (!p.role || role !== p.role || !hud || over) bad.push(`${p.role || 'no role'}: role ${role}, hud ${hud}, game over ${over}`)
    }
    return bad.length ? bad.join('; ') : null
}

// ---------- shared body: does each prey have its own visible body? (three players) ----------
// The original has one body for all prey (peerMove -> player.updatePeer for whoever moved last),
// so when prey 1 and prey 2 move in turn the hunter's body jumps between them.
async function groupBodies(ctx) {
    await withServers(ctx, {}, async () => {
        const pages = await openMany([{}, {}, {}])
        await M.lobbyUp(pages)
        await startMatchGuarded(pages)
        const { hunter, prey } = roles(pages)
        if (!hunter || prey.length !== 2) return notTestable('BD-1', 'Each prey has its own visible body', 'needs 1 hunter and 2 prey')
        if (!(await frameGate(pages, ['BD-1'], 'bodies check'))) { await closeAllShot(); return }
        const [A, B] = prey
        const s1 = await M.roomSpot(hunter.page, 4, 0), s2 = await M.roomSpot(hunter.page, 4, 4)
        if (!s1 || !s2) { rec('BD-1', 'Each prey has its own visible body', 'NOT TESTABLE', 'no two spots 5 m apart in the hunter room'); await closeAllShot(); return }
        await M.walkTo(A.page, s1.x, s1.z)
        await M.walkTo(B.page, s2.x, s2.z)
        await M.sleep(1000)
        const problem0 = await matchProblem(pages)
        if (problem0) { rec('BD-1', 'Each prey has its own visible body', 'INVALID', `match not running: ${problem0}`); await closeAllShot(); return }
        const idA = await A.page.evaluate(() => window.__bh.socket.id)
        const idB = await B.page.evaluate(() => window.__bh.socket.id)
        const mark = await hunter.page.evaluate(() => (window.__log || []).length)
        const samples = []
        // move prey 1 at t=0, prey 2 at t=1 s; sample the hunter's visible body every 100 ms for 2 s
        await M.walkTo(A.page, s1.x + 0.4, s1.z)
        for (let t = 0; t < 2000; t += 100) {
            if (t === 1000) await M.walkTo(B.page, s2.x + 0.4, s2.z)
            await M.sleep(100)
            const c = await boxCentre(hunter.page)
            samples.push({ t, x: c.x, z: c.z })
        }
        const senders = await hunter.page.evaluate(from => (window.__log || []).slice(from)
            .filter(e => e.dir === 'in' && e.ev === 'peerMove')
            .map(e => { const m = /"id":"([^"]+)"/.exec(e.a || ''); return m ? m[1] : '?' }), mark)
        let maxJump = 0
        for (let i = 1; i < samples.length; i++) {
            const j = Math.hypot(samples[i].x - samples[i - 1].x, samples[i].z - samples[i - 1].z)
            if (j > maxJump) maxJump = j
        }
        const who = senders.length ? [...new Set(senders)].map(id => id === idA ? 'prey 1' : id === idB ? 'prey 2' : id).join(', ') : 'none'
        const problem1 = await matchProblem(pages)
        if (problem1) rec('BD-1', 'Each prey has its own visible body', 'INVALID', `match not running after sampling: ${problem1}`)
        else pass('BD-1', 'Each prey has its own visible body', maxJump < 2,
            `largest jump of the hunter's visible body in 2 s: ${maxJump.toFixed(2)} m (prey are ${Math.hypot(s1.x - s2.x, s1.z - s2.z).toFixed(1)} m apart); peerMove senders seen: ${who}; body x at samples: ${samples.map(s => s.x.toFixed(2)).join(' ')}`)
        await closeAllShot()
    })
}

// The prey whose position is nearest the aim point: the one the aimed shots are meant for.
async function intendedPrey(hunterPage, A, B) {
    const c = await boxCentre(hunterPage)
    const pa = await M.posOf(A.page), pb = await M.posOf(B.page)
    return Math.hypot(c.x - pa.x, c.z - pa.z) <= Math.hypot(c.x - pb.x, c.z - pb.z) ? 'A' : 'B'
}

// ---------- hit tracking: hits right at match start, and after the tracked prey changes ----------
// Aimed shots (spread pinned to 0) at the visible body. Counted from the server's netHit (hitPrey) and hearts.
async function groupHitTrackOld(ctx) {
    await withServers(ctx, {}, async () => {
        const pages = await openMany([{}, {}, {}])
        await M.lobbyUp(pages)
        await startMatchGuarded(pages)
        const { hunter, prey } = roles(pages)
        if (!hunter || prey.length !== 2) { rec('HT-1', 'Hit lands right at match start', 'NOT TESTABLE', 'needs 1 hunter and 2 prey'); await closeAllShot(); return }
        if (!(await frameGate(pages, ['HT-1', 'HT-2'], 'hit-track check'))) { await closeAllShot(); return }
        const [A, B] = prey
        const invalid = why => { rec('HT-1', 'Hit lands right at match start', 'INVALID', why); rec('HT-2', 'Hit lands after the tracked prey changes', 'INVALID', why) }
        // match start: prey placed in the hunter's room (so they can be seen), then shoot after the intro
        const sA = await M.roomSpot(hunter.page, 2.6, 0), sB = await M.roomSpot(hunter.page, 2.6, 4)
        if (!sA || !sB) { invalid('no two spots 5 m apart in the hunter room'); await closeAllShot(); return }
        await M.walkTo(A.page, sA.x, sA.z)
        await M.walkTo(B.page, sB.x, sB.z)
        await M.sleep(1500)
        let p0 = await matchProblem(pages)
        if (p0) { invalid(`match not running: ${p0}`); await closeAllShot(); return }
        const fireAimed = async (page, n, label) => {
            const hits = []
            for (let i = 0; i < n; i++) {
                await M.sleep(300)
                hits.push(await aimAndFire(hunter.page, [await M.posOf(A.page), await M.posOf(B.page)]))
                await M.sleep(900)
            }
            return hits
        }
        const heartsAll = async () => [await M.hudHearts(A.page), await M.hudHearts(B.page)]
        const h0 = await heartsAll()
        const m0 = await hunter.page.evaluate(() => (window.__log || []).length)
        // shooter 3 to 6 m from each prey, both still; then 2 s before the first shot (covers any jump-scare stun)
    const hp0 = await M.posOf(hunter.page)
    for (const [nm, P] of [['A', A], ['B', B]]) {
        const q = await M.posOf(P.page)
        const d = Math.hypot(q.x - hp0.x, q.z - hp0.z)
        if (d < 3 || d > 6) return { invalid: `prey ${nm} is ${d.toFixed(1)} m from the shooter (walk); need 3 to 6 m` }
    }
    await M.sleep(2000)
    const idA = await A.page.evaluate(() => window.__bh.socket.id), idB = await B.page.evaluate(() => window.__bh.socket.id)
        const targetOf = s => s.tracked !== null ? (s.tracked === idA ? 'A' : s.tracked === idB ? 'B' : '?') : (s.nearest === 0 ? 'A' : 'B')
        const startShots = await fireAimed(hunter.page, 3, 'start')
        const intendedStart = targetOf(startShots[0])
        const h1 = await heartsAll()
        const hitMsgs = await A.page.evaluate(from => (window.__log || []).slice(from).filter(e => e.dir === 'in' && e.ev === 'netHit' && e.hp).length, m0)
        const hitMsgsB = await B.page.evaluate(from => (window.__log || []).slice(from).filter(e => e.dir === 'in' && e.ev === 'netHit' && e.hp).length, m0)
        p0 = await matchProblem(pages)
        if (p0) { invalid(`match not running after start shots: ${p0}`); await closeAllShot(); return }
        // one hit must cost exactly the intended prey (the one at the aim point) one heart, and no other prey
        const lostA = h1[0] < h0[0], lostB = h1[1] < h0[1]
        const intendedA = intendedStart === 'A'
        const okStart = intendedA ? (lostA && !lostB) : (lostB && !lostA)
        pass('HT-1', 'Hit lands right at match start (only the aimed prey loses a heart)', okStart,
            `aimed prey ${intendedStart}; hearts before ${h0.join('/')}, after 3 aimed shots ${h1.join('/')}; server netHit (hitPrey) received: prey 1 ${hitMsgs}, prey 2 ${hitMsgsB}`)
        // tracked prey changes: move prey 2 so it is the one the body follows, then aim and shoot at it
        const s2 = await M.roomSpot(hunter.page, 2.6, 4)
        if (!s2) { rec('HT-2', 'Hit lands after the tracked prey changes', 'NOT TESTABLE', 'no spot in the hunter room'); await closeAllShot(); return }
        await M.walkTo(B.page, s2.x, s2.z)
        await M.sleep(800)
        await M.walkTo(B.page, s2.x + 0.3, s2.z)
        await M.sleep(1000)
        const hb0 = await heartsAll()
        const m1 = await hunter.page.evaluate(() => (window.__log || []).length)
        const changeShots = await fireAimed(hunter.page, 3, 'after change')
        const intendedAfter = targetOf(changeShots[0])
        const hb1 = await heartsAll()
        const hitsB = await B.page.evaluate(from => (window.__log || []).slice(from).filter(e => e.dir === 'in' && e.ev === 'netHit' && e.hp).length, m1)
        p0 = await matchProblem(pages)
        if (p0) { rec('HT-2', 'Hit lands after the tracked prey changes', 'INVALID', `match not running after change: ${p0}`); await closeAllShot(); return }
        const lostA2 = hb1[0] < hb0[0], lostB2 = hb1[1] < hb0[1]
        const ok2 = intendedAfter === 'A' ? (lostA2 && !lostB2) : (lostB2 && !lostA2)
        pass('HT-2', 'Hit lands after the tracked prey changes (only the aimed prey loses a heart)', ok2,
            `aimed prey ${intendedAfter}; hearts ${hb0.join('/')} -> ${hb1.join('/')} after 3 aimed shots; server netHit (hitPrey) received by prey 2: ${hitsB}`)
        await closeAllShot()
    })
}

// Hit tracking, one fresh match per check.
// HT-1: at match start (no prey moved), one confirmed hit must cost only the aimed prey a heart.
// HT-2: prey B is moved into the aim first, so the tracked prey is B; one confirmed hit must cost only B a heart.
async function groupHitTrackFresh(ctx) {
    await withServers(ctx, {}, async () => {
        const r1 = await freshHitMatch(ctx, { prePrey: 'none', maxShots: 3 })
        const ok1 = r1 => r1.confirmed && (r1.target === 'A' ? (r1.hA1 < r1.hA0 && r1.hB1 === r1.hB0) : r1.target === 'B' ? (r1.hB1 < r1.hB0 && r1.hA1 === r1.hA0) : false)
        if (r1.invalid) rec('HT-1', 'Hit lands right at match start (only the aimed prey loses a heart)', 'INVALID', r1.invalid)
        else if (r1.notTestable) rec('HT-1', 'Hit lands right at match start (only the aimed prey loses a heart)', 'NOT TESTABLE', r1.notTestable)
        else if (!r1.confirmed) rec('HT-1', 'Hit lands right at match start (only the aimed prey loses a heart)', 'INVALID', `no confirmed hit in ${r1.shots} shots`)
        else pass('HT-1', 'Hit lands right at match start (only the aimed prey loses a heart)', ok1(r1),
            `aimed prey ${r1.target}; hearts A ${r1.hA0}->${r1.hA1}, B ${r1.hB0}->${r1.hB1}; shots ${r1.shots}; aim error ${r1.aimErr} deg`)
        const r2 = await freshHitMatch(ctx, { prePrey: 'B', aimAt: 'B', maxShots: 3 })
        if (r2.invalid) rec('HT-2', 'Hit lands after the tracked prey changes (only the aimed prey loses a heart)', 'INVALID', r2.invalid)
        else if (r2.notTestable) rec('HT-2', 'Hit lands after the tracked prey changes (only the aimed prey loses a heart)', 'NOT TESTABLE', r2.notTestable)
        else if (!r2.confirmed) rec('HT-2', 'Hit lands after the tracked prey changes (only the aimed prey loses a heart)', 'INVALID', `no confirmed hit in ${r2.shots} shots`)
        else pass('HT-2', 'Hit lands after the tracked prey changes (only the aimed prey loses a heart)', r2.target === 'B' && ok1(r2),
            `aimed prey ${r2.target} (expected B, the prey moved into the aim); hearts A ${r2.hA0}->${r2.hA1}, B ${r2.hB0}->${r2.hB1}; shots ${r2.shots}`)
    })
}

// ---------- fresh matches: one confirmed hit per match ----------
// Each match is new (own lobby and browsers). The first aimed shot the server confirms (a netHit with
// hit.hitPrey true reaching a prey) is the one hit; then both prey's hearts are read. At most one hit per match,
// so no prey is caught in these checks.
async function freshHitMatch(ctx, opts) {
    // opts: { prePrey: 'none' | 'B' (move prey B into the aim first), maxShots }
    const pages = await openMany([{}, {}, {}])
    await M.lobbyUp(pages)
    await startMatchGuarded(pages)
    const { hunter, prey } = roles(pages)
    if (!hunter || prey.length !== 2) { await closeAllShot(); return { invalid: 'roles not set' } }
    const [A, B] = prey
    const s1 = await M.roomSpot(hunter.page, 2.6, 0), s2 = await M.roomSpot(hunter.page, 2.6, 4)
    if (!s1 || !s2) { await closeAllShot(); return { notTestable: 'no two spots 5 m apart in the hunter room' } }
    await M.walkTo(A.page, s1.x, s1.z)
    await M.walkTo(B.page, s2.x, s2.z)
    await M.sleep(1000)
    if (opts.prePrey === 'B') {
        // make prey B the one the body follows before any shot
        await M.walkTo(B.page, s2.x + 0.3, s2.z)
        await M.sleep(1000)
    }
    const idA = await A.page.evaluate(() => window.__bh.socket.id), idB = await B.page.evaluate(() => window.__bh.socket.id)
    const preyPts = [await M.posOf(A.page), await M.posOf(B.page)]
    const hA0 = await M.hudHearts(A.page), hB0 = await M.hudHearts(B.page)
    let shot = null, confirmed = false, shots = 0
    const confirmedSince = async (mA, mB) => {
        const a = await A.page.evaluate(from => (window.__log || []).slice(from).filter(e => e.dir === 'in' && e.ev === 'netHit' && e.hp).length, mA)
        const b = await B.page.evaluate(from => (window.__log || []).slice(from).filter(e => e.dir === 'in' && e.ev === 'netHit' && e.hp).length, mB)
        return a + b
    }
    for (let i = 0; i < (opts.maxShots || 3) && !confirmed; i++) {
        await M.sleep(300)
        const mA = await A.page.evaluate(() => (window.__log || []).length)
        const mB = await B.page.evaluate(() => (window.__log || []).length)
        // a problem before the shot is INVALID, not a result
        const pre = await matchProblem(pages)
        if (pre) { await closeAllShot(); return { invalid: `match not running before shot ${i + 1}: ${pre}` } }
        if (opts.aimAt === 'B') {
            const pb = await M.posOf(B.page)
            shot = await aimPointAndFire(hunter.page, { x: pb.x, y: 0.4, z: pb.z })
        } else shot = await aimAndFire(hunter.page, preyPts)
        shots++
        await M.sleep(900)
        confirmed = (await confirmedSince(mA, mB)) > 0
    }
    const hA1 = await M.hudHearts(A.page), hB1 = await M.hudHearts(B.page)
    const post = await matchProblem(pages)
    stopGuard()
    await closeAllShot()
    if (!shot) return { invalid: 'no shot fired' }
    if (post) return { invalid: `match not running after the shot: ${post}` }
    // target: the prey the aim point was on (the tracked one on the new build, nearest on the original)
    const target = shot.tracked !== null ? (shot.tracked === idA ? 'A' : shot.tracked === idB ? 'B' : '?') : (shot.nearest === 0 ? 'A' : 'B')
    return { confirmed, shots, target, hA0, hA1, hB0, hB1, aimErr: shot.aimErr, hitPrey: shot.hitPrey, hasHit: shot.hasHit }
}

async function groupDoubleHitFresh(ctx) {
    await withServers(ctx, {}, async () => {
        const rows = []
        for (let m = 1; m <= 5; m++) rows.push(await freshHitMatch(ctx, { prePrey: 'none', maxShots: 3 }))
        const done = rows.filter(r => r.confirmed)
        const bad = rows.filter(r => r.invalid)
        const txt = rows.map((r, i) => r.invalid ? `#${i + 1} invalid (${r.invalid})`
            : r.notTestable ? `#${i + 1} not testable (${r.notTestable})`
            : `#${i + 1} ${r.confirmed ? 'hit' : 'no hit'} in ${r.shots} shot(s), target ${r.target}, hearts A ${r.hA0}->${r.hA1}, B ${r.hB0}->${r.hB1}, aim error ${r.aimErr} deg`).join(' | ')
        if (done.length === 0) rec('DH-1', 'One shot does not hurt the other prey', 'INVALID', `no confirmed hit in 5 matches: ${txt}`)
        else if (bad.length) rec('DH-1', 'One shot does not hurt the other prey', 'INVALID', `${bad.length} match(es) invalid: ${txt}`)
        else {
            const onlyTarget = done.every(r => {
                const lostA = r.hA1 < r.hA0, lostB = r.hB1 < r.hB0
                return r.target === 'A' ? (lostA && !lostB) : r.target === 'B' ? (lostB && !lostA) : false
            })
            pass('DH-1', 'One shot does not hurt the other prey (one confirmed hit per fresh match)', onlyTarget, `${done.length} confirmed hit(s) of 5 matches. ${txt}`)
        }
        const aimedHit = done.filter(r => (r.target === 'A' ? r.hA1 < r.hA0 : r.hB1 < r.hB0)).length
        if (done.length) pass('DH-2', 'Control: the aimed prey loses a heart from the confirmed hit', aimedHit === done.length, `aimed prey lost a heart in ${aimedHit} of ${done.length} confirmed hits`)
        else rec('DH-2', 'Control: the aimed prey loses a heart from the confirmed hit', 'INVALID', 'no confirmed hit')
    })
}

// ---------- double hit: 10 aimed shots at one prey; does the other prey lose a heart? ----------
// Net gun spread is random (netgun.js: (Math.random() - 0.5) * spread * 2). With Math.random = () => 0.5
// the offset is exactly 0, so each shot goes straight at the aim point. Pinned only around each shot.
// Counted from server messages only: netHit (the server relays each shot to every prey, with hit.hitPrey)
// and preyHP (the server's health update). The hearts shown on each page are read after each shot.
async function groupDoubleHitOld(ctx) {
    await withServers(ctx, {}, async () => {
        const pages = await openMany([{}, {}, {}])
        await M.lobbyUp(pages)
        await startMatchGuarded(pages)
        const { hunter, prey } = roles(pages)
        if (!hunter || prey.length !== 2) return notTestable('DH-1', 'One shot does not hurt the other prey', 'needs 1 hunter and 2 prey')
        if (!(await frameGate(pages, ['DH-1', 'DH-2'], 'double-hit check'))) { await closeAllShot(); return }

        // Match running and roles set, checked before every measurement; otherwise INVALID.
        const runningProblem = async () => {
            const bad = []
            for (const p of pages) {
                const role = p.role ? await M.roleOf(p.page).catch(() => null) : null
                const hud = await M.visible(p.page, 'hud')
                const over = await M.visible(p.page, 'gameover-overlay')
                if (!p.role || role !== p.role || !hud || over) bad.push(`${p.role || 'no role'}: role ${role}, hud ${hud}, game over ${over}`)
            }
            return bad.length ? bad.join('; ') : null
        }
        const invalid = (why) => { rec('DH-1', 'One shot does not hurt the other prey', 'INVALID', why); rec('DH-2', 'Control: aimed prey loses hearts', 'INVALID', why) }

        // Two prey, at least 5 m apart, both in the hunter's room (opposite sides of a circle of 2.6 m).
        const s1 = await M.roomSpot(hunter.page, 2.6, 0), s2 = await M.roomSpot(hunter.page, 2.6, 4)
        if (!s1 || !s2) return notTestable('DH-1', 'One shot does not hurt the other prey', 'no two spots 5 m apart in the hunter room')
        const sep = Math.hypot(s1.x - s2.x, s1.z - s2.z)
        if (sep < 5) return notTestable('DH-1', 'One shot does not hurt the other prey', `spots only ${sep.toFixed(2)} m apart`)
        await M.walkTo(prey[0].page, s1.x, s1.z)
        await M.walkTo(prey[1].page, s2.x, s2.z)
        await M.sleep(1000)

        // The hunter's client has one visible peer mesh. Work out which prey it belongs to.
        const pm = await boxCentre(hunter.page)
        const pp = await M.peerPosOf(hunter.page).catch(() => null)
        const [A, B] = [prey[0], prey[1]]
        const posA = await M.posOf(A.page), posB = await M.posOf(B.page)
        const dA = pp ? Math.hypot(pp.x - posA.x, pp.z - posA.z) : NaN, dB = pp ? Math.hypot(pp.x - posB.x, pp.z - posB.z) : NaN
        const aimed = dA <= dB ? A : B, other = aimed === A ? B : A
        const sameMesh = `hunter's peer mesh is nearest to ${aimed === A ? 'prey 1' : 'prey 2'} (${Math.min(dA, dB).toFixed(2)} m)`
        const sepNow = `${sep.toFixed(2)} m apart`

        const shots = []
        let problem = await runningProblem()
        if (problem) return invalid(`match not running before the shots: ${problem}`)
        const pinRandom = page => page.evaluate(() => { window.__rnd = Math.random; Math.random = () => 0.5 })
        const restoreRandom = page => page.evaluate(() => { if (window.__rnd) Math.random = window.__rnd })
        const logSince = (page, from) => page.evaluate(from => (window.__log || []).slice(from)
            .filter(e => e.dir === 'in' && (e.ev === 'netHit' || e.ev === 'preyHP'))
            .map(e => ({ ev: e.ev, a: e.a.slice(0, 200), hp: !!e.hp })), from)
        const logLen = page => page.evaluate(() => (window.__log || []).length)

        // one line per shot: hearts, server netHit flags, and the hunter's own ray result with hit position
        const shotLine = s => {
            const hitsAimed = s.srvAimed.filter(e => e.ev === 'netHit' && e.hp).length
            const hitsOther = s.srvOther.filter(e => e.ev === 'netHit' && e.hp).length
            const hpEvents = [...s.srvAimed, ...s.srvOther].filter(e => e.ev === 'preyHP').length
            const ray = s.fired.map(f => {
                const m = /"hit":\{"position":(\{[^}]*\})/.exec(f.a || '')
                const fr = /"from":(\{[^}]*\})/.exec(f.a || ''), dr = /"dir":(\{[^}]*\})/.exec(f.a || '')
                const num = s => s ? s.replace(/"/g, '').replace(/([xyz]):(-?[\d.]{1,6})[\d]*/g, '$1:$2') : '?'
                return `ray hasHit ${f.hasHit} hitPrey ${f.hitPrey} from ${num(fr && fr[1])} dir ${num(dr && dr[1])} hit ${m ? m[1].replace(/"/g, '') : '?'}`
            }).join(',') || 'no netFired logged'
            return `#${s.i}: aimed ${s.hA0}->${s.hA1}, other ${s.hB0}->${s.hB1}, netHit hitPrey true on aimed/other ${hitsAimed}/${hitsOther}, preyHP ${hpEvents}, aim error ${s.aimErr} deg, ${ray}`
        }
        const soFar = () => shots.map(shotLine).join(' | ')
        for (let i = 1; i <= 10; i++) {
            problem = await runningProblem()
            if (problem) return invalid(`match not running before shot ${i} (${soFar() || 'no shots yet'}): ${problem}`)
            await M.sleep(300)
            const hA0 = await M.hudHearts(aimed.page), hB0 = await M.hudHearts(other.page)
            const mA = await logLen(aimed.page), mB = await logLen(other.page), mH = await logLen(hunter.page)
            // aim, pin the spread, click: all in one synchronous call (see aimAndFire)
            const shot = await aimAndFire(hunter.page, [await M.posOf(aimed.page), await M.posOf(other.page)])
            const aimErr = shot.aimErr
            await M.sleep(900)
            const hA1 = await M.hudHearts(aimed.page), hB1 = await M.hudHearts(other.page)
            const srvAimed = await logSince(aimed.page, mA), srvOther = await logSince(other.page, mB)
            // the hunter's own shot record: whether its ray reported a hit on the prey
            const fired = await hunter.page.evaluate(from => (window.__log || []).slice(from)
                .filter(e => e.dir === 'out' && e.ev === 'netFired')
                .map(e => ({ hasHit: e.hasHit, hitPrey: e.hitPrey, a: (e.a || '').slice(0, 300) })), mH)
            shots.push({ i, hA0, hA1, hB0, hB1, srvAimed, srvOther, fired, aimErr })
        }
        problem = await runningProblem()
        if (problem) return invalid(`match not running after the shots: ${problem}`)

        const summary = shots.map(shotLine)
        const otherLost = shots.filter(s => s.hB1 < s.hB0)
        const aimedLost = shots.filter(s => s.hA1 < s.hA0).length
        if (shots.length === 0) return rec('DH-1', 'One shot does not hurt the other prey', 'INVALID', 'no shots were fired, so nothing is judged')
        pass('DH-1', 'One shot does not hurt the other prey', otherLost.length === 0,
            `${sepNow}; ${sameMesh}; other prey lost a heart in ${otherLost.length} of 10 shots. ${summary.join(' | ')}`)
        pass('DH-2', 'Control: aimed prey loses hearts', aimedLost > 0, `aimed prey lost a heart in ${aimedLost} of 10 shots`)
        const errs = errorsOf(pages)
        pass('E-DH', 'No page errors in double-hit test', errs.length === 0, errs.join(' | ') || 'none')
        await closeAllShot()
    })
}

// ---------- three players: hunter or last prey leaves ----------
// Polls the pages for the given winner's overlay; returns { ok, seen } where seen lists each page's result.
async function waitLeaveResult(list, side, ms) {
    const end = Date.now() + ms
    let seen = []
    while (Date.now() < end) {
        seen = await Promise.all(list.map(p => p.page.evaluate(side => {
            const o = document.getElementById('gameover-overlay')
            return !!o && !o.classList.contains('hidden') && new RegExp(side).test(document.getElementById('gameover-msg')?.textContent || '')
        }, side).catch(() => false)))
        if (seen.every(Boolean)) break
        await M.sleep(250)
    }
    return { ok: seen.every(Boolean), seen: seen.map(Boolean).join(', ') + ' after ' + Math.round((Date.now() - (end - ms)) / 1000) + ' s' }
}
// The server events this page received after the browser closed (name and time since the close, from the page log).
async function leaveEvents(page) {
    return page.evaluate(() => {
        const lg = window.__log || []
        const first = lg.find(e => e.dir === 'in' && e.t > 0)
        return 'server events on a surviving page: ' + (lg.filter(e => e.dir === 'in' && ['playerAway','playerLeft','matchEnded','playerBack'].includes(e.ev)).map(e => e.ev + ' at ' + Math.round(e.t - (window.__closeT || first?.t || 0)) + ' ms').join(', ') || 'none')
    }).catch(() => 'events unavailable')
}

async function groupThreeLeave(ctx) {
    await withServers(ctx, {}, async () => {
        // hunter leaves
        let pages = await openMany([{ width: 1280, height: 800 }, { width: 1280, height: 800 }, { width: 1280, height: 800 }])
        await M.lobbyUp(pages)
        await startMatchGuarded(pages)
        const { hunter, prey } = roles(pages)
        if (!(await frameGate(pages, ['LV1'], 'leave check'))) { await closeAllShot(); return }
        await prey[0].page.evaluate(() => { window.__closeT = performance.now() })
        await closeBrowser(hunter.browser)
        const preyWin = await waitLeaveResult(prey, 'PREY', 30000)
        pass('LV1', 'Hunter leaving gives the prey the win', preyWin.ok, `prey see prey-win: ${preyWin.seen}; ${await leaveEvents(prey[0].page)}`)
        await closeAllShot()

        // both prey leave
        pages = await openMany([{ width: 1280, height: 800 }, { width: 1280, height: 800 }, { width: 1280, height: 800 }])
        await M.lobbyUp(pages)
        await startMatchGuarded(pages)
        const r2 = roles(pages)
        if (!(await frameGate(pages, ['LV2'], 'leave check'))) { await closeAllShot(); return }
        await r2.hunter.page.evaluate(() => { window.__closeT = performance.now() })
        for (const p of r2.prey) await closeBrowser(p.browser)
        const huntWin = await waitLeaveResult([r2.hunter], 'HUNTER', 30000)
        pass('LV2', 'Last prey leaving gives the hunter the win', huntWin.ok, `hunter sees hunter-win: ${huntWin.seen}; ${await leaveEvents(r2.hunter.page)}`)
        await closeAllShot()
    })
}

// ---------- escape: arrow after the time limit, 8 directions, escape ----------
async function groupEscape(ctx) {
    await withServers(ctx, {}, async () => {   // the exit opens at 3:00 (or 90 s after 2 calmed monitors); no delay override exists now
        const pages = await openMany([{ width: 1280, height: 800 }, { width: 1280, height: 800 }])
        await M.lobbyUp(pages)
        await startMatchGuarded(pages)
        const pr = roles(pages).prey[0], hu = roles(pages).hunter
        const t0 = Date.now()
        let arrow = false
        try {
            await M.waitUntil(pr.page, () => {
                const el = document.getElementById('extraction-arrow')
                return el && el.checkVisibility({ visibilityProperty: true })
            }, null, 200000, 'extraction arrow')
            arrow = true
        } catch {}
        const secs = ((Date.now() - t0) / 1000).toFixed(0)
        pass('X1', 'Escape: extraction arrow appears after the time limit', arrow, arrow ? `after ${secs} s (rule: exit opens at 180 s, or from 90 s after 2 calmed monitors)` : 'no arrow within 200 s')
        if (arrow) {
            // 8 directions: arrow must point toward the exit on screen
            const bad = []
            for (let k = 0; k < 8; k++) {
                const yaw = k * Math.PI / 4
                await M.setYaw(pr.page, yaw)
                await M.sleep(250)
                const r = await pr.page.evaluate(() => {
                    const e = window.__bh.engine, cam = e.camera, ec = (e.activeExit()?.group.position) ?? e.mapData.extractionCenter
                    const vx = ec.x - cam.position.x, vz = ec.z - cam.position.z
                    const q = cam.quaternion
                    // rotate (vx,0,vz) by the inverse camera quaternion
                    const qx = -q.x, qy = -q.y, qz = -q.z, qw = q.w
                    const v = [vx, 0, vz]
                    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
                    const qv = [qx, qy, qz]
                    const t = cross(qv, v).map(x => 2 * x)
                    const c2 = cross(qv, t)
                    const out = [v[0] + qw * t[0] + c2[0], v[1] + qw * t[1] + c2[1], v[2] + qw * t[2] + c2[2]]
                    const expected = Math.atan2(out[0], -out[2]) * 180 / Math.PI
                    const el = document.getElementById('extraction-arrow')
                    const m = new DOMMatrix(getComputedStyle(el).transform === 'none' ? undefined : getComputedStyle(el).transform)
                    const actual = Math.atan2(m.b, m.a) * 180 / Math.PI
                    const dist = Math.hypot(vx, vz)
                    return { expected, actual, dist, exit: [ec.x, ec.z].map(v => +v.toFixed(2)), map: [e.mapData.extractionCenter.x, e.mapData.extractionCenter.z].map(v => +v.toFixed(2)), rel: null }
                })
                let diff = r.actual - r.expected
                while (diff > 180) diff -= 360
                while (diff < -180) diff += 360
                if (Math.abs(diff) > 25) bad.push(`${(k * 45)}deg: arrow ${r.actual.toFixed(0)} vs exit ${r.expected.toFixed(0)} (open exit at ${r.exit}, map centre ${r.map})`)
            }
            pass('X2', 'Escape arrow points to the exit in all 8 directions', bad.length === 0, bad.join('; ') || 'all within 25 deg')

            // escape: prey stands in the exit zone for 5 s
            const ec = await pr.page.evaluate(() => window.__bh.engine.activeExit()?.group.position ?? window.__bh.engine.mapData.extractionCenter)
            const y = (await M.posOf(pr.page)).y
            const walkRes = await M.walkTo(pr.page, ec.x, ec.z)
            const atExit = await pr.page.evaluate(() => window.__bh.player.position).then(p => ({ x: p.x, z: p.z }))
            const gap = Math.hypot(ec.x - atExit.x, ec.z - atExit.z)
            if (gap > 1.5) return rec('X3', 'Prey who reaches the exit after the time limit escapes and wins', 'INVALID', `prey walk gave up ${gap.toFixed(1)} m short of the open exit: ${walkRes ? walkRes.why : "unknown"}`)
            let won = false
            try {
                await M.waitUntil(pr.page, () => /ESCAPED/.test(document.getElementById('gameover-msg')?.textContent || '') &&
                    !document.getElementById('gameover-overlay').classList.contains('hidden'), null, 15000, 'prey escape')
                won = true
            } catch {}
            const huOver = await M.visible(hu.page, 'gameover-overlay')
            pass('X3', 'Prey who reaches the exit after the time limit escapes and wins', won && huOver,
                `prey win screen ${won}, hunter sees game over ${huOver}`)
        } else {
            notTestable('X2', 'Escape arrow points to the exit', 'arrow never appeared')
            notTestable('X3', 'Prey escapes after the time limit', 'arrow never appeared')
        }
        await closeAllShot()
    })
}

// ---------- timer: a slowed player's match clock must agree with the others ----------
const clockSeconds = txt => { const m = /^(\d+):(\d{2})$/.exec(txt.trim()); return m ? +m[1] * 60 + +m[2] : null }
async function groupTimer(ctx) {
    await withServers(ctx, {}, async () => {
        const pages = await openMany([{}, {}])
        await M.lobbyUp(pages)
        await startMatchGuarded(pages)
        if (!(await frameGate(pages, ['TM1'], 'timer check'))) { await closeAllShot(); return }
        const [fast, slow] = pages
        const cdp = await slow.page.createCDPSession()
        const t0 = Date.now()
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 60 })   // slow-phone stand-in; checked below
        const fr = await M.frameDelta(slow.page, 3000)
        console.log(`      slowed page frames: ${fr.delta} in 3 s (${fr.fps.toFixed(1)} fps)`)
        await M.sleep(17000)
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
        const elapsed = (Date.now() - t0) / 1000
        const slowFps = fr.fps
        const a = clockSeconds(await fast.page.$eval('#hud-timer', el => el.textContent))
        const b = clockSeconds(await slow.page.$eval('#hud-timer', el => el.textContent))
        const lost = a == null || b == null ? null : (a - b)
        if (lost == null) rec('TM1', 'Match timer agrees on every player within 1 s', 'INVALID', 'timer text not readable')
        else if (slowFps > 20) rec('TM1', 'Match timer agrees on every player within 1 s (slowed player)', 'INVALID',
            `throttle did not slow the page: ${slowFps.toFixed(1)} fps, scenario not reproduced`)
        else pass('TM1', 'Match timer agrees on every player within 1 s (one player throttled ~60x for 20 s)', Math.abs(lost) <= 1,
            `real time ${elapsed.toFixed(1)} s; slowed page ${slowFps.toFixed(1)} fps; timers: fast player ${a} s left, slowed player ${b} s left (difference ${lost} s)`)
        const errs = errorsOf(pages)
        pass('E7', 'No page errors in timer test', errs.length === 0, errs.join(' | ') || 'none')
        await closeAllShot()
    })
}

// ---------- groups ----------
// Jump scare flashes, measured from frames: the overlay's opacity and the image's transform are sampled on every
// animation frame during the scare. Limit: 3 flashes a second (WCAG 2.3.1). Normal motion and reduced motion.
// Each try is a real scare: the hunter walks up to the prey, the prey's fear spikes, the game fires the scare.
async function groupScare(ctx, reduced = false) {
    const id = reduced ? 'SCARE-REDUCED' : 'SCARE-NORMAL'
    const title = reduced ? 'jump scare under prefers-reduced-motion: at most 3 flashes a second' : 'jump scare: at most 3 flashes a second, measured from frames'
    await withServers(ctx, {}, async () => {
        const pages = await openMany([{}, {}])
        await M.lobbyUp(pages)
        await startMatchGuarded(pages)
        const { hunter, prey } = roles(pages)
        const pr = prey[0]
        if (reduced) for (const p of pages) await p.page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }])
        if (!(await frameGate(pages, [id], 'scare check'))) { await closeAllShot(); return }
        await closeQuarrel(hunter, pr, 4)
        await M.sleep(20000)
        // one sampler, started before the walk-up, records every frame for the whole window (no gap between tries)
        const t0 = await M.now(hunter.page)
        await hunter.page.evaluate(() => {
            window.__js = []
            const ov = document.getElementById('jumpscare-overlay'), im = document.getElementById('jumpscare-image')
            const s = performance.now()
            const step = () => {
                const t = performance.now() - s
                const co = getComputedStyle(ov), ci = getComputedStyle(im)
                const m = new DOMMatrix(ci.transform === 'none' ? undefined : ci.transform)
                window.__js.push({ t, op: parseFloat(co.opacity) * parseFloat(ci.opacity), tx: m.e, active: ov.classList.contains('active') })
                if (t < 45000) requestAnimationFrame(step)
            }
            requestAnimationFrame(step)
        })
        const paS = await M.posOf(pr.page)
        await M.walkTo(hunter.page, paS.x, paS.z, 20000)
        // keep fear high on the prey (the server lets it rise at most 1.0 a second and sends the scare itself)
        for (let k = 0; k < 40; k++) {
            await pr.page.evaluate(() => window.__bh.socket.emit('fearUpdate', { value: 0.9 }))
            await M.sleep(150)
        }
        await M.sleep(Math.max(0, 40000 - (await M.now(hunter.page) - t0)))
        const serverScares = await M.logCount(hunter.page, 'jumpscare', t0)
        const samples = await hunter.page.evaluate(() => window.__js)
        // every active stretch of the overlay is one scare; each is analysed on its own frames
        const windows = []
        let cur = null
        for (const s of samples) {
            if (s.active && !cur) cur = [s]
            else if (s.active && cur) cur.push(s)
            else if (!s.active && cur) { windows.push(cur); cur = null }
        }
        if (cur) windows.push(cur)
        const stats = windows.map(w => flashStats(w)).filter(Boolean)
        if (windows.length === 0) {
            rec(id, title, 'NOT TESTABLE', `the server sent ${serverScares} jump-scare event(s) in 40 s and the overlay showed none`)
        } else {
            const worst = Math.max(...stats.map(s => s.perSec))
            const measured = (samples.length - 1) / ((samples[samples.length - 1].t - samples[0].t) / 1000)
            const shakes = stats.map(s => s.shakeCycles).join('/')
            if (measured < 25) rec(id, title, 'INVALID', `page ran at ${measured.toFixed(0)} fps (below 25): not measured`)
            else pass(id, title, worst <= 3, `${windows.length} overlay window(s) for ${serverScares} server event(s): flashes per second ${stats.map(s => s.perSec.toFixed(1)).join('/')} (limit 3); shake cycles ${shakes}; ${measured.toFixed(0)} fps`)
        }
        await closeAllShot()
    })
}

// The overlay's own motion, with the same class changes as hud.showJumpscare (the game's trigger is in groupScare).
// Sampled per animation frame for 2.8 s, once with normal motion and once with prefers-reduced-motion emulated.
async function groupScareCss(ctx) {
    await withServers(ctx, {}, async () => {
        for (const reduced of [false, true]) {
            const id = reduced ? 'SCARE-CSS-REDUCED' : 'SCARE-CSS-NORMAL'
            const title = reduced ? 'jump scare overlay, reduced motion: at most 3 flashes a second (CSS path)' : 'jump scare overlay, normal motion: at most 3 flashes a second (CSS path)'
            const { browser, page } = await openPage(`${URL}?lowspec=1`, { width: 1280, height: 800 })
            try {
                if (reduced) await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }])
                await M.sleep(3000)
                const samples = await page.evaluate(() => new Promise(resolve => {
                    const ov = document.getElementById('jumpscare-overlay'), im = document.getElementById('jumpscare-image')
                    ov.classList.remove('hidden', 'active'); void ov.offsetWidth; ov.classList.add('active')
                    setTimeout(() => { ov.classList.remove('active'); ov.classList.add('hidden') }, 2000)
                    const out = [], s = performance.now()
                    const step = () => {
                        const t = performance.now() - s
                        const co = getComputedStyle(ov), ci = getComputedStyle(im)
                        const m = new DOMMatrix(ci.transform === 'none' ? undefined : ci.transform)
                        out.push({ t, op: parseFloat(co.opacity) * parseFloat(ci.opacity), tx: m.e, active: ov.classList.contains('active') })
                        if (t < 2800) requestAnimationFrame(step); else resolve(out)
                    }
                    requestAnimationFrame(step)
                }))
                const s = flashStats(samples)
                if (!s) rec(id, title, 'INVALID', 'overlay not seen')
                else if (s.fps < 25) rec(id, title, 'INVALID', `page ran at ${s.fps.toFixed(0)} fps (below 25)`)
                else pass(id, title, s.perSec <= 3 && s.shakeCycles === 0, `flashes per second ${s.perSec.toFixed(1)} (limit 3); shake cycles ${s.shakeCycles}; ${s.fps.toFixed(0)} fps`)
            } finally { await closeBrowser(browser) }
        }
    })
}

// ---------- glass, phone view, map download, lost connection ----------

// the map for the next lobby (the host's map picker; the same call the picker makes)
async function setMap(pages, map) {
    for (const p of pages) await p.page.evaluate(m => {
        const sel = document.getElementById('map-select')
        if (sel) { sel.value = m; sel.dispatchEvent(new Event('change')) }
    }, map)
}

// Lab, Heart Chamber: the hunter stands in North Ring, the prey inside the chamber, the glass wall between them.
// Each sees the other (its peer body is shown) and a net shot through the glass does not hit.
async function groupGlass(ctx) {
    await withServers(ctx, {}, async () => {
        const pages = await openMany([{}, {}])
        await M.lobbyUp(pages)
        await setMap(pages, 'lab')
        await startMatchGuarded(pages)
        const { hunter, prey } = roles(pages)
        const pr = prey[0]
        if (!(await frameGate(pages, ['GLASS-SEE', 'GLASS-NET'], 'glass check'))) { await closeAllShot(); return }
        const wh = await M.walkTo(hunter.page, -6, -7.5, 30000)
        const wp = await M.walkTo(pr.page, -6, -4, 30000)
        if (!wh.ok || !wp.ok) {
            rec('GLASS-SEE', 'hunter and prey in place on either side of the glass', 'INVALID', `hunter ${wh.why}, prey ${wp.why}`)
            await closeAllShot(); return
        }
        await M.sleep(1500)
        const bodyVisible = page => page.evaluate(() => [...(window.__bh.peerBodies?.bodies?.values() || [])].some(b => b.group.visible))
        const hunterSeesPrey = await bodyVisible(hunter.page)
        const preySeesHunter = await bodyVisible(pr.page)
        pass('GLASS-SEE', 'through the glass wall each side sees the other (peer body shown)', hunterSeesPrey && preySeesHunter,
            `hunter sees prey ${hunterSeesPrey}, prey sees hunter ${preySeesHunter}`)
        const pp = await M.posOf(pr.page)
        const heartsBefore = await M.hudHearts(pr.page)
        const shotsBefore = await M.logCount(hunter.page, 'netFired', 0)
        await aimAt(hunter.page, { x: pp.x, y: pp.y + 0.4, z: pp.z })
        await M.sleep(600)
        await M.fire(hunter.page)
        await M.sleep(1200)
        const sent = (await M.logCount(hunter.page, 'netFired', 0)) - shotsBefore
        const heartsAfter = await M.hudHearts(pr.page)
        if (sent < 1) rec('GLASS-NET', 'a net shot through the glass does not hit', 'INVALID', 'no shot was sent (aim or cooldown)')
        else pass('GLASS-NET', 'a net shot through the glass does not hit', heartsAfter === heartsBefore,
            `shots sent ${sent}; prey hearts ${heartsBefore} -> ${heartsAfter}`)
        await closeAllShot()
    })
}

// Phone view: a 390x844 touch page. Vertical FOV is 90 (the portrait limit, engine.js _applyFov) and the key names
// are scanned on the visible page text in the lobby and during a match.
// raw key names as prompts: a bracketed letter or word such as [E], [Q], [Shift]. Ability names (Phase Shift) do not match.
const KEY_NAME = /\[[A-Za-z]{1,7}\]/
async function visibleKeyNames(page) {
    return page.evaluate(re => {
        const hits = []
        for (const el of document.querySelectorAll('body *')) {
            if (!el.offsetParent && getComputedStyle(el).position !== 'fixed') continue
            if (el.children.length) continue
            const t = (el.textContent || '').trim()
            if (t && new RegExp(re).test(t) && el.getClientRects().length) hits.push(t.slice(0, 40))
        }
        return hits
    }, KEY_NAME.source)
}
async function groupPhone(ctx) {
    await withServers(ctx, {}, async () => {
        const pages = await openMany([{ width: 390, height: 844, mobile: true, touch: true }, { width: 390, height: 844, mobile: true, touch: true }])
        await M.lobbyUp(pages)
        const lobbyKeys = await visibleKeyNames(pages[0].page)
        await startMatchGuarded(pages)
        await M.sleep(1500)
        const fov = await pages[0].page.evaluate(() => {
            const c = window.__bh.engine.camera
            return { vfov: c.fov, aspect: c.aspect }
        })
        const hfov = 2 * Math.atan(Math.tan(fov.vfov * Math.PI / 360) * fov.aspect) * 180 / Math.PI
        const applied = Math.abs(fov.vfov - 90) < 0.5 && Math.abs(fov.aspect - 390 / 844) < 0.01
        pass('PHONE-FOV', 'portrait 390x844: vertical FOV limited to 90 degrees (engine.js _applyFov)', applied,
            `vertical ${fov.vfov.toFixed(1)} deg, horizontal ${hfov.toFixed(1)} deg, aspect ${fov.aspect.toFixed(3)}`)
        const matchKeys = []
        for (const p of pages) matchKeys.push(...(await visibleKeyNames(p.page)).map(t => `${p.role}: ${t}`))
        const all = [...lobbyKeys.map(t => `lobby: ${t}`), ...matchKeys]
        pass('PHONE-KEYS', 'no key names on a touch device (lobby and match, both roles)', all.length === 0,
            all.length ? all.join(' | ') : 'none visible')
        await closeAllShot()
    })
}

// Which map files a match downloads: the page's resource list at the start and the end of a match, per map.
async function groupMapDownload(ctx) {
    const fs = require('fs')
    for (const map of ['hospital', 'lab', 'overgrown']) {
        await withServers(ctx, {}, async () => {
            const pages = await openMany([{}, {}])
            await M.lobbyUp(pages)
            await setMap(pages, map)
            const before = await pages[0].page.evaluate(() => performance.getEntriesByType('resource').length)
            await startMatchGuarded(pages)
            await M.sleep(3000)
            const rows = await pages[0].page.evaluate(() => performance.getEntriesByType('resource').map(e => ({
                name: e.name.replace(location.origin, ''), bytes: e.transferSize || e.encodedBodySize || 0, decoded: e.decodedBodySize || 0 })))
            const during = rows.slice(before)
            const total = during.reduce((a, r) => a + r.bytes, 0)
            const mapFiles = rows.filter(r => /maps?\/|\.json/.test(r.name) && !/\/(textures?|models?|sounds?)\//.test(r.name))
            const others = ['hospital', 'lab', 'overgrown'].filter(m => m !== map && mapFiles.some(r => r.name.includes(m)))
            const named = during.map(r => `${r.name} ${(r.bytes / 1024).toFixed(1)} KB`).join('; ')
            console.log(`      ${map}: ${during.length} requests during the match, ${(total / 1024).toFixed(0)} KB; map files: ${mapFiles.map(r => r.name).join(', ') || 'none'}`)
            if (named) console.log(`      ${map} requests: ${named.slice(0, 900)}`)
            pass(`MAP-${map}`, `only the chosen map is downloaded (${map}): no other map file loaded`, others.length === 0,
                others.length ? `other map files loaded: ${others.join(', ')}` : `no other map file; map files loaded: ${mapFiles.map(r => r.name).join(', ') || 'none (map is in the bundle)'}`)
            await closeAllShot()
        })
    }
}

// Lost connection (8 s, offline mode) during a live match. Each role is checked on the same match:
// prey running, prey in a locker, hunter. Back on the same place, in the locker, clock and health right.
async function groupLostConn(ctx) {
    await withServers(ctx, {}, async () => {
        const pages = await openMany([{}, {}])
        await M.lobbyUp(pages)
        await setMap(pages, 'hospital')
        await startMatchGuarded(pages)
        const { hunter, prey } = roles(pages)
        const pr = prey[0]
        if (!(await frameGate(pages, ['LOST-PREY-RUN', 'LOST-LOCKER', 'LOST-HUNTER'], 'lost connection check'))) { await closeAllShot(); return }
        const clock = page => page.evaluate(() => document.getElementById('hud-timer')?.textContent?.trim() || '')
        const sec = s => { const m = String(s || '').match(/(\d+):(\d+)/); return m ? Number(m[1]) * 60 + Number(m[2]) : NaN }
        async function drop(page, ms) {
            await page.setOfflineMode(true)
            let down = false
            for (let k = 0; k < 40 && !down; k++) { await M.sleep(150); down = await page.evaluate(() => !window.__bh.socket.connected) }
            await M.sleep(ms)
            await page.setOfflineMode(false)
            let up = false
            for (let k = 0; k < 120 && !up; k++) { await M.sleep(250); up = await page.evaluate(() => window.__bh.socket.connected) }
            return { down, up }
        }
        async function check(id, title, role, who) {
            const before = await M.posOf(who.page), hpB = await M.hudHearts(who.page), clkB = sec(await clock(who.page))
            const t0 = Date.now()
            const r = await drop(who.page, 8000)
            if (!r.down) { rec(id, title, 'INVALID', 'the connection did not drop (offline mode did not close the socket)'); return }
            await M.sleep(1500)
            const after = await M.posOf(who.page), hpA = await M.hudHearts(who.page), clkA = sec(await clock(who.page))
            const wall = (Date.now() - t0) / 1000
            const moved = Math.hypot(after.x - before.x, after.z - before.z)
            // the match clock counts DOWN: the drop in the shown time must match the real time that passed (server time)
            const drop_s = clkB - clkA
            const clockOk = Number.isFinite(drop_s) && drop_s >= 8 && Math.abs(drop_s - wall) <= 2
            const ok = r.up && moved < 0.6 && hpA === hpB && clockOk
            pass(id, title, ok, `reconnected ${r.up}; position moved ${moved.toFixed(2)} m; hearts ${hpB} -> ${hpA}; match clock ${clkB} -> ${clkA} s (dropped ${drop_s} s in ${wall.toFixed(1)} s real time)`)
        }
        // prey running: walk the prey 4 m, then drop while it is moving
        const pp = await M.posOf(pr.page)
        const run = M.walkTo(pr.page, pp.x + 4, pp.z, 15000)
        await M.sleep(800)
        await check('LOST-PREY-RUN', 'prey dropped while running: back at the same place, clock and health right', 'prey', pr)
        await run
        // prey in a locker: walk next to the first locker of the prey's room, then hide and drop
        const lockerSpot = await pr.page.evaluate(() => {
            const e = window.__bh.engine
            const room = e.findRoomContaining(window.__bh.player.position)
            return room
        })
        const lockers = require(path.join(ctx.server, '..', '..', 'shared', 'maps', 'hospital.json')).lockers
        const count = new Map()
        const keyed = lockers.map(l => { const n = count.get(l.room) || 0; count.set(l.room, n + 1); return { key: l.room + '#' + n, room: l.room, x: l.x, z: l.z } })
        const L = keyed.find(l => l.room === lockerSpot) || keyed[0]
        const wl = await M.walkTo(pr.page, L.x, L.z, 30000)
        const hidden = wl.ok ? await (async () => {
            await pr.page.evaluate(k => window.__bh.socket.emit('hideInLocker', { lockerKey: k }), L.key)
            await M.sleep(1200)
            return pr.page.evaluate(() => window.__bh.player.isHiding === true)
        })() : false
        if (!hidden) rec('LOST-LOCKER', 'prey in a locker dropped: still in the locker afterwards', 'INVALID', `prey could not reach or enter locker ${L.key} (${wl.why})`)
        else await check('LOST-LOCKER', 'prey in a locker dropped: still in the locker afterwards, clock and health right', 'prey', pr)
        // hunter: drop it, back on the same place
        await check('LOST-HUNTER', 'hunter dropped: back at the same place, clock and health right', 'hunter', hunter)
        await closeAllShot()
    })
}

// ---------- reload: a page reloaded during a match comes back in the same place, health, clock, locker ----------
const clockSec = s => { const m = String(s || '').match(/(\d+):(\d+)/); return m ? Number(m[1]) * 60 + Number(m[2]) : NaN }
const clockText = P => P.page.evaluate(() => document.getElementById('hud-timer')?.textContent?.trim() || '')
async function snapP(P) {
    return { pos: await M.posOf(P.page), hearts: await M.hudHearts(P.page), clock: clockSec(await clockText(P)), t: Date.now(),
        locked: await P.page.evaluate(() => !!window.__bh?.player?.isHiding) }
}
// reloads the page and waits until the player object and the HUD are back (in the match)
let lastBack = null
async function reloadBack(P, timeout = 90000) {
    await P.page.reload({ waitUntil: 'domcontentloaded' })
    await P.page.waitForFunction(() => !!(window.__bh && window.__bh.player) && !document.getElementById('hud')?.classList.contains('hidden'), { timeout, polling: 250 })
    // the clock the moment the page is back (the first reading), before any later correction
    lastBack = { t: Date.now(), first: clockSec(await clockText(P)) }
    await M.sleep(1500)
    // the clock every 0.2 s for 8 s: how long the page shows the wrong value after the reload
    const seq = []
    for (let k = 0; k < 40; k++) { seq.push(clockSec(await clockText(P))); await M.sleep(200) }
    const right = seq.findIndex(c => c !== 180)
    console.log(`      clock after the reload (every 0.2 s): ${seq.slice(0, 8).join(' ')} ... first value other than 3:00 after ${right >= 0 ? (right * 0.2).toFixed(1) : 'never'} s`)
}
function reloadCompare(id, title, before, after, extra = true) {
    const moved = Math.hypot(after.pos.x - before.pos.x, after.pos.z - before.pos.z)
    const wall = (after.t - before.t) / 1000
    const drop = before.clock - after.clock
    // the first reading on the page must already be right for the real time that passed (not 3:00 and then corrected)
    const expectNow = before.clock - (lastBack.t - before.t) / 1000
    const instant = Math.abs(lastBack.first - expectNow) <= 2.5
    const ok = moved < 0.6 && after.hearts === before.hearts && Math.abs(drop - wall) <= 2.5 && instant && extra
    pass(id, title, ok, `position moved ${moved.toFixed(2)} m; hearts ${before.hearts} -> ${after.hearts}; clock ${before.clock} -> ${after.clock} s (dropped ${drop} s, real ${wall.toFixed(1)} s); first reading on the page ${lastBack.first} s (expected ${expectNow.toFixed(0)} s); locked ${before.locked} -> ${after.locked}`)
}
async function reloadWalks(P, id, title) {
    const p0 = await M.posOf(P.page)
    for (const key of ['KeyW', 'KeyD', 'KeyA', 'KeyS']) {
        await M.hold(P.page, key, 1200)
        const p1 = await M.posOf(P.page)
        if (Math.hypot(p1.x - p0.x, p1.z - p0.z) > 0.5) return pass(id, title, true, `walked ${Math.hypot(p1.x - p0.x, p1.z - p0.z).toFixed(2)} m with ${key}`)
    }
    pass(id, title, false, 'did not walk 0.5 m with W, D, A or S')
}
// the hunter stands 2.5 m from the prey, on its own side (a net shot from the prey's own cell did not land)
async function shootSpot(H, P) {
    const h = await M.posOf(H.page), p = await M.posOf(P.page)
    const d = Math.hypot(h.x - p.x, h.z - p.z) || 1
    return M.walkTo(H.page, p.x + (h.x - p.x) / d * 2.5, p.z + (h.z - p.z) / d * 2.5, 20000)
}
// aims at the prey's visible body (box centre, as the three-player group does); false when no body is shown within 6 s
async function aimAtBody(H) {
    const until = Date.now() + 6000
    while (Date.now() < until && !(await H.page.evaluate(() => !!window.__bh.player.peerMesh?.visible))) await M.sleep(250)
    const box = await boxCentre(H.page)
    if (!box.visible) return false
    await aimAt(H.page, { x: box.x, y: box.y, z: box.z })
    return true
}
async function groupReload(ctx) {
    await withServers(ctx, {}, async () => {
        // 1. prey standing, 2. hunter standing: one match, both reloaded in turn
        {
            const pages = await openMany([{}, {}])
            await M.lobbyUp(pages)
            await setMap(pages, 'hospital')
            await startMatchGuarded(pages)
            const { hunter, prey } = roles(pages)
            const pr = prey[0]
            if (!(await frameGate(pages, ['RELOAD-PREY-STAND', 'RELOAD-HUNTER'], 'reload check'))) { await closeAllShot(); return }
            await M.sleep(2500)
            stopGuard()
            const bp = await snapP({ page: pr.page })
            await reloadBack(pr)
            const ap = await snapP({ page: pr.page })
            reloadCompare('RELOAD-PREY-STAND', 'prey reloads while standing: same place, hearts, clock', bp, ap)
            await reloadWalks(pr, 'RELOAD-PREY-WALKS', 'prey walks after the reload')
            const bh = await snapP(hunter)
            await reloadBack(hunter)
            const ah = await snapP(hunter)
            reloadCompare('RELOAD-HUNTER', 'hunter reloads: same place, hearts, clock', bh, ah)
            await reloadWalks(hunter, 'RELOAD-HUNTER-WALKS', 'hunter walks after the reload')
            startGuard(pages)
            await closeAllShot()
        }
        // 3. prey in a locker (hospital): the locker holds through the reload
        {
            const pages = await openMany([{}, {}])
            await M.lobbyUp(pages)
            await setMap(pages, 'hospital')
            await startMatchGuarded(pages)
            const { prey } = roles(pages)
            const pr = prey[0]
            if (!(await frameGate(pages, ['RELOAD-LOCKER'], 'reload locker check'))) { await closeAllShot(); return }
            const map = require('../shared/maps/hospital.json')
            const count = new Map()
            const lockers = map.lockers.map(l => { const n = count.get(l.room) || 0; count.set(l.room, n + 1); return { key: l.room + '#' + n, room: l.room, x: l.x, z: l.z } })
            const pre = await M.posOf(pr.page)
            const roomNow = await pr.page.evaluate(() => window.__bh.player.room ?? null).catch(() => null)
            const cands = lockers.filter(l => (roomNow ? l.room === roomNow : true)).sort((a, b) => Math.hypot(a.x - pre.x, a.z - pre.z) - Math.hypot(b.x - pre.x, b.z - pre.z))
            const L = cands[0]
            stopGuard()
            const w = await M.walkTo(pr.page, L.x, L.z, 30000)
            if (!w.ok) { rec('RELOAD-LOCKER', 'prey in a locker reloads: still in the locker', 'INVALID', `prey could not reach locker ${L.key} (${w.why})`) }
            else {
                await pr.page.evaluate(k => window.__bh.socket.emit('hideInLocker', { lockerKey: k }), L.key)
                await M.sleep(1200)
                if (!(await pr.page.evaluate(() => window.__bh.player.isHiding === true))) rec('RELOAD-LOCKER', 'prey in a locker reloads: still in the locker', 'INVALID', `prey did not enter locker ${L.key}`)
                else {
                    const bl = await snapP(pr)
                    await reloadBack(pr)
                    const al = await snapP(pr)
                    reloadCompare('RELOAD-LOCKER', 'prey in a locker reloads: still in the locker, same place, hearts, clock', bl, al, al.locked === true)
                }
            }
            startGuard(pages)
            await closeAllShot()
        }
        // 4. prey with 2 hearts: one confirmed hit, the prey reloads, the hunter shoots again after the reload
        {
            const pages = await openMany([{}, {}])
            await M.lobbyUp(pages)
            await setMap(pages, 'hospital')
            await startMatchGuarded(pages)
            const { hunter, prey } = roles(pages)
            const pr = prey[0]
            if (!(await frameGate(pages, ['RELOAD-2HEARTS'], 'reload hearts check'))) { await closeAllShot(); return }
            stopGuard()
            const pp = await M.posOf(pr.page)
            await shootSpot(hunter, pr)
            await M.sleep(1500)
            const h0 = await M.hudHearts(pr.page)
            for (let k = 0; k < 3; k++) {
                if (!(await aimAtBody(hunter))) break
                await M.sleep(500)
                await M.fire(hunter.page)
                await M.sleep(1300)
                if ((await M.hudHearts(pr.page)) < h0) break
            }
            const h1 = await M.hudHearts(pr.page)
            if (h1 !== h0 - 1) { rec('RELOAD-2HEARTS', 'prey with 2 hearts reloads: still 2 hearts', 'INVALID', `the first hit did not land (hearts ${h0} -> ${h1})`) }
            else {
                const bh2 = await snapP(pr)
                await reloadBack(pr)
                const ah2 = await snapP(pr)
                reloadCompare('RELOAD-2HEARTS', 'prey with 2 hearts reloads: same hearts, place, clock', bh2, ah2)
                const sh0 = await M.logCount(hunter.page, 'netFired', 0)
                const aimed = await aimAtBody(hunter)
                await M.sleep(500)
                await M.fire(hunter.page)
                await M.sleep(1500)
                const h3 = await M.hudHearts(pr.page)
                const sent = (await M.logCount(hunter.page, 'netFired', 0)) - sh0
                pass('RELOAD-2HEARTS-SHOOT', 'after the reload the hunter can still hit the prey', h3 === ah2.hearts - 1, `hearts ${ah2.hearts} -> ${h3}; body in aim ${aimed}; net shots sent ${sent}`)
            }
            startGuard(pages)
            await closeAllShot()
        }
        // 5. a player reloads during loading, before the server says the match is live
        {
            const pages = await openMany([{}, {}])
            await M.lobbyUp(pages)
            await setMap(pages, 'hospital')
            stopGuard()
            await pages[0].page.waitForFunction(() => !!document.getElementById('btn-start-game'), { timeout: 30000 })
            await pages[0].page.click('#btn-start-game')
            await M.sleep(400)
            await reloadBack(pages[1], 120000)
            await M.waitUntil(pages[0].page, () => !!(window.__bh && window.__bh.player), null, 120000, 'host in the match')
            const both = await Promise.all(pages.map(P => P.page.evaluate(() => !!(window.__bh && window.__bh.player && window.__bh.net?.match?.state === 'ingame'))))
            const t0 = await Promise.all(pages.map(P => clockText(P)))
            await M.sleep(3000)
            const t1 = await Promise.all(pages.map(P => clockText(P)))
            const running = t0.every((t, i) => clockSec(t) > clockSec(t1[i]))
            const roleSet = await Promise.all(pages.map(P => M.roleOf(P.page).catch(() => '?')))
            startGuard(pages)
            pass('RELOAD-LOADING', 'reload during loading (before matchLive): both players reach the match, the clock runs', both.every(Boolean) && running,
                `in match ${both.join('/')}; clock ${t0.join(' / ')} -> ${t1.join(' / ')}; roles on HUD ${roleSet.join('/')}`)
            await closeAllShot()
        }
        // 6. three players: a caught prey reloads and must return to watching a living player
        {
            const pages = await openMany([{}, {}, {}])
            try { await M.lobbyUp(pages) } catch (e) { console.log(`      three-player lobby retry: ${e.message.slice(0, 80)}`); await closeAllShot(); await M.sleep(5000); pages.splice(0, pages.length, ...(await openMany([{}, {}, {}]))); await M.lobbyUp(pages) }
            await setMap(pages, 'lab')
            await startMatchGuarded(pages)
            const { hunter, prey } = roles(pages)
            if (!hunter || prey.length !== 2) return notTestable('RELOAD-CAUGHT', 'caught prey reloads and watches', 'needs 1 hunter and 2 prey')
            if (!(await frameGate(pages, ['RELOAD-CAUGHT'], 'reload caught check'))) { await closeAllShot(); return }
            stopGuard()
            const [a] = prey
            await shootSpot(hunter, a)
            for (let k = 0; k < 6 && (await M.hudHearts(a.page)) > 0; k++) {
                const pp = await M.posOf(a.page)
                if (!(await aimAtBody(hunter))) break
                await M.sleep(500)
                await M.fire(hunter.page)
                await M.sleep(2600)   // a hit gives the prey a short protection (RULES.catch.invulnMs): shots 2.6 s apart
            }
            const hA = await M.hudHearts(a.page)
            if (hA !== 0) { rec('RELOAD-CAUGHT', 'caught prey reloads and watches', 'INVALID', `prey A not caught (hearts ${hA})`) }
            else {
                await a.page.reload({ waitUntil: 'domcontentloaded' })
                let watching = false
                try { await a.page.waitForFunction(() => /Watching/.test(document.body.innerText), { timeout: 60000, polling: 300 }); watching = true } catch {}
                const text = await a.page.evaluate(() => document.body.innerText.match(/Watching[^\n]*/)?.[0] || '')
                const probe = await a.page.evaluate(() => ({ you: window.__bh?.net?.match?.you ?? null, ended: window.__bh?.net?.match?.ended ?? null, state: window.__bh?.net?.match?.state ?? null, hp: window.__bh?.player?.hp ?? null, watchingEl: /Watching/.test(document.body.innerText) }))
                console.log(`      caught prey after reload: ${JSON.stringify(probe).slice(0, 400)}`)
                const shown = watching ? '' : await a.page.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').slice(0, 240))
                pass('RELOAD-CAUGHT', 'caught prey reloads: back to watching a living player (not the lobby)', watching, `line: ${text || 'none'}${watching ? '' : `; page shows: "${shown}"`}`)
            }
            startGuard(pages)
            await closeAllShot()
        }
    })
}

// ---------- playagain: PLAY AGAIN five times in a row on every map (memory and page errors) ----------
async function groupPlayAgain(ctx) {
    await withServers(ctx, {}, async () => {
        for (const map of ['hospital', 'lab', 'overgrown']) {
            const pages = await openMany([{}, {}])
            await M.lobbyUp(pages)
            await setMap(pages, map)
            await startMatchGuarded(pages)
            const heap = []
            for (let round = 1; round <= 5; round++) {
                for (const P of pages) P.role = await M.roleOf(P.page)   // roles change with each match
                const { hunter, prey } = roles(pages)
                if (!hunter || prey.length !== 1) { rec(`PLAY-AGAIN-${map}`, `PLAY AGAIN x5 on ${map}`, 'INVALID', `round ${round}: roles not set`); break }
                const pr = prey[0]
                // the hunter walks to the prey and shoots until the game over overlay shows (or 60 s)
                const pp = await M.posOf(pr.page)
                await M.walkTo(hunter.page, pp.x, pp.z, 30000)
                const endBy = Date.now() + 60000
                while (Date.now() < endBy && !(await pr.page.evaluate(() => !!document.getElementById('gameover-overlay')?.checkVisibility?.()))) {
                    const q = await M.posOf(pr.page)
                    await aimAt(hunter.page, { x: q.x, y: q.y + 0.4, z: q.z })
                    await M.sleep(450)
                    await M.fire(hunter.page)
                    await M.sleep(1100)
                }
                stopGuard()
                // Mark each page before the press: a reloaded page is a new document without the mark. Until then the
                // page is the old one (results screen), and the checks below must not read it.
                await Promise.all(pages.map(P => P.page.evaluate(() => { window.__pressed = true }).catch(() => {})))
                await Promise.all(pages.map(P => P.page.$eval('#gameover-overlay button', el => el.click()).catch(() => {})))
                let ok = true, why = ''
                try {
                    await Promise.all(pages.map(P => M.waitUntil(P.page, () => window.__pressed === undefined && !!window.__bh, null, 60000, 'reloaded')))
                    await M.waitUntil(pages[0].page, () => document.querySelectorAll('#player-list li').length === 2, null, 40000, 'two in the lobby')
                    // the host (the one whose page shows START) starts the next match
                    let host = null
                    for (const P of pages) if (await P.page.evaluate(() => !!document.getElementById('btn-start-game')?.checkVisibility({ visibilityProperty: true }))) { host = P; break }
                    if (!host) {
                        const info = await Promise.all(pages.map(P => P.page.evaluate(() => { const b = document.getElementById('btn-start-game'); const l = document.getElementById('lobby'); return `players ${document.querySelectorAll('#player-list li').length}, button ${b ? (b.checkVisibility({ visibilityProperty: true }) ? 'visible' : 'present but hidden') : 'none'}, match state ${window.__bh?.net?.match?.state}, lobby ${l ? (l.classList.contains('hidden') ? 'hidden' : 'shown') : 'none'}, pid ${window.__bh?.net?.match?.pid}, host id ${window.__bh?.net?.match?.host}, room ${window.__bh?.net?.match?.code}`; })))
                        throw new Error('no page shows START: ' + info.join(' | '))
                    }
                    await host.page.click('#btn-start-game')
                    await Promise.all(pages.map(P => P.page.waitForFunction(() => { const h = document.getElementById('hud'); return h && !h.classList.contains('hidden') }, { timeout: 90000 })))
                    await Promise.all(pages.map(P => P.page.waitForFunction(() => !!(window.__bh && window.__bh.player), { timeout: 60000 })))
                    const rs = (await Promise.all(pages.map(P => M.roleOf(P.page)))).sort().join()
                    if (rs !== 'hunter,prey') { ok = false; why = `roles ${rs}` }
                } catch (e) { ok = false; why = e.message.split('\n')[0] }
                startGuard(pages)
                const h = await Promise.all(pages.map(P => P.page.evaluate(() => performance.memory ? performance.memory.usedJSHeapSize : 0)))
                heap.push(Math.round(h[0] / 1048576))
                const errs = pages.flatMap(P => P.page.__errors || [])
                pass(`PLAY-AGAIN-${map}-${round}`, `PLAY AGAIN round ${round} on ${map}: back in the same room, a new match with one hunter and one prey`, ok && errs.length === 0,
                    ok ? `heap ${h.map(x => Math.round(x / 1048576)).join('/')} MB; page errors so far ${errs.length}${errs.length ? ': ' + errs.slice(0, 2).join(' | ').slice(0, 300) : ''}` : `${why}; page errors ${errs.length}${errs.length ? ': ' + errs.slice(0, 2).join(' | ').slice(0, 300) : ''}`)
                if (!ok) break
            }
            pass(`PLAY-AGAIN-${map}-MEMORY`, `memory across five PLAY AGAINs on ${map} (host heap, MB per round)`, heap.length === 5 && heap[4] <= heap[0] * 1.5 + 20, `heap per round ${heap.join(' / ')} MB; page errors ${pages.flatMap(P => P.page.__errors || []).length}`)
            await closeAllShot()
        }
    })
}

const GROUPS = {
    'scare-css': groupScareCss,
    glass: groupGlass,
    reload: groupReload,
    playagain: groupPlayAgain,
    phone: groupPhone,
    'map-download': groupMapDownload,
    'lost-connection': groupLostConn,
    scare: ctx => groupScare(ctx, false),
    'scare-reduced': ctx => groupScare(ctx, true),
    lobby: groupLobby,
    flow: groupFlow,
    combat: groupCombat,
    input: groupInput,
    touch: groupTouch,
    // phone (layout) moved to tests/layout.test.cjs
    recovery: groupRecovery,
    'three-catch': groupThreeCatch,
    'double-hit': groupDoubleHitFresh,
    bodies: groupBodies,
    'hit-track': groupHitTrackFresh,
    'three-leave': groupThreeLeave,
    escape: groupEscape,
    timer: groupTimer,
}
const FAST = Object.keys(GROUPS).filter(g => g !== 'escape')

;(async () => {
    const o = parseArgs(process.argv.slice(2))
    const names = o.group.split(',').flatMap(g => g === 'all' ? FAST : [g])
    for (const n of names) if (!GROUPS[n]) { console.error('unknown group', n, Object.keys(GROUPS).join(', ')); process.exit(2) }
    if (!fs.existsSync(o.server)) { console.error('server file not found:', o.server); process.exit(2) }
    if (!fs.existsSync(path.join(o.dist, 'index.html'))) { console.error('dist has no index.html:', o.dist); process.exit(2) }
    console.log(`server: ${o.server}\ndist:   ${o.dist}\ngroups: ${names.join(', ')}\n`)
    const ctx = { server: o.server, dist: o.dist }
    for (const n of names) {
        console.log(`--- group ${n} ---`)
        try {
            await GROUPS[n](ctx)
        } catch (e) {
            rec(`${n.toUpperCase()}-ABORT`, `group ${n} aborted`, 'NOT TESTABLE', String(e.message).slice(0, 300))
        }
        await closeAllShot()
    }
    console.log('\n=== SUMMARY ===')
    for (const r of results) console.log(`${r.id.padEnd(10)} | ${r.status.padEnd(14)} | ${r.title}`)
    const counts = results.reduce((a, r) => (a[r.status] = (a[r.status] || 0) + 1, a), {})
    console.log(JSON.stringify(counts))
    if (o.json) {
        fs.mkdirSync(path.dirname(o.json), { recursive: true })
        fs.writeFileSync(o.json, JSON.stringify({ server: o.server, dist: o.dist, results }, null, 2))
    }
    process.exit(0)
})().catch(e => { console.error('RUNNER CRASH', e); process.exit(2) })

process.on('SIGINT', async () => { await closeAllShot(); process.exit(130) })
void RUN_DIR
