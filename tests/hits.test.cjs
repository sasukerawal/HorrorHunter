// What the hunter sees is what counts. A hunter who strafes shoots at a prey that runs across, on several
// connections; every shot is on the drawn body. Run: node --test tests/hits.test.cjs
const { test } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { Match, RULES } = require('../server/match.cjs')
const map = require(path.join(__dirname, '..', 'shared', 'maps', 'lab.json'))
const { roomAt } = require('../shared/validate-map.cjs')

const T0 = 100000
const INTERP = 100          // the page draws other players this far behind (src/net.js)
const PREY_V = 5, HUNTER_V = 3

function rng(seed) { return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 } }

// one shot; returns true when the server counts it
function shot({ up, down, r, old = false, off = 0, claim = true, phasedAgo = null }) {
    const m = new Match({ map, players: ['h', 'p', 'q'], hunterId: 'h', seed: 3 })
    m.start(T0)
    const h = m.players.get('h'), p = m.players.get('p'), q = m.players.get('q')
    const fired = T0 + 2000                       // the moment of the click
    const arrives = fired + up
    const dir = r() < 0.5 ? 1 : -1
    const preyAt = (t) => ({ x: -2, z: -9 + dir * PREY_V * (t - fired) / 1000 })
    const seenAt = fired - down - INTERP          // server time of the picture on the page
    const seen = preyAt(seenAt)
    const set = (o, x, z) => { o.x = x; o.z = z; o.room = roomAt(map, x, z, 0.05) }
    q.x = 500; q.z = 500; q.history = [{ t: T0, x: 500, z: 500 }]
    p.history = []
    for (let t = arrives - 900; t <= arrives; t += 50) p.history.push({ t, ...preyAt(t), lift: 0 })
    set(p, preyAt(arrives).x, preyAt(arrives).z)
    const hz = (t) => -9 + HUNTER_V * (t - fired) / 1000
    set(h, -8, hz(old ? fired - r() * 50 : fired))   // old: the last report, up to 50 ms before the click
    if (phasedAgo !== null) p.phasingUntil = arrives - phasedAgo + RULES.phase.durationMs
    const v = [seen.x + 8, 0.45 - 1.7, seen.z + off - hz(fired)]
    const L = Math.hypot(...v)
    const msg = { dx: v[0] / L, dy: v[1] / L, dz: v[2] / L }
    if (!old) Object.assign(msg, { at: seenAt }, claim ? { target: 'p' } : {})
    return m.fire('h', msg, arrives).some((e) => e.type === 'netHit')
}
const rate = (o) => { const r = rng(7); let n = 0; for (let i = 0; i < 300; i++) if (shot({ ...o, r, off: (r() - 0.5) * 0.7 })) n++; return n / 3 }

test('a shot on the drawn body of a running prey counts, up to 200 ms round trip and more', () => {
    for (const [name, up, down] of [['same house', 5, 5], ['good', 25, 25], ['usual', 50, 50], ['phone network', 100, 100], ['slow', 110, 140]]) {
        const before = rate({ up, down, old: true }), after = rate({ up, down })
        console.log(`${name.padEnd(14)} round trip ${String(up + down).padStart(3)} ms: before ${before.toFixed(0)}% now ${after.toFixed(0)}%`)
        assert.equal(after, 100, name)
    }
})
test('a shot next to the prey still misses, claimed or not', () => {
    const r = rng(3)
    for (const off of [-1.4, 1.4]) for (const claim of [true, false]) for (let i = 0; i < 50; i++) assert.equal(shot({ up: 50, down: 50, r, off, claim }), false)
})
test('phasing: begun after the picture the hunter saw = hit, visible in that picture = no hit', () => {
    const r = rng(5)
    assert.equal(shot({ up: 50, down: 50, r, phasedAgo: 40 }), true)
    assert.equal(shot({ up: 50, down: 50, r, phasedAgo: 260 }), false)
})
