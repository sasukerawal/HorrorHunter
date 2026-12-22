// tests/features.test.cjs — decoy, breath and blackout rules (the features that answer fear).
// Run: node --test tests/features.test.cjs
const { test } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { Match, RULES } = require('../server/match.cjs')
const { roomAt } = require('../shared/validate-map.cjs')

const MAP = require(path.join(__dirname, '..', 'shared', 'maps', 'hospital.json'))
const T0 = 100000
const ids = (n) => Array.from({ length: n }, (_, i) => 'p' + i)

function started(n = 4) {
    const m = new Match({ map: MAP, players: ids(n), seed: 7 })
    m.start(T0)
    return m
}
const pl = (m, id) => m.players.get(id)
const roleOf = (m, role) => [...m.players.values()].filter((p) => p.role === role).map((p) => p.id)
const typed = (events, type) => events.filter((e) => e.type === type)

// White-box placement, as in tests/match.test.cjs
function teleport(m, id, x, z) {
    const p = pl(m, id)
    p.x = x
    p.z = z
    p.room = roomAt(MAP, x, z, 0.05)
    p.history = [{ t: m.lastNow, x, z }]
    p.lastMoveAt = m.lastNow - 60000
}

// the middle of the first big room: a spot with open floor around it
const ROOM = MAP.rooms.find((r) => r.w >= 8 && r.d >= 8)
const OPEN = { x: ROOM.x, z: ROOM.z }

function hideAt(m, id, now) {
    const l = m.lockers[0]
    teleport(m, id, l.x, l.z)
    return { l, ev: m.hide(id, l.key, now) }
}

// ─── decoy ───────────────────────────────────────────────────────────────

test('decoy: two throws per match, the third is refused and counted only on success', () => {
    const m = started()
    const prey = roleOf(m, 'prey')[0]
    teleport(m, prey, OPEN.x, OPEN.z)
    // open floor: landing 3 m away on the first room's open side
    const a = m.throwDecoy(prey, { x: OPEN.x + 3, z: OPEN.z }, T0 + 1000)
    assert.equal(typed(a, 'decoy').length, 1)
    assert.equal(pl(m, prey).decoys, 1)
    m.throwDecoy(prey, { x: OPEN.x, z: OPEN.z + 3 }, T0 + 2000)
    assert.equal(pl(m, prey).decoys, 0)
    const third = m.throwDecoy(prey, { x: OPEN.x + 1, z: OPEN.z + 1 }, T0 + 3000)
    assert.equal(typed(third, 'decoy').length, 0)
    assert.equal(typed(third, 'denied')[0].reason, 'none left')
})

test('decoy: landing is clamped to the reach, however far the client asks', () => {
    const m = started()
    const prey = roleOf(m, 'prey')[0]
    // the west corridor is 24 m long: a 500 m request still lands 10 m out, inside the corridor
    const C = MAP.rooms.find((r) => r.id === 'west-corridor')
    teleport(m, prey, C.x, C.z)
    const [e] = typed(m.throwDecoy(prey, { x: C.x + 500, z: C.z }, T0 + 1000), 'decoy')
    assert.ok(e, 'a landing inside the corridor')
    assert.ok(Math.abs(e.x - (C.x + RULES.decoy.rangeM)) < 1e-9)
    assert.ok(Math.abs(e.z - C.z) < 1e-9)
})

test('decoy: the sound carries only the landing point, never who threw it', () => {
    const m = started()
    const prey = roleOf(m, 'prey')[0]
    teleport(m, prey, OPEN.x, OPEN.z)
    const [e] = typed(m.throwDecoy(prey, { x: OPEN.x + 2, z: OPEN.z + 2 }, T0 + 1000), 'decoy')
    assert.deepEqual(Object.keys(e).filter((k) => k !== 'to' && k !== 'type').sort(), ['x', 'z'])
    assert.equal(e.id, undefined)
    assert.equal(e.from, undefined)
})

test('decoy: a wall stops the landing; a hidden prey cannot throw', () => {
    const m = started()
    const prey = roleOf(m, 'prey')[0]
    // a plain wall piece with a prey on one side and the landing on the other
    const w = m.prep.walls.find((x) => !x.glass && x.gate === null && x.ax === x.bx && Math.abs(x.az - x.bz) > 2)
    assert.ok(w, 'map has a solid vertical wall')
    const mz = (w.az + w.bz) / 2
    teleport(m, prey, w.ax - 1, mz)
    // the landing stops short of the wall: it lands on the prey's side, and the throw is counted
    const [landed] = typed(m.throwDecoy(prey, { x: w.ax + 1, z: mz }, T0 + 1000), 'decoy')
    assert.ok(landed, 'the sound lands short of the wall')
    assert.ok(landed.x < w.ax, 'the landing is on the prey side of the wall')
    assert.equal(pl(m, prey).decoys, RULES.decoy.count - 1)

    const hidden = roleOf(m, 'prey')[1]
    hideAt(m, hidden, T0 + 1000)
    assert.equal(typed(m.throwDecoy(hidden, { x: 0, z: 0 }, T0 + 1500), 'decoy').length, 0)
})

test('decoy: the hunter pulse points at the sound for heardMs, not at the prey', () => {
    const m = started()
    const [h] = roleOf(m, 'hunter')
    const prey = roleOf(m, 'prey')[0]
    const hp = pl(m, h)
    hp.x = OPEN.x; hp.z = OPEN.z; hp.ry = 0    // faces -z; a point at +x is the 'right' band
    teleport(m, prey, OPEN.x - 4, OPEN.z - 4)  // the prey itself is front-left
    pl(m, prey).bpm = 65 + 95 * (0.9)                  // and frightened enough to be sensed
    assert.deepEqual(m._pulseBands(hp, T0 + 1000), ['front-left'])
    m.decoy = { x: OPEN.x + 5, z: OPEN.z, until: T0 + 1000 + RULES.decoy.heardMs }
    assert.deepEqual(m._pulseBands(hp, T0 + 1000), ['right'])
    assert.deepEqual(m._pulseBands(hp, T0 + 1000 + RULES.decoy.heardMs + 1), ['front-left'])
})

test('decoy: the count survives a rejoin (away and resume keep the same player)', () => {
    const m = started()
    const prey = roleOf(m, 'prey')[0]
    teleport(m, prey, OPEN.x, OPEN.z)
    m.throwDecoy(prey, { x: OPEN.x + 2, z: OPEN.z }, T0 + 1000)
    m.setAway(prey, T0 + 1500)
    m.resume(prey, T0 + 2000)
    assert.equal(pl(m, prey).decoys, RULES.decoy.count - 1)
    assert.equal(m.snapshot(prey).mine.decoys, RULES.decoy.count - 1)
})

// ─── breath ──────────────────────────────────────────────────────────────

test('breath: only a hidden prey holds; the hold is up to maxMs and shorter at high fear', () => {
    const m = started()
    const prey = roleOf(m, 'prey')[0]
    teleport(m, prey, OPEN.x, OPEN.z)
    assert.equal(typed(m.holdBreath(prey, T0 + 1000), 'breath').length, 0, 'not in a locker: no hold')
    hideAt(m, prey, T0 + 1000)
    const [calm] = typed(m.holdBreath(prey, T0 + 1000), 'breath')
    assert.ok(calm && calm.ms <= RULES.breath.maxMs && calm.ms >= RULES.breath.maxMs - 1, 'calm: about maxMs')
    m.releaseBreath(prey, T0 + 1100)
    pl(m, prey).breathReadyAt = 0
    pl(m, prey).bpm = 65 + 95 * (1)
    const [scared] = typed(m.holdBreath(prey, T0 + 2000), 'breath')
    assert.ok(Math.abs(scared.ms - RULES.breath.minMs) < 1, 'full fear: minMs')
})

test('breath: the hold runs out into a gasp heard within gaspRangeM only, then recovery', () => {
    const m = started()
    const [h] = roleOf(m, 'hunter')
    const prey = roleOf(m, 'prey')[0]
    const { l } = hideAt(m, prey, T0 + 1000)
    m.holdBreath(prey, T0 + 1000)
    const ms = pl(m, prey).breathUntil - (T0 + 1000)
    // the hunter stands far away: no gasp for the hunter
    teleport(m, h, l.x + 40, l.z + 40)
    const runOut = m.tick(T0 + 1000 + ms + 10)
    assert.equal(typed(runOut, 'gasp').filter((e) => e.to.id === h).length, 0)
    assert.equal(typed(runOut, 'gasp').filter((e) => e.to.id === prey).length, 1, 'the prey itself hears it')
    assert.equal(typed(runOut, 'breathEnd').length, 1)
    // recovery: a new hold is refused until recoveryMs has passed
    const early = m.holdBreath(prey, T0 + 1000 + ms + 100)
    assert.equal(typed(early, 'denied')[0].reason, 'recovering')
    const late = m.holdBreath(prey, T0 + 1000 + ms + RULES.breath.recoveryMs + 50)
    assert.equal(typed(late, 'breath').length, 1)
})

test('breath: a release is not a gasp, and leaving the locker ends the hold', () => {
    const m = started()
    const prey = roleOf(m, 'prey')[0]
    hideAt(m, prey, T0 + 1000)
    m.holdBreath(prey, T0 + 1000)
    const rel = m.releaseBreath(prey, T0 + 1500)
    assert.equal(typed(rel, 'breathEnd').length, 1)
    assert.equal(typed(m.tick(T0 + 1600), 'gasp').length, 0)
    pl(m, prey).breathReadyAt = 0
    m.holdBreath(prey, T0 + 3000)
    m.leaveLocker(prey, T0 + 3100)
    assert.equal(pl(m, prey).breathUntil, 0)
})

test('breath: a holding prey is not in the hunter pulse or the heartbeat value', () => {
    const m = started()
    const [h] = roleOf(m, 'hunter')
    const prey = roleOf(m, 'prey')[0]
    const hp = pl(m, h)
    hp.x = 0; hp.z = 0; hp.ry = 0
    const { l } = hideAt(m, prey, T0 + 1000)
    pl(m, prey).bpm = 65 + 95 * (0.9)
    // hidden already excludes the pulse; a holding prey is also kept out of the heartbeat
    m.holdBreath(prey, T0 + 1000)
    assert.equal(m.holdBreath(prey, T0 + 1001).length, 0, 'a second hold is ignored')
    assert.ok(pl(m, prey).breathUntil > T0 + 1001)
    assert.equal(m.snapshot(prey).mine.holding, true)
    assert.equal(m.snapshot(h).mine, null, 'the hunter never sees the hold flag')
    const shown = new Set([prey])
    assert.equal(m.preyFearFor(shown), 0, 'heartbeat for the hunter is silent while holding')
    void l
})

// ─── blackout ────────────────────────────────────────────────────────────

test('blackout: fear above 80% darkens the prey room once; cooldown 45 s; exit room while escaping is spared', () => {
    const m = started()
    const prey = roleOf(m, 'prey')[0]
    teleport(m, prey, OPEN.x, OPEN.z)
    const room = pl(m, prey).room
    pl(m, prey).bpm = 65 + 95 * (0.95)   // well above 80% after the first second of falling
    const first = typed(m.tick(T0 + 1000), 'blackout')
    assert.ok(first.length >= 1, 'a blackout event')
    assert.equal(first[0].room, room)
    assert.equal(first[0].darkMs, RULES.blackout.darkMs)
    assert.equal(first[0].fadeOutMs, RULES.blackout.fadeOutMs)
    assert.equal(first[0].fadeInMs, RULES.blackout.fadeInMs)
    // within the cooldown: no second one
    pl(m, prey).bpm = 65 + 95 * (1)
    assert.equal(typed(m.tick(T0 + 1000 + RULES.blackout.cooldownMs - 1000), 'blackout').length, 0)
    // after the cooldown: again (the heart has fallen in the meantime, so the fear is set again)
    pl(m, prey).bpm = 65 + 95 * 1
    assert.ok(typed(m.tick(T0 + 1000 + RULES.blackout.cooldownMs + 100), 'blackout').length >= 1)
})

test('blackout: fear at or below 80% does nothing; a hidden prey never triggers it', () => {
    const m = started()
    const prey = roleOf(m, 'prey')[0]
    teleport(m, prey, OPEN.x, OPEN.z)
    pl(m, prey).bpm = 65 + 95 * (RULES.blackout.fearMin)
    assert.equal(typed(m.tick(T0 + 1000), 'blackout').length, 0)
    hideAt(m, prey, T0 + 2000)
    pl(m, prey).bpm = 65 + 95 * (1)
    assert.equal(typed(m.tick(T0 + 3000), 'blackout').length, 0)
})

test('blackout: never in the exit room while someone escapes', () => {
    const m = started()
    const prey = roleOf(m, 'prey')[0]
    teleport(m, prey, OPEN.x, OPEN.z)
    pl(m, prey).bpm = 65 + 95 * (1)
    m.exit.open = true
    m.exit.room = pl(m, prey).room
    pl(m, prey).escapeStart = T0 + 900
    assert.equal(typed(m.tick(T0 + 1000), 'blackout').length, 0)
})

test('blackout: reaches everyone in the room or within nearM of the prey, nobody else', () => {
    const m = started()
    const [p0, p1] = roleOf(m, 'prey')
    const [h] = roleOf(m, 'hunter')
    teleport(m, p0, 0, 0)
    const room = pl(m, p0).room
    pl(m, p0).bpm = 65 + 95 * (1)
    teleport(m, h, 60, 60)   // far away in another room
    const ev = typed(m.tick(T0 + 1000), 'blackout')
    const to = ev.map((e) => e.to.id)
    assert.ok(to.includes(p0), 'the prey hears its own room go dark')
    assert.ok(!to.includes(h), 'a far hunter is not told')
    void p1; void room
})

test('rules: every feature number is in the shared RULES object', () => {
    assert.equal(RULES.decoy.count, 2)
    assert.equal(RULES.decoy.rangeM, 10)
    assert.equal(RULES.decoy.heardMs, 4000)
    assert.equal(RULES.breath.maxMs, 5000)
    assert.equal(RULES.breath.minMs, 2500)
    assert.equal(RULES.breath.recoveryMs, 8000)
    assert.equal(RULES.breath.gaspRangeM, 12)
    assert.equal(RULES.blackout.fearMin, 0.8)
    assert.equal(RULES.blackout.cooldownMs, 45000)
    assert.equal(RULES.blackout.darkMs, 6000)
})
