// shared/exit-door.js — where a map's exit door sits, and the keep-clear zone in front of it.
// One rule for the whole game: the map builder (no furniture, cover, pickups or landmarks in the zone), the
// engine's exit door mesh (_buildExitIndicators), the validator and the tests.
//
// The exit sits in the wall centre of its room that is farthest from every door (the engine's rule). Walls are
// tried in the order north, south, west, east; the first one wins a tie.
//   exitDoorOf(map, roomId)  -> { room, wall, x, z, inX, inZ }  door centre on the wall, inX/inZ = unit vector into the room
//   exitZoneOf(map, roomId)  -> { room, ...door, rect: { x0, x1, z0, z1 } }  keep-clear rectangle in front of the door
//   zonesOf(map)             -> one zone per exit room
//   inZone(zone, x0, x1, z0, z1, margin?) -> true if the box [x0..x1] x [z0..z1] overlaps the zone (margin widens it)

export const EXIT_CLEAR_SIDE = 1.2    // keep-clear half-width either side of the door centre (m)
export const EXIT_CLEAR_DEPTH = 2.5   // keep-clear depth into the room (m)

export function exitDoorOf(map, roomId) {
    const r = (map.rooms || []).find((q) => q.id === roomId)
    if (!r) return null
    const walls = [
        { wall: 'north', x: r.x, z: r.z - r.d / 2, inX: 0, inZ: 1 },
        { wall: 'south', x: r.x, z: r.z + r.d / 2, inX: 0, inZ: -1 },
        { wall: 'west', x: r.x - r.w / 2, z: r.z, inX: 1, inZ: 0 },
        { wall: 'east', x: r.x + r.w / 2, z: r.z, inX: -1, inZ: 0 },
    ]
    const doors = map.doors || []
    let best = null
    let bestD = -1
    for (const w of walls) {
        const d = doors.length ? Math.min(...doors.map((o) => Math.hypot(o.x - w.x, o.z - w.z))) : Infinity
        if (d > bestD) { bestD = d; best = w }
    }
    return { room: roomId, ...best }
}

export function exitZoneOf(map, roomId) {
    const d = exitDoorOf(map, roomId)
    if (!d) return null
    const side = EXIT_CLEAR_SIDE
    const deep = EXIT_CLEAR_DEPTH
    // the zone starts on the wall line and runs deep into the room; it is 2 * side wide along the wall
    const along = d.inX === 0   // north/south: the wall runs along x
    const rect = along
        ? { x0: d.x - side, x1: d.x + side, z0: Math.min(d.z, d.z + d.inZ * deep), z1: Math.max(d.z, d.z + d.inZ * deep) }
        : { z0: d.z - side, z1: d.z + side, x0: Math.min(d.x, d.x + d.inX * deep), x1: Math.max(d.x, d.x + d.inX * deep) }
    return { ...d, rect }
}

export function zonesOf(map) {
    return (map.exits || []).map((id) => exitZoneOf(map, id)).filter(Boolean)
}

export function inZone(zone, x0, x1, z0, z1, margin = 0) {
    const R = zone.rect
    return x1 + margin > R.x0 && x0 - margin < R.x1 && z1 + margin > R.z0 && z0 - margin < R.z1
}
