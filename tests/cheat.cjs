// tests/cheat.cjs — cheaters against the speed rules, in simulated time (no sockets, no load).
// LOBBIES lobbies of 8 (one hunter, seven prey). Prey p1 is the cheater; the others are honest walkers
// (tests/helpers/honest-walk.cjs). Moves go through the same delay and bunching as the soak.
// Per kind: how far the cheater got in SECS compared with honest prey in the same lobby, and corrections.
//   LOBBIES=20 SECS=30 DELAY=300 BUNCH=100 KINDS=honest,fast1.3,fast1.5,fast2,teleport,wall,stale,future node tests/cheat.cjs
const { Match } = require('../server/match.cjs')
const { HonestWalker, cheatFor: specOf, KIND } = require('./helpers/honest-walk.cjs')
const MAP = require('../shared/maps/hospital.json')

const LOBBIES = Number(process.env.LOBBIES || 20)
const SECS = Number(process.env.SECS || 30)
const DELAY = Number(process.env.DELAY || 0)
const BUNCH = Number(process.env.BUNCH || 0)
const KINDS = (process.env.KINDS || 'honest,fast1.3,fast1.5,fast2,teleport,wall,stale,future').split(',')
const T0 = 100000

function runLobby(kind, index) {
    const spec = specOf(kind)
    let seed = 1000 + index * 7919
    const rng = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x80000000)
    const ids = Array.from({ length: 8 }, (_, i) => 'p' + i)
    const m = new Match({ map: MAP, players: ids, hunterId: 'p0', seed: index + 3 })
    m.start(T0)
    const cheaterId = 'p1'
    const walkers = ids.map((id) => {
        const p = m.players.get(id)
        const cheat = id === cheaterId ? spec.cheat : null
        return { id, role: p.role, w: new HonestWalker(m, MAP, p.role, { x: p.x, z: p.z }, rng, cheat), epoch: 0, dist: 0, corr: 0, lastSend: 0 }
    })
    const queue = []
    const sendAt = {}
    let end = null
    const step = 50
    for (let t = T0 + step; t <= T0 + SECS * 1000; t += step) {
        // honest fear is the server-known fear (the same sources the server counts): no random claims
        if ((t - T0) % 2000 === 0) for (const c of walkers) if (c.role === 'prey') {
            const v = process.env.FEAR_MODE === 'random' ? rng() * 0.5 : m.players.get(c.id).boost
            c.w.fear = v
            m.setFear(c.id, v, t)
        }
        for (const c of walkers) if (c.id === cheaterId && spec.claimFear !== undefined) { c.w.fear = spec.claimFear; m.setFear(c.id, spec.claimFear, t) }
        for (const c of walkers) {
            const pos = c.w.step(t)
            let epoch = c.epoch
            if (c.id === cheaterId && spec.epoch === 'stale') epoch = 0
            if (c.id === cheaterId && spec.epoch === 'future') epoch = 1e6
            let at = t + DELAY
            if (BUNCH) at = Math.ceil(at / BUNCH) * BUNCH
            at = Math.max(at, sendAt[c.id] || 0)
            sendAt[c.id] = at
            const data = { x: pos.x, z: pos.z, ry: pos.ry, lift: pos.lift, rx: pos.rx, ep: epoch }
            if (c.id === cheaterId && spec.noReportDash) data.dash = 0
            queue.push({ at, c, data })
        }
        queue.sort((a, b) => a.at - b.at)
        while (queue.length && queue[0].at <= t) {
            const q = queue.shift()
            const p = m.players.get(q.c.id)
            const bx = p.x
            const bz = p.z
            const evs = m.move(q.c.id, q.data, q.at)
            const corr = evs.find((e) => e.type === 'correction')
            if (corr) {
                q.c.corr++
                q.c.epoch = corr.ep ?? q.c.epoch
                q.c.w.adopt(corr.x, corr.z)
            } else {
                q.c.dist += Math.hypot(p.x - bx, p.z - bz)
            }
        }
        m.tick(t)
    }
    return walkers
}

const out = {}
for (const kind of KINDS) {
    let cheatDist = 0
    let honestDist = 0
    let honestN = 0
    let cheatCorr = 0
    let honestCorr = 0
    for (let i = 0; i < LOBBIES; i++) {
        const ws = runLobby(kind, i)
        for (const c of ws) {
            if (c.role !== 'prey') continue
            if (c.id === 'p1') { cheatDist += c.dist; cheatCorr += c.corr }
            else { honestDist += c.dist; honestCorr += c.corr; honestN++ }
        }
    }
    const cheatMean = cheatDist / LOBBIES
    const honestMean = honestDist / honestN
    out[kind] = {
        cheaterMetresPerRun: +cheatMean.toFixed(1),
        honestMetresPerRun: +honestMean.toFixed(1),
        ratioToHonest: +(cheatMean / honestMean).toFixed(3),
        aheadMetres: +(cheatMean - honestMean).toFixed(1),
        cheaterCorrectionsPerRunPerMin: +(cheatCorr / LOBBIES / (SECS / 60)).toFixed(2),
        honestCorrectionsTotal: honestCorr,
    }
}
console.log(JSON.stringify({ lobbies: LOBBIES, secs: SECS, delayMs: DELAY, bunchMs: BUNCH, results: out }, null, 2))
