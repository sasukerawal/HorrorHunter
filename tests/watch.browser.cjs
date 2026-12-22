// Browser match, 1 hunter and 2 prey, for the watch feature.
//   desktop (default, 1280x720): prey A is caught and watches prey B; B hides in a locker (the view from the locker);
//     B leaves, the hunter catches B, and the match ends: A sees the results screen.
//   TOUCH=1 (844x390, touch): prey A is caught and watches prey B; the Next button is shown with one living prey.
// The shots use the checker's placement (tests/game.test.cjs 3P-1): roomSpot, walkTo, box centre aim, turn wait.
// Checks print PASS or FAIL. Screenshots go to SHOT_DIR (default: the OS temp folder).
//
// Usage: node tests/watch.browser.cjs            (DIST = the built client, default: dist/)
//        TOUCH=1 node tests/watch.browser.cjs
const path = require('path')
const fs = require('fs')
const os = require('os')
const { startGameServer, startFrontend } = require('./helpers/servers.cjs')
const { openPage, closeAll } = require('./helpers/browser.cjs')
const M = require('./helpers/match.cjs')

const ROOT = path.resolve(__dirname, '..')
const DIST = path.resolve(process.env.DIST || path.join(ROOT, 'dist'))
const SHOT_DIR = path.resolve(process.env.SHOT_DIR || path.join(os.tmpdir(), 'hh-watch-shots'))
const TOUCH = !!process.env.TOUCH
const PAGE_PORT = Number(process.env.CHECK_PAGE_PORT || 5571)
const SERVER_PORT = Number(process.env.CHECK_SERVER_PORT || 3571)
// PROOF=1: normal quality (no lowspec), and an A/B screenshot pair at the same moment for standing, walking and locker
const PROOF = !!process.env.PROOF
const URL = PROOF ? `http://localhost:${PAGE_PORT}` : `http://localhost:${PAGE_PORT}?lowspec=1`   // the checker runs its pages in lowspec (software GL)
const VIEW = TOUCH ? { width: 844, height: 390, mobile: true, touch: true } : { width: 1280, height: 720 }
const SHOT = name => path.join(SHOT_DIR, (TOUCH ? 'touch-' : 'desktop-') + name)

const results = []
const check = (id, text, ok, why = '') => {
    results.push({ id, ok: !!ok })
    console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${text}${ok || !why ? '' : ' - ' + why}`)
}

const statusOf = page => page.evaluate(() => window.__bh.net.match.you?.status ?? null)
const watchingOf = page => page.evaluate(() => window.__bh.net.match.watching ?? null)
const pidOf = page => page.evaluate(() => window.__bh.net.match.pid)
// out: dead or escaped, or the match has ended (the last prey caught)
const isOut = page => page.evaluate(() => { const m = window.__bh.net.match; const s = m.you?.status; return s === 'dead' || s === 'escaped' || !!m.ended }).catch(() => false)
// net shots sent so far (a shot the hunter cannot take, e.g. stunned by a jump-scare, is not sent)
const sentOf = page => page.evaluate(() => (window.__log || []).filter(e => e.dir === 'out' && e.ev === 'netFired').length)

// mean luminance (0-255) of a PNG, decoded in the page
async function brightness(page, b64) {
    return page.evaluate(async b64 => {
        const img = new Image()
        img.src = 'data:image/png;base64,' + b64
        await img.decode()
        const c = document.createElement('canvas')
        c.width = img.width; c.height = img.height
        const g = c.getContext('2d')
        g.drawImage(img, 0, 0)
        const d = g.getImageData(0, 0, c.width, c.height).data
        let s = 0
        for (let i = 0; i < d.length; i += 4) s += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]
        return s / (d.length / 4)
    }, b64)
}

// A and B screenshots taken together (the same moment), the mean brightness of both; A must be within 15% of B
async function proof(label, A, B) {
    // the prey's own camera turns only with the mouse handler (euler + quaternion); sync it before the capture
    await B.page.evaluate(() => { const p = window.__bh.player; window.__bh.engine.camera.quaternion.setFromEuler(p.euler) })
    await M.sleep(150)
    const [sa, sb] = await Promise.all([A.page.screenshot({ encoding: 'base64' }), B.page.screenshot({ encoding: 'base64' })])
    const ba = await brightness(A.page, sa), bb = await brightness(B.page, sb)
    fs.writeFileSync(SHOT(`proof-${label}-A-watching.png`), Buffer.from(sa, 'base64'))
    fs.writeFileSync(SHOT(`proof-${label}-B-prey.png`), Buffer.from(sb, 'base64'))
    const rel = Math.abs(ba - bb) / Math.max(bb, 1e-6)
    console.log(`  brightness ${label}: A ${ba.toFixed(2)}, B ${bb.toFixed(2)}, difference ${(rel * 100).toFixed(1)}%`)
    check(`P-${label}`, `${label}: A within 15% of B's own screen`, rel <= 0.15, `A ${ba.toFixed(1)} B ${bb.toFixed(1)}`)
}

// B walks (W held) while A and B are captured
async function proofWalk(label, A, B) {
    const walk = M.hold(B.page, 'KeyW', 2500)
    await M.sleep(900)
    await proof(label, A, B)
    await walk
}

// the centre of the prey's body mesh as the hunter sees it (tests/game.test.cjs boxCentre)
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

// the checker's aim: yaw and pitch at a world point, then wait until the camera has turned to it
async function aimAndTurn(page, p) {
    await page.evaluate(p => {
        const pl = window.__bh.player, c = window.__bh.engine.camera.position
        const dx = p.x - c.x, dy = p.y - c.y, dz = p.z - c.z
        pl.euler.y = Math.atan2(-dx, -dz)
        pl.euler.x = Math.atan2(dy, Math.hypot(dx, dz))
        pl.camera.quaternion.setFromEuler(pl.euler)
    }, p)
    return page.evaluate(async p => {
        const T = window.__bh.THREE, cam = window.__bh.engine.camera
        const want = new T.Vector3(p.x - cam.position.x, p.y - cam.position.y, p.z - cam.position.z).normalize()
        let err = 9
        for (let i = 0; i < 40; i++) {
            await new Promise(r => setTimeout(r, 50))
            err = cam.getWorldDirection(new T.Vector3()).angleTo(want)
            if (err < 0.01) break
        }
        return err
    }, p)
}

// health pickups of the map: a prey standing near one heals (+1 hp per pickup), which undoes the net hits
const PICKUPS = require(path.join(ROOT, 'shared/maps/hospital.json')).pickups || []
const nearPickup = (s, r = 2.5) => PICKUPS.some(p => Math.hypot(p.x - s.x, p.z - s.z) < r)

// the checker's roomSpot, but never within 2.5 m of a health pickup
async function clearSpot(page, d, k) {
    for (let i = 0; i < 8; i++) {
        const s = await M.roomSpot(page, d, (k + i) % 8)
        if (s && !nearPickup(s)) return s
    }
    return null
}

// the checker's placement: prey A and B walk to spots 4 m and 4.5 m from the hunter, in its room
async function placePrey(hunter, A, B) {
    const sa = await clearSpot(hunter.page, 4, 0), sb = await clearSpot(hunter.page, 4.5, 3)
    if (!sa || !sb) return 'no spot in the hunter room'
    await M.walkTo(A.page, sa.x, sa.z)
    await M.walkTo(B.page, sb.x, sb.z)
    const pa = await M.posOf(A.page), pb = await M.posOf(B.page)
    const short = [[sa, pa, 'A'], [sb, pb, 'B']].filter(([s, p]) => Math.hypot(s.x - p.x, s.z - p.z) > 1.0)
    return short.length ? 'a prey stopped short of its spot (W walk blocked)' : null
}

// shoots at the tracked prey's body until the prey is out (up to 12 aimed shots)
async function shootUntilOut(hunter, prey) {
    await M.sleep(2000)   // prey still; covers any jump-scare stun
    const until = Date.now() + 6000
    while (Date.now() < until && !(await hunter.page.evaluate(() => !!window.__bh.player.peerMesh?.visible))) await M.sleep(250)
    // a prey has 3 hearts, one per net hit; a prey on a health pickup heals, so shoot at the checker's pace (0.9 s) until it is out
    for (let n = 0, tries = 0; n < 8 && tries < 16; tries++) {
        // aim at the prey's own position, 0.4 m above the floor: the tracked peer mesh can still show a prey that is out
        const p = await M.posOf(prey.page)
        const err = await aimAndTurn(hunter.page, { x: p.x, y: 0.4, z: p.z })
        console.log(`  shot ${n + 1}: prey at (${p.x.toFixed(2)}, ${p.z.toFixed(2)}), camera error ${err.toFixed(3)}`)
        const before = await sentOf(hunter.page)
        await M.fire(hunter.page)
        await M.sleep(900)
        if ((await sentOf(hunter.page)) === before) { await M.sleep(1500); continue }   // not sent: stunned, try again
        n++
        if (await isOut(prey.page)) return true
    }
    return isOut(prey.page)
}

// a spot d metres from the target, in the target's room, that the hunter walks to
async function spotAround(page, target, d) {
    return page.evaluate(({ t, d }) => {
        const e = window.__bh.engine
        const room = e.findRoomContaining({ x: t.x, y: 1.7, z: t.z })
        for (let i = 0; i < 8; i++) {
            const ang = i * Math.PI / 4
            const q = { x: t.x + Math.cos(ang) * d, y: 1.7, z: t.z + Math.sin(ang) * d }
            if (e.findRoomContaining(q) === room) return q
        }
        return null
    }, { t: target, d })
}

async function main() {
    const server = await startGameServer({ serverFile: path.join(ROOT, 'server/index.cjs'), port: SERVER_PORT, nodePath: path.join(ROOT, 'node_modules') })
    const front = await startFrontend({ distDir: DIST, port: PAGE_PORT, backendPort: SERVER_PORT })
    fs.mkdirSync(SHOT_DIR, { recursive: true })
    try {
        const pages = []
        for (let i = 0; i < 3; i++) pages.push(await openPage(URL, VIEW))
        await M.lobbyUp(pages)
        await M.startMatch(pages)
        const hunter = pages.find(p => p.role === 'hunter')
        const [A, B] = pages.filter(p => p.role === 'prey')
        check('W1', 'one hunter and two prey in the match', !!hunter && !!A && !!B)

        const gate = await M.ensureFrames(pages)   // every page renders (as the checker's frame gate)
        if (!gate.ok) return check('W2', 'frames advance on every page', false, 'frames did not advance')
        const bad = await placePrey(hunter, A, B)
        if (bad) return check('W2', 'placement for the shot', false, bad)
        const caught = await shootUntilOut(hunter, A)
        check('W2', 'the hunter catches prey A (A is out)', caught, `status ${await statusOf(A.page)}`)
        if (!caught) return
        await M.sleep(1200)

        const st = await statusOf(A.page)
        check('W3', 'prey A is out (dead or escaped)', st === 'dead' || st === 'escaped', `status ${st}`)
        check('W4', 'prey A is in the watch view (body class, HUD hidden)',
            await A.page.evaluate(() => document.body.classList.contains('spectating') && document.getElementById('hud')?.offsetParent === null))

        const bId = await pidOf(B.page)
        let watched = null
        for (let i = 0; i < 40 && watched !== bId; i++) { await M.sleep(250); watched = await watchingOf(A.page) }
        check('W5', "prey A watches prey B (watching is B's id)", watched === bId, `watching ${watched}`)
        const line = await A.page.$eval('#spectate-line', el => el.textContent).catch(() => '')
        check('W6', 'the line says Watching player N', /^Watching player \d+$/.test(line), `line "${line}"`)
        // one living prey: no Next button (nothing to switch to)
        const nextHidden = await A.page.$eval('#spectate-next', el => el.hidden).catch(() => null)
        check('W7', 'Next player is hidden with one living prey', nextHidden === true, `hidden ${nextHidden}`)
        await A.page.evaluate(() => document.getElementById('spectate-next')?.click())
        await M.sleep(300)
        check('W8', 'a click on Next with one living prey keeps the watch on B', (await watchingOf(A.page)) === bId)

        await M.sleep(1200)
        const bp = await M.posOf(B.page)
        const cam = await A.page.evaluate(() => { const c = window.__bh.engine.camera.position; return { x: c.x, z: c.z } })
        const gap = Math.hypot(cam.x - bp.x, cam.z - bp.z)
        check('W9', "the camera is at prey B's eyes (< 1 m)", gap < 1, `gap ${gap.toFixed(2)} m`)
        const srvPos = () => A.page.evaluate(() => { const y = window.__bh.net.match.you; return { x: y.x, z: y.z } })
        const a0 = await srvPos()
        await M.hold(A.page, 'KeyW', 1000)
        await M.sleep(400)
        const a1 = await srvPos()
        const moved = Math.hypot(a1.x - a0.x, a1.z - a0.z)
        check('W10', 'prey A (out) cannot move (the server keeps its position)', moved < 0.05, `moved ${moved.toFixed(2)} m`)
        await A.page.screenshot({ path: SHOT('1-watch-prey-b.png') })
        if (PROOF) await proof('standing', A, B)
        if (PROOF) await proofWalk('walking', A, B)

        if (TOUCH) {
            // touch: no Next button with one living prey, so nothing to tap
            check('W11', 'touch: no Next button with one living prey', nextHidden === true)
            if (PROOF) await proof('touch', A, B)
            await A.page.screenshot({ path: SHOT('2-watch-touch.png') })
            return summary()
        }

        // B hides in the nearest locker of the hospital map: A watches from the locker
        const lockers = require(path.join(ROOT, 'shared/maps/hospital.json')).lockers
        const count = new Map()
        const keyed = lockers.map(l => { const n = count.get(l.room) || 0; count.set(l.room, n + 1); return { key: l.room + '#' + n, room: l.room, x: l.x, z: l.z } })
        const here = await M.posOf(B.page)
        const L = keyed.map(l => ({ ...l, d: Math.hypot(l.x - here.x, l.z - here.z) })).sort((a, b) => a.d - b.d)[0]
        const wl = await M.walkTo(B.page, L.x, L.z, 40000)
        if (wl.ok) await B.page.evaluate(k => window.__bh.socket.emit('hideInLocker', { lockerKey: k }), L.key)
        await M.sleep(1500)
        const hidden = await B.page.evaluate(() => window.__bh.player.isHiding === true)
        check('W12', 'prey B hides in a locker', hidden, `walk ${wl.why}`)
        await M.sleep(1000)
        const lockerView = await A.page.evaluate(() => { const c = window.__bh.engine.camera.position; return { x: c.x, z: c.z } })
        const lg = Math.hypot(lockerView.x - L.x, lockerView.z - L.z)
        check('W13', "A's camera is at the locker (B hidden): within 1.5 m", lg < 1.5, `gap ${lg.toFixed(2)} m`)
        check('W14', 'A still watches B while B is hidden', (await watchingOf(A.page)) === bId)
        if (PROOF) await proof('locker', A, B)
        await A.page.screenshot({ path: SHOT('2-watch-locker.png') })

        // B leaves the locker; the hunter walks 4 m from B and catches it: the match ends for A too
        await B.page.evaluate(() => window.__bh.socket.emit('leaveLocker', {}))
        await M.sleep(1500)
        const sp = await spotAround(hunter.page, await M.posOf(B.page), 4)
        if (sp) await M.walkTo(hunter.page, sp.x, sp.z, 40000)
        await M.sleep(1500)
        const caughtB = await shootUntilOut(hunter, B)
        check('W15', 'the hunter catches prey B (B is out)', caughtB, `status ${await statusOf(B.page)}`)
        await M.sleep(2500)
        const over = await A.page.evaluate(() => {
            const o = document.getElementById('gameover-overlay')
            return !!o && !o.classList.contains('hidden') && getComputedStyle(o).display !== 'none'
        })
        check('W16', 'the match ends: A sees the results screen', over)
        await A.page.screenshot({ path: SHOT('3-results-a.png') })
    } finally {
        await closeAll()
        front.close()
        server.child.kill()
    }
    return summary()
}

function summary() {
    const bad = results.filter(r => !r.ok).length
    console.log(`${results.length - bad} pass, ${bad} fail. shots in ${SHOT_DIR}`)
    process.exitCode = bad ? 1 : 0
}

main().catch(e => { console.error('FAIL run', e); process.exitCode = 1; process.exit(1) })
