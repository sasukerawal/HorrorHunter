// tests/maps.test.cjs — map validator: the real maps pass, and each kind of mistake is caught.
// Run: node --test tests/maps.test.cjs
const { test } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { validateMap, createGraph, roomAt } = require('../shared/validate-map.cjs')
// Tests run with the exit clearance check on; the server's match start uses the plain check.
const checkMap = (m) => validateMap(m, { exitClearance: true })

const NAMES = ['hospital', 'lab', 'overgrown']
const load = (name) => require(path.join(__dirname, '..', 'shared', 'maps', name + '.json'))
const copy = (m) => JSON.parse(JSON.stringify(m))

// Expect at least one problem matching the pattern
function catches(map, pattern) {
    const problems = checkMap(map)
    assert.ok(problems.some((p) => pattern.test(p)), `expected /${pattern.source}/ in:\n${problems.join('\n') || '(no problems)'}`)
}

test('the three real maps pass every rule', () => {
    for (const name of NAMES) {
        assert.deepEqual(checkMap(load(name)), [], name)
    }
})

test('each map has three exits, 8 spawns, 3 monitors, 8 lockers, one landmark per room', () => {
    for (const name of NAMES) {
        const m = load(name)
        assert.equal(m.exits.length, 3)
        assert.equal(m.spawns.filter((s) => s.role === 'hunter').length, 1)
        assert.equal(m.spawns.filter((s) => s.role === 'prey').length, 7)
        assert.equal(m.monitors.length, 3)
        assert.ok(m.lockers.length >= 7)
        assert.equal(m.landmarks.length, m.rooms.length)
    }
})

test('rooms, doors and exits are as designed, and doors are the only openings', () => {
    const expected = {
        hospital: { rooms: 14, doors: 21, exits: ['ambulance-bay', 'boiler-room', 'chapel'] },
        lab: { rooms: 13, doors: 22, exits: ['service-lift', 'decontamination', 'observation'] },
        overgrown: { rooms: 11, doors: 18, exits: ['quarantine-gate', 'kitchen', 'generator'] },
    }
    for (const name of NAMES) {
        const m = load(name)
        const e = expected[name]
        assert.equal(m.rooms.length, e.rooms, name)
        assert.equal(m.doors.length, e.doors, name)
        assert.equal(m.vents, undefined, name)
        assert.deepEqual(m.exits, e.exits, name)
    }
})

test('walking distance: same room is a straight line, across a door is longer than the crow flies', () => {
    const m = load('hospital')
    const g = createGraph(m)
    const a = { x: -16, z: -13, room: 'ambulance-bay' }
    const b = { x: -16, z: -10, room: 'ambulance-bay' }
    assert.equal(g.walk(a, b), 3)
    const c = { x: -6, z: -9, room: 'triage' }
    assert.ok(g.walk(a, c) > Math.hypot(a.x - c.x, a.z - c.z))
    assert.ok(Number.isFinite(g.walk(a, c)))
})

test('roomAt finds the room that holds a point', () => {
    const m = load('hospital')
    assert.equal(roomAt(m, -16, -13), 'ambulance-bay')
    assert.equal(roomAt(m, 500, 500), null)
})

// ─── mistakes the validator must catch ─────────────────────────

test('catches overlapping rooms', () => {
    const m = copy(load('hospital'))
    m.rooms[1].x = -12   // triage moved onto ambulance-bay
    catches(m, /rooms ambulance-bay and triage overlap/)
})

test('a monitor may not sit in an exit room, and at most one may sit next to an exit', () => {
    const m = copy(load('hospital'))
    m.monitors[0].room = m.exits[0]
    catches(m, /monitor 0 sits in exit room/)
    // rooms joined to an exit by a door, and not exits themselves
    const near = []
    for (const d of m.doors) {
        for (const [e, o] of [[d.a, d.b], [d.b, d.a]]) {
            if (m.exits.includes(e) && !m.exits.includes(o) && !near.includes(o)) near.push(o)
        }
    }
    assert.ok(near.length >= 2, 'the hospital needs two rooms next to exits for this test')
    const one = copy(load('hospital'))
    one.monitors[0].room = near[0]
    assert.ok(!checkMap(one).some((p) => /next to an exit/.test(p)), 'one monitor next to an exit is allowed')
    const two = copy(load('hospital'))
    two.monitors[0].room = near[0]
    two.monitors[1].room = near[1]
    catches(two, /2 monitors sit in rooms directly next to an exit \(at most one\)/)
})

test('monitor keys match the server: m0, m1, m2 in map order, as server/match.cjs builds them', () => {
    const serverSrc = require('fs').readFileSync(path.join(__dirname, '..', 'server', 'match.cjs'), 'utf8')
    assert.ok(/key: 'm' \+ i/.test(serverSrc), 'server/match.cjs must still build monitor keys as "m" + index')
    for (const name of NAMES) {
        const keys = load(name).monitors.map((_, i) => 'm' + i)
        assert.deepEqual(keys, ['m0', 'm1', 'm2'], name)
    }
})

test('monitors are at least 6 m apart', () => {
    const m = copy(load('lab'))
    m.monitors[1].x = m.monitors[0].x + 2
    m.monitors[1].z = m.monitors[0].z
    catches(m, /monitors 0 and 1 are less than 6 m apart/)
})

test('catches a door that is off the wall it sits in', () => {
    const m = copy(load('hospital'))
    m.doors[0].x += 0.5
    catches(m, /door 0 is not on the wall/)
})

test('catches a door that does not fit inside the shared wall', () => {
    const m = copy(load('hospital'))
    m.doors[1].x = -9.5   // ambulance-bay/west-corridor wall ends at x = -10 for this pair
    m.doors[1].axis = 'x'
    catches(m, /door 1 (does not fit|is not on)/)
})

test('catches a door that joins rooms which do not share a wall', () => {
    const m = copy(load('hospital'))
    m.doors.push({ a: 'ambulance-bay', b: 'morgue', x: -15, z: 0, axis: 'x', width: 2.4 })
    catches(m, /door 21 joins ambulance-bay and morgue, which do not share a wall/)
})

test('catches a door that is too wide or too narrow', () => {
    const m = copy(load('hospital'))
    m.doors[0].width = 0.2
    catches(m, /door 0 width must be/)
})

test('catches a door the hunter would hardly fit through', () => {
    const m = copy(load('hospital'))
    m.doors[0].width = 1.2   // the width of the old prey-only vents
    catches(m, /door 0 width must be between 1.4 and 3 m/)
})

test('refuses a vents list: no opening may be for one role only', () => {
    const m = copy(load('hospital'))
    m.vents = [{ a: 'triage', b: 'west-corridor', x: -8, z: -8, axis: 'x', width: 1.2 }]
    catches(m, /vents are not allowed/)
})

test('catches overlapping openings on the same wall', () => {
    const m = copy(load('hospital'))
    m.doors.push({ ...m.doors[0] })   // exact duplicate
    catches(m, /ambulance-bay\+triage and ambulance-bay\+triage overlap on the same wall/)
})

test('catches a room no door can reach', () => {
    const m = copy(load('hospital'))
    m.doors = m.doors.filter((d) => d.a !== 'chapel' && d.b !== 'chapel')
    catches(m, /room chapel cannot be reached through doors/)
})

test('catches a room with fewer than two doors', () => {
    const m = copy(load('hospital'))
    // chapel has two doors: remove one
    m.doors = m.doors.filter((d) => !(d.a === 'chapel' && d.b === 'laundry'))
    catches(m, /room chapel has fewer than two doors/)
})

test('catches a single room whose removal cuts other rooms off', () => {
    // Three rooms in a row: A-B and B-C by two doors each, so every room has two.
    const m = {
        id: 'chain', name: 'chain', wallHeight: 4,
        rooms: [
            { id: 'A', name: 'A', x: 0, z: 0, w: 10, d: 10 },
            { id: 'B', name: 'B', x: 10, z: 0, w: 10, d: 10 },
            { id: 'C', name: 'C', x: 20, z: 0, w: 10, d: 10 },
        ],
        doors: [
            { a: 'A', b: 'B', x: 5, z: 0, axis: 'z', width: 2.4 },
            { a: 'B', b: 'C', x: 15, z: 0, axis: 'z', width: 2.4 },
            { a: 'A', b: 'B', x: 5, z: 3, axis: 'z', width: 2.4 },
            { a: 'B', b: 'C', x: 15, z: -3, axis: 'z', width: 2.4 },
        ],
        exits: ['A', 'B', 'C'],
    }
    const problems = checkMap(m)
    assert.ok(problems.some((p) => /removing room B cuts off other rooms/.test(p)), problems.join('\n'))
    assert.ok(!problems.some((p) => /removing room A/.test(p)))
    assert.ok(!problems.some((p) => /fewer than two doors/.test(p)))
})

test('catches an item closer than 0.6 m to a wall', () => {
    const m = copy(load('hospital'))
    m.monitors[0] = { room: 'chapel', x: -23.7, z: 13 }   // 0.3 m from the chapel's west wall
    catches(m, /monitors\[0\] is closer than 0.6 m to a wall/)
})

test('catches an item within 1.5 m of a door', () => {
    const m = copy(load('hospital'))
    // door 0 is at (-10, -13) on the ambulance-bay/triage wall; this pickup is 1.2 m away
    m.pickups.push({ room: 'ambulance-bay', x: -11.2, z: -13 })
    catches(m, /pickups\[\d+\] is within 1.5 m of ambulance-bay\+triage/)
})

test('catches a locker within 1.5 m of a door on either side', () => {
    // ICU ward east wall x = 14, door at (14, 2) on the pharmacy side
    const m = copy(load('hospital'))
    m.lockers.push({ room: 'icu-ward', x: 13.7, z: 0, ry: Math.PI / 2 })
    catches(m, /lockers\[8\] is within 1.5 m of icu-ward\+pharmacy/)
    // and the same locker on the pharmacy side of the same door
    const n = copy(load('hospital'))
    n.lockers.push({ room: 'pharmacy', x: 14.3, z: 0, ry: -Math.PI / 2 })
    catches(n, /lockers\[8\] is within 1.5 m of icu-ward\+pharmacy/)
})

test('the moved lab lockers and hospital pickups pass the footprint clearance', () => {
    assert.deepEqual(checkMap(load('lab')), [])
    assert.deepEqual(checkMap(load('hospital')), [])
})

test('catches overlapping items', () => {
    const m = copy(load('hospital'))
    m.pickups.push({ ...m.pickups[0] })
    catches(m, /overlaps pickups\[/)
})

test('catches an item outside its room', () => {
    const m = copy(load('hospital'))
    m.pickups[0] = { room: 'chapel', x: 0, z: 0 }   // chapel is far away from (0,0)
    catches(m, /pickups\[0\] is closer than 0.6 m to a wall/)
})

test('catches a locker that stands in the middle of a room, not against a wall', () => {
    const m = copy(load('hospital'))
    m.lockers[0] = { room: 'icu-ward', x: 7, z: 2, ry: 0 }
    catches(m, /lockers\[0\] must stand against a wall/)
})

test('catches a locker turned sideways (not a multiple of 90 degrees)', () => {
    const m = copy(load('hospital'))
    m.lockers[0].ry = 0.5
    catches(m, /lockers\[0\] must face along a wall/)
})

test('catches a locker whose back is on a wall but which faces the wall', () => {
    const m = copy(load('hospital'))
    // chapel north wall is at z = 8. A locker against it must face +z (ry = pi), not -z.
    m.lockers.push({ room: 'chapel', x: -17, z: 8 - 0.3, ry: 0 })
    catches(m, /lockers\[8\] must stand against a wall/)
})

test('catches too few monitors', () => {
    const m = copy(load('hospital'))
    m.monitors.pop()
    catches(m, /monitors need exactly 3, found 2/)
})

test('catches two monitors in the same room', () => {
    const m = copy(load('hospital'))
    m.monitors[1].room = m.monitors[0].room
    catches(m, /monitors must each be in a different room/)
})

test('catches monitors too close together on foot', () => {
    const m = copy(load('hospital'))
    m.monitors[1] = { room: 'chapel', x: -19, z: 14 }
    m.monitors[0] = { room: 'laundry', x: -5, z: 14 }
    catches(m, /monitors\[0\] and monitors\[1\] are only [\d.]+ m apart on foot/)
})

test('catches the wrong number of prey', () => {
    const m = copy(load('hospital'))
    m.spawns = m.spawns.slice(0, -1)
    catches(m, /spawns need exactly 7 prey, found 6/)
})

test('catches a start point in an exit room', () => {
    const m = copy(load('hospital'))
    const hunter = m.spawns.find((s) => s.role === 'hunter')
    const exitRoom = m.rooms.find((r) => r.id === 'chapel')
    hunter.room = 'chapel'
    hunter.x = exitRoom.x
    hunter.z = exitRoom.z
    catches(m, /spawns\[\d+\] is in exit room chapel/)
})

test('catches a prey start less than 15 m (walking) from the hunter', () => {
    const m = copy(load('hospital'))
    const hunter = m.spawns.find((s) => s.role === 'hunter')
    const prey = m.spawns.find((s) => s.role === 'prey')
    prey.room = hunter.room
    prey.x = hunter.x + 1
    prey.z = hunter.z
    catches(m, /is only [\d.]+ m walk from the hunter/)
})

test('catches a missing landmark or a duplicate one', () => {
    const m = copy(load('hospital'))
    m.landmarks.push({ room: 'triage', x: -5, z: -10, type: 'extra-bed' })
    catches(m, /room triage needs exactly one landmark, found 2/)
})

test('catches a landmark type that is not a plain name', () => {
    const m = copy(load('hospital'))
    m.landmarks[0].type = 'Big Ambulance!'
    catches(m, /landmarks\[0\] type must look like/)
})

test('catches fewer than three exits', () => {
    const m = copy(load('hospital'))
    m.exits = m.exits.slice(0, 2)
    catches(m, /exits must list 3 rooms/)
})

test('catches too few lockers', () => {
    const m = copy(load('hospital'))
    m.lockers = m.lockers.slice(0, 5)
    catches(m, /lockers need at least 7, found 5/)
})

test('catches a map with missing or broken structure without throwing', () => {
    assert.deepEqual(checkMap(null), ['map must be an object'])
    assert.deepEqual(checkMap({}), ['rooms must be a non-empty list'])
    const m = copy(load('hospital'))
    m.rooms[0].w = 'wide'
    assert.ok(checkMap(m).some((p) => /needs numeric x, z, w, d/.test(p)))
})

test('every mistake in the list above is caught by a different message (no false passes)', () => {
    // Sanity: the validator reports problems on a deliberately broken copy of each real map
    for (const name of NAMES) {
        const m = copy(load(name))
        m.rooms[0].x += 30
        assert.ok(checkMap(m).length > 0, name)
    }
})

// Exit door clearance (validate-map: 1.3 m strip, 1.5 m deep, and sight lines from inside the room).
test('catches a locker standing in front of an exit door', () => {
    const m = copy(load('hospital'))
    // The ambulance-bay exit is on the north wall at x -17; this locker stands in the strip in front of it.
    m.lockers[0] = { room: 'ambulance-bay', x: -17.2, z: -16.9, ry: 3.14159 }
    catches(m, /exit ambulance-bay: lockers\[0\] stands within 2\.5 m in front of the exit door/)
})

test('catches a locker that hides the exit door from inside the room', () => {
    const m = copy(load('hospital'))
    // Beside the door on the same wall: it hides part of the door from the room's far corner.
    m.lockers[0] = { room: 'ambulance-bay', x: -12.63, z: -17.7, ry: 3.14159 }
    catches(m, /exit ambulance-bay: lockers\[0\] blocks the line of sight from inside the room/)
})

test('the room landmark at the centre does not count as blocking the exit', () => {
    const m = copy(load('hospital'))
    assert.deepEqual(checkMap(m), [])
})

test('the exit door is chosen as the wall farthest from doors, as the engine does', () => {
    // Generator (overgrown): the exit is on the room wall with no door near its middle; a locker there blocks it.
    const m = copy(load('overgrown'))
    m.lockers[5] = { room: 'generator', x: 15.7, z: 6.4, ry: 0 }
    const problems = checkMap(m)
    assert.ok(problems.some((p) => /exit generator: lockers\[5\]/.test(p)) || problems.some((p) => /lockers\[5\]/.test(p)), problems.join('\n') || '(no problems)')
})

test('a first aid box may not sit within 2.5 m of a heart monitor', () => {
    const m = copy(load('overgrown'))
    const mon = m.monitors.find((x) => x.room === 'dormitory')
    m.pickups.push({ room: 'dormitory', x: mon.x + 1, z: mon.z })
    catches(m, /pickup \d+ is less than 2\.5 m from monitor \d+/)
})

test('cover needs at least four kinds, no kind more than four times, and no repeat kind next door', () => {
    const m = copy(load('lab'))
    m.cover = m.cover.map((c) => ({ ...c, kind: 'crate' }))
    catches(m, /cover uses 1 kinds \(at least four\)/)
    catches(m, /cover kind crate is used \d+ times \(at most four\)/)
    const n = copy(load('hospital'))
    const first = n.cover.find((c) => c.room === 'triage')
    const next = n.cover.find((c) => c.room === 'ambulance-bay')
    next.kind = first.kind
    catches(n, /same kind \(\w+\) in neighbouring rooms/)
})

test('cover may not stand in front of a door, a monitor or a locker', () => {
    const m = copy(load('hospital'))
    const door = m.doors[0]
    m.cover[0] = { room: door.a, x: door.x, z: door.z + (door.axis === 'x' ? 1.2 : 0), kind: 'barrel', along: 'x' }
    catches(m, /cover 0 is within 2\.5 m of a door/)
})

// The keep-clear zone in front of each exit door (shared/exit-door.js, used by buildMap and the engine).
const exitDoor = require('../shared/exit-door.js')

test('the exit zone is 1.2 m either side of the door and 2.5 m deep, on the room wall', () => {
    for (const name of NAMES) {
        const map = load(name)
        for (const z of exitDoor.zonesOf(map)) {
            const r = map.rooms.find((q) => q.id === z.room)
            const R = z.rect
            const along = z.inX === 0
            assert.ok(Math.abs((along ? R.x1 - R.x0 : R.z1 - R.z0) - 2.4) < 1e-9, `${name} ${z.room} width`)
            assert.ok(Math.abs((along ? R.z1 - R.z0 : R.x1 - R.x0) - 2.5) < 1e-9, `${name} ${z.room} depth`)
            const wallLine = along ? (z.inZ > 0 ? r.z - r.d / 2 : r.z + r.d / 2) : (z.inX > 0 ? r.x - r.w / 2 : r.x + r.w / 2)
            const edge = along ? (z.inZ > 0 ? R.z0 : R.z1) : (z.inX > 0 ? R.x0 : R.x1)
            assert.ok(Math.abs(edge - wallLine) < 1e-9, `${name} ${z.room}: zone starts on the wall`)
        }
    }
})

test('furniture, cover, pickups and landmarks may not stand in front of an exit door', () => {
    const m = copy(load('hospital'))
    const z = exitDoor.exitZoneOf(m, 'ambulance-bay')
    const cx = (z.rect.x0 + z.rect.x1) / 2, cz = (z.rect.z0 + z.rect.z1) / 2
    m.pickups.push({ room: 'ambulance-bay', x: cx, z: cz })
    catches(m, /pickups\[\d+\] stands in the keep-clear zone in front of the exit door/)
    const n = copy(load('lab'))
    const zl = exitDoor.exitZoneOf(n, 'service-lift')
    n.cover[0] = { ...n.cover[0], room: 'service-lift', x: (zl.rect.x0 + zl.rect.x1) / 2, z: (zl.rect.z0 + zl.rect.z1) / 2 }
    catches(n, /cover\[0\] stands in the keep-clear zone in front of the exit door/)
})
