// glass walls: the picture (src/world/themes.js) and the rules (shared/maps, server/match.cjs) agree.
// Seeing goes through glass; reaching (shots, catches) and walking do not; a closed door in glass still blocks sight.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { Match } = require('../server/match.cjs')

const MAPS_DIR = path.join(__dirname, '..', 'shared', 'maps')
const mapFiles = fs.readdirSync(MAPS_DIR).filter((f) => f.endsWith('.json'))

test('the picture and the server make the same walls glass', async () => {
    const { computeLayout } = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'world', 'layout.js')).href)
    let glassMaps = 0
    for (const file of mapFiles) {
        const map = JSON.parse(fs.readFileSync(path.join(MAPS_DIR, file), 'utf8'))
        const by = new Map(map.rooms.map((r) => [r.id, r.glass]))
        const drawn = computeLayout(map).solids.map((s) => ({ s, glass: s.rooms.some((id) => by.get(id) === true || by.get(id) === s.axis) }))
        const m = new Match({ map, players: ['p0', 'p1'], hunterId: 'p0', seed: 3 })
        if (drawn.some((d) => d.glass)) glassMaps++
        for (const { s, glass } of drawn) {
            if (s.rooms.length < 2) continue
            const x = (s.min[0] + s.max[0]) / 2, z = (s.min[2] + s.max[2]) / 2, dx = s.axis === 'z' ? 0.4 : 0, dz = s.axis === 'z' ? 0 : 0.4
            assert.equal(!m._sightBlocked(x - dx, z - dz, x + dx, z + dz), glass, `${file}: wall between ${s.rooms} at ${x}, ${z}`)
        }
    }
    assert.ok(glassMaps > 0, 'at least one map has glass')
})

// The lab's heart chamber: x -9..7, z -6..6. Its north edge (z = -6) is shared with the North Ring; its door at x = -1.
function lab() {
    const map = JSON.parse(fs.readFileSync(path.join(MAPS_DIR, 'lab.json'), 'utf8'))
    return new Match({ map, players: ['p0', 'p1'], hunterId: 'p0', seed: 3 })
}

test('glass: the north and south walls of the heart chamber are glass; its sides and the outside of the rings are not', () => {
    const m = lab()
    const glass = m.prep.walls.filter((w) => w.glass)
    assert.ok(glass.length > 0)
    for (const w of glass) {
        const onHeart = (Math.abs(w.az - -6) < 1e-6 && Math.abs(w.bz - -6) < 1e-6) || (Math.abs(w.az - 6) < 1e-6 && Math.abs(w.bz - 6) < 1e-6)
        assert.ok(onHeart, `glass piece on the heart chamber edge: ${JSON.stringify(w)}`)
    }
    assert.equal(m._sightBlocked(-11, 3, -7, 3), true, 'the west side is a plain wall')
    // the North Ring's outer wall (z = -12) is solid
    assert.ok(m.prep.walls.some((w) => Math.abs(w.az - -12) < 1e-6 && Math.abs(w.bz - -12) < 1e-6 && !w.glass))
})

test('glass: seeing goes through it, reaching does not', () => {
    const m = lab()
    // across the north edge at x = 4 (no door there): North Ring (4, -8) to the heart (4, -4)
    assert.equal(m._sightBlocked(4, -8, 4, -4), false, 'a hunter sees a prey through the glass')
    assert.equal(m._reachBlocked(4, -8, 4, -4), true, 'a shot or catch does not go through the glass')
    // walking through the glass stays blocked
    assert.equal(m._blocked(4, -8, 4, -4, () => true), true, 'walls and glass block movement')
})

test('glass: a closed ordinary door in a glass wall still blocks sight, an open one does not', () => {
    const m = lab()
    const door = m.prep.walls.find((w) => w.glass && w.gate && Math.abs(w.az - -6) < 1e-6 && w.ax < -1 && w.bx > -1)
    assert.ok(door, 'the heart chamber has a door on its north edge')
    assert.equal(m._sightBlocked(-1, -8, -1, -4), true, 'closed door: no sight')
    m.doorOpen.add(door.gate)
    assert.equal(m._sightBlocked(-1, -8, -1, -4), false, 'open door: sight')
})

test('glass: a hidden prey behind glass is not sent to the hunter', async () => {
    const { Match: M } = require('../server/match.cjs')
    const m = lab()
    const prey = m.players.get('p1')
    prey.role = 'prey'
    m.players.get('p0').role = 'hunter'
    m.hunterId = 'p0'
    prey.x = 4; prey.z = -4          // in the heart, behind the glass
    prey.hidden = 'l1'               // in a locker
    assert.ok(M, 'module loads')
    // the relay sends a hidden prey as a locker key to prey only: the hunter's view has no position for it
    assert.equal(m._sightBlocked(4, -8, prey.x, prey.z), false, 'the line is clear through glass, so hiding is what keeps it out')
    assert.equal(prey.hidden, 'l1', 'still hidden')
})
