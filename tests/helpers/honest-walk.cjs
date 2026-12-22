// tests/helpers/honest-walk.cjs — a fake client that plays by the rules: it walks only where the map lets a player
// walk (the same wall and room checks the server uses, from a Match built on the same map), at the speeds of
// src/player.js (hunter 5.0 m/s, prey 6.25 m/s, fear adds up to 15 %, the prey dash is 2.5x for 0.3 s every 1.5 s),
// it does not jump in a vent, and it takes its time from its own clock, so a late tick is walked, not skipped.
const HUNTER_SPEED = 5.0        // src/player.js HUNTER_BASE_SPEED
const PREY_SPEED = 6.25         // src/player.js PREY_BASE_SPEED = 5 * 1.25
const FEAR_SPEED_UP = 0.15      // server RULES.speed.fearBoost: prey speed rises by at most 15 % with fear
const DASH_MULT = 2.5           // src/player.js dash
const DASH_S = 0.3
const DASH_EVERY_S = 1.5
const JUMP_EVERY_S = 2.5        // a prey jump every 2.5 s, from the ground

// Rooms are centred rectangles (x, z, w, d) in the map file.
function roomRect(map, id) {
    const r = map.rooms.find((x) => x.id === id)
    return r ? { x0: r.x - r.w / 2, x1: r.x + r.w / 2, z0: r.z - r.d / 2, z1: r.z + r.d / 2 } : null
}

class HonestWalker {
    // geo: a Match on the same map (only its geometry helpers are used); rng: () => [0, 1)
    // cheat (tests only, default honest): { mult: speed factor, through: walk through walls,
    //   teleportAtS: once, 3 m ahead at that time, noAdopt: ignore corrections }
    constructor(geo, map, role, pos, rng, cheat = null) {
        this.cheat = cheat || {}
        this.teleported = false
        this.geo = geo
        this.map = map
        this.role = role
        this.rng = rng
        this.x = pos.x
        this.z = pos.z
        this.ry = 0
        this.fear = 0
        this.target = null
        this.last = null
        this.dashOffset = rng() * DASH_EVERY_S
        this.jumpOffset = rng() * JUMP_EVERY_S
        this.jumpStart = null
        this.lift = 0
    }

    // speed now, in m/s, as src/player.js has it
    speed(nowS) {
        const base = this.role === 'hunter' ? HUNTER_SPEED : PREY_SPEED * (1 + FEAR_SPEED_UP * this.fear)
        if (this.role !== 'prey') return base * (this.cheat.mult || 1)
        const inDash = ((nowS + this.dashOffset) % DASH_EVERY_S) < DASH_S
        this.dashing = inDash
        return (inDash ? base * DASH_MULT : base) * this.speedMult(nowS)
    }

    // speed factor: a constant (cheat.mult), or alternating between hi and lo every period seconds (cheat.osc)
    speedMult(nowS) {
        const c = this.cheat
        if (c.osc) return Math.floor(nowS / c.osc.period) % 2 === 0 ? c.osc.hi : c.osc.lo
        return c.mult || 1
    }

    open(a, b) {
        const g = this.geo
        if (g._roomAt(b.x, b.z) === null) return false
        if (this.cheat.through) return true
        return !g._blocked(a.x, a.z, b.x, b.z, (k) => g._gateOpenForMove(k, this.role))
    }

    // a random point inside the room the player stands in, reachable in a straight line
    pickTarget() {
        if (this.cheat.through) {
            // any room, across the walls: the server's wall check is what stops it
            const rooms = this.map.rooms
            const r = roomRect(this.map, rooms[Math.floor(this.rng() * rooms.length)].id)
            this.target = { x: r.x0 + 0.8 + this.rng() * (r.x1 - r.x0 - 1.6), z: r.z0 + 0.8 + this.rng() * (r.z1 - r.z0 - 1.6) }
            return
        }
        const room = this.geo._roomAt(this.x, this.z)
        const rect = room ? roomRect(this.map, room) : null
        for (let i = 0; rect && i < 30; i++) {
            const tx = rect.x0 + 0.8 + this.rng() * (rect.x1 - rect.x0 - 1.6)
            const tz = rect.z0 + 0.8 + this.rng() * (rect.z1 - rect.z0 - 1.6)
            if (this.open({ x: this.x, z: this.z }, { x: tx, z: tz })) {
                this.target = { x: tx, z: tz }
                return
            }
        }
        this.target = { x: this.x, z: this.z }   // nothing reachable from here: stand for a moment
    }

    // the server corrected us: adopt its position, and pick a new walk
    adopt(x, z) {
        if (this.cheat.noAdopt) return
        this.x = x
        this.z = z
        this.target = null
    }

    // one step of the walk, from the previous step to now (both in ms)
    step(nowMs) {
        const nowS = nowMs / 1000
        const dt = this.last === null ? 0 : Math.min(0.5, (nowMs - this.last) / 1000)
        this.last = nowMs
        // the jump: airborne 0.78 s, parabola height, never in a vent
        const sinceJump = (nowS + this.jumpOffset) % JUMP_EVERY_S
        this.lift = 0
        if (this.role === 'prey' && sinceJump < 0.78 && !this.geo.inVent({ x: this.x, z: this.z })) {
            const t = sinceJump
            this.lift = Math.max(0, Math.round((7 * t - 9 * t * t) * 100))
        }
        if (!this.teleported && this.cheat.teleportAtS !== undefined && nowS >= this.cheat.teleportAtS) {
            this.teleported = true
            if (!this.target) this.pickTarget()
            const d = Math.hypot(this.target.x - this.x, this.target.z - this.z) || 1
            this.x += ((this.target.x - this.x) / d) * 3
            this.z += ((this.target.z - this.z) / d) * 3
        }
        if (!this.target) this.pickTarget()
        const budget = this.speed(nowS) * dt
        const dx = this.target.x - this.x
        const dz = this.target.z - this.z
        const dist = Math.hypot(dx, dz)
        if (dist > 1e-6 && budget > 0) {
            const k = Math.min(1, budget / dist)
            const next = { x: this.x + dx * k, z: this.z + dz * k }
            if (this.open({ x: this.x, z: this.z }, next)) {
                this.x = next.x
                this.z = next.z
                this.ry = Math.atan2(dx, dz)
                if (dist - budget <= 0.05) this.target = null   // arrived: next step picks a new target
            } else {
                this.target = null   // blocked on the way: a new target next step
            }
        } else if (dist <= 1e-6) {
            this.target = null
        }
        return { x: this.x, z: this.z, ry: this.ry, lift: this.lift, rx: Math.round(20 * Math.sin(nowS / 0.7)) }
    }
}


// the cheat settings per kind; epoch: 'honest' echoes the server's epoch, 'stale' always 0, 'future' always 1e6
const KIND = {
    honest: { cheat: null },
    'fast1.3': { cheat: { mult: 1.3 } },
    'fast1.5': { cheat: { mult: 1.5 } },
    'fast2': { cheat: { mult: 2 } },
    'fast2-noadopt': { cheat: { mult: 2, noAdopt: true } },
    teleport: { cheat: { teleportAtS: 10 } },
    wall: { cheat: { through: true } },
    stale: { cheat: { mult: 2 }, epoch: 'stale' },
    future: { cheat: { mult: 2 }, epoch: 'future' },
    // dashes but never reports them: the server does not use the report, so this equals honest
    nodash: { cheat: null, noReportDash: true },
    // claims the maximum fear all the time: the speed allowance counts client-reported fear
    fearclaim: { cheat: null, claimFear: 1 },
}
// also: mult:X (a constant speed factor) and osc:HI:LO:PERIOD (alternating speed factors, period in s)
function specOf(kind) {
    if (KIND[kind]) return KIND[kind]
    const parts = kind.split(':')
    if (parts[0] === 'mult') return { cheat: { mult: Number(parts[1]) } }
    if (parts[0] === 'osc') return { cheat: { osc: { hi: Number(parts[1]), lo: Number(parts[2]), period: Number(parts[3]) } } }
    throw new Error('unknown kind ' + kind)
}


module.exports = { HonestWalker, roomRect, HUNTER_SPEED, PREY_SPEED, DASH_MULT, cheatFor: specOf, KIND }
