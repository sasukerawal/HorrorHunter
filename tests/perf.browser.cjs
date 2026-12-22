// tests/perf.browser.cjs — frame times, shader compiles and memory in one match, PC or phone page.
//   SERVER_DIR=<server dir> PAGE_URL=<static build> [MAP=hospital|lab|overgrown] [QUALITY=low|high]
//   node tests/perf.browser.cjs <pc|phone> <hunter|prey> [walk-seconds]
// The test hosts the server in its own process (as tests/phone.browser.cjs). The measured page is the first one
// (the host); the second page is the other player. Output: one RES line of numbers, and one line per shader
// compile during play with the frame it happened in.
'use strict'

const path = require('path')
const SERVER_DIR = process.env.SERVER_DIR
if (SERVER_DIR) {
    const { Match } = require(path.join(SERVER_DIR, 'match.cjs'))
    const place = Match.prototype.place
    Match.prototype.place = function (now) { global.__match = this; return place.call(this, now) }
    const tick = Match.prototype.tick
    Match.prototype.tick = function (now) { const out = tick.call(this, now); if (this.__extra && this.__extra.length) { out.push(...this.__extra); this.__extra = null } return out }
    const sess = require(path.join(SERVER_DIR, 'session.cjs'))
    const attachOrig = sess.attachSession
    sess.attachSession = (io, opts) => { global.__attached = attachOrig(io, opts); return global.__attached }
    process.env.PORT = process.env.PORT || '3581'
    require(path.join(SERVER_DIR, 'index.cjs'))
}
const { openPage, closeAll } = require('./helpers/browser.cjs')
const { lobbyUp, startMatch, waitUntil, sleep, roleOf } = require('./helpers/match.cjs')

const PAGE_URL = process.env.PAGE_URL
if (!PAGE_URL) { console.error('set PAGE_URL'); process.exit(2) }
const [, , device = 'pc', wantRole = 'hunter', walkArg = '12'] = process.argv
const WALK_MS = Number(walkArg) * 1000
const MAP = process.env.MAP || 'hospital'
const QUAL = process.env.QUALITY ? `?quality=${process.env.QUALITY}` : ''
const PHONE = { width: 390, height: 844, mobile: true, touch: true }

// Installed on the measured page: frame times, the shader programs as they appear, memory counts
const INSTALL = (walkMs) => {
    const B = window.__bh, R = B.engine.renderer, I = R.info
    window.__perf = { t0: 0, frames: [], grow: [], marks: [], p0: I.programs.length, n: 0 }
    const fxInfo = () => {
        const tags = {}, kinds = {}
        B.engine.scene.traverseVisible((ob) => {
            if (!ob.isMesh) return
            for (const x of (Array.isArray(ob.material) ? ob.material : [ob.material])) {
                const t = x.userData && x.userData.fxBase ? x.userData.fxBase.tags.join('+') : '-'
                tags[t] = (tags[t] || 0) + 1
                const k = `${x.type}:${ob.name || ob.type}:${ob.isSkinnedMesh ? 'skin' : ''}`
                kinds[k] = (kinds[k] || 0) + 1
            }
        })
        const lt = {}
        B.engine.scene.traverseVisible((ob) => { if (ob.isLight) { const k = ob.type + (ob.castShadow ? 'S' : ''); lt[k] = (lt[k] || 0) + 1 } })
        return JSON.stringify(tags) + ' lights ' + JSON.stringify(lt) + ' ' + Object.keys(kinds).slice(0, 14).join(' ; ')
    }
    window.__fxInfo = fxInfo
    const P = window.__perf
    const o = window.requestAnimationFrame.bind(window)
    let seen = I.programs.length
    const materialsInView = () => {
        const names = new Set()
        B.engine.scene.traverseVisible((ob) => {
            if (!ob.isMesh) return
            const m = ob.material
            ;(Array.isArray(m) ? m : [m]).forEach((x) => names.add(x.name || x.type))
        })
        return [...names].slice(0, 12).join(',')
    }
    // ATTRIB=1: which objects are drawn for the first time in each frame (their materials, names, parents)
    const T = B.THREE, fr = new T.Frustum(), pm = new T.Matrix4(), drawnMats = new Set(), firstOf = []
    const firstDrawn = () => {
        const cam = B.engine.camera
        cam.updateMatrixWorld()
        pm.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)
        fr.setFromProjectionMatrix(pm)
        const out = []
        B.engine.scene.traverseVisible((ob) => {
            if (!ob.isMesh || !fr.intersectsObject(ob)) return
            for (const m of (Array.isArray(ob.material) ? ob.material : [ob.material])) {
                if (drawnMats.has(m)) continue
                drawnMats.add(m)
                out.push(`${m.type}/${ob.name || ob.type}<${ob.parent && (ob.parent.name || ob.parent.type)}>${m.transparent ? ' T' : ''}${m.toneMapped === false ? ' noTone' : ''}`)
            }
        })
        return out
    }
    window.requestAnimationFrame = (f) => o((t) => {
        const s = performance.now()
        const att = window.__attrib ? firstDrawn() : null
        f(t)
        if (att && att.length) firstOf.push({ at: s, list: att })
        const js = performance.now() - s
        P.frames.push([s, js])
        if (I.programs.length > seen) {
            window.__lastRaw = I.programs.slice(seen).map((p) => String(p.cacheKey))
            const add = I.programs.slice(seen).map((p) => { const k = String(p.cacheKey || '').split(','); return k[0] + ' lights dir' + k[32] + ' pt' + k[33] + ' spot' + k[34] + ' hemi' + k[36] + ' rect' + k[37] + ' shadowPt' + k[39] + ' tone' + k[44] + ' map' + (k.slice(4, 27).filter((x) => x === 'true').length) })
            P.grow.push({ at: s, js, n: add.length, add, view: materialsInView(), fx: fxInfo(), raw: window.__lastRaw.slice(0, 2), marks: P.marks.filter((m) => s - m[1] < 1200).map((m) => m[0]).join('+'), first: firstOf.filter((x) => Math.abs(x.at - s) < 60).flatMap((x) => x.list).slice(0, 14) })
            seen = I.programs.length
        }
    })
    P.t0 = performance.now()
    P.walkEnd = P.t0 + walkMs
}

const SUMMARY = (from) => {
    const P = window.__perf, F = P.frames.filter((f) => f[0] >= from)
    const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length * p)] || 0 }
    const gaps = F.slice(1).map((f, i) => f[0] - F[i][0])
    const span = F.length ? (F[F.length - 1][0] - F[0][0]) / 1000 : 1
    return {
        fps: +(F.length / span).toFixed(1),
        gapP95: +q(gaps, 0.95).toFixed(0),
        gapMax: +Math.max(0, ...gaps).toFixed(0),
        over50: gaps.filter((g) => g > 50).length,
        over100: gaps.filter((g) => g > 100).length,
        jsMax: +Math.max(0, ...F.map((f) => f[1])).toFixed(0),
        jsP95: +q(F.map((f) => f[1]), 0.95).toFixed(1),
        programs: window.__bh.engine.renderer.info.programs.length,
        geometries: window.__bh.engine.renderer.info.memory.geometries,
        textures: window.__bh.engine.renderer.info.memory.textures,
        heapMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null,
    }
}

async function makeMatch(role) {
    for (let attempt = 1; attempt <= 8; attempt++) {
        const host = await openPage(PAGE_URL + QUAL, device === 'phone' ? { ...PHONE } : { width: 1280, height: 720 })
        const other = await openPage(PAGE_URL + QUAL, { width: 1280, height: 720 })
        const pages = [host, other]
        if (device === 'phone') await host.page.setUserAgent('Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36')
        const cdp = await host.page.createCDPSession()
        if (device === 'phone' && process.env.CPU) await cdp.send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.CPU) })
        await waitUntil(host.page, () => !!document.getElementById('btn-host'), null, 60000, 'lobby')
        await lobbyUp([{ page: host.page }, { page: other.page }])
        const t = Date.now()
        await startMatch([{ page: host.page }, { page: other.page }])
        const loadMs = Date.now() - t
        const got = await roleOf(host.page)
        if (got !== role) { say(`  room ${attempt}: measured page is ${got}, need ${role}; errors ${JSON.stringify((host.page.__errors || []).slice(0, 2))}; new room`); await closeBoth(host, other); continue }
        return { host, other, loadMs }
    }
    throw new Error(`no ${role} for the measured page in 8 rooms`)
}

const say = (s) => console.log(s)
async function closeBoth(a, b) { await a.browser.close(); await b.browser.close() }

;(async () => {
    try {
        const L = await makeMatch(wantRole)
        const page = L.host.page
        const bytesStart = await page.evaluate(() => window.__bh.engine.renderer.info.programs.length)
        if (process.env.ATTRIB) await page.evaluate(() => { window.__attrib = true })
        if (process.env.RECOMPILE) { const d = await page.evaluate(async () => { const I = window.__bh.engine.renderer.info; const a = I.programs.length; await window.__bh.engine.compileAll(); return [a, I.programs.length] }); say(`RECOMPILE programs ${d[0]} -> ${d[1]}`) }
        await page.evaluate(INSTALL, WALK_MS)
        const from = await page.evaluate(() => window.__perf.t0)
        // walk forward and turn through the rooms; the hunter fires every 2 s at the other player
        await page.evaluate(() => {
            const k = (t) => document.dispatchEvent(new KeyboardEvent(t, { code: 'KeyW', key: 'w', bubbles: true }))
            k('keydown')
            window.__turn = setInterval(() => { const b = window.__bh; b.player.euler.y += 0.04; b.engine.camera.quaternion.setFromEuler(b.player.euler) }, 33)
        })
        const fireEvery = wantRole === 'hunter'
        const start = Date.now()
        let shots = 0
        const endAt = start + WALK_MS
        while (Date.now() < endAt) {
            await sleep(400)
            if (fireEvery && !process.env.NOSHOT && (Date.now() - start) % 2000 < 400) { await page.evaluate(() => window.__perf.marks.push(['shot', performance.now()])); await page.mouse.click(640, 360); shots++ }
            if (global.__match && Date.now() - start > WALK_MS / 4 && !global.__hitDone && wantRole === 'hunter') {
                global.__hitDone = true
                const m = global.__match, pid = [...m.players.keys()].find((id) => id !== m.hunterId), pr = m.players.get(pid)
                await page.evaluate(() => window.__perf.marks.push(['hit', performance.now()]))
                const ev = []
                m._damage(pr, 1, m.lastNow || 0, ev)
                m.__extra = [...(m.__extra || []), ...ev]
            }
            if (global.__match && Date.now() - start > WALK_MS / 2 && !global.__exitOpened) {
                global.__exitOpened = true
                await page.evaluate(() => window.__perf.marks.push(['exit', performance.now()]))
                const ev = []
                global.__match._openExit(global.__match.lastNow || 0, ev)
                global.__match.__extra = [...(global.__match.__extra || []), ...ev]
            }
        }
        await page.evaluate(() => { clearInterval(window.__turn); document.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW', key: 'w', bubbles: true })) })
        const res = await page.evaluate(SUMMARY, from)
        const grow = await page.evaluate(() => window.__perf.grow.map((g) => ({ at: Math.round(g.at), js: Math.round(g.js), n: g.n, add: g.add, view: g.view, marks: g.marks, first: g.first, fx: g.fx, raw: g.raw })))
        const marks = await page.evaluate((f) => window.__perf.marks.map((m) => [m[0], Math.round(m[1] - f)]), from)
        say(`MARKS ${JSON.stringify(marks)}`)
        say(`RES ${device} ${wantRole} ${MAP}${QUAL} load ${L.loadMs}ms shots ${shots} ${JSON.stringify(res)}`)
        for (const g of grow) say(`GROW ${device} ${wantRole} ${MAP} at ${Math.round(g.at - from)} js ${g.js}ms +${g.n} marks[${g.marks}] RAW ${JSON.stringify(g.raw)} fx[${g.fx}] first[${(g.first || []).join(' ; ')}] ${g.add.slice(0, 2).join(' | ').slice(0, 200)}`)
        void bytesStart
        await closeBoth(L.host, L.other)
    } catch (e) {
        say('ERR ' + String(e.message || e).split('\n')[0])
    } finally {
        await closeAll()
        process.exit(0)
    }
})()
