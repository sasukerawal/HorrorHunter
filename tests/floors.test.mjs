// tests/floors.test.mjs: loud and quiet floors (shared/floors.json) and the scare timing (src/scareDirector.js)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createScareDirector, TIMING } from '../src/scareDirector.js'
const require = createRequire(import.meta.url)
const FLOORS = require('../shared/floors.json')
const { Match, RULES } = require('../server/match.cjs')
const MAPS = Object.fromEntries(['hospital', 'lab', 'overgrown'].map((id) => [id, require(`../shared/maps/${id}.json`)]))

test('floors: every listed room exists, every kind has a loudness, each map has loud and quiet rooms', () => {
    for (const [id, map] of Object.entries(MAPS)) {
        const kinds = Object.entries(FLOORS.rooms[id])
        for (const [room, kind] of kinds) {
            assert.ok(map.rooms.some((r) => r.id === room), `${id}/${room}`)
            assert.ok(['quiet', 'loud'].includes(FLOORS.loudness[kind]), kind)
        }
        for (const want of ['quiet', 'loud']) assert.ok(kinds.some(([, k]) => FLOORS.loudness[k] === want), `${id} has no ${want} room`)
    }
})

// a calm prey in the middle of a room, the hunter `off` metres to its left, looking along -z
function scene(room, off, speed) {
    const map = MAPS.hospital, T0 = 100000
    const m = new Match({ map, players: ['a', 'b'], seed: 7 })
    m.start(T0)
    const all = [...m.players.values()], h = all.find((p) => p.role === 'hunter'), p = all.find((q) => q.role === 'prey')
    const r = map.rooms.find((q) => q.id === room)
    Object.assign(p, { x: r.x, z: r.z, room, bpm: RULES.heart.restBpm, lastMoveAt: T0, runSince: speed > RULES.heart.runSpeedMps ? T0 : null })
    Object.assign(h, { x: r.x - off, z: r.z, ry: 0 })
    return { m, h, p, T0 }
}

test('loud floor: a calm prey running there is sensed, within the range only', () => {
    const near = scene('boiler-room', RULES.floor.loudRangeM - 1, 6)
    assert.deepEqual(near.m._pulseBands(near.h, near.T0 + 100), ['right'])
    const far = scene('boiler-room', RULES.floor.loudRangeM + 1, 6)
    assert.deepEqual(far.m._pulseBands(far.h, far.T0 + 100), [])
})

test('loud floor: slow steps, standing, phasing and other floors give nothing away', () => {
    const slow = scene('boiler-room', 5, 3)
    assert.deepEqual(slow.m._pulseBands(slow.h, slow.T0 + 100), [])
    const stopped = scene('boiler-room', 5, 6)
    assert.deepEqual(stopped.m._pulseBands(stopped.h, stopped.T0 + RULES.floor.stepMs + 1), [])
    const phasing = scene('boiler-room', 5, 6)
    phasing.p.phasingUntil = phasing.T0 + 1500
    assert.deepEqual(phasing.m._pulseBands(phasing.h, phasing.T0 + 100), [])
    for (const room of ['chapel', 'pharmacy']) {
        const s = scene(room, 5, 6)
        assert.deepEqual(s.m._pulseBands(s.h, s.T0 + 100), [], room)
    }
})

function run(seconds, state, before = () => {}) {
    const log = []
    let t = 0, seed = 5
    const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
    const d = createScareDirector({ random, onHush: (on) => log.push({ t, hush: on }), onStrike: (s) => log.push({ t, ...s }) })
    for (; t < seconds; t += 0.1) { before(d, t); d.update(0.1, { fear: 0.1, map: 'hospital', ...state?.(t) }) }
    return { hush: log.filter((l) => l.hush === true), strikes: log.filter((l) => l.kind) }
}

test('scares: only after the start and a calm stretch, each after a hush, never the same twice in a row', () => {
    const { hush, strikes } = run(600)
    assert.ok(strikes.length >= 10 && strikes.length <= 25, `${strikes.length} in 10 min`)
    assert.ok(strikes[0].t >= TIMING.startS + TIMING.calmMinS)
    strikes.forEach((s, i) => {
        assert.ok(Math.abs(s.t - hush[i].t - TIMING.hushS) < 0.3, 'hush first')
        assert.ok(Math.cos(s.angle) < -0.7, 'behind the player')
        if (i) { assert.notEqual(s.kind, strikes[i - 1].kind); assert.ok(s.t - strikes[i - 1].t >= TIMING.calmMinS) }
    })
})

test('scares: none when frightened, paused or chased; a hit or jump scare gives a rest', () => {
    assert.equal(run(300, () => ({ fear: 0.8 })).strikes.length, 0)
    assert.equal(run(300, () => ({ paused: true })).strikes.length, 0)
    assert.equal(run(300, null, (d, t) => { if (t === 0) d.chase(true) }).strikes.length, 0)
    let done = false
    const { strikes } = run(400, null, (d, t) => { if (!done && t >= 100) { done = true; d.shock() } })
    assert.ok(!strikes.some((s) => s.t > 100 && s.t < 100 + TIMING.restS + TIMING.calmMinS))
})
