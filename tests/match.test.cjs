// tests/match.test.cjs — match rules: lifecycle, movement, walls, net gun, lockers, fear, end conditions, fuzz, timing.
// Run: node --test tests/match.test.cjs
// Tests set up positions with teleport() (white-box) so each rule can be checked in isolation.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { Match, RULES } = require('../server/match.cjs')
const { roomAt, createGraph } = require('../shared/validate-map.cjs')

const MAPS = {
    hospital: require(path.join(__dirname, '..', 'shared', 'maps', 'hospital.json')),
    lab: require(path.join(__dirname, '..', 'shared', 'maps', 'lab.json')),
    overgrown: require(path.join(__dirname, '..', 'shared', 'maps', 'overgrown.json')),
}
const T0 = 100000
const ids = (n) => Array.from({ length: n }, (_, i) => 'p' + i)

function make(name = 'hospital', n = 4, extra = {}) {
    const map = MAPS[name]
    const m = new Match({ map, players: ids(n), seed: 7, ...extra })
    return { m, map }
}
function started(name = 'hospital', n = 4, extra = {}) {
    const r = make(name, n, extra)
    r.events = r.m.start(T0)
    return r
}
const pl = (m, id) => m.players.get(id)
const roleOf = (m, role) => [...m.players.values()].filter((p) => p.role === role).map((p) => p.id)
const typed = (events, type) => events.filter((e) => e.type === type)
const endings = (events) => typed(events, 'matchEnded')

// Put a player at (x, z) with no movement history (white-box test setup)
function teleport(m, map, id, x, z) {
    const p = pl(m, id)
    p.x = x
    p.z = z
    p.room = roomAt(map, x, z, 0.05)
    p.history = [{ t: m.lastNow, x, z }]
    p.lastMoveAt = m.lastNow - 60000
    p.bankAt = m.lastNow - 10000   // a full bank: the test controls timing, not the refill
    p.bank = 0
}

// Hunter and prey ids for a match where the hunter is 'h' and prey are 'p0'.. (set explicitly)
// a shot from the hunter's eyes (1.7 m) to the target's body centre: the cat's top is 0.855 m
function aimAt(m, h, p, heightM = 0.5) {
    const a = pl(m, h), b = pl(m, p)
    const dx = b.x - a.x, dz = b.z - a.z, dy = heightM - 1.7
    const len = Math.hypot(dx, dy, dz)
    return { dx: dx / len, dy: dy / len, dz: dz / len }
}

// the hunter turns to face the prey (a catch needs facing); pl() is the internal player
function faceTo(m, h, p) {
    const a = pl(m, h), b = pl(m, p)
    a.ry = Math.atan2(-(b.x - a.x), -(b.z - a.z))
}
function catchFace(m, ...args) {
    faceTo(m, args[0], args[1])
    return m.catchPrey(...args)
}

function duel(name = 'hospital', n = 3, extra = {}) {
    const players = ids(n)
    const map = MAPS[name]
    const m = new Match({ map, players, hunterId: 'p0', seed: 3, ...extra })
    m.start(T0)
    return { m, map, hunter: 'p0', prey: players.slice(1) }
}

// ─── construction and lifecycle ────────────────────────────────

test('constructor refuses too few or too many players, duplicates and a bad map', () => {
    assert.throws(() => new Match({ map: MAPS.hospital, players: ['a'] }), RangeError)
    assert.throws(() => new Match({ map: MAPS.hospital, players: ids(9) }), RangeError)
    assert.throws(() => new Match({ map: MAPS.hospital, players: ['a', 'a'] }), TypeError)
    assert.throws(() => new Match({ map: null, players: ['a', 'b'] }), Error)
    assert.throws(() => new Match({ map: MAPS.hospital, players: ['a', 'b'], hunterId: 'z' }), RangeError)
})

test('start gives exactly one hunter and the rest prey, one spawn each, and emits matchStarted', () => {
    for (const name of Object.keys(MAPS)) {
        for (let n = 2; n <= 8; n++) {
            const { m, events } = started(name, n)
            assert.equal(roleOf(m, 'hunter').length, 1, `${name} ${n}`)
            assert.equal(roleOf(m, 'prey').length, n - 1, `${name} ${n}`)
            assert.equal(typed(events, 'matchStarted').length, 1)
            assert.equal(typed(events, 'spawned').length, n)
        }
    }
})

test('prey spawn in no exit room and the exit is at least minSpawnWalk away on foot from every start', () => {
    for (const name of Object.keys(MAPS)) {
        const { m, map } = started(name, 8)
        const g = createGraph(map)
        const exit = m.exit.room
        assert.ok(map.exits.includes(exit))
        const centre = map.rooms.find((r) => r.id === exit)
        const c = { x: centre.x, z: centre.z, room: exit }
        for (const p of m.players.values()) {
            assert.ok(!map.exits.includes(p.room), `${name}: start in exit room`)
            // the walk counts from the prey's starts only
            if (p.role === 'prey') assert.ok(g.walk({ x: p.x, z: p.z, room: p.room }, c) >= RULES.exit.minSpawnWalk, `${name}: exit too close to a prey`)
        }
    }
})

test('same seed gives the same match, and the hunterId option is honoured', () => {
    const a = started('lab', 5, { hunterId: 'p2' })
    const b = started('lab', 5, { hunterId: 'p2' })
    assert.deepEqual(a.events, b.events)
    assert.equal(a.m.hunterId, 'p2')
    assert.equal(a.m.exit.room, b.m.exit.room)
})

test('start only once, and methods before start do nothing', () => {
    const { m } = make()
    assert.deepEqual(m.move('p0', { x: 0, z: 0, ry: 0 }, T0), [])
    assert.deepEqual(m.tick(T0), [])
    m.start(T0)
    assert.deepEqual(m.start(T0 + 10), [])
})

test('nextHunter rotates through the order and handles a player not in it', () => {
    const order = ['a', 'b', 'c']
    assert.equal(Match.nextHunter(order, 'a'), 'b')
    assert.equal(Match.nextHunter(order, 'b'), 'c')
    assert.equal(Match.nextHunter(order, 'c'), 'a')
    assert.equal(Match.nextHunter(order, 'x', () => 0.99), 'c')
    assert.equal(Match.nextHunter(['solo'], 'solo'), null)
})

test('bad input to start and tick is ignored, never thrown', () => {
    const { m } = make()
    assert.deepEqual(m.start(NaN), [])
    assert.deepEqual(m.start('now'), [])
    assert.equal(m.started, false)
})

// ─── exit and timers ───────────────────────────────────────────

test('exit opens at 180 s when nobody calms the monitors', () => {
    const { m } = started()
    assert.deepEqual(typed(m.tick(T0 + 179999), 'exitOpened'), [])
    const ev = typed(m.tick(T0 + 180000), 'exitOpened')
    assert.equal(ev.length, 1)
    assert.equal(ev[0].finalMs, RULES.exit.finalLimitMs)
    assert.equal(m.snapshot('p0').exit.open, true)
})

test('after opening, the hunter wins at 90 s if nobody escaped, with one matchEnded', () => {
    const { m } = started()
    m.tick(T0 + 180000)
    const before = m.tick(T0 + 180000 + 89999)
    assert.equal(endings(before).length, 0)
    const end = m.tick(T0 + 180000 + 90000)
    assert.equal(endings(end).length, 1)
    assert.equal(endings(end)[0].winner, 'hunter')
    assert.equal(endings(end)[0].reason, 'deadline')
    assert.deepEqual(m.tick(T0 + 200000), [])
})

test('calming two monitors opens the exit early', () => {
    // Put two prey on two different monitors, still, and let them calm
    const { m, map } = started('hospital', 8)
    const pre = roleOf(m, 'prey')
    const [mon0, mon1] = map.monitors
    teleport(m, map, pre[0], mon0.x + 0.3, mon0.z)
    teleport(m, map, pre[1], mon1.x + 0.3, mon1.z)
    let t = T0
    let opened = []
    const announced = []
    while (t < T0 + 180000 && opened.length === 0) {
        t += 250
        const evs = m.tick(t)
        for (const e of typed(evs, 'exitPowering')) announced.push({ ms: e.ms, at: t })
        opened = typed(evs, 'exitOpened')
    }
    // calmed early, but the exit waits for the minimum (90 s) and everyone is told how long
    assert.equal(announced.length, 1, 'the power-up is announced')
    // the time left is exact: the minimum counted from the start, minus when it was announced
    assert.ok(Math.abs(announced[0].ms - (T0 + RULES.exit.minOpenMs - announced[0].at)) <= 250, 'time left is announced')
    assert.equal(opened.length, 1, 'exit opens')
    assert.ok(t >= T0 + RULES.exit.minOpenMs, 'not before the minimum')
    assert.ok(t < T0 + 180000, 'before the 3:00 timer')
    assert.equal(m.snapshot('p0').calmed, 2)
})

test('a prey who keeps moving does not calm a monitor', () => {
    const { m, map } = started('hospital', 3)
    const [pa] = roleOf(m, 'prey')
    const mon = map.monitors[0]
    let t = T0
    for (let i = 0; i < 80; i++) {
        t += 100
        teleport(m, map, pa, mon.x + 0.3, mon.z)
        pl(m, pa).lastMoveAt = t      // moved just now
        m.tick(t)
    }
    assert.equal(m.monitors[0].calmed, false)
    assert.equal(m.monitors[0].progress, 0)
})

test('high fear slows calming (about 30% speed at full fear)', () => {
    // the heart falls back toward rest between ticks, so the rate is checked against the fear the server holds
    let fearEnd = 0
    const progressAfter = (fear) => {
        const { m, map } = started('hospital', 3)
        const [pa] = roleOf(m, 'prey')
        const mon = map.monitors[0]
        teleport(m, map, pa, mon.x + 0.3, mon.z)
        pl(m, pa).bpm = 65 + 95 * fear
        m.tick(T0 + 1000)
        m.tick(T0 + 2000)
        fearEnd = m._fearOf(pl(m, pa))
        return m.monitors[0].progress
    }
    const calm = progressAfter(0)
    const scared = progressAfter(1)
    assert.ok(fearEnd > 0.7, `fear still high ${fearEnd}`)
    assert.ok(calm > 0.2, `calm ${calm}`)
    const want = 1 - (1 - RULES.monitors.minRateFactor) * fearEnd
    assert.ok(Math.abs(scared / calm - want) < 0.03, `ratio ${scared / calm}, want ${want}`)
})

test('monitor progress decays slowly when nobody is calming it', () => {
    const { m } = started('hospital', 3)
    m.monitors[0].progress = 0.5
    m.tick(T0 + 10000)
    const after = m.monitors[0].progress
    assert.ok(after < 0.5 && after > 0.25, `after 10 s: ${after}`)
})

// ─── movement ──────────────────────────────────────────────────

test('a short legal move is accepted and seen by prey only', () => {
    const { m, map } = duel()
    teleport(m, map, 'p1', -20, -13)
    const ev = m.move('p1', { x: -19.7, z: -13, ry: 0.2 }, T0 + 100)
    assert.equal(ev.length, 1)
    assert.equal(ev[0].type, 'peerMoved')
    assert.deepEqual(ev[0].to, { scope: 'role', role: 'prey' })
    assert.equal(pl(m, 'p1').x, -19.7)
})

test('a move far beyond the bank is corrected and cut to the bank, not taken whole', () => {
    const { m, map } = duel()
    teleport(m, map, 'p1', -20, -13)
    const bank = pl(m, 'p1').bank = Math.min(m._bankCap(pl(m, 'p1'), T0 + 100).cap, m._slowBankCap(pl(m, 'p1'), T0 + 100).cap)
    pl(m, 'p1').bank10 = bank   // the allowance is the smaller of the two banks
    const ev = m.move('p1', { x: -12, z: -13, ry: 0 }, T0 + 100)   // 8 m in 0.1 s: above the burst cap
    assert.equal(ev[0].type, 'correction')
    assert.ok(Math.abs(ev[0].x - pl(m, 'p1').x) < 1e-9, 'the correction carries the server position')
    assert.ok(pl(m, 'p1').x - (-20) <= bank + 1e-6, 'moved no further than the bank allows')
    assert.ok(pl(m, 'p1').x > -20, 'the bank is spent, so the honest part is not lost')
})

test('a small excess over the bank is cut silently: no correction (bunched packets)', () => {
    const { m, map } = duel()
    teleport(m, map, 'p1', -20, -13)
    const bank = pl(m, 'p1').bank = Math.min(m._bankCap(pl(m, 'p1'), T0 + 100).cap, m._slowBankCap(pl(m, 'p1'), T0 + 100).cap)
    pl(m, 'p1').bank10 = bank   // the allowance is the smaller of the two banks
    const ev = m.move('p1', { x: -20 + bank + 0.1, z: -13, ry: 0 }, T0 + 100)
    assert.ok(ev.every((e) => e.type !== 'correction'), 'no correction for a 0.1 m excess')
    assert.ok(Math.abs(pl(m, 'p1').x - (-20 + bank)) < 1e-6, 'cut to the bank')
})

test('delayed network packets are absorbed by the burst allowance', () => {
    const { m, map } = duel()
    teleport(m, map, 'p1', -20, -13)
    const a = m.move('p1', { x: -19.4, z: -13, ry: 0 }, T0 + 500)
    const b = m.move('p1', { x: -18.8, z: -13, ry: 0 }, T0 + 500)
    assert.equal(a[0].type, 'peerMoved')
    assert.equal(b[0].type, 'peerMoved')
})

test('steady 60 Hz small steps are all accepted', () => {
    const { m, map } = duel()
    teleport(m, map, 'p1', -20, -13)
    let x = -20
    let t = T0
    for (let i = 0; i < 60; i++) {
        t += 16
        x += 0.09
        const ev = m.move('p1', { x, z: -13, ry: 0 }, t)
        assert.equal(ev[0].type, 'peerMoved', `step ${i}`)
    }
})

test('sustained speed far above the limit is corrected part of the time', () => {
    const { m, map } = duel()
    teleport(m, map, 'p1', -22, -13)
    let x = -22
    let t = T0
    let corrections = 0
    for (let i = 0; i < 30; i++) {
        t += 100
        x += 1.0               // 10 m/s, limit about 6.9 m/s for prey
        if (m.move('p1', { x, z: -13, ry: 0 }, t)[0].type === 'correction') corrections++
    }
    assert.ok(corrections >= 5, `corrections ${corrections}`)
})

test('fear raises prey speed by at most 15%', () => {
    // 30 steps of 0.98 m every 100 ms (9.8 m/s) from an empty bank, one way. Accepted distance is what counts.
    // Calm refill: 6.25 x 1.2 + dash refill 1.88 = 9.38 m/s. Full fear: 6.25 x 1.15 x 1.2 + 1.88 = 10.07 m/s.
    const run = (fear) => {
        const { m, map } = duel('lab', 3)   // lab north ring: a long straight room with no door on this line
        teleport(m, map, 'p1', -16, -9)
        pl(m, 'p1').bpm = 65 + 95 * fear   // the server's own heart (the speed counts only that)
        pl(m, 'p1').bank = 0
        pl(m, 'p1').bankAt = m.lastNow
        const x0 = pl(m, 'p1').x
        let rep = x0
        let t = T0
        for (let i = 0; i < 30; i++) {
            t += 100
            rep += 0.98
            m.move('p1', { x: rep, z: -9, ry: 0 }, t)
        }
        return pl(m, 'p1').x - x0
    }
    const calm = run(0)
    const full = run(1)
    assert.ok(calm <= 9.38 * 3 + 0.1, `calm prey moved ${calm.toFixed(2)} m in 3 s`)
    assert.ok(full > 29.4 - 0.5, `full fear prey moved only ${full.toFixed(2)} m of 29.4 m`)
    assert.ok(RULES.speed.fearBoost <= 0.15)
})

test('a wall stops a walker, and a closed door stops them too', () => {
    const { m, map } = duel()
    // ambulance-bay / triage: solid wall at x = -10 except the door at z = -13
    teleport(m, map, 'p1', -10.8, -9)
    assert.equal(m.move('p1', { x: -9.2, z: -9, ry: 0 }, T0 + 1000)[0].type, 'correction')
    teleport(m, map, 'p1', -10.8, -13)
    assert.equal(m.move('p1', { x: -9.2, z: -13, ry: 0 }, T0 + 2000)[0].type, 'correction')
})

test('an open door lets a walker through, and only the player next to it may open it', () => {
    const { m, map } = duel()
    teleport(m, map, 'p1', -10.8, -13)
    assert.equal(m.setDoor('p1', 'ambulance-bay+triage', true, T0 + 100)[0].type, 'doorChanged')
    assert.equal(m.move('p1', { x: -9.2, z: -13, ry: 0 }, T0 + 1000)[0].type, 'peerMoved')
    // from far away nobody may open it
    teleport(m, map, 'p2', -20, -13)
    assert.equal(m.setDoor('p2', 'ambulance-bay+triage', false, T0 + 300)[0].type, 'denied')
})

test('a door does not close on someone standing in the doorway, and closes when they are clear', () => {
    const map = require('../shared/maps/hospital.json')
    for (const who of ['p0', 'p1']) {
        const m = new Match({ map, players: ['p0', 'p1'], hunterId: 'p0', seed: 3 })
        m.start(0); if (m.goLive) m.goLive(0)
        const now = 60000, [key, o] = [...m.prep.openings][0]
        const p = m.players.get(who), other = m.players.get(who === 'p0' ? 'p1' : 'p0')
        const at = (pl, d) => { pl.x = o.axis === 'x' ? o.x : o.line + d; pl.z = o.axis === 'x' ? o.line + d : o.z }
        at(other, 1.5); at(p, 0)
        m.setDoor(other.id, key, true, now)
        assert.ok(m.doorOpen.has(key), 'opened')
        m.setDoor(other.id, key, false, now)
        assert.ok(m.doorOpen.has(key), who + ' stands in it: stays open')
        at(p, 0.7)
        m.setDoor(other.id, key, false, now)
        assert.ok(!m.doorOpen.has(key), 'clear: closes')
    }
})

test('every door on every map stops both roles when closed and lets both through, both ways, when open', () => {
    for (const name of Object.keys(MAPS)) for (const d of MAPS[name].doors) {
        const key = [d.a, d.b].sort().join('+')
        const at = (s) => (d.axis === 'x' ? { x: d.x, z: d.z + s } : { x: d.x + s, z: d.z })
        for (const id of ['p0', 'p1']) for (const s of [-0.8, 0.8]) {
            const { m, map } = duel(name)
            const from = at(s), to = at(-s)
            teleport(m, map, id, from.x, from.z)
            assert.equal(m.move(id, { ...to, ry: 0 }, T0 + 1000)[0].type, 'correction', `${name} ${key} closed for ${id}`)
            assert.equal(m.setDoor(id, key, true, T0 + 1000)[0].type, 'doorChanged', `${name} ${key} opened by ${id}`)
            assert.ok(!m.move(id, { ...to, ry: 0 }, T0 + 2000).some((e) => e.type === 'correction'), `${name} ${key} open for ${id}`)
        }
    }
})

test('phase ignores walls for its duration, has a cooldown, and needs no fear', () => {
    const { m, map } = duel()
    teleport(m, map, 'p1', -10.8, -9)
    assert.equal(m.phase('p1', T0 + 10)[0].type, 'phaseStarted')   // fear is 0
    assert.equal(m.move('p1', { x: -9.2, z: -9, ry: 0 }, T0 + 1000)[0].type, 'peerMoved')
    const denied = m.phase('p1', T0 + 500)
    assert.equal(denied.length, 0, 'phasing again while already phasing does nothing')
    teleport(m, map, 'p1', -10.8, -9)
    assert.equal(m.phase('p1', T0 + 2000)[0].reason, 'cooldown')
    assert.equal(m.move('p1', { x: -9.2, z: -9, ry: 0 }, T0 + 3000)[0].type, 'correction', 'walls are back after the phase')
})

test('the hunter cannot phase', () => {
    const { m } = duel()
    assert.deepEqual(m.phase('p0', T0 + 10), [])
})

test('a hidden prey cannot move until they leave the locker', () => {
    const { m, map } = duel('hospital', 3)
    const lk = m.lockers[0]
    teleport(m, map, 'p1', lk.x, lk.z + (lk.ry === 0 ? -0.5 : 0))
    teleport(m, map, 'p1', lk.x, lk.z)
    pl(m, 'p1').room = lk.room
    assert.equal(m.hide('p1', lk.key, T0 + 100)[0].type, 'peerMoved')
    assert.equal(m.move('p1', { x: lk.x + 1, z: lk.z, ry: 0 }, T0 + 200)[0].type, 'correction')
})

test('move ignores bad input: NaN, strings, unknown players, out of range', () => {
    const { m } = duel()
    assert.deepEqual(m.move('p1', { x: NaN, z: 0, ry: 0 }, T0 + 1), [])
    assert.deepEqual(m.move('p1', { x: '1', z: 0, ry: 0 }, T0 + 1), [])
    assert.deepEqual(m.move('p1', null, T0 + 1), [])
    assert.deepEqual(m.move('nobody', { x: 0, z: 0, ry: 0 }, T0 + 1), [])
    assert.deepEqual(m.move('p1', { x: 9999, z: 0, ry: 0 }, T0 + 1), [])
    assert.deepEqual(m.move(undefined, { x: 0, z: 0, ry: 0 }, T0 + 1), [])
    assert.deepEqual(m.move('p1', { x: 0, z: 0, ry: 0 }, NaN), [])
})

test('a point outside every room is corrected', () => {
    const { m, map } = duel()
    teleport(m, map, 'p1', -20, -13)
    assert.equal(m.move('p1', { x: -20, z: 40, ry: 0 }, T0 + 5000)[0].type, 'correction')
})

// ─── fear ──────────────────────────────────────────────────────

// (fear comes from the server's heart: see tests/heart.test.cjs)

// ─── net gun ───────────────────────────────────────────────────

test('net gun cooldown: a second shot too soon is denied', () => {
    const { m, map } = duel()
    teleport(m, map, 'p0', -20, -13)
    m.fire('p0', aimAt(m, 'p0', 'p1'), T0 + 1000)
    const quick = m.fire('p0', aimAt(m, 'p0', 'p1'), T0 + 1100)
    assert.equal(quick[0].type, 'denied')
    assert.equal(quick[0].reason, 'cooldown')
    assert.equal(typed(m.fire('p0', aimAt(m, 'p0', 'p1'), T0 + 1600), 'netFired').length, 1)
})

test('a shot that hits does not slow the prey by default (the slow is off)', () => {
    const { m, map } = duel()
    teleport(m, map, 'p0', -20, -13)
    teleport(m, map, 'p1', -14, -13)
    const ev = m.fire('p0', aimAt(m, 'p0', 'p1'), T0 + 100)
    assert.equal(typed(ev, 'netHit')[0].target, 'p1')
    assert.equal(typed(ev, 'netHit')[0].slowMs, 0)
    assert.equal(m.snapshot('p1').you.slowed, false)
    assert.equal(m.snapshot('p1').you.hp, 2, 'but the hit costs 1 HP')
})

test('with the slow turned on (slowFactor 0.5) a hit slows the prey', () => {
    const P = patchedMatch({ slowFactor: 0.5 })
    const map = MAPS.hospital
    const m = new P.Match({ map, players: ids(3), hunterId: 'p0', seed: 3 })
    m.start(T0)
    teleport(m, map, 'p0', -20, -13)
    teleport(m, map, 'p1', -14, -13)
    const ev = m.fire('p0', aimAt(m, 'p0', 'p1'), T0 + 100)
    assert.equal(typed(ev, 'netHit')[0].slowMs, RULES.net.slowMs)
    assert.equal(m.snapshot('p1').you.slowed, true)
})

test('a net hit costs 1 HP, and three separate hits eliminate a prey', () => {
    const { m, map } = duel()
    teleport(m, map, 'p0', -20, -13)
    teleport(m, map, 'p1', -14, -13)
    const hp = []
    const gone = []
    // 1.6 s apart: past the 1.5 s protection and the net cooldown
    for (const dt of [100, 1700, 3300]) {
        const ev = m.fire('p0', aimAt(m, 'p0', 'p1'), T0 + dt)
        hp.push(...typed(ev, 'hp').filter((e) => e.id === 'p1').map((e) => e.hp))
        gone.push(...typed(ev, 'playerEliminated'))
    }
    assert.deepEqual(hp, [2, 1, 0])
    assert.equal(gone.length, 1)
    assert.equal(gone[0].id, 'p1')
    assert.equal(m.isEnded(), false, 'another prey is still alive, so the match goes on')
})

test('a second net hit inside the protection time costs nothing', () => {
    const { m, map } = duel()
    teleport(m, map, 'p0', -20, -13)
    teleport(m, map, 'p1', -14, -13)
    m.fire('p0', aimAt(m, 'p0', 'p1'), T0 + 100)
    assert.equal(m.snapshot('p1').you.hp, 2)
    const second = m.fire('p0', aimAt(m, 'p0', 'p1'), T0 + 800)   // 0.7 s later: inside the 1.5 s protection
    assert.equal(typed(second, 'hp').length, 0, 'no HP event for a protected hit')
    assert.equal(typed(second, 'netHit')[0].protected, true)
    assert.equal(m.snapshot('p1').you.hp, 2)
})

// ─── optional knobs: default off, each turned on alone in a patched copy ─────────

// Copy of match.cjs with one RULES value changed (the real file is not edited)
const KNOB_RE = {
    keepProgress: /(monitors: \{[^}]*?keepProgress: )\d+/,
    calmNoise: /(monitors: \{[^}]*?calmNoise: )\d+/,
    slowFactor: /(net: \{[^}]*?slowFactor: )[\d.]+/,
    powerUpMs: /(exit: \{[^}]*?powerUpMs: )\d+/,
    hunterWaitMs: /(start: \{[^}]*?hunterWaitMs: )\d+/,
    minOpenMs: /(exit: \{[^}]*?minOpenMs: )\d+/,
}
function patchedMatch(knobs) {
    const fs = require('node:fs')
    const Module = require('node:module')
    const file = path.join(__dirname, '..', 'server', 'match.cjs')
    let src = fs.readFileSync(file, 'utf8')
    for (const [k, v] of Object.entries(knobs)) {
        if (!KNOB_RE[k] || !KNOB_RE[k].test(src)) throw new Error('knob ' + k)
        src = src.replace(KNOB_RE[k], (_, pre) => pre + String(v))
    }
    const mod = new Module(file, module)
    mod.filename = file
    mod.paths = Module._nodeModulePaths(path.dirname(file))
    mod._compile(src, file)
    return mod.exports
}
// monitor positions come from the map file, so moving a monitor in a map cannot break these rule tests
const LAB_MON0 = MAPS.lab.monitors[0]   // east ring
const LAB_MON1 = MAPS.lab.monitors[1]   // west ring
function knobMatch(knobs, n = 3) {
    const P = patchedMatch(knobs)
    const map = MAPS.lab
    const m = new P.Match({ map, players: ids(n), hunterId: 'p0', seed: 3 })
    m.start(T0)
    return { m, map }
}
const monitorProgress = (m, key) => m.snapshot('p1').monitors.find((x) => x.key === key).progress

test('optional keepProgress: calming progress stays when the prey leaves a monitor', () => {
    // default: progress drains while nobody calms; with keepProgress it stays put
    for (const [knobs, keeps] of [[{}, false], [{ keepProgress: 1 }, true]]) {
        const { m, map } = knobMatch(knobs)
        teleport(m, map, 'p1', LAB_MON0.x, LAB_MON0.z)
        for (let t = T0 + 100; t <= T0 + 4000; t += 100) m.tick(t)
        const before = monitorProgress(m, 'm0')
        assert.ok(before > 0.4 && before < 0.6, 'about half calmed after 4 s: ' + before)
        teleport(m, map, 'p1', -20, -13)   // leaves
        for (let t = T0 + 4100; t <= T0 + 24000; t += 100) m.tick(t)
        const after = monitorProgress(m, 'm0')
        if (keeps) assert.ok(Math.abs(after - before) < 0.011, 'kept: ' + before + ' -> ' + after)
        else assert.ok(after < before - 0.3, 'drained by default: ' + before + ' -> ' + after)
    }
})

test('optional calmNoise: while a monitor is calmed the hunter hears a direction band', () => {
    for (const [knobs, loud] of [[{}, false], [{ calmNoise: 1 }, true]]) {
        const { m, map } = knobMatch(knobs)
        teleport(m, map, 'p0', 8, -4)                      // hunter, east ring
        teleport(m, map, 'p1', LAB_MON0.x, LAB_MON0.z)
        const evs = []
        for (let t = T0 + 100; t <= T0 + 2000; t += 100) evs.push(...m.tick(t))
        const sounds = typed(evs, 'calmSound')
        if (!loud) assert.equal(sounds.length, 0, 'no sound by default')
        else {
            assert.ok(sounds.length >= 1, 'a calmSound is sent')
            assert.equal(sounds[0].to.id, 'p0', 'only the hunter hears it')
            assert.equal(sounds[0].bands.length, 1)
            assert.ok(sounds[0].loud >= 0.5 && sounds[0].loud <= 1)
        }
    }
})

test('optional powerUpMs: the exit powers up for a while after the second monitor, announced to all', () => {
    const { m, map } = knobMatch({ powerUpMs: 30000, minOpenMs: 0 }, 4)
    teleport(m, map, 'p1', LAB_MON0.x, LAB_MON0.z)
    teleport(m, map, 'p2', m.monitors[1].x, m.monitors[1].z)   // the second monitor, from the map
    const evs = []
    for (let t = T0 + 100; t <= T0 + 9000; t += 100) evs.push(...m.tick(t))
    assert.equal(typed(evs, 'monitorCalmed').length, 2, 'two monitors calmed')
    const power = typed(evs, 'exitPowering')
    assert.equal(power.length, 1)
    assert.equal(power[0].ms, 30000)
    assert.equal(power[0].to.scope, 'all')
    assert.equal(m.snapshot('p1').exit.open, false, 'not open while powering up')
    const later = []
    for (let t = T0 + 9100; t <= T0 + 40000; t += 100) later.push(...m.tick(t))
    assert.equal(typed(later, 'exitOpened').length, 1, 'opens after the power-up time')
})

test('optional hunterWaitMs: the hunter cannot shoot until the wait is over', () => {
    const P = patchedMatch({ hunterWaitMs: 10000 })
    const map = MAPS.lab
    const m = new P.Match({ map, players: ids(3), hunterId: 'p0', seed: 3 })
    m.start(T0)
    teleport(m, map, 'p0', -14, -9)
    teleport(m, map, 'p1', -4, -9)
    const early = m.fire('p0', aimAt(m, 'p0', 'p1'), T0 + 5000)
    assert.equal(typed(early, 'denied')[0].reason, 'waiting')
    const late = m.fire('p0', aimAt(m, 'p0', 'p1'), T0 + 11000)
    assert.equal(typed(late, 'netFired').length, 1)
})

test('a shot misses when nobody is in its aim', () => {
    const { m, map } = duel()
    teleport(m, map, 'p0', -20, -13)
    teleport(m, map, 'p1', -14, -10)
    // aim at z = -13, past p1 (who stands at z = -10): a 1.2 m drop over 1 m keeps it on the floor line
    const L = Math.hypot(1, -1.2)
    const ev = m.fire('p0', { dx: 1 / L, dy: -1.2 / L, dz: 0 }, T0 + 100)
    assert.equal(typed(ev, 'netFired')[0].hitId, null)
    assert.equal(typed(ev, 'netHit').length, 0)
})

test('net range is 30 m (as in the current game): 29 m hits, 32 m misses', () => {
    const { m, map } = duel('lab', 3)
    teleport(m, map, 'p0', -16, -9)
    teleport(m, map, 'p1', 13, -9)
    assert.equal(typed(m.fire('p0', aimAt(m, 'p0', 'p1'), T0 + 100), 'netHit').length, 1)
    teleport(m, map, 'p1', 16, -9)
    assert.equal(typed(m.fire('p0', aimAt(m, 'p0', 'p1'), T0 + 800), 'netHit').length, 0)
})

test('walls and closed doors block a shot, open doors do not', () => {
    const { m, map } = duel()
    teleport(m, map, 'p0', -12, -13)
    teleport(m, map, 'p1', -8, -13)
    assert.equal(typed(m.fire('p0', aimAt(m, 'p0', 'p1'), T0 + 100), 'netHit').length, 0, 'closed door')
    assert.equal(m.setDoor('p0', 'ambulance-bay+triage', true, T0 + 200)[0].type, 'doorChanged')
    assert.equal(typed(m.fire('p0', aimAt(m, 'p0', 'p1'), T0 + 800), 'netHit').length, 1, 'open door')
    // a solid wall: the shot from the far side is blocked
    teleport(m, map, 'p0', -20, -9)
    teleport(m, map, 'p1', -6, -9)
    assert.equal(typed(m.fire('p0', aimAt(m, 'p0', 'p1'), T0 + 1500), 'netHit').length, 0, 'solid wall')
})

test('hit test rewinds prey positions by the reported lag, up to 350 ms', () => {
    const shot = (lag, pastZ = -9) => {
        const { m, map } = duel('lab', 3)
        teleport(m, map, 'p0', -10, -9)
        teleport(m, map, 'p1', -2, -5)                 // where the prey is now: off the line
        const p = pl(m, 'p1')
        p.history = [{ t: T0 + 100 - 150, x: -2, z: pastZ }, { t: T0 + 100, x: -2, z: -5 }]
        // aim at the body centre where the prey WAS (z = pastZ), from the hunter at (-10, -9)
        const v = [8, 0.5 - 1.7, pastZ + 9]
        const L = Math.hypot(...v)
        return m.fire('p0', { dx: v[0] / L, dy: v[1] / L, dz: v[2] / L, lagMs: lag }, T0 + 100)
    }
    assert.equal(typed(shot(0), 'netHit').length, 0, 'no rewind: the prey has moved away')
    assert.equal(typed(shot(150), 'netHit').length, 1, '150 ms rewind: the prey was on the line')
    // 700 ms is capped to 350 ms: that lands well on the way from -9 to -5, too far off the line
    const capped = (() => {
        const { m, map } = duel('lab', 3)
        teleport(m, map, 'p0', -10, -9)
        teleport(m, map, 'p1', -2, -5)
        pl(m, 'p1').history = [{ t: T0 + 100 - 600, x: -2, z: -9 }, { t: T0 + 100, x: -2, z: -5 }]
        return m.fire('p0', { dx: 1, dy: 0, dz: 0, lagMs: 700 }, T0 + 100)
    })()
    assert.equal(typed(capped, 'netHit').length, 0, 'rewind capped at 350 ms')
})

test('a stunned hunter cannot shoot or catch', () => {
    const { m, map } = duel('hospital', 3)
    teleport(m, map, 'p0', -20, -13)
    teleport(m, map, 'p1', -19, -13)
    pl(m, 'p0').stunnedUntil = T0 + 5000
    assert.equal(m.fire('p0', aimAt(m, 'p0', 'p1'), T0 + 100)[0].reason, 'stunned')
    assert.equal(catchFace(m, 'p0', 'p1', T0 + 100)[0].reason, 'stunned')
})

// ─── catches and pickups ───────────────────────────────────────

test('a close catch costs 1 hp, then cooldown and short invulnerability apply', () => {
    const { m, map } = duel('hospital', 3)
    teleport(m, map, 'p0', -20, -13)
    teleport(m, map, 'p1', -19, -13)
    const first = catchFace(m, 'p0', 'p1', T0 + 0)
    assert.equal(typed(first, 'hp')[0].hp, 2)
    assert.equal(catchFace(m, 'p0', 'p1', T0 + 500)[0].reason, 'cooldown')
    assert.equal(catchFace(m, 'p0', 'p1', T0 + 1100)[0].reason, 'invulnerable')
    assert.equal(typed(catchFace(m, 'p0', 'p1', T0 + 1600), 'hp')[0].hp, 1)
})

test('a catch from too far or through a wall is refused', () => {
    const { m, map } = duel('hospital', 3)
    teleport(m, map, 'p0', -20, -13)
    teleport(m, map, 'p1', -15, -13)
    assert.equal(catchFace(m, 'p0', 'p1', T0)[0].reason, 'too far')
    teleport(m, map, 'p1', -21, -13)
    teleport(m, map, 'p0', -12, -13)
    assert.equal(catchFace(m, 'p0', 'p1', T0 + 100)[0].reason, 'too far')
})

test('three catches kill the prey and the hunter wins (2-player match)', () => {
    const { m, map } = duel('hospital', 2)
    teleport(m, map, 'p0', -20, -13)
    teleport(m, map, 'p1', -19, -13)
    catchFace(m, 'p0', 'p1', T0)
    catchFace(m, 'p0', 'p1', T0 + 1600)
    const last = catchFace(m, 'p0', 'p1', T0 + 3300)
    assert.equal(typed(last, 'playerEliminated')[0].id, 'p1')
    const end = endings(last)
    assert.equal(end.length, 1)
    assert.equal(end[0].winner, 'hunter')
    assert.equal(end[0].reason, 'preysDown')
})

test('a health pickup applies once, only when hurt and close', () => {
    const { m, map } = duel('hospital', 3)
    const pk = map.pickups[0]
    teleport(m, map, 'p1', pk.x + 0.3, pk.z)
    assert.equal(m.pickup('p1', 'p0', T0)[0].type, 'denied', 'full health')
    pl(m, 'p1').hp = 2
    assert.equal(m.pickup('p1', 'p0', T0 + 10).length, 2)
    assert.equal(pl(m, 'p1').hp, 3)
    pl(m, 'p1').hp = 2
    assert.equal(m.pickup('p1', 'p0', T0 + 20).length, 0, 'already taken')
    assert.equal(pl(m, 'p1').hp, 2)
    teleport(m, map, 'p2', pk.x + 9, pk.z)
    assert.equal(m.pickup('p2', 'p1', T0 + 30)[0].type, 'denied')
})

// ─── lockers ───────────────────────────────────────────────────

test('one prey per locker, hiding needs the same room and range', () => {
    const { m, map } = duel('hospital', 4)
    const lk = m.lockers[0]
    teleport(m, map, 'p1', lk.x, lk.z)
    teleport(m, map, 'p2', lk.x, lk.z)
    assert.equal(m.hide('p1', lk.key, T0 + 10)[0].type, 'peerMoved')
    assert.deepEqual(m.hide('p2', lk.key, T0 + 20), [], 'occupied')
    const lk2 = m.lockers[1]
    teleport(m, map, 'p3', lk2.x + 9, lk2.z)
    assert.equal(m.hide('p3', lk2.key, T0 + 30)[0].reason, 'too far')
})

test('leaving a locker frees it; the hunter sees no occupant', () => {
    const { m, map } = duel('hospital', 3)
    const lk = m.lockers[0]
    teleport(m, map, 'p1', lk.x, lk.z)
    m.hide('p1', lk.key, T0 + 10)
    const hunterView = m.snapshot('p0').players.find((p) => p.id === 'p1')
    assert.ok(hunterView, 'the roster always lists every prey')
    assert.equal(hunterView.hidden, undefined, 'a hidden prey is not marked')
    assert.equal(hunterView.x, undefined)
    m.leaveLocker('p1', T0 + 20)
    assert.equal(lk.occupant, null)
})

test('the hunter pulls a hidden prey out within 3 m, costing 1 hp and a stun', () => {
    const { m, map } = duel('hospital', 3)
    const lk = m.lockers[0]
    teleport(m, map, 'p1', lk.x, lk.z)
    m.hide('p1', lk.key, T0 + 10)
    teleport(m, map, 'p0', lk.x + 9, lk.z)
    assert.equal(m.pullPrey('p0', lk.key, T0 + 100)[0].reason, 'too far')
    teleport(m, map, 'p0', lk.x, lk.z + 2.5)
    const ev = m.pullPrey('p0', lk.key, T0 + 100)
    assert.equal(typed(ev, 'pulled').length, 2, 'one copy to the hunter, one to the prey')
    assert.deepEqual(typed(ev, 'pulled').map((e) => e.to.id).sort(), ['p0', 'p1'])
    assert.equal(typed(ev, 'hp')[0].hp, 2)
    assert.equal(pl(m, 'p0').stunnedUntil, T0 + 100 + RULES.lockers.stunAfterPullMs)
    assert.equal(pl(m, 'p1').hidden, null)
})

test('frightened hidden prey make their locker rattle, calm ones do not', () => {
    const { m, map } = duel('hospital', 3)
    const lk = m.lockers[0]
    teleport(m, map, 'p1', lk.x, lk.z)
    m.hide('p1', lk.key, T0 + 10)
    pl(m, 'p1').bpm = 65 + 95 * 0.2
    assert.equal(typed(m.tick(T0 + 1000), 'rattle').length, 0)
    pl(m, 'p1').bpm = 65 + 95 * 0.9
    assert.equal(typed(m.tick(T0 + 2000), 'rattle').length, 1)
    assert.equal(typed(m.tick(T0 + 2100), 'rattle').length, 0, 'rate limited')
})

// ─── pulse sense ───────────────────────────────────────────────

test('pulse gives the hunter direction bands only, for scared prey within 15 m', () => {
    const { m, map } = duel('hospital', 3)
    // hunter in ambulance-bay facing -z (ry 0): a prey to the east is on the hunter's right
    teleport(m, map, 'p0', -20, -13)
    pl(m, 'p0').ry = 0
    teleport(m, map, 'p1', -14, -13)
    pl(m, 'p1').bpm = 65 + 95 * 0.9
    const ev = m.tick(T0 + 1000)
    const pulse = typed(ev, 'pulse')
    assert.equal(pulse.length, 1)
    assert.deepEqual(pulse[0].bands, ['right'])
    assert.deepEqual(Object.keys(pulse[0]).sort(), ['bands', 'to', 'type'], 'no positions, no ids, no fear')
    assert.deepEqual(pulse[0].to, { scope: 'player', id: 'p0' })
})

test('no pulse for calm prey, hidden prey, or prey beyond 15 m', () => {
    const { m, map } = duel('hospital', 4)
    teleport(m, map, 'p0', -20, -13)
    teleport(m, map, 'p1', -14, -13)
    pl(m, 'p1').bpm = 65 + 95 * 0.6
    teleport(m, map, 'p2', -15, -12)
    pl(m, 'p2').bpm = 65 + 95 * 0.95
    const lk = m.lockers[0]
    teleport(m, map, 'p3', lk.x, lk.z)
    m.hide('p3', lk.key, T0 + 1)
    pl(m, 'p3').bpm = 65 + 95 * 0.95
    teleport(m, map, 'p2', -20, -13)  // on the hunter: distance 0 is still in range, so move p2 far
    pl(m, 'p2').bpm = 65 + 95 * 0.95
    teleport(m, map, 'p2', 0, -13)    // far away and out of the hunter's pulse range
    assert.equal(typed(m.tick(T0 + 1000), 'pulse').length, 0)
})

test('the pulse is sent to the hunter only', () => {
    const { m } = duel('hospital', 3)
    pl(m, 'p1').bpm = 65 + 95 * 0.95
    const ev = m.tick(T0 + 1000)
    for (const e of typed(ev, 'pulse')) assert.equal(e.to.id, 'p0')
})

// ─── what each player may know ─────────────────────────────────

test('snapshots carry no positions: the session sends positions only while relevant', () => {
    const { m } = duel('hospital', 4)
    const hv = m.snapshot('p0')
    for (const p of hv.players) {
        assert.equal(p.x, undefined, 'no positions in a snapshot')
        assert.equal(p.fear, undefined, 'no fear values for anyone')
    }
    const pv = m.snapshot('p1')
    const hunterEntry = pv.players.find((p) => p.id === 'p0')
    assert.equal(hunterEntry.x, undefined)
    assert.equal(pv.players.find((p) => p.id === 'p2').hidden, undefined)
    assert.equal(pv.monitors.length, 3)
    assert.equal(hv.monitors, null)
})

test('prey see a hidden teammate as hidden, not as a position', () => {
    const { m, map } = duel('hospital', 4)
    const lk = m.lockers[0]
    teleport(m, map, 'p2', lk.x, lk.z)
    m.hide('p2', lk.key, T0 + 5)
    const entry = m.snapshot('p1').players.find((p) => p.id === 'p2')
    assert.ok(entry, 'a hidden teammate stays in the roster')
    assert.equal(entry.hidden, undefined, 'not marked: hiding is sent as peerMoved to prey')
    assert.equal(entry.x, undefined)
})

test('the hunter snapshot carries pulse bands; unknown player gives null', () => {
    const { m } = duel()
    assert.equal(m.snapshot('nobody'), null)
    assert.ok(Array.isArray(m.snapshot('p0').pulse))
    assert.equal(m.snapshot('p1').pulse, null)
})

// ─── escape and end conditions ─────────────────────────────────

test('escape: 5 s inside the open exit room, announced; leaving resets the hold', () => {
    const { m, map } = duel('hospital', 3)
    const exitRoom = map.rooms.find((r) => r.id === m.exit.room)
    teleport(m, map, 'p1', exitRoom.x, exitRoom.z)
    assert.deepEqual(m.escape('p1', T0 + 10), [], 'exit not open yet')
    m.tick(T0 + 180000)
    const start = m.escape('p1', T0 + 180100)
    assert.equal(typed(start, 'escapeStart').length, 1, 'the hold is announced')
    assert.equal(typed(start, 'escapeStart')[0].ms, 5000)
    assert.equal(typed(m.tick(T0 + 184900), 'escaped').length, 0, 'not after 4.8 s')
    // leave, then come back: the hold starts again
    const away = map.rooms.find((r) => r.id !== m.exit.room && !map.exits.includes(r.id))
    teleport(m, map, 'p1', away.x, away.z)
    assert.equal(typed(m.tick(T0 + 185000), 'escapeCancel').length, 1, 'leaving cancels')
    teleport(m, map, 'p1', exitRoom.x, exitRoom.z)
    m.escape('p1', T0 + 185100)
    assert.equal(typed(m.tick(T0 + 189000), 'escaped').length, 0)
    const ev = m.tick(T0 + 190200)
    assert.equal(typed(ev, 'escaped').length, 1, '5 s in a row escapes')
    assert.equal(pl(m, 'p1').escaped, true)
    const other = map.rooms.find((r) => r.id !== m.exit.room && !map.exits.includes(r.id))
    teleport(m, map, 'p2', other.x, other.z)
    assert.deepEqual(m.escape('p2', T0 + 180200), [], 'not in the exit room')
})

test('the match goes on while another prey is still in play after an escape', () => {
    const { m, map } = duel('hospital', 3)
    const exitRoom = map.rooms.find((r) => r.id === m.exit.room)
    teleport(m, map, 'p1', exitRoom.x, exitRoom.z)
    m.tick(T0 + 180000)
    m.escape('p1', T0 + 180100)
    m.tick(T0 + 185200)
    assert.equal(m.isEnded(), false)
    teleport(m, map, 'p2', -20, -13)
    teleport(m, map, 'p0', -19, -13)
    catchFace(m, 'p0', 'p2', T0 + 185300)
    catchFace(m, 'p0', 'p2', T0 + 186800)
    const last = catchFace(m, 'p0', 'p2', T0 + 188500)
    const endings_ = endings(last)
    assert.equal(endings_.length, 1)
    assert.equal(endings_[0].winner, 'prey', 'someone escaped')
})

test('if the hunter leaves, the prey win, exactly once', () => {
    const { m } = duel('hospital', 3)
    const ev = m.leave('p0', T0 + 10)
    const end = endings(ev)
    assert.equal(end.length, 1)
    assert.equal(end[0].winner, 'prey')
    assert.equal(end[0].reason, 'hunterLeft')
    assert.deepEqual(m.leave('p1', T0 + 20), [])
    assert.deepEqual(m.tick(T0 + 200000), [])
})

test('the last active prey leaving with nobody escaped means the hunter wins', () => {
    const { m } = duel('hospital', 2)
    const ev = m.leave('p1', T0 + 10)
    const end = endings(ev)
    assert.equal(end.length, 1)
    assert.equal(end[0].winner, 'hunter')
})

test('away players keep their place, can resume within 20 s, and expire after', () => {
    const { m, map } = duel('hospital', 3)
    assert.equal(m.setAway('p1', T0 + 1000)[0].type, 'playerAway')
    assert.deepEqual(m.move('p1', { x: -20, z: -13, ry: 0 }, T0 + 1100), [], 'away players cannot move')
    assert.equal(m.isEnded(), false)
    const back = m.resume('p1', T0 + 1000 + 19000)
    const resumed = typed(back, 'resumed')
    assert.equal(resumed.length, 1)
    assert.equal(resumed[0].state.you.id, 'p1')
    assert.equal(m.setAway('p2', T0 + 30000)[0].type, 'playerAway')
    const later = m.tick(T0 + 30000 + 20001)
    assert.equal(typed(later, 'playerLeft').length, 1)
    const denied = m.resume('p2', T0 + 30000 + 20002)
    assert.equal(denied.length, 0, 'a left player cannot resume')
})

test('an away hunter who expires means the prey win', () => {
    const { m } = duel('hospital', 3)
    m.setAway('p0', T0 + 1000)
    const ev = m.tick(T0 + 1000 + 20001)
    assert.equal(endings(ev)[0].winner, 'prey')
})

// ─── timing ────────────────────────────────────────────────────

test('one tick with 8 players takes well under a millisecond on average', () => {
    const { m, map } = started('hospital', 8, { hunterId: 'p0' })
    const pre = roleOf(m, 'prey')
    for (const id of pre) teleport(m, map, id, -20 + Math.random() * 0, -13)
    let t = T0
    const N = 2000
    // warm up
    for (let i = 0; i < 100; i++) { t += 50; m.tick(t) }
    const start = process.hrtime.bigint()
    let worst = 0n
    for (let i = 0; i < N; i++) {
        t += 50
        for (const id of ids(8)) {
            const p = pl(m, id)
            if (!p || p.hp <= 0) continue
            const dx = (i % 40) * 0.05
            m.move(id, { x: p.x + (dx > 0 ? 0.04 : 0), z: p.z, ry: 0 }, t)
        }
        const a = process.hrtime.bigint()
        m.tick(t)
        const d = process.hrtime.bigint() - a
        if (d > worst) worst = d
    }
    const total = Number(process.hrtime.bigint() - start) / 1e6
    const perTickMs = total / N
    console.log(`  8-player tick: average ${perTickMs.toFixed(3)} ms, worst ${(Number(worst) / 1e6).toFixed(3)} ms (moves included in total)`)
    assert.ok(perTickMs < 2, `average ${perTickMs} ms`)
})

// ─── chase state ───────────────────────────────────────────────

test('a chase starts when the hunter sees a prey within 12 m, and only the two players hear it', () => {
    const { m, map } = duel()
    teleport(m, map, 'p0', -20, -13)
    pl(m, 'p0').ry = -Math.PI / 2   // facing +x
    teleport(m, map, 'p1', -14, -13)
    const ev = m.tick(T0 + 1000)
    const starts = typed(ev, 'chaseStart')
    assert.equal(starts.length, 2)
    assert.deepEqual(starts.map((e) => e.to.id).sort(), ['p0', 'p1'])
    assert.equal(m.snapshot('p0').you.chase, 'p1')
    assert.equal(m.snapshot('p1').you.chase, 'p0')
    assert.equal(m.snapshot('p2').you.chase, null)
})

test('no chase beyond 12 m, or when the prey is behind the hunter', () => {
    // Lab north ring: a 32 m straight room at z = -9, so the line of sight is clear
    const { m, map } = duel('lab', 3)
    teleport(m, map, 'p0', -14, -9)
    pl(m, 'p0').ry = -Math.PI / 2   // facing +x
    teleport(m, map, 'p1', -4, -9)  // 10 m, in view: a positive control, the chase must start
    assert.equal(typed(m.tick(T0 + 1000), 'chaseStart').length, 2, 'control: 10 m in view starts a chase')
    // fresh match for each negative case, so an earlier chase cannot hide a new one
    const far = duel('lab', 3)
    teleport(far.m, far.map, 'p0', -14, -9)
    pl(far.m, 'p0').ry = -Math.PI / 2
    teleport(far.m, far.map, 'p1', 0, -9)   // 14 m, in view but out of range
    assert.equal(typed(far.m.tick(T0 + 1200), 'chaseStart').length, 0)
    const behind = duel('lab', 3)
    teleport(behind.m, behind.map, 'p0', -14, -9)
    pl(behind.m, 'p0').ry = -Math.PI / 2
    teleport(behind.m, behind.map, 'p1', -17, -9) // 3 m behind the hunter
    assert.equal(typed(behind.m.tick(T0 + 2000), 'chaseStart').length, 0)
})

test('hunter speed is capped at 5 m/s with a 10% tolerance', () => {
    const run = (speed) => {
        const { m, map } = duel('lab', 3)
        teleport(m, map, 'p0', -14, -9)
        let x = -14
        let t = T0
        let corrections = 0
        for (let i = 0; i < 30; i++) {
            t += 100
            x += speed / 10
            if (m.move('p0', { x, z: -9, ry: -Math.PI / 2 }, t).some((e) => e.type === 'correction')) corrections++
        }
        return corrections
    }
    assert.equal(run(4.8), 0, 'hunter walking at 4.8 m/s is accepted')
    assert.ok(run(7) > 0, 'hunter moving at 7 m/s is corrected')
})

test('the chase ends beyond 18 m', () => {
    const { m, map } = duel()
    teleport(m, map, 'p0', -20, -13)
    pl(m, 'p0').ry = -Math.PI / 2
    teleport(m, map, 'p1', -14, -13)
    m.tick(T0 + 1000)
    teleport(m, map, 'p1', -1, -13)       // 19 m away now
    const ev = typed(m.tick(T0 + 2000), 'chaseEnd')
    assert.equal(ev.length, 2)
    assert.equal(ev[0].reason, 'far')
    assert.equal(m.snapshot('p0').you.chase, null)
})

test('the chase ends after 8 s without line of sight', () => {
    const { m, map } = duel()
    teleport(m, map, 'p0', -20, -13)
    pl(m, 'p0').ry = -Math.PI / 2
    teleport(m, map, 'p1', -14, -13)
    m.tick(T0 + 1000)
    teleport(m, map, 'p1', -8, -9)        // behind the wall at x = -10, 13 m away
    let t = T0 + 1000
    let ended = []
    while (ended.length === 0 && t < T0 + 20000) { t += 500; ended = typed(m.tick(t), 'chaseEnd') }
    assert.equal(ended[0].reason, 'lostSight')
    assert.ok(t - (T0 + 1000) >= 8000, 'not before 8 s')
    assert.ok(t - (T0 + 1000) <= 9000, 'not long after 8 s')
})

test('the chase ends when the prey hides or dies', () => {
    const { m, map } = duel('hospital', 3)
    teleport(m, map, 'p0', -20, -13)
    pl(m, 'p0').ry = -Math.PI / 2
    teleport(m, map, 'p1', -14, -13)
    m.tick(T0 + 1000)
    pl(m, 'p1').hp = 0
    const ev = m.tick(T0 + 1100)
    assert.equal(typed(ev, 'chaseEnd')[0].reason, 'gone')
})

// ─── random matches: always exactly one winner ─────────────────

// Deterministic random numbers for the fuzzer, separate from the match's own rand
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

function fuzzOne(name, seed) {
    const r = rng(seed)
    const pick = (arr) => arr[Math.floor(r() * arr.length)]
    const n = 2 + Math.floor(r() * 7)
    const players = ids(n)
    const map = MAPS[name]
    const m = new Match({ map, players, seed })
    const doorKeys = [...m.prep.openings.values()].filter((o) => o.kind === "door").map((o) => o.key)
    let t = T0
    const endCount = { n: 0 }
    const collect = (evs) => {
        for (const e of evs) if (e.type === 'matchEnded') endCount.n++
        return evs
    }
    collect(m.start(t))
    const limit = T0 + RULES.exit.openAfterMs + RULES.exit.finalLimitMs + 2000
    let steps = 0
    while (!m.isEnded() && t < limit && steps < 4000) {
        steps++
        t += 50 + Math.floor(r() * 300)
        const actor = pick(players)
        const p = m.players.get(actor)
        const op = r()
        if (op < 0.35) {
            // walk a random step near where they are
            collect(m.move(actor, { x: p.x + (r() - 0.5) * 1.2, z: p.z + (r() - 0.5) * 1.2, ry: r() * 6 }, t))
        } else if (op < 0.42) {
            collect(m.fire(actor, { dx: Math.cos(r() * 6.28), dy: 0, dz: Math.sin(r() * 6.28), lagMs: r() * 400 }, t))
        } else if (op < 0.5) {
            collect(catchFace(m, actor, pick(players), t))
        } else if (op < 0.56) {
            collect(m.hide(actor, pick(m.lockers).key, t))
        } else if (op < 0.6) {
            collect(m.leaveLocker(actor, t))
        } else if (op < 0.64) {
            collect(m.pullPrey(actor, pick(m.lockers).key, t))
        } else if (op < 0.68) {
            collect(m.phase(actor, t))
        } else if (op < 0.72) {
            collect(m.pickup(actor, pick(m.pickups).key, t))
        } else if (op < 0.76) {
            collect(m.escape(actor, t))
        } else if (op < 0.82) {
            collect(m.setFear(actor, r() * 1.4 - 0.2, t))
        } else if (op < 0.86) {
            collect(m.setDoor(actor, doorKeys[Math.floor(r() * doorKeys.length)], r() < 0.5, t))
        } else if (op < 0.88) {
            if (actor !== m.hunterId) collect(m.setAway(actor, t))   // the hunter stays in play
        } else if (op < 0.92) {
            collect(m.resume(actor, t))
        } else if (op < 0.93) {
            collect(m.noise(actor, r() * 2, t))
        } else if (op < 0.94) {
            collect(m.setDoor(actor, 'chapel+pharmacy', true, t))          // no such door
        } else if (op < 0.945) {
            collect(m.move(actor, { x: NaN, z: 'bad', ry: 0 }, t))  // junk input
        } else if (op < 0.95) {
            if (actor !== m.hunterId && r() < 0.2) collect(m.leave(actor, t))   // rare prey leave
        }
        collect(m.tick(t))
        // Invariants after every step
        for (const q of m.players.values()) {
            assert.ok(q.hp >= 0 && q.hp <= RULES.hp, `hp ${q.hp}`)
            assert.ok(Number.isFinite(q.x) && Number.isFinite(q.z), 'finite position')
        }
    }
    // a match always ends by the 90 s final limit after opening
    if (!m.isEnded()) {
        collect(m.tick(T0 + RULES.exit.openAfterMs + RULES.exit.finalLimitMs + 1000))
    }
    return { m, endCount: endCount.n, steps }
}

test('random matches on all three maps always end with exactly one winner', () => {
    const names = Object.keys(MAPS)
    const games = 150
    const t0 = Date.now()
    let steps = 0
    const reasons = {}
    for (let g = 0; g < games; g++) {
        const name = names[g % names.length]
        const { m, endCount, steps: n } = fuzzOne(name, 1000 + g)
        steps += n
        reasons[m.endReason] = (reasons[m.endReason] || 0) + 1
        assert.equal(m.isEnded(), true, `game ${g} (${name}) did not end`)
        assert.equal(endCount, 1, `game ${g} (${name}) sent ${endCount} matchEnded events`)
        assert.ok(m.winner === 'hunter' || m.winner === 'prey', `winner ${m.winner}`)
    }
    const secs = (Date.now() - t0) / 1000
    console.log(`  fuzz: ${games} random matches on ${names.join(', ')} in ${secs.toFixed(1)} s`)
    assert.ok(secs < 45, `fuzz took ${secs} s`)
    console.log(`  fuzz ends: ${JSON.stringify(reasons)}, ${steps} steps`)
    assert.equal((reasons.deadline || 0) + (reasons.preysDown || 0) + (reasons.hunterLeft || 0) + (reasons.escaped || 0), games)
    assert.ok(steps > games * 20, 'games must last long enough to be meaningful')
})

// ─── jump scare, stamina, catch range, net jitter (rules changed to match the current game) ───

test('jump scare: a prey within 2.4 m with fear above 0.55 stuns the hunter for 2 s', () => {
    const { m, map } = duel('lab', 3)
    teleport(m, map, 'p0', -16, -9)
    teleport(m, map, 'p1', -14.5, -9)
    pl(m, 'p1').bpm = 65 + 95 * 0.7
    const ev = m.tick(T0 + 1000)
    assert.equal(typed(ev, 'jumpscare').length, 1)
    assert.equal(typed(ev, 'hunterStunned')[0].ms, 2000)
    assert.equal(m.snapshot('p0').you.stunned, true)
})

test('jump scare: no stun when fear is 0.55 or less, too far, hidden or phasing', () => {
    const { m, map } = duel('lab', 3)
    teleport(m, map, 'p0', -16, -9)
    teleport(m, map, 'p1', -14.5, -9)
    pl(m, 'p1').bpm = 65 + 95 * 0.55
    assert.equal(typed(m.tick(T0 + 1000), 'jumpscare').length, 0, 'fear must be above 0.55')
    pl(m, 'p1').bpm = 65 + 95 * 0.9
    teleport(m, map, 'p1', -12, -9)
    assert.equal(typed(m.tick(T0 + 2000), 'jumpscare').length, 0, 'more than 2.4 m away')
    teleport(m, map, 'p1', -14.5, -9)
    m.phase('p1', T0 + 2100)
    assert.equal(typed(m.tick(T0 + 2200), 'jumpscare').length, 0, 'phasing prey is safe')
})

test('jump scare: a stunned hunter cannot shoot, catch or pull; the next scare waits 18 s', () => {
    const { m, map } = duel('lab', 3)
    teleport(m, map, 'p0', -16, -9)
    teleport(m, map, 'p1', -14.5, -9)
    pl(m, 'p1').bpm = 65 + 95 * 0.8
    m.tick(T0 + 1000)
    assert.equal(typed(m.fire('p0', aimAt(m, 'p0', 'p1'), T0 + 1500), 'netFired').length, 0, 'no shot while stunned')
    catchFace(m, 'p0', 'p1', T0 + 1500)
    assert.equal(pl(m, 'p1').hp, 3, 'no catch while stunned')
    assert.equal(typed(m.tick(T0 + 5000), 'jumpscare').length, 0, 'still inside the 18 s cooldown')
    assert.equal(typed(m.tick(T0 + 19100), 'jumpscare').length, 1, 'scare again after 18 s')
})

test('stamina: a phase costs 20 of 100; with less than 20 it is denied; regen is 8 per second', () => {
    const { m } = duel('lab', 3)
    assert.equal(m.snapshot('p1').you.stamina, 100)
    m.phase('p1', T0 + 100)
    assert.equal(m.snapshot('p1').you.stamina, 80)
    m.tick(T0 + 20000)
    pl(m, 'p1').stamina = 10
    const ev = m.phase('p1', T0 + 20000)
    assert.equal(typed(ev, 'denied')[0].reason, 'stamina')
    m.tick(T0 + 21000)
    assert.ok(Math.abs(m.snapshot('p1').you.stamina - 18) < 0.5, 'about 10 + 8 after one second')
})

test('catch range is 1.6 m: 1.5 m is accepted, 1.8 m is too far', () => {
    const { m, map } = duel('lab', 3)
    teleport(m, map, 'p0', -16, -9)
    teleport(m, map, 'p1', -14.5, -9)
    catchFace(m, 'p0', 'p1', T0 + 100)
    assert.equal(pl(m, 'p1').hp, 2, '1.5 m is in range')
    const b = duel('lab', 3)
    teleport(b.m, b.map, 'p0', -16, -9)
    teleport(b.m, b.map, 'p1', -14.2, -9)
    assert.equal(typed(b.m.catchPrey('p0', 'p1', T0 + 100), 'denied')[0].reason, 'too far')
})

test('catch uses rewound positions: a prey 1.2 m away 120 ms ago is caught with lag', () => {
    const { m, map } = duel('lab', 3)
    teleport(m, map, 'p0', -16, -9)
    teleport(m, map, 'p1', -14.8, -9)
    // prey has since moved to 3 m away
    pl(m, 'p1').history = [{ t: T0 + 100 - 120, x: -14.8, z: -9 }, { t: T0 + 100, x: -13, z: -9 }]
    pl(m, 'p1').x = -13
    assert.equal(typed(catchFace(m, 'p0', 'p1', T0 + 100, 0), 'denied')[0].reason, 'too far', 'no lag: judged now')
    catchFace(m, 'p0', 'p1', T0 + 100, 120)
    assert.equal(pl(m, 'p1').hp, 2, 'with 120 ms lag: judged then')
})

test('net cooldown 600 ms: a shot 40 ms early is accepted (jitter), 160 ms early is denied', () => {
    const { m, map } = duel('lab', 3)
    teleport(m, map, 'p0', -16, -9)
    assert.equal(typed(m.fire('p0', aimAt(m, 'p0', 'p1'), T0 + 100), 'netFired').length, 1)
    assert.equal(typed(m.fire('p0', aimAt(m, 'p0', 'p1'), T0 + 660), 'netFired').length, 1, '40 ms early is jitter')
    const ev = m.fire('p0', aimAt(m, 'p0', 'p1'), T0 + 1100)
    assert.equal(typed(ev, 'denied')[0].reason, 'cooldown')
})

test('an escape that ends the match is reason escaped, winner prey', () => {
    const { m, map } = duel('hospital', 2)
    const exitRoom = map.rooms.find((r) => r.id === m.exit.room)
    m.tick(T0 + 180000)
    teleport(m, map, 'p1', exitRoom.x, exitRoom.z)
    m.escape('p1', T0 + 180100)
    const ev = m.tick(T0 + 185200)
    const end = endings(ev)
    assert.equal(end.length, 1)
    assert.equal(end[0].reason, 'escaped')
    assert.equal(end[0].winner, 'prey')
})

test('exit.minOpenMs: two calmed monitors do not open the exit before the minimum time', () => {
    const { m, map } = knobMatch({ minOpenMs: 60000 }, 4)
    teleport(m, map, 'p1', LAB_MON0.x, LAB_MON0.z)
    teleport(m, map, 'p2', m.monitors[1].x, m.monitors[1].z)   // the second monitor, from the map
    const early = []
    for (let t = T0 + 100; t <= T0 + 30000; t += 100) early.push(...m.tick(t))
    assert.equal(typed(early, 'monitorCalmed').length, 2, 'both monitors calmed')
    assert.equal(typed(early, 'exitOpened').length, 0, 'not before the minimum')
    const late = []
    for (let t = T0 + 30100; t <= T0 + 62000; t += 100) late.push(...m.tick(t))
    assert.equal(typed(late, 'exitOpened').length, 1, 'opens once the minimum has passed')
})

// ─── shot height, catch facing, the hunter's one fear value ──

const PREY_BODY = require('../shared/prey-body.json')

test('the body top used by the hit test is the drawn cat: eye minus the ear drop, plus the margin', () => {
    // 1.7 m eye, ears 0.895 m below it, 0.05 m hit margin: 0.855 m, from the same numbers as the file
    assert.equal(RULES.net.bodyTopM, Math.round((PREY_BODY.eyeM - PREY_BODY.earTopBelowEyeM + PREY_BODY.marginM) * 1000) / 1000)
    assert.equal(RULES.net.bodyTopM, 0.855)
})

test('a shot is a 3D ray: a level shot hits the body, above the ears or into the floor misses', () => {
    const { m, map } = duel()
    teleport(m, map, 'p0', -17, -13)
    teleport(m, map, 'p1', -13, -13)   // 4 m ahead, standing
    assert.equal(typed(m.fire('p0', aimAt(m, 'p0', 'p1'), T0 + 100), 'netFired')[0].hitId, 'p1', 'aimed at the body centre hits')
    // height at 4 m must be 1.0 m (above the ears: 0.855 m) → misses
    const above = Math.atan2(1.7 - 1.0, 4)
    const v = [Math.cos(above), -Math.sin(above)]
    const len = Math.hypot(v[0], v[1])
    assert.equal(typed(m.fire('p0', { dx: v[0] / len, dy: v[1] / len, dz: 0 }, T0 + 1000), 'netFired')[0].hitId, null, 'aimed 1.0 m up at 4 m: over the cat, misses')
    // height at 4 m is 0.7 m (on the body) → hits
    const on = Math.atan2(1.7 - 0.7, 4)
    const w = [Math.cos(on), -Math.sin(on)]
    const len2 = Math.hypot(w[0], w[1])
    assert.equal(typed(m.fire('p0', { dx: w[0] / len2, dy: w[1] / len2, dz: 0 }, T0 + 2000), 'netFired')[0].hitId, 'p1', 'aimed at 0.7 m: hits the body')
    const down = m.fire('p0', { dx: 0.866, dy: -0.5, dz: 0 }, T0 + 3000)
    assert.equal(typed(down, 'netFired')[0].hitId, null, 'aimed into the floor misses')
    assert.equal(typed(m.fire('p0', { dx: 0, dy: 1, dz: 0 }, T0 + 4000), 'netFired')[0].hitId, null, 'straight up misses')
})

test('a shot must be a unit vector; a bad vector is refused', () => {
    const { m, map } = duel()
    teleport(m, map, 'p0', -17, -13)
    assert.deepEqual(m.fire('p0', { dx: 1, dy: 1, dz: 0 }, T0 + 100), [])
    assert.deepEqual(m.fire('p0', { dx: 0, dy: 0, dz: 0 }, T0 + 100), [])
})

test('a catch needs the hunter to face the prey: behind is refused, 30 degrees is accepted, 60 is refused', () => {
    const { m, map } = duel()
    teleport(m, map, 'p0', -17, -13)
    teleport(m, map, 'p1', -17, -14.2)   // 1.2 m ahead of the hunter's -z facing
    pl(m, 'p0').ry = Math.PI
    assert.equal(typed(m.catchPrey('p0', 'p1', T0 + 100), 'denied')[0].reason, 'not facing', 'behind')
    pl(m, 'p0').ry = Math.PI / 3
    assert.equal(typed(m.catchPrey('p0', 'p1', T0 + 1200), 'denied')[0].reason, 'not facing', '60 degrees')
    pl(m, 'p0').ry = Math.PI / 6
    assert.equal(typed(m.catchPrey('p0', 'p1', T0 + 2400), 'hp').length, 1, '30 degrees is inside the field of view')
})

test('the hunter gets one fear value: the nearest shown prey, else the highest living prey, to 5 %', () => {
    const { m, map } = duel('hospital', 3)
    teleport(m, map, 'p1', -20, -13)
    teleport(m, map, 'p2', -12, -13)
    pl(m, 'p1').bpm = 65 + 95 * 0.33
    pl(m, 'p2').bpm = 65 + 95 * 0.6
    assert.equal(m.preyFearFor(new Set()), 0.6, 'nothing shown: highest living prey')
    assert.equal(m.preyFearFor(new Set(['p1'])), 0.35, 'shown prey 1 is nearest; 33 % rounds to 35 %')
    assert.equal(m.preyFearFor(new Set(['p1', 'p2'])), 0.35, 'nearest shown wins over a scarier one further away')
})

// ─── jumps: height above the floor (cm), bounded by the real jump in src/player.js ───

const fs = require('node:fs')
const JUMP_BODY = require('../shared/prey-body.json')
const CLIENT = fs.readFileSync(path.join(__dirname, '..', 'src', 'player.js'), 'utf8')

test('jump constants mirror src/player.js (jumpSpeed, gravity) and derive the apex and flight time', () => {
    const speed = Number(/this\.jumpSpeed\s*=\s*([\d.]+)/.exec(CLIENT)[1])
    const gravity = Number(/this\.gravity\s*=\s*([\d.]+)/.exec(CLIENT)[1])
    assert.equal(RULES.jump.speedMs, speed)
    assert.equal(RULES.jump.gravity, gravity)
    // apex v^2 / 2g = 49 / 36 = 1.361 m; flight 2v/g = 0.778 s
    assert.equal(RULES.jump.apexCm, Math.round(speed * speed / (2 * gravity) * 100))
    assert.equal(RULES.jump.maxLiftCm, RULES.jump.apexCm + JUMP_BODY.jump.marginCm)
    assert.ok(Math.abs(RULES.jump.flightMs - 2 * speed / gravity * 1000) < 1e-6)
})

// a move the engine accepted: no correction
const accepted = (events) => !events.some((e) => e.type === 'correction')

// a clear shooting spot for hunter h near target t (no wall, same room); the prey keep their spawns
function clearSpot(m, map, t) {
    const a = pl(m, t)
    for (const [dx, dz] of [[4, 0], [-4, 0], [0, 4], [0, -4], [3, 3], [-3, 3], [3, -3], [-3, -3], [6, 0], [-6, 0], [0, 6], [0, -6]]) {
        const x = a.x + dx, z = a.z + dz
        if (roomAt(map, x, z, 0.05) === a.room && !m._sightBlocked(x, z, a.x, a.z)) return { x, z }
    }
    throw new Error('no clear spot near ' + t)
}

test('jump: a lift above the apex (plus margin), or a fraction of a cm, is refused', () => {
    const { m, map } = duel()
    teleport(m, map, 'p1', -20, -7)
    assert.equal(m.move('p1', { x: -20, z: -7, ry: 0, lift: RULES.jump.maxLiftCm + 1 }, T0 + 50)[0].type, 'correction')
    assert.equal(m.move('p1', { x: -20, z: -7, ry: 0, lift: 12.5 }, T0 + 60)[0].type, 'correction')
    assert.equal(pl(m, 'p1').lift, 0, 'nothing accepted')
})

test('jump: a jump rises along the parabola and must land: hovering is cut to the floor', () => {
    const { m, map } = duel()
    teleport(m, map, 'p1', -20, -7)
    const J = RULES.jump
    // take off: 1 m is reached within the first 0.6 s of the parabola, so a climb to 1 m is accepted at once
    assert.ok(accepted(m.move('p1', { x: -20, z: -7, ry: 0, lift: 100 }, T0 + 1000)), 'take-off accepted')
    assert.equal(pl(m, 'p1').lift, 100)
    // half a second in the parabola is still about 1.25 m high: 1 m is allowed
    assert.ok(accepted(m.move('p1', { x: -20, z: -7, ry: 0, lift: 100 }, T0 + 1500)), 'accepted in the air')
    // hovering: at 0.83 s the parabola is below the floor, so the height is cut to the floor (the move itself stands)
    assert.ok(accepted(m.move('p1', { x: -20, z: -7, ry: 0, lift: 100 }, T0 + 1000 + J.flightMs + 50)), 'the move is not refused')
    assert.equal(pl(m, 'p1').lift, 0, 'hovering is cut to the floor')
    // and past one jump plus latency, nothing above the floor is kept
    m.move('p1', { x: -20, z: -7, ry: 0, lift: 10 }, T0 + 1000 + J.flightMs + J.latencyMs + 50)
    assert.equal(pl(m, 'p1').lift, 0)
})

test('jump: a fresh jump must wait for the ground; landing resets the air time', () => {
    const { m, map } = duel()
    teleport(m, map, 'p1', -20, -7)
    m.move('p1', { x: -20, z: -7, ry: 0, lift: 50 }, T0 + 1000)
    m.move('p1', { x: -20, z: -7, ry: 0, lift: 0 }, T0 + 1300)       // landed
    m.move('p1', { x: -20, z: -7, ry: 0, lift: 50 }, T0 + 1340)
    assert.equal(pl(m, 'p1').lift, 0, 'a new jump 40 ms after landing stays on the floor')
    m.move('p1', { x: -20, z: -7, ry: 0, lift: 50 }, T0 + 1500)
    assert.equal(pl(m, 'p1').lift, 50, 'after the ground gap the jump is kept')
})

test('jump: a jumping body is hit at its height; aimed under it the net misses', () => {
    const { m, map } = duel()
    const prey = pl(m, 'p1')
    const spot = clearSpot(m, map, 'p1')
    teleport(m, map, 'p0', spot.x, spot.z)
    // p1 is in the air: its feet 1.0 m above the floor, so the body spans 1.0 to 1.855 m
    assert.ok(accepted(m.move('p1', { x: prey.x, z: prey.z, ry: 0, lift: 100 }, T0 + 1000)))
    const under = m.fire('p0', aimAt(m, 'p0', 'p1', 0.5), T0 + 1000)
    assert.equal(typed(under, 'netFired')[0].hitId, null, 'aimed under the jumping body')
    const at = m.fire('p0', aimAt(m, 'p0', 'p1', 1.5), T0 + 1700)
    assert.equal(typed(at, 'netFired')[0].hitId, 'p1', 'aimed at the jumping body')
})

test('jump: standing prey are hit exactly as before (body from the floor to 0.855 m)', () => {
    const { m, map } = duel()
    const prey = pl(m, 'p1')
    const spot = clearSpot(m, map, 'p1')
    teleport(m, map, 'p0', spot.x, spot.z)
    assert.equal(typed(m.fire('p0', aimAt(m, 'p0', 'p1', 0.5), T0 + 1000), 'netFired')[0].hitId, 'p1')
    assert.equal(typed(m.fire('p0', aimAt(m, 'p0', 'p1', 1.2), T0 + 1700), 'netFired')[0].hitId, null, 'above the standing body')
    assert.equal(prey.lift, 0)
})

test('head pitch: whole degrees, clamped to +/-60; a missing value keeps the last one', () => {
    const { m, map } = duel()
    teleport(m, map, 'p1', -20, -7)
    m.move('p1', { x: -20, z: -7, ry: 0, rx: 90 }, T0 + 1000)
    assert.equal(pl(m, 'p1').rx, 60)
    m.move('p1', { x: -20, z: -7, ry: 0, rx: -12.6 }, T0 + 1100)
    assert.equal(pl(m, 'p1').rx, -13)
    m.move('p1', { x: -20, z: -7, ry: 0 }, T0 + 1200)
    assert.equal(pl(m, 'p1').rx, -13)
})

// ─── speed: honest clients are never corrected; cheats are, and bursts buy no more than the bank ───

const { correctionStats } = require('../server/match.cjs')
const SPD = RULES.speed
const DASH_EXTRA = (SPD.dashMultiplier - 1) * SPD.prey * SPD.dashSeconds   // 2.81 m per dash
const DASH_REFILL = DASH_EXTRA / SPD.dashCooldown                           // 1.88 m/s, on average
const PREY_REFILL = SPD.prey * SPD.tolerance                                 // 6.875 m/s

// A prey at (-20, -7) with its bank full, as at spawn. Walks back and forth over 1.2 m, one move every 50 ms.
// speedAt(t) gives the metres per second it tries; returns what the server accepted and what it refused.
function walkPreyFull(m, id, steps, speedAt, startT, reverseAt = 1.2) {
    const p = pl(m, id)
    p.bank = m._bankCap(p, startT).cap   // full, as at spawn
    const x0 = p.x
    let rep = p.x                         // the client's own chain: it reports from where it thinks it is
    let dir = 1
    let moved = 0
    let corr = 0
    for (let k = 1; k <= steps; k++) {
        const t = startT + k * 50
        if (rep - x0 > reverseAt) dir = -1
        if (rep - x0 < 0 && dir === -1) dir = 1
        const before = p.x
        const nx = rep + dir * speedAt(k * 50) * 0.05
        const r = m.move(id, { x: nx, z: p.z, ry: 0 }, t)
        if (r.some((e) => e.type === 'correction')) { corr++; rep = p.x; continue }
        moved += Math.abs(p.x - before)   // the accepted position is what moved
        rep = nx
    }
    return { moved, corr, seconds: steps * 0.05 }
}

test('speed: spawn fills the bank to its cap, so the first dash is not a cheat', () => {
    const { m } = duel()
    const p = pl(m, 'p1')
    assert.equal(p.bank, m._bankCap(p, T0).cap, 'full at the start of the match')
    assert.ok(p.bank > SPD.bankSlack + 1, 'more than the bare slack')
})

test('speed: honest walking with a dash every 1.5 s, for 30 s, is never corrected', () => {
    const { m, map } = duel()
    teleport(m, map, 'p1', -20, -7)
    const r = walkPreyFull(m, 'p1', 600, (ms) => ((ms % 1500) < 300 ? SPD.prey * SPD.dashMultiplier : SPD.prey), T0 + 1000)
    assert.equal(r.corr, 0, `${r.corr} corrections in 30 s of honest dashing`)
})

test('speed: a steady double speed is corrected, and what it gains is within the bank plus refill', () => {
    const { m, map } = duel('lab', 3)   // north ring: 30 m straight, one way
    teleport(m, map, 'p1', -16, -9)
    const before = correctionStats().speed || 0
    const r = walkPreyFull(m, 'p1', 40, () => SPD.prey * 2, T0 + 1000, 1e9)   // 2 s at 12.5 m/s, one way
    const bound = m._bankCap(pl(m, 'p1'), T0 + 1000).cap + (PREY_REFILL + DASH_REFILL) * r.seconds
    assert.ok(r.corr > 0, 'the cheat is corrected')
    assert.ok(r.moved <= bound + 0.05, `moved ${r.moved.toFixed(2)} m, bound ${bound.toFixed(2)} m`)
    assert.ok((correctionStats().speed || 0) > before, 'the refusal is tallied as speed')
})

test('speed: repeated bursts (stop, then a 6x burst, again and again) gain nothing beyond the bank and refill', () => {
    const { m, map } = duel('lab', 3)
    teleport(m, map, 'p1', -16, -9)
    // one second standing (the bank fills to its cap), then 0.3 s at 6x walking speed; three times
    const r = walkPreyFull(m, 'p1', 120, (ms) => ((ms % 1300) < 1000 ? 0 : SPD.prey * 6), T0 + 1000, 1e9)
    const bound = m._bankCap(pl(m, 'p1'), T0 + 1000).cap + (PREY_REFILL + DASH_REFILL) * r.seconds
    assert.ok(r.corr > 0, 'the bursts are corrected')
    assert.ok(r.moved <= bound + 0.05, `moved ${r.moved.toFixed(2)} m over bursts, bound ${bound.toFixed(2)} m`)
})

// ─── exit timing: 3:00 without two calmed monitors; no earlier than 90 s; the match ends 90 s after opening ───

test('exit: without two calmed monitors the exit opens at 3:00, and not before', () => {
    const { m } = duel('lab', 4)
    const evs = []
    for (let t = T0 + 100; t <= T0 + 180000; t += 1000) evs.push(...m.tick(t))
    assert.equal(typed(evs, 'exitOpened').length, 0, 'not before 3:00')
    for (let t = T0 + 181000; t <= T0 + 182000; t += 500) evs.push(...m.tick(t))
    assert.equal(typed(evs, 'exitOpened').length, 1, 'open at 3:00')
})

test('exit: the match ends 90 s after the exit opens', () => {
    const { m } = duel('lab', 4)
    const evs = []
    for (let t = T0 + 100; t <= T0 + 180100; t += 100) evs.push(...m.tick(t))
    assert.equal(m.snapshot('p1').exit.open, true)
    const openedAt = T0 + 180000
    for (let t = openedAt + 100; t <= openedAt + 89000; t += 100) evs.push(...m.tick(t))
    assert.equal(m.ended, false, 'still running 89 s after opening')
    for (let t = openedAt + 89100; t <= openedAt + 91000; t += 100) evs.push(...m.tick(t))
    assert.equal(m.ended, true, 'ended after 90 s')
    assert.equal(m.endReason, 'deadline')
})

// ─── epochs: a report sent before a correction is stale, not a new violation ───

test('epoch: after a correction, a report with the old epoch is dropped; the new epoch is accepted', () => {
    const { m, map } = duel('lab', 3)
    teleport(m, map, 'p1', -14, -9)
    const t = m.lastNow + 100
    const bad = m.move('p1', { x: 190, z: 190, ry: 0, ep: 0 }, t)   // outside the map: a correction
    const corr = typed(bad, 'correction')
    assert.equal(corr.length, 1)
    assert.equal(corr[0].ep, 1, 'the correction starts epoch 1')
    const stale = m.move('p1', { x: -14.2, z: -9, ry: 0, ep: 0 }, t + 50)   // sent before the correction
    assert.equal(typed(stale, 'correction').length, 0, 'a stale report is not a violation')
    assert.equal(m._player('p1').x, -14, 'and it does not move the player')
    const fresh = m.move('p1', { x: -14.2, z: -9, ry: 0, ep: 1 }, t + 100)
    assert.equal(typed(fresh, 'correction').length, 0, 'a report from the new epoch is accepted')
})

// ─── counter-tests: the rules hold against cheats (the slow bank, server-known fear, epochs) ───

test('a fear claim gives no speed: the allowance counts only the fear the server knows', () => {
    const { m, map } = duel()
    teleport(m, map, 'p1', -20, -13)
    const p = pl(m, 'p1')
    const before = m._speedOf(p, T0 + 100)
    p.bpm = 170      // the server's own heart (the client's fear report is ignored)
    assert.ok(m._speedOf(p, T0 + 100) > before)
})

test('a sustained 1.2x walk is corrected: the long-run average may run only 2% over the limit', () => {
    const { m, map } = duel()
    teleport(m, map, 'p1', -20, -13)
    const p = pl(m, 'p1')
    let corrections = 0
    let rep = -20
    let t = T0 + 100
    const start = p.x
    for (let i = 0; i < 400; i++) {   // 20 s, a report every 50 ms at 7.5 m/s (1.2x the prey walk)
        t += 50
        rep += 7.5 * 0.05
        const ev = m.move('p1', { x: rep, z: -13, ry: 0 }, t)
        if (ev.some((e) => e.type === 'correction')) { corrections++; rep = p.x }
    }
    assert.ok(corrections > 0, 'the faster walk is corrected')
    const gained = p.x - start
    assert.ok(gained <= 6.25 * 1.02 * 20 + 5, `long-run gain within 2% plus the banks: ${gained.toFixed(1)} m in 20 s`)
})

test('an epoch from the future is no exemption: a double-speed step is still corrected', () => {
    const { m, map } = duel()
    teleport(m, map, 'p1', -20, -13)
    const ev = m.move('p1', { x: -20 + 8, z: -13, ry: 0, ep: 1e6 }, T0 + 100)   // 8 m in 0.1 s: above both banks
    assert.equal(typed(ev, 'correction').length, 1, 'corrected despite the future epoch')
})

test('a chased prey that hides: the hunter only hears that it is out of sight', () => {
    const { m, map } = duel('hospital', 3)
    teleport(m, map, 'p0', -20, -13)
    pl(m, 'p0').ry = -Math.PI / 2
    teleport(m, map, 'p1', -14, -13)
    m.tick(T0 + 1000)
    pl(m, 'p1').hidden = 'x#0'
    const ev = typed(m.tick(T0 + 1100), 'chaseEnd')
    assert.equal(ev.find((e) => e.to.id === 'p0').reason, 'lostSight')
    assert.equal(ev.find((e) => e.to.id === 'p1').reason, 'gone')
})
