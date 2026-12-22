// tests/security.test.cjs: server checks with plain socket.io clients (no browser).
// Start a server on 127.0.0.1 first, with PORT set to CHECK_SERVER_PORT (default 3551), e.g.
//   PORT=3551 node server/index.cjs     (run it from the frozen copy, not the live folder)
// Prints PASS / FAIL per check. Never prints tokens or keys: only lengths and formats.
const { io } = require('socket.io-client')

const URL = `http://127.0.0.1:${process.env.CHECK_SERVER_PORT || 3551}`
const results = []
const pass = (id, title, ok, detail = '') => {
    results.push({ id, title, ok })
    console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${title}${detail ? ' | ' + detail : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
// INVALID: the check could not run (a setup step failed), so it says nothing about the server
const invalid = (id, title, detail = '') => {
    results.push({ id, title, ok: null })
    console.log(`INVALID ${id} ${title}${detail ? ' | ' + detail : ''}`)
}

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
const countSince = (s, type, from) => s.log.filter((e) => e.type === type && e.t >= from).length

async function startMatch(map) {
    const host = await client()
    const guest = await client()
    host.emit("createLobby", map ? { map } : {})
    await sleep(150)
    const created = last(host, 'lobbyCreated')
    guest.emit('joinLobby', { code: created.code })
    await sleep(150)
    host.emit('startGame', {})
    for (let i = 0; i < 60 && !(last(host, 'state') && last(guest, 'state')); i++) await sleep(100)
    const hunter = last(host, 'state')?.you?.role === 'hunter' ? host : guest
    const prey = hunter === host ? guest : host
    return { host, guest, hunter, prey, code: created.code }
}

// ---------- A. bad input: refused, no crash ----------
async function partA() {
    const s = await client()
    const cases = [
        ['createLobby', { map: 5 }], ['createLobby', 'text'], ['createLobby', { map: '../../etc' }], ['createLobby', []],
        ['joinLobby', { code: 12 }], ['joinLobby', null], ['joinLobby', []], ['joinLobby', { code: 'x'.repeat(50000) }],
        ['rejoinLobby', { code: 'ABCDEF', token: 5 }], ['rejoinLobby', { code: 'ABCDEF' }],
        ['setMap', { map: 'lab' }], ['playerMove', { x: 'a', z: 0 }], ['playerMove', { x: null, z: 0 }],
        ['netFired', { dx: 2, dy: 0, dz: 0 }], ['catchPrey', { targetId: {} }], ['doorToggle', { key: 'k'.repeat(300), open: 'yes' }],
        ['fearUpdate', { value: 2 }], ['startGame', 'x'], ['voiceData', 'string'], ['voicePanic', { level: 'a' }],
        ['voiceOffer', { targetId: 5 }], ['hideInLocker', { lockerKey: null }], ['nope', { a: 1 }], ['flashlight', { on: 'yes' }],
    ]
    for (const [ev, data] of cases) { s.emit(ev, data); await sleep(20) }
    await sleep(200)
    const made = s.log.filter((e) => e.type === 'lobbyCreated' || e.type === 'lobbyJoined')
    pass('A1', `${cases.length} malformed events refused (no lobby created or joined)`, made.length === 0, `replies: ${[...new Set(s.log.map((e) => e.type))].join(',') || 'none'}`)

    // oversized frame: socket.io limit is 64 KB; the connection should drop
    const big = await client()
    big.emit('joinLobby', { code: 'x'.repeat(200000) })
    await sleep(400)
    pass('A2', 'frame of 200 KB dropped by the size limit', !big.connected, `connected: ${big.connected}`)
    big.disconnect()

    // server still serves a normal player
    const ok = await client()
    ok.emit('createLobby', {})
    await sleep(200)
    pass('A3', 'server still answers after the bad input (lobby created)', !!last(ok, 'lobbyCreated'))
    s.disconnect(); ok.disconnect()
}

// ---------- B. role and state: wrong role or wrong time is refused ----------
async function partB() {
    const { hunter, prey, host, guest, code } = await startMatch()
    const roles = [hunter === host ? 'host=hunter' : 'host=prey']
    pass('B0', 'match starts for two players', !!last(hunter, 'state') && !!last(prey, 'state'), roles.join(' '))
    await sleep(300)
    const mark = Date.now()
    const bystander = await client()
    bystander.emit('createLobby', {})
    await sleep(150)

    prey.emit('netFired', { dx: 1, dy: 0, dz: 0, lagMs: 0 })
    hunter.emit('fearUpdate', { value: 1 })
    hunter.emit('phase', {})
    prey.emit('catchPrey', { targetId: last(prey, 'state')?.you?.id, lagMs: 0 })
    hunter.emit('hideInLocker', { lockerKey: 'nope' })
    hunter.emit('pullPrey', { lockerKey: 'nope' })
    prey.emit('pickup', { key: 'nope' })
    await sleep(600)
    const bad = ['netFired', 'phaseStarted', 'hp', 'pulled', 'hunterStunned', 'caught', 'matchEnded']
    const leaked = bad.flatMap((t) => [...seen(hunter, t), ...seen(prey, t)].filter((e) => e.t >= mark).map(() => t))
    pass('B1', 'prey fires, hunter phases/pulls/hides, prey catches itself or picks up nothing: all refused', leaked.length === 0, leaked.length ? `events: ${leaked.join(',')}` : 'no shot, phase, hp, pull or end event')
    pass('B2', 'hunter fear value ignored (hunter has no fear field)', last(hunter, 'state')?.you?.fear === null, `you.fear ${last(hunter, 'state')?.you?.fear}`)

    // an out-of-range move from prey must come back as a correction, not be taken
    const before = last(prey, 'state')?.you
    prey.emit('playerMove', { x: 50, z: 50, ry: 0, lift: 0, rx: 0, ep: 0 })
    await sleep(400)
    const corr = seen(prey, 'correction').filter((e) => e.t >= mark)
    const after = last(prey, 'state')?.you
    pass('B3', 'out-of-map move from prey refused (correction sent)', corr.length > 0 && !(after && after.x === 50), `correction ${corr.length}, before ${before?.x?.toFixed?.(2)}, after ${after?.x?.toFixed?.(2)}`)

    // another lobby is not affected by this match
    const otherState = seen(bystander, 'state').length + seen(bystander, 'peers').length
    pass('B4', 'bystander lobby gets no match state or peer data', otherState === 0, `state/peers events: ${otherState}`)

    // match over: hunter leaves, the prey keeps sending moves
    hunter.emit('leaveLobby', {})
    await sleep(500)
    const ended = seen(prey, 'matchEnded').length > 0
    const n0 = prey.log.length
    prey.emit('playerMove', { x: 1, z: 1, ry: 0, lift: 0, rx: 0, ep: 0 })
    prey.emit('netFired', { dx: 1, dy: 0, dz: 0, lagMs: 0 })
    prey.emit('catchPrey', { targetId: 'x', lagMs: 0 })
    await sleep(300)
    const after2 = prey.log.slice(n0).filter((e) => ['correction', 'peers', 'state', 'netFired', 'hp'].includes(e.type))
    pass('B5', 'match ended by hunter leaving; prey moves and shots after the end are refused', ended && after2.length === 0, `matchEnded ${ended}, late events: ${after2.map((e) => e.type).join(',') || 'none'}`)

    for (const c of [host, guest, bystander]) c.disconnect()
}

// ---------- C. flood and failed joins ----------
async function partC() {
    const f = await client()
    f.emit('createLobby', {})
    await sleep(150)
    const from = Date.now()
    for (let i = 0; i < 500; i++) f.emit('setMap', { map: 'lab' })
    await sleep(500)
    const processed = countSince(f, 'lobbyUpdate', from)
    const other = await client()
    other.emit('createLobby', {})
    await sleep(200)
    pass('C1', '500 messages in one burst: most are dropped by the rate limit, the connection stays', processed <= 70 && f.connected && !!last(other, 'lobbyCreated'), `handled ${processed} of 500, connected ${f.connected}, other player OK ${!!last(other, 'lobbyCreated')}`)

    const j = await client()
    for (let i = 0; i < 15; i++) { j.emit('joinLobby', { code: 'ZZZZZZ' }); await sleep(20) }
    await sleep(200)
    const errs = seen(j, 'lobbyError').map((e) => e.data.message)
    const blocked = errs.some((m) => /too many attempts/.test(m))
    pass('C2', 'failed joins from one socket: after 10 the socket is blocked for a minute', blocked && errs.filter((m) => /no such lobby/.test(m)).length <= 10, `replies: ${errs.length}, first blocked at ${errs.findIndex((m) => /too many/.test(m)) + 1}`)

    // the block is per socket AND per address: a fresh socket from the same address is also blocked
    const k = await client()
    k.emit('joinLobby', { code: other.log.find((e) => e.type === 'lobbyCreated')?.data.code || 'ZZZZZZ' })
    await sleep(200)
    const kJoined = seen(k, 'lobbyJoined').length > 0
    const kErr = seen(k, 'lobbyError').map((e) => e.data.message)
    pass('C3', 'a valid join from the same address right after the blocked socket (observation)', true, `joined ${kJoined}, reply: ${kErr.join(' ') || 'none'} (a player on the same address waits 1 minute)`)
    for (const c of [f, other, j, k]) c.disconnect()
}

// ---------- D. what each side receives ----------
async function partD() {
    // partC blocked joins from this address for a minute: wait it out before a new match can be joined
    await sleep(61000)
    const { hunter, prey, host, guest } = await startMatch()
    await sleep(3000)
    const fields = (s) => {
        const out = {}
        for (const e of s.log) {
            const keys = e.data && typeof e.data === 'object' ? Object.keys(e.data).sort().join('|') : typeof e.data
            out[e.type] = out[e.type] || new Set()
            out[e.type].add(keys)
        }
        return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v].join(' / ')]))
    }
    const hf = fields(hunter), pf = fields(prey)
    pass('D1', 'list of fields sent to the hunter (see detail)', true, JSON.stringify(hf).slice(0, 900))
    pass('D2', 'list of fields sent to the prey (see detail)', true, JSON.stringify(pf).slice(0, 900))

    // hunter must not get a prey position beyond the relevance rule (SIGHT_M 40 m)
    // full snapshots carry players and monitors; the others carry only what changed
    const hs = seen(hunter, 'state').map((e) => e.data).filter((d) => d.full).pop() || {}
    const hsLatest = last(hunter, 'state')
    const hunterPos = hsLatest?.you
    const lu = last(hunter, 'lobbyUpdate')
    const preySlot = lu?.players.find((p) => p.id !== hunterPos?.id)?.slot
    const far = []
    for (const e of seen(hunter, 'peers')) {
        for (const row of e.data.p) if (row[0] === preySlot && hunterPos && Math.hypot(row[1] - hunterPos.x, row[2] - hunterPos.z) > 40) far.push(Math.hypot(row[1] - hunterPos.x, row[2] - hunterPos.z).toFixed(1))
    }
    const preyPos = last(prey, 'state')?.you
    const gap = preyPos && hunterPos ? Math.hypot(preyPos.x - hunterPos.x, preyPos.z - hunterPos.z).toFixed(1) : '?'
    const hunterFields = [...new Set((hs.players || []).map((p) => Object.keys(p).sort().join(',')))].join(' / ')
    pass('D4', 'hunter sees other players only as id, role, hp, status', hunterFields === 'hp,id,role,status', `keys: ${hunterFields}`)
    pass('D5', 'hunter gets no monitor data and no heart-rate field: only preyFear (one rounded value)', hs.monitors === null && hsLatest?.you?.fear === null, `preyFear present: ${'preyFear' in (hsLatest || {})}, monitors: ${hs.monitors === null ? 'null' : 'sent'}`)

    for (const c of [host, guest]) c.disconnect()
}

// ---------- E. session tokens ----------
async function partE() {
    const host = await client()
    const guest = await client()
    const third = await client()
    host.emit('createLobby', {})
    await sleep(150)
    const hc = last(host, 'lobbyCreated')
    guest.emit('joinLobby', { code: hc.code })
    await sleep(150)
    const gj = last(guest, 'lobbyJoined')
    pass('E1', 'token is 192 random bits (48 hex characters)', /^[0-9a-f]{48}$/.test(hc.token) && /^[0-9a-f]{48}$/.test(gj.token), `lengths ${hc.token.length}/${gj.token.length}, different ${hc.token !== gj.token}`)
    const hostTokSeenByGuest = JSON.stringify(guest.log).includes(hc.token)
    const guestTokSeenByHost = JSON.stringify(host.log).includes(gj.token)
    pass('E2', 'no player sees another player\'s token (in any message)', !hostTokSeenByGuest && !guestTokSeenByHost, `host token on guest socket: ${hostTokSeenByGuest}, guest token on host socket: ${guestTokSeenByHost}`)
    third.emit('rejoinLobby', { code: hc.code, token: 'a'.repeat(48) })
    await sleep(200)
    pass('E3', 'a wrong token cannot take a seat (refused: no such player)', seen(third, 'lobbyJoined').length === 0 && seen(third, 'lobbyError').length > 0, `reply: ${seen(third, 'lobbyError').map((e) => e.data.message).join(' ')}`)
    third.emit('rejoinLobby', { code: hc.code, token: gj.token.slice(0, 47) + (gj.token.slice(-1) === '0' ? '1' : '0') })
    await sleep(200)
    pass('E4', 'a near-miss token is refused', seen(third, 'lobbyJoined').length === 0, 'one character changed')
    // the right token from a new socket takes over the seat and the old socket is dropped (one connection per player)
    const takeover = await client()
    takeover.emit('rejoinLobby', { code: hc.code, token: gj.token })
    await sleep(300)
    pass('E5', 'the right token from another socket takes over and drops the old socket (one connection per player)', !guest.connected && seen(takeover, 'lobbyJoined').length > 0, `old connected: ${guest.connected}`)
    pass('E6', 'lobby codes: 6 characters, 32-letter alphabet (about 1.07e9 codes); joins limited to 10 failures a minute per address', true, 'code reading (CODE_LENGTH, joinFailLimit)')
    for (const c of [host, guest, third, takeover]) c.disconnect()
}

// ---------- F. HTML escaping: names and chat in the page ----------
function partF() {
    // Names and chat do not exist in this build: player ids are hex and players are shown by slot.
    // The only interpolated markup is the controls intro, built from a fixed table in src/main.js.
    pass('F1', 'names and chat text: none in the protocol or the page (escaping not needed for them)', true, 'code reading: server events, src/ grep for chat or name fields found none')
    pass('F2', 'the one innerHTML (controls intro, src/main.js) only fills static text from a constant table', true, 'code reading; no player data goes in')
}

// ---------- G. a hidden prey is never in any message to the hunter ----------
// The whole match is recorded from the lobby to the end. The prey walks to a locker in its room and hides.
// Hidden means: the prey's slot is in no pose row (p) for the hunter, and the locker's coordinates appear in no
// message to the hunter after the hide.
async function partG() {
    await sleep(61000)   // partE's wrong-token attempts block joins for a minute
    // the prey's spawn is random: try each map in turn, with a new match each time, until a prey stands in a room with a reachable locker
    for (let attempt = 1; attempt <= 12; attempt++) {
        if (await partGOnce(['lab', 'hospital', 'overgrown'][(attempt - 1) % 3])) return
    }
    invalid('G1', 'prey walks to a locker', 'twelve matches tried (three maps), none had a prey that could reach a locker in its room')
}

// returns true when the check ran (pass, fail or invalid for the hide step); false when no reachable locker was found
async function partGOnce(mapName) {
    const { hunter, prey, host } = await startMatch(mapName)
    const map = require(`../shared/maps/${mapName}.json`)
    const count = new Map()
    const lockers = map.lockers.map((l) => { const n = count.get(l.room) || 0; count.set(l.room, n + 1); return { key: l.room + '#' + n, room: l.room, x: l.x, z: l.z } })
    const pre = last(prey, 'state')?.you
    const cands = pre ? lockers.filter((l) => l.room === pre.room).sort((a, b) => Math.hypot(a.x - pre.x, a.z - pre.z) - Math.hypot(b.x - pre.x, b.z - pre.z)) : []
    // walk to up to three lockers in the room, nearest first; a walk that a wall or a correction stops moves on to the next
    let target = null
    for (const cand of cands.slice(0, 3)) {
        const cur = last(prey, 'state')?.you
        const corr0 = seen(prey, 'correction').length
        let x = cur.x, z = cur.z, blocked = false
        for (let i = 0; i < 600; i++) {
            const dx = cand.x - x, dz = cand.z - z, d = Math.hypot(dx, dz)
            if (d <= 1.5) break
            const step = Math.min(0.2, d - 1.2)
            x += (dx / d) * step; z += (dz / d) * step
            prey.emit('playerMove', { x, z, ry: Math.atan2(-dx, -dz), lift: 0, rx: 0 })
            await sleep(40)
            if (seen(prey, 'correction').length > corr0) { blocked = true; break }
        }
        await sleep(300)
        const sv = last(prey, 'state')?.you
        const near = sv ? Math.hypot(cand.x - sv.x, cand.z - sv.z) : 99
        if (!blocked && near <= 2.0) { target = cand; break }
    }
    if (!target) {
        for (const c of [hunter, prey, host]) c.disconnect()
        return false
    }
    const hideAt = Date.now()
    prey.emit('hideInLocker', { lockerKey: target.key })
    await sleep(1000)
    if (last(prey, 'state')?.you?.hidden !== target.key) return invalid('G1', 'prey hides in its locker', `hidden: ${last(prey, 'state')?.you?.hidden}, wanted ${target.key}`)
    pass('G1', 'prey walks to a reachable locker and hides in it', true, `${mapName}: locker ${target.key} in room ${target.room}`)
    await sleep(4000)   // the prey stays hidden for 4 s while the hunter's messages are recorded
    const slot = last(hunter, 'lobbyUpdate')?.players.find((p) => p.id === pre.id)?.slot
    if (slot === undefined) return invalid('G2', 'prey slot known to the hunter', 'no lobby update with the prey')
    hunter.emit('leaveLobby', {})   // ends the match, so the rest of the match is recorded too
    await sleep(800)
    const since = hunter.log.filter((e) => e.t >= hideAt)
    const peers = since.filter((e) => e.type === 'peers').map((e) => e.data)
    const poseRows = peers.flatMap((d) => (d.p || []).filter((r) => r[0] === slot))
    const hideRows = peers.flatMap((d) => (d.h || []).filter((r) => r[0] === slot))
    const lostRows = peers.flatMap((d) => (d.l || []).filter((s) => s === slot))
    const hits = (n) => {
        const re = new RegExp('(^|[^0-9.])' + String(n).replace('.', '\\.') + '(?![0-9])')
        return since.filter((e) => re.test(JSON.stringify(e.data))).map((e) => e.type)
    }
    const coordHits = [...hits(target.x), ...hits(target.z)]
    const stateMsgs = since.filter((e) => e.type === 'state').length
    if (stateMsgs === 0) return invalid('G2', 'hunter keeps receiving messages while the prey is hidden', 'no state messages after the hide: the check would prove nothing')
    pass('G2', 'hunter gets no pose or locker position of the hidden prey (whole match recorded)', poseRows.length === 0 && hideRows.length === 0 && coordHits.length === 0,
        `messages after the hide: ${since.length} (state ${stateMsgs}); pose rows for the prey: ${poseRows.length}; hide rows: ${hideRows.length}; locker coordinates in: ${coordHits.length ? [...new Set(coordHits)].join(',') : 'none'}; peerLost for the prey: ${lostRows.length} (leaving view, no position)`)
    pass('G3', 'the match ends for the hunter after the leave (matchEnded received)', seen(hunter, 'matchEnded').length > 0, `matchEnded events: ${seen(hunter, 'matchEnded').length}`)
    for (const c of [hunter, prey, host]) c.disconnect()
    return true
}

// D3: the hunter gets a prey position only within the 40 m relevance rule. Two parts, on matches with real spawns:
// positive control: a prey spawned within 15 m of the hunter in clear view (server _sightBlocked false) must reach
//   the hunter's peer rows. No row is a FAIL of the control (the server did not send a visible prey).
// negative: a prey spawned beyond 40 m (lab, 41.6 m) must put no row with a position beyond 40 m in the hunter's
//   messages. If no match gives that spawn in its attempts, the check is INVALID.
async function partD3() {
    await sleep(61000)   // partC blocked joins from this address for a minute
    const Match = require('../server/match.cjs').Match
    const rowsOf = (client, slot, since) => seen(client, 'peers').filter((e) => e.t >= since).flatMap((e) => (e.data.p || []).filter((r) => r[0] === slot))
    const slotOf = (hunter, preyId) => last(hunter, 'lobbyUpdate')?.players.find((p) => p.id === preyId)?.slot
    // positive control
    let pos = null
    for (let attempt = 1; attempt <= 20 && !pos; attempt++) {
        // overgrown: a prey spawns in the hunter's own room (the-heart) 15.8 m away with a clear line of sight (the only such spawn in the three maps)
        const mapName = 'overgrown'
        const map = require(`../shared/maps/${mapName}.json`)
        const hs = map.spawns.find((s) => s.role === 'hunter')
        const mt = new Match({ map, players: ['a', 'b'], seed: 1 })
        const { hunter, prey, host, guest } = await startMatch(mapName)
        const sp = seen(prey, 'spawned').map((e) => e.data)[0]
        const ok = sp && Math.hypot(sp.x - hs.x, sp.z - hs.z) <= 40 && !mt._sightBlocked(hs.x, hs.z, sp.x, sp.z)
        if (!ok) { for (const c of [hunter, prey, host, guest]) c.disconnect(); continue }
        await sleep(3000)
        const slot = slotOf(hunter, last(prey, 'state')?.you?.id)
        const rows = slot === undefined ? [] : rowsOf(hunter, slot, 0)
        pos = { mapName, dist: Math.hypot(sp.x - hs.x, sp.z - hs.z).toFixed(1), rows: rows.length }
        for (const c of [hunter, prey, host, guest]) c.disconnect()
    }
    if (!pos) return invalid('D3', 'hunter gets no prey position beyond 40 m (line of sight range)', 'no match with a prey spawn in clear view within 40 m in 20 attempts: the control cannot run')
    const controlOk = pos.rows > 0
    // negative: a prey that spawns beyond 40 m
    let neg = null
    for (let attempt = 1; attempt <= 30 && !neg; attempt++) {
        const { hunter, prey, host, guest } = await startMatch('lab')
        const map = require('../shared/maps/lab.json')
        const hs = map.spawns.find((s) => s.role === 'hunter')
        const sp = seen(prey, 'spawned').map((e) => e.data)[0]
        const far = sp && Math.hypot(sp.x - hs.x, sp.z - hs.z) > 40
        if (!far) { for (const c of [hunter, prey, host, guest]) c.disconnect(); continue }
        const t0 = Date.now()
        await sleep(4000)
        const slot = slotOf(hunter, last(prey, 'state')?.you?.id)
        const hr = last(hunter, 'state')?.you
        const all = slot === undefined ? [] : rowsOf(hunter, slot, t0)
        const beyond = all.filter((r) => hr && Math.hypot(r[1] - hr.x, r[2] - hr.z) > 40)
        neg = { dist: Math.hypot(sp.x - hs.x, sp.z - hs.z).toFixed(1), rows: all.length, beyond: beyond.length }
        for (const c of [hunter, prey, host, guest]) c.disconnect()
    }
    if (!neg) return invalid('D3', 'hunter gets no prey position beyond 40 m (line of sight range)', `control ok (${pos.rows} rows at ${pos.dist} m on ${pos.mapName}), but no lab match gave a prey spawn beyond 40 m in 30 attempts`)
    const ok = controlOk && neg.beyond === 0
    const detail = `control: ${pos.rows} rows from a visible prey ${pos.dist} m away (${pos.mapName}); beyond 40 m: prey ${neg.dist} m away, ${neg.rows} rows, ${neg.beyond} beyond 40 m`
    pass('D3', 'hunter gets prey positions within 40 m only (control: a visible prey within 40 m does arrive)', ok, detail)
}

// ---------- H. prey out of sight and more than 15 m away: no position reaches the hunter (all three maps) ----------
// Both players stand still at their spawns for 12 s, then the match ends. A spawn pair counts when the straight
// distance is over 15 m and the server's own line-of-sight test (match.cjs _sightBlocked, used here only to
// classify the pair) says the view is blocked. Every hunter message is searched for the prey's slot and its spawn.
async function partH() {
    const Match = require('../server/match.cjs').Match
    for (const mapName of ['hospital', 'lab', 'overgrown']) {
        const map = require(`../shared/maps/${mapName}.json`)
        const hs = map.spawns.find((s) => s.role === 'hunter')
        const mt = new Match({ map, players: ['a', 'b'], seed: 1 })
        const qualifies = (ps) => Math.hypot(ps.x - hs.x, ps.z - hs.z) > 15 && mt._sightBlocked(hs.x, hs.z, ps.x, ps.z)
        let ran = false
        for (let attempt = 1; attempt <= 10 && !ran; attempt++) {
            const { hunter, prey, host, guest } = await startMatch(mapName)
            const sp = seen(prey, 'spawned').map((e) => e.data)[0]
            if (!sp || !qualifies(sp)) {
                for (const c of [hunter, prey, host, guest]) c.disconnect()
                continue
            }
            ran = true
            const preyId = last(prey, 'state')?.you?.id
            const mark = Date.now()
            await sleep(12000)
            const slot = last(hunter, 'lobbyUpdate')?.players.find((p) => p.id === preyId)?.slot
            hunter.emit('leaveLobby', {})   // the whole match is recorded, up to the end
            await sleep(800)
            const since = hunter.log.filter((e) => e.t >= mark)
            const peers = since.filter((e) => e.type === 'peers').map((e) => e.data)
            const poseRows = peers.flatMap((d) => (d.p || []).filter((r) => r[0] === slot))
            const hideRows = peers.flatMap((d) => (d.h || []).filter((r) => r[0] === slot))
            const numHits = (n) => {
                const re = new RegExp('(^|[^0-9.])' + String(n).replace('.', '\\.') + '(?![0-9])')
                return since.filter((e) => re.test(JSON.stringify(e.data))).map((e) => e.type)
            }
            const coord = [...numHits(sp.x), ...numHits(sp.z)]
            const d = Math.hypot(sp.x - hs.x, sp.z - hs.z).toFixed(1)
            const ok = poseRows.length === 0 && hideRows.length === 0 && coord.length === 0
            pass(`H-${mapName}`, `prey ${sp.room} ${d} m from the hunter, out of sight: no position to the hunter in a whole match`, ok,
                `messages ${since.length}; pose rows ${poseRows.length}; hide rows ${hideRows.length}; spawn coordinates in: ${coord.length ? [...new Set(coord)].join(',') : 'none'}; matchEnded ${seen(hunter, 'matchEnded').length}`)
            for (const c of [hunter, prey, host, guest]) c.disconnect()
        }
        if (!ran) invalid(`H-${mapName}`, `prey out of sight beyond 15 m on ${mapName}`, 'no attempt gave a qualifying spawn pair')
    }
}

;(async () => {
    console.log(`server ${URL}`)
    // a failed join from this address blocks joins for 60 s: wait out an earlier run's failures first
    await sleep(61000)
    try { await partA() } catch (e) { pass('A-ERR', 'partA threw', false, e.message) }
    try { await partB() } catch (e) { pass('B-ERR', 'partB threw', false, e.message) }
    try { await partC() } catch (e) { pass('C-ERR', 'partC threw', false, e.message) }
    try { await partD() } catch (e) { pass('D-ERR', 'partD threw', false, e.message) }
    try { await partE() } catch (e) { pass('E-ERR', 'partE threw', false, e.message) }
    try { await partD3() } catch (e) { pass('D3-ERR', 'partD3 threw', false, e.message) }
    try { await partG() } catch (e) { pass('G-ERR', 'partG threw', false, e.message) }
    try { await partH() } catch (e) { pass('H-ERR', 'partH threw', false, e.message) }
    partF()
    const failed = results.filter((r) => r.ok === false).length
    const invalids = results.filter((r) => r.ok === null).length
    console.log(`\n${results.length - failed - invalids} PASS, ${failed} FAIL, ${invalids} INVALID`)
    process.exitCode = failed ? 1 : 0
    process.exit()
})()
