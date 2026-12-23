// src/world/layout.js — shared/maps JSON -> wall runs and door openings.
// No three.js here, so it can be checked in plain Node.

export const WALL_H  = 4
export const WALL_T  = 0.3
export const DOOR_W  = 2.4
export const DOOR_H  = 2.6

const r3 = v => Math.round(v * 1000) / 1000

export function computeLayout(map) {
    const rooms = map.rooms.map(r => ({
        id: r.id, label: r.name, x: r.x, z: r.z, w: r.w, d: r.d,
        x0: r.x - r.w / 2, x1: r.x + r.w / 2,
        z0: r.z - r.d / 2, z1: r.z + r.d / 2,
    }))

    // Every room side is an edge. Edges on the same line are merged into runs.
    const groups = new Map()
    const addEdge = (axis, c, a, b, room) => {
        const key = axis + '|' + r3(c)
        if (!groups.has(key)) groups.set(key, { axis, c: r3(c), edges: [] })
        groups.get(key).edges.push({ a, b, room })
    }
    for (const r of rooms) {
        addEdge('x', r.z1, r.x0, r.x1, r.id)
        addEdge('x', r.z0, r.x0, r.x1, r.id)
        addEdge('z', r.x1, r.z0, r.z1, r.id)
        addEdge('z', r.x0, r.z0, r.z1, r.id)
    }

    const runs = []
    for (const g of groups.values()) {
        const pts = [...new Set(g.edges.flatMap(e => [r3(e.a), r3(e.b)]))].sort((p, q) => p - q)
        const local = []
        for (let k = 0; k < pts.length - 1; k++) {
            const t0 = pts[k], t1 = pts[k + 1], m = (t0 + t1) / 2
            const rs = [...new Set(g.edges.filter(e => e.a < m && m < e.b).map(e => e.room))].sort()
            if (!rs.length) continue
            const key = rs.join('+')
            const last = local[local.length - 1]
            if (last && last.key === key && last.t1 === t0) last.t1 = t1
            else local.push({ key, rooms: rs, axis: g.axis, c: g.c, t0, t1, cuts: [] })
        }
        // Run ends that touch nothing get a corner extension so corners close.
        local.forEach((run, i) => {
            const prev = local[i - 1], next = local[i + 1]
            if (!prev || prev.t1 !== run.t0) run.t0 -= WALL_T / 2
            if (!next || next.t0 !== run.t1) run.t1 += WALL_T / 2
        })
        runs.push(...local)
    }

    // Doors cut a gap through the run that shares both rooms.
    const doors = (map.doors || []).map(o => ({ a: o.a, b: o.b, x: o.x, z: o.z, axis: o.axis, width: o.width ?? DOOR_W }))
    for (const o of doors) {
        const c = o.axis === 'z' ? o.x : o.z
        const along = o.axis === 'z' ? o.z : o.x
        const t0 = along - o.width / 2, t1 = along + o.width / 2
        const run = runs.find(rn => rn.axis === o.axis && Math.abs(rn.c - c) < 0.01 &&
            rn.t0 <= t0 + 1e-6 && rn.t1 >= t1 - 1e-6 && rn.rooms.includes(o.a) && rn.rooms.includes(o.b))
        if (!run) throw new Error(`[layout] door ${o.a}-${o.b} at ${o.x},${o.z} does not sit on one shared wall`)
        run.cuts.push({ t0, t1 })
    }

    // Solid boxes per run, with lintels over the doors.
    const solids = []   // { min, max, rooms, key, glass:false }
    const lintels = []  // { min, max, rooms }
    for (const run of runs) {
        const cuts = run.cuts.slice().sort((p, q) => p.t0 - q.t0)
        let pos = run.t0
        const push = (s0, s1, y0, y1, arr) => {
            if (s1 - s0 < 1e-3) return
            const h = run.c - WALL_T / 2, hh = run.c + WALL_T / 2
            const min = run.axis === 'x' ? [s0, y0, h] : [h, y0, s0]
            const max = run.axis === 'x' ? [s1, y1, hh] : [hh, y1, s1]
            arr.push({ min, max, rooms: run.rooms, key: run.key, axis: run.axis })
        }
        for (const cut of cuts) {
            push(pos, cut.t0, 0, WALL_H, solids)
            push(cut.t0, cut.t1, DOOR_H, WALL_H, lintels)
            pos = cut.t1
        }
        push(pos, run.t1, 0, WALL_H, solids)
    }

    return { rooms, runs, solids, lintels, doors }
}
