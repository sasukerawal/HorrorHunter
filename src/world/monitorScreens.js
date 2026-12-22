// src/world/monitorScreens.js — the heart monitor as its own object: a wheeled cart with a pole, a cable to an
// electrode pad and a screen facing into the room. The static cart goes into the room's prop buckets (plus one
// collider on its base). The screen line, progress bar and floor glow are ONE additive mesh for all monitors,
// so the whole set costs one draw call. Additive blending: the dark screen shows only the bright line, and the
// glow adds light to the floor without a light source.
//
// States, per monitor:
//   'wild'     jagged, fast red line sweeping across
//   'calming'  slow round green wave, thin green progress bar
//   'calmed'   dark screen with one flat green line, glow dimmed

import * as THREE from 'three'

const SCREEN_W = 0.72, SCREEN_H = 0.46, SCREEN_Y = 1.17, SCREEN_AT = 0.152   // m; the line lies just in front of the bezel
const SEG = 90               // points on the pulse line
const FAN = 20               // segments of the floor glow
const FAN_V = FAN + 2        // its vertices: the centre and a closed rim
const LINE_T = 0.009         // half the line's thickness (m)
const RED = [1.0, 0.16, 0.12], GREEN = [0.3, 1.0, 0.45]
const GLOW_RED = [0.075, 0.016, 0.011], GLOW_GREEN = [0.018, 0.07, 0.032]

// One heartbeat over p = 0..1 (P wave, QRS spike, T wave), about -0.3..1.
const bump = (p, at, w) => Math.exp(-((p - at) ** 2) / (2 * w * w))
const beat = (p) => 0.14 * bump(p, 0.2, 0.035) - 0.16 * bump(p, 0.36, 0.012) + bump(p, 0.4, 0.014) - 0.3 * bump(p, 0.445, 0.014) + 0.26 * bump(p, 0.66, 0.05)

// Facing: into the room, from the nearest wall. Returns { o: [x,z], f: [fx,fz], r: [rx,rz] }.
export function monitorFrame(mon, room) {
    const dists = [
        [mon.x - room.x0, [1, 0]],
        [room.x1 - mon.x, [-1, 0]],
        [mon.z - room.z0, [0, 1]],
        [room.z1 - mon.z, [0, -1]],
    ]
    dists.sort((a, b) => a[0] - b[0])
    const f = dists[0][1]
    return { o: [mon.x, mon.z], f, r: [f[1], -f[0]] }
}

// Local point in world space: u along the screen, v up, w forward from the cart's front.
function P(fr, u, v, w) {
    return [fr.o[0] + fr.r[0] * u + fr.f[0] * w, v, fr.o[1] + fr.r[1] * u + fr.f[1] * w]
}

// Static cart: drawer block on wheels, poles, screen in a pale case, cable and electrode pad. One collider for the whole cart.
export function buildMonitorCart(fr, addBox, addCollider) {
    const pale = [0.62, 0.66, 0.66], grey = [0.36, 0.39, 0.4], dark = [0.02, 0.025, 0.028], red = [0.5, 0.09, 0.07]
    const span = (u0, u1, v0, v1, w0, w1) => {
        const a = P(fr, u0, v0, w0), b = P(fr, u1, v1, w1)
        return { min: a.map((n, i) => Math.min(n, b[i])), max: a.map((n, i) => Math.max(n, b[i])) }
    }
    const box = (u0, u1, v0, v1, w0, w1, rgb) => { const s = span(u0, u1, v0, v1, w0, w1); addBox(s.min, s.max, rgb) }
    for (const u of [-0.24, 0.24]) for (const w of [-0.16, 0.16]) box(u - 0.03, u + 0.03, 0, 0.08, w - 0.03, w + 0.03, dark)
    box(-0.3, 0.3, 0.08, 0.7, -0.2, 0.2, pale)                                // drawer block
    for (const v of [0.12, 0.32, 0.52]) {
        box(-0.27, 0.27, v, v + 0.16, 0.2, 0.212, grey)                       // drawer fronts and handles
        box(-0.09, 0.09, v + 0.07, v + 0.095, 0.212, 0.235, dark)
    }
    box(-0.33, 0.33, 0.7, 0.73, -0.23, 0.23, grey)                            // top plate
    for (const u of [-0.12, 0.12]) box(u - 0.018, u + 0.018, 0.73, 0.95, -0.02, 0.02, dark)
    const W = SCREEN_W / 2, H = SCREEN_H / 2
    box(-W - 0.06, W + 0.06, SCREEN_Y - H - 0.07, SCREEN_Y + H + 0.05, -0.08, 0.13, pale)
    box(-W - 0.015, W + 0.015, SCREEN_Y - H - 0.015, SCREEN_Y + H + 0.015, 0.13, 0.142, dark)
    box(W + 0.02, W + 0.045, SCREEN_Y - H - 0.045, SCREEN_Y - H - 0.02, 0.13, 0.145, red)   // alarm button
    box(-W - 0.085, -W - 0.06, 0.62, SCREEN_Y - 0.1, 0.02, 0.045, dark)       // cable down the side
    box(-W - 0.12, -W - 0.03, 0.56, 0.63, 0.0, 0.07, [0.8, 0.8, 0.76])        // electrode pad
    const all = span(-W - 0.06, W + 0.06, 0, SCREEN_Y + H + 0.05, -0.23, 0.23)
    addCollider(all.min, all.max)
}

// One additive mesh for all screens. list: [{ id, frame }]
export function createMonitorScreens(list, material) {
    const perMon = FAN_V + 2 * (SEG + 1) + 8        // vertices per monitor: glow, line, progress bar, screen back light
    const nV = list.length * perMon
    const pos = new Float32Array(nV * 3)
    const col = new Float32Array(nV * 3)
    const index = []
    const state = list.map(() => ({ state: 'wild', progress: 0 }))

    list.forEach((m, i) => {
        const b = i * perMon
        // floor glow fan: centre vertex then rim
        const c = P(m.frame, 0, 0.02, 0.8)
        pos.set(c, b * 3)
        for (let k = 0; k <= FAN; k++) {
            const a = (k / FAN) * Math.PI * 2
            const p = P(m.frame, Math.cos(a) * 0.95, 0.02, 0.95 + Math.sin(a) * 0.95)
            pos.set(p, (b + 1 + k) * 3)
        }
        for (let k = 0; k < FAN; k++) index.push(b, b + 1 + k, b + 2 + k)
        // pulse line strip: 2 vertices per point (top and bottom edge)
        const lb = b + FAN_V
        for (let k = 0; k < SEG; k++) {
            const a = lb + 2 * k, bb = lb + 2 * k + 2
            index.push(a, a + 1, bb, a + 1, bb + 1, bb)
        }
        // progress bar: 4 vertices, 2 triangles
        const pb = lb + 2 * (SEG + 1)
        index.push(pb, pb + 1, pb + 2, pb, pb + 2, pb + 3)
        const sb = pb + 4
        index.push(sb, sb + 1, sb + 2, sb, sb + 2, sb + 3)
        const at = (u, v) => P(m.frame, u, SCREEN_Y + v, SCREEN_AT - 0.004)
        ;[[-1, 1], [1, 1], [1, -1], [-1, -1]].forEach(([u, v], k) => pos.set(at(u * SCREEN_W / 2, v * SCREEN_H / 2), (sb + k) * 3))
    })

    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3))
    geo.setIndex(index)
    const mesh = new THREE.Mesh(geo, material)
    mesh.frustumCulled = false

    const scale = (c, s) => [c[0] * s, c[1] * s, c[2] * s]
    let time = 0

    return {
        mesh,
        ids: list.map((m) => m.id),
        setState(i, st, progress = 0) {
            if (!state[i]) return
            state[i] = { state: st, progress: Math.min(1, Math.max(0, progress)) }
        },
        tick(dt) {
            time += dt
            list.forEach((m, i) => {
                const { state: st, progress } = state[i]
                const fr = m.frame
                const b = i * perMon
                const lb = b + FAN_V
                const pb = lb + 2 * (SEG + 1)
                const sp = (u, s) => P(fr, u, SCREEN_Y + s, SCREEN_AT)   // u across, s up the screen
                const wild = st === 'wild'
                const tint = wild ? RED : GREEN
                const glow = scale(wild ? GLOW_RED : GLOW_GREEN, st === 'calmed' ? 0.35 : 1)
                for (let k = 0; k < FAN_V; k++) col.set(k === 0 ? glow : [0, 0, 0], (b + k) * 3)
                for (let k = 0; k < 4; k++) col.set(scale(tint, st === 'calmed' ? 0.02 : 0.05), (pb + 4 + k) * 3)

                // The line is drawn by a head that runs across the screen; behind it the old trace fades out.
                // Wild: 4 fast, uneven beats. Calming: 2 slow, even ones. Calmed: flat.
                const beats = wild ? 4 : 2
                const head = (time * (wild ? 0.55 : 0.3) + i * 0.37) % 1
                let prev = 0
                for (let k = 0; k <= SEG; k++) {
                    const q = k / SEG, x = -SCREEN_W / 2 + SCREEN_W * q
                    const n = Math.floor(q * beats)
                    const size = wild ? 0.7 + 0.3 * Math.sin(n * 2.4 + i) : 0.75
                    const y = (st === 'calmed' ? 0 : beat((q * beats) % 1) * size * 0.62 - 0.08) * SCREEN_H
                    const slope = Math.min(3, Math.abs(y - prev) / (SCREEN_W / SEG)); prev = y
                    const t = LINE_T * (1 + slope * 0.5)                  // steep parts stay as thick as flat ones
                    const age = (head - q + 1) % 1                         // 0 at the head, 1 just before it
                    const lit = st === 'calmed' ? 0.5 : age > 0.94 ? 0 : 1 - 0.65 * age
                    pos.set(sp(x, y + t), (lb + 2 * k) * 3)
                    pos.set(sp(x, y - t), (lb + 2 * k + 1) * 3)
                    col.set(scale(tint, lit), (lb + 2 * k) * 3)
                    col.set(scale(tint, lit), (lb + 2 * k + 1) * 3)
                }
                // progress bar: only while calming; zero size otherwise
                const w = st === 'calming' ? SCREEN_W * progress : 0
                const y0 = -0.4 * SCREEN_H
                const p0 = sp(-SCREEN_W / 2, y0 + 0.012), p1 = sp(-SCREEN_W / 2 + w, y0 + 0.012)
                const p2 = sp(-SCREEN_W / 2 + w, y0 - 0.012), p3 = sp(-SCREEN_W / 2, y0 - 0.012)
                const barCol = st === 'calming' ? GREEN : [0, 0, 0]
                pos.set(p0, pb * 3); pos.set(p1, (pb + 1) * 3); pos.set(p2, (pb + 2) * 3); pos.set(p3, (pb + 3) * 3)
                for (let k = 0; k < 4; k++) col.set(barCol, (pb + k) * 3)
            })
            geo.attributes.position.needsUpdate = true
            geo.attributes.color.needsUpdate = true
        },
    }
}
