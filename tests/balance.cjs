// tests/balance.cjs — simulated players for balance numbers. A TOOL, not a pass/fail test.
// Run: node tests/balance.cjs [games per map] [all|sweep|match]   (default 60 per map; see the end)
//
// The bots are NOT people. They follow simple rules and only know what a player could know:
//   prey learn where monitors and the exit are by seeing them (cone and range) or by walking
//   near them; they learn about the hunter by sight or hearing. They scan, pause, hide and flee.
//   The hunter sees within a cone, reacts after a delay, aims with error (and leads only when
//   good), and searches rooms it has not checked recently.
// Two skill levels: 'new' and 'good'. Each applies to both roles in the match.
// Overrides change RULES values in a loaded copy of server/match.cjs. The real file is not edited.
// Spawn distance is a harness override: prey spawns are filtered by walking distance from the hunter.
'use strict'

const fs = require('fs')
const path = require('path')
const Module = require('module')

const ROOT = path.join(__dirname, '..')
const MATCH_FILE = path.join(ROOT, 'server', 'match.cjs')
const { roomAt, openingsOf } = require(path.join(ROOT, 'shared', 'validate-map.cjs'))
const MAPS = {
    hospital: require(path.join(ROOT, 'shared', 'maps', 'hospital.json')),
    lab: require(path.join(ROOT, 'shared', 'maps', 'lab.json')),
    overgrown: require(path.join(ROOT, 'shared', 'maps', 'overgrown.json')),
}

// Each knob: a regex capturing the text before the number inside RULES
const KNOBS = {
    hunterSpeed: /(speed: \{[^}]*?\bhunter: )[\d.]+/,
    preySpeed: /(speed: \{[^}]*?\bprey: )[\d.]+/,
    netCooldown: /(net: \{[^}]*?cooldownMs: )\d+/,
    netSlow: /(net: \{[^}]*?slowMs: )\d+/,
    netProtect: /(net: \{[^}]*?protectMs: )\d+/,
    slowFactor: /(net: \{[^}]*?slowFactor: )[\d.]+/,
    exitMs: /(exit: \{[^}]*?openAfterMs: )\d+/,
    monitorsNeeded: /(exit: \{[^}]*?openCalmedCount: )\d+/,
    calmMs: /(monitors: \{[^}]*?calmBaseMs: )\d+/,
    hunterWaitMs: /(start: \{[^}]*?hunterWaitMs: )\d+/,
    keepProgress: /(monitors: \{[^}]*?keepProgress: )\d+/,
    calmNoise: /(monitors: \{[^}]*?calmNoise: )\d+/,
    powerUpMs: /(exit: \{[^}]*?powerUpMs: )\d+/,
    minOpenMs: /(exit: \{[^}]*?minOpenMs: )\d+/,
    holdMs: /(escape: \{ holdMs: )\d+/,
}

const cache = new Map()
function loadMatch(over = {}) {
    const key = JSON.stringify(over)
    if (cache.has(key)) return cache.get(key)
    let src = fs.readFileSync(MATCH_FILE, 'utf8')
    for (const [k, v] of Object.entries(over)) {
        const re = KNOBS[k]
        if (!re || !re.test(src)) throw new Error(`unknown or missing knob ${k}`)
        src = src.replace(re, (_, pre) => pre + String(v))
    }
    const mod = new Module(MATCH_FILE, module)
    mod.filename = MATCH_FILE
    mod.paths = Module._nodeModulePaths(path.dirname(MATCH_FILE))
    mod._compile(src, MATCH_FILE)
    cache.set(key, mod.exports)
    return mod.exports
}

// What each skill can do. Every number here is a bot guess, not a measurement of people.
const SKILL = {
    new: { hunterReactMs: 800, aimSdDeg: 6, lead: 0, hunterViewDeg: 50, hunterViewM: 20,
        preyReactMs: 600, preyHearM: 6, preyViewDeg: 50, preyViewM: 20, preyFleeM: 7, preyHideM: 5,
        scanMs: 3000, pauseChance: 0.1, pauseMs: 1500 },
    good: { hunterReactMs: 400, aimSdDeg: 2, lead: 0.7, hunterViewDeg: 60, hunterViewM: 25,
        preyReactMs: 300, preyHearM: 10, preyViewDeg: 60, preyViewM: 25, preyFleeM: 9, preyHideM: 8,
        scanMs: 1500, pauseChance: 0.3, pauseMs: 1500 },
}

// ─── deterministic randomness ──────────────────────────────────
function rng(seed) {
    let a = seed >>> 0
    return () => {
        a = (a + 0x6d2b79f5) >>> 0
        let t = a
        t = Math.imul(t ^ (t >>> 15), t | 1)
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
}
const gauss = (r) => Math.sqrt(-2 * Math.log(Math.max(1e-12, r()))) * Math.cos(2 * Math.PI * r())

// ─── navigation: rooms joined by openings ──────────────────────
const navCache = new WeakMap()
function navFor(map) {
    if (navCache.has(map)) return navCache.get(map)
    const nodes = new Map()
    const edges = new Map()
    const addEdge = (a, b, w, kind) => {
        if (!edges.has(a)) edges.set(a, [])
        if (!edges.has(b)) edges.set(b, [])
        edges.get(a).push({ to: b, w, kind })
        edges.get(b).push({ to: a, w, kind })
    }
    const roomOf = (id) => map.rooms.find((r) => r.id === id)
    for (const r of map.rooms) nodes.set('R:' + r.id, { x: r.x, z: r.z, room: r.id })
    for (const o of openingsOf(map)) {
        const id = 'D:' + o.key
        nodes.set(id, { x: o.x, z: o.z, key: o.key, kind: o.kind })
        const ra = roomOf(o.a)
        const rb = roomOf(o.b)
        addEdge('R:' + o.a, id, Math.hypot(o.x - ra.x, o.z - ra.z), o.kind)
        addEdge(id, 'R:' + o.b, Math.hypot(o.x - rb.x, o.z - rb.z), o.kind)
    }
    const nav = { nodes, edges }
    navCache.set(map, nav)
    return nav
}

// Shortest room route; hunters may not use vents
function routeRooms(nav, from, to, role) {
    const dist = new Map([[from, 0]])
    const prev = new Map()
    const open = new Set([from])
    while (open.size) {
        let cur = null
        for (const n of open) if (cur === null || dist.get(n) < dist.get(cur)) cur = n
        open.delete(cur)
        if (cur === to) break
        for (const e of nav.edges.get(cur) || []) {
            if (role === 'hunter' && e.kind === 'vent') continue
            const nd = dist.get(cur) + e.w
            if (nd < (dist.has(e.to) ? dist.get(e.to) : Infinity)) {
                dist.set(e.to, nd)
                prev.set(e.to, cur)
                open.add(e.to)
            }
        }
    }
    if (!dist.has(to)) return null
    const out = []
    for (let n = to; n !== undefined; n = prev.get(n)) out.unshift(n)
    return out
}

const BANDS = { front: 0, 'front-right': 1, right: 2, 'back-right': 3, back: 4, 'back-left': 5, left: -2, 'front-left': -1 }

// Is point (px,pz) inside the cone of a player at (x,z) facing ry, within range and half-angle?
function inCone(pl, px, pz, rangeM, halfDeg) {
    const vx = px - pl.x
    const vz = pz - pl.z
    const d = Math.hypot(vx, vz)
    if (d <= 0 || d > rangeM) return false
    const fx = -Math.sin(pl.ry)
    const fz = -Math.cos(pl.ry)
    return (fx * vx + fz * vz) / d >= Math.cos(halfDeg * Math.PI / 180)
}

// ─── one simulated match ───────────────────────────────────────
// Returns per-match metrics. Times are ms since the match started.
function play(mapName, n, seed, over = {}, opts = {}) {
    const M = loadMatch(over)
    const R = M.RULES
    const sk = Object.assign({}, SKILL[opts.skill || 'good'], opts.skillOver || {})
    const map = MAPS[mapName]
    const nav = navFor(map)
    const r = rng(seed * 31 + 7)
    const pick = (arr) => arr[Math.floor(r() * arr.length)]
    const ids = Array.from({ length: n }, (_, i) => 'p' + i)
    const hunterId = 'p0'
    const preyIds = ids.slice(1)
    const m = new M.Match({ map, players: ids, hunterId, seed })

    // Spawn distance override: keep only prey spawns at least minWalk metres of walking from the hunter
    if (opts.spawnMinWalk) {
        const hs = m.prep.hunterSpawn
        const hub = { x: hs.x, z: hs.z, room: hs.room }
        const ok = m.prep.preySpawns.filter((s) => m.prep.graph.walk(hub, { x: s.x, z: s.z, room: s.room }) >= opts.spawnMinWalk)
        if (ok.length >= preyIds.length) m.prep = Object.assign({}, m.prep, { preySpawns: ok })
    }

    let clock = 0
    m.start(0)
    const hunterWaitMs = R.start.hunterWaitMs

    const T = { firstSight: null, firstHit: null, firstCalm: null, exitOpen: null, exitBy: null, end: null,
        hits: 0, netDmg: 0, catches: 0, pulls: 0, shots: 0, calmed: 0, escapes: 0, chases: 0, pulses: 0 }
    const bots = new Map()
    for (const id of ids) {
        bots.set(id, { route: [], goal: null, know: { mon: new Set(), exit: false, hunter: null, hunterAt: -Infinity },
            threatSince: null, scanAt: 0, pauseUntil: 0, hiddenAt: null, flee: null, wander: 0, decoyReadyAt: 0,
            seen: new Map(), lastSeen: new Map(), lastPos: new Map(), target: null, lastKnown: null,
            nextShot: 0, nextCatch: 0, searched: new Map(), bands: [], bandsAt: -Infinity, flip: 0,
            shotAt: -Infinity, dashUntil: 0, dashReadyAt: 0 })
    }

    const record = (evs) => {
        for (const e of evs) {
            if (e.type === 'netHit') {
                T.hits++; if (!e.protected) T.netDmg++; if (T.firstHit === null) T.firstHit = clock
                if (bots.has(e.target)) bots.get(e.target).shotAt = clock
            }
            else if (e.type === 'monitorCalmed') { T.calmed = Math.max(T.calmed, e.calmed); if (T.firstCalm === null) T.firstCalm = clock }
            else if (e.type === 'exitOpened') { T.exitOpen = clock; T.exitBy = clock >= R.exit.openAfterMs ? 'timer' : 'monitors' }
            else if (e.type === 'escaped') T.escapes++
            else if (e.type === 'pulled' && e.to.id === hunterId) T.pulls++   // one copy goes to the hunter
            else if (e.type === 'chaseStart' && e.to.id === hunterId) T.chases++
            else if ((e.type === 'pulse' || e.type === 'calmSound') && e.to.id === hunterId) {
                T.pulses++
                const b = bots.get(hunterId)
                b.bands = e.bands
                b.bandsAt = clock
            }
            else if (e.type === 'matchEnded') T.end = clock
        }
        return evs
    }

    // Walk a bot along its route, at most dt seconds of movement
    function walk(id, bot, speed, dt, now) {
        const p = m.players.get(id)
        const out = []
        let step = speed * dt * 0.95
        while (bot.route.length && step > 0) {
            const wp = bot.route[0]
            if (wp.kind === 'door' && Math.hypot(p.x - wp.x, p.z - wp.z) <= 2.5) out.push(...record(m.setDoor(id, wp.key, true, now)))
            const d = Math.hypot(wp.x - p.x, wp.z - p.z)
            if (d < 0.2) { bot.route.shift(); continue }
            const k = Math.min(1, step / d)
            const nx = p.x + (wp.x - p.x) * k
            const nz = p.z + (wp.z - p.z) * k
            const ry = Math.atan2(-(wp.x - p.x), -(wp.z - p.z))
            const ev = m.move(id, { x: nx, z: nz, ry }, now)
            out.push(...record(ev))
            if (ev.some((e) => e.type === 'correction' || e.type === 'denied')) { bot.route = []; break }
            step -= d * k
            if (k >= 1 - 1e-9) bot.route.shift()
            else break
        }
        return out
    }

    function plan(id, bot, x, z) {
        const p = m.players.get(id)
        const from = p.room
        const to = roomAt(map, x, z, 0.05)
        bot.goal = { x, z }
        if (!from || !to || from === to) { bot.route = [{ x, z }]; return }
        const path = routeRooms(nav, 'R:' + from, 'R:' + to, p.role)
        if (!path) { bot.route = [{ x, z }]; return }
        const pts = []
        for (const node of path.slice(1)) {
            const nd = nav.nodes.get(node)
            if (nd.kind) pts.push({ x: nd.x, z: nd.z, key: nd.key, kind: nd.kind })
        }
        pts.push({ x, z })
        bot.route = pts
    }

    // Turn in place (scanning). Position unchanged, so only the facing changes.
    function turn(id, ry, now) {
        const p = m.players.get(id)
        return record(m.move(id, { x: p.x, z: p.z, ry }, now))
    }

    // ─── hunter ────
    function hunterTurn(now, dt) {
        const h = m.players.get(hunterId)
        const bot = bots.get(hunterId)
        if (!h || h.left) return
        // sight and memory
        for (const pid of preyIds) {
            const p = m.players.get(pid)
            if (!p || p.hp <= 0 || p.left || p.escaped || p.hidden) continue
            const visible = inCone(h, p.x, p.z, sk.hunterViewM, sk.hunterViewDeg / 2 + 0) && !m._sightBlocked(h.x, h.z, p.x, p.z)
            if (visible) {
                if (!bot.seen.has(pid)) bot.seen.set(pid, now)
                if (T.firstSight === null) T.firstSight = now
                bot.lastSeen.set(pid, now)
                bot.lastKnown = { x: p.x, z: p.z, t: now }
                if (!bot.target || bot.target === pid || now - (bot.lastSeen.get(bot.target) || -1e9) > 1000) bot.target = pid
            } else bot.seen.delete(pid)
            const last = bot.lastPos.get(pid)
            bot.lastPos.set(pid, { x: p.x, z: p.z, t: now, vx: last ? (p.x - last.x) / Math.max(0.05, (now - last.t) / 1000) : 0, vz: last ? (p.z - last.z) / Math.max(0.05, (now - last.t) / 1000) : 0 })
        }
        const here = roomAt(map, h.x, h.z, 0.05)
        if (here) bot.searched.set(here, now)

        if (bot.target) {
            const p = m.players.get(bot.target)
            const stale = !p || p.hp <= 0 || p.left || p.escaped || p.hidden || now - (bot.lastSeen.get(bot.target) || -1e9) > 8000
            if (stale) bot.target = null
        }
        const engaged = bot.target && bot.seen.has(bot.target) && now - bot.seen.get(bot.target) >= sk.hunterReactMs

        if (engaged) {
            const p = m.players.get(bot.target)
            const d = Math.hypot(p.x - h.x, p.z - h.z)
            if (d <= 2 && now >= bot.nextCatch) {
                const ev = m.catchPrey(hunterId, bot.target, now)
                if (ev.some((e) => e.type === 'hp')) T.catches++
                record(ev)
                bot.nextCatch = now + 1000
                return
            }
            if (d <= 25 && now >= bot.nextShot) {
                // aim at the prey, leading with its velocity when good
                const v = bot.lastPos.get(bot.target)
                const flight = d / 30
                const ax = p.x + (sk.lead ? v.vx * flight * sk.lead : 0)
                const az = p.z + (sk.lead ? v.vz * flight * sk.lead : 0)
                const a = Math.atan2(ax - h.x, az - h.z) + gauss(r) * (sk.aimSdDeg * Math.PI / 180)
                const pitch = -Math.atan2(1.2, Math.max(1, d))
                const ev = m.fire(hunterId, { dx: Math.sin(a) * Math.cos(pitch), dy: Math.sin(pitch), dz: Math.cos(a) * Math.cos(pitch), lagMs: sk.lagMs === undefined ? 100 : sk.lagMs }, now)
                if (ev.some((e) => e.type === 'netFired')) { T.shots++; bot.nextShot = now + R.net.cooldownMs }
                else bot.nextShot = now + 100
                record(ev)
                return
            }
            plan(hunterId, bot, p.x, p.z)
            record(walk(hunterId, bot, R.speed.hunter, dt, now))
            return
        }

        // pull a prey out of a locker close by
        for (const l of m.lockers) {
            if (l.occupant && Math.hypot(h.x - l.x, h.z - l.z) <= 3) record(m.pullPrey(hunterId, l.key, now))
        }

        // lost sight: go to the last known place for up to 12 s
        if (bot.lastKnown && now - bot.lastKnown.t < 12000 && (bot.route.length === 0 || !bot.goal || Math.hypot(bot.goal.x - bot.lastKnown.x, bot.goal.z - bot.lastKnown.z) > 1)) {
            if (bot.route.length === 0 && Math.hypot(h.x - bot.lastKnown.x, h.z - bot.lastKnown.z) > 1.5) plan(hunterId, bot, bot.lastKnown.x, bot.lastKnown.z)
        }
        if (bot.route.length) { record(walk(hunterId, bot, R.speed.hunter, dt, now)); return }

        // pulse: head towards the nearest room in the band direction
        if (bot.bands.length && now - bot.bandsAt < 3000 && now - bot.flip > 0) {
            const band = pick(bot.bands)
            const ang = BANDS[band] * Math.PI / 4
            const fx = -Math.sin(h.ry)
            const fz = -Math.cos(h.ry)
            const dx = fx * Math.cos(ang) - fz * Math.sin(ang)
            const dz = fx * Math.sin(ang) + fz * Math.cos(ang)
            let best = null
            for (const rr of map.rooms) {
                const vx = rr.x - h.x
                const vz = rr.z - h.z
                const d = Math.hypot(vx, vz)
                if (d < 3) continue
                if ((dx * vx + dz * vz) / d > 0.7 && (!best || d < best.d)) best = { d, x: rr.x, z: rr.z }
            }
            if (best) { plan(hunterId, bot, best.x, best.z); bot.flip = now + 2000; record(walk(hunterId, bot, R.speed.hunter, dt, now)); return }
        }

        // search: the room not checked for longest, nearest first
        let target = null
        let bestScore = -Infinity
        for (const rr of map.rooms) {
            if (rr.id === here) continue
            const checked = bot.searched.has(rr.id) ? bot.searched.get(rr.id) : -Infinity
            const age = (now - checked) / 1000
            const dist = Math.hypot(rr.x - h.x, rr.z - h.z)
            const score = Math.min(age, 60) - dist * 0.2 + r() * 2
            if (score > bestScore) { bestScore = score; target = rr }
        }
        if (target) { plan(hunterId, bot, target.x, target.z); record(walk(hunterId, bot, R.speed.hunter, dt, now)) }
    }

    // ─── prey ────
    function preyTurn(id, now, dt) {
        const bot = bots.get(id)
        const p = m.players.get(id)
        if (!p || p.hp <= 0 || p.left || p.escaped) return
        const snap = m.snapshot(id)
        const you = snap.you
        if (you.status !== 'alive') return
        const h = m.players.get(hunterId)
        // The heart is the server's (server/heart.cjs). The bot only presses steady: on a beat, a share opts.steady
        // of the beats (spread evenly: 0.5 presses every second beat). The press is sent at most 100 ms before the beat.
        if (opts.steady !== undefined && p.nextBeatAt && p.nextBeatAt - now > 0 && p.nextBeatAt - now <= 100 && bot.pressedFor !== p.nextBeatAt) {
            bot.pressedFor = p.nextBeatAt
            const k = p.beatNo
            if (Math.floor((k + 1) * opts.steady) > Math.floor(k * opts.steady)) record(m.steady(id, { beat: k + 1, pingMs: 0 }, now))
        }
        if (m._fearOf(p) > 0.8) T.hiFear = true

        // what this prey knows: monitors and exit by sight or walking near; hunter by sight or hearing
        for (const mo of snap.monitors) {
            if (bot.know.mon.has(mo.key)) continue
            const d = Math.hypot(mo.x - p.x, mo.z - p.z)
            const sees = inCone(p, mo.x, mo.z, sk.preyViewM, sk.preyViewDeg / 2) && !m._sightBlocked(p.x, p.z, mo.x, mo.z)
            if (sees || (d < 6 && roomAt(map, mo.x, mo.z, 0.05) === p.room)) bot.know.mon.add(mo.key)
        }
        if (snap.exit.open) bot.know.exit = true
        if (!p.hidden && h) {
            const d = Math.hypot(h.x - p.x, h.z - p.z)
            const sees = inCone(p, h.x, h.z, sk.preyViewM, sk.preyViewDeg / 2) && !m._sightBlocked(p.x, p.z, h.x, h.z)
            if (sees || d <= sk.preyHearM) { bot.know.hunter = { x: h.x, z: h.z }; bot.know.hunterAt = now }
        }
        const threatened = bot.know.hunter && now - bot.know.hunterAt < 4000 && Math.hypot(bot.know.hunter.x - p.x, bot.know.hunter.z - p.z) <= sk.preyFleeM
        if (threatened && bot.threatSince === null) bot.threatSince = now
        if (!threatened) bot.threatSince = null
        const reacted = threatened && now - bot.threatSince >= sk.preyReactMs

        if (you.hidden) {
            if (bot.hiddenAt === null) bot.hiddenAt = now
            const hd = h ? Math.hypot(h.x - p.x, h.z - p.z) : Infinity
            if (hd > 12 && now - bot.hiddenAt > 8000) { record(m.leaveLocker(id, now)); bot.hiddenAt = null }
            return
        }
        bot.hiddenAt = null

        // decoy (opts.decoy): a prey that saw the hunter within 12 m in the last 4 s throws one 6 m away from it
        if (opts.decoy && bot.know.hunter && now - bot.know.hunterAt < 4000 && (snap.mine?.decoys ?? 0) > 0 && now >= bot.decoyReadyAt) {
            const hx = bot.know.hunter.x
            const hz = bot.know.hunter.z
            const dd = Math.hypot(hx - p.x, hz - p.z)
            if (dd < 12 && dd > 0.5) {
                record(m.throwDecoy(id, { x: p.x + (p.x - hx) / dd * 6, z: p.z + (p.z - hz) / dd * 6 }, now))
                bot.decoyReadyAt = now + 3000
            }
        }

        if (reacted) {
            const hx = bot.know.hunter.x
            const hz = bot.know.hunter.z
            const hd = Math.hypot(hx - p.x, hz - p.z)
            if (hd <= sk.preyHideM) {
                const near = m.lockers.find((l) => !l.occupant && l.room === you.room && Math.hypot(l.x - p.x, l.z - p.z) <= 3)
                if (near) { record(m.hide(id, near.key, now)); return }
            }
            // chased or shot at: phase when ready, dash (faster walk for dashSeconds, then cooldown) as in src/player.js
            const shot = now - bot.shotAt < 3000
            if ((hd <= 3 || shot) && you.phaseReadyInMs === 0) record(m.phase(id, now))
            if (now >= bot.dashReadyAt) { bot.dashUntil = now + R.speed.dashSeconds * 1000; bot.dashReadyAt = now + R.speed.dashCooldown * 1000 }
            if (!bot.flee || now > bot.flee.until) {
                const hr = roomAt(map, hx, hz, 0.05)
                let far = null
                let farD = -1
                for (const rr of map.rooms) {
                    const path = hr ? routeRooms(nav, 'R:' + hr, 'R:' + rr.id, 'prey') : null
                    const dd = Math.hypot(rr.x - hx, rr.z - hz) + (path ? path.length * 0.1 : 0)
                    if (dd > farD) { farD = dd; far = rr }
                }
                bot.flee = { x: far.x, z: far.z, until: now + 3000 }
            }
            plan(id, bot, bot.flee.x, bot.flee.z)
            record(walk(id, bot, now < bot.dashUntil ? R.speed.prey * R.speed.dashMultiplier : R.speed.prey, dt, now))
            return
        }
        bot.flee = null

        // the exit, once known: head there and escape
        if (snap.exit.open && bot.know.exit) {
            // standing in the open exit room: the server runs the 5 s hold; leaving resets it
            if (snap.exit.room === you.room) { record(m.escape(id, now)); return }
            const er = map.rooms.find((rr) => rr.id === snap.exit.room)
            if (!bot.goal || Math.hypot(bot.goal.x - er.x, bot.goal.z - er.z) > 1) plan(id, bot, er.x, er.z)
            record(walk(id, bot, R.speed.prey, dt, now))
            return
        }

        // known monitors not yet calmed: go to the nearest and stand on it, looking around
        const known = snap.monitors.filter((mo) => !mo.calmed && bot.know.mon.has(mo.key))
        if (known.length) {
            const mo = known.reduce((a, b) => (Math.hypot(b.x - p.x, b.z - p.z) < Math.hypot(a.x - p.x, a.z - p.z) ? b : a))
            if (Math.hypot(mo.x - p.x, mo.z - p.z) > 1.0) {
                if (!bot.goal || Math.hypot(bot.goal.x - mo.x, bot.goal.z - mo.z) > 1) plan(id, bot, mo.x, mo.z)
                record(walk(id, bot, R.speed.prey, dt, now))
            } else if (now >= bot.scanAt) {
                bot.scanAt = now + sk.scanMs
                record(turn(id, p.ry + Math.PI / 2, now))
            }
            return
        }

        // explore: wander between rooms, sometimes pausing to look around
        if (now < bot.pauseUntil) {
            if (now >= bot.scanAt) { bot.scanAt = now + sk.scanMs; record(turn(id, p.ry + Math.PI / 2, now)) }
            return
        }
        if (bot.route.length === 0 && now >= bot.wander) {
            if (r() < sk.pauseChance) bot.pauseUntil = now + sk.pauseMs
            const rr = pick(map.rooms)
            plan(id, bot, rr.x, rr.z)
            bot.wander = now + 2000
        }
        if (bot.route.length) record(walk(id, bot, R.speed.prey, dt, now))
    }

    let t = 0
    const dt = 0.1
    while (!m.isEnded() && t < 400000) {
        t += 100
        clock = t
        if (t >= hunterWaitMs) hunterTurn(t, dt)
        else bots.get(hunterId).lastKnown = null
        for (const pid of preyIds) preyTurn(pid, t, dt)
        record(m.tick(t))
    }
    if (T.end === null) T.end = t
    return {
        winner: m.winner,
        reason: m.endReason,
        lengthMs: T.end,
        firstSight: T.firstSight,
        firstHit: T.firstHit,
        firstCalm: T.firstCalm,
        exitOpen: T.exitOpen,
        exitBy: T.exitBy,
        hits: T.hits,
        hiFear: !!T.hiFear,
        netDmg: T.netDmg,
        catches: T.catches,
        pulls: T.pulls,
        shots: T.shots,
        calmed: T.calmed,
        escapes: T.escapes,
        chases: T.chases,
    }
}

// ─── reporting ─────────────────────────────────────────────────
const sec = (ms) => (ms === null || ms === undefined ? '-' : Math.round(ms / 1000))
function median(arr) {
    if (!arr.length) return null
    const s = arr.slice().sort((a, b) => a - b)
    return s[Math.floor(s.length / 2)]
}
function pct(arr, q) {
    if (!arr.length) return null
    const s = arr.slice().sort((a, b) => a - b)
    return s[Math.min(s.length - 1, Math.floor(q * s.length))]
}

function summarise(rows) {
    const n = rows.length
    const avg = (f) => rows.reduce((s, x) => s + f(x), 0) / n
    const col = (k) => rows.map((x) => x[k]).filter((v) => v !== null && v !== undefined)
    const lengths = rows.map((x) => x.lengthMs)
    const reasons = {}
    for (const x of rows) reasons[x.reason] = (reasons[x.reason] || 0) + 1
    const exitRows = rows.filter((x) => x.exitOpen !== null)
    const byMon = exitRows.filter((x) => x.exitBy === 'monitors').length
    return {
        games: n,
        hunterWinPct: Math.round(100 * rows.filter((x) => x.winner === 'hunter').length / n),
        hiFearPct: Math.round(100 * rows.filter((x) => x.hiFear).length / n),
        medianS: sec(median(lengths)),
        p10S: sec(pct(lengths, 0.1)),
        shortPct: Math.round(100 * lengths.filter((l) => l < 45000).length / n),
        sightS: sec(median(col('firstSight'))),
        hitS: sec(median(col('firstHit'))),
        calmS: sec(median(col('firstCalm'))),
        exitS: sec(median(col('exitOpen'))),
        exitByMonPct: exitRows.length ? Math.round(100 * byMon / exitRows.length) : null,
        exitOpenPct: Math.round(100 * exitRows.length / n),
        escapes: +avg((x) => x.escapes).toFixed(2),
        netHits: +avg((x) => x.hits).toFixed(1),
        hpFromNet: +avg((x) => x.netDmg).toFixed(2),
        catchHp: +avg((x) => x.catches).toFixed(2),
        pullHp: +avg((x) => x.pulls).toFixed(2),
        shots: +avg((x) => x.shots).toFixed(1),
        calmed: +avg((x) => x.calmed).toFixed(2),
        ends: Object.entries(reasons).map(([k, v]) => `${k} ${v}`).join(', '),
    }
}

function runCell(label, over, players, perMap, skill, opts = {}) {
    const rows = []
    const names = opts.map ? [opts.map] : Object.keys(MAPS)
    for (const name of names) {
        for (let g = 0; g < perMap; g++) rows.push(play(name, players, 1000 * players + g, over, { skill, ...opts }))
    }
    return { label, players, skill, ...summarise(rows) }
}

// One knob at a time, from the baseline. Monitor distance is not here: the map fixes it.
// The approved two-of-three monitor rule is kept (openCalmedCount 2), so monitorsNeeded is a sensitivity check only.
const SWEEPS = [
    ['baseline', {}, {}],
    ['spawn >= 25 m walk', {}, { spawnMinWalk: 25 }],
    ['hunter wait 10 s', { hunterWaitMs: 10000 }, {}],
    ['hunter wait 20 s', { hunterWaitMs: 20000 }, {}],
    ['protect 300 ms after hit', { netProtect: 300 }, {}],
    ['protect 1 s after hit', { netProtect: 1000 }, {}],
    ['calm 20 s', { calmMs: 20000 }, {}],
    ['calm 45 s', { calmMs: 45000 }, {}],
    ['net cooldown 1 s', { netCooldown: 1000 }, {}],
    ['slow 6 s', { netSlow: 6000 }, {}],
    ['monitors needed 1 (sensitivity)', { monitorsNeeded: 1 }, {}],
    ['monitors needed 3 (sensitivity)', { monitorsNeeded: 3 }, {}],
]

function printTable(rows) {
    console.table(rows.map((o) => ({
        setting: o.label, skill: o.skill, games: o.games, hunterWin: o.hunterWinPct + '%',
        medianS: o.medianS, p10S: o.p10S, under45s: o.shortPct + '%',
        firstSightS: o.sightS, firstHitS: o.hitS, firstCalmS: o.calmS, exitS: o.exitS,
        exitByMon: o.exitByMonPct === null ? '-' : o.exitByMonPct + '%', exitOpen: o.exitOpenPct + '%',
        netHits: o.netHits, hpFromNet: o.hpFromNet, shots: o.shots, hpFromCatch: o.catchHp, hpFromPull: o.pullHp, escapes: o.escapes, calmed: o.calmed, ends: o.ends,
    })))
}

if (require.main === module) {
    const perMap = Number(process.argv[2]) || 60
    const mode = process.argv[3] || 'match'
    const t0 = Date.now()
    if (mode === 'match') {
        // one-line sanity check for both skills on each map
        const rows = []
        for (const skill of ['new', 'good']) {
            rows.push(runCell('baseline', {}, 2, perMap, skill))
        }
        printTable(rows)
    } else if (mode === 'table') {
        // the one baseline table: both skills, 1v1 and 1v3, all maps; 1v1 also with the slow on, for its effect
        const rows = []
        for (const skill of ['new', 'good']) {
            rows.push(runCell('1v1', {}, 2, perMap, skill))
            rows.push(runCell('1v3', {}, 4, perMap, skill))
            rows.push(runCell('1v1 + slow 0.5', { slowFactor: 0.5 }, 2, perMap, skill))
        }
        printTable(rows)
    } else if (mode === 'minopen') {
        // one run only: exit.minOpenMs 0, 60, 90, 120 s; 1v1 and 1v3; both skills; all maps
        const rows = []
        for (const minMs of [0, 60000, 90000, 120000]) {
            for (const skill of ['new', 'good']) {
                rows.push(runCell(`minOpen ${minMs / 1000}s 1v1`, { minOpenMs: minMs }, 2, perMap, skill))
                rows.push(runCell(`minOpen ${minMs / 1000}s 1v3`, { minOpenMs: minMs }, 4, perMap, skill))
            }
        }
        printTable(rows)
    } else if (mode === 'sweep') {
        const skill = process.argv[4] || 'good'
        const rows = SWEEPS.map(([label, over, opts]) => runCell(label, over, 2, perMap, skill, opts))
        printTable(rows)
    }
    console.log(`done in ${((Date.now() - t0) / 1000).toFixed(1)} s`)
}

module.exports = { play, loadMatch, runCell, summarise, SKILL, SWEEPS }
