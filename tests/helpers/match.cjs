// Lobby and match helpers. Everything that reads game state goes through
// window.__bh (the debug handle) or the visible DOM.
const sleep = ms => new Promise(r => setTimeout(r, ms))

async function waitUntil(page, fn, arg, timeout = 20000, label = 'condition') {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
        try { if (await page.evaluate(fn, arg)) return true } catch {}
        await sleep(150)
    }
    throw new Error(`timeout waiting for ${label}`)
}

// Clicks an element by dispatching click (works even if a test panel overlaps it).
async function clickEl(page, sel) {
    await page.$eval(sel, el => el.click())
}

// Records every socket event in/out so tests can check what the server sent.
async function installLog(page) {
    await page.evaluate(() => {
        const s = window.__bh.socket
        window.__log = []
        s.onAny((ev, ...args) => {
            let full = ''
            try { full = JSON.stringify(args) } catch {}
            // hp: read from the full payload, before the text is cut for display
            const a0 = args[0] || {}
            // hp: the server says this prey was hit (netHit names the target); hit: the server found a prey for this shot
            const hp = ev === 'netHit' && a0.target === window.__bh.net.match.pid
            window.__log.push({ t: performance.now(), dir: 'in', ev, a: full.slice(0, 300), hp, hit: ev === 'netFired' && !!a0.hitId })
        })
        const emit = s.emit
        s.emit = function (ev, ...a) {
            const e = { t: performance.now(), dir: 'out', ev }
            if (ev === 'netFired') {
                // keep the hunter's own shot record (ray result) for diagnosis
                try { e.a = JSON.stringify(a[0]).slice(0, 400); e.hitPrey = !!(a[0] && a[0].hit && a[0].hit.hitPrey); e.hasHit = !!(a[0] && a[0].hit && a[0].hit.hasHit) } catch {}
            }
            window.__log.push(e)
            return emit.call(this, ev, ...a)
        }
    })
}

// Host on pages[0], join the rest, return the room code.
async function lobbyUp(pages) {
    const [host, ...rest] = pages
    await waitUntil(host.page, () => !!document.getElementById('btn-host'), null, 20000, 'lobby')
    await clickEl(host.page, '#btn-host')
    await waitUntil(host.page, () => {
        const t = document.getElementById('room-code')?.textContent || ''
        return t.length > 0 && t !== '----'
    }, null, 15000, 'room code')
    const code = (await host.page.$eval('#room-code', el => el.textContent.trim()))
    for (const p of rest) {
        await p.page.type('#code-input', code)
        await clickEl(p.page, '#btn-join')
    }
    const n = pages.length
    await waitUntil(host.page, n => (document.getElementById('player-count')?.textContent || '').includes(`${n}/`), n, 15000, 'player count')
    return code
}

// Starts the match from the host, skips the 3 s intro on every page, waits
// until each page has a player and peers. Returns roles by page.
async function startMatch(pages) {
    const [host] = pages
    await waitUntil(host.page, () => {
        const b = document.getElementById('btn-start-game')
        return b && !b.classList.contains('hidden')
    }, null, 15000, 'start button')
    await clickEl(host.page, '#btn-start-game')
    for (const p of pages) {
        await waitUntil(p.page, () => !document.getElementById('hud')?.classList.contains('hidden'), null, 90000, 'HUD visible')
    }
    for (const p of pages) await p.page.bringToFront()
    for (const p of pages) {
        await p.page.evaluate(() => {
            const ci = document.getElementById('controls-intro')
            if (ci && !ci.classList.contains('hidden')) ci.click()
        })
    }
    for (const p of pages) {
        await waitUntil(p.page, () => !!(window.__bh && window.__bh.player && window.__bh.player.peerPosition), null, 90000, 'player ready')
        await installLog(p.page)
    }
    for (const p of pages) p.role = await roleOf(p.page)
    return pages
}

async function roleOf(page) {
    const t = await page.$eval('#hud-role', el => el.textContent)
    return /hunter/i.test(t) ? 'hunter' : 'prey'
}

const posOf = page => page.evaluate(() => { const p = window.__bh.player.position; return { x: p.x, y: p.y, z: p.z } })
const peerPosOf = page => page.evaluate(() => { const p = window.__bh.player.peerPosition; return { x: p.x, y: p.y, z: p.z } })

// Teleports this client's player (debug handle use).
const setPos = (page, x, y, z) => page.evaluate((x, y, z) => window.__bh.player.position.set(x, y, z), x, y, z)

// Walks this client's player to (x, z) with real keys: the route goes through doors (E at a closed door),
// W is held along the route and the view turns as a mouse would. A straight line is not used: walls stop it.
const drive = require('./drive.cjs')
async function walkTo(page, x, z, timeoutMs = 60000) {
    await page.bringToFront()
    const P = { page }
    if (!(await page.evaluate(() => !!window.__route))) await drive.installRouter(P)
    const res = await drive.walkTo(P, x, z, { reach: 0.8, timeoutMs })   // true, or why it stopped: 'no route' / 'timeout'
    return { ...(await posOf(page)), ok: res === true, why: res === true ? 'arrived' : res }
}

// Sets yaw so the camera faces the given direction (same as a mouse turn).
const setYaw = (page, yaw) => page.evaluate(yaw => {
    const pl = window.__bh.player
    pl.euler.y = yaw
    pl.camera.quaternion.setFromEuler(pl.euler)
}, yaw)

// Yaw that points from (from) toward (to) in the game's camera convention.
const yawTo = (from, to) => Math.atan2(-(to.x - from.x), -(to.z - from.z))

const dist2 = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)

async function hold(page, key, ms) {
    await page.bringToFront()
    await page.keyboard.down(key)
    await sleep(ms)
    await page.keyboard.up(key)
}

const hudHearts = page => page.$eval('#hud-hp', el => (el.textContent.match(/\u2764/g) || []).length).catch(() => -1)

// Fire the net gun from the hunter with a mouse click at screen centre.
async function fire(page) {
    await page.bringToFront()
    const vp = page.viewport()
    await page.mouse.click(Math.round(vp.width / 2), Math.round(vp.height / 2))
}

const logCount = (page, ev, since = 0) => page.evaluate((ev, since) =>
    (window.__log || []).filter(e => e.ev === ev || e.dir === 'out' && e.ev === ev).filter(e => e.t >= since).length, ev, since)

const now = page => page.evaluate(() => performance.now())

// Overlay visible?
const visible = (page, id) => page.evaluate(id => {
    const el = document.getElementById(id)
    if (!el) return false
    const cs = getComputedStyle(el)
    return !el.classList.contains('hidden') && cs.display !== 'none' && cs.visibility !== 'hidden'
}, id)

// Frame gate: every page must render at least minFps before a check is trusted.
async function frameDelta(page, ms = 500) {
    const read = () => page.evaluate(() => window.__bh?.engine?.renderer?.info?.render?.frame ?? -1)
    const a = await read()
    await sleep(ms)
    const b = await read()
    return { a, b, delta: b - a, fps: (b - a) / (ms / 1000) }
}

async function ensureFrames(pages, minFps = 20, timeout = 20000) {
    const deadline = Date.now() + timeout
    let last = []
    while (Date.now() < deadline) {
        last = []
        for (const p of pages) last.push(await frameDelta(p.page))
        if (last.every(x => x.fps >= minFps)) return { ok: true, last }
    }
    return { ok: false, last }
}

// Nearest-to-hunter point at distance d in the hunter's own room, starting at angle index k.
async function roomSpot(hunterPage, d, k) {
    return hunterPage.evaluate((d, k) => {
        const e = window.__bh.engine, p = window.__bh.player.position
        const room = e.findRoomContaining(p)
        for (let i = 0; i < 8; i++) {
            const a = ((i + k) % 8) * Math.PI / 4
            const t = { x: p.x + Math.cos(a) * d, y: p.y, z: p.z + Math.sin(a) * d }
            if (e.findRoomContaining(t) === room) return t
        }
        return null
    }, d, k)
}

module.exports = {
    frameDelta, ensureFrames, roomSpot,
    sleep, waitUntil, clickEl, installLog, lobbyUp, startMatch, roleOf,
    posOf, peerPosOf, setPos, walkTo, setYaw, yawTo, dist2, hold, hudHearts, fire, logCount, now, visible,
}
