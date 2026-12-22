// tests/exit-random.test.cjs: the exit is drawn from three rooms, each about equally, and never a start room.
// Server only (no browser): Match from a clean export of one commit (HH_COMMIT, default HEAD), seeds 1..N.
//   HH_COMMIT  commit to test (default HEAD)
//   HH_RUNS    matches per map (default 300)
// PASS needs, per map: every one of the map's exits chosen at least 20% of the runs, and no exit in a start room.
const path = require('path')
const { exportCommit } = require('./helpers/export-server.cjs')

const COMMIT = process.env.HH_COMMIT || 'HEAD'
const RUNS = Number(process.env.HH_RUNS || 300)
const { dir, sha } = exportCommit(COMMIT)
console.log(`commit ${sha} exported to ${dir}`)
const { Match } = require(path.join(dir, 'server', 'match.cjs'))
const fs = require('fs')

let failed = 0
for (const name of ['hospital', 'lab', 'overgrown']) {
    const map = JSON.parse(fs.readFileSync(path.join(dir, 'shared', 'maps', name + '.json'), 'utf8'))
    const exits = map.exits ? map.exits.slice() : null
    const count = new Map()
    let inStartRoom = 0, errors = 0
    for (let seed = 1; seed <= RUNS; seed++) {
        const ids = ['a', 'b', 'c']
        let m
        try {
            m = new Match({ map, players: ids, hunterId: 'a', seed })
            m.start(1000)
        } catch (e) { errors++; continue }
        const room = m.exit.room
        count.set(room, (count.get(room) || 0) + 1)
        const startRooms = [...m.players.values()].map((p) => p.room)
        if (startRooms.includes(room)) inStartRoom++
    }
    const chosen = [...count.keys()]
    const shares = chosen.map((r) => `${r} ${(100 * count.get(r) / RUNS).toFixed(1)}%`).join(', ')
    const allThree = exits && exits.length >= 3 ? exits.length : 3
    const low = [...(exits || [])].filter((r) => (count.get(r) || 0) / RUNS < 0.2)
    const ok = errors === 0 && inStartRoom === 0 && chosen.length === allThree && low.length === 0
    if (!ok) failed++
    console.log(`${ok ? 'PASS' : 'FAIL'} EXIT-${name} ${RUNS} matches: exits chosen ${shares || 'none'}; exits below 20%: ${low.length ? low.join(',') : 'none'}; matches with exit in a start room ${inStartRoom}; errors ${errors}`)
}
process.exitCode = failed ? 1 : 0
