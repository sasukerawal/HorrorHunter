// Drives a player with the real keys: W held, E at closed doors; yaw is the mouse-look path (player.euler).
const { ROUTER_SRC } = require('./route.cjs')
const { sleep } = { sleep: (ms) => new Promise((r) => setTimeout(r, ms)) }
const state = (P) => P.page.evaluate(() => {
    const b = window.__bh, p = b.player
    return { x: p.position.x, z: p.position.z, role: p.role, hidden: !!p.isHiding,
        doors: b.engine.doors.filter((d) => !d.isOpen).map((d) => ({ key: d.key, x: d.position.x, z: d.position.z })) }
})
async function installRouter(P) { await P.page.evaluate(ROUTER_SRC) }
// walk to (tx, tz) along the router; returns true when within `reach` metres
async function walkTo(P, tx, tz, { reach = 1.2, timeoutMs = 90000, log = () => {} } = {}) {
    const end = Date.now() + timeoutMs
    let route = null, replanAt = 0, lastE = 0
    try {
        for (;;) {
            if (Date.now() > end) return 'timeout'
            const s = await state(P)
            const d = Math.hypot(tx - s.x, tz - s.z)
            if (!route || Date.now() > replanAt) {
                route = await P.page.evaluate((fx, fz, x, z, r) => window.__route.plan(fx, fz, x, z, r), s.x, s.z, tx, tz, s.role)
                replanAt = Date.now() + 2000
                if (!route) { log('no route'); return 'no route' }
            }
            // progress = the route point nearest to the player; aim a little AHEAD of it (never back to the start)
            let at = 0, best = Infinity
            route.forEach((q, i) => { const e = Math.hypot(q.x - s.x, q.z - s.z); if (e < best) { best = e; at = i } })
            // arrived = little walking left along the route (a straight line would count through walls)
            let left = 0
            for (let i = at + 1; i < route.length; i++) left += Math.hypot(route[i].x - route[i - 1].x, route[i].z - route[i - 1].z)
            if (left <= reach && d <= reach + 0.5) return true
            const w = route[Math.min(route.length - 1, at + 2)] ?? { x: tx, z: tz }
            // a closed door right in front: E (real key). The server answers with doorChanged.
            const ahead = route.slice(at, at + 9)
            const near = s.doors.find((q) => Math.hypot(q.x - s.x, q.z - s.z) < 1.9 && ahead.some((r) => Math.hypot(q.x - r.x, q.z - r.z) < 0.8))
            if (near && Date.now() - lastE > 1500) {
                lastE = Date.now()
                await P.page.keyboard.press('KeyE')
                await sleep(250)
                continue
            }
            await P.page.evaluate((wx, wz) => { const p = window.__bh.player; p.euler.y = Math.atan2(-(wx - p.position.x), -(wz - p.position.z)) }, w.x, w.z)
            await P.page.keyboard.down('KeyW')
            await sleep(120)
        }
    } finally {
        await P.page.keyboard.up('KeyW').catch(() => {})
    }
}
module.exports = { installRouter, walkTo, state }

// Turns the player's view (mouse-look path) toward (x, z) with the given pitch.
const faceTo = (P, x, z, pitch = -0.15) => P.page.evaluate((x, z, pitch) => {
    const b = window.__bh, p = b.player
    p.euler.x = pitch
    p.euler.y = Math.atan2(-(x - p.position.x), -(z - p.position.z))
    b.engine.camera.quaternion.setFromEuler(p.euler)
}, x, z, pitch)
module.exports.faceTo = faceTo
