// tests/heart.test.cjs — the prey's heart: rules (server/heart.cjs) and the match (server/match.cjs).
// Run: node --test tests/heart.test.cjs
const { test } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { Match, RULES } = require('../server/match.cjs')
const HEART = require('../server/heart.cjs')
const { roomAt } = require('../shared/validate-map.cjs')

const H = RULES.heart
const MAP = require(path.join(__dirname, '..', 'shared', 'maps', 'hospital.json'))
const T0 = 100000
const ids = (n) => Array.from({ length: n }, (_, i) => 'p' + i)
const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} not within ${tol} of ${b}`)

function started(n = 4) {
    const m = new Match({ map: MAP, players: ids(n), seed: 7 })
    m.start(T0)
    return m
}
const pl = (m, id) => m.players.get(id)
const roleOf = (m, role) => [...m.players.values()].filter((p) => p.role === role).map((p) => p.id)
const typed = (events, type) => events.filter((e) => e.type === type)
const toId = (events, type, id) => events.filter((e) => e.type === type && e.to && e.to.id === id)

function teleport(m, id, x, z) {
    const p = pl(m, id)
    p.x = x
    p.z = z
    p.room = roomAt(MAP, x, z, 0.05)
    p.history = [{ t: m.lastNow, x, z }]
    p.lastMoveAt = m.lastNow - 60000
}
const ROOM = MAP.rooms.find((r) => r.w >= 8 && r.d >= 8)
const OPEN = { x: ROOM.x, z: ROOM.z }

// a hunter 2 m from the prey, facing it
function duelNear(m) {
    const [hunter] = roleOf(m, 'hunter')
    const [prey] = roleOf(m, 'prey')
    teleport(m, hunter, OPEN.x, OPEN.z)
    teleport(m, prey, OPEN.x + 2, OPEN.z)
    return { hunter, prey }
}

// ─── the rules, on their own ───

test('heart: the bpm follows the target: half way in riseHalfS up, fallHalfS down', () => {
    near(HEART.follow(65, 125, H.riseHalfS, H), 95, 1e-9)
    near(HEART.follow(125, 65, H.fallHalfS, H), 95, 1e-9)
    near(HEART.follow(65, 125, 0, H), 65, 1e-9)
})

test('heart: fear is (bpm - 65) / 95, limited to 0..1', () => {
    assert.equal(HEART.fearOf(40, H), 0)
    assert.equal(HEART.fearOf(65, H), 0)
    near(HEART.fearOf(112.5, H), 0.5, 1e-9)
    assert.equal(HEART.fearOf(160, H), 1)
    assert.equal(HEART.fearOf(400, H), 1)
})

test('heart: hunter distance: +45 at 2 m, nothing at 14 m, half through a wall', () => {
    assert.equal(HEART.distanceTerm(2, false, H), 45)
    assert.equal(HEART.distanceTerm(14, false, H), 0)
    assert.equal(HEART.distanceTerm(30, false, H), 0)
    near(HEART.distanceTerm(8, false, H), 22.5, 1e-9)
    near(HEART.distanceTerm(2, true, H), 22.5, 1e-9)
})

test('heart: the target stays between minBpm and maxBpm and adds each input once', () => {
    const base = { d: null, behindWall: false, seen: false, running: false, dark: false, heartsLost: 0,
        spike: 0, still: false, locker: false, lockerNearHunter: false, monitorCalm: false, steadyCut: 0 }
    assert.equal(HEART.targetOf(base, H), H.restBpm)
    assert.equal(HEART.targetOf({ ...base, d: 2, seen: true, running: true, dark: true, heartsLost: 1 }, H),
        H.restBpm + 45 + H.seenBoost + H.runBoost + H.darkBoost + H.lostBoost)
    assert.equal(HEART.targetOf({ ...base, still: true }, H), H.restBpm - H.stillCalm)
    assert.equal(HEART.targetOf({ ...base, locker: true }, H), Math.max(H.minBpm, H.restBpm - H.lockerCalm), 'the floor is minBpm')
    assert.equal(HEART.targetOf({ ...base, locker: true, lockerNearHunter: true, d: 3 }, H),
        H.restBpm + HEART.distanceTerm(3, false, H))
    assert.equal(HEART.targetOf({ ...base, monitorCalm: true }, H), Math.max(H.minBpm, H.restBpm - H.monitorCalm))
    assert.equal(HEART.targetOf({ ...base, steadyCut: 4 }, H), H.restBpm - 4)
    assert.equal(HEART.targetOf({ ...base, d: 2, seen: true, running: true, dark: true, heartsLost: 9, spike: 500 }, H), H.maxBpm)
    assert.equal(HEART.targetOf({ ...base, still: true, locker: true, monitorCalm: true, steadyCut: 99 }, H), H.minBpm)
})

test('heart: a spike halves every spikeHalfS and adds nothing when there is none', () => {
    assert.equal(HEART.spikeNow(0, 0, 1000, H), 0)
    near(HEART.spikeNow(30, 1000, 1000 + H.spikeHalfS * 1000, H), 15, 1e-9)
    near(HEART.spikeNow(30, 1000, 1000 + 2 * H.spikeHalfS * 1000, H), 7.5, 1e-9)
})

test('heart: a steady press counts within 130 ms of the beat, plus up to 80 ms for the ping', () => {
    assert.deepEqual(HEART.beatOk(1000, 1000, 0, H), { ok: true })
    assert.deepEqual(HEART.beatOk(1130, 1000, 0, H), { ok: true })
    assert.deepEqual(HEART.beatOk(1131, 1000, 0, H), { ok: false, reason: 'late' })
    assert.deepEqual(HEART.beatOk(869, 1000, 0, H), { ok: false, reason: 'early' })
    assert.deepEqual(HEART.beatOk(1200, 1000, 80, H), { ok: true }, 'the ping gives 80 ms more')
    assert.deepEqual(HEART.beatOk(1200, 1000, 500, H), { ok: true }, 'the ping gives 80 ms at most (a half ping of 500)')
    assert.deepEqual(HEART.beatOk(1300, 1000, 500, H), { ok: false, reason: 'late' }, '300 ms is outside 130 + 80')
    assert.deepEqual(HEART.beatOk(1211, 1000, 80, H), { ok: false, reason: 'late' })
})

// ─── the match ───

test('heart: a prey with a hunter 2 m away gets a higher bpm; alone it stays near rest', () => {
    const near2 = started(4)
    const { prey } = duelNear(near2)
    for (let t = 1; t <= 10; t++) near2.tick(T0 + 1000 * t)
    const close = pl(near2, prey).bpm

    const alone = started(4)
    const [, far] = roleOf(alone, 'prey')
    teleport(alone, far, OPEN.x, OPEN.z)
    for (let t = 1; t <= 10; t++) alone.tick(T0 + 1000 * t)
    assert.ok(close > 100, `close bpm ${close}`)   // 2 m: +45 on rest; the prey does not move, so -5 still
    assert.ok(pl(alone, far).bpm < 80, `alone bpm ${pl(alone, far).bpm}`)
})

test('heart: the prey gets its own heart; the hunter never gets a prey heart', () => {
    const m = started(4)
    const { hunter, prey } = duelNear(m)
    const ev = m.tick(T0 + 1000)
    assert.equal(toId(ev, 'heart', prey).length, 1, 'the prey gets its heart')
    assert.equal(toId(ev, 'heart', hunter).length, 0, 'the hunter never gets it')
    const hEv = toId(ev, 'heart', prey)[0]
    assert.ok(Number.isInteger(hEv.bpm) && hEv.bpm >= H.minBpm && hEv.bpm <= H.maxBpm)
    assert.ok(hEv.beatMs > 0 && hEv.beatAt <= T0 + 1000 && hEv.beatNo >= 0)
    assert.equal(m.snapshot(hunter).mine, null, 'the hunter has no prey state')
    assert.equal(typeof m.snapshot(prey).mine.bpm, 'number')
})

test('heart: the bpm is sent only on a 3 bpm change or every 2 s', () => {
    const m = started(4)
    const { prey } = duelNear(m)
    const mine = (ev) => toId(ev, 'heart', prey).length   // the 3 prey each get their own; count this one
    const first = mine(m.tick(T0 + 1000))
    const quiet = mine(m.tick(T0 + 1100))
    assert.equal(first, 1)
    assert.equal(quiet, 0, 'nothing new in 100 ms')
    const later = mine(m.tick(T0 + 3100))
    assert.equal(later, 1, 'sent again after 2 s')
})

// one good press on the next beat: ticks to just before it, then presses on it
function pressNext(m, prey, pingMs = 0, late = 0) {
    const p = pl(m, prey)
    m.tick(p.nextBeatAt - 1)
    const beat = p.beatNo + 1
    const nb = p.nextBeatAt
    return { beat, ev: m.steady(prey, { beat, pingMs }, nb + late) }
}
const firstRes = (ev) => typed(ev, 'steadyResult')[0]

test('heart: three good presses in a row give the full effect (lower by 4), then no steadying for 15 s', () => {
    const m = started(4)
    const { prey } = duelNear(m)
    m.tick(T0 + 1000)
    const p = pl(m, prey)
    assert.equal(firstRes(pressNext(m, prey).ev).reason, 'streak', 'the first press: no effect yet')
    assert.equal(p.steadyCut, 0)
    assert.equal(firstRes(pressNext(m, prey).ev).reason, 'streak', 'the second press: no effect yet')
    const third = firstRes(pressNext(m, prey).ev)
    assert.equal(third.ok, true)
    assert.equal(third.lowered, 4, 'the third in a row: the full effect')
    assert.equal(p.steadyCut, 4)
    const locked = firstRes(pressNext(m, prey).ev)
    assert.equal(locked.ok, false)
    assert.equal(locked.reason, 'cooldown', 'no steadying for 15 s')
    assert.equal(p.steadyCut, 4, 'the lock lowers nothing')
})

test('heart: a missed press has no penalty: no bpm rise, no hunter sound, and the streak restarts', () => {
    const m = started(4)
    const { hunter, prey } = duelNear(m)
    m.tick(T0 + 1000)
    const p = pl(m, prey)
    pressNext(m, prey)
    pressNext(m, prey)
    const spike = p.spikeAmt
    const miss = pressNext(m, prey, 0, -300)     // 300 ms early (nearest to this beat): a miss
    const res = firstRes(miss.ev)
    assert.equal(res.ok, false)
    assert.equal(res.reason, 'early')
    assert.equal(p.spikeAmt, spike, 'no spike from a miss')
    assert.equal(typed(miss.ev, 'loudBeat').length, 0, 'the hunter hears nothing')
    assert.equal(p.steadyStreak, 0, 'the streak restarts after a miss')
    m.tick(p.nextBeatAt + 1)   // the next beat: the miss used this one
    assert.equal(firstRes(pressNext(m, prey).ev).reason, 'streak', 'a good press after a miss starts again at 1')
})

test('heart: wrong beat number and a second press on the same beat are refused', () => {
    const m = started(4)
    const { prey } = duelNear(m)
    m.tick(T0 + 1000)
    const p = pl(m, prey)
    m.tick(p.nextBeatAt - 1)
    const beat = p.beatNo + 1
    const nb = p.nextBeatAt
    assert.equal(firstRes(m.steady(prey, { beat: beat + 5, pingMs: 0 }, nb)).reason, 'beat')
    assert.equal(firstRes(m.steady(prey, { beat, pingMs: 0 }, nb)).ok, true)
    assert.equal(firstRes(m.steady(prey, { beat, pingMs: 0 }, nb)).reason, 'once', 'one press per beat')
    assert.equal(p.steadyStreak, 1, 'only the first press counted')
})

test('heart: the match cap: at most steadyMax, the last lowering is only the rest', () => {
    const m = started(4)
    const { prey } = duelNear(m)
    m.tick(T0 + 1000)
    const p = pl(m, prey)
    p.steadyCut = H.steadyMax - 2
    pressNext(m, prey); pressNext(m, prey)
    const last = firstRes(pressNext(m, prey).ev)
    assert.equal(last.lowered, 2, 'only the 2 left under the cap')
    assert.equal(p.steadyCut, H.steadyMax)
    // after the lock, nothing more
    m.tick(p.steadyLockUntil + 100)
    pressNext(m, prey); pressNext(m, prey)
    assert.equal(firstRes(pressNext(m, prey).ev).reason, 'cap')
})

test('heart: the ping adds at most 80 ms to the beat window', () => {
    const m = started(4)
    const { prey } = duelNear(m)
    m.tick(T0 + 1000)
    const p = pl(m, prey)
    m.tick(p.nextBeatAt - 1)
    const beat = p.beatNo + 1
    const nb = p.nextBeatAt
    assert.equal(firstRes(m.steady(prey, { beat, pingMs: 300 }, nb + 200)).ok, true, '300 ms ping: 80 ms more, so 200 ms late is in')
    m.tick(p.nextBeatAt - 1)
    const beat2 = p.beatNo + 1
    const res = firstRes(m.steady(prey, { beat: beat2, pingMs: 300 }, p.nextBeatAt + 400))
    assert.equal(res.ok, false, '300 ms late is outside 130 + 80')
})

test('heart: running stops a steady press', () => {
    const m = started(4)
    const { prey } = duelNear(m)
    m.tick(T0 + 1000)
    const p = pl(m, prey)
    p.runSince = m.lastNow - 5000
    p.lastMoveAt = m.lastNow
    const beat = p.beatNo + 1
    const res = firstRes(m.steady(prey, { beat, pingMs: 0 }, p.nextBeatAt))
    assert.equal(res.ok, false)
    assert.equal(res.reason, 'running')
})

test('heart: steady works in a locker too, and the hunter gets no heart number from it', () => {
    const m = started(4)
    const { hunter, prey } = duelNear(m)
    const l = m.lockers[0]
    teleport(m, prey, l.x, l.z)
    m.hide(prey, l.key, T0 + 1)
    m.tick(T0 + 1000)
    const p = pl(m, prey)
    const nb = p.nextBeatAt
    m.tick(nb - 1)
    const ev = m.steady(prey, { beat: p.beatNo + 1, pingMs: 0 }, nb)
    assert.equal(typed(ev, 'steadyResult')[0].ok, true)
    for (const e of ev) if (e.to && e.to.id === hunter) assert.ok(!('bpm' in (e.data || {})) && e.type !== 'heart' && e.type !== 'steadyResult')
})

test('heart: a client fear report has no effect (fearUpdate 1.0, noise, darkness)', () => {
    const m = started(4)
    const { prey } = duelNear(m)
    m.tick(T0 + 1000)
    const before = pl(m, prey).bpm
    assert.deepEqual(m.setFear(prey, 1, T0 + 1100), [])
    assert.deepEqual(m.noise(prey, 1, T0 + 1100), [])
    assert.deepEqual(m.setDarkness(prey, 1, T0 + 1100), [])
    near(pl(m, prey).bpm, before, 0.5)
})

test('heart: a hidden prey does not leak its bpm to the hunter', () => {
    const m = started(4)
    const { hunter, prey } = duelNear(m)
    const l = m.lockers[0]
    teleport(m, prey, l.x, l.z)
    m.hide(prey, l.key, T0 + 1)
    const ev = m.tick(T0 + 1000)
    assert.equal(toId(ev, 'heart', hunter).length, 0)
    const snap = JSON.stringify(m.snapshot(hunter))
    assert.ok(!snap.includes('"bpm"'), 'the hunter snapshot has no bpm field')
})

test('heart: the bpm is kept by the player object, so a rejoin keeps it', () => {
    const m = started(4)
    const { prey } = duelNear(m)
    for (let t = 1; t <= 6; t++) m.tick(T0 + 1000 * t)
    const before = pl(m, prey)
    const bpm = before.bpm
    assert.ok(bpm > H.restBpm, 'the heart is up before the rejoin')
    m.tick(T0 + 6500)
    assert.equal(pl(m, prey), before, 'the same player object is kept')
    near(pl(m, prey).bpm, bpm, 6)
})

test('heart: the rules are all in RULES.heart (the heart reads no other numbers)', () => {
    for (const k of ['restBpm', 'minBpm', 'maxBpm', 'fearBase', 'fearSpan', 'riseHalfS', 'fallHalfS', 'steadyCut', 'steadyMax', 'beatTolMs', 'pingTolMs']) {
        assert.ok(typeof H[k] === 'number', k)
    }
    assert.equal(H.fearBase + H.fearSpan, 160, 'fear reaches 1 at 160 bpm')
})
