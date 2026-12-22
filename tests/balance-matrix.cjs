// tests/balance-matrix.cjs — runs the balance settings a to g for 1v1 and 1v3 at three hunter aim levels.
// Run: node tests/balance-matrix.cjs [matches per map, default 200] > matrix.jsonl
// Each line is one cell: hunter wins, median length, catches before and at the exit, hit rate, wins by map.
// Settings are loaded copies of server/match.cjs (see tests/balance.cjs). No rule is changed.
'use strict'

const B = require('./balance.cjs')

const MAPS = ['hospital', 'lab', 'overgrown']
const PER = Number(process.argv[2]) || 200
const SETTINGS = [
    ['a) as now', {}],
    ['b) calmNoise 1', { calmNoise: 1 }],
    ['c) minOpenMs 120000', { minOpenMs: 120000 }],
    ['d) holdMs 8000', { holdMs: 8000 }],
    ['e) b + d', { calmNoise: 1, holdMs: 8000 }],
    ['f) b + c', { calmNoise: 1, minOpenMs: 120000 }],
    ['g) calmBaseMs 12000', { calmMs: 12000 }],
]
const SKILLS = [
    ['25%', { aimSdDeg: 4, lead: 1 }],
    ['40%', { aimSdDeg: 1, lead: 1 }],
    ['max (~42%)', { aimSdDeg: 0.5, lead: 1, lagMs: 0 }],
]

const median = (a) => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y); return s[Math.floor(s.length / 2)] }

function summarise(rs) {
    const n = rs.length
    const before = rs.filter((r) => r.winner === 'hunter' && r.reason === 'preysDown' && r.exitOpen === null).length
    const atExit = rs.filter((r) => r.winner === 'hunter' && r.reason === 'preysDown' && r.exitOpen !== null).length
    const hits = rs.reduce((s, r) => s + r.hits, 0)
    const shots = rs.reduce((s, r) => s + r.shots, 0)
    return {
        hunterWin: Math.round(100 * rs.filter((r) => r.winner === 'hunter').length / n),
        medianS: Math.round(median(rs.map((r) => r.lengthMs)) / 1000),
        beforeExit: Math.round(100 * before / n),
        atExit: Math.round(100 * atExit / n),
        hitRate: shots ? Math.round(100 * hits / shots) : null,
    }
}

for (const players of [2, 4]) {
    for (const [skillName, skillOver] of SKILLS) {
        for (const [name, over] of SETTINGS) {
            const perMap = {}
            const all = []
            for (const map of MAPS) {
                perMap[map] = []
                for (let g = 0; g < PER; g++) {
                    const r = B.play(map, players, 1000 * players + g, over, { skill: 'good', skillOver })
                    perMap[map].push(r); all.push(r)
                }
            }
            const res = { setting: name, skill: skillName, players: players === 2 ? '1v1' : '1v3', ...summarise(all) }
            res.perMap = Object.fromEntries(MAPS.map((m) => [m, summarise(perMap[m]).hunterWin]))
            console.log(JSON.stringify(res))
        }
    }
}
