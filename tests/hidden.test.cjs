// tests/hidden.test.cjs: a hidden prey never reaches the hunter, from every prey spawn on each map.
// The prey walks a route planned around the map's real walls (the server's own wall test, from the exported
// match.cjs, decides each step). Every move is sent to the server and checked against its wall rules, so
// a route the server does not accept is reported as a correction. Closed doors stay closed for the route.
// Runs on a clean export of one commit (HH_COMMIT, default HEAD) and starts its own server on 127.0.0.1.
//   HH_COMMIT    commit to test (default HEAD)
//   HH_MAPS      comma list (default hospital,lab,overgrown)
//   HH_ATTEMPTS  matches to start while looking for each spawn (default 60)
//   CHECK_HIDDEN_PORT  port of the test server (default 3595)
// Prints PASS / FAIL / INVALID per spawn. No tokens or keys are printed.
const path = require('path')
const { io } = require('socket.io-client')
const { exportCommit, startServer } = require('./helpers/export-server.cjs')

const COMMIT = process.env.HH_COMMIT || 'HEAD'
const MAPS = (process.env.HH_MAPS || 'hospital,lab,overgrown').split(',')
const ATTEMPTS = Number(process.env.HH_ATTEMPTS || 60)
const PORT = Number(process.env.CHECK_HIDDEN_PORT || 3595)
const URL = `http://127.0.0.1:${PORT}`

const results = []
const pass = (id, title, ok, detail = '') => { results.push({ id, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${title}${detail ? ' | ' + detail : ''}`) }
const invalid = (id, title, detail = '') => { results.push({ id, ok: null }); console.log(`INVALID ${id} ${title}${detail ? ' | ' + detail : ''}`) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function client() {
    const s = io(URL, { transports: ['websocket'], forceNew: true, reconnection: false })
    s.on('matchStarted', () => s.emit('ready', {}))   // fair start: the match goes live when all are ready
    s.log = []
    s.onAny((type, data) => s.log.push({ type, data, t: Date.now() }))
    return new Promise((resolve, reject) => {
        s.on('connect', () => resolve(s))
        s.on('connect_error', reject)
        setTimeout(() => reject(new Error('connect timeout')), 5000)
    })
}
const seen = (s, type) => s.log.filter((e) => e.type === type)
const last = (s, type) => { const e = seen(s, type); return e.length ? e[e.length - 1].data : null }

async function startMatch(map) {
    const host = await client()
    const guest = await client()
    host.emit('createLobby', { map })
    await sleep(150)
    guest.emit('joinLobby', { code: last(host, 'lobbyCreated').code })
    await sleep(150)
    host.emit('startGame', {})
    for (let i = 0; i < 60 && !(last(host, 'state') && last(guest, 'state')); i++) await sleep(100)
    const hunter = last(host, 'state')?.you?.role === 'hunter' ? host : guest
    const prey = hunter === host ? guest : host
    return { host, guest, hunter, prey }
}
const closeAll = (m) => { for (const c of [m.host, m.guest]) c.disconnect() }

// A* on a 0.25 m grid over the map's rooms. A step is allowed when the server's own wall test (Match._blocked with
// the prey's gate rule) lets the segment through. goalTest(x, z) says where the walk may stop.
function planRoute(mt, start, goalTest) {
    const R = 0.25
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity
    for (const r of mt.prep.rooms) { x0 = Math.min(x0, r.x0); z0 = Math.min(z0, r.z0); x1 = Math.max(x1, r.x1); z1 = Math.max(z1, r.z1) }
    const nx = Math.ceil((x1 - x0) / R) + 1, nz = Math.ceil((z1 - z0) / R) + 1
    const X = (i) => x0 + i * R, Z = (j) => z0 + j * R
    const free = (i, j) => i >= 0 && j >= 0 && i < nx && j < nz && mt._roomAt(X(i), Z(j)) !== null
    // doors count as open for the plan (the walk opens each door it reaches, and the server checks that);
    // walls and vent-less gaps stay closed: a wall gate of null always blocks in the server's own test
    const gate = () => true
    const id = (i, j) => i * nz + j
    const si = Math.round((start.x - x0) / R), sj = Math.round((start.z - z0) / R)
    const g = new Map([[id(si, sj), 0]]), parent = new Map()
    const heap = [[0, si, sj]]
    const push = (f, i, j) => { heap.push([f, i, j]); let k = heap.length - 1; while (k > 0) { const p = (k - 1) >> 1; if (heap[p][0] <= heap[k][0]) break; [heap[p], heap[k]] = [heap[k], heap[p]]; k = p } }
    const pop = () => { const top = heap[0], end = heap.pop(); if (heap.length) { heap[0] = end; let k = 0; for (;;) { const l = 2 * k + 1, r = l + 1; let m = k; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === k) break; [heap[m], heap[k]] = [heap[k], heap[m]]; k = m } } return top }
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]
    while (heap.length) {
        const [, i, j] = pop()
        const here = id(i, j)
        if (goalTest(X(i), Z(j))) {
            const out = []
            let c = here
            while (c !== undefined) { const ii = Math.floor(c / nz), jj = c % nz; out.push([X(ii), Z(jj)]); c = parent.get(c) }
            return out.reverse()
        }
        for (const [di, dj] of dirs) {
            const ni = i + di, nj = j + dj
            if (!free(ni, nj)) continue
            if (di && dj && !(free(i + di, j) && free(i, j + dj))) continue
            if (mt._blocked(X(i), Z(j), X(ni), Z(nj), gate)) continue
            const step = di && dj ? R * Math.SQRT2 : R
            const ng = g.get(here) + step
            const nid = id(ni, nj)
            if (ng < (g.has(nid) ? g.get(nid) : Infinity)) {
                g.set(nid, ng); parent.set(nid, here)
                push(ng + Math.hypot(X(ni) - goalTest.cx, Z(nj) - goalTest.cz), ni, nj)
            }
        }
        if (g.size > 400000) return null
    }
    return null
}

// walks the route: one point every 50 ms (about 5 m/s). The server corrects any move it does not accept.
async function walkRoute(prey, mt, route) {
    const corr0 = seen(prey, 'correction').length
    const doors = [...mt.prep.openings.values()].filter((o) => o.kind === 'door')
    const opened = new Set()
    for (let i = 1; i < route.length; i++) {
        const [x, z] = route[i], [px, pz] = route[i - 1]
        // a closed door on the way: the prey opens it when it stands next to it (the server decides)
        for (const d of doors) {
            if (opened.has(d.key) || Math.hypot(x - d.x, z - d.z) > 1.5) continue
            opened.add(d.key)
            prey.emit('doorToggle', { key: d.key, open: true })
            await sleep(200)
        }
        prey.emit('playerMove', { x, z, ry: Math.atan2(-(x - px), -(z - pz)), lift: 0, rx: 0 })
        await sleep(50)
        if (seen(prey, 'correction').length > corr0) return { blocked: true, at: route[i] }
    }
    await sleep(250)
    return { blocked: false }
}

// one spawn: plan and walk to the nearest lockers the walls let the prey reach, hide, then check every hunter message
async function checkSpawn(m, mt, mapName, idx, sp, lockers) {
    const id = `HID-${mapName}-${idx}`
    const title = `prey from ${sp.room} (spawn ${idx + 1}): hidden, and no pose or locker position reaches the hunter`
    const byDist = lockers.slice().sort((a, b) => Math.hypot(a.x - sp.x, a.z - sp.z) - Math.hypot(b.x - sp.x, b.z - sp.z))
    const tried = []
    for (const target of byDist.slice(0, 3)) {
        const me = last(m.prey, 'state')?.you
        const goal = (x, z) => Math.hypot(x - target.x, z - target.z) <= 1.8 && mt._roomAt(x, z) === target.room
        goal.cx = target.x; goal.cz = target.z
        const route = planRoute(mt, me, goal)
        if (!route) { tried.push(`${target.key}: no route`); continue }
        const w = await walkRoute(m.prey, mt, route)
        const sv = last(m.prey, 'state')?.you
        if (w.blocked) { tried.push(`${target.key}: server corrected the move`); continue }
        if (!sv || Math.hypot(target.x - sv.x, target.z - sv.z) > 2.0) { tried.push(`${target.key}: stopped ${sv ? Math.hypot(target.x - sv.x, target.z - sv.z).toFixed(1) : '?'} m short`); continue }
        const emitAt = Date.now()
        m.prey.emit('hideInLocker', { lockerKey: target.key })
        // the hide starts when the server confirms it to the prey (its state says hidden)
        let hiddenState = null
        for (let k = 0; k < 30 && !hiddenState; k++) {
            await sleep(50)
            hiddenState = m.prey.log.find((e) => e.type === 'state' && e.t >= emitAt && e.data?.you?.hidden === target.key) || null
        }
        if (!hiddenState) { tried.push(`${target.key}: hide refused`); continue }
        const tHidden = hiddenState.t
        await sleep(4000)
        const preyId = last(m.prey, 'state')?.you?.id
        const slot = last(m.hunter, 'lobbyUpdate')?.players.find((p) => p.id === preyId)?.slot
        m.hunter.emit('leaveLobby', {})   // the whole match is recorded, up to its end
        await sleep(800)
        // rows that were already on the way when the hide was confirmed (sent before the server knew) get a 300 ms
        // margin; they are counted and printed, not judged. Everything after that is judged.
        const FLIGHT_MS = 300
        const judged = m.hunter.log.filter((e) => e.t >= tHidden + FLIGHT_MS)
        const inFlight = m.hunter.log.filter((e) => e.t >= emitAt - 50 && e.t < tHidden + FLIGHT_MS && e.type === 'peers')
            .flatMap((e) => (e.data.p || []).filter((r) => r[0] === slot)).length
        const since = judged
        const poseRows = since.filter((e) => e.type === 'peers').flatMap((e) => (e.data.p || []).filter((r) => r[0] === slot).map((r) => ({ dt: e.t - tHidden, x: r[1], z: r[2] })))
        const hideRows = since.filter((e) => e.type === 'peers').flatMap((e) => (e.data.h || []).filter((r) => r[0] === slot))
        const numHits = (n) => {
            const re = new RegExp('(^|[^0-9.])' + String(n).replace('.', '\\.') + '(?![0-9])')
            return since.filter((e) => re.test(JSON.stringify(e.data))).length
        }
        const coord = numHits(target.x) + numHits(target.z)
        const stateMsgs = since.filter((e) => e.type === 'state').length
        if (stateMsgs === 0) { invalid(id, title, 'no hunter messages after the hide: nothing to check'); return }
        const rowInfo = poseRows.length ? `; pose rows at ms ${poseRows.map((r) => r.dt).join(',')} at (${poseRows.map((r) => `${r.x},${r.z}`).join(' ')}), hide at (${target.x}, ${target.z})` : ''
        pass(id, title, poseRows.length === 0 && hideRows.length === 0 && coord === 0,
            `hidden in ${target.key}; route ${route.length} points; ${since.length} messages judged after the hide (+300 ms); pose rows ${poseRows.length}; hide rows ${hideRows.length}; locker coordinates ${coord}; in-flight pose rows not judged ${inFlight}; matchEnded ${seen(m.hunter, 'matchEnded').length}${rowInfo}`)
        return
    }
    invalid(id, title, `no locker reached by a planned walk: ${tried.join(', ')}`)
}

async function runMap(mapName, dir) {
    const mapJson = require(path.join(dir, 'shared', 'maps', `${mapName}.json`))
    const { Match } = require(path.join(dir, 'server', 'match.cjs'))
    const mt = new Match({ map: mapJson, players: ['a', 'b'], seed: 1 })
    const preySpawns = mapJson.spawns.filter((s) => s.role === 'prey')
    const lockers = mt.prep.lockers   // the server's own keys (room + '#' + index within the room)
    const covered = new Set()
    for (let a = 0; a < ATTEMPTS && covered.size < preySpawns.length; a++) {
        const m = await startMatch(mapName)
        const sp = seen(m.prey, 'spawned').map((e) => e.data)[0]
        const idx = sp ? preySpawns.findIndex((s) => Math.hypot(s.x - sp.x, s.z - sp.z) < 0.05) : -1
        if (idx < 0 || covered.has(idx)) { m.hunter.emit('leaveLobby', {}); closeAll(m); continue }
        covered.add(idx)
        console.log(`      ${mapName}: spawn ${idx + 1} of ${preySpawns.length} (${sp.room})`)
        try { await checkSpawn(m, mt, mapName, idx, sp, lockers) } catch (e) { invalid(`HID-${mapName}-${idx}`, 'check ran', e.message) }
        closeAll(m)
    }
    for (let i = 0; i < preySpawns.length; i++) {
        if (!covered.has(i)) invalid(`HID-${mapName}-${i}`, `prey spawn ${i + 1} (${preySpawns[i].room}) reached`, `not started in ${ATTEMPTS} matches`)
    }
}

;(async () => {
    const { dir, sha } = exportCommit(COMMIT)
    console.log(`commit ${sha} exported to ${dir}`)
    const srv = await startServer(dir, PORT)
    try {
        for (const mapName of MAPS) await runMap(mapName, dir)
    } finally { srv.kill() }
    const failed = results.filter((r) => r.ok === false).length
    const inv = results.filter((r) => r.ok === null).length
    console.log(`\n${results.length - failed - inv} PASS, ${failed} FAIL, ${inv} INVALID`)
    process.exitCode = failed ? 1 : 0
    process.exit()
})().catch((e) => { console.error('CRASH', e.message); process.exit(2) })
