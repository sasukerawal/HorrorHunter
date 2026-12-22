// tests/pickup-race.test.cjs: a first aid box taken by one prey disappears for everyone; two prey taking it in the
// same tick: only one gets it. Server only: Match from a clean export of one commit (HH_COMMIT, default HEAD).
const path = require('path')
const fs = require('fs')
const { exportCommit } = require('./helpers/export-server.cjs')

const COMMIT = process.env.HH_COMMIT || 'HEAD'
const { dir, sha } = exportCommit(COMMIT)
console.log(`commit ${sha} exported to ${dir}`)
const { Match } = require(path.join(dir, 'server', 'match.cjs'))
const map = JSON.parse(fs.readFileSync(path.join(dir, 'shared', 'maps', 'hospital.json'), 'utf8'))

let failed = 0
const report = (ok, id, text) => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${text}`) }

function setup() {
    const m = new Match({ map, players: ['hunter', 'p1', 'p2'], hunterId: 'hunter', seed: 11 })
    m.start(1000)
    const pk = m.pickups[0]
    for (const id of ['p1', 'p2']) {
        const p = m.players.get(id)
        p.x = pk.x; p.z = pk.z; p.room = pk.room
        p.hp = 1
        p.hidden = false
    }
    return { m, pk }
}

// 1) one prey takes it: the event goes to all, and a second try later gets nothing
{
    const { m, pk } = setup()
    const first = m.pickup('p1', pk.key, 2000)
    const taken = first.filter((e) => e.type === 'pickupTaken')
    const later = m.pickup('p2', pk.key, 2100)
    report(taken.length === 1 && m.players.get('p1').hp === 2 && later.length === 0 && m.pickups[0].taken,
        'PICKUP-ONE', `one prey takes the box: pickupTaken ${taken.length}, hp of taker ${m.players.get('p1').hp}, a later try gives ${later.length} events, box taken ${m.pickups[0].taken}`)
    // the removal goes to every player (scope all), not only to the taker
    report(taken.length === 1 && taken[0].to.scope === 'all', 'PICKUP-ALL', `pickupTaken goes to ${JSON.stringify(taken[0]?.to)} (all players)`)
}

// 2) two prey take it in the same tick: exactly one gets it
{
    const { m, pk } = setup()
    const a = m.pickup('p1', pk.key, 2000)
    const b = m.pickup('p2', pk.key, 2000)
    const takenEvents = [...a, ...b].filter((e) => e.type === 'pickupTaken')
    const healed = ['p1', 'p2'].filter((id) => m.players.get(id).hp === 2).length
    report(takenEvents.length === 1 && healed === 1 && b.length === 0,
        'PICKUP-RACE', `same tick: pickupTaken events ${takenEvents.length}, players healed ${healed}, second call events ${b.length}`)
}

process.exitCode = failed ? 1 : 0
