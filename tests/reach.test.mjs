// tests/reach.test.mjs: the hunter can go everywhere the prey can. All three maps are built with the real buildMap at both
// qualities, and a flood fill walks a 0.2 m grid with the game's own body and collision code (Player._moveAndCollide in
// src/player.js), once as hunter and once as prey.
// Run: node --test tests/reach.test.mjs       REACH_LOG=1 prints the counts and every pocket nobody can walk into
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import * as THREE from 'three'

const CELL = 0.2
const EYE = 1.7
const LOW = 2.2                // nothing solid may hang lower than this over a place a body can pass
const POCKET_MAX = 1.0         // m2: a closed-in gap larger than this is a hiding place a phasing prey could use
const PULL_REACH = 1.6         // m from the locker to the player for E (findNearestLocker in src/engine.js)
const LOG = process.env.REACH_LOG === '1'
const NAMES = ['hospital', 'lab', 'overgrown']
const load = (n) => JSON.parse(fs.readFileSync(new URL(`../shared/maps/${n}.json`, import.meta.url), 'utf8'))
const { LOCKER_DEPTH } = createRequire(import.meta.url)('../shared/validate-map.cjs')

// buildMap paints its textures on a canvas; the colliders do not depend on them
globalThis.ImageData ??= class { constructor(data, w, h) { this.data = data; this.width = w; this.height = h } }
globalThis.document ??= { createElement: () => ({ getContext: () => ({ createImageData: (w, h) => new ImageData(new Uint8ClampedArray(w * h * 4), w, h), putImageData() {} }) }) }
const { buildMap } = await import('../src/world/buildMap.js')
const { Player } = await import('../src/player.js')
const { moveAndCollide } = await import('../src/world/collide.js')

// The body as the constructor sets it; the DOM parts (input, peer mesh) are left out
Player.prototype._setupInput = () => {}
Player.prototype._createPeerMesh = () => {}
Player.prototype._unstick = () => {}   // the flood fill never starts inside a collider

function world(name, quality) {
    const json = load(name)
    const map = buildMap(new THREE.Scene(), json, { quality })
    const roomAt = (x, z) => json.rooms.find((r) => Math.abs(x - r.x) <= r.w / 2 && Math.abs(z - r.z) <= r.d / 2)
    const doorOf = new Map(map.doors.map((d) => [d.collider, d]))
    // the colliders of a room and of the rooms next to it, as engine.getCollisionEntriesNear gives them with every door open
    const near = new Map(json.rooms.map((r) => {
        const rooms = new Set([r.id, ...map.doors.filter((d) => d.rooms.includes(r.id)).flatMap((d) => d.rooms)])
        return [r.id, map.collisionMeshes.filter((e) => !doorOf.has(e) && e.rooms.some((id) => rooms.has(id)))]
    }))
    const w = { json, map, roomAt, shut: null }
    w.engine = { getCollisionEntriesNear: (p) => { const l = near.get(roomAt(p.x, p.z)?.id) ?? map.collisionMeshes; return w.shut ? [...l, w.shut.collider] : l } }
    w.body = (role) => {
        const p = new Player(new THREE.PerspectiveCamera(), w.engine)
        const log = console.log
        console.log = () => {}
        p.setRole(role)
        console.log = log
        const delta = new THREE.Vector3()
        // walks from a to b in steps of at most 0.1 m (a frame at full speed); true when the body arrives exactly there
        p.walk = (ax, az, bx, bz) => {
            p.position.set(ax, EYE, az)
            const n = Math.ceil(Math.hypot(bx - ax, bz - az) / 0.1 - 1e-9)
            for (let i = 0; i < n; i++) p._moveAndCollide(delta.set((bx - ax) / n, 0, (bz - az) / n))
            return Math.hypot(p.position.x - bx, p.position.z - bz) < 1e-6
        }
        return p
    }
    return w
}

// Cells the body can walk to from its start: a Set of "i,j"
const cellOf = (x, z) => [Math.round(x / CELL), Math.round(z / CELL)]
function flood(w, body, start) {
    assert.ok(!body._isInsideAnyCollider(body.position.set(start.x, EYE, start.z)), `the start at ${start.x}, ${start.z} is free`)
    const i = Math.floor(start.x / CELL), j = Math.floor(start.z / CELL)
    const [i0, j0] = [[i, j], [i + 1, j], [i, j + 1], [i + 1, j + 1]].find(([a, b]) => body.walk(start.x, start.z, a * CELL, b * CELL))
    const seen = new Set([i0 + ',' + j0]), queue = [[i0, j0]]
    while (queue.length) {
        const [i, j] = queue.pop()
        for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const k = (i + di) + ',' + (j + dj)
            if (seen.has(k) || !w.roomAt((i + di) * CELL, (j + dj) * CELL)) continue
            if (body.walk(i * CELL, j * CELL, (i + di) * CELL, (j + dj) * CELL)) { seen.add(k); queue.push([i + di, j + dj]) }
        }
    }
    return seen
}

for (const name of NAMES) for (const quality of ['high', 'low']) {
    test(`${name} (${quality}): the hunter passes every door both ways and reaches every place the prey can walk to`, () => {
        const w = world(name, quality), { json, map } = w
        const hunter = w.body('hunter'), prey = w.body('prey')
        const hs = json.spawns.find((s) => s.role === 'hunter')
        const H = flood(w, hunter, hs)

        // the prey's places, from every prey start
        const P = new Set()
        for (const s of json.spawns.filter((q) => q.role === 'prey')) for (const k of flood(w, prey, s)) P.add(k)
        const onlyPrey = [...P].filter((k) => !H.has(k))
        assert.deepEqual(onlyPrey.map((k) => k.split(',').map((v) => +(v * CELL).toFixed(1))), [], 'places only the prey can walk to')
        assert.deepEqual([...H].filter((k) => !P.has(k)), [], 'places only the hunter can walk to')

        // every door, both ways, in the middle and near both edges of the opening; closed it stops the body
        assert.equal(map.doors.length, json.doors.length)
        let passes = 0
        for (const d of map.doors) for (const [role, body] of [['hunter', hunter], ['prey', prey]]) for (const side of [-1, 1]) {
            const at = (across, along) => (d.axis === 'x' ? [d.position.x + along, d.position.z + across] : [d.position.x + across, d.position.z + along])
            const reach = d.width / 2 - 0.35 - 0.05
            for (const along of [0, -reach, reach]) {
                assert.ok(body.walk(...at(side * 1, along), ...at(-side * 1, along)), `${role} through ${d.key}, ${along.toFixed(2)} m off the middle`)
                passes++
            }
            w.shut = d
            assert.ok(!body.walk(...at(side * 1, 0), ...at(-side * 1, 0)), `${d.key} closed stops the ${role}`)
            w.shut = null
            const [ci, cj] = cellOf(...at(side * 1, 0))
            assert.ok(H.has(ci + ',' + cj), `the hunter gets to ${d.key}`)
        }

        // gaps that are free to stand in but closed off: a prey could only get there by phasing
        const pockets = groups([...places(w, hunter)].filter((k) => !H.has(k)))
        const big = pockets.filter((g) => g.length * CELL * CELL > POCKET_MAX)
        const where = (g) => { const [i, j] = g[0].split(',').map(Number); return `${w.roomAt(i * CELL, j * CELL).id} (${(i * CELL).toFixed(1)}, ${(j * CELL).toFixed(1)}) ${(g.length * CELL * CELL).toFixed(2)} m2` }
        if (LOG) console.log(`${name} ${quality}: ${map.doors.length} doors, ${passes} passes; hunter ${H.size} cells, prey ${P.size}, only prey ${onlyPrey.length}; closed-off gaps: ${pockets.map(where).join('; ') || 'none'}; ${JSON.stringify(map.stats)}`)
        assert.deepEqual(big.map(where), [], 'closed-off gaps larger than ' + POCKET_MAX + ' m2')

        // lockers: the hunter stands in front, near enough to pull, and the place where the prey lands is free
        const close = (x, z, r, ok = () => true) => [...H].some((k) => { const [i, j] = k.split(',').map((v) => v * CELL); return Math.hypot(i - x, j - z) <= r && ok(i, j) })
        for (const l of map.lockers) {
            const fx = -Math.sin(l.lockedYaw), fz = -Math.cos(l.lockedYaw), { x, z } = l.position
            assert.ok(close(x, z, PULL_REACH, (i, j) => (i - x) * fx + (j - z) * fz > LOCKER_DEPTH / 2 + 0.3 && Math.abs((i - x) * fz - (j - z) * fx) < 0.3), `the hunter reaches the front of locker ${l.key}`)
            const lx = x + fx * 0.8, lz = z + fz * 0.8
            assert.ok(!prey._isInsideAnyCollider(prey.position.set(lx, EYE, lz)), `the landing place of locker ${l.key} is free`)
        }
        for (const [what, list, r] of [['monitor', json.monitors, 1.5], ['first aid box', json.pickups, 0.8], ['start', json.spawns, 0.3]]) {
            for (const o of list) assert.ok(close(o.x, o.z, r), `the hunter reaches ${what} in ${o.room} (${o.x}, ${o.z})`)
        }
        for (const id of json.exits) { const r = json.rooms.find((q) => q.id === id); assert.ok(close(r.x, r.z, 2), 'the hunter reaches exit room ' + id) }

        // no solid part hangs in head height: only lintels and ceilings are off the floor
        const hanging = map.collisionMeshes.filter((e) => e.box.min.y > 0.3 && e.box.min.y < LOW)
        assert.deepEqual(hanging.map((e) => [e.rooms.join('+'), e.box.min.toArray(), e.box.max.toArray()]), [], 'solid parts that hang below ' + LOW + ' m')
        map.dispose()
    })
}

// Every grid cell in a room where the body can stand
function* places(w, body) {
    for (const r of w.json.rooms) {
        for (let i = Math.ceil((r.x - r.w / 2) / CELL); i * CELL <= r.x + r.w / 2; i++) for (let j = Math.ceil((r.z - r.d / 2) / CELL); j * CELL <= r.z + r.d / 2; j++) {
            if (!body._isInsideAnyCollider(body.position.set(i * CELL, EYE, j * CELL))) yield i + ',' + j
        }
    }
}
// Cells that touch, as lists
function groups(keys) {
    const left = new Set(keys), out = []
    for (const k of left) {
        const g = [], q = [k]; left.delete(k)
        while (q.length) { const c = q.pop(); g.push(c); const [i, j] = c.split(',').map(Number); for (const n of [`${i + 1},${j}`, `${i - 1},${j}`, `${i},${j + 1}`, `${i},${j - 1}`]) if (left.delete(n)) q.push(n) }
        out.push(g)
    }
    return out
}

test('src/world/collide.js moves a body exactly as src/player.js does, for both roles', () => {
    const w = world('hospital', 'low'), hunter = w.body('hunter'), prey = w.body('prey')
    const env = { entries: w.engine.getCollisionEntriesNear }
    let s = 7, blocked = 0
    const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647
    for (let n = 0; n < 4000; n++) {
        const r = w.json.rooms[Math.floor(rnd() * w.json.rooms.length)]
        const from = { x: r.x + (rnd() - 0.5) * r.w, y: EYE, z: r.z + (rnd() - 0.5) * r.d }, delta = { x: (rnd() - 0.5) * 0.4, y: 0, z: (rnd() - 0.5) * 0.4 }
        const want = moveAndCollide(from, delta, env)
        if (want.blocked) blocked++
        for (const b of [hunter, prey]) {
            b.position.set(from.x, from.y, from.z)
            b._moveAndCollide(new THREE.Vector3(delta.x, 0, delta.z))
            assert.ok(Math.hypot(b.position.x - want.pos.x, b.position.z - want.pos.z) < 1e-9, `at ${from.x}, ${from.z}`)
        }
    }
    assert.ok(blocked > 100, 'the sample hits walls')
    w.map.dispose()
})
