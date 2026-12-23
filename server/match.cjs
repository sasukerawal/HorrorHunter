// server/match.cjs — match rules for HorrorHunter. Pure and deterministic:
// no sockets, no timers, no Math.random. The caller passes the time in ms and
// every method returns events: { to, type, ...data }, where `to` is
// { scope: 'all' } | { scope: 'role', role: 'hunter' | 'prey' } | { scope: 'player', id }.
//
// Public API
//   new Match({ map, players, hunterId?, rand? | seed? })   2..8 unique ids; map must pass validateMap
//   Match.nextHunter(order, lastHunterId, rand?)            rematch rotation, returns the next id
//   start(now)                       roles, spawns, random exit
//   tick(now)                        timers, monitors, pulse, rattles, fear, end checks
//   move(id, { x, z, ry }, now)      validated move, or a 'correction' back to the server position
//   setFear(id, value, now)          no effect: fear comes from the server's heart (server/heart.cjs)
//   setDoor(id, doorKey, isOpen, now)
//   fire(id, { dx, dz, lagMs }, now) hunter net shot from the server-known position
//   catchPrey(id, targetId, now)     close-range catch
//   hide(id, lockerKey, now) / leaveLocker(id, now) / pullPrey(hunterId, lockerKey, now)
//   phase(id, now, from?)            prey phase: walls with a room behind them can be crossed while it lasts (shared/phase.js)
//   pickup(id, pickupKey, now)       health pickup, applied once
//   escape(id, now)                  prey escapes from the open exit room
//   noise(id, amount, now) / setDarkness(id, level, now)   no effect (kept so old pages do not break)
//   setAway(id, now) / resume(id, now) / leave(id, now)    connection state
//   snapshot(id)                     what that player may know, or null
//   isEnded() and .winner
// Bad input returns [] (or a 'denied' event to that player). It never throws.
'use strict'

const { validateMap, openingsOf, lockerFrame, createGraph, rectOf } = require('../shared/validate-map.cjs')
const FLOORS = require('../shared/floors.json')         // loud and quiet rooms; the client reads the same file
const PUBLIC = require('../shared/rules-public.json')   // numbers the client shows too (help overlay); one source
const PREY_BODY = require('../shared/prey-body.json')   // measured cat body; see the file
const HEART = require('./heart.cjs')
const PHASE = require('../shared/phase.js')             // which walls a phase can cross; the page uses the same file

// Every tunable lives here. Times are ms, distances metres, speeds m/s.
const RULES = Object.freeze({
    players: { min: 2, max: 8 },
    hp: 3,
    exit: {
        openAfterMs: PUBLIC.exit.openAfterMs,      // exit opens at 3:00 unless monitors open it sooner
        openCalmedCount: PUBLIC.exit.openCalmedCount,       // calming this many monitors opens the exit at once
        powerUpMs: 0,             // 1+: after that second monitor the exit takes this long to power up
        finalLimitMs: 90000,      // new, not in the current game: after opening, the hunter wins unless someone escaped
        minSpawnWalk: 12,         // the exit is picked from those this far (walking) from every start
        minOpenMs: 90000,         // the exit cannot open by monitors before this, so players are told when it is powering up
    },
    speed: {
        hunter: 5.0,              // same constants as src/player.js
        prey: 6.25,
        tolerance: 1.2,           // movement may run 20% over the limit on average (short bank: jitter)
        // a second, slower bank over about 10 s: the long-run average may run only 2% over the limit
        slowBank: { tolerance: 1.02, slackM: 1.5 },
        fearBoost: 0.15,          // prey speed rises by at most 15% with fear
        dashMultiplier: 2.5,      // client dash: 2.5x speed for 0.3 s, every 1.5 s
        dashSeconds: 0.3,
        dashCooldown: 1.5,
        bankSeconds: 0.25,        // burst allowance, in seconds of movement
        bankSlack: 0.6,           // metres, absorbs network jitter bursts
        lagM: 1.0,                // how far the accepted position may trail the client's reports before a correction
    },
    monitors: {
        calmRadius: 1.5,          // m, stand within this of a monitor in the same room
        stillMs: 400,            // must be still this long to calm it
        calmBaseMs: 8000,         // calming time at zero fear
        minRateFactor: 0.3,       // at full fear calming runs at 30% speed
        decayPerSec: 0.02,        // progress lost per second when nobody calms it
        keepProgress: 0,          // 1: progress is kept when the prey leaves (short bursts add up)
        calmNoise: 0,             // 1: while a monitor is being calmed the hunter hears a direction band
    },
    pulse: { rangeM: PUBLIC.pulse.rangeM, fearMin: PUBLIC.pulse.fearMin, intervalMs: 1000 },  // direction bands only
    floor: { loudRangeM: PUBLIC.floor.loudRangeM, stepMs: 400 },   // running on a loud floor: the hunter's pulse points there
    fear: {
        seenRangeM: 10,           // what the hunter sees: the cone and range of a sighting
        seenHalfFovDeg: 30,
    },
    // The prey's heart (server/heart.cjs). bpm follows a target: up half way in riseHalfS, down in fallHalfS.
    // Fear is (bpm - fearBase) / fearSpan, 0..1. Every number that moves the target is here, so people can tune it.
    heart: {
        restBpm: 65, minBpm: 60, maxBpm: 170,
        fearBase: 65, fearSpan: 95,
        riseHalfS: 1.5, fallHalfS: 8,
        distFullM: 2, distZeroM: 14, distMax: 45, wallFactor: 0.5,   // hunter distance: +45 at 2 m, 0 at 14 m, half behind a wall
        seenBoost: 25,                                                 // hunter sees the prey in the flashlight cone
        runBoost: 15, runAfterMs: 2000, runSpeedMps: 5.0, runStopMs: 400,   // running for more than 2 s
        darkBoost: 8,                                                  // in a room with a blackout
        lostBoost: 8,                                                  // per heart lost
        hitSpike: 30, scareSpike: 35, missSpike: 0, spikeHalfS: 4,     // a hit, a jump scare, a steady miss: decaying
        stillCalm: 5, stillAfterMs: 1000,                              // standing still
        lockerCalm: 10, lockerHunterM: 5,                              // in a locker (not with the hunter within 5 m)
        monitorCalm: 20, monitorCalmMs: 10000,                         // the prey that calmed a monitor, for 10 s
        beatTolMs: 130, pingTolMs: 80,                                 // a steady press: window around a beat
        steadyStreak: 3, steadyCut: 4, steadyMax: 35,                  // 3 good presses in a row lower the target by 4; at most 35 for the match
        steadyLockMs: 15000,                                           // then no steadying for 15 s; a miss has no penalty
        sendEveryMs: 2000, sendStepBpm: 3,                             // the prey's own heart is sent every 2 s or on 3 bpm
    },
    // A jump mirrors src/player.js (jumpSpeed, gravity). lift = height of the prey's feet above the floor, in whole cm.
    jump: (() => {
        const J = PREY_BODY.jump
        const flightMs = (2 * J.speedMs / J.gravity) * 1000
        const apexCm = Math.round((J.speedMs * J.speedMs) / (2 * J.gravity) * 100)
        // The most lift a jump can have at server time tMs since the server first saw it airborne. The server's
        // clock starts late by up to latencyMs, so the client's real jump may be that far ahead: take the highest
        // point of the parabola v*t - g*t^2/2 over [tMs, tMs + latencyMs], plus the margin while airborne. Past landing: 0.
        const boundCm = (tMs) => {
            const at = (ms) => { const t = Math.max(0, ms) / 1000; return J.speedMs * t - J.gravity * t * t / 2 }
            let best = Math.max(0, at(tMs), at(tMs + J.latencyMs))
            const apexMs = J.speedMs / J.gravity * 1000
            if (apexMs >= tMs && apexMs <= tMs + J.latencyMs) best = Math.max(best, at(apexMs))
            return best > 0 ? best * 100 + J.marginCm : 0   // after landing there is no margin to hover in
        }
        return { ...J, flightMs, apexCm, maxLiftCm: apexCm + J.marginCm, boundCm }
    })(),
    net: {
        rangeM: PUBLIC.net.rangeM,               // as in the current game
        cooldownMs: PUBLIC.net.cooldownMs,          // as in the current game; jitterMs lets a shot in slightly early
        rewindMs: 350,            // most lag the hit test will rewind: what the hunter saw, for connections up to about 200 ms
        preyRadiusM: 0.45,
        claimRadiusM: 0.7,        // a prey the hunter's page says it hit: a little forgiveness, walls and distance still count
        claimSlackM: 0.2,         // ...and this much above and below the body
        jumpEyeM: 1.3,            // most a jump lifts the hunter's eyes
        slowFactor: 1,           // OFF (1 = no slow). Not in the current game or the plan; 0.5 turns it on for tests.
        slowMs: 1500,             // ...for this long
        seenMs: 250,              // a claimed shot may use the drawn place of the prey: within what it walked in this time...
        seenMaxM: 1,              // ...and never more than this
        historyMs: 1000,          // position history kept for rewinding
        jitterMs: 50,             // network tolerance: a shot up to this early is accepted
        protectMs: 0,             // a shot prey cannot be caught for this long
        hpCost: 1,                // a hit costs this much HP (as in the current game: three hits catch)
        hunterEyeM: PREY_BODY.eyeM,
        bodyTopM: PREY_BODY.eyeM - PREY_BODY.earTopBelowEyeM + PREY_BODY.marginM,   // 0.855 m: drawn ears + hit margin
        ventTopM: PREY_BODY.ventTopM,      // a prey in a vent is 0.6 m high + the margin
    },
    // catch: the client catches at 1.0 m; 1.6 m accepts lag, checked on rewound positions
    catch: {
        rangeM: 1.6, cooldownMs: 1000, invulnMs: 1500, hpCost: 1,
        fov: 0.7,                 // the hunter must face the prey: cos of the angle, as CATCH_FOV in src/main.js
        fovSlack: 0.05,           // allowance for delay: the hunter's last turn may be a few frames old
    },
    lockers: {
        hideRangeM: 2.5,
        pullRangeM: 3.0,
        pullHpCost: 1,            // new, not in the current game
        rejectMs: 3000,           // a pulled prey cannot hide again for this long
        stunAfterPullMs: 1000,    // new, not in the current game: the hunter is stunned after a pull
        rattleFear: 0.5,          // frightened prey rattle their locker
        rattleIntervalMs: 1200,
        exitOffsetM: 0.8,         // where a prey lands when they come out
    },
    phase: {
        durationMs: 1500, cooldownMs: 10000,   // no fear requirement (owner-approved)
        finishMs: 400,            // after the phase: whoever is in a wall may still step out of it, then the server puts them out
        earlyMs: 250,             // uneven delay: a phase this early is accepted, but the next one is not earlier for it
        fromM: 2,                 // how far from the server's position the page may say the prey stands (reports are 50 ms apart)
    },
    stamina: { max: 100, phaseCost: 20, regenPerSec: 8 },   // as in src/player.js
    escape: { holdMs: 5000 },     // stay inside the open exit room this long; leaving resets it
    jumpscare: { rangeM: 2.4, fearMin: 0.55, stunMs: 2000, cooldownMs: 18000 },   // the prey's main defence at close range
    // Neutral defaults: no head start, no protection. Tuned later by tests/balance.cjs.
    start: { hunterWaitMs: 0, loadMs: 15000 },  // the hunter cannot move, shoot, catch or pull for this long; loading ends at goLive or loadMs after START
    pickups: { rangeM: 1.5, heal: 1 },
    door: { rangeM: 3 },
    away: { limitMs: 20000 },     // a disconnected player can resume within this time
    // Chase: starts when the hunter sees a prey within startRangeM; ends beyond endRangeM,
    // after lostMs without line of sight, or when the prey hides or goes. Sent to both for music.
    chase: { startRangeM: 12, endRangeM: 18, lostMs: 8000, halfFovDeg: 45 },
    // Decoy, breath and blackout: the features that answer fear. Every number here is for tuning after playing.
    decoy: { count: PUBLIC.decoy.count, rangeM: PUBLIC.decoy.rangeM, heardMs: PUBLIC.decoy.heardMs, minM: 0.3 },   // throws per match; reach; hunter's pulse time; a landing nearer than minM is refused   // throws per match; reach; how long the hunter's pulse points at the sound
    breath: { maxMs: 5000, minMs: 2500, fearFull: 1, recoveryMs: 8000, gaspRangeM: 12 },   // hold in a locker: at full fear only minMs
    blackout: { fearMin: 0.8, darkMs: 6000, fadeOutMs: 500, fadeInMs: 1000, cooldownMs: 45000, nearM: 6 },   // lamps of the prey's room
})

const BANDS = ['front', 'front-right', 'right', 'back-right', 'back', 'back-left', 'left', 'front-left']
const ALL = Object.freeze({ scope: 'all' })
const PREY = Object.freeze({ scope: 'role', role: 'prey' })
const to = (id) => ({ scope: 'player', id })
const ev = (target, type, data) => ({ to: target, type, ...data })

const fin = (v) => typeof v === 'number' && Number.isFinite(v)
const isNumber = fin
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))

function mulberry32(seed) {
    let a = seed >>> 0
    return () => {
        a = (a + 0x6d2b79f5) >>> 0
        let t = a
        t = Math.imul(t ^ (t >>> 15), t | 1)
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
}

function shuffle(list, rand) {
    for (let i = list.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1))
        const tmp = list[i]
        list[i] = list[j]
        list[j] = tmp
    }
    return list
}

// Wall pieces: every room edge, with door and vent openings cut out as gates.
// gate is null for solid wall, otherwise the opening key ('d3' or 'v1').
// glass: the piece is a wall of a glass room (map room.glass); sight passes it, reach does not.
// A piece shared with an ordinary room is glass when either side is glass.
function buildWalls(map, openings) {
    const pieces = []
    const seen = new Map()
    const add = (ax, az, bx, bz, gate, glass) => {
        const key = [ax, az, bx, bz, gate].map((v) => (typeof v === 'number' ? v.toFixed(3) : v)).join('|')
        if (seen.has(key)) { if (glass) seen.get(key).glass = true; return }
        const piece = { ax, az, bx, bz, gate, glass: glass === true }
        seen.set(key, piece)
        pieces.push(piece)
    }
    for (const room of map.rooms) {
        const b = rectOf(room)
        const edges = [
            { horiz: true, line: b.z0, lo: b.x0, hi: b.x1 },
            { horiz: true, line: b.z1, lo: b.x0, hi: b.x1 },
            { horiz: false, line: b.x0, lo: b.z0, hi: b.z1 },
            { horiz: false, line: b.x1, lo: b.z0, hi: b.z1 },
        ]
        for (const e of edges) {
            const glass = room.glass === true
            const seg = (a0, a1, gate) => (e.horiz ? add(a0, e.line, a1, e.line, gate, glass) : add(e.line, a0, e.line, a1, gate, glass))
            const cuts = openings
                .filter((o) => o.axis === (e.horiz ? 'x' : 'z') && Math.abs(o.line - e.line) < 1e-6)
                .map((o) => ({ key: o.key, lo: Math.max(o.lo, e.lo), hi: Math.min(o.hi, e.hi) }))
                .filter((c) => c.hi - c.lo > 1e-6)
                .sort((p, q) => p.lo - q.lo)
            let cur = e.lo
            for (const c of cuts) {
                if (c.lo > cur) seg(cur, c.lo, null)
                seg(c.lo, c.hi, c.key)
                cur = Math.max(cur, c.hi)
            }
            if (cur < e.hi) seg(cur, e.hi, null)
        }
    }
    return markGlassOverlap(pieces)
}

// A solid piece that partly lies along a glass piece (a ring's wall next to a glass room) is split: the part
// along the glass is glass too. Gates keep their own key.
function markGlassOverlap(pieces) {
    const out = []
    for (const p of pieces) {
        if (p.glass || p.gate !== null) { out.push(p); continue }
        const horiz = Math.abs(p.az - p.bz) < 1e-9
        const line = horiz ? p.az : p.ax
        const lo = horiz ? p.ax : p.az
        const hi = horiz ? p.bx : p.bz
        const along = (g) => (horiz ? [g.ax, g.bx] : [g.az, g.bz])
        const cuts = pieces
            .filter((g) => g.glass && (horiz ? Math.abs(g.az - g.bz) < 1e-9 && Math.abs(g.az - line) < 1e-6 : Math.abs(g.ax - g.bx) < 1e-9 && Math.abs(g.ax - line) < 1e-6))
            .map((g) => ({ lo: Math.max(lo, Math.min(...along(g))), hi: Math.min(hi, Math.max(...along(g))) }))
            .filter((c) => c.hi - c.lo > 1e-6)
            .sort((x, y) => x.lo - y.lo)
        const piece = (a0, a1, glass) => out.push(horiz
            ? { ax: a0, az: line, bx: a1, bz: line, gate: null, glass }
            : { ax: line, az: a0, bx: line, bz: a1, gate: null, glass })
        let cur = lo
        for (const c of cuts) {
            if (c.lo > cur + 1e-6) piece(cur, c.lo, false)
            const from = Math.max(cur, c.lo)
            if (c.hi > from + 1e-6) piece(from, c.hi, true)
            cur = Math.max(cur, c.hi)
        }
        if (cur < hi - 1e-6) piece(cur, hi, false)
    }
    return out
}

// Parameter t along A->B where it crosses C->D, or -1 when it does not
function crossT(ax, az, bx, bz, cx, cz, dx, dz) {
    const rx = bx - ax
    const rz = bz - az
    const sx = dx - cx
    const sz = dz - cz
    const den = rx * sz - rz * sx
    if (Math.abs(den) < 1e-12) return -1
    const qx = cx - ax
    const qz = cz - az
    const t = (qx * sz - qz * sx) / den
    const u = (qx * rz - qz * rx) / den
    if (t < -1e-9 || t > 1 + 1e-9 || u < -1e-9 || u > 1 + 1e-9) return -1
    return t
}

// Ray from (ox,oz) along unit (dx,dz) against a circle. Returns the distance, 0 when inside, -1 for a miss.
function rayCircle(ox, oz, dx, dz, cx, cz, r, maxT) {
    const fx = ox - cx
    const fz = oz - cz
    const b = fx * dx + fz * dz
    const c = fx * fx + fz * fz - r * r
    if (c <= 0) return 0
    const disc = b * b - c
    if (disc < 0) return -1
    const t = -b - Math.sqrt(disc)
    if (t < 0 || t > maxT) return -1
    return t
}

// Per-map data, built once and shared by every match on that map
const cache = new WeakMap()
function prepare(map) {
    if (cache.has(map)) return cache.get(map)
    const problems = validateMap(map)
    if (problems.length) throw new Error(`map is not valid: ${problems[0]}`)
    const openings = openingsOf(map)
    const prep = {
        mapId: map.id,
        rooms: map.rooms.map((r) => ({ id: r.id, x: r.x, z: r.z, ...rectOf(r) })),
        roomById: new Map(map.rooms.map((r) => [r.id, r])),
        openings: new Map(openings.map((o) => [o.key, o])),
        walls: buildWalls(map, openings),
        graph: createGraph(map),
        lockers: lockerKeys(map.lockers),
        monitors: map.monitors.map((m, i) => ({ key: 'm' + i, room: m.room, x: m.x, z: m.z })),
        pickups: map.pickups.map((p, i) => ({ key: 'p' + i, room: p.room, x: p.x, z: p.z })),
        hunterSpawn: map.spawns.find((s) => s.role === 'hunter'),
        preySpawns: map.spawns.filter((s) => s.role === 'prey'),
        exits: map.exits.slice(),
    }
    cache.set(map, prep)
    return prep
}

// Locker key: room + '#' + index within that room, e.g. 'reception#1'
function lockerKeys(lockers) {
    const count = new Map()
    return lockers.map((l) => {
        const n = count.get(l.room) || 0
        count.set(l.room, n + 1)
        return { key: l.room + '#' + n, room: l.room, x: l.x, z: l.z, ry: l.ry, frame: lockerFrame(l.ry) }
    })
}

function newPlayer(id) {
    return {
        id, role: null, hp: RULES.hp,
        x: 0, z: 0, ry: 0, room: null,
        bpm: RULES.heart.restBpm, fearAt: 0, spikeAmt: 0, spikeAt: 0,
        steadyCut: 0, steadyStreak: 0, steadyLockUntil: 0, steadyBeat: -1, beatNo: 0, lastBeatAt: 0, nextBeatAt: 0,
        runSince: null, monitorCalmUntil: 0, loudAt: -Infinity, heartSentAt: -Infinity, heartSentBpm: null,
        left: false, escaped: false, awayAt: null,
        stamina: RULES.stamina.max, escapeStart: null, jumpReadyAt: 0,
        hidden: null, phasingUntil: 0, phaseReadyAt: 0, phaseOutAt: null,
        netReadyAt: 0, catchReadyAt: 0, invulnUntil: 0, slowUntil: 0,
        stunnedUntil: 0, hideReadyAt: 0,
        bank: 0, bankAt: 0, bank10: 0, lastMoveAt: 0, lastDataT: 0, lastCorrAt: -1e9, epoch: 0,
        history: [],
        lift: 0,            // cm above the floor (jump)
        rx: 0,              // head pitch, whole degrees, clamped to +/-60
        airSince: null,     // server time the current jump began, null on the ground
        groundAt: -Infinity, // server time the prey last touched the ground
        decoys: RULES.decoy.count, // throws left
        breathUntil: 0,     // server time the current breath hold runs out (0: not holding)
        breathReadyAt: 0    // server time a new hold may start (recovery)
    }
}

// Corrections counted by reason. Off-line logging with HH_CORRECTION_LOG=1: reason and size only, no player data.
const CORRECTION_LOG = process.env.HH_CORRECTION_LOG === '1'
const correctionTally = Object.create(null)
function tallyCorrection(reason, metres) {
    correctionTally[reason] = (correctionTally[reason] || 0) + 1
    if (CORRECTION_LOG) console.log(`[correction] ${reason} ${metres.toFixed(2)} m`)
}

class Match {
    constructor(opts) {
        if (!opts || typeof opts !== 'object') throw new TypeError('Match needs an options object')
        this.prep = prepare(opts.map)
        const players = opts.players
        const { min, max } = RULES.players
        if (!Array.isArray(players) || players.length < min || players.length > max) {
            throw new RangeError(`a match needs ${min} to ${max} players`)
        }
        if (new Set(players).size !== players.length || players.some((id) => typeof id !== 'string' || id === '')) {
            throw new TypeError('player ids must be unique non-empty strings')
        }
        if (opts.hunterId !== undefined && !players.includes(opts.hunterId)) throw new RangeError('hunterId is not a player')
        this.rand = typeof opts.rand === 'function' ? opts.rand : mulberry32(fin(opts.seed) ? opts.seed : 1)
        this.order = players.slice()
        this.hunterOpt = opts.hunterId === undefined ? null : opts.hunterId
        this.players = new Map(players.map((id) => [id, newPlayer(id)]))
        this.doorOpen = new Set()
        this.watches = new Map()   // watcher id -> the living prey it watches (a player who is out)
        this.lockers = this.prep.lockers.map((l) => ({ ...l, occupant: null, rattleAt: -Infinity }))
        this.monitors = this.prep.monitors.map((m) => ({ ...m, progress: 0, calmed: false }))
        this.pickups = this.prep.pickups.map((p) => ({ ...p, taken: false }))
        this.started = false
        this.ended = false
        this.winner = null
        this.endReason = null
        this.hunterId = null
        this.exit = null
        this.startedAt = 0
        this.openAt = Infinity
        this.prevTick = 0
        this.lastNow = 0
        this.lastPulseAt = -Infinity
        this.dark = new Map()      // room -> server time its blackout ends
        this.hunterLit = true      // the hunter's flashlight: the cone of a sighting
        this.lastPulseBands = []
        this.decoy = null         // the last decoy landing: the hunter's pulse points there until heardMs
        this.blackoutReadyAt = 0
        this.chase = null
    }

    static nextHunter(order, lastHunterId, rand) {
        if (!Array.isArray(order) || order.length < 2) return null
        const r = typeof rand === 'function' ? rand : () => 0
        const i = order.indexOf(lastHunterId)
        if (i >= 0) return order[(i + 1) % order.length]
        return order[Math.floor(r() * order.length)]
    }

    isEnded() { return this.ended }

    // ─── helpers ───────────────────────────────────────────────

    _ready(now) {
        if (!fin(now)) return false
        if (now > this.lastNow) this.lastNow = now
        return true
    }

    _live() { return this.started && !this.ended }

    _player(id) { return typeof id === 'string' ? this.players.get(id) : undefined }

    _hunter() {
        for (const p of this.players.values()) if (p.role === 'hunter') return p
        return null
    }

    _preys() { return [...this.players.values()].filter((p) => p.role === 'prey') }

    // Still in the match and able to act: not left, not dead or escaped, not away
    _alive(p) { return !p.left && !p.escaped && (p.role !== 'prey' || p.hp > 0) }
    _canAct(p) { return this._alive(p) && p.awayAt === null }

    // Out: a prey that is dead or escaped. Out players do nothing in the match, and only they hear each other.
    isOut(id) {
        const p = this._player(id)
        return !!p && p.role === 'prey' && !p.left && (p.hp <= 0 || p.escaped)
    }

    // The living prey a player who is out watches, or null (the watcher gets that prey's view, nothing more)
    watching(id) {
        const tid = this.watches.get(id)
        if (tid === undefined) return null
        const t = this.players.get(tid)
        return t && this._alive(t) ? t : null
    }

    // "watch": only a player who is out, only a living prey
    watch(id, targetId, now) {
        if (!this._ready(now) || !this._live()) return []
        const w = this._player(id)
        if (!w) return []
        if (!this.isOut(id)) return [this._denied(w, 'watch', 'only a player who is out can watch')]
        const t = this._player(targetId)
        if (!t || t.role !== 'prey' || t.id === id || !this._alive(t)) return [this._denied(w, 'watch', 'no living prey to watch')]
        this.watches.set(id, targetId)
        return [ev(to(id), 'watching', { id: targetId })]
    }

    // A watched prey that is caught, escapes or leaves: the watcher moves to the next living prey, or stops watching
    _refreshWatches(events) {
        for (const [wid, tid] of [...this.watches]) {
            const w = this.players.get(wid)
            if (!w || w.left) { this.watches.delete(wid); continue }
            const t = this.players.get(tid)
            if (t && this._alive(t)) continue
            const next = this._preys().find((p) => p.id !== wid && this._alive(p))
            if (next) this.watches.set(wid, next.id)
            else this.watches.delete(wid)
            events.push(ev(to(wid), 'watching', { id: next ? next.id : null }))
        }
    }

    _fearOf(p) { return HEART.fearOf(p.bpm, RULES.heart) }

    _roomAt(x, z) {
        for (const r of this.prep.rooms) {
            if (x >= r.x0 - 0.05 && x <= r.x1 + 0.05 && z >= r.z0 - 0.05 && z <= r.z1 + 0.05) return r.id
        }
        return null
    }

    _gateOpenForMove(key, role) {
        return this._isDoor(key) ? this.doorOpen.has(key) : role === 'prey'
    }

    // doors are keyed by their room pair, so the kind comes from the map, not the key's first letter
    _isDoor(key) {
        const o = this.prep.openings.get(key)
        return !!o && o.kind === 'door'
    }

    _gateOpenForSight(key) {
        return this._isDoor(key) ? this.doorOpen.has(key) : true
    }

    _blocked(ax, az, bx, bz, gateOpen, sight = false) {
        for (const w of this.prep.walls) {
            // glass passes sight, not reach; a door in glass is a gate, and a closed door still blocks
            if (sight && w.glass && w.gate === null) continue
            const t = crossT(ax, az, bx, bz, w.ax, w.az, w.bx, w.bz)
            if (t < 0) continue
            if (w.gate === null || !gateOpen(w.gate)) return true
        }
        return false
    }

    // Seeing: positions, sightings, last seen. Glass does not block it.
    _sightBlocked(ax, az, bx, bz) {
        return this._blocked(ax, az, bx, bz, (k) => this._gateOpenForSight(k), true)
    }

    // Reaching: net shots and catches. Glass blocks it like any wall.
    _reachBlocked(ax, az, bx, bz) {
        return this._blocked(ax, az, bx, bz, (k) => this._gateOpenForSight(k))
    }

    _speedOf(p, now) {
        const tol = RULES.speed.tolerance
        const base = p.role === 'hunter' ? RULES.speed.hunter : RULES.speed.prey
        if (p.slowUntil > now) return base * RULES.net.slowFactor * tol
        // the allowance counts only the fear the server itself knows (sightings, darkness, damage, noise), not the client report
        const fearBoost = p.role === 'prey' ? 1 + RULES.speed.fearBoost * clamp(this._fearOf(p), 0, 1) : 1
        return base * fearBoost * tol
    }

    // The most a player may have banked: a short burst at its speed, plus one dash for prey
    _bankCap(p, now) {
        const speed = this._speedOf(p, now)
        const dash = p.role === 'prey' && p.slowUntil <= now
        const dashExtra = (RULES.speed.dashMultiplier - 1) * RULES.speed.prey * RULES.speed.dashSeconds
        return { cap: RULES.speed.bankSlack + speed * RULES.speed.bankSeconds + (dash ? dashExtra : 0), dash, speed, dashExtra }
    }

    // Token bucket: movement may only spend what time has refilled
    _accrue(p, now) {
        const dt = Math.max(0, now - p.bankAt) / 1000
        p.bankAt = now
        const { cap, dash, speed } = this._bankCap(p, now)
        const dashExtra = (RULES.speed.dashMultiplier - 1) * RULES.speed.prey * RULES.speed.dashSeconds
        const dashRefill = dashExtra / RULES.speed.dashCooldown
        p.bank = Math.min(cap, p.bank + (speed + (dash ? dashRefill : 0)) * dt)
        const slow = this._slowBankCap(p, now)
        p.bank10 = Math.min(slow.cap, (p.bank10 ?? slow.cap) + slow.rate * dt)
    }

    // The slow bank: refill at the speed without the tolerance, at the honest dash average (1.3x walking)
    _slowBankCap(p, now) {
        const sb = RULES.speed.slowBank
        const dashExtra = (RULES.speed.dashMultiplier - 1) * RULES.speed.prey * RULES.speed.dashSeconds
        const avg = p.role === 'prey' ? 1 + dashExtra / (RULES.speed.prey * RULES.speed.dashCooldown) : 1   // 1.3 for the dash rules
        const speed0 = this._speedOf(p, now) / RULES.speed.tolerance
        return { rate: speed0 * avg * sb.tolerance, cap: sb.slackM + (p.role === 'prey' ? dashExtra : 0) }
    }

    // Accepted and reported positions set together (the reported chain starts from here)
    _setPos(p, x, z) { p.x = x; p.z = z; p.reqX = x; p.reqZ = z }

    // Every correction starts a new epoch. The client echoes it on its reports; a report from before the
    // correction (older epoch) is stale: dropped without a count, so in-flight packets are not violations.
    _correction(p, reason = 'unknown', metres = 0) {
        tallyCorrection(reason, metres)
        p.epoch += 1
        return ev(to(p.id), 'correction', { x: p.x, z: p.z, ep: p.epoch })
    }
    _denied(p, action, reason) { return ev(to(p.id), 'denied', { action, reason }) }

    _waiting(h, now) { return this.started && now < this.startedAt + RULES.start.hunterWaitMs }

    _lockerOf(key) { return this.lockers.find((l) => l.key === key) }

    _frontOf(l) {
        const f = l.frame
        if (!f) return { x: l.x, z: l.z }
        const x = l.x + f.fx * RULES.lockers.exitOffsetM
        const z = l.z + f.fz * RULES.lockers.exitOffsetM
        if (this._roomAt(x, z) !== null) return { x, z }
        return { x: l.x + f.fx * 0.3, z: l.z + f.fz * 0.3 }
    }

    _freeLocker(p) {
        if (!p.hidden) return
        p.breathUntil = 0   // leaving the locker ends the hold at once (no gasp: nobody can hear it)
        const l = this._lockerOf(p.hidden)
        if (l && l.occupant === p.id) l.occupant = null
        p.hidden = null
    }

    _sampleAt(p, t) {
        const h = p.history
        if (h.length === 0) return { x: p.x, z: p.z, lift: p.lift }
        if (t <= h[0].t) return h[0]
        const last = h[h.length - 1]
        if (t >= last.t) return last
        for (let i = h.length - 1; i > 0; i--) {
            if (h[i - 1].t <= t) {
                const a = h[i - 1]
                const b = h[i]
                if (b.t === a.t) return a
                const f = (t - a.t) / (b.t - a.t)
                return { x: a.x + (b.x - a.x) * f, z: a.z + (b.z - a.z) * f, lift: a.lift + (b.lift - a.lift) * f }
            }
        }
        return h[0]
    }

    // Where the hunter saw the prey it claims to have hit. When a message is late the page guesses the prey's next steps,
    // and a prey that turns just then is drawn beside its real path. The drawn place counts, but only as far from the
    // real one as this prey walked in the last moments: a prey that stands still gives no room at all.
    _seenAt(p, t, data) {
        const s = this._sampleAt(p, t)
        if (!fin(data.seenX) || !fin(data.seenZ)) return s
        let walked = 0, prev = this._sampleAt(p, t - RULES.net.seenMs)
        for (const h of p.history) {
            if (h.t <= t - RULES.net.seenMs || h.t >= t) continue
            walked += Math.hypot(h.x - prev.x, h.z - prev.z)
            prev = h
        }
        walked += Math.hypot(s.x - prev.x, s.z - prev.z)
        const off = Math.hypot(data.seenX - s.x, data.seenZ - s.z)
        if (off > Math.min(walked, RULES.net.seenMaxM) || this._reachBlocked(s.x, s.z, data.seenX, data.seenZ)) return s
        const lift = fin(data.seenLift) ? clamp(data.seenLift, (s.lift || 0) - 40, (s.lift || 0) + 40) : s.lift
        return { x: data.seenX, z: data.seenZ, lift }
    }

    _pushHistory(p, now) {
        p.history.push({ t: now, x: p.x, z: p.z, lift: p.lift })
        const cutoff = now - RULES.net.historyMs
        while (p.history.length > 1 && p.history[1].t <= cutoff) p.history.shift()
    }

    _place(p, s, now) {
        this._setPos(p, s.x, s.z)
        p.room = s.room
        p.ry = 0
        p.bankAt = now
        p.bank = this._bankCap(p, now).cap   // a full bank at the start: the first dash is not a cheat
        p.bank10 = this._slowBankCap(p, now).cap
        p.fearAt = now
        p.lastMoveAt = now
        p.history = [{ t: now, x: s.x, z: s.z, lift: 0 }]
        p.lift = 0
        p.airSince = null
        p.groundAt = now
    }

    _pickExit(starts) {
        const scored = this.prep.exits.map((id) => {
            const room = this.prep.roomById.get(id)
            const centre = { x: room.x, z: room.z, room: id }
            const minWalk = Math.min(...starts.map((s) => this.prep.graph.walk({ x: s.x, z: s.z, room: s.room }, centre)))
            return { id, minWalk }
        })
        let pool = scored.filter((s) => s.minWalk >= RULES.exit.minSpawnWalk)
        if (pool.length === 0) pool = [scored.reduce((best, s) => (s.minWalk > best.minWalk ? s : best))]
        return pool[Math.floor(this.rand() * pool.length)].id
    }

    _openExit(now, events) {
        if (this.exit.open) return
        this.exit.open = true
        this.exit.finalAt = now + RULES.exit.finalLimitMs
        events.push(ev(ALL, 'exitOpened', { room: this.exit.room, finalMs: RULES.exit.finalLimitMs }))
    }

    _end(events, reason) {
        if (this.ended) return events
        const escaped = [...this.players.values()].filter((p) => p.escaped).map((p) => p.id)
        this.ended = true
        this.endReason = reason
        this.winner = reason === 'hunterLeft' || escaped.length > 0 ? 'prey' : 'hunter'
        events.push(ev(ALL, 'matchEnded', { winner: this.winner, reason, escaped }))
        return events
    }

    _endIfNoPrey(events) {
        if (this.ended) return
        const h = this._hunter()
        if (h && h.left) { this._end(events, 'hunterLeft'); return }
        const preys = this._preys()
        if (preys.some((p) => this._alive(p))) return
        // every prey is down, left or escaped; an escape is its own ending (the prey win)
        this._end(events, preys.some((p) => p.escaped) ? 'escaped' : 'preysDown')
    }

    _damage(p, amount, now, events) {
        p.hp = Math.max(0, p.hp - amount)
        p.invulnUntil = now + RULES.catch.invulnMs   // any HP loss (net, catch or pull) protects against chaining
        this._spike(p, RULES.heart.hitSpike * amount, now)
        events.push(ev(ALL, 'hp', { id: p.id, hp: p.hp }))
        if (p.hp === 0) {
            this._freeLocker(p)
            events.push(ev(ALL, 'playerEliminated', { id: p.id }))
            events.push(ev(to(p.id), 'preyCaught', {}))
            this._endIfNoPrey(events)
        }
    }

    _leave(p, events) {
        if (p.left) return
        p.left = true
        p.awayAt = null
        this._freeLocker(p)
        events.push(ev(ALL, 'playerLeft', { id: p.id }))
        this._endIfNoPrey(events)
    }

    _seenBy(h, p) {
        const vx = p.x - h.x
        const vz = p.z - h.z
        const d = Math.hypot(vx, vz)
        if (d <= 0 || d > RULES.fear.seenRangeM) return false
        const fx = -Math.sin(h.ry)
        const fz = -Math.cos(h.ry)
        if ((fx * vx + fz * vz) / d < Math.cos(RULES.fear.seenHalfFovDeg * Math.PI / 180)) return false
        return !this._sightBlocked(h.x, h.z, p.x, p.z)
    }

    // Direction band from hunter h to player p (0 = front)
    _bandTo(h, p) {
        const fx = -Math.sin(h.ry)
        const fz = -Math.cos(h.ry)
        const vx = p.x - h.x
        const vz = p.z - h.z
        const a = Math.atan2(fx * vz - fz * vx, fx * vx + fz * vz)
        return BANDS[((Math.round(a / (Math.PI / 4)) % 8) + 8) % 8]
    }

    // Running on a loud floor right now (metal grating, water, broken glass). Slow steps and phasing make no noise.
    _loudSteps(p, now) {
        const kind = FLOORS.rooms[this.prep.mapId]?.[p.room]
        return FLOORS.loudness[kind] === 'loud' && p.runSince !== null && now - p.lastMoveAt <= RULES.floor.stepMs && !(p.phasingUntil > now)
    }

    _pulseBands(h, now = this.lastNow) {
        const fx = -Math.sin(h.ry)
        const fz = -Math.cos(h.ry)
        const out = new Set()
        // a decoy's sound replaces the prey's pulse for a few seconds; a prey holding its breath is not sensed
        const spots = this.decoy && now < this.decoy.until ? [this.decoy]
            : this._preys().filter((p) => this._alive(p) && !p.hidden && !this._holding(p, now)).map((p) => ({
                x: p.x, z: p.z,
                range: Math.max(this._fearOf(p) > RULES.pulse.fearMin ? RULES.pulse.rangeM : 0, this._loudSteps(p, now) ? RULES.floor.loudRangeM : 0),
            })).filter((s) => s.range > 0)
        for (const s of spots) {
            const vx = s.x - h.x
            const vz = s.z - h.z
            if (Math.hypot(vx, vz) > (s.range ?? RULES.pulse.rangeM)) continue
            const a = Math.atan2(fx * vz - fz * vx, fx * vx + fz * vz)
            const idx = ((Math.round(a / (Math.PI / 4)) % 8) + 8) % 8
            out.add(BANDS[idx])
        }
        return [...out].sort()
    }

    _canCalm(p, m, now) {
        return this._canAct(p) && !p.hidden && p.phasingUntil <= now && p.room === m.room
            && Math.hypot(p.x - m.x, p.z - m.z) <= RULES.monitors.calmRadius
            && now - p.lastMoveAt >= RULES.monitors.stillMs
    }

    _inView(h, p) {
        const vx = p.x - h.x
        const vz = p.z - h.z
        const d = Math.hypot(vx, vz)
        if (d <= 0) return false
        const fx = -Math.sin(h.ry)
        const fz = -Math.cos(h.ry)
        return (fx * vx + fz * vz) / d >= Math.cos(RULES.chase.halfFovDeg * Math.PI / 180)
    }

    _endChase(events, reason) {
        const c = this.chase
        if (!c) return
        this.chase = null
        // the hunter is not told that the prey went into hiding ('gone'): for it, the prey is just out of sight
        events.push(ev(to(this.hunterId), 'chaseEnd', { with: c.preyId, reason: reason === 'gone' && this._alive(this.players.get(c.preyId) ?? { left: true }) ? 'lostSight' : reason }))
        events.push(ev(to(c.preyId), 'chaseEnd', { with: this.hunterId, reason }))
    }

    // Chase state for the hunter and the prey being chased (music and heartbeat on the client)
    // Escape hold: 5 s inside the open exit room in a row. Leaving or hiding cancels it.
    _updateEscapes(now, events) {
        for (const p of this._preys()) {
            if (p.escapeStart === null) continue
            const inside = this.exit.open && p.room === this.exit.room && !p.hidden && this._canAct(p)
            if (!inside || !this._alive(p)) {
                p.escapeStart = null
                events.push(ev(ALL, 'escapeCancel', { id: p.id }))
            } else if (now - p.escapeStart >= RULES.escape.holdMs) {
                p.escapeStart = null
                p.escaped = true
                events.push(ev(ALL, 'escaped', { id: p.id }))
                this._endIfNoPrey(events)
                if (this.ended) return
            }
        }
    }

    // Jump scare, decided by the server: a prey close to the hunter with high fear stuns the hunter.
    _updateJumpscare(h, now, events) {
        if (!h || !this._alive(h) || h.jumpReadyAt > now) return
        for (const p of this._preys()) {
            if (!this._alive(p) || p.hidden || p.phasingUntil > now) continue
            if (this._fearOf(p) <= RULES.jumpscare.fearMin) continue
            if (Math.hypot(p.x - h.x, p.z - h.z) > RULES.jumpscare.rangeM) continue
            this._spike(p, RULES.heart.scareSpike, now)
            h.stunnedUntil = now + RULES.jumpscare.stunMs
            h.jumpReadyAt = now + RULES.jumpscare.cooldownMs
            events.push(ev(ALL, 'jumpscare', { hunter: h.id, prey: p.id, ms: RULES.jumpscare.stunMs }))
            events.push(ev(ALL, 'hunterStunned', { id: h.id, ms: RULES.jumpscare.stunMs }))
            return
        }
    }

    _updateChase(h, now, events) {
        if (!h || !this._alive(h)) return
        const c = this.chase
        if (!c) {
            for (const p of this._preys()) {
                if (!this._alive(p) || p.hidden || p.phasingUntil > now) continue
                if (Math.hypot(p.x - h.x, p.z - h.z) > RULES.chase.startRangeM) continue
                if (!this._inView(h, p) || this._sightBlocked(h.x, h.z, p.x, p.z)) continue
                this.chase = { preyId: p.id, lastSeenAt: now }
                events.push(ev(to(h.id), 'chaseStart', { with: p.id }))
                events.push(ev(to(p.id), 'chaseStart', { with: h.id }))
                return
            }
            return
        }
        const p = this.players.get(c.preyId)
        if (!p || !this._alive(p) || p.hidden) { this._endChase(events, 'gone'); return }
        if (Math.hypot(p.x - h.x, p.z - h.z) > RULES.chase.endRangeM) { this._endChase(events, 'far'); return }
        if (!this._sightBlocked(h.x, h.z, p.x, p.z)) c.lastSeenAt = now
        else if (now - c.lastSeenAt >= RULES.chase.lostMs) this._endChase(events, 'lostSight')
    }

    // ─── lifecycle ─────────────────────────────────────────────

    // The clock starts: everyone has loaded (or the wait ran out). Nothing runs before this.
    goLive(now) {
        if (!this._ready(now) || !this.placed || this.started) return []
        this.started = true
        this.startedAt = now
        this.prevTick = now
        this.openAt = now + RULES.exit.openAfterMs
        return []
    }

    // Roles, spawns and the exit: the players can load the map. Nothing runs until goLive.
    place(now) {
        if (!this._ready(now) || this.placed) return []
        this.placed = true
        const hunterId = this.hunterOpt !== null ? this.hunterOpt : this.order[Math.floor(this.rand() * this.order.length)]
        this.hunterId = hunterId
        const preyIds = this.order.filter((id) => id !== hunterId)
        const spawns = shuffle(this.prep.preySpawns.slice(), this.rand)
        const hunter = this.players.get(hunterId)
        hunter.role = 'hunter'
        this._place(hunter, this.prep.hunterSpawn, now)
        const used = [this.prep.hunterSpawn]
        const preyUsed = []   // the exit is far from the prey on foot; the hunter gains nothing from the distance
        preyIds.forEach((id, i) => {
            const p = this.players.get(id)
            p.role = 'prey'
            this._place(p, spawns[i], now)
            used.push(spawns[i])
            preyUsed.push(spawns[i])
        })
        this.exit = { room: this._pickExit(preyUsed), open: false, finalAt: Infinity, powerAt: null }
        const events = [ev(ALL, 'matchStarted', { hunter: hunterId, prey: preyIds })]
        for (const p of this.players.values()) {
            events.push(ev(to(p.id), 'spawned', { role: p.role, x: p.x, z: p.z, room: p.room }))
        }
        return events
    }

    // place and go live at once (the engine tests and offline use)
    start(now) {
        const events = this.place(now)
        this.goLive(now)
        return events
    }

    tick(now) {
        if (!this._ready(now) || !this._live()) return []
        const events = []
        const dt = Math.max(0, now - this.prevTick) / 1000
        this.prevTick = now
        this._refreshWatches(events)

        for (const p of this.players.values()) {
            if (p.awayAt !== null && !p.left && now - p.awayAt > RULES.away.limitMs) this._leave(p, events)
        }
        if (this.ended) return events

        if (!this.exit.open && now >= this.openAt) this._openExit(now, events)
        if (this.exit.open && now >= this.exit.finalAt) return this._end(events, 'deadline')

        const hunter = this._hunter()
        const hunterAlive = hunter && this._alive(hunter)
        for (const p of this._preys()) {
            if (!this._alive(p)) continue
            this._heartStep(p, now, dt, hunterAlive ? hunter : null, events)
            p.stamina = Math.min(RULES.stamina.max, p.stamina + RULES.stamina.regenPerSec * dt)
        }

        const preys = this._preys()
        for (const m of this.monitors) {
            if (m.calmed) continue
            let best = 0
            let calmer = null
            for (const p of preys) {
                if (!this._canCalm(p, m, now)) continue
                const rate = 1 - (1 - RULES.monitors.minRateFactor) * this._fearOf(p)
                if (rate > best) { best = rate; calmer = p }
            }
            if (best > 0) {
                m.calmer = calmer
                m.progress = Math.min(1, m.progress + best * (dt * 1000) / RULES.monitors.calmBaseMs)
                if (RULES.monitors.calmNoise && hunter && now - (m.soundAt || -Infinity) >= 1000) {
                    m.soundAt = now
                    events.push(ev(to(hunter.id), 'calmSound', { monitor: m.key, bands: [this._bandTo(hunter, calmer)], loud: 0.5 + 0.5 * this._fearOf(calmer) }))
                }
            } else if (!RULES.monitors.keepProgress) {
                m.progress = Math.max(0, m.progress - RULES.monitors.decayPerSec * dt)
            }
            if (m.progress >= 1) {
                m.calmed = true
                if (m.calmer) m.calmer.monitorCalmUntil = now + RULES.heart.monitorCalmMs
                events.push(ev(ALL, 'monitorCalmed', { key: m.key, calmed: this.monitors.filter((x) => x.calmed).length }))
            }
        }
        if (!this.exit.open && this.exit.powerAt === null && this.monitors.filter((m) => m.calmed).length >= RULES.exit.openCalmedCount) {
            // powers up at the later of the power-up time and the minimum time; everyone is told how long
            const at = Math.max(now + RULES.exit.powerUpMs, this.startedAt + RULES.exit.minOpenMs)
            if (at > now) {
                this.exit.powerAt = at
                events.push(ev(ALL, 'exitPowering', { ms: at - now }))
            } else this._openExit(now, events)
        }
        if (!this.exit.open && this.exit.powerAt !== null && now >= this.exit.powerAt) this._openExit(now, events)

        this._updateEscapes(now, events)
        if (this.ended) return events
        this._updateJumpscare(hunter, now, events)

        this._updateChase(hunter, now, events)
        this._updateBreath(now, events)
        this._updateBlackout(now, events)
        this._updatePhases(now, events)

        if (hunterAlive && now - this.lastPulseAt >= RULES.pulse.intervalMs) {
            this.lastPulseAt = now
            this.lastPulseBands = this._pulseBands(hunter, now)
            if (this.lastPulseBands.length) events.push(ev(to(hunter.id), 'pulse', { bands: this.lastPulseBands }))
        }

        for (const l of this.lockers) {
            if (!l.occupant) continue
            const p = this.players.get(l.occupant)
            if (!p || !this._alive(p) || this._fearOf(p) < RULES.lockers.rattleFear || this._holding(p, now)) continue
            if (now - l.rattleAt >= RULES.lockers.rattleIntervalMs) {
                l.rattleAt = now
                events.push(ev(ALL, 'rattle', { locker: l.key, room: l.room }))
            }
        }

        for (const p of this.players.values()) this._pushHistory(p, now)
        this._endIfNoPrey(events)
        return events
    }

    // ─── movement ──────────────────────────────────────────────

    // Checks a jump height from the client. Returns the lift in cm to keep, or null for a move that is simply wrong
    // (not a whole number in range, hidden, or in a vent). A height the jump cannot reach is cut, not refused:
    // a late or bunched sample on a slow connection is then not turned into a rubber-band snap.
    _refuseLift(reason) {
        this._liftWhy = reason
        return null
    }

    _liftCheck(p, raw, now) {
        const J = RULES.jump
        this._liftWhy = null
        if (!Number.isInteger(raw) || raw < 0 || raw > J.maxLiftCm) return this._refuseLift('jump')
        if (raw === 0) {
            if (p.airSince !== null) p.groundAt = now   // landed
            p.airSince = null
            return 0
        }
        if (p.hidden) return this._refuseLift('hidden')
        if (this.inVent(p)) return this._refuseLift('vent')
        if (!this._alive(p)) return this._refuseLift('dead')
        if (p.airSince === null) {
            if (now - p.groundAt < J.minGroundMs) return 0   // a new jump only after touching the ground: stays on the floor
            p.airSince = now
        }
        const aired = now - p.airSince
        if (aired > J.flightMs + J.latencyMs) return 0      // hovering: no airtime beyond one jump plus latency, so back on the floor
        return Math.min(raw, Math.floor(J.boundCm(aired)))  // no higher than the parabola allows
    }

    move(id, data, now) {
        if (!this._ready(now) || !this._live()) return []
        const p = this._player(id)
        if (!p || !data || typeof data !== 'object') return []
        if (Number.isFinite(data.ep) && data.ep < p.epoch) return []   // sent before the last correction: stale
        let { x, z } = data
        if (!fin(x) || !fin(z) || Math.abs(x) > 200 || Math.abs(z) > 200) return []
        if (!this._canAct(p)) return []
        if (p.role === 'hunter' && this._waiting(p, now)) return [this._denied(p, 'move', 'waiting')]
        if (p.hidden) return [this._correction(p, 'hidden')]
        const lift = data.lift === undefined ? p.lift : this._liftCheck(p, data.lift, now)
        if (lift === null) return [this._correction(p, this._liftWhy || 'jump', Number.isFinite(data.lift) ? data.lift / 100 : 0)]
        const rx = fin(data.rx) ? Math.max(-60, Math.min(60, Math.round(data.rx))) : p.rx
        const ry = fin(data.ry) ? data.ry : p.ry
        const diag = CORRECTION_LOG ? { prevReq: { x: p.reqX, z: p.reqZ }, acc0: { x: p.x, z: p.z }, bankAt: p.bankAt, lastT: p.lastDataT } : null
        this._accrue(p, now)
        let room = this._roomAt(x, z)
        let dist = Math.hypot(x - p.x, z - p.z)
        if (room === null) return [this._correction(p, 'outside', dist)]
        if (this._blocked(p.x, p.z, x, z, (k) => this._gateOpenForMove(k, p.role)) && !this._phasePass(p, x, z, now)) {
            // a wall, unless the move would pass with every door open: then the closed door was in the way
            const doorWay = !this._blocked(p.x, p.z, x, z, () => true)
            return [this._correction(p, doorWay ? 'door' : 'wall', dist)]
        }
        // Speed. The accepted position follows the client's reports as far as the bank allows, and trails by the
        // rest. Bunched packets make short trails that the refill catches up; a trail that keeps growing is a cheat.
        // the client's chain starts at its last report; after a teleport or a reset it starts at the accepted position
        const chained = Number.isFinite(p.reqX) && Math.hypot(p.reqX - p.x, p.reqZ - p.z) <= 5
        const base = chained ? { x: p.reqX, z: p.reqZ } : { x: p.x, z: p.z }
        const step = Math.hypot(x - base.x, z - base.z)
        const gap = Math.hypot(x - p.x, z - p.z)
        const avail = Math.min(p.bank, p.bank10)   // what the banks hold now, after the refill
        const moved = Math.min(gap, avail)
        if (gap > 1e-9 && moved < gap) {
            const k = moved / gap
            const cx = p.x + (x - p.x) * k
            const cz = p.z + (z - p.z) * k
            const cut = this._roomAt(cx, cz)
            if (cut === null) {
                if (diag) this._speedLog(p, now, data, diag, avail, gap, null)
                return [this._correction(p, 'speed', gap)]
            }
            x = cx
            z = cz
            room = cut
        }
        p.bank -= moved
        p.bank10 -= moved
        p.ry = ry
        p.rx = rx
        p.lift = lift
        p.room = room
        if (moved > 0.05) {
            // running: faster than runSpeedMps since the last accepted move
            const v = moved / Math.max(0.001, (now - p.lastMoveAt) / 1000)
            p.runSince = v > RULES.heart.runSpeedMps ? (p.runSince ?? now) : null
            p.lastMoveAt = now
        }
        const req = { x: data.x, z: data.z }
        this._setPos(p, x, z)
        p.reqX = req.x
        p.reqZ = req.z
        this._pushHistory(p, now)
        const out = []
        const trail = Math.hypot(req.x - x, req.z - z)
        p.lastDataT = data.t
        if (trail > RULES.speed.lagM) {
            if (diag) this._speedLog(p, now, data, diag, avail, gap, trail)
            this._setPos(p, x, z)   // the client is told where the server is; its reports restart there
            out.push(this._correction(p, 'speed', trail))
        }
        out.push(ev(PREY, 'peerMoved', { id: p.id, x: p.x, z: p.z, ry }))
        return out
    }

    // ─── phase: which walls it opens (shared/phase.js) ─────────

    _phaseGeo() {
        const openings = this.prep.openings
        return {
            rooms: this.prep.rooms,
            free: () => true,   // the furniture is the page's part
            passage: (axis, line, s) => {
                for (const o of openings.values()) {
                    if (o.axis === axis && Math.abs(o.line - line) < 0.01 && s - PHASE.BODY >= o.lo && s + PHASE.BODY <= o.hi && this._gateOpenForMove(o.key, 'prey')) return true
                }
                return false
            },
        }
    }

    // May this prey cross the wall between it and (x, z)? Only while it phases, only into a room right behind that wall.
    // Shortly after the phase only to finish: from inside the wall, or when its last report was over there already.
    _phasePass(p, x, z, now) {
        if (p.phaseOutAt === null || now > p.phasingUntil + RULES.phase.finishMs || p.role !== 'prey') return false
        const room = (px, pz) => PHASE.roomOf(this.prep.rooms, px, pz)
        const b = room(x, z)
        if (p.phasingUntil <= now && !this._inWall(p.x, p.z) && (!b || room(p.reqX, p.reqZ) !== b)) return false
        const a = room(p.x, p.z)
        if (!a || !b || (a !== b && !PHASE.shareWall(a, b))) return false
        const n = Math.ceil(Math.hypot(x - p.x, z - p.z) / 0.2)
        for (let i = 1; i < n; i++) if (!room(p.x + (x - p.x) * i / n, p.z + (z - p.z) * i / n)) return false   // never through the outside
        return true
    }

    // Is a body at (x, z) inside a wall or a closed door? (5 cm of overlap is rounding, not a wall)
    _inWall(x, z) {
        for (const w of this.prep.walls) {
            if (w.gate !== null && this._gateOpenForMove(w.gate, 'prey')) continue
            const h = (w.gate === null ? PHASE.WALL_HALF : 0.05) + PHASE.BODY - 0.05
            const alongX = w.az === w.bz
            if (Math.abs(alongX ? z - w.az : x - w.ax) >= h) continue
            const s = alongX ? x : z, e = PHASE.BODY - 0.05
            if (s > (alongX ? w.ax : w.az) - e && s < (alongX ? w.bx : w.bz) + e) return true
        }
        return false
    }

    // The phase is over and nobody stays in a wall: whoever is still in one goes to the nearest side
    _updatePhases(now, events) {
        for (const p of this.players.values()) {
            if (p.phaseOutAt === null || now < p.phaseOutAt) continue
            // the accepted position only trails a player who is out already: it catches up by itself
            const trails = p.awayAt === null && (p.x !== p.reqX || p.z !== p.reqZ) && !this._inWall(p.reqX, p.reqZ)
            if (trails && now < p.phaseOutAt + RULES.phase.finishMs) continue
            p.phaseOutAt = null
            if (p.hidden || !this._alive(p) || !this._inWall(p.x, p.z)) continue
            const s = PHASE.nearestStand(this._phaseGeo(), p.x, p.z)
            const off = Math.hypot(s.x - p.x, s.z - p.z)
            this._setPos(p, s.x, s.z)
            p.room = this._roomAt(s.x, s.z)
            events.push(this._correction(p, 'phase end', off))
        }
    }

    // HH_CORRECTION_LOG only: one line per speed correction, with the state and numbers behind it. No ids.
    _speedLog(p, now, data, d, avail, gap, trailAfter) {
        const st = []
        if (data.dash) st.push('dash')
        if (this._fearOf(p) > 0) st.push('fear')
        if (p.slowUntil > now) st.push('slowed')
        if (p.phasingUntil > now) st.push('phasing')
        if (data.lift > 0) st.push('jump')
        if (this.inVent({ x: data.x, z: data.z })) st.push('vent')
        if (p.hidden) st.push('locker')
        if (now - this.startedAt < 3000) st.push('spawn')
        if (!st.length) st.push('walk')
        const r = (v) => (Number.isFinite(v) ? v.toFixed(2) : 'na')
        const n = (v) => (Number.isFinite(v) ? Math.round(v) : 'na')
        const clientDist = Math.hypot(data.x - d.prevReq.x, data.z - d.prevReq.z)
        const trailBefore = Math.hypot(d.prevReq.x - d.acc0.x, d.prevReq.z - d.acc0.z)
        const line = [
            'role=' + p.role, 'state=' + st.join('+'), 'seq=' + (data.seq ?? 'na'),
            'clientDist=' + r(clientDist), 'clientDt=' + n(data.t - d.lastT), 'serverDt=' + n(now - d.bankAt),
            'allowed=' + r(avail), 'gap=' + r(gap), 'trailBefore=' + r(trailBefore), 'trailAfter=' + r(trailAfter),
            'sinceCorr=' + n(now - p.lastCorrAt), 'lag=' + n(now - data.t),
        ]
        p.lastCorrAt = now
        console.log('[correction-detail] ' + line.join(' '))
    }

    // Client fear is only accepted at a limited rate of change
    // Fear comes only from the server's heart: the client's fear, noise and darkness reports have no effect now.
    // They are still accepted, so pages that send them do not break.
    setFear(id, value, now) { return [] }
    noise(id, amount, now) { return [] }
    setDarkness(id, level, now) { return [] }

    setHunterLight(on) { this.hunterLit = !!on; return [] }

    setDoor(id, key, isOpen, now) {
        if (!this._ready(now) || !this._live()) return []
        const p = this._player(id)
        if (!p || !this._canAct(p) || typeof isOpen !== 'boolean') return []
        const door = this.prep.openings.get(key)
        if (!door || door.kind !== 'door') return []
        if (Math.hypot(p.x - door.x, p.z - door.z) > RULES.door.rangeM) return [this._denied(p, 'setDoor', 'too far')]
        if (isOpen) this.doorOpen.add(key)
        else this.doorOpen.delete(key)
        return [ev(ALL, 'doorChanged', { key, isOpen })]
    }

    // ─── hunter actions ────────────────────────────────────────

    // A shot is a 3D ray from the hunter's eyes. Walls block it; a prey is hit only if the ray is between
    // the floor and the prey's body top at the prey's distance: aiming at the ceiling misses.
    fire(id, data, now) {
        if (!this._ready(now) || !this._live()) return []
        const h = this._player(id)
        if (!h || h.role !== 'hunter' || !this._alive(h) || !data || typeof data !== 'object') return []
        if (!fin(data.dx) || !fin(data.dy) || !fin(data.dz)) return []
        const len = Math.hypot(data.dx, data.dy, data.dz)
        if (Math.abs(len - 1) > 0.02) return []
        const dx = data.dx / len
        const dy = data.dy / len
        const dz = data.dz / len
        if (h.stunnedUntil > now) return [this._denied(h, 'fire', 'stunned')]
        if (this._waiting(h, now)) return [this._denied(h, 'fire', 'waiting')]
        if (h.netReadyAt - now > RULES.net.jitterMs) return [this._denied(h, 'fire', 'cooldown')]
        h.netReadyAt = now + RULES.net.cooldownMs
        // `at` = the server time of the picture the hunter saw when firing; the server works out the lag itself
        const lag = clamp(fin(data.at) ? now - data.at : fin(data.lagMs) ? data.lagMs : 0, 0, RULES.net.rewindMs)
        const rewound = now - lag
        const eye = RULES.net.hunterEyeM + (fin(data.up) ? clamp(data.up, 0, RULES.net.jumpEyeM) : 0)
        const hl = Math.hypot(dx, dz)           // horizontal length of the ray: 0 when aiming straight up or down

        // `stop`: furniture stopped the net on the hunter's page. It can only shorten a shot, never help it
        const range = fin(data.stop) ? clamp(data.stop, 0, RULES.net.rangeM) : RULES.net.rangeM
        let best = null
        if (hl > 1e-6) {
            const ux = dx / hl
            const uz = dz / hl
            for (const p of this._preys()) {
                if (!this._alive(p) || p.hidden) continue
                // phasing protects from the moment the hunter could see it begin
                if (p.phasingUntil > now && p.phasingUntil - RULES.phase.durationMs <= rewound) continue
                const claimed = data.target === p.id
                const s = claimed ? this._seenAt(p, rewound, data) : this._sampleAt(p, rewound)
                const slack = claimed ? RULES.net.claimSlackM : 0
                const tH = rayCircle(h.x, h.z, ux, uz, s.x, s.z, claimed ? RULES.net.claimRadiusM : RULES.net.preyRadiusM, range * hl)
                if (tH < 0) continue
                const t = tH / hl                // distance along the 3D ray
                const y = eye + dy * t           // height of the ray where it meets the prey
                const base = (s.lift || 0) / 100   // feet of the body above the floor at the rewound time
                const top = this.inVent(s) ? RULES.net.ventTopM : RULES.net.bodyTopM
                if (y < base - slack || y > base + top + slack) continue
                if (best && t >= best.t) continue
                const hx = h.x + ux * tH
                const hz = h.z + uz * tH
                if (this._reachBlocked(h.x, h.z, hx, hz)) continue
                best = { p, t, hx, hz, hy: y }
            }
        }
        const endX = best ? best.hx : h.x + dx * range
        const endZ = best ? best.hz : h.z + dz * range
        const endY = best ? best.hy : eye + dy * range
        const events = [ev(ALL, 'netFired', {
            shooter: h.id, toX: endX, toY: endY, toZ: endZ, hitId: best ? best.p.id : null,   // no origin: that would give the hunter away
        })]
        if (best && best.p.invulnUntil > now) {
            // protected: no HP and no new slow
            events.push(ev(ALL, 'netHit', { target: best.p.id, slowMs: 0, protected: true }))
        } else if (best) {
            if (RULES.net.slowFactor < 1) best.p.slowUntil = now + RULES.net.slowMs
            best.p.netProtectUntil = now + RULES.net.protectMs
            events.push(ev(ALL, 'netHit', { target: best.p.id, slowMs: RULES.net.slowFactor < 1 ? RULES.net.slowMs : 0 }))
            this._damage(best.p, RULES.net.hpCost, now, events)
        }
        return events
    }

    // A catch needs range, line of sight, and that the hunter faces the prey (last turn, with a small allowance)
    catchPrey(id, targetId, now, lagMs = 0) {
        if (!this._ready(now) || !this._live()) return []
        const h = this._player(id)
        if (!h || h.role !== 'hunter' || !this._alive(h)) return []
        const p = this._player(targetId)
        if (!p || p.role !== 'prey' || !this._alive(p) || p.hidden || p.phasingUntil > now) return []
        if (h.stunnedUntil > now) return [this._denied(h, 'catch', 'stunned')]
        if (this._waiting(h, now)) return [this._denied(h, 'catch', 'waiting')]
        if (h.catchReadyAt > now) return [this._denied(h, 'catch', 'cooldown')]
        if (p.invulnUntil > now) return [this._denied(h, 'catch', 'invulnerable')]
        if (p.netProtectUntil > now) return [this._denied(h, 'catch', 'protected')]
        const lag = fin(lagMs) ? clamp(lagMs, 0, RULES.net.rewindMs) : 0
        const s = this._sampleAt(p, now - lag)
        const dist = Math.hypot(s.x - h.x, s.z - h.z)
        if (dist > RULES.catch.rangeM) return [this._denied(h, 'catch', 'too far')]
        if (dist > 1e-6) {
            const facing = { x: -Math.sin(h.ry), z: -Math.cos(h.ry) }
            const dot = (facing.x * (s.x - h.x) + facing.z * (s.z - h.z)) / dist
            if (dot < RULES.catch.fov - RULES.catch.fovSlack) return [this._denied(h, 'catch', 'not facing')]
        }
        if (this._reachBlocked(h.x, h.z, s.x, s.z)) return [this._denied(h, 'catch', 'no line of sight')]
        h.catchReadyAt = now + RULES.catch.cooldownMs
        p.invulnUntil = now + RULES.catch.invulnMs
        const events = []
        this._damage(p, RULES.catch.hpCost, now, events)
        return events
    }

    // The one fear value the hunter gets: the nearest shown prey, else the highest living prey.
    // Rounded to 5%. Real heart rates never leave the prey's device.
    preyFearFor(shownIds) {
        const h = this._hunter()
        let nearest = null   // the nearest prey the hunter is shown
        let highest = 0      // otherwise, the highest fear among living prey
        for (const p of this._preys()) {
            if (!this._alive(p) || this._holding(p)) continue   // a breath held in a locker is not heard
            const f = this._fearOf(p)
            if (f > highest) highest = f
            if (h && shownIds.has(p.id)) {
                const d = Math.hypot(p.x - h.x, p.z - h.z)
                if (!nearest || d < nearest.d) nearest = { f, d }
            }
        }
        const v = nearest ? nearest.f : highest
        return Math.round(v * 20) / 20
    }

    // A prey inside a vent: within the map's own vent opening (along the wall) and its wall depth (across)
    inVent(p) {
        for (const o of this.prep.openings.values()) {
            if (o.kind !== 'vent') continue
            const along = o.axis === 'x' ? p.x : p.z
            const across = o.axis === 'x' ? p.z : p.x
            if (along >= o.lo && along <= o.hi && Math.abs(across - o.line) <= PREY_BODY.ventHalfDepthM) return true
        }
        return false
    }

    // ─── decoy, breath, blackout: fear and the building ───

    _holding(p, now = this.lastNow) { return p.breathUntil > now }

    _breathMs(p) {
        const f = clamp(this._fearOf(p) / RULES.breath.fearFull, 0, 1)
        return RULES.breath.maxMs - (RULES.breath.maxMs - RULES.breath.minMs) * f
    }

    // A decoy: the server takes the landing (clamped to rangeM from the prey; glass and walls stop it).
    // Everyone hears the sound at x, z; nobody is told who threw it.
    throwDecoy(id, target, now) {
        if (!this._ready(now) || !this._live()) return []
        const p = this._player(id)
        if (!p || p.role !== 'prey' || !this._canAct(p) || p.hidden) return []
        if (!target || !fin(target.x) || !fin(target.z)) return []
        if (p.decoys <= 0) return [this._denied(p, 'decoy', 'none left')]
        let dx = target.x - p.x
        let dz = target.z - p.z
        const d = Math.hypot(dx, dz)
        const r = RULES.decoy.rangeM
        if (d > r) { dx *= r / d; dz *= r / d }
        // a wall or glass stops the landing short of it (bisection on the line): nothing passes through
        const len = Math.hypot(dx, dz)
        if (len > 0 && this._reachBlocked(p.x, p.z, p.x + dx, p.z + dz)) {
            let lo = 0
            let hi = len
            for (let i = 0; i < 14; i++) {
                const mid = (lo + hi) / 2
                if (this._reachBlocked(p.x, p.z, p.x + dx * mid / len, p.z + dz * mid / len)) hi = mid
                else lo = mid
            }
            dx *= lo / len
            dz *= lo / len
        }
        if (Math.hypot(dx, dz) < RULES.decoy.minM) return [this._denied(p, 'decoy', 'blocked')]
        const x = p.x + dx
        const z = p.z + dz
        p.decoys -= 1
        this.decoy = { x, z, until: now + RULES.decoy.heardMs }
        return [ev(ALL, 'decoy', { x, z })]
    }

    // Breath: a hidden prey holds its breath for up to the limit (shorter at high fear). Recovery follows any hold.
    holdBreath(id, now) {
        if (!this._ready(now) || !this._live()) return []
        const p = this._player(id)
        if (!p || p.role !== 'prey' || !this._canAct(p) || !p.hidden || this._holding(p, now)) return []
        if (p.breathReadyAt > now) return [this._denied(p, 'breath', 'recovering')]
        const ms = this._breathMs(p)
        p.breathUntil = now + ms
        return [ev(to(p.id), 'breath', { ms: Math.round(ms), recoverMs: RULES.breath.recoveryMs })]
    }

    releaseBreath(id, now) {
        if (!this._ready(now) || !this._live()) return []
        const p = this._player(id)
        if (!p || p.role !== 'prey' || !this._holding(p, now)) return []
        p.breathUntil = 0
        p.breathReadyAt = now + RULES.breath.recoveryMs
        return [ev(to(p.id), 'breathEnd', { recoverMs: RULES.breath.recoveryMs })]
    }

    // The hold runs out: a gasp at the locker, heard by everyone within gaspRangeM of it
    _updateBreath(now, events) {
        for (const p of this._preys()) {
            if (!p.breathUntil || now < p.breathUntil) continue
            p.breathUntil = 0
            p.breathReadyAt = now + RULES.breath.recoveryMs
            events.push(ev(to(p.id), 'breathEnd', { recoverMs: RULES.breath.recoveryMs }))
            const l = p.hidden ? this._lockerOf(p.hidden) : null
            if (!l) continue
            for (const q of this.players.values()) {
                if (!q.left && Math.hypot(q.x - l.x, q.z - l.z) <= RULES.breath.gaspRangeM) {
                    events.push(ev(to(q.id), 'gasp', { x: l.x, z: l.z }))
                }
            }
        }
    }

    // Blackout: a prey above fearMin darkens the lamps of its room (not hidden prey, not the exit room while
    // someone escapes). At most one per cooldownMs. Sent to everyone in the room or within nearM of the prey.
    _updateBlackout(now, events) {
        if (now < this.blackoutReadyAt) return
        const escaping = this._preys().some((p) => p.escapeStart !== null)
        for (const p of this._preys()) {
            if (!this._alive(p) || p.hidden || !p.room || this._fearOf(p) <= RULES.blackout.fearMin) continue
            if (this.exit.open && p.room === this.exit.room && escaping) continue
            this.blackoutReadyAt = now + RULES.blackout.cooldownMs
            this.dark.set(p.room, now + RULES.blackout.darkMs)
            for (const q of this.players.values()) {
                if (q.left) continue
                if (q.room === p.room || Math.hypot(q.x - p.x, q.z - p.z) <= RULES.blackout.nearM) {
                    events.push(ev(to(q.id), 'blackout', { room: p.room, darkMs: RULES.blackout.darkMs, fadeOutMs: RULES.blackout.fadeOutMs, fadeInMs: RULES.blackout.fadeInMs }))
                }
            }
            return
        }
    }

    // ─── the heart (server/heart.cjs): every step, the target, the bpm, the beats; the prey's own heart event ───

    _spike(p, amount, now) {
        p.spikeAmt = HEART.spikeNow(p.spikeAmt, p.spikeAt, now, RULES.heart) + amount
        p.spikeAt = now
    }

    _advanceBeats(p, now) {
        if (!p.nextBeatAt) { p.lastBeatAt = now; p.beatNo = 0; p.nextBeatAt = now + 60000 / p.bpm }
        while (now >= p.nextBeatAt) { p.lastBeatAt = p.nextBeatAt; p.beatNo++; p.nextBeatAt = p.lastBeatAt + 60000 / p.bpm }
    }

    _heartEvent(p) {
        return ev(to(p.id), 'heart', { bpm: Math.round(p.bpm), beatAt: p.lastBeatAt, beatMs: Math.round(60000 / p.bpm), beatNo: p.beatNo })
    }

    _heartStep(p, now, dt, h, events) {
        const H = RULES.heart
        this._advanceBeats(p, now)
        if (p.runSince !== null && now - p.lastMoveAt > H.runStopMs) p.runSince = null
        const running = p.runSince !== null && now - p.runSince >= H.runAfterMs
        const d = h ? Math.hypot(h.x - p.x, h.z - p.z) : null
        const target = HEART.targetOf({
            d,
            behindWall: h !== null && this._sightBlocked(h.x, h.z, p.x, p.z),
            seen: h !== null && !p.hidden && this._seenBy(h, p) && this.hunterLit,
            running,
            dark: (this.dark.get(p.room) ?? 0) > now,
            heartsLost: RULES.hp - p.hp,
            spike: HEART.spikeNow(p.spikeAmt, p.spikeAt, now, H),
            still: now - p.lastMoveAt >= H.stillAfterMs,
            locker: !!p.hidden,
            lockerNearHunter: h !== null && d <= H.lockerHunterM,
            monitorCalm: p.monitorCalmUntil > now,
            steadyCut: p.steadyCut,
        }, H)
        p.bpm = HEART.follow(p.bpm, target, dt, H)
        this._advanceBeats(p, now)
        const rounded = Math.round(p.bpm / H.sendStepBpm) * H.sendStepBpm
        if (p.heartSentBpm === null || Math.abs(rounded - p.heartSentBpm) >= H.sendStepBpm || now - p.heartSentAt >= H.sendEveryMs) {
            p.heartSentAt = now
            p.heartSentBpm = rounded
            events.push(this._heartEvent(p))
        }
    }

    // A steady press on a beat. The client sends its beat number and ping; the server checks both against its own
    // beat count. Refused: a wrong beat, a second press on the same beat, or running. A miss is a loud beat nearby.
    steady(id, data, now) {
        if (!this._ready(now) || !this._live()) return []
        const p = this._player(id)
        if (!p || p.role !== 'prey' || !this._canAct(p)) return []
        if (!isNumber(data.beat) || !isNumber(data.pingMs)) return []
        const H = RULES.heart
        this._advanceBeats(p, now)
        const pingHalf = clamp(data.pingMs / 2, 0, 500)
        const adj = now - pingHalf
        const cur = { k: p.beatNo, t: p.lastBeatAt }
        const nxt = { k: p.beatNo + 1, t: p.nextBeatAt }
        const near = Math.abs(adj - nxt.t) < Math.abs(adj - cur.t) ? nxt : cur
        const reply = (ok, reason, lowered) => ev(to(p.id), 'steadyResult', { ok, beat: near.k, lowered, ...(reason ? { reason } : {}) })
        if (data.beat !== near.k) return [reply(false, 'beat', 0)]
        if (p.runSince !== null && now - p.runSince >= H.runAfterMs) return [reply(false, 'running', 0)]
        if (p.steadyBeat === near.k) return [reply(false, 'once', 0)]
        p.steadyBeat = near.k
        const verdict = HEART.beatOk(adj, near.t, pingHalf, H)
        if (!verdict.ok) { p.steadyStreak = 0; return [reply(false, verdict.reason, 0)] }   // a miss has no penalty
        if (now < p.steadyLockUntil) return [reply(false, 'cooldown', 0)]
        p.steadyStreak++
        if (p.steadyStreak < H.steadyStreak) return [reply(true, 'streak', 0)]
        p.steadyStreak = 0
        const lowered = Math.min(H.steadyCut, H.steadyMax - p.steadyCut)
        if (lowered <= 0) return [reply(false, 'cap', 0)]
        p.steadyCut += lowered
        p.steadyLockUntil = now + H.steadyLockMs
        return [reply(true, null, lowered), this._heartEvent(p)]
    }

    hide(id, lockerKey, now) {
        if (!this._ready(now) || !this._live()) return []
        const p = this._player(id)
        if (!p || p.role !== 'prey' || !this._canAct(p) || p.hidden || p.phasingUntil > now) return []
        const l = this._lockerOf(lockerKey)
        if (!l || l.occupant !== null) return []
        if (p.hideReadyAt > now) return [this._denied(p, 'hide', 'cooldown')]
        if (this._roomAt(p.x, p.z) !== l.room || Math.hypot(p.x - l.x, p.z - l.z) > RULES.lockers.hideRangeM) {
            return [this._denied(p, 'hide', 'too far')]
        }
        l.occupant = p.id
        p.hidden = l.key
        this._setPos(p, l.x, l.z)
        p.room = l.room
        return [ev(PREY, 'peerMoved', { id: p.id, x: l.x, z: l.z, ry: p.ry, hidden: l.key })]
    }

    leaveLocker(id, now) {
        if (!this._ready(now) || !this._live()) return []
        const p = this._player(id)
        if (!p || !this._canAct(p) || !p.hidden) return []
        const l = this._lockerOf(p.hidden)
        this._freeLocker(p)
        const front = this._frontOf(l)
        this._setPos(p, front.x, front.z)
        p.room = this._roomAt(front.x, front.z) || l.room
        this._pushHistory(p, now)
        return [ev(PREY, 'peerMoved', { id: p.id, x: p.x, z: p.z, ry: p.ry, hidden: null })]
    }

    pullPrey(hunterId, lockerKey, now) {
        if (!this._ready(now) || !this._live()) return []
        const h = this._player(hunterId)
        if (!h || h.role !== 'hunter' || !this._alive(h)) return []
        const l = this._lockerOf(lockerKey)
        if (!l || !l.occupant) return []
        const p = this._player(l.occupant)
        if (!p || !this._alive(p)) return []
        if (h.stunnedUntil > now) return [this._denied(h, 'pull', 'stunned')]
        if (this._waiting(h, now)) return [this._denied(h, 'pull', 'waiting')]
        if (Math.hypot(h.x - l.x, h.z - l.z) > RULES.lockers.pullRangeM) return [this._denied(h, 'pull', 'too far')]
        this._freeLocker(p)
        const front = this._frontOf(l)
        this._setPos(p, front.x, front.z)
        p.room = this._roomAt(front.x, front.z) || l.room
        p.hideReadyAt = now + RULES.lockers.rejectMs
        p.bankAt = now
        this._pushHistory(p, now)
        h.stunnedUntil = now + RULES.lockers.stunAfterPullMs
        // the position goes to the hunter and the pulled prey only
        const data = { id: p.id, x: p.x, z: p.z, locker: l.key }
        const events = [ev(to(h.id), 'pulled', data), ev(to(p.id), 'pulled', data)]
        this._damage(p, RULES.lockers.pullHpCost, now, events)
        events.push(ev(ALL, 'hunterStunned', { id: h.id, ms: RULES.lockers.stunAfterPullMs }))
        return events
    }

    // ─── prey actions ──────────────────────────────────────────

    // from: { x, z, dx, dz } where the page says the prey stands and goes; used only near the server's own position
    phase(id, now, from = null) {
        if (!this._ready(now) || !this._live()) return []
        const p = this._player(id)
        if (!p || p.role !== 'prey' || !this._canAct(p) || p.hidden) return []
        if (p.phasingUntil > now) return []
        if (p.phaseReadyAt > now + RULES.phase.earlyMs) return [this._denied(p, 'phase', 'cooldown')]
        if (p.stamina < RULES.stamina.phaseCost) return [this._denied(p, 'phase', 'stamina')]
        const near = from && Math.hypot(from.x - p.x, from.z - p.z) <= RULES.phase.fromM &&
            !this._blocked(p.x, p.z, from.x, from.z, (k) => this._gateOpenForMove(k, 'prey'))
        const at = near ? from : p
        const way = from || { dx: -Math.sin(p.ry), dz: -Math.cos(p.ry) }
        const { refused } = PHASE.probePhase(this._phaseGeo(), at.x, at.z, way.dx, way.dz)
        if (refused) return [this._denied(p, 'phase', refused)]   // nothing behind this wall: no cost
        p.stamina -= RULES.stamina.phaseCost
        p.phasingUntil = now + RULES.phase.durationMs
        p.phaseOutAt = p.phasingUntil + RULES.phase.finishMs
        p.phaseReadyAt = Math.max(now, p.phaseReadyAt) + RULES.phase.cooldownMs


        return [ev(ALL, 'phaseStarted', { id: p.id, ms: RULES.phase.durationMs })]
    }

    pickup(id, pickupKey, now) {
        if (!this._ready(now) || !this._live()) return []
        const p = this._player(id)
        if (!p || p.role !== 'prey' || !this._canAct(p) || p.hidden) return []
        const k = this.pickups.find((x) => x.key === pickupKey)
        if (!k || k.taken) return []
        if (Math.hypot(p.x - k.x, p.z - k.z) > RULES.pickups.rangeM) return [this._denied(p, 'pickup', 'too far')]
        if (p.hp >= RULES.hp) return [this._denied(p, 'pickup', 'full health')]
        k.taken = true
        p.hp = Math.min(RULES.hp, p.hp + RULES.pickups.heal)
        return [ev(ALL, 'pickupTaken', { key: k.key, id: p.id }), ev(ALL, 'hp', { id: p.id, hp: p.hp })]
    }

    escape(id, now) {
        if (!this._ready(now) || !this._live()) return []
        const p = this._player(id)
        if (!p || p.role !== 'prey' || !this._canAct(p) || p.hidden) return []
        if (!this.exit.open || p.room !== this.exit.room) return []
        if (p.escapeStart !== null) return []
        p.escapeStart = now
        return [ev(ALL, 'escapeStart', { id: p.id, ms: RULES.escape.holdMs })]
    }

    // ─── connection state ──────────────────────────────────────

    setAway(id, now) {
        if (!this._ready(now) || !this.placed || this.ended) return []   // leaving, away and resume also work while loading
        const p = this._player(id)
        if (!p || !this._alive(p) || p.awayAt !== null) return []
        p.awayAt = now
        return [ev(ALL, 'playerAway', { id: p.id })]
    }

    resume(id, now) {
        if (!this._ready(now) || !this.placed || this.ended) return []   // leaving, away and resume also work while loading
        const p = this._player(id)
        if (!p || p.awayAt === null) return []
        if (p.left || now - p.awayAt > RULES.away.limitMs) return [this._denied(p, 'resume', 'expired')]
        p.awayAt = null
        p.bankAt = now
        p.bank = 0
        p.lastMoveAt = now
        return [ev(ALL, 'playerBack', { id: p.id }), ev(to(p.id), 'resumed', { state: this.snapshot(p.id) })]
    }

    leave(id, now) {
        if (!this._ready(now) || !this.placed || this.ended) return []   // leaving, away and resume also work while loading
        const p = this._player(id)
        if (!p) return []
        const events = []
        this._leave(p, events)
        return events
    }

    // ─── what a player may know ────────────────────────────────

    snapshot(id) {
        const me = this._player(id)
        if (!me) return null
        const now = this.lastNow
        const prey = me.role === 'prey'
        const others = []
        for (const p of this.players.values()) {
            if (p.id === id) continue
            // a hidden prey is not in the hunter's view at all: the hunter must not learn it exists
            // the roster always lists every prey: a hidden one is not marked or dropped, or the hunter would know
            const status = p.left ? 'left' : p.escaped ? 'escaped' : p.role === 'prey' && p.hp <= 0 ? 'dead' : p.awayAt !== null ? 'away' : 'alive'
            const entry = { id: p.id, role: p.role, hp: p.hp, status }
            others.push(entry)
        }
        const hunter = this._hunter()
        return {
            started: this.started,
            ended: this.ended,
            winner: this.winner,
            hunterId: this.hunterId,
            exit: this.exit ? {
                open: this.exit.open,
                room: this.exit.open ? this.exit.room : null,
                finalLeftMs: this.exit.open && !this.ended ? Math.max(0, this.exit.finalAt - now) : null,
            } : { open: false, room: null, finalLeftMs: null },
            calmed: this.monitors.filter((m) => m.calmed).length,
            monitors: prey ? this.monitors.map((m) => ({ key: m.key, room: m.room, x: m.x, z: m.z, progress: Math.round(m.progress * 100) / 100, calmed: m.calmed })) : null,
            pulse: me.role === 'hunter' ? this.lastPulseBands.slice() : null,
            mine: prey ? { decoys: me.decoys, holding: this._holding(me, now), bpm: Math.round(me.bpm / RULES.heart.sendStepBpm) * RULES.heart.sendStepBpm } : null,   // rest of state: sent on change
            you: {
                id: me.id,
                role: me.role,
                hp: me.hp,
                status: me.left ? 'left' : me.escaped ? 'escaped' : me.role === 'prey' && me.hp <= 0 ? 'dead' : me.awayAt !== null ? 'away' : 'alive',
                x: me.x,
                z: me.z,
                ry: me.ry,
                lift: me.lift,
                room: me.room,
                hidden: me.hidden,
                phasing: me.phasingUntil > now,
                fear: prey ? Math.round(this._fearOf(me) * 100) / 100 : null,
                stunned: me.stunnedUntil > now,
                slowed: me.slowUntil > now,
                stamina: Math.round(me.stamina),
                escaping: me.escapeStart !== null,
                invulnerable: me.invulnUntil > now,
                chase: this.chase && (me.role === 'hunter' || this.chase.preyId === me.id) ? (me.role === 'hunter' ? this.chase.preyId : this.hunterId) : null,
                netReadyInMs: Math.max(0, me.netReadyAt - now),
                catchReadyInMs: Math.max(0, me.catchReadyAt - now),
                phaseReadyInMs: prey ? Math.max(0, me.phaseReadyAt - now) : null,
            },
            players: others,
            hunterPresent: hunter !== null && !hunter.left,
        }
    }
}

module.exports = { Match, RULES, correctionStats: () => ({ ...correctionTally }) }
