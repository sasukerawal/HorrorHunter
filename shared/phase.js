// shared/phase.js — where a prey may phase through a wall. One rule for the page (src/phase.js) and the server
// (server/match.cjs). Pure geometry: no three.js, no timers.
//
// Every wall stands on the edge of a room, so the wall ahead of a player is always an edge of the room they are in.
// A "gate" is a stretch of that wall with a room and free standing space right behind it. Only gates can be crossed.
//
// geo describes the world to these functions:
//   rooms                      [{ id, x0, x1, z0, z1 }]
//   passage(axis, line, s)     true when a body fits through an open door there (no wall to cross)
//   free(x, z, axis, line)     true when a body can stand there, not counting the wall on that line. The server does not
//                              know the furniture and always says true, so it never refuses what the page allows.
// axis is the direction the wall runs along ('x' or 'z'), line its other coordinate, s a place along it,
// sign the side to go to (+1 or -1).

export const BODY = 0.35          // half the body's width, as in src/player.js
export const WALL_HALF = 0.15     // half a wall's thickness, as in src/world/layout.js
export const IN_WALL = BODY + WALL_HALF   // nearer to a wall line than this, a body is inside the wall
export const CLEAR = IN_WALL + 0.01
export const REACH = 1.2          // the wall must be this close (centre of the body to the middle of the wall)
const AIM_WALL = 0.7              // faced: within 45 degrees of straight at it. Only a faced wall can refuse a phase
const AIM_GATE = 0.5              // a gate counts up to 60 degrees off
const SIDE = 0.6                  // furniture in the way: the crossing may move this far along the wall
const WIDE = 0.5                  // a gate reaches at most this far to each side of the crossing
const STEP = 0.1
const WAY_OUT = 2                 // from the landing spot one can walk on to a place this far away
const WALK = 0.15                 // ...found on a grid this fine

const at = (axis, line, across, s) => (axis === 'x' ? { x: s, z: line + across } : { x: line + across, z: s })

export function roomOf(rooms, x, z) {
    for (const r of rooms) if (x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1) return r
    return null
}

// A room's span along a wall that runs along `axis`, less the room its side walls take
const span = (r, axis) => (axis === 'x' ? [r.x0 + CLEAR, r.x1 - CLEAR] : [r.z0 + CLEAR, r.z1 - CLEAR])
const depth = (r, axis) => (axis === 'x' ? r.z1 - r.z0 : r.x1 - r.x0)

// The wall ahead: { line, dist, s }, or null outside of the map
export function wallAhead(rooms, x, z, axis, sign) {
    const r = roomOf(rooms, x, z)
    if (!r) return null
    const line = axis === 'x' ? (sign > 0 ? r.z1 : r.z0) : (sign > 0 ? r.x1 : r.x0)
    return { room: r, line, dist: Math.abs(line - (axis === 'x' ? z : x)), s: axis === 'x' ? x : z }
}

// The gate at place s of the wall ahead: { ok: true, axis, line, sign, lo, hi, a, b } (lo..hi: where the body's centre may
// cross), or { ok: false, reason: 'nothing' (no room there) | 'space' (no free place to stand) }
export function findGate(geo, x, z, axis, sign, s0 = null) {
    const w = wallAhead(geo.rooms, x, z, axis, sign)
    if (!w) return { ok: false, reason: 'nothing' }
    const { line, room } = w
    const [near0, near1] = span(room, axis)
    const stand = (across, s) => { const p = at(axis, line, across, s); return geo.free(p.x, p.z, axis, line) }
    const behind = (s) => { const p = at(axis, line, sign * CLEAR, s); const r = roomOf(geo.rooms, p.x, p.z); return r && r !== room ? r : null }
    let someRoom = false
    const lane = (s) => {
        const r = behind(s)
        if (!r) return false
        someRoom = true
        const [far0, far1] = span(r, axis)
        if (s < near0 || s > near1 || s < far0 || s > far1 || depth(r, axis) < 2 * CLEAR) return false
        for (const k of [-1, -0.5, 0, 0.5, 1]) if (!stand(sign * k * CLEAR, s)) return false
        return true
    }
    // not a pocket between furniture: one can walk on from there (straight ahead is tried first)
    const wayOut = (s) => {
        const r = behind(s)
        const [far0, far1] = span(r, axis)
        const end = depth(r, axis) - CLEAR
        const seen = new Set([0]), todo = [[0, 0]]
        while (todo.length) {
            const [i, j] = todo.pop()
            if (Math.hypot(i, j) * WALK >= WAY_OUT) return true
            for (const [a, b] of [[i, j - 1], [i, j + 1], [i - 1, j], [i + 1, j]]) {
                const across = CLEAR + a * WALK, sd = s + b * WALK, key = a * 1000 + b
                if (a < 0 || across > end || sd < far0 || sd > far1 || seen.has(key)) continue
                seen.add(key)
                if (stand(sign * across, sd)) todo.push([a, b])
            }
        }
        return false
    }
    const start = Math.min(Math.max(s0 ?? w.s, near0), near1)
    let best = null
    const reach = { 1: true, [-1]: true }   // the way along the near side is free so far
    for (let i = 0; best === null && i * STEP <= SIDE + 1e-9; i++) {
        for (const d of i ? [1, -1] : [1]) {
            const s = start + d * i * STEP
            if (!reach[d]) continue
            if (i && !stand(-sign * CLEAR, s)) { reach[d] = false; continue }
            if (lane(s) && wayOut(s)) { best = s; break }
        }
    }
    if (best === null) return { ok: false, reason: someRoom ? 'space' : 'nothing' }
    const b = behind(best)
    let lo = best, hi = best
    while (lo - STEP >= best - WIDE - 1e-9 && behind(lo - STEP) === b && lane(lo - STEP)) lo -= STEP
    while (hi + STEP <= best + WIDE + 1e-9 && behind(hi + STEP) === b && lane(hi + STEP)) hi += STEP
    return { ok: true, axis, line, sign, lo, hi, a: room.id, b: b.id }
}

// The way from (x, z) to the gate past the furniture: 'side' (first along the wall, then to it), 'wall' (to the wall, then
// along it), or null
function approach(geo, x, z, g) {
    const s0 = g.axis === 'x' ? x : z, c0 = (g.axis === 'x' ? z : x) - g.line
    const s1 = Math.min(Math.max(s0, g.lo), g.hi)
    const c1 = -g.sign * Math.min(Math.abs(c0), CLEAR)
    const clear = (ca, sa, cb, sb) => {
        const n = Math.ceil(Math.max(Math.abs(cb - ca), Math.abs(sb - sa)) / 0.2)
        for (let i = 1; i <= n; i++) { const p = at(g.axis, g.line, ca + (cb - ca) * i / n, sa + (sb - sa) * i / n); if (!geo.free(p.x, p.z, g.axis, g.line)) return false }
        return true
    }
    if (clear(c0, s0, c0, s1) && clear(c0, s1, c1, s1)) return 'side'
    return clear(c0, s0, c1, s0) && clear(c1, s0, c1, s1) ? 'wall' : null
}

// What a phase does from (x, z) toward (dx, dz):
//   { gate }            a wall in reach that can be crossed
//   { refused: reason } a wall in reach that cannot
//   {}                  no wall in reach: the short dodge
export function probePhase(geo, x, z, dx, dz) {
    const len = Math.hypot(dx, dz)
    if (!(len > 1e-6) || !roomOf(geo.rooms, x, z)) return {}
    const ways = [{ axis: 'z', to: dx / len, side: dz / len }, { axis: 'x', to: dz / len, side: dx / len }]
        .filter((w) => Math.abs(w.to) >= AIM_GATE).sort((p, q) => Math.abs(q.to) - Math.abs(p.to))
    let refused = null
    for (const w of ways) {
        const sign = Math.sign(w.to)
        const wall = wallAhead(geo.rooms, x, z, w.axis, sign)
        if (wall.dist > REACH || geo.passage(w.axis, wall.line, wall.s)) continue
        // the place where a walk in this direction meets the wall, else the place straight ahead
        const meet = wall.s + (w.side / Math.abs(w.to)) * Math.max(0, wall.dist - IN_WALL)
        let g = findGate(geo, x, z, w.axis, sign, meet)
        if (!g.ok && Math.abs(meet - wall.s) > STEP) { const h = findGate(geo, x, z, w.axis, sign); if (h.ok || h.reason === 'space') g = h }
        if (g.ok) {
            const way = approach(geo, x, z, g)
            if (way) return { gate: { ...g, way } }
            g = { ok: false, reason: 'space' }
        }
        if (Math.abs(w.to) >= AIM_WALL && !refused) refused = g.reason
    }
    return refused ? { refused } : {}
}

// The nearest place in the same room that is clear of its walls (and of what free() knows)
export function nearestStand(geo, x, z) {
    let r = roomOf(geo.rooms, x, z)
    if (!r) {   // outside of the map: the nearest room
        const off = (q) => Math.hypot(Math.max(q.x0 - x, 0, x - q.x1), Math.max(q.z0 - z, 0, z - q.z1))
        r = geo.rooms.reduce((a, b) => (off(b) < off(a) ? b : a))
    }
    const [x0, x1] = span(r, 'x'), [z0, z1] = span(r, 'z')
    const put = (px, pz) => ({ x: Math.min(Math.max(px, x0), x1), z: Math.min(Math.max(pz, z0), z1) })
    const base = put(x, z)
    if (geo.free(base.x, base.z, null, 0)) return base
    for (let d = STEP; d <= 4; d += STEP) {
        for (let a = 0; a < 16; a++) {
            const p = put(base.x + Math.cos(a * Math.PI / 8) * d, base.z + Math.sin(a * Math.PI / 8) * d)
            if (geo.free(p.x, p.z, null, 0)) return p
        }
    }
    return null
}

// Do two rooms share a wall long enough to cross?
export function shareWall(a, b) {
    const along = (p0, p1, q0, q1) => Math.min(p1, q1) - Math.max(p0, q0) >= 2 * CLEAR
    const touch = (p, q) => Math.abs(p - q) < 1e-6
    return ((touch(a.x1, b.x0) || touch(b.x1, a.x0)) && along(a.z0, a.z1, b.z0, b.z1)) ||
        ((touch(a.z1, b.z0) || touch(b.z1, a.z0)) && along(a.x0, a.x1, b.x0, b.x1))
}
