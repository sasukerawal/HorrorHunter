// tests/helpers/page-world.mjs — the page's own map, collision and player in plain Node, with a server Match and a
// connection with delay between them. Nothing is drawn: the canvas is a stand-in.
import { registerHooks, createRequire } from 'node:module'
const require = createRequire(import.meta.url)
registerHooks({   // the bundler loads json without an attribute, Node does not
    load(url, ctx, next) {
        if (!url.endsWith('.json')) return next(url, ctx)
        return next(url, { ...ctx, importAttributes: { type: 'json' } })


    },
})
const pixels = (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) })
const context = () => new Proxy({}, {
    get: (t, k) => k in t ? t[k] : k === 'createImageData' ? pixels : k === 'getImageData' ? (x, y, w, h) => pixels(w, h)
        : String(k).startsWith('create') ? () => ({ addColorStop() {} }) : k === 'measureText' ? () => ({ width: 10 }) : () => {},
    set: (t, k, v) => { t[k] = v; return true },
})
const element = () => ({ width: 1, height: 1, style: {}, dataset: {}, getContext: context, addEventListener() {}, appendChild() {}, classList: { add() {}, remove() {}, toggle() {}, contains: () => false } })
globalThis.ImageData ??= class { constructor(data, w, h) { Object.assign(this, { data, width: w, height: h }) } }
globalThis.document ??= { createElement: element, getElementById: () => null, addEventListener() {}, documentElement: element(), body: element(), hidden: false }
globalThis.window ??= Object.assign(globalThis, { addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) })

globalThis.MessageChannel = class { constructor() { this.port1 = {}; this.port2 = { postMessage() {} } } }   // the real one keeps Node running
console.log = () => {}   // the page's own messages

export const THREE = await import('three')


const { Engine } = await import('../../src/engine.js')
const { buildRuntimeMap, MAPS } = await import('../../src/mapRuntime.js')
const { Player } = await import('../../src/player.js')
const { createNet } = await import('../../src/net.js')
const { Match, RULES } = require('../../server/match.cjs')
export { MAPS, RULES, Match }

const FRAME = 1000 / 60

export class World {
    constructor(mapId) {
        this.map = MAPS[mapId]
        const e = this.engine = Object.create(Engine.prototype)
        const m = buildRuntimeMap(new THREE.Scene(), { quality: 'low', mapId })
        Object.assign(e, {
            scene: new THREE.Scene(), mapData: m, collisionMeshes: m.collisionMeshes, doors: m.doors, ventZones: m.ventZones ?? [], lockers: m.lockers,
            rooms: m.rooms, roomConnections: new Map(m.rooms.map((r) => [r.name, []])), cachedCollisionMeshes: [], _doorStateVersion: 0, _newMap: true,
        })
        for (const d of e.doors) for (const [a, b] of [d.rooms, [...d.rooms].reverse()]) e.roomConnections.get(a).push({ neighbor: b, door: d })
        for (const v of m.vents ?? []) for (const [a, b] of [[v.a, v.b], [v.b, v.a]]) e.roomConnections.get(a).push({ neighbor: b, door: null })
        e._rebuildCollisionCache()
        this.now = 1e6
        this.match = new Match({ map: this.map, players: ['h', 'p'], hunterId: 'h', seed: 3 })
        this.match.start(this.now)
        this.me = this.match.players.get('p')
        const correct = this.match._correction
        this.match._correction = (p, reason, m) => { this.why.push(reason + ' ' + (m ?? 0).toFixed(2)); return correct.call(this.match, p, reason, m) }
        this.why = []
        this.player = new Player({ position: new THREE.Vector3(), quaternion: new THREE.Quaternion() }, e)
        this.player.setRole('prey', new THREE.Vector3(this.me.x, 1.7, this.me.z))
        this.player.onPhaseStart = (from) => { this.started++; this.net.phase(from) }
        this.player.onPhaseDenied = (reason) => { this.denied = reason }
    }

    // delay and jitter: one way, ms. Packets stay in order, as over TCP.
    reset(x, z, yaw, { delay = 0, jitter = 0, rand = Math.random } = {}) {
        const p = this.player, me = this.me
        this.now += 60000
        this.match.startedAt = this.now - 1000
        this.match.ended = false
        this.match.openAt = this.match.exit.finalAt = Infinity
        this.why = []; this.up = []; this.down = []; this.log = []; this.lastUp = this.lastDown = 0; this.started = 0; this.denied = null; this.nextTick = this.now
        this.lag = () => delay + (rand() * 2 - 1) * jitter
        let hear = null
        this.net = createNet({ now: () => this.now, socket: {
            connected: true, on() {}, onAny: (f) => { hear = f },
            emit: (type, data) => { this.lastUp = Math.max(this.lastUp, this.now + this.lag()); this.up.push([this.lastUp, type, data]) },
        } })
        this.hear = (type, d) => hear(type, d)
        const h = this.match.players.get('h')
        const far = this.map.rooms.reduce((a, b) => (Math.hypot(b.x - x, b.z - z) > Math.hypot(a.x - x, a.z - z) ? b : a))
        Object.assign(h, { x: far.x, z: far.z, room: far.id })
        Object.assign(me, { x, z, reqX: x, reqZ: z, room: this.match._roomAt(x, z), hp: 3, stamina: 100, hidden: null, phasingUntil: 0, phaseReadyAt: 0, phaseOutAt: null,
            bank: 99, bank10: 99, bankAt: this.now, lift: 0, airSince: null, groundAt: -Infinity, epoch: 0, ry: yaw, history: [], awayAt: null, escapeStart: null, bpm: 65 })
        p.releaseInputs()
        p.phaseWalk.reset()
        p.position.set(x, 1.7, z); p.velocity.set(0, 0, 0); p.euler.set(0, yaw, 0); p._moveDir.set(0, 0, 0)
        Object.assign(p, { height: 1.7, isPhasing: false, phaseTimer: 0, phaseCooldown: 0, stamina: 100, spawnSettleTimer: 0, isOnGround: true, isDashing: false, dashCooldown: 0, dashTimer: 0, isHiding: false, jumpBufferTimer: 0, coyoteTimer: 0 })
    }

    setDoor(door, open) {
        this.engine._applyDoorState(door, open)
        if (open) this.match.doorOpen.add(door.key)
        else this.match.doorOpen.delete(door.key)
    }

    toPage(events) {
        for (const { to, type, ...d } of events) {
            if (to.scope === 'player' && to.id !== 'p') continue
            if (type === 'correction' || type === 'denied') { this.log.push({ type, ...d }); this.lastDown = Math.max(this.lastDown, this.now + this.lag()); this.down.push([this.lastDown, type, d]) }
        }
    }

    // one frame of the page, and whatever reaches the server meanwhile
    frame(ms = FRAME) {
        this.now += ms
        while (this.up.length && this.up[0][0] <= this.now) {
            const [at, type, d] = this.up.shift()
            this.toPage(type === 'phase' ? this.match.phase('p', at, d.x === undefined ? null : d) : this.match.move('p', d, at))
        }
        while (this.now >= this.nextTick) { this.toPage(this.match.tick(this.now)); this.nextTick += 50 }
        while (this.down.length && this.down[0][0] <= this.now) {
            const [, type, d] = this.down.shift()
            this.hear(type, d)
            if (type === 'denied' && d.action === 'phase') this.player.phaseRefused(d.reason, 0)
        }
        const p = this.player, dt = Math.min(ms / 1000, 0.05)
        const f = this.net.reconcile(p.position, dt)
        p.position.x = f.x; p.position.z = f.z
        p.update(dt, {}, 0, ms / 1000)
        this.net.move(p.position.x, p.position.z, p.euler.y, undefined, { lift: Math.max(0, Math.round((p.position.y - 1.7) * 100)), rx: 0 })
    }

    run(ms, each = null, frameMs = FRAME) { for (let t = 0; t < ms; t += frameMs) { if (each && each(t) === true) return; this.frame(frameMs) } }

    stuck() { return this.player._isInsideAnyCollider(this.player.position) }
    room() { return this.engine.findRoomContaining(this.player.position) }
    corrections() { return this.log.filter((e) => e.type === 'correction').length }
    free(x, z, y = 1.7) { return !this.player._isInsideAnyCollider(new THREE.Vector3(x, y, z)) }

    // from (x, z) a body can walk to a place `far` metres away (closed doors stay closed)
    canLeave(x, z, far = 2.5, y = 1.7) {
        const seen = new Set(['0,0']), queue = [[0, 0]]
        while (queue.length) {
            const [i, j] = queue.shift()
            if (Math.hypot(i, j) * 0.1 >= far) return true
            for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
                const k = (i + a) + ',' + (j + b)
                if (seen.has(k)) continue
                seen.add(k)
                if (this.free(x + (i + a) * 0.1, z + (j + b) * 0.1, y)) queue.push([i + a, j + b])
            }
        }
        return false
    }
}

export const yawTo = (dx, dz) => Math.atan2(-dx, -dz)
