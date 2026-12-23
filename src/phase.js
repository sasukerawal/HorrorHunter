// src/phase.js — how the prey moves while it phases. Where it may cross is decided in shared/phase.js, the same rule
// as on the server; this file adds the furniture (only the page knows it) and the steps through the wall.
// Everything stays solid except the stretch of wall that is being crossed. Whoever is in a wall is always carried out.
import { probePhase, findGate, wallAhead, nearestStand, REACH, IN_WALL, CLEAR, BODY, WALL_HALF } from '../shared/phase.js'

const LAST_START_S = 0.3   // no new crossing in the last 0.3 s: it ends within the server's time, also on an uneven connection
const HINT_EVERY_S = 0.25
const WIDE = BODY + 0.005  // the page's collision counts touching as inside
const TALLEST = 3.2        // furniture up to here counts: the head of a jumping player

export class PhaseWalk {
    constructor(player, engine) {
        this.player = player
        this.engine = engine
        this.gate = null      // the wall we are in: a gate of shared/phase.js, plus out: the side we move to
        this.aim = null       // the gate that was in front when phase was pressed
        this.auto = null      // pressed while standing in front of a wall: walk through it
        this.hint = null      // 'through' while a phase here would cross a wall
        this._hintIn = 0
        this._no = null       // the last wall place that was not a gate, so it is not worked out every frame
    }

    // The world as shared/phase.js reads it
    geo() {
        const e = this.engine
        if (this._roomsOf !== e.rooms) {
            this._roomsOf = e.rooms
            this._rooms = e.rooms.map((r) => ({ id: r.name, x0: r.x - r.w / 2, x1: r.x + r.w / 2, z0: r.z - r.h / 2, z1: r.z + r.h / 2 }))
        }
        const rooms = this._rooms
        const fits = (o, x, z, axis, line, s) => o.axis === axis && Math.abs((axis === 'x' ? z : x) - line) < 0.01 &&
            Math.abs(s - (axis === 'x' ? x : z)) <= o.width / 2 - BODY
        return {
            rooms,
            passage: (axis, line, s) => e.doors.some((d) => d.isOpen && fits(d, d.position.x, d.position.z, axis, line, s)) ||
                (e.mapData?.vents ?? []).some((v) => fits(v, v.x, v.z, axis, line, s)),
            free: (x, z, axis, line) => {
                for (const r of rooms) {   // a wall belongs to both of its rooms, so on a line both lists are read
                    if (x < r.x0 - BODY || x > r.x1 + BODY || z < r.z0 - BODY || z > r.z1 + BODY) continue
                    for (const { box } of e.collisionEntriesOf(r.id)) {
                        if (box.max.y <= 0.05 || box.min.y >= TALLEST) continue
                        if (box.max.x < x - WIDE || box.min.x > x + WIDE || box.max.z < z - WIDE || box.min.z > z + WIDE) continue
                        // the wall or door on the line itself
                        if (axis && box.min[axis === 'x' ? 'z' : 'x'] >= line - WALL_HALF - 0.01 && box.max[axis === 'x' ? 'z' : 'x'] <= line + WALL_HALF + 0.01) continue
                        return false
                    }
                }
                return true
            },
        }
    }

    // What a phase would do now. The way we walk counts first, then the way we look.
    probe() {
        const p = this.player, geo = this.geo()
        const look = { dx: -Math.sin(p.euler.y), dz: -Math.cos(p.euler.y) }
        const walks = p._moveDir.x !== 0 || p._moveDir.z !== 0
        const dir = walks ? { dx: p._moveDir.x, dz: p._moveDir.z } : look
        const { x, z } = p.position
        const r = probePhase(geo, x, z, dir.dx, dir.dz)
        if (walks && !r.gate) {
            const q = probePhase(geo, x, z, look.dx, look.dz)
            if (q.gate) return { ...q, x, z, ...look, walks }
        }
        return { ...r, x, z, ...dir, walks }
    }

    begin(probe) {
        this.gate = this._no = null
        this.aim = probe.gate ?? null
        this.auto = probe.walks ? null : this.aim
        this.hint = null
    }

    busy() { return this.gate !== null && !this.player.isHiding }
    reset() { this.gate = this.aim = this.auto = this._no = null }

    // Nobody touches the controls: walk on through the wall that was in front
    assist(dir) {
        const g = this.auto
        if (!g) return
        if (dir.x !== 0 || dir.z !== 0 || !this.player.isPhasing) { this.auto = null; return }
        if (g.axis === 'x') dir.z = g.sign
        else dir.x = g.sign
    }

    // One movement step. Returns true when it is done here, false when the normal collision has to do it (delta may be changed).
    step(delta, dt) {
        const p = this.player, pos = p.position
        if (this.gate && !this._inGate()) this.gate = null   // moved away, for example by a correction
        if (!this.gate) {
            if (p.phaseTimer < LAST_START_S || !this._enter(delta, dt)) return false
        }
        const g = this.gate
        const C = g.axis === 'x' ? 'z' : 'x', S = g.axis
        const c = pos[C] - g.line
        let dc = delta[C]
        const over = p.phaseTimer <= 0
        if (over) g.out = c === 0 ? g.out : Math.sign(c)          // time is up: out at the nearest side
        else if (Math.abs(dc) > 1.5 * dt) g.out = Math.sign(dc)    // the player decides, and may turn round
        if (over || Math.abs(dc) <= 1.5 * dt) {                     // nobody stops or strolls inside a wall
            dc = g.out * p.baseSpeed * dt
            p.velocity[C] = g.out * p.baseSpeed
        }
        const next = c + dc
        if (next * c > 0 && Math.abs(next) < Math.abs(c) && Math.abs(next) >= IN_WALL) {   // almost at the wall
            pos[C] = g.line + next
            this.gate = null
        } else if (Math.abs(next) >= IN_WALL) {
            pos[C] = g.line + Math.sign(next) * CLEAR
            this.gate = this.aim = this.auto = null
        } else pos[C] = g.line + next
        pos[S] = Math.min(Math.max(pos[S] + delta[S], g.lo), g.hi)
        pos.y += delta.y
        p.wallContact = false
        return true
    }

    _inGate() {
        const g = this.gate, pos = this.player.position
        const s = pos[g.axis], c = pos[g.axis === 'x' ? 'z' : 'x'] - g.line
        return Math.abs(c) < IN_WALL && s >= g.lo - 0.02 && s <= g.hi + 0.02
    }

    // Touching a wall: open its gate, or slide along to it. true when we are in the gate now.
    _enter(delta, dt) {
        const p = this.player, pos = p.position, len = Math.hypot(p._moveDir.x, p._moveDir.z)
        if (len < 0.01) return false
        const dir = { x: p._moveDir.x / len, z: p._moveDir.z / len }   // a stick pushed half way counts too


        const ways = Math.abs(dir.x) > Math.abs(dir.z) ? ['x', 'z'] : ['z', 'x']
        for (const C of ways) {
            if (Math.abs(dir[C]) < 0.5) continue
            const S = C === 'x' ? 'z' : 'x', sign = Math.sign(dir[C])
            const w = wallAhead(this._rooms ?? this.geo().rooms, pos.x, pos.z, S, sign)
            if (!w) continue
            const aim = this.aim && this.aim.axis === S && this.aim.line === w.line && this.aim.sign === sign ? this.aim : null
            const slide = (g) => {   // along the wall to the gate
                const gap = w.s < g.lo ? g.lo - w.s : g.hi - w.s
                delta[S] = Math.sign(gap) * Math.min(Math.abs(gap) + 1e-4, p.baseSpeed * dt)
                delta[C] = 0
                return false
            }
            const within = (g) => w.s >= g.lo - 0.02 && w.s <= g.hi + 0.02
            const beside = aim && !within(aim) && Math.abs(w.s - (aim.lo + aim.hi) / 2) < 1.6
            if (beside && aim.way === 'side' && w.dist < REACH + 0.1) return slide(aim)
            if (w.dist > IN_WALL + Math.abs(delta[C]) + 0.03) continue
            const no = this._no
            if (!beside && no && no.line === w.line && no.S === S && Math.abs(no.s - w.s) < 0.1 && no.doors === this.engine._doorStateVersion) continue
            const geo = this.geo()
            if (geo.passage(S, w.line, w.s)) continue
            const g = aim && within(aim) ? aim : findGate(geo, pos.x, pos.z, S, sign)
            if (!g.ok && beside) return slide(aim)
            if (!g.ok) { this._no = { line: w.line, S, s: w.s, doors: this.engine._doorStateVersion }; continue }
            if (within(g)) {

 this.gate = { ...g, out: sign }; return true }
            return slide(g)
        }
        return false
    }

    // The nearest free place for a player who is inside something (a correction, a door that closed on them)
    freeSpot() { const { x, z } = this.player.position; return nearestStand(this.geo(), x, z) }

    // A few times a second: would a phase cross a wall here?
    updateHint(dt, ready) {
        this._hintIn -= dt
        if (this._hintIn > 0) return
        this._hintIn = HINT_EVERY_S
        this.hint = ready && this.probe().gate ? 'through' : null
    }
}
