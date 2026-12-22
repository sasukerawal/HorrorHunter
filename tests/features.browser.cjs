// Browser match, 1 hunter and 1 prey (two browsers), for the decoy, breath and blackout features. About a minute.
//   F1  the prey throws a decoy (G): the count goes down, the hunter hears a sound with x and z only
//   F2  the prey hides in the nearest locker and holds Space: the ring shows; the hold ends in a gasp; nothing reaches the hunter
//   F3  the prey leaves the locker, is frightened: the lamps of its room dim (fade out, dark, fade in), once
//   F4  the cooldown: a second blackout does not come within the cooldown
// Usage: node tests/features.browser.cjs     (DIST = the built client; CHECK_PAGE_PORT / CHECK_SERVER_PORT for the ports)
const path = require('path')
const fs = require('fs')
const { startGameServer, startFrontend } = require('./helpers/servers.cjs')
const { openPage, closeAll } = require('./helpers/browser.cjs')
const M = require('./helpers/match.cjs')

const ROOT = path.resolve(__dirname, '..')
const DIST = path.resolve(process.env.DIST || path.join(ROOT, 'dist'))
const PAGE_PORT = Number(process.env.CHECK_PAGE_PORT || 5591)
const SERVER_PORT = Number(process.env.CHECK_SERVER_PORT || 3591)
const URL = `http://localhost:${PAGE_PORT}?lowspec=1`
const VIEW = { width: 1280, height: 720 }

const results = []
const check = (id, text, ok, why = '') => {
    results.push({ id, ok: !!ok })
    console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${text}${ok || !why ? '' : ' - ' + why}`)
}

// every feature event of a page, recorded in the page
const LISTEN = `(() => { window.__feat = []; for (const t of ['decoy', 'breath', 'breathEnd', 'gasp', 'blackout', 'denied']) window.__bh.net.on(t, d => window.__feat.push({ t, d: { ...d }, at: performance.now() })) })()`
const eventsOf = (page, type) => page.evaluate(t => (window.__feat || []).filter(e => e.t === t).map(e => e.d), type)
const ringOn = page => page.evaluate(() => { const r = document.getElementById('breath-ring'); return !!r && r.classList.contains('on') })
const decoysLeft = page => page.evaluate(() => window.__bh.net.match.mine?.decoys ?? null)
const holdingOf = page => page.evaluate(() => window.__bh.net.match.mine?.holding ?? null)
const dimOf = (page, room) => page.evaluate(r => window.__features.dimAt(r), room)

// the nearest locker of the map, walked to and hidden in (as tests/watch.browser.cjs does)
async function hideNearest(prey) {
    const lockers = require(path.join(ROOT, 'shared/maps/hospital.json')).lockers
    const count = new Map()
    const keyed = lockers.map(l => { const n = count.get(l.room) || 0; count.set(l.room, n + 1); return { key: l.room + '#' + n, room: l.room, x: l.x, z: l.z } })
    const here = await M.posOf(prey.page)
    const L = keyed.map(l => ({ ...l, d: Math.hypot(l.x - here.x, l.z - here.z) })).sort((a, b) => a.d - b.d)[0]
    const wl = await M.walkTo(prey.page, L.x, L.z, 40000)
    if (wl.ok) await prey.page.evaluate(k => window.__bh.socket.emit('hideInLocker', { lockerKey: k }), L.key)
    await M.sleep(1200)
    return { ok: wl.ok && (await prey.page.evaluate(() => window.__bh.player.isHiding === true)), L }
}

async function main() {
    const server = await startGameServer({ serverFile: path.join(ROOT, 'server/index.cjs'), port: SERVER_PORT, nodePath: path.join(ROOT, 'node_modules') })
    const front = await startFrontend({ distDir: DIST, port: PAGE_PORT, backendPort: SERVER_PORT })
    try {
        const pages = []
        for (let i = 0; i < 2; i++) pages.push(await openPage(URL, VIEW))
        await M.lobbyUp(pages)
        await M.startMatch(pages)
        const hunter = pages.find(p => p.role === 'hunter')
        const prey = pages.find(p => p.role === 'prey')
        check('F0', 'one hunter and one prey in the match', !!hunter && !!prey)
        if (!hunter || !prey) return summary()
        const gate = await M.ensureFrames(pages)
        if (!gate.ok) return check('F0b', 'frames advance on both pages', false)
        for (const p of pages) await p.page.evaluate(LISTEN)

        // F1: the decoy
        await M.sleep(800)
        const before = await decoysLeft(prey.page)
        await prey.page.keyboard.press('KeyG')
        await M.sleep(700)
        const after = await decoysLeft(prey.page)
        check('F1a', 'the prey throws a decoy: the count goes from 2 to 1', before === 2 && after === 1, `before ${before} after ${after} denied ${JSON.stringify(await eventsOf(prey.page, 'denied'))}`)
        const heard = await eventsOf(hunter.page, 'decoy')
        check('F1b', 'the hunter hears one sound at x, z', heard.length === 1 && typeof heard[0].x === 'number' && typeof heard[0].z === 'number', JSON.stringify(heard))
        check('F1c', 'the sound names no thrower (no id, no from)', heard.length === 1 && heard[0].id === undefined && heard[0].from === undefined && heard[0].prey === undefined)

        // F2: breath in a locker
        const h = await hideNearest(prey)
        check('F2a', 'the prey is hidden in a locker', h.ok, h.L ? `locker ${h.L.key}` : '')
        if (!h.ok) return summary()
        await prey.page.keyboard.down('Space')
        await M.sleep(900)
        check('F2b', 'the breath ring shows while holding', await ringOn(prey.page))
        check('F2c', 'the server says the prey is holding (rest of state)', (await holdingOf(prey.page)) === true)
        const breath = (await eventsOf(prey.page, 'breath'))[0]
        check('F2d', 'the hold is 2.5 s to 5 s', breath && breath.ms >= 2500 && breath.ms <= 5000, JSON.stringify(breath))
        check('F2e', 'the hunter gets no breath event', (await eventsOf(hunter.page, 'breath')).length === 0)
        await M.sleep((breath?.ms ?? 5000) + 400)   // let it run out
        await prey.page.keyboard.up('Space')
        await M.sleep(300)
        check('F2f', 'the hold ends: the ring hides', !(await ringOn(prey.page)))
        const gasps = await eventsOf(prey.page, 'gasp')
        check('F2g', 'the hold runs out in a gasp at the locker', gasps.length >= 1, `gasps ${gasps.length}`)
        check('F2h', 'the hunter is far: no gasp for the hunter', (await eventsOf(hunter.page, 'gasp')).length === 0)
        const again = await prey.page.evaluate(() => { window.__bh.net.breathHold(); return true })
        await M.sleep(300)
        check('F2i', 'recovery: a new hold is refused for a while', again && (await eventsOf(prey.page, 'breath')).length === 1)

        // F3: the blackout, once the prey is out of the locker and frightened
        await prey.page.evaluate(() => window.__bh.socket.emit('leaveLocker', {}))
        await M.sleep(900)
        let blk = null
        const until = Date.now() + 12000
        while (!blk && Date.now() < until) {
            await prey.page.evaluate(() => { for (let i = 0; i < 4; i++) window.__bh.net.noise(1) })
            await M.sleep(300)
            blk = (await eventsOf(prey.page, 'blackout'))[0] || null
        }
        check('F3a', 'frightened, the prey gets the blackout of its room', !!blk, blk ? `room ${blk.room}` : 'no blackout')
        if (blk) console.log('  lamp rooms', JSON.stringify(await prey.page.evaluate(() => [...new Set((window.__bh.engine.mapData?.roomLights || []).map(x => x.name))])), 'blackout room', blk.room)
        if (blk) {
            const t0 = Date.now()
            await M.sleep(1700)
            const mid = await dimOf(prey.page, blk.room)
            await M.sleep(2000)
            const dark = await dimOf(prey.page, blk.room)
            await M.sleep(Math.max(0, 6500 - (Date.now() - t0)))
            const back = await dimOf(prey.page, blk.room)
            check('F3b', 'the blackout is dark during its hold (dim >= 0.9)', dark !== null && dark >= 0.9, `dim ${dark}`)
            check('F3c', 'the lamps come back after it (dim 0)', back !== null && back <= 0.05, `dim ${back} (mid ${mid})`)
            if (dark === null) {
                // the map has no lamps in this room: the dim path is checked on a room that has them
                const lit = await prey.page.evaluate(() => { const L = window.__bh.engine.mapData.roomLights[0]; const e = window.__bh.engine; e.setRoomDim(L.name, 1); return new Promise(r => setTimeout(() => { const v = L.light.intensity; e.setRoomDim(L.name, 0); r({ room: L.name, v, base: L.light.userData.baseIntensity ?? 5 }) }, 200)) })
                check('F3d', 'a lamp at dim 1 is dark (the lamp room ' + lit.room + ' is checked directly)', lit.v <= 0.02 * lit.base, JSON.stringify(lit))
            }
        }

        // F4: the cooldown holds fear at 100% for 10 s; the second blackout must wait
        const count = (await eventsOf(prey.page, 'blackout')).length
        const end = Date.now() + 10000
        while (Date.now() < end) { await prey.page.evaluate(() => window.__bh.net.fearUpdate(1)); await M.sleep(300) }
        check('F4', 'a second blackout does not come within the cooldown', (await eventsOf(prey.page, 'blackout')).length === count, `count ${count}`)
        summary()
    } finally {
        await closeAll().catch(() => {})
        front.close()
        server.child.kill()
    }

    function summary() {
        const failed = results.filter(r => !r.ok)
        console.log(`\n${results.length - failed.length} of ${results.length} checks passed`)
        if (failed.length) process.exitCode = 1
        return undefined
    }
}

main()
    .catch(err => { console.error(err); process.exitCode = 1 })
    .finally(() => process.exit(process.exitCode || 0))
