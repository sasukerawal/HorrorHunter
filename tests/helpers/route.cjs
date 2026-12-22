// Page-side router for the match tests: a grid over the live colliders (as walk2.html) and A* on it.
// Installed with page.evaluate(installRouter); then window.__route.plan(x, z, role) gives waypoints.
const ROUTER_SRC = String.raw`
(() => {
    const R = 0.35, CELL = 0.3
    const engine = window.__bh.engine
    const THREE_V = (x, y, z) => ({ x, y, z })
    const rooms = engine.rooms
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
    for (const r of rooms) { minX = Math.min(minX, r.x - r.w / 2 - 1); maxX = Math.max(maxX, r.x + r.w / 2 + 1); minZ = Math.min(minZ, r.z - r.h / 2 - 1); maxZ = Math.max(maxZ, r.z + r.h / 2 + 1) }
    const nx = Math.ceil((maxX - minX) / CELL), nz = Math.ceil((maxZ - minZ) / CELL), N = nx * nz
    const cx = (i) => minX + (i + 0.5) * CELL, cz = (j) => minZ + (j + 0.5) * CELL
    const idx = (i, j) => i * nz + j
    const blocked = (list, x, z, top) => {
        for (const e of list) {
            const b = e.box
            if (b.max.y <= 0.05 || b.min.y >= top) continue
            const dx = Math.max(b.min.x - x, 0, x - b.max.x), dz = Math.max(b.min.z - z, 0, z - b.max.z)
            if (dx * dx + dz * dz < R * R) return 1
        }
        return 0
    }
    const standB = new Uint8Array(N), crawlB = new Uint8Array(N), ventC = new Uint8Array(N)
    const THREE_ = window.__bh.THREE
    for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
        const x = cx(i), z = cz(j)
        const near = engine.getCollisionEntriesNear(new THREE_.Vector3(x, 0.8, z))
        standB[idx(i, j)] = blocked(near, x, z, 1.7)
        crawlB[idx(i, j)] = blocked(near, x, z, 0.7)
    }
    const openCells = (px, pz, axis, along, across, fn) => {
        for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
            const dxp = cx(i) - px, dzp = cz(j) - pz
            const a = axis === 'x' ? dxp : dzp, b = axis === 'x' ? dzp : dxp
            if (Math.abs(a) <= along && Math.abs(b) <= across) fn(idx(i, j))
        }
    }
    // doors are passable: the route opens them on the way (E key, server decides)
    for (const d of engine.doors) openCells(d.position.x, d.position.z, d.axis, d.width / 2 - R, 0.6, (c) => { standB[c] = 0; crawlB[c] = 0 })
    const map = engine.mapData
    for (const v of (map.vents || [])) openCells(v.x, v.z, v.axis, v.width / 2, 0.5, (c) => { ventC[c] = 1 })
    const passable = (c, role) => role === 'prey' ? (ventC[c] ? !crawlB[c] : !standB[c]) : (!ventC[c] && !standB[c])
    const cellOf = (x, z) => [Math.floor((x - minX) / CELL), Math.floor((z - minZ) / CELL)]
    const nearest = (x, z, role) => {
        const [ci, cj] = cellOf(x, z)
        for (let r = 0; r <= 12; r++) for (let di = -r; di <= r; di++) for (let dj = -r; dj <= r; dj++) {
            if (Math.max(Math.abs(di), Math.abs(dj)) !== r) continue
            const i = ci + di, j = cj + dj
            if (i < 0 || j < 0 || i >= nx || j >= nz) continue
            if (passable(idx(i, j), role)) return [i, j]
        }
        return null
    }
    const astar = (si, sj, gi, gj, role) => {
        const g = new Float32Array(N).fill(Infinity), came = new Int32Array(N).fill(-1), closed = new Uint8Array(N)
        const heap = []
        const push = (f, c) => { heap.push([f, c]); let k = heap.length - 1; while (k > 0) { const p = (k - 1) >> 1; if (heap[p][0] <= heap[k][0]) break; [heap[p], heap[k]] = [heap[k], heap[p]]; k = p } }
        const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let k = 0; for (;;) { const l = 2 * k + 1, r = l + 1; let m = k; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === k) break; [heap[m], heap[k]] = [heap[k], heap[m]]; k = m } } return top }
        const h = (c) => Math.hypot(Math.floor(c / nz) - gi, (c % nz) - gj) * CELL
        const s = idx(si, sj), goal = idx(gi, gj)
        g[s] = 0; push(h(s), s)
        const dirs = [[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]]
        while (heap.length) {
            const [, c] = pop()
            if (closed[c]) continue
            closed[c] = 1
            if (c === goal) break
            const ci = Math.floor(c / nz), cj = c % nz
            for (const [di, dj] of dirs) {
                const ni = ci + di, nj = cj + dj
                if (ni < 0 || nj < 0 || ni >= nx || nj >= nz) continue
                const n = idx(ni, nj)
                if (closed[n] || !passable(n, role)) continue
                if (di && dj && (!passable(idx(ci + di, cj), role) || !passable(idx(ci, cj + dj), role))) continue
                const ng = g[c] + (di && dj ? 1.414 : 1) * CELL
                if (ng < g[n]) { g[n] = ng; came[n] = c; push(ng + h(n), n) }
            }
        }
        if (!closed[goal]) return null
        const out = []; let c = goal
        while (c !== -1) { out.push([Math.floor(c / nz), c % nz]); c = came[c] }
        return out.reverse()
    }
    window.__route = {
        plan(fx, fz, tx, tz, role) {
            const from = nearest(fx, fz, role), to = nearest(tx, tz, role)
            if (!from || !to) return null
            const p = astar(from[0], from[1], to[0], to[1], role)
            if (!p) return null
            return p.map(([i, j]) => ({ x: cx(i), z: cz(j) }))
        },
        cells: { nx, nz },
    }
    return { nx, nz }
})()`
module.exports = { ROUTER_SRC }
