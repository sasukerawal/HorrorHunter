// tests/phone.browser.cjs — a 390x844 touch phone and a PC page in one browser pair.
// Run (the test hosts the game server in its own process):
//   SERVER_DIR=<path to server/> PAGE_URL=http://localhost:<static>/ node tests/phone.browser.cjs <scenario>
// The build must be served on PAGE_URL and point at the same backend. Scenarios:
//   locker, monitor, firstaid, exit, hunter, again-phone-host, again-pc-host
// Proofs come from the server's own match and lobby objects. The page is never teleported: the server sends a
// correction, as in a real match.
'use strict'

const path = require('path')
const SERVER_DIR = process.env.SERVER_DIR
if (SERVER_DIR) {
    // test-only: keep the Match the server creates, and the attachSession result (lobbies)
    const { Match } = require(path.join(SERVER_DIR, 'match.cjs'))
    const sess = require(path.join(SERVER_DIR, 'session.cjs'))
    const attachOrig = sess.attachSession
    sess.attachSession = (io, opts) => { global.__attached = attachOrig(io, opts); return global.__attached }
    const place = Match.prototype.place
    Match.prototype.place = function (now) { global.__match = this; return place.call(this, now) }
    const tick = Match.prototype.tick
    Match.prototype.tick = function (now) { const out = tick.call(this, now); if (this.__extra && this.__extra.length) { out.push(...this.__extra); this.__extra = null } return out }
    process.env.PORT = process.env.PORT || '3581'
    require(path.join(SERVER_DIR, 'index.cjs'))
}
const { openPage, closeAll } = require('./helpers/browser.cjs')
const { waitUntil, sleep } = require('./helpers/match.cjs')

const PAGE_URL = process.env.PAGE_URL
if (!PAGE_URL) { console.error('set PAGE_URL to a served build'); process.exit(2) }
const PHONE = { width: 390, height: 844, mobile: true, touch: true }
const UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36'
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a))
const M = () => global.__match
const say = (s) => console.log(s)
const check = (ok, text) => say(`${ok ? 'PASS' : 'FAIL'} ${text}`)

const srv = (pid) => { const p = M().players.get(pid); return p ? { x: +p.x.toFixed(2), z: +p.z.toFixed(2), hp: p.hp, hidden: !!p.hidden, room: p.room, escaped: !!p.escaped, role: p.role } : null }

// The recorder keeps net events on the page; installed again after every reload
const RECORD = () => {
    window.__ev = []
    window.__live = false
    window.__bh.net.on('*', (t, d) => { window.__ev.push({ t, d: JSON.parse(JSON.stringify(d ?? null)) }); if (t === 'matchLive') window.__live = true })
}

// Host and join through the real lobby screen. The host is the PC, or the phone when phoneHosts is set
async function makeRoom(wantRole, phoneHosts) {
    for (let attempt = 1; attempt <= 8; attempt++) {
        const pc = await openPage(PAGE_URL, { width: 1280, height: 720 })
        const phone = await openPage(PAGE_URL, { ...PHONE })
        await phone.page.setUserAgent(UA)
        await waitUntil(phone.page, () => !!(window.__bh && window.__bh.net), null, 60000, 'phone client')
        await waitUntil(pc.page, () => !!(window.__bh && window.__bh.net), null, 60000, 'pc client')
        await phone.page.evaluate(RECORD)
        await pc.page.evaluate(RECORD)
        const hostP = phoneHosts ? phone : pc
        const joinP = phoneHosts ? pc : phone
        const close = async () => { await pc.browser.close(); await phone.browser.close() }
        await waitUntil(hostP.page, () => !!document.getElementById('btn-host'), null, 60000, 'host lobby')
        await hostP.page.evaluate(() => { document.getElementById('btn-host').click() })
        await waitUntil(hostP.page, () => { const t = document.getElementById('room-code')?.textContent || ''; return t.length > 0 && t !== '----' }, null, 20000, 'room code')
        const code = await hostP.page.$eval('#room-code', e => e.textContent.trim())
        await joinP.page.evaluate(() => { const i = document.getElementById('code-input'); i.value = '' })
        await joinP.page.type('#code-input', code)
        await joinP.page.evaluate(() => { document.getElementById('btn-join').click() })
        await waitUntil(hostP.page, () => document.querySelectorAll('#player-list li').length === 2, null, 20000, 'two players')
        await hostP.page.evaluate(() => { document.getElementById('btn-start-game').click() })
        await waitUntil(phone.page, () => !!(window.__bh && window.__bh.player && window.__bh.player.role), null, 60000, 'phone role')
        const role = await phone.page.evaluate(() => window.__bh.player.role)
        if (wantRole && role !== wantRole) { say(`  lobby ${attempt}: phone is ${role}, need ${wantRole}; new room`); await close(); continue }
        await waitUntil(phone.page, () => window.__live === true, null, 60000, 'phone matchLive')
        await waitUntil(pc.page, () => window.__live === true, null, 60000, 'pc matchLive')
        const ids = await phone.page.evaluate(() => ({ me: window.__bh.net.match.pid, hunter: window.__bh.net.match.hunterId }))
        const preyPid = [...M().players.keys()].find(id => id !== ids.hunter)
        return { pc, phone, close, code, role, me: ids.me, preyPid, hunterPid: ids.hunter, hostIsPhone: !!phoneHosts }
    }
    throw new Error(`no ${wantRole} for the phone in 8 rooms`)
}

// Touch on the phone through CDP; every active point is sent with each event
function touchKit(B) {
    let cdp = null
    const active = new Map()
    const send = async (type) => { if (!cdp) cdp = await B.createCDPSession(); await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: [...active.values()] }) }
    const press = async (id, x, y) => { active.set(id, { x, y, id }); await send('touchStart') }
    const drag = async (id, x, y) => { active.set(id, { x, y, id }); await send('touchMove') }
    const release = async (id) => { active.delete(id); await send(active.size ? 'touchMove' : 'touchEnd') }
    const rectOf = (sel) => B.$eval(sel, e => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height } })
    const state = () => B.evaluate(() => { const b = window.__bh, p = b.player; return { x: p.position.x, z: p.position.z, yaw: p.euler.y, pitch: p.euler.x, hp: p.hp } })
    const stick = async (ms, dir = { x: 0, y: -1 }) => {
        const base = await rectOf('#joy-left-base'), r = base.w * 0.35
        await press(1, base.x, base.y)
        await drag(1, base.x + dir.x * r, base.y + dir.y * r)
        const end = Date.now() + ms
        while (Date.now() < end) { await drag(1, base.x + dir.x * r, base.y + dir.y * r); await sleep(60) }
        await release(1)
    }
    const swipe = async (dx, dy = 0) => {
        const z = await rectOf('#look-zone')
        let left = dx
        while (Math.abs(left) > 1) {
            const c = Math.sign(left) * Math.min(90, Math.abs(left))
            const x0 = z.x - c / 2
            await press(2, x0, z.y)
            for (let i = 1; i <= 6; i++) { await drag(2, x0 + c * i / 6, z.y + dy * i / 6 / Math.max(1, Math.abs(dx) / 90)); await sleep(16) }
            await release(2)
            left -= c
            await sleep(60)
        }
        await sleep(150)
    }
    const tapPoint = async (x, y) => { await press(4, x, y); await sleep(80); await release(4); await sleep(250) }
    const tap = async (sel) => { const r = await rectOf(sel); await tapPoint(r.x, r.y) }
    return { stick, swipe, tap, tapPoint, state, rectOf }
}

// Calibrates the look: yaw per pixel of swipe, retried until a swipe turns the view
async function calibrate(k) {
    for (let i = 0; i < 4; i++) {
        const a = await k.state(); await k.swipe(100); await sleep(200)
        const b = await k.state()
        const dy = wrap(b.yaw - a.yaw)
        if (Math.abs(dy) > 0.05) return dy / 100
    }
    return 0
}

// Places a player on the server and sends the correction, so the page follows as in a real match
const serverPlace = (pid, x, z) => {
    const m = M(), p = m.players.get(pid)
    m._setPos(p, x, z)
    p.room = m._roomAt(x, z)
    m.__extra = [...(m.__extra || []), m._correction(p, 'test', 0)].flat()
}

async function scenarioLocker() {
    const L = await makeRoom('prey', false)
    const k = touchKit(L.phone.page)
    const lk = M().lockers[0]
    const f = M()._frontOf(lk)
    serverPlace(L.preyPid, f.x, f.z)
    await sleep(1500)
    await k.tap('#m-interact'); await sleep(900)
    check(srv(L.preyPid).hidden, `locker in by E touch: server hidden ${srv(L.preyPid).hidden} at locker ${lk.key}`)
    await k.tap('#m-interact'); await sleep(900)
    check(!srv(L.preyPid).hidden, `locker out by E touch: server hidden ${srv(L.preyPid).hidden}`)
    await L.close()
}

async function scenarioMonitor() {
    const L = await makeRoom('prey', false)
    const mo = M().monitors[0]
    serverPlace(L.preyPid, mo.x + 0.6, mo.z)
    await sleep(1000)
    const before = M().monitors[0].progress
    await sleep(12000)
    const mm = M().monitors[0]
    check(mm.calmed || mm.progress > before, `monitor ${mm.key} held still 12 s beside: calmed ${mm.calmed}, progress ${before.toFixed(2)} -> ${mm.progress.toFixed(2)}`)
    await L.close()
}

// First aid on a PC page: the PC player is the prey at 2 hearts, the phone is the hunter
async function scenarioFirstAidPc() {
    const L = await makeRoom('hunter', false)
    const pr = M().players.get(L.preyPid)
    const pk = M().pickups[0]
    serverPlace(L.preyPid, pk.x, pk.z)
    pr.hp = 3
    const dmg = []
    M()._damage(pr, 1, M().lastNow || 0, dmg)
    M().__extra = [...(M().__extra || []), ...dmg]
    await sleep(300)
    const hurt = srv(L.preyPid).hp
    const pcHurt = await L.pc.page.evaluate(() => window.__bh.player.getHP())
    await waitUntil(L.pc.page, () => window.__bh.player.getHP() === 3, null, 8000, 'pc healed').catch(() => {})
    const healed = srv(L.preyPid).hp
    check(hurt === 2 && pcHurt === 2 && healed === 3 && M().pickups[0].taken, `first aid on the PC page at 2 hearts: server hp ${hurt} -> ${healed}, PC client hp ${pcHurt} -> ${await L.pc.page.evaluate(() => window.__bh.player.getHP())}, box taken ${M().pickups[0].taken}`)
    await L.close()
}

// Escape by the open exit, both players press PLAY AGAIN, the second match starts in the same room
async function scenarioAgain(phoneHosts) {
    const L = await makeRoom('prey', phoneHosts)
    const k = touchKit(L.phone.page)
    const lobby = () => global.__attached.getLobby(L.code)
    const now = M().lastNow || 0
    const evs = []
    M()._openExit(now, evs)
    M().__extra = [...(M().__extra || []), ...evs]
    await waitUntil(L.phone.page, () => window.__bh.net.match.exit && window.__bh.net.match.exit.open, null, 30000, 'exit open')
    const c = M().prep.rooms.find(r => r.id === M().exit.room)
    serverPlace(L.preyPid, (c.x0 + c.x1) / 2, (c.z0 + c.z1) / 2)
    await waitUntil(L.phone.page, () => !!window.__ev.some(e => e.t === 'matchEnded'), null, 40000, 'match end').catch(() => {})
    check(M().ended && M().winner === 'prey', `escape by holding the open exit: winner ${M().winner}, reason ${M().endReason}`)
    await waitUntil(L.phone.page, () => { const o = document.getElementById('gameover-overlay'); return !!o && !o.classList.contains('hidden') }, null, 15000, 'results').catch(() => {})
    const playAgain = async (page) => page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => /PLAY AGAIN/.test(x.textContent)); if (b) { b.click(); return true } return false })
    check(await playAgain(L.phone.page), 'phone: PLAY AGAIN pressed (results screen)')
    check(await playAgain(L.pc.page), 'PC: PLAY AGAIN pressed (results screen)')
    const sampleRoom = (page) => page.evaluate(() => ({
        code: window.__bh.net.match.code, room: document.getElementById('room-code')?.textContent,
        panel: getComputedStyle(document.getElementById('room-code-panel')).display,
        players: document.querySelectorAll('#player-list li').length,
        joinInput: !!document.getElementById('code-input') && document.getElementById('code-input').getBoundingClientRect().height > 0,
        start: !!document.getElementById('btn-start-game') && document.getElementById('btn-start-game').getBoundingClientRect().height > 0,
        session: sessionStorage.getItem('hh.session') ? 'yes' : 'no', sock: window.__bh.socket.id, status: document.getElementById('status-msg')?.textContent,
    }))
    await sleep(4000)
    await waitUntil(L.phone.page, () => !!(window.__bh && window.__bh.net), null, 30000, 'phone reloaded')
    await waitUntil(L.pc.page, () => !!(window.__bh && window.__bh.net), null, 30000, 'pc reloaded')
    await L.phone.page.evaluate(RECORD)
    await L.pc.page.evaluate(RECORD)
    await sleep(4000)
    const pState = await sampleRoom(L.phone.page), cState = await sampleRoom(L.pc.page)
    const sv = lobby()
    const inRoom = (sock, pid) => { const p = sv && sv.players.find(x => x.pid === pid); return !!p && p.socketId === sock }
    say(`INFO after reload phone: ${JSON.stringify(pState)}`)
    say(`INFO after reload PC: ${JSON.stringify(cState)}`)
    say(`INFO server lobby state ${sv && sv.state}; players ${sv ? sv.players.length : 0}; phone in room ${inRoom(pState.sock, L.me)}`)
    check(!!sv && (sv.state === 'ended' || sv.state === 'waiting'), `server: the room kept after the match, waiting for START (${sv && sv.state})`)
    check(pState.code === L.code && cState.code === L.code, `both players are in room ${L.code} after reload`)
    const hostPage = phoneHosts ? L.phone.page : L.pc.page
    const hostState = phoneHosts ? pState : cState
    if (hostState.start) await hostPage.evaluate(() => document.getElementById('btn-start-game').click())
    else say('INFO host has no start button after reload')
    await sleep(2500)
    say(`INFO after START: pc status '${await L.pc.page.evaluate(() => document.getElementById('status-msg')?.textContent)}'; pc events ${await L.pc.page.evaluate(() => [...new Set(window.__ev.map(e => e.t))].join(','))}; phone events ${await L.phone.page.evaluate(() => [...new Set(window.__ev.map(e => e.t))].join(','))}; server state ${global.__attached.getLobby(L.code).state}; errors ${JSON.stringify((L.pc.page.__errors || []).slice(-3))} ${JSON.stringify((L.phone.page.__errors || []).slice(-3))}`)
    await waitUntil(L.phone.page, () => !!(window.__bh.player && window.__bh.player.role) && window.__bh.net.match.state === 'ingame', null, 60000, 'second match phone').catch(() => {})
    await waitUntil(L.phone.page, () => window.__live === true, null, 60000, 'second matchLive phone').catch(() => {})
    await waitUntil(L.pc.page, () => window.__live === true, null, 60000, 'second matchLive PC').catch(() => {})
    const second = await L.phone.page.evaluate(() => ({ live: window.__live, role: window.__bh.player && window.__bh.player.role, state: window.__bh.net.match.state }))
    const pcLive = await L.pc.page.evaluate(() => window.__live)
    check(second.live && pcLive, `second match starts: matchLive phone ${second.live}, PC ${pcLive}, phone role ${second.role}`)
    const k2 = touchKit(L.phone.page)
    let moved = 0
    for (const dir of [{ x: 0, y: -1 }, { x: 0, y: 1 }, { x: 1, y: 0 }, { x: -1, y: 0 }]) {
        const before = await k2.state()
        await k2.stick(1500, dir)
        const after = await k2.state()
        moved = Math.max(moved, Math.hypot(after.x - before.x, after.z - before.z))
        if (moved > 0.8) break
    }
    check(moved > 0.8, `phone moves in match 2 by stick: ${moved.toFixed(2)} m`)
    const kYaw = await calibrate(k2)
    check(kYaw !== 0, `phone looks in match 2 by swipe: ${kYaw.toFixed(5)} rad per px`)
    await L.close()
}

async function scenarioHunter() {
    const L = await makeRoom('hunter', false)
    const k = touchKit(L.phone.page)
    const lobby = () => global.__attached.getLobby(L.code)
    const kYaw = await calibrate(k)
    check(kYaw !== 0, `hunter look by swipe: ${kYaw.toFixed(5)} rad per px`)
    const prey = M().players.get(L.preyPid), hs = M().players.get(L.hunterPid)
    serverPlace(L.preyPid, prey.x, prey.z)
    serverPlace(L.hunterPid, prey.x - 2.5, prey.z)
    await sleep(1200)
    const aim = async () => {
        const st = await k.state()
        const want = Math.atan2(-(prey.x - hs.x), -(prey.z - hs.z))
        const dist = Math.hypot(prey.x - hs.x, prey.z - hs.z)
        const wantPitch = -Math.atan2(1.2, dist)
        await k.swipe(wrap(want - st.yaw) / (kYaw || -0.0032), (st.pitch - wantPitch) / 0.0032)
    }
    const flip = async (from) => { await k.tap('#m-flashlight'); for (let i = 0; i < 20 && lobby().hunterLit === from; i++) await sleep(150); return lobby().hunterLit }
    const f0 = lobby().hunterLit
    const f1 = await flip(f0)
    const f2 = await flip(f1)
    check(f0 !== f1 && f1 !== f2 && f0 === f2, `flashlight by touch: server hunterLit ${f0} -> ${f1} -> ${f2}`)
    await waitUntil(L.phone.page, () => window.__ev.some(e => e.t === 'pulse'), null, 8000, 'pulse').catch(() => {})
    check(await L.phone.page.evaluate(() => window.__ev.some(e => e.t === 'pulse')), 'pulse sense: a pulse event reached the hunter phone')
    await aim()
    const hp0 = prey.hp
    await k.tap('#m-fire'); await sleep(1000)
    await sleep(800)
    check(prey.hp < hp0, `hit lands: fire button, prey hp ${hp0} -> ${prey.hp}`)
    await sleep(1500)
    serverPlace(L.hunterPid, prey.x - 0.5, prey.z)
    await aim()
    await sleep(1500)
    const cr0 = hs.catchReadyAt, hp1 = prey.hp
    await sleep(2500)
    await aim()
    await sleep(1200)
    check(hs.catchReadyAt > cr0 && prey.hp < hp1, `grab: server catch cooldown set (${cr0} -> ${hs.catchReadyAt}), prey hp ${hp1} -> ${prey.hp}`)
    await L.close()
}

;(async () => {
    const which = process.argv[2] || 'locker'
    try {
        if (which === 'locker') await scenarioLocker()
        if (which === 'monitor') await scenarioMonitor()
        if (which === 'firstaid') await scenarioFirstAid(false)
        if (which === 'firstaid-phone-host') await scenarioFirstAid(true)
        if (which === 'firstaid-pc') await scenarioFirstAidPc()
        if (which === 'exit') await scenarioAgain(false)
        if (which === 'again-pc-host') await scenarioAgain(false)
        if (which === 'again-phone-host') await scenarioAgain(true)
        if (which === 'hunter') await scenarioHunter()
    } catch (e) { say('ERR ' + String(e.message || e).split('\n')[0]) }
    finally { await closeAll(); process.exit(0) }
})()
