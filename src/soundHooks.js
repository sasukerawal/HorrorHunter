// src/soundHooks.js — the game's side of src/audio.js. main.js calls update() once per frame and event() for things that happen.
// It only uses what the server sent: other players are heard from their sent positions, never from anything else.
// Footstep floor comes from the room (src/floors.js), else from the map.
import { floorKind, stepOf } from './floors.js'

const FLOOR_BY_MAP = { hospital: 'tile', lab: 'metal', overgrown: 'moss' }
const EVENT_KIND = { door: 'door', locker: 'locker', firstaid: 'firstaid', net: 'netshot', powerdown: 'powerdown' }
const HALL_AREA = 80        // a room bigger than this (w x d, m) is a hall, else a corridor
const MONITOR_RANGE = 8      // a heart monitor is heard within this many metres, in the listener's room
const PREY_HEART_RANGE = 10  // a prey's heartbeat is heard within this many metres (hunter only)

// Listener yaw from the camera's world forward direction (dx, dz). Pitch does not change it.
// audio.js forward is (-sin yaw, -cos yaw), so this gives back the yaw the camera looks along.
export function listenerYaw(dx, dz) {
    return Math.atan2(-dx, -dz)
}

// The nearest heart monitor in the listener's room, within range; null if none
function nearestMonitor(s) {
    let best = null, bestD = MONITOR_RANGE
    for (const m of s.monitors || []) {
        if (s.room && m.room && m.room !== s.room.name) continue
        const d = Math.hypot(m.x - s.listener.x, m.z - s.listener.z)
        if (d <= bestD) { best = m; bestD = d }
    }
    return best
}

// Peers the server sent, not hidden and not phasing: the only ones heard
const audible = (p) => p && p.sent && !p.hidden && !p.phasing

export function createSoundHooks(audio) {
    let map = 'hospital'
    let roomKey = null
    let monitorKey = null
    let heartKey = null
    let exitKey = null
    let preyHeartTimer = 0
    const stepsAt = (room) => { const s = stepOf(floorKind(map, room)); return { stepVol: s.vol, stepDist: s.dist } }
    const lastPos = new Map()   // peer id -> {x, z}, from sent positions only

    return {
        // Map loaded: the ambience and the footstep floor follow it
        setMap(id) {
            map = FLOOR_BY_MAP[id] ? id : 'hospital'
            audio.setMap(id)
        },

        // Once per frame. state: {
        //   listener {x, z, yaw}      own player, or the watch camera while watching (yaw from listenerYaw)
        //   room {name, w, d} | null   current room (null: no room change)
        //   fear 0..1, bpm, moving bool, speed (own, m/s)
        //   monitors [{x, z, room}]    heart monitors on the map; the nearest one in the room, within 8 m, is heard
        //   hearts [{x, z}]            the big heart(s); heard on the Lab map only
        //   exit {x, z, state} | null  state: 'closed' | 'powering' | 'open'
        //   peers [{id, x, z, sent, hidden, phasing, los, floor?}]   sent: the server sent this player
        //   preyBpm                    the prey's heartbeat rate (hunter only; omit otherwise)
        // }
        update(dt, s) {
            audio.setListener(s.listener.x, s.listener.z, s.listener.yaw)

            const room = s.room ? (s.room.w * s.room.d > HALL_AREA ? 'hall' : 'corridor') : null
            if (room && room !== roomKey) { roomKey = room; audio.setRoom(room) }

            const own = floorKind(map, s.room?.name)
            audio.setOwnFloor?.(own || FLOOR_BY_MAP[map], stepOf(own).vol)

            const mon = nearestMonitor(s)
            const monKey = mon ? `${mon.x},${mon.z}` : null
            if (monKey !== monitorKey) { monitorKey = monKey; audio.setMonitor(mon ? mon.x : null, mon ? mon.z : null) }

            const heart = map === 'lab' && s.hearts && s.hearts.length ? s.hearts[0] : null
            const heKey = heart ? `${heart.x},${heart.z}` : null
            if (heKey !== heartKey) { heartKey = heKey; audio.setBigHeart(heart ? heart.x : null, heart ? heart.z : null) }

            if (s.exit) {
                const k = `${s.exit.x},${s.exit.z},${s.exit.state}`
                if (k !== exitKey) { exitKey = k; audio.setExit(s.exit.x, s.exit.z, s.exit.state) }
            }

            // Other players: only the ones the server sent, not hidden, not phasing. Speed is measured from their sent positions.
            const list = []
            const seen = new Set()
            for (const p of s.peers || []) {
                if (!audible(p)) continue
                seen.add(p.id)
                const prev = lastPos.get(p.id)
                const speed = prev && dt > 0 ? Math.hypot(p.x - prev.x, p.z - prev.z) / dt : 0
                lastPos.set(p.id, { x: p.x, z: p.z })
                list.push({ id: p.id, x: p.x, z: p.z, speed, floor: p.floor || floorKind(map, p.room) || FLOOR_BY_MAP[map], ...stepsAt(p.room), los: p.los !== false })
            }
            for (const id of lastPos.keys()) if (!seen.has(id)) lastPos.delete(id)
            audio.updatePeers(list, dt)

            // Hunter hears the heart of the nearest audible prey within 10 m, at the prey's bpm
            let near = null, nearD = PREY_HEART_RANGE
            for (const p of list) {
                const d = Math.hypot(p.x - s.listener.x, p.z - s.listener.z)
                if (d < nearD) { near = p; nearD = d }
            }
            if (near && s.preyBpm) {
                preyHeartTimer += dt
                const interval = 60 / Math.min(190, Math.max(40, s.preyBpm))
                if (preyHeartTimer >= interval) { preyHeartTimer = 0; audio.playAt('pulse', near.x, near.z, { vol: 0.6 }) }
            } else {
                preyHeartTimer = 0
            }

            // Own sounds: footsteps by own movement, heartbeat by bpm, the drone by fear
            audio.update(dt, s.fear, s.moving, s.bpm, Infinity, true, s.speed, null)
        },

        // Events from the game. kind: 'door' | 'locker' | 'firstaid' | 'net' (another hunter's net) | 'exitOpen'
        event(kind, x, z) {
            if (kind === 'exitOpen') { audio.setExit(x, z, 'open'); return }
            const k = EVENT_KIND[kind]
            if (k) audio.playAt(k, x, z)
        },
    }
}

// Our own door press plays its sound at the press. The server then echoes doorChanged for the same door;
// that echo is skipped if it comes within 1 s. A press the server rejects expires, so it cannot swallow a later change.
export const OWN_DOOR_MS = 1000
export function createOwnDoorGate(now = () => performance.now()) {
    const presses = new Map()   // door key -> time of our press
    return {
        press(key) { presses.set(key, now()) },
        // true if this door change is the echo of our own press (consumes the press either way)
        echo(key) {
            const t = presses.get(key)
            presses.delete(key)
            return t !== undefined && now() - t <= OWN_DOOR_MS
        },
    }
}
