// src/world/collide.js — copy of the player.js movement rules, so the map tests can run without the game.
// Same numbers as player.js: radius 0.35, height 1.7, foot lift 0.1, axis-split wall slide.
// Hunter and prey have the same body: a place one of them can walk to is open to the other.
// If player.js changes, update this file to match.

export const RADIUS = 0.35
export const HEIGHT = 1.7
export const FOOT_LIFT = 0.1

// Player box at a position, same as player.js _moveAndCollide.
function playerBox(p) {
    return {
        minX: p.x - RADIUS, minY: p.y - HEIGHT + FOOT_LIFT, minZ: p.z - RADIUS,
        maxX: p.x + RADIUS, maxY: p.y + 0.1, maxZ: p.z + RADIUS,
    }
}

// Is the capsule's box touching any collider at this height?
export function overlapsAny(p, entries) {
    const b = playerBox(p)
    for (const { box } of entries) {
        if (box.max.y <= p.y - HEIGHT + 0.05) continue
        if (box.min.y >= p.y + 0.05) continue
        if (b.maxX <= box.min.x || b.minX >= box.max.x) continue
        if (b.maxY <= box.min.y || b.minY >= box.max.y) continue
        if (b.maxZ <= box.min.z || b.minZ >= box.max.z) continue
        return true
    }
    return false
}

// env: { entries(pos) -> collider list near pos }
// Returns the new position {x, y, z} and whether the move was blocked.
export function moveAndCollide(pos, delta, env) {
    const next = { x: pos.x + delta.x, y: pos.y + delta.y, z: pos.z + delta.z }
    let blocked = false
    if (!overlapsAny(next, env.entries(next))) {
        return { pos: next, blocked: false }
    }
    blocked = true
    // Wall slide, same as player.js: x first, then z from the updated position.
    let cur = { ...pos, y: next.y }
    const tryAxis = (dx, dz) => {
        const t = { x: cur.x + dx, y: next.y, z: cur.z + dz }
        if (overlapsAny(t, env.entries(t))) return false
        cur = t
        return true
    }
    tryAxis(delta.x, 0)
    tryAxis(0, delta.z)
    return { pos: cur, blocked }
}
