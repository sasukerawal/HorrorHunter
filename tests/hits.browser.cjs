// tests/hits.browser.cjs — the shot in two real browsers, through a delay proxy.
// The hunter's page aims at the drawn prey and shoots with a real click; the prey's page runs with real keys.
// Per shot: the page's claim (netFired target), the server's result (netHit), the time from the click to the red
// hit marker, and the distance between the drawn prey and the server's rewound prey.
//
// Env: SERVER_DIR (server/ of the build under test), DIST (its client build), DELAY_MS (one way, each direction),
//      JITTER_MS (+/- per message), SHOTS (default 26), PAGE_PORT 5591, GAME_PORT 3591, PROXY_PORT 3592,
//      NO_MISS=1 to skip the 0.5 m misses.
// Run: SERVER_DIR=... DIST=... DELAY_MS=50 node tests/hits.browser.cjs
'use strict'

const path = require('path')
const net = require('net')
const SERVER_DIR = path.resolve(process.env.SERVER_DIR || '')
const DIST = path.resolve(process.env.DIST || '')
const DELAY = Number(process.env.DELAY_MS || 0)
const JITTER = Number(process.env.JITTER_MS || 0)
const SHOTS = Number(process.env.SHOTS || 26)
const PAGE_PORT = Number(process.env.PAGE_PORT || 5591)
const GAME_PORT = Number(process.env.GAME_PORT || 3591)
const PROXY_PORT = Number(process.env.PROXY_PORT || 3592)

// test-only hooks into the server in this process (the same as tests/phone.browser.cjs)
process.env.PORT = String(GAME_PORT)
const { Match, RULES } = require(path.join(SERVER_DIR, 'match.cjs'))
global.__srv = []
const fire = Match.prototype.fire
Match.prototype.fire = function (id, data, now) {
    const events = fire.call(this, id, data, now)
    const shot = events.find(e => e.type === 'netFired')
    const hit = events.find(e => e.type === 'netHit')
    const preyId = (shot && shot.hitId) || data.target || null
    const lag = Math.min(Math.max(Number.isFinite(data.at) ? now - data.at : 0, 0), RULES.net.rewindMs)
    const prey = preyId ? this.players.get(preyId) : null
    const s = prey ? this._sampleAt(prey, now - lag) : null
    global.__srv.push({ shooter: id, now, target: data.target || null, serverHitId: shot ? shot.hitId : null,
        netHit: !!hit && !hit.protected, protected: !!(hit && hit.protected), rewound: s ? { x: s.x, z: s.z } : null })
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

// the page-side recorder: the claim at the click, and the red marker times
const RECORD = () => {
    window.__ev = []
    window.__live = false
    window.__bh.net.on('*', (t, d) => { if (t === 'matchLive') window.__live = true })
    const ns = window.__bh.net
    const orig = ns.netFired
    // the gun's own test, read without firing: the box distance and the first wall distance on the same ray
    window.__geo = (pm, info) => {
        const T = window.__bh.THREE, cam = window.__bh.engine.camera
        const o = new T.Vector3(), dir = new T.Vector3()
        cam.getWorldPosition(o); cam.getWorldDirection(dir)
        const ray = new T.Raycaster(o, dir, 0, 30)
        const walls = ray.intersectObjects(window.__bh.engine.getCollisionMeshList(), true)
        const box = pm ? window.__bh.netGun._preyHitBox(pm) : null
        const pr = box ? ray.ray.intersectBox(box, new T.Vector3()) : null
        return { box: pr ? +o.distanceTo(pr).toFixed(2) : null, wall: walls[0] ? +walls[0].distance.toFixed(2) : null, dir: [dir.x, dir.y, dir.z].map(v => +v.toFixed(3)) }
    }
    window.__pg = { fires: [], marks: [] }
    ns.netFired = (dx, dy, dz, info = {}) => {
        const tr = window.__track, ng = window.__bh.netGun, pl = window.__bh.player
        const pm = tr && ng && ng.preyMeshes ? ng.preyMeshes.find(m => m.userData.playerId === tr.pid) : null
        const c = pm && pm.visible ? ng._preyHitBox(pm).getCenter(new window.__bh.THREE.Vector3()) : null
        window.__pg.fires.push({ t: performance.now(), target: info.target || null, near: info.near || null,
            drawn: c ? { x: c.x, z: c.z } : null, dist: c ? Math.hypot(c.x - pl.position.x, c.z - pl.position.z) : null, geo: window.__geo(pm, info) })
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

// host and join through the real lobby screen (desktop pages)
async function makeRoom() {
    const a = await openPage(PAGE_URL, { width: 1280, height: 720 })
    const b = await openPage(PAGE_URL, { width: 1280, height: 720 })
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

// the prey walks with real keys: forward/back to keep 6 to 11 m, strafing A/D every 1.5 s
async function runPrey(page, preyPid, hunterPid, state) {
    const held = new Set()
    const hold = async (k, on) => {
        if (on && !held.has(k)) { held.add(k); await page.keyboard.down(k) }
        if (!on && held.has(k)) { held.delete(k); await page.keyboard.up(k) }
    }
    let strafe = 'KeyD', lastSwap = Date.now()
    while (!state.stop) {
        const pr = M().players.get(preyPid), hu = M().players.get(hunterPid)
        if (pr && hu) {
            const d = Math.hypot(pr.x - hu.x, pr.z - hu.z)
            if (Date.now() - lastSwap > 1500) { strafe = strafe === 'KeyD' ? 'KeyA' : 'KeyD'; lastSwap = Date.now() }
            await hold('KeyW', d < 8)
            await hold('KeyS', d > 10)
            await hold(strafe, true)
            await hold(strafe === 'KeyD' ? 'KeyA' : 'KeyD', false)
        }
        await sleep(120)
    }
    for (const k of held) await page.keyboard.up(k)
}

// the crosshair follows the drawn prey every frame (what a player does), or 0.5 m beside it when off is set
const TRACK = (pid) => {
    const T = window.__bh.THREE
    window.__track = { pid, off: false }
    const step = () => {
        const tr = window.__track, ng = window.__bh.netGun, pl = window.__bh.player
        const pm = ng && ng.preyMeshes ? ng.preyMeshes.find(m => m.userData.playerId === tr.pid) : null
        if (pm && pm.visible && pl) {
            const d = ng._preyHitBox(pm).getCenter(new T.Vector3())
            const fx = -Math.sin(pl.euler.y), fz = -Math.cos(pl.euler.y)
            const px = d.x + (tr.off ? -fz * 0.5 : 0), pz = d.z + (tr.off ? fx * 0.5 : 0), py = d.y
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
    return { x: c.x, y: c.y, z: c.z, dist: Math.hypot(c.x - pl.position.x, c.z - pl.position.z) }
}

async function main() {
    const sdir = SERVER_DIR
    const proxy = await delayProxy(PROXY_PORT, GAME_PORT, DELAY, JITTER)
    const front = await startFrontend({ distDir: DIST, port: PAGE_PORT, backendPort: PROXY_PORT })
    const room = await makeRoom()
    const ids = await room.a.page.evaluate(() => ({ me: window.__bh.net.match.pid, hunter: window.__bh.net.match.hunterId }))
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
    say(`room ${big.id} ${(big.x1 - big.x0).toFixed(1)}x${(big.z1 - big.z0).toFixed(1)} m; hunter at ${hx.toFixed(2)},${hz.toFixed(2)}; prey ${reach.toFixed(1)} m on +x`)
    await hunterPage.page.evaluate(() => { const pl = window.__bh.player; pl.euler.y = -Math.PI / 2; pl.euler.x = 0; pl.camera.quaternion.setFromEuler(pl.euler) })
    // the placement is settled when the hunter's page stands where the server says (corrections applied)
    for (let k = 0; k < 15; k++) {
        const pg = await hunterPage.page.evaluate(() => ({ x: window.__bh.player.position.x, z: window.__bh.player.position.z }))
        const sv = { x: M().players.get(hunterPid).x, z: M().players.get(hunterPid).z }
        if (k % 5 === 0) say(`settle ${k}: page ${pg.x.toFixed(2)},${pg.z.toFixed(2)} server ${sv.x.toFixed(2)},${sv.z.toFixed(2)}`)
        if (Math.hypot(pg.x - sv.x, pg.z - sv.z) < 0.15) break
        await sleep(300)
    }
    await sleep(400)

    await hunterPage.page.evaluate(TRACK, preyPid)
    await sleep(200)
    const state = { stop: false }
    const preyRun = runPrey(preyPage.page, preyPid, hunterPid, state)
    const rows = []
    const plan = []
    for (let i = 0; i < SHOTS; i++) {
        const mode = i % 6 === 5 && !process.env.NO_MISS ? 'miss' : i % 2 === 0 ? 'still' : 'strafe'
        plan.push(mode)
    }
    for (let i = 0; i < SHOTS; i++) {
        const mode = plan[i]
        // the server's prey is reset for the next shot (hit counts, protection) so every shot is a fresh test
        const pr = M().players.get(preyPid)
        pr.hp = RULES.hp || 3; pr.invulnUntil = 0; pr.netProtectUntil = 0; pr.slowUntil = 0
        let drawn = null
        for (let k = 0; k < 40 && !drawn; k++) { drawn = await hunterPage.page.evaluate(DRAWN, preyPid); if (!drawn) await sleep(150) }
        if (!drawn) { rows.push({ i, mode, skipped: 'prey not drawn' }); say('skip ' + i + ': prey not drawn'); continue }
        const before = await hunterPage.page.evaluate(() => ({ f: window.__pg.fires.length, m: window.__pg.marks.length }))
        const srvBefore = global.__srv.length
        // movement held through the click: strafe (D) or jump (Space)
        if (mode === 'strafe') { await hunterPage.page.keyboard.down('KeyD'); await sleep(120) }
        if (mode === 'jump') { await hunterPage.page.keyboard.down('Space'); await sleep(260) }
        await hunterPage.page.evaluate((off) => { window.__track.off = off }, mode === 'miss')
        await sleep(80)   // a few frames of tracking: the crosshair is on the body when the click comes
        const c = await hunterPage.page.evaluate(() => ({ x: window.innerWidth / 2, y: window.innerHeight / 2 }))
        await hunterPage.page.mouse.click(c.x, c.y)   // a real click on the crosshair
        await sleep(1300)
        if (mode === 'strafe') await hunterPage.page.keyboard.up('KeyD')
        if (mode === 'jump') await hunterPage.page.keyboard.up('Space')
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
        rows.push({ i, mode, dist: after.fire && after.fire.dist != null ? +after.fire.dist.toFixed(2) : null, pageHit, serverHit, protected: srv ? srv.protected : null,
            markMs, drawnToServerM: serverDist == null ? null : +serverDist.toFixed(3), near: after.fire ? after.fire.near : null, geo: after.fire ? after.fire.geo : null })
        say(JSON.stringify(rows[rows.length - 1]))
        await sleep(200)
    }
    state.stop = true
    await preyRun
    await sleep(200)

    const shots = rows.filter(r => !r.skipped)
    const hitShots = shots.filter(r => r.mode !== 'miss')
    const agree = shots.filter(r => r.pageHit === r.serverHit).length
    const misses = shots.filter(r => r.mode === 'miss')
    const marks = hitShots.map(r => r.markMs).filter(v => v != null).sort((a, b) => a - b)
    const dists = hitShots.map(r => r.drawnToServerM).filter(v => v != null).sort((a, b) => a - b)
    const pct = (arr, q) => (arr.length ? arr[Math.min(arr.length - 1, Math.floor(q * arr.length))] : null)
    const summary = {
        delayMs: DELAY, jitterMs: JITTER, shots: shots.length, pageEqualsServerPct: +(100 * agree / Math.max(1, shots.length)).toFixed(1),
        hitShots: hitShots.length, hitsCounted: hitShots.filter(r => r.serverHit).length,
        missShots: misses.length, missHits: misses.filter(r => r.pageHit || r.serverHit).length,
        markMsMedian: pct(marks, 0.5), markMsP90: pct(marks, 0.9), drawnToServerMMedian: pct(dists, 0.5), drawnToServerMMax: dists.length ? dists[dists.length - 1] : null,
    }
    say('SUMMARY ' + JSON.stringify(summary))
    await closeAll()
    front.close()
    proxy.close()
    process.exit(0)
}

main().catch((e) => { console.error('ERROR', e && e.stack || e); process.exit(1) })
