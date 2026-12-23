// tests/phase.test.mjs — the prey's phase on the real maps: the page's player and colliders against the server's match.
// Rule: a wall with a room and free standing space behind it lets the prey through, and it ends free over there; any other
// wall refuses at no cost. Nobody ends inside something or outside the map, and page and server agree.
// Run: node --test tests/phase.test.mjs        (PHASE_RUNS=n: random runs per map, default 400)
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { World, yawTo, MAPS, RULES } from './helpers/page-world.mjs'

const IDS = ['hospital', 'lab', 'overgrown']
const worlds = {}
before(() => { for (const id of IDS) worlds[id] = new World(id) })
const say = (t, o) => t.diagnostic(Object.entries(o).map(([k, v]) => `${k} ${v}`).join(', '))

const rect = (r) => ({ x0: r.x - r.w / 2, x1: r.x + r.w / 2, z0: r.z - r.d / 2, z1: r.z + r.d / 2 })
const roomAt = (map, x, z) => map.rooms.find((r) => { const b = rect(r); return x > b.x0 && x < b.x1 && z > b.z0 && z < b.z1 })?.id ?? null

// every wall of every room, seen from inside it: { room, axis, line, sign, lo, hi }
function wallsOf(map) {
    return map.rooms.flatMap((r) => {
        const b = rect(r)
        return [
            { room: r.id, axis: 'x', line: b.z0, sign: -1, lo: b.x0, hi: b.x1 }, { room: r.id, axis: 'x', line: b.z1, sign: 1, lo: b.x0, hi: b.x1 },
            { room: r.id, axis: 'z', line: b.x0, sign: -1, lo: b.z0, hi: b.z1 }, { room: r.id, axis: 'z', line: b.x1, sign: 1, lo: b.z0, hi: b.z1 },
        ]
    })
}
const place = (w, across, s) => (w.axis === 'x' ? { x: s, z: w.line + across } : { x: w.line + across, z: s })
const towards = (w) => (w.axis === 'x' ? yawTo(0, w.sign) : yawTo(w.sign, 0))
const doorAt = (W, w, s) => W.engine.doors.find((d) => d.axis === w.axis && Math.abs((w.axis === 'x' ? d.position.z : d.position.x) - w.line) < 0.01 && Math.abs((w.axis === 'x' ? d.position.x : d.position.z) - s) < d.width / 2 + 0.36)
const ventAt = (map, w, s) => (map.vents ?? []).some((v) => v.axis === w.axis && Math.abs((w.axis === 'x' ? v.z : v.x) - w.line) < 0.01 && Math.abs((w.axis === 'x' ? v.x : v.z) - s) < v.width / 2 + 0.36)

// what must hold after every phase, whatever happened in it
function assertFree(W, where, jumped = false) {   // jumped: a jump, or a dash at a low frame rate, can lead behind furniture (and out again), also without a phase
    const p = W.player
    p.releaseInputs()
    W.run(500)   // stop, and let the last reports arrive
    assert.equal(p.isPhasing, false

, where + ': the phase is over')
    assert.equal(W.stuck(), false, `${where}: inside something at ${p.position.x.toFixed(2)}, ${p.position.z.toFixed(2)}`)
    assert.notEqual(W.room(), null, where + ': outside the map')
    if (!jumped) assert.ok(W.canLeave(p.position.x, p.position.z, 2.5, p.position.y), `${where}: shut in at ${p.position.x.toFixed(2)}, ${p.position.z.toFixed(2)}`)
    assert.equal(W.match._inWall(W.me.x, W.me.z), false, where + ': the server has it in a wall')
    const off = Math.hypot(W.me.x - p.position.x, W.me.z - p.position.z)
    assert.ok(off < 0.1, `${where}: page and server are ${off.toFixed(2)} m apart`)
}

for (const id of IDS) test(`${id}: every wall, every 0.5 m, from both sides`, (t) => {
    const W = worlds[id], map = MAPS[id]
    const n = { places: 0, 'furniture where one would stand': 0, through: 0, 'through a closed door': 0, 'refused, nothing behind': 0, 'refused, no space': 0, 'open vent': 0 }
    let slowest = 0
    for (const w of wallsOf(map)) for (let s = w.lo + 0.55; s <= w.hi - 0.5; s += 0.5) for (const back of [0.52, 1.1]) {
        n.places++
        const from = place(w, -w.sign * back, s), where = `${id} ${w.room} wall ${w.axis === 'x' ? 'z' : 'x'}=${w.line} at ${s.toFixed(2)}, ${back} m away`
        if (!W.free(from.x, from.z) || !W.canLeave(from.x, from.z)) { n['furniture where one would stand']++; continue }
        W.reset(from.x, from.z, towards(w))
        W.player.keys.w = true
        W.player.tryPhase()
        if (W.denied) {
            assert.ok(['nothing', 'space'].includes(W.denied), where + W.denied)
            assert.equal(W.started, 0, where)
            assert.equal(W.player.stamina, 100, where)
            assert.equal(W.player.phaseCooldown, 0, where)
            // the same straight to the server, as a modified page would: only 'space' may pass there (it does not know the furniture)
            const srv = W.match.phase('p', W.now, { ...from, dx: w.axis === 'z' ? w.sign : 0, dz: w.axis === 'x' ? w.sign : 0 })
            if (W.denied === 'nothing') {
                assert.equal(srv[0].type, 'denied', where)

                assert.equal(W.me.stamina, 100, where)
                assert.equal(W.me.phaseReadyAt, 0, where)
                const b = place(w, w.sign * 0.6, s)
                assert.equal(roomAt(map, b.x, b.z), null, where + ': refused, but there is a room right behind')
                n['refused, nothing behind']++
            } else n['refused, no space']++
            continue
        }
        assert.equal(W.started, 1, where)
        const b = place(w, w.sign * 0.6, s)
        // the crossing may step aside by 0.6 m, so near a side wall the room next to it counts too
        const behind = [0, 0.6, -0.6].map((o) => { const q = place(w, w.sign * 0.6, s + o); return roomAt(map, q.x, q.z) })
        let took = null
        W.run(2500, (ms) => { if (took === null && W.room() !== w.room && !W.player.phaseWalk.gate) { took = ms; W.player.keys.w = false } })
        assert.notEqual(took, null, where + ': still in the room it came from')
        slowest = Math.max(slowest, took)
        assert.ok(behind.includes(W.room()), `${where}: in ${W.room()}`)
        assert.equal(W.corrections(), 0, `${where}: ${JSON.stringify(W.log)}`)
        assertFree(W, where)
        n[ventAt(map, w, s) ? 'open vent' : doorAt(W, w, s) ? 'through a closed door' : 'through']++
    }
    say(t, { ...n, 'slowest ms': Math.round(slowest) })
    assert.ok(n.through > 200 && n['refused, nothing behind'] > 100)
})

for (const id of IDS) test(`${id}: open doors, corners, lockers and a press without walking`, (t) => {
    const W = worlds[id], map = MAPS[id]
    const n = { 'open doors': 0, 'corner presses': 0, 'at lockers': 0, 'press while standing': 0, refused: 0 }
    for (const d of W.engine.doors) for (const side of [1, -1]) for (const off of [0, 0.7, 1.1]) {
        W.setDoor(d, true)
        const w = { axis: d.axis, line: d.axis === 'x' ? d.position.z : d.position.x, sign: side }
        const from = place(w, -side * 0.9, (d.axis === 'x' ? d.position.x : d.position.z) + off)
        if (W.free(from.x, from.z)) {
            W.reset(from.x, from.z, towards(w)); W.player.keys.w = true; W.player.tryPhase(); W.run(2300)
            assert.equal(W.corrections(), 0, `${id} open door ${d.key}`)
            assertFree(W, `${id} open door ${d.key}`); n['open doors']++
        }
        W.setDoor(d, false)
    }
    for (const r of map.rooms) {
        const b = rect(r)
        for (const [x, z] of [[b.x0 + 0.55, b.z0 + 0.55], [b.x1 - 0.55, b.z0 + 0.55], [b.x0 + 0.55, b.z1 - 0.55], [b.x1 - 0.55, b.z1 - 0.55]]) for (let a = 0; a < 16; a++) {
            if (!W.free(x, z) || !W.canLeave(x, z)) continue
            W.reset(x, z, a * Math.PI / 8); W.player.keys.w = true; W.player.tryPhase(); n['corner presses']++
            if (W.denied) { n.refused++; continue }
            W.run(2300)
            assert.equal(W.corrections(), 0, `${id} corner ${x}, ${z}, ${a}`)
            assertFree(W, `${id} corner of ${r.id} ${x}, ${z}, direction ${a}`)
        }
    }
    for (const l of W.engine.lockers) for (let a = 0; a < 16; a++) for (const d of [0.9, 1.2]) {
        const x = l.position.x + Math.cos(a * Math.PI / 8) * d, z = l.position.z + Math.sin(a * Math.PI / 8) * d
        if (roomAt(map, x, z) !== l.roomName || !W.free(x, z) || !W.canLeave(x, z)) continue

        W.reset(x, z, yawTo(l.position.x - x, l.position.z - z)); W.player.keys.w = true; W.player.tryPhase(); n['at lockers']++
        if (W.denied) { n.refused++; continue }
        W.run(2300)
        assert.equal(W.corrections(), 0, `${id} locker ${l.key}, ${a}, ${d}: ${W.why}`)
        assertFree(W, `${id} locker ${l.key} from ${a}`)
    }
    for (const w of wallsOf(map)) {
        const s = (w.lo + w.hi) / 2 + 1.7, from = place(w, -w.sign * 0.9, s)
        if (s > w.hi - 0.6 || !W.free(from.x, from.z) || !W.canLeave(from.x, from.z)) continue
        W.reset(from.x, from.z, towards(w)); W.player.tryPhase()
        if (W.denied || !W.player.phaseWalk.auto) continue
        W.run(2300); n['press while standing']++
        assert.notEqual(W.room(), w.room, `${id} ${w.room} ${w.line}: carried through without a key`)
        assertFree(W, `${id} ${w.room} standing press`)
    }
    say(t, n)
})

test('inside the wall: time runs out, turning round, letting go, walking along, a door that opens or closes', (t) => {
    const n = { 'time out': 0, 'turned round': 0, 'let go': 0, along: 0, 'door moved': 0 }
    for (const id of IDS) {
        const W = worlds[id], map = MAPS[id]
        for (const w of wallsOf(map)) for (let s = w.lo + 1; s < w.hi - 0.9; s += 1.5) {
            const from = place(w, -w.sign * 0.52, s), where = `${id} ${w.room} ${w.line} at ${s}`
            if (!W.free(from.x, from.z) || !W.canLeave(from.x, from.z)) continue
            // walk in until the body is in the wall; depth: how far from the middle of the wall (+ = past it)
            const enter = (depth) => {
                W.reset(from.x, from.z, towards(w)); W.player.keys.w = true
                if (!W.player.tryPhase()) return false
                for (let i = 0; i < 60; i++) {
                    W.frame()
                    const g = W.player.phaseWalk.gate
                    if (g && ((g.axis === 'x' ? W.player.position.z : W.player.position.x) - g.line) * g.sign > depth) return true
                }
                return false
            }
            const done = (kind) => { W.run(2300); assert.equal(W.corrections(), 0, `${where}: ${kind}`); assertFree(W, `${where}: ${kind}`); n[kind]++ }
            for (const depth of [-0.3, 0.1]) if (enter(depth)) {
                W.player.phaseTimer = 0.001; W.me.phasingUntil = W.now; W.me.phaseOutAt = W.now + RULES.phase.finishMs
                const side = depth < 0 ? w.room : null
                W.run(200); assert.equal(W.player.isPhasing, false, where + ': out within 0.2 s')
                W.player.keys.w = false
                if (side) assert.equal(W.room(), side, where + ': before the middle, so back')
                else assert.notEqual(W.room(), w.room, where + ': past the middle, so through')
                done('time out')
            }
            if (enter(-0.2)) { W.player.euler.y += Math.PI; W.run(400); W.player.keys.w = false; assert.equal(W.room(), w.room, where); done('turned round') }
            if (enter(-0.2)) { W.player.keys.w = false; W.run(900); assert.equal(W.player.phaseWalk.gate, null, where); assert.notEqual(W.room(), w.room, where); done('let go') }
            if (enter(-0.1)) { W.player.euler.y += Math.PI / 2; done('along') }
            const door = doorAt(W, w, s)
            if (door) for (const open of [true, false]) {
                if (!open) W.setDoor(door, true)
                if (open ? enter(-0.1) : true) { if (!open) { W.reset(from.x, from.z, towards(w)); W.player.keys.w = true; W.player.tryPhase(); W.run(90) } W.setDoor(door, open); W.run(500); W.player.keys.w = false; W.run(2000); assertFree(W, `${where}: door ${open}`); n['door moved']++ }
                W.setDoor(door, false)
            }
        }
    }
    say(t, n)
})

test('random play with 0 to 200 ms delay: no corrections, always free, server agrees', (t) => {
    let seed = 11
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
    const RUNS = Number(process.env.PHASE_RUNS || 400), n = { runs: 0, phases: 0, refused: 0, 'walls crossed': 0, corrections: 0 }
    const bad = [], jumped = []
    // jumped, counted but not failed: a dash with a jump over 12 m of free floor breaks the server's speed limit, as often
    // without a phase as with one; a wall only stops such a run earlier. Also a jump while in a vent (refused by the server)
    for (const id of IDS) {
        const W = worlds[id], map = MAPS[id]
        for (const d of W.engine.doors) W.setDoor(d, rand() < 0.4)
        for (let i = 0; i < RUNS; i++) {
            let x, z
            do { const r = map.rooms[Math.floor(rand() * map.rooms.length)]; x = r.x + (rand() - 0.5) * (r.w - 1.1); z = r.z + (rand() - 0.5) * (r.d - 1.1) } while (!W.free(x, z) || !W.canLeave(x, z))
            const delay = rand() * 200, jitter = Math.min(delay, rand() * 40), frameMs = [16.7, 16.7, 33, 60][Math.floor(rand() * 4)]
            W.reset(x, z, rand() * 7, { delay, jitter, rand })
            const p = W.player, keys = ['w', 'w', 'w', 'a', 's', 'd']
            let room = W.room(), gate = null
            const pressAt = rand() * 800, dash = rand() < 0.3, jump = rand() < 0.2
            let pressed = false
            p.keys.w = true
            W.run(2600, (ms) => {
                if (rand() < 0.03) { p.releaseInputs(); if (rand() < 0.85) p.keys[keys[Math.floor(rand() * 6)]] = true }
                if (rand() < 0.05) p.euler.y += (rand() - 0.5) * 3
                p.keys.shift = dash
                if (jump && p.position.y < 1.75 && rand() < 0.05) p.jumpBufferTimer = 0.15
                if (!process.env.NO_PHASE && !pressed && ms >= pressAt) { pressed = true; if (p.tryPhase()) n.phases++; else n.refused++ }
                if (gate && !p.phaseWalk.gate && W.room() !== room) n['walls crossed']++
                if (!gate) room = W.room()
                gate = p.phaseWalk.gate
            }, frameMs)
            p.releaseInputs()
            W.run(1200)
            n.runs++; n.corrections += W.corrections()
            const where = `${id} run ${i} (${dash ? "dash " : ""}${jump ? "jump " : ""}${delay.toFixed(0)} ms, frame ${frameMs})`
            if (W.corrections()) { (jump ? jumped : bad).push(`${where}: ${W.why}`); for (const k of new Set(W.why.map((q) => q.replace(/ [\d.]+$/, '')))) n['runs with ' + k] = (n['runs with ' + k] || 0) + 1 }
            assertFree(W, where, jump || dash)
        }
        for (const d of W.engine.doors) W.setDoor(d, false)
    }
    say(t, { ...n, 'runs with corrections': bad.length, 'the same in runs with jumps': jumped.length })
    assert.deepEqual(jumped.filter((q) => /: .*(jump \d|phase end|wall)/.test(q)).slice(0, 5), [], 'a jump in a wall lifts nobody')
    assert.deepEqual(bad.slice(0, 5), [], `${bad.length} runs with corrections`)
})

test('server alone: a modified page gains nothing', () => {
    const W = worlds.hospital, M = W.match, me = W.me
    const move = (x, z, dt = 50) => { W.now += dt; return M.move('p', { x, z, ry: 0, ep: me.epoch }, W.now) }
    const bad = (r) => r.some((e) => e.type === 'correction')
    // outer wall of the ambulance bay (x = -24): refused, and with a phase from the open it still holds
    W.reset(-23.4, -13, yawTo(-1, 0))
    assert.equal(M.phase('p', W.now, { x: -23.4, z: -13, dx: -1, dz: 0 })[0].reason, 'nothing')
    assert.equal(M.phase('p', W.now)[0].reason, 'nothing', 'without a direction: the server uses its own')
    assert.equal(M.phase('p', W.now, { x: 5, z: 2, dx: 0, dz: 1 })[0]?.type, 'phaseStarted', 'a false place is not used, a false direction starts a dodge...')
    assert.ok(bad(move(-24.4, -13)), '...which does not lead outside')
    // two rooms at once: from the bay over the triage into the theatre
    W.reset(-10.6, -9.5, 0); M.phase('p', W.now); me.bank = me.bank10 = 50
    assert.ok(bad(move(1, -9.5)), 'only the room right behind the wall')
    // after the phase the walls are back
    W.reset(-10.6, -9.5, 0); M.phase('p', W.now)
    assert.ok(!bad(move(-9.4, -9.5, 300)), 'through, while it lasts')
    assert.ok(bad(move(-10.6, -9.5, 1700)), 'not back after it')
    // standing in the wall until the end: put out, on the near side
    for (const x of [-10.2, -9.8]) {
        W.reset(-10.6, -9.5, 0); M.phase('p', W.now); move(x, -9.5, 300)
        W.now += 1700
        const out = M.tick(W.now).find((e) => e.type === 'correction')
        assert.ok(out, 'told so')
        assert.equal(M._inWall(me.x, me.z), false)
        assert.equal(Math.sign(me.x + 10), Math.sign(x + 10))
    }
    // the same while the connection is gone: the place it comes back to is free
    W.reset(-10.6, -9.5, 0); M.phase('p', W.now); move(-10.1, -9.5, 300); M.setAway('p', W.now); W.now += 3000; M.tick(W.now)
    const back = M.resume('p', W.now).find((e) => e.type === 'resumed').state.you
    assert.equal(M._inWall(back.x, back.z), false)
    assert.equal(back.phasing, false)
    assert.ok(back.phaseReadyInMs > 0, 'the cooldown goes on')
    // early by the jitter allowance: accepted, but the cooldown does not get shorter for it
    W.reset(-12, -13, 0)
    const t0 = W.now
    assert.equal(M.phase('p', t0)[0].type, 'phaseStarted')
    assert.equal(M.phase('p', t0 + 9700)[0].reason, 'cooldown')
    assert.equal(M.phase('p', t0 + 9800)[0].type, 'phaseStarted')
    assert.equal(me.phaseReadyAt, t0 + 20000)
})

test('a phase the server refuses, and a correction into a wall: the prey ends free', () => {
    const W = worlds.hospital, p = W.player
    for (const delay of [0, 100, 200]) {
        W.reset(-10.6, -9.5, yawTo(1, 0), { delay })
        W.me.phaseReadyAt = W.now + 5000   // the server knows of a cooldown the page does not
        p.keys.w = true
        assert.ok(p.tryPhase())
        W.run(1000); p.keys.w = false; W.run(1500)
        assert.ok(W.log.some((e) => e.type === 'denied'))
        assert.equal(p.stamina, 100)
        assertFree(W, `refused, ${delay} ms`)
        assert.equal(W.room(), 'ambulance-bay')
    }
    for (const x of [-10.3, -10.02, -9.7]) {

   // put inside a wall for whatever reason
        W.reset(-12, -9.5, 0)
        p.position.x = W.me.x = W.me.reqX = x
        W.run(800)
        assertFree(W, 'put at ' + x)
    }
})
