// tests/hits.browser.cjs — the shot in two real browsers, through a delay proxy.
// The hunter's page aims at the drawn prey (the crosshair follows it) and shoots with a real click, or with a real tap
// on the phone's fire button (PHONE=1). The prey's page runs with real keys: PREY is a list of behaviours, one part of
// the shots each: stand, run (strafes across), jump (jumps in place). Default "stand,run,jump".
// Per shot: the page's claim (netFired target), the server's result (netHit), the time from the click to the red
// hit marker, and the distance between the drawn prey and the server's rewound prey.
//
// Env: SERVER_DIR (server/ of the build under test), DIST (its client build, same origin), DELAY_MS (one way),
//      JITTER_MS (+/- per chunk, one way), SHOTS (default 18), PREY, PHONE=1, NO_MISS=1,
//      PAGE_PORT 5591, GAME_PORT 3591, PROXY_PORT 3592.
// Run: through h-hits/t-hits.cjs (it makes the same-origin build).
'use strict'

const path = require('path')
const net = require('net')
const SERVER_DIR = path.resolve(process.env.SERVER_DIR || '')
const DIST = path.resolve(process.env.DIST || '')
const DELAY = Number(process.env.DELAY_MS || 0)
const JITTER = Number(process.env.JITTER_MS || 0)
const SHOTS = Number(process.env.SHOTS || 18)
const PAGE_PORT = Number(process.env.PAGE_PORT || 5591)
const GAME_PORT = Number(process.env.GAME_PORT || 3591)
const PROXY_PORT = Number(process.env.PROXY_PORT || 3592)
const MODES = (process.env.PREY || 'stand,run,jump').split(',').map(s => s.trim()).filter(Boolean)
const PHONE = !!process.env.PHONE

// test-only hooks into the server in this process (the same as tests/phone.browser.cjs)
process.env.PORT = String(GAME_PORT)
const { Match, RULES } = require(path.join(SERVER_DIR, 'match.cjs'))
global.__srv = []
const fire = Match.prototype.fire
Match.prototype.fire = function (id, data, now) {
    const h = this._player(id)
    const events = fire.call(this, id, data, now)
    const shot = events.find(e => e.type === 'netFired')
    const hit = events.find(e => e.type === 'netHit')
    const preyId = (shot && shot.hitId) || data.target || null
    const lag = Math.min(Math.max(Number.isFinite(data.at) ? now - data.at : 0, 0), RULES.net.rewindMs)
    const prey = preyId ? this.players.get(preyId) : null
    const s = prey ? this._sampleAt(prey, now - lag) : null
    global.__srv.push({ shooter: id, now, target: data.target || null, serverHitId: shot ? shot.hitId : null,
        netHit: !!hit && !hit.protected, protected: !!(hit && hit.protected), rewound: s ? { x: s.x, z: s.z } : null,
        // why a shot did not count: a wall between the hunter and the rewound prey, the distance, the stun
        wallBlocked: s && h ? this._reachBlocked(h.x, h.z, s.x, s.z) : null, dist: s && h ? +Math.hypot(s.x - h.x, s.z - h.z).toFixed(2) : null,
        hunterStunned: !!(h && h.stunnedUntil > now), lift: s ? +(s.lift || 0).toFixed(2) : null })
    return events
}
const place = Match.prototype.place
Match.prototype.place = function (now) { global.__match = this; return place.call(this, now) }
require(path.join(SERVER_DIR, 'index.cjs'))

const { openPage, closeAll } = require('./helpers/browser.cjs')
const { waitUntil, sleep } = require('./helpers/match.cjs')
const { startFrontend } = require('./helpers/servers.cjs')

const PAGE_URL = `http://127.0.0.1:${PAGE_PORT}/`
const M = () => global.__match
const say = (s) => console.log(s)

// TCP delay proxy: every chunk waits DELAY (+/- JITTER) ms in each direction, order kept per direction
function delayProxy(listenPort, targetPort, delay, jitter) {
    const srv = net.createServer((client) => {
        const up = net.connect(targetPort, '127.0.0.1')
        const pipe = (from, to) => {
            let last = 0
            from.on('data', (buf) => {
                const wait = Math.max(0, delay + (jitter ? (Math.random() * 2 - 1) * jitter : 0))
                const t = Math.max(last, Date.now() + wait)
                last = t
                setTimeout(() => { if (!to.destroyed) to.write(buf) }, Math.max(0, t - Date.now()))
            })
            from.on('end', () => { setTimeout(() => to.end(), Math.max(0, last - Date.now())) })
            from.on('error', () => {})
            to.on('error', () => {})
        }
        pipe(client, up)
        pipe(up, client)
        client.on('error', () => {})
        up.on('error', () => {})
    })
    return new Promise(r => srv.listen(listenPort, '127.0.0.1', () => r(srv)))
}

// the page-side recorder: the claim at the click, the red marker times, and the wall test on the same ray
const RECORD = () => {
    window.__live = false
    window.__bh.net.on('*', (t) => { if (t === 'matchLive') window.__live = true })
    const ns = window.__bh.net
    const orig = ns.netFired
    window.__pg = { fires: [], marks: [] }
    ns.netFired = (dx, dy, dz, info = {}) => {
        const tr = window.__track, ng = window.__bh.netGun, pl = window.__bh.player
        const pm = tr && ng && ng.preyMeshes ? ng.preyMeshes.find(m => m.userData.playerId === tr.pid) : null
        const c = pm && pm.visible ? ng._preyHitBox(pm).getCenter(new window.__bh.THREE.Vector3()) : null
        window.__pg.fires.push({ t: performance.now(), target: info.target || null, near: info.near || null,
            drawn: c ? { x: c.x, z: c.z } : null, dist: c ? Math.hypot(c.x - pl.position.x, c.z - pl.position.z) : null })
        return orig(dx, dy, dz, info)
    }
    const cross = document.getElementById('crosshair')
    let on = false
    new MutationObserver(() => {
        const now = cross.classList.contains('hit')
        if (now && !on) window.__pg.marks.push(performance.now())
        on = now
    }).observe(cross, { attributes: true, attributeFilter: ['class'] })
}

// host and join through the real lobby screen (desktop, or phone size with touch when PHONE is set)
async function makeRoom() {
    const opts = PHONE ? { width: 390, height: 844, mobile: true, touch: true } : { width: 1280, height: 720 }
    const a = await openPage(PAGE_URL, opts)
    const b = await openPage(PAGE_URL, opts)
    for (const p of [a, b]) await waitUntil(p.page, () => !!(window.__bh && window.__bh.net), null, 60000, 'client')
    for (const p of [a, b]) await p.page.evaluate(RECORD)
    await waitUntil(a.page, () => !!document.getElementById('btn-host'), null, 60000, 'host lobby')
    await a.page.evaluate(() => document.getElementById('btn-host').click())
    await waitUntil(a.page, () => { const t = document.getElementById('room-code')?.textContent || ''; return t.length > 0 && t !== '----' }, null, 20000, 'room code')
    const code = await a.page.$eval('#room-code', e => e.textContent.trim())
    await b.page.type('#code-input', code)
    await b.page.evaluate(() => document.getElementById('btn-join').click())
    await waitUntil(a.page, () => document.querySelectorAll('#player-list li').length === 2, null, 20000, 'two players')
    await a.page.evaluate(() => document.getElementById('btn-start-game').click())
    for (const p of [a, b]) await waitUntil(p.page, () => window.__live === true, null, 60000, 'matchLive')
    return { a, b, close: () => closeAll() }
}

// the prey's keys: keeps 6 to 11 m from the hunter; "run" also strafes A/D every 1.5 s, "jump" jumps every 1.2 s
async function runPrey(page, preyPid, hunterPid, state) {
    // the prey turns to face the hunter, so forward and back keep the distance and sideways is across
    const held = new Set()
    const hold = async (k, on) => {
        if (on && !held.has(k)) { held.add(k); await page.keyboard.down(k) }
        if (!on && held.has(k)) { held.delete(k); await page.keyboard.up(k) }
    }
    let strafe = 'KeyD', lastSwap = Date.now(), lastJump = 0
    while (!state.stop) {
        const mode = state.mode
        const pr = M().players.get(preyPid), hu = M().players.get(hunterPid)
        if (mode !== 'stand' && pr && hu) await page.evaluate((x, z) => {
            const pl = window.__bh.player, ex = x - pl.position.x, ez = z - pl.position.z
            pl.euler.y = Math.atan2(-ex, -ez); pl.euler.x = 0; pl.camera.quaternion.setFromEuler(pl.euler)
        }, hu.x, hu.z)
        if (mode === 'stand' || !pr || !hu) {
            for (const k of ['KeyW', 'KeyS', 'KeyA', 'KeyD']) await hold(k, false)
        } else {
            const d = Math.hypot(pr.x - hu.x, pr.z - hu.z)
            await hold('KeyS', d < 8)    // the prey faces the hunter: back away when close, come on when far
            await hold('KeyW', d > 10)
            if (mode === 'run') {
                if (Date.now() - lastSwap > 1500) { strafe = strafe === 'KeyD' ? 'KeyA' : 'KeyD'; lastSwap = Date.now() }
                await hold(strafe === 'KeyD' ? 'KeyA' : 'KeyD', false)
                await hold(strafe, true)
            } else {
                await hold('KeyA', false)
                await hold('KeyD', false)
            }
            if (mode === 'jump' && Date.now() - lastJump > 1200) { lastJump = Date.now(); await page.keyboard.press('Space') }
        }
        await sleep(120)
    }
    for (const k of [...held]) await page.keyboard.up(k)
}

// the crosshair follows the drawn prey every frame (what a player does)
const TRACK = (pid) => {
    const T = window.__bh.THREE
    window.__track = { pid, off: false }
    const step = () => {
        const tr = window.__track, ng = window.__bh.netGun, pl = window.__bh.player
        const pm = ng && ng.preyMeshes ? ng.preyMeshes.find(m => m.userData.playerId === tr.pid) : null
        if (pm && pm.visible && pl) {
            const d = ng._preyHitBox(pm).getCenter(new T.Vector3())
            const fx = -Math.sin(pl.euler.y), fz = -Math.cos(pl.euler.y)
            const px = d.x + (tr.off ? -fz * 1.2 : 0), pz = d.z + (tr.off ? fx * 1.2 : 0), py = d.y   // a clear miss: 1.2 m beside
            const ex = px - pl.position.x, ey = py - 1.7, ez = pz - pl.position.z
            const len = Math.hypot(ex, ey, ez) || 1
            pl.euler.y = Math.atan2(-ex, -ez)
            pl.euler.x = Math.asin(Math.max(-1, Math.min(1, ey / len)))
            pl.camera.quaternion.setFromEuler(pl.euler)   // as player.js does after a look change
        }
        window.__trackRaf = requestAnimationFrame(step)
    }
    if (window.__trackRaf) cancelAnimationFrame(window.__trackRaf)
    window.__trackRaf = requestAnimationFrame(step)
}

const DRAWN = (pid) => {
    const ng = window.__bh.netGun
    const pm = ng.preyMeshes.find(m => m.userData.playerId === pid)
    const box = pm && pm.visible ? ng._preyHitBox(pm) : null
    if (!box) return null
    const c = box.getCenter(new window.__bh.THREE.Vector3())
    const pl = window.__bh.player
    return { x: c.x, z: c.z, dist: Math.hypot(c.x - pl.position.x, c.z - pl.position.z) }
}

const TAP_FIRE = () => {
    const b = document.getElementById('m-fire')
    if (!b || b.classList.contains('hidden')) return null
    const r = b.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
}

const pct = (arr, q) => (arr.length ? arr[Math.min(arr.length - 1, Math.floor(q * arr.length))] : null)
const round = (v, n = 3) => (v == null ? null : +v.toFixed(n))

async function main() {
    const proxy = await delayProxy(PROXY_PORT, GAME_PORT, DELAY, JITTER)
    const front = await startFrontend({ distDir: DIST, port: PAGE_PORT, backendPort: PROXY_PORT })
    const room = await makeRoom()
    const ids = await room.a.page.evaluate(() => ({ hunter: window.__bh.net.match.hunterId }))
    const hunterPage = (await room.a.page.evaluate(() => window.__bh.net.match.pid)) === ids.hunter ? room.a : room.b
    const preyPage = hunterPage === room.a ? room.b : room.a
    const hunterPid = ids.hunter
    const preyPid = [...M().players.keys()].find(id => id !== hunterPid)
    // a large room, the hunter in the middle, the prey 8 m off on the same line
    const big = M().prep.rooms.slice().sort((p, q) => (q.x1 - q.x0) * (q.z1 - q.z0) - (p.x1 - p.x0) * (p.z1 - p.z0))[0]
    const reach = Math.min(8, (big.x1 - big.x0) - 4)
    const clear = (ax, az, bx, bz) => !M()._reachBlocked(ax, az, bx, bz) && !M()._sightBlocked(ax, az, bx, bz)
    let hx = null, hz = null
    for (let z = big.z0 + 1; z <= big.z1 - 1 && hx === null; z += 0.5) for (let x = big.x0 + 1; x + reach <= big.x1 - 1; x += 0.5) if (clear(x, z, x + reach, z)) { hx = x; hz = z; break }
    if (hx === null) throw new Error('no clear line in the room')
    const place = (pid, x, z) => { const p = M().players.get(pid); p.x = x; p.z = z; p.history = [{ t: M().lastNow, x, z }]; p.lastMoveAt = M().lastNow - 60000 }
    place(hunterPid, hx, hz)
    place(preyPid, hx + reach, hz)
    say(`room ${big.id} ${(big.x1 - big.x0).toFixed(1)}x${(big.z1 - big.z0).toFixed(1)} m; hunter at ${hx.toFixed(2)},${hz.toFixed(2)}; prey ${reach.toFixed(1)} m on +x; prey ${MODES.join('/')}; ${PHONE ? 'phone' : 'PC'}; delay ${DELAY}±${JITTER} ms`)
    await hunterPage.page.evaluate(() => { const pl = window.__bh.player; pl.euler.y = -Math.PI / 2; pl.euler.x = 0; pl.camera.quaternion.setFromEuler(pl.euler) })
    // the placement is settled when the hunter's page stands where the server says (corrections applied)
    for (let k = 0; k < 15; k++) {
        const pg = await hunterPage.page.evaluate(() => ({ x: window.__bh.player.position.x, z: window.__bh.player.position.z }))
        const sv = { x: M().players.get(hunterPid).x, z: M().players.get(hunterPid).z }
        if (Math.hypot(pg.x - sv.x, pg.z - sv.z) < 0.15) break
        await sleep(300)
    }
    await sleep(400)

    await hunterPage.page.evaluate(TRACK, preyPid)
    await sleep(200)
    const state = { stop: false, mode: MODES[0] }
    const preyRun = runPrey(preyPage.page, preyPid, hunterPid, state)
    const per = Math.ceil(SHOTS / MODES.length)
    const rows = []
    for (let i = 0; i < SHOTS; i++) {
        const phase = MODES[Math.min(MODES.length - 1, Math.floor(i / per))]
        state.mode = phase
        const local = i % per
        const mode = local % 6 === 5 && !process.env.NO_MISS ? 'miss' : local % 2 === 0 ? 'still' : 'strafe'
        // the server's prey is reset for the next shot (hit counts, protection) so every shot is a fresh test
        const pr = M().players.get(preyPid)
        pr.hp = RULES.hp || 3; pr.invulnUntil = 0; pr.netProtectUntil = 0; pr.slowUntil = 0
        let drawn = null
        for (let k = 0; k < 40 && !drawn; k++) { drawn = await hunterPage.page.evaluate(DRAWN, preyPid); if (!drawn) await sleep(150) }
        if (!drawn) { rows.push({ i, prey: phase, mode, skipped: 'prey not drawn' }); say('skip ' + i + ': prey not drawn'); continue }
        const before = await hunterPage.page.evaluate(() => ({ f: window.__pg.fires.length, m: window.__pg.marks.length, cd: window.__bh.netGun.cooldown, ui: window.__bh.netGun._uiClear(), stun: window.__bh.netGun._stunCheck ? window.__bh.netGun._stunCheck() : null, fps: window.__pg.fps }))
        const srvBefore = global.__srv.length
        if (mode === 'strafe') { await hunterPage.page.keyboard.down('KeyD'); await sleep(120) }
        await hunterPage.page.evaluate((off) => { window.__track.off = off }, mode === 'miss')
        await sleep(300)  // the crosshair settles on the drawn body (or 1.2 m beside it) before the click
        if (PHONE) {
            const tap = await hunterPage.page.evaluate(TAP_FIRE)
            if (!tap) throw new Error('phone fire button not shown')
            await hunterPage.page.touchscreen.tap(tap.x, tap.y)   // a real tap on the fire button
        } else {
            const c = await hunterPage.page.evaluate(() => ({ x: window.innerWidth / 2, y: window.innerHeight / 2 }))
            await hunterPage.page.mouse.click(c.x, c.y)           // a real click on the crosshair
        }
        await sleep(1300)
        if (mode === 'strafe') await hunterPage.page.keyboard.up('KeyD')
        const after = await hunterPage.page.evaluate((b) => {
            const f = window.__pg.fires.slice(b.f)
            return { fire: f[0] || null, mark: window.__pg.marks[b.m] ?? null, clickT: (window.__pg.fires[b.f] || {}).t ?? null }
        }, before)
        const srv = global.__srv.slice(srvBefore)[0] || null
        const pageHit = !!(after.fire && after.fire.target)
        const serverHit = !!(srv && srv.netHit)
        const markMs = after.mark && after.clickT != null ? Math.round(after.mark - after.clickT) : null
        const drawnAtShot = after.fire ? after.fire.drawn : null
        const serverDist = srv && srv.rewound && drawnAtShot ? Math.hypot(drawnAtShot.x - srv.rewound.x, drawnAtShot.z - srv.rewound.z) : null
        rows.push({ i, prey: phase, mode, dist: round(after.fire && after.fire.dist, 2), pageHit, serverHit, protected: srv ? srv.protected : null,
            markMs, drawnToServerM: round(serverDist), near: after.fire ? !!after.fire.near : null, pre: { cd: round(before.cd, 2), ui: before.ui, stun: before.stun },
            srv: srv && !serverHit ? { wallBlocked: srv.wallBlocked, dist: srv.dist, hunterStunned: srv.hunterStunned, lift: srv.lift, target: srv.target } : null })
        say(JSON.stringify(rows[rows.length - 1]))
        await sleep(200)
    }
    state.stop = true
    await preyRun
    await sleep(200)

    const shotsOf = (rs) => rs.filter(r => !r.skipped)
    const digest = (rs) => {
        const shots = shotsOf(rs), aimed = shots.filter(r => r.mode !== 'miss'), misses = shots.filter(r => r.mode === 'miss')
        const marks = aimed.filter(r => r.serverHit && r.markMs != null).map(r => r.markMs).sort((a, b) => a - b)
        const dists = shots.filter(r => r.drawnToServerM != null).map(r => r.drawnToServerM).sort((a, b) => a - b)
        return { shots: shots.length, aimed: aimed.length, aimedCounted: aimed.filter(r => r.serverHit).length,
            agreePct: shots.length ? round(100 * shots.filter(r => r.pageHit === r.serverHit).length / shots.length, 1) : null,
            pageSaysHitServerNot: shots.filter(r => r.pageHit && !r.serverHit).length,
            serverSaysHitPageNot: shots.filter(r => r.serverHit && !r.pageHit).length,
            missShots: misses.length, missCounted: misses.filter(r => r.serverHit || r.pageHit).length,
            markMsMedian: pct(marks, 0.5), markMsP90: pct(marks, 0.9), drawnToServerMMedian: round(pct(dists, 0.5)), drawnToServerMMax: round(dists.length ? dists[dists.length - 1] : null) }
    }
    const summary = { delayMs: DELAY, jitterMs: JITTER, device: PHONE ? 'phone' : 'PC', ...digest(rows), byPrey: {} }
    for (const ph of MODES) summary.byPrey[ph] = digest(rows.filter(r => r.prey === ph))
    say('SUMMARY ' + JSON.stringify(summary))
    await closeAll()
    front.close()
    proxy.close()
    process.exit(0)
}

main().catch((e) => { console.error('ERROR', e && e.stack || e); process.exit(1) })
