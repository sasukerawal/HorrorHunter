// shared/validate-map.cjs — checks a map file against shared/README.md and docs/MAPS.md.
// validateMap(map) returns a list of problems; an empty list means the map passes.
// Also exports geometry helpers for server/match.cjs (pure, no randomness, no timers):
//   openingsOf(map)  -> doors and vents with their wall line, span and key ('d0', 'v1', ...)
//   roomAt(map, x, z, tol?) -> id of the room holding a point, or null
//   createGraph(map) -> { walk(p, q) }: walking distance through doors only
'use strict'

const EPS = 0.01
const WALL_MARGIN = 0.6          // items keep this far from walls (lockers may touch one)
const DOOR_CLEARANCE = 1.5       // items keep this far from door and vent openings
const VENT_WIDTH = 1.2
const DOOR_WIDTH_RANGE = [0.9, 3]
const LOCKER_ALONG = 1.0         // locker width along the wall
const LOCKER_DEPTH = 0.6         // locker depth out from the wall
const LOCKER_WALL_TOL = 0.05     // back of a locker must sit this close to its wall
const LOCKER_ANGLE_TOL = 0.01    // radians
const EXIT_COUNT = 3
// The exit zone (wall choice, 1.2 m either side, 2.5 m deep) is shared with buildMap and the engine.
const { exitZoneOf, zonesOf, inZone, EXIT_CLEAR_SIDE, EXIT_CLEAR_DEPTH } = require('./exit-door.js')
const EXIT_STRIP_HALF = EXIT_CLEAR_SIDE
const PREY_SPAWN_COUNT = 7
const SPAWN_MIN_WALK = 15        // prey start at least this far (walking) from the hunter
const SPAWN_EXIT_WALK = 8        // no start point this close (walking) to an exit room centre
const MONITOR_COUNT = 3
const MONITOR_MIN_WALK = 15      // heart monitors far apart
const LOCKER_MIN = 7             // one per prey
const PICKUP_MIN = 4
const FOOTPRINT = { spawns: 0.35, monitors: 0.35, pickups: 0.25, landmarks: 0.5 }  // half-size squares
const LANDMARK_TYPE = /^[a-z][a-z-]{2,31}$/
const LIST_KINDS = ['spawns', 'lockers', 'monitors', 'pickups', 'landmarks']

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const isNum = (v) => typeof v === 'number' && Number.isFinite(v)
const near = (a, b) => Math.abs(a - b) <= EPS

function rectOf(r) {
    return { x0: r.x - r.w / 2, x1: r.x + r.w / 2, z0: r.z - r.d / 2, z1: r.z + r.d / 2 }
}

// Distance from point (px, pz) to segment a-b
function segDist(px, pz, ax, az, bx, bz) {
    const dx = bx - ax
    const dz = bz - az
    const len2 = dx * dx + dz * dz
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / len2)) : 0
    return Math.hypot(px - (ax + t * dx), pz - (az + t * dz))
}

// Distance from a footprint rectangle to segment a-b (sampled every 2 cm)
function rectSegDist(rect, ax, az, bx, bz) {
    const len = Math.hypot(bx - ax, bz - az)
    const steps = Math.max(1, Math.ceil(len / 0.02))
    let best = Infinity
    for (let i = 0; i <= steps; i++) {
        const t = i / steps
        const px = ax + (bx - ax) * t
        const pz = az + (bz - az) * t
        const dx = Math.max(rect.x0 - px, 0, px - rect.x1)
        const dz = Math.max(rect.z0 - pz, 0, pz - rect.z1)
        best = Math.min(best, Math.hypot(dx, dz))
    }
    return best
}

// Doors and vents. axis 'x' means the wall runs along x (constant z); 'z' the reverse.
// line = the wall's constant coordinate, lo/hi = the opening's span along the wall.
function openingsOf(map) {
    const out = []
    const add = (list, kind) => {
        if (!Array.isArray(list)) return
        list.forEach((o, index) => {
            if (!isObj(o) || !isNum(o.x) || !isNum(o.z) || !isNum(o.width)) return
            const line = o.axis === 'x' ? o.z : o.x
            const along = o.axis === 'x' ? o.x : o.z
            out.push({
                key: [o.a, o.b].sort().join('+'),   // e.g. 'ambulance-bay+triage': the same key the client uses
                kind, index, a: o.a, b: o.b, axis: o.axis, x: o.x, z: o.z, width: o.width,
                line, lo: along - o.width / 2, hi: along + o.width / 2,
            })
        })
    }
    add(map.doors, 'door')
    add(map.vents, 'vent')
    return out
}

// End points of an opening, as [ax, az, bx, bz]
function endsOf(o) {
    return o.axis === 'x' ? [o.lo, o.line, o.hi, o.line] : [o.line, o.lo, o.line, o.hi]
}

function roomAt(map, x, z, tol = 0) {
    for (const r of map.rooms) {
        const b = rectOf(r)
        if (x >= b.x0 - tol && x <= b.x1 + tol && z >= b.z0 - tol && z <= b.z1 + tol) return r.id
    }
    return null
}

// Walking distance through doors (vents are prey-only, so they are not counted).
// Rooms are convex, so straight legs inside a room are exact; the route bends only at door centres.
// walk(p, q) takes { x, z, room } objects and returns Infinity when no route exists.
function createGraph(map) {
    const doors = openingsOf(map).filter((o) => o.kind === 'door')
    const n = doors.length
    const share = (i, j) => [doors[i].a, doors[i].b].some((r) => r === doors[j].a || r === doors[j].b)
    const D = doors.map((_, i) => doors.map((__, j) => {
        if (i === j) return 0
        return share(i, j) ? Math.hypot(doors[i].x - doors[j].x, doors[i].z - doors[j].z) : Infinity
    }))
    for (let k = 0; k < n; k++) {
        for (let i = 0; i < n; i++) {
            for (let j = 0; j < n; j++) {
                if (D[i][k] + D[k][j] < D[i][j]) D[i][j] = D[i][k] + D[k][j]
            }
        }
    }
    const touches = (room) => doors.map((d, i) => (d.a === room || d.b === room ? i : -1)).filter((i) => i >= 0)

    function walk(p, q) {
        if (!p || !q || !p.room || !q.room) return Infinity
        let best = p.room === q.room ? Math.hypot(p.x - q.x, p.z - q.z) : Infinity
        const fromDoors = touches(p.room)
        const toDoors = touches(q.room)
        for (const i of fromDoors) {
            const si = Math.hypot(p.x - doors[i].x, p.z - doors[i].z)
            for (const j of toDoors) {
                const tj = Math.hypot(doors[j].x - q.x, doors[j].z - q.z)
                const total = si + D[i][j] + tj
                if (total < best) best = total
            }
        }
        return best
    }
    return { walk }
}

// Which wall two rooms share, as the constant coordinate. lineAxis 'z' = walls at constant z.
function sharedWall(ra, rb, lineAxis) {
    const [a0, a1, b0, b1] = lineAxis === 'z' ? [ra.z0, ra.z1, rb.z0, rb.z1] : [ra.x0, ra.x1, rb.x0, rb.x1]
    if (near(a1, b0)) return a1
    if (near(b1, a0)) return b1
    return null
}

// Local frame of a locker: facing vector (-1, 0, 1) and half sizes. null when not aligned to a wall.
function lockerFrame(ry) {
    const quarter = Math.PI / 2
    if (!isNum(ry)) return null
    const off = Math.abs(ry - Math.round(ry / quarter) * quarter)
    if (off > LOCKER_ANGLE_TOL) return null
    const fx = Math.round(-Math.sin(ry))
    const fz = Math.round(-Math.cos(ry))
    const alongX = fx !== 0
    return {
        fx, fz,
        hx: alongX ? LOCKER_DEPTH / 2 : LOCKER_ALONG / 2,
        hz: alongX ? LOCKER_ALONG / 2 : LOCKER_DEPTH / 2,
    }
}

function validateMap(map, options = {}) {
    const problems = []
    const add = (msg) => problems.push(msg)
    if (!isObj(map)) return ['map must be an object']
    if (!Array.isArray(map.rooms) || map.rooms.length === 0) return ['rooms must be a non-empty list']

    // --- rooms ---
    const rooms = new Map()
    map.rooms.forEach((r, i) => {
        if (!isObj(r) || typeof r.id !== 'string' || r.id === '') { add(`room ${i} needs a text id`); return }
        if (rooms.has(r.id)) add(`room ${r.id} is listed twice`)
        if (![r.x, r.z, r.w, r.d].every(isNum) || r.w <= 0 || r.d <= 0) {
            add(`room ${r.id} needs numeric x, z, w, d with w and d above 0`)
            return
        }
        rooms.set(r.id, { id: r.id, ...rectOf(r) })
    })
    if (problems.length) return problems

    const list = [...rooms.values()]
    for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
            const a = list[i]
            const b = list[j]
            const ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)
            const oz = Math.min(a.z1, b.z1) - Math.max(a.z0, b.z0)
            if (ox > EPS && oz > EPS) add(`rooms ${a.id} and ${b.id} overlap`)
        }
    }

    // --- doors and vents ---
    const checkOpenings = (items, kind) => {
        if (items === undefined) return
        if (!Array.isArray(items)) { add(`${kind}s must be a list`); return }
        items.forEach((o, i) => {
            const label = `${kind} ${i}`
            if (!isObj(o) || !rooms.has(o.a) || !rooms.has(o.b) || o.a === o.b) {
                add(`${label} must join two different known rooms`)
                return
            }
            if (o.axis !== 'x' && o.axis !== 'z') { add(`${label} axis must be "x" or "z"`); return }
            if (!isNum(o.x) || !isNum(o.z) || !isNum(o.width)) { add(`${label} needs numeric x, z, width`); return }
            if (kind === 'vent' && Math.abs(o.width - VENT_WIDTH) > EPS) add(`${label} must be ${VENT_WIDTH} m wide`)
            if (kind === 'door' && (o.width < DOOR_WIDTH_RANGE[0] || o.width > DOOR_WIDTH_RANGE[1])) {
                add(`${label} width must be between ${DOOR_WIDTH_RANGE[0]} and ${DOOR_WIDTH_RANGE[1]} m`)
            }
            const ra = rooms.get(o.a)
            const rb = rooms.get(o.b)
            const line = sharedWall(ra, rb, o.axis === 'x' ? 'z' : 'x')
            if (line === null) { add(`${label} joins ${o.a} and ${o.b}, which do not share a wall`); return }
            const pos = o.axis === 'x' ? o.z : o.x
            if (!near(pos, line)) { add(`${label} is not on the wall it sits in`); return }
            const along = o.axis === 'x' ? o.x : o.z
            const s0 = o.axis === 'x' ? Math.max(ra.x0, rb.x0) : Math.max(ra.z0, rb.z0)
            const s1 = o.axis === 'x' ? Math.min(ra.x1, rb.x1) : Math.min(ra.z1, rb.z1)
            if (along - o.width / 2 < s0 - EPS || along + o.width / 2 > s1 + EPS) {
                add(`${label} does not fit inside the wall it shares with ${o.a} and ${o.b}`)
            }
        })
    }
    checkOpenings(map.doors, 'door')
    checkOpenings(map.vents, 'vent')
    if (problems.some((p) => /^(door|vent) /.test(p))) return problems

    const openings = openingsOf(map)
    for (let i = 0; i < openings.length; i++) {
        for (let j = i + 1; j < openings.length; j++) {
            const p = openings[i]
            const q = openings[j]
            if (p.axis !== q.axis || !near(p.line, q.line)) continue
            if (Math.min(p.hi, q.hi) - Math.max(p.lo, q.lo) > EPS) add(`${p.key} and ${q.key} overlap on the same wall`)
        }
    }

    // --- exits, reachability and exit counts ---
    const ids = [...rooms.keys()]
    const adj = new Map(ids.map((id) => [id, new Set()]))
    for (const o of openings) {
        if (o.kind !== 'door') continue
        adj.get(o.a).add(o.b)
        adj.get(o.b).add(o.a)
    }
    const reach = (skip) => {
        const start = ids.find((id) => id !== skip)
        const seen = new Set([start])
        const queue = [start]
        while (queue.length) {
            const cur = queue.shift()
            for (const nb of adj.get(cur)) {
                if (nb === skip || seen.has(nb)) continue
                seen.add(nb)
                queue.push(nb)
            }
        }
        return seen
    }
    const everyone = reach(null)
    for (const id of ids) {
        if (!everyone.has(id)) add(`room ${id} cannot be reached through doors`)
    }
    for (const id of ids) {
        const count = openings.filter((o) => o.a === id || o.b === id).length
        if (count < 2) add(`room ${id} has fewer than two exits (doors and vents)`)
    }
    if (ids.length > 2) {
        for (const id of ids) {
            const seen = reach(id)
            if (seen.size < ids.length - 1) add(`removing room ${id} cuts off other rooms`)
        }
    }
    if (!Array.isArray(map.exits) || map.exits.length !== EXIT_COUNT) {
        add(`exits must list ${EXIT_COUNT} rooms`)
    } else {
        const seenExit = new Set()
        for (const id of map.exits) {
            if (!rooms.has(id)) add(`exit ${id} is not a room`)
            else if (seenExit.has(id)) add(`exit ${id} is listed twice`)
            seenExit.add(id)
        }
    }
    const exitIds = new Set(Array.isArray(map.exits) ? map.exits : [])

    // --- placed items ---
    const graph = createGraph(map)
    const entries = []
    for (const kind of LIST_KINDS) {
        const items = map[kind] === undefined ? [] : map[kind]
        if (!Array.isArray(items)) { add(`${kind} must be a list`); continue }
        items.forEach((item, i) => {
            const label = `${kind}[${i}]`
            if (!isObj(item) || !rooms.has(item.room) || !isNum(item.x) || !isNum(item.z)) {
                add(`${label} needs a known room and numeric x, z`)
                return
            }
            entries.push({ label, kind, item, room: rooms.get(item.room) })
        })
    }

    const rects = []
    for (const e of entries) {
        const { item, room: r, label, kind } = e
        const x = item.x
        const z = item.z
        if (kind === 'lockers') {
            const frame = lockerFrame(item.ry)
            if (!frame) {
                add(`${label} must face along a wall (ry a multiple of 90 degrees)`)
                rects.push({ x0: x - 0.5, x1: x + 0.5, z0: z - 0.5, z1: z + 0.5, label })
                continue
            }
            const rect = { x0: x - frame.hx, x1: x + frame.hx, z0: z - frame.hz, z1: z + frame.hz, label }
            rects.push(rect)
            if (rect.x0 < r.x0 - EPS || rect.x1 > r.x1 + EPS || rect.z0 < r.z0 - EPS || rect.z1 > r.z1 + EPS) {
                add(`${label} sticks out of room ${item.room}`)
            }
            const backX = x - frame.fx * LOCKER_DEPTH / 2
            const backZ = z - frame.fz * LOCKER_DEPTH / 2
            const wallGap = frame.fz !== 0
                ? Math.abs(backZ - (frame.fz === -1 ? r.z1 : r.z0))
                : Math.abs(backX - (frame.fx === -1 ? r.x1 : r.x0))
            if (wallGap > LOCKER_WALL_TOL) add(`${label} must stand against a wall of ${item.room}`)
        } else {
            const h = FOOTPRINT[kind]
            rects.push({ x0: x - h, x1: x + h, z0: z - h, z1: z + h, label })
            const margin = Math.min(x - r.x0, r.x1 - x, z - r.z0, r.z1 - z)
            if (margin < WALL_MARGIN - EPS) add(`${label} is closer than ${WALL_MARGIN} m to a wall`)
        }
        const foot = rects[rects.length - 1]
        for (const o of openings) {
            const [ax, az, bx, bz] = endsOf(o)
            if (rectSegDist(foot, ax, az, bx, bz) < DOOR_CLEARANCE - EPS) {
                add(`${label} is within ${DOOR_CLEARANCE} m of ${o.key}`)
            }
        }
    }

    for (let i = 0; i < rects.length; i++) {
        for (let j = i + 1; j < rects.length; j++) {
            const a = rects[i]
            const b = rects[j]
            const ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)
            const oz = Math.min(a.z1, b.z1) - Math.max(a.z0, b.z0)
            if (ox > EPS && oz > EPS) add(`${a.label} overlaps ${b.label}`)
        }
    }

    // --- first aid boxes stay clear of heart monitors ---
    // A box floating in front of a monitor reads as part of the monitor, so keep 2.5 m between them.
    {
        const monitorsList = Array.isArray(map.monitors) ? map.monitors : []
        const pickupList = Array.isArray(map.pickups) ? map.pickups : []
        pickupList.forEach((p, i) => {
            monitorsList.forEach((m, j) => {
                if (isNum(p?.x) && isNum(p?.z) && isNum(m?.x) && isNum(m?.z) && Math.hypot(p.x - m.x, p.z - m.z) < 2.5) {
                    add(`pickup ${i} is less than 2.5 m from monitor ${j}`)
                }
            })
        })
    }

    if (options.exitClearance) {
        // --- heart monitors ---
        // A prey can calm a monitor in the room it sits in, so no monitor may be in a possible exit room, and at most one
        // may be in a room directly next to an exit (through a door or a vent). Monitors also stay at least 6 m apart.
        const monitorList = Array.isArray(map.monitors) ? map.monitors : []
        const nearExit = new Set(exitIds)
        for (const o of openings) {
            if (exitIds.has(o.a)) nearExit.add(o.b)
            if (exitIds.has(o.b)) nearExit.add(o.a)
        }
        const nextToExit = monitorList.filter((m) => !exitIds.has(m.room) && nearExit.has(m.room))
        if (nextToExit.length > 1) add(`${nextToExit.length} monitors sit in rooms directly next to an exit (at most one)`)
        monitorList.forEach((m, i) => {
            if (exitIds.has(m.room)) add(`monitor ${i} sits in exit room ${m.room}`)
            monitorList.slice(i + 1).forEach((o, j) => {
                if (Math.hypot(m.x - o.x, m.z - o.z) < 6) add(`monitors ${i} and ${i + j + 1} are less than 6 m apart`)
            })
        })

        // --- cover pieces (the 5 m sight-break rule) ---
        // Each cover entry names a solid piece, its kind and its direction. Per map: at least four kinds, no kind more than
        // four times, never the same kind in two rooms that share a door, and no piece in front of a door, vent, monitor,
        // locker or pickup (a flat wall of cover there is not allowed).
        const COVER_KINDS = ['barrel', 'crate', 'roots', 'specimenJars', 'gurney', 'bed', 'benchSink']
        const coverList = Array.isArray(map.cover) ? map.cover : []
        const kindsUsed = {}
        coverList.forEach((c, i) => {
            if (!isObj(c) || !isNum(c.x) || !isNum(c.z)) { add(`cover ${i} needs numeric x and z`); return }
            if (!COVER_KINDS.includes(c.kind)) add(`cover ${i} has kind ${c.kind}, not one of ${COVER_KINDS.join(', ')}`)
            if (c.along !== 'x' && c.along !== 'z') add(`cover ${i} along must be x or z`)
            kindsUsed[c.kind] = (kindsUsed[c.kind] || 0) + 1
            const r = rooms.get(c.room)
            if (!r) { add(`cover ${i} is in unknown room ${c.room}`); return }
            if (c.x < r.x0 + 0.6 || c.x > r.x1 - 0.6 || c.z < r.z0 + 0.6 || c.z > r.z1 - 0.6) add(`cover ${i} is closer than 0.6 m to a wall`)
            openings.forEach((o) => { if (Math.hypot(o.x - c.x, o.z - c.z) < 2.5) add(`cover ${i} is within 2.5 m of a ${o.kind} (${o.key})`) })
            ;(map.monitors || []).forEach((m, j) => { if (Math.hypot(m.x - c.x, m.z - c.z) < 2.5) add(`cover ${i} is within 2.5 m of monitor ${j}`) })
            ;(map.lockers || []).forEach((l, j) => { if (isNum(l?.x) && Math.hypot(l.x - c.x, l.z - c.z) < 2.5) add(`cover ${i} is within 2.5 m of locker ${j}`) })
            ;(map.pickups || []).forEach((p, j) => { if (isNum(p?.x) && Math.hypot(p.x - c.x, p.z - c.z) < 2.0) add(`cover ${i} is within 2 m of pickup ${j}`) })
            coverList.forEach((d, j) => {
                if (j <= i || d.kind !== c.kind) return
                const dr = rooms.get(d.room)
                if (!dr || !isNum(d.x)) return
                const linked = (map.doors || []).some((o) => (o.a === c.room && o.b === d.room) || (o.a === d.room && o.b === c.room))
                if (linked) add(`cover ${i} and ${j} are the same kind (${c.kind}) in neighbouring rooms`)
            })
        })
        if (coverList.length) {
            if (Object.keys(kindsUsed).length < 4) add(`cover uses ${Object.keys(kindsUsed).length} kinds (at least four)`)
            for (const [k, n] of Object.entries(kindsUsed)) if (n > 4) add(`cover kind ${k} is used ${n} times (at most four)`)
        }

        // --- exit door clearance ---
        // The exit door sits on the room wall farthest from any door (same rule as the engine: first wall wins a tie).
        // Nothing may stand in the 1.3 m strip that runs 1.5 m out from that door, and nothing may block the
        // line of sight from the room centre to the door.
        const doorsOnly = openings.filter((o) => o.kind === 'door')
        for (const id of exitIds) {
            const r = rooms.get(id)
            if (!r) continue
            const cx = (r.x0 + r.x1) / 2
            const cz = (r.z0 + r.z1) / 2
            const zone = exitZoneOf(map, id)           // same wall and zone as the engine and buildMap
            const best = { x: zone.x, z: zone.z, ix: zone.inX, iz: zone.inZ }
            const half = EXIT_STRIP_HALF
            const strip = zone.rect
            for (const rc of rects) {
                const ox = Math.min(strip.x1, rc.x1) - Math.max(strip.x0, rc.x0)
                const oz = Math.min(strip.z1, rc.z1) - Math.max(strip.z0, rc.z0)
                if (ox > EPS && oz > EPS) add(`exit ${id}: ${rc.label} stands within ${EXIT_CLEAR_DEPTH} m in front of the exit door`)
            }
            // Nothing that is furniture, cover, a pickup or a landmark may stand in the keep-clear zone (buildMap keeps it
            // clear for the props it dresses). Items keep 0.3 m more on every side.
            const inZoneList = (list, label) => (list || []).forEach((it, i) => {
                if (isNum(it?.x) && isNum(it?.z) && inZone(zone, it.x, it.x, it.z, it.z, 0.3)) add(`exit ${id}: ${label}[${i}] stands in the keep-clear zone in front of the exit door`)
            })
            inZoneList(map.cover, 'cover')
            inZoneList(map.pickups, 'pickups')
            inZoneList(map.landmarks, 'landmarks')
            // Sight lines: from the centre and from four points 0.6 m in from the corners, to the door's
            // centre and both ends of its width. Lockers and monitors block; the room's own landmark
            // (at the centre by design) and pickups and start points do not.
            const inset = WALL_MARGIN
            const starts = [[cx, cz], [r.x0 + inset, r.z0 + inset], [r.x1 - inset, r.z0 + inset], [r.x0 + inset, r.z1 - inset], [r.x1 - inset, r.z1 - inset]]
            const alongEnds = best.iz !== 0 ? [[best.x - half, best.z], [best.x, best.z], [best.x + half, best.z]] : [[best.x, best.z - half], [best.x, best.z], [best.x, best.z + half]]
            const blockers = rects.filter((rc) => /^(lockers|monitors)\[/.test(rc.label))
            const seen = new Set()
            for (const [sx, sz] of starts) for (const [ex, ez] of alongEnds) for (const rc of blockers) {
                if (rectSegDist(rc, sx, sz, ex, ez) < EPS && !seen.has(rc.label)) {
                    seen.add(rc.label)
                    add(`exit ${id}: ${rc.label} blocks the line of sight from inside the room to the exit door`)
                }
            }
        }
    }

    // --- per-list rules ---
    const byKind = (kind) => entries.filter((e) => e.kind === kind)
    const spawns = byKind('spawns')
    const hunters = spawns.filter((e) => e.item.role === 'hunter')
    const prey = spawns.filter((e) => e.item.role === 'prey')
    if (spawns.some((e) => e.item.role !== 'hunter' && e.item.role !== 'prey')) add('spawns need role "hunter" or "prey"')
    if (hunters.length !== 1) add(`spawns need exactly 1 hunter, found ${hunters.length}`)
    if (prey.length !== PREY_SPAWN_COUNT) add(`spawns need exactly ${PREY_SPAWN_COUNT} prey, found ${prey.length}`)
    for (const e of spawns) {
        if (exitIds.has(e.item.room)) add(`${e.label} is in exit room ${e.item.room}`)
        for (const exitId of exitIds) {
            const er = rooms.get(exitId)
            if (!er) continue
            const walk = graph.walk({ x: e.item.x, z: e.item.z, room: e.item.room }, { x: (er.x0 + er.x1) / 2, z: (er.z0 + er.z1) / 2, room: exitId })
            if (walk < SPAWN_EXIT_WALK) add(`${e.label} is only ${walk.toFixed(1)} m walk from exit ${exitId}`)
        }
    }
    if (hunters.length === 1) {
        for (const p of prey) {
            const walk = graph.walk({ x: hunters[0].item.x, z: hunters[0].item.z, room: hunters[0].item.room }, { x: p.item.x, z: p.item.z, room: p.item.room })
            if (walk < SPAWN_MIN_WALK) add(`${p.label} is only ${walk.toFixed(1)} m walk from the hunter`)
        }
    }

    const monitors = byKind('monitors')
    if (monitors.length !== MONITOR_COUNT) add(`monitors need exactly ${MONITOR_COUNT}, found ${monitors.length}`)
    if (new Set(monitors.map((e) => e.item.room)).size !== monitors.length) add('monitors must each be in a different room')
    for (let i = 0; i < monitors.length; i++) {
        for (let j = i + 1; j < monitors.length; j++) {
            const a = monitors[i]
            const b = monitors[j]
            const walk = graph.walk({ x: a.item.x, z: a.item.z, room: a.item.room }, { x: b.item.x, z: b.item.z, room: b.item.room })
            if (walk < MONITOR_MIN_WALK) add(`${a.label} and ${b.label} are only ${walk.toFixed(1)} m apart on foot`)
        }
    }

    const lockers = byKind('lockers')
    if (lockers.length < LOCKER_MIN) add(`lockers need at least ${LOCKER_MIN}, found ${lockers.length}`)

    const pickups = byKind('pickups')
    if (pickups.length < PICKUP_MIN) add(`pickups need at least ${PICKUP_MIN}, found ${pickups.length}`)

    const landmarks = byKind('landmarks')
    const perRoom = new Map()
    for (const e of landmarks) {
        if (typeof e.item.type !== 'string' || !LANDMARK_TYPE.test(e.item.type)) {
            add(`${e.label} type must look like "bed-bank" (lowercase words with dashes)`)
        }
        perRoom.set(e.item.room, (perRoom.get(e.item.room) || 0) + 1)
    }
    for (const id of ids) {
        const n = perRoom.get(id) || 0
        if (n !== 1) add(`room ${id} needs exactly one landmark, found ${n}`)
    }

    return problems
}

module.exports = {
    validateMap,
    openingsOf,
    roomAt,
    createGraph,
    rectOf,
    lockerFrame,
    segDist,
    endsOf,
    FOOTPRINT,
    WALL_MARGIN,
    DOOR_CLEARANCE,
    LOCKER_DEPTH,
    LOCKER_ALONG,
    SPAWN_MIN_WALK,
    MONITOR_MIN_WALK,
}
