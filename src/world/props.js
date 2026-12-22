// src/world/props.js — small recognisable props built from boxes, tubes and blobs.
// Each function takes the context c (em, key, pal, solid, detail) and a world position x, z.
// `along` is 'x' or 'z': the long axis of the prop. Colours come from the map palette.

const sz = (along, len, wid, h) => along === 'z' ? [wid, h, len] : [len, h, wid]
const off = (along, t) => along === 'z' ? [0, 0, t] : [t, 0, 0]

// Hospital props, second pass: exaggerated silhouettes first (tilts, leans, one side down, uneven edges),
// then wear. Wear is per-vertex (c.box / c.quad with grad) and soft contact shadows (c.shade). Nothing is clean.
const MET = [0.15, 0.155, 0.16]        // cold grey metal, lifted so it stands off the floor
const MET_EDGE = [0.35, 0.33, 0.3]     // bright worn edges on the outline
const MATT = [0.5, 0.44, 0.2]          // mattress, yellow stains
const SHEET_C = [0.66, 0.62, 0.48]     // used linen, yellowish
const STRAP = [0.16, 0.18, 0.17]
const RUST = [0.42, 0.18, 0.07]
const DIRT = [0.1, 0.09, 0.07]
const BLOOD = [0.26, 0.02, 0.02]
const RUBBER = [0.05, 0.05, 0.05]
const CLOTH_D = [0.1, 0.2, 0.19]       // dark teal vinyl

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const avg = (pts) => [0, 1, 2].map((i) => pts.reduce((s, p) => s + p[i], 0) / pts.length)
const unit = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l] }

// Local frame of a prop: u runs along it, v across it, y up. turn rotates the whole prop around y (radians).
function frame(x, z, along = 'z', turn = 0) {
    const a = (along === 'z' ? 0 : Math.PI / 2) + turn
    const U = [Math.sin(a), Math.cos(a)], V = [Math.cos(a), -Math.sin(a)]
    return { x, z, P: (u, v, y) => [x + U[0] * u + V[0] * v, y, z + U[1] * u + V[1] * v], U, V }
}

// Any convex hexahedron from 8 points: 0-3 bottom ring, 4-7 top ring, same order. Faces are oriented outward.
function hex(c, P, rgb, o = {}) {
    const F = [[0, 1, 2, 3], [4, 7, 6, 5], [0, 4, 5, 1], [1, 5, 6, 2], [2, 6, 7, 3], [3, 7, 4, 0]]
    const cen = avg(P)
    for (const f of F) {
        const q = f.map((i) => P[i])
        const n = unit(cross(sub(q[1], q[0]), sub(q[3], q[0])))
        const fc = avg(q)
        const out = dot(n, sub(fc, cen)) >= 0
        c.quad(out ? q : [q[0], q[3], q[2], q[1]], out ? n : [-n[0], -n[1], -n[2]], rgb, o)
    }
}

// Block in the frame: centre (u, v), size lu x lv, bottom y0, top y1 (or four top heights hs at the corners).
function blk(c, f, u, v, y0, lu, lv, y1, rgb, o = { grad: true }) {
    const hs = Array.isArray(y1) ? y1 : [y1, y1, y1, y1]
    const cs = [[-1, -1], [1, -1], [1, 1], [-1, 1]]
    const bottom = cs.map(([su, sv]) => f.P(u + su * lu / 2, v + sv * lv / 2, y0))
    const top = cs.map(([su, sv], i) => f.P(u + su * lu / 2, v + sv * lv / 2, hs[i]))
    hex(c, [...bottom, ...top], rgb, o)
}

// A thick flat panel between two bottom points A and B, height h, thickness t along the normal of A-B.
function panel(c, A, B, h, t, rgb, o = { grad: true }) {
    const d = unit(sub(B, A))
    const n = [-d[2] * t, 0, d[0] * t]
    const bot = [A, B, [B[0] + n[0], B[1], B[2] + n[2]], [A[0] + n[0], A[1], A[2] + n[2]]]
    const top = bot.map((p) => [p[0], p[1] + h, p[2]])
    hex(c, [...bot, ...top], rgb, o)
}

// A thin bar from A to B: 12 triangles, cheaper than a tube (40). Across is the bar width vector, thick its depth.
function bar(c, A, B, across, thick, rgb, o = { grad: true }) {
    const d = sub(B, A), nrm = unit(cross(d, across))
    const t = [nrm[0] * thick, nrm[1] * thick, nrm[2] * thick]
    const pt = (a, s, r) => [A[0] + d[0] * a + across[0] * s + t[0] * r, A[1] + d[1] * a + across[1] * s + t[1] * r, A[2] + d[2] * a + across[2] * s + t[2] * r]
    const ring = (s) => [pt(0, s, -1), pt(1, s, -1), pt(1, s, 1), pt(0, s, 1)]
    hex(c, [...ring(-1), ...ring(1)], rgb, o)
}

// Ring wheel in the plane of the prop length and height: a true ring of ten bars, with four spokes.
function wheelRing(c, f, u, v, yc, r, rgb) {
    const N = 10, across = [f.V[0] * 0.035, 0, f.V[1] * 0.035]
    const pt = (a) => f.P(u + r * Math.cos(a), v, yc + r * Math.sin(a))
    for (let i = 0; i < N; i++) bar(c, pt(i / N * Math.PI * 2), pt((i + 1) / N * Math.PI * 2), across, 0.022, rgb)
    const hub = f.P(u, v, yc)
    for (let i = 0; i < 4; i++) bar(c, hub, pt(i / 4 * Math.PI * 2 + 0.3), across, 0.008, MET_EDGE)
}

function bed(c, x, z, along = 'z') {
    const L = 2.0, W = 0.9, f = frame(x, z, along)
    c.shade?.([x, 0, z], along === 'z' ? W * 1.18 : L * 1.18, along === 'z' ? L * 1.18 : W * 1.18, 0.55)
    blk(c, f, 0, 0, 0.2, L - 0.1, W - 0.12, 0.38, MET)                              // deck frame, worn edge below
    blk(c, f, 0, W / 2 - 0.05, 0.36, L - 0.14, 0.03, 0.4, MET_EDGE)
    blk(c, f, -0.62, 0, 0.36, 0.72, W - 0.2, [0.92, 0.7, 0.66, 0.94], MATT)         // raised back, tilted
    blk(c, f, 0.1, 0, 0.36, L - 0.9, W - 0.1, 0.48, MATT)                           // lower seat
    blk(c, f, 0.2, 0.02, 0.48, 1.15, W - 0.22, 0.53, SHEET_C)                        // sheet over the body
    for (const [u0, y0] of [[-0.25, 0.2], [0.15, 0.31], [0.45, 0.17], [0.75, 0.27]]) // uneven hanging edge
        blk(c, f, u0, W / 2 - 0.1, y0, 0.3, 0.05, 0.5, SHEET_C)
    blk(c, f, -0.72, 0.12, 0.5, 0.42, 0.5, 0.64, [0.72, 0.68, 0.55])                 // pillow, pushed to one side
    // head end: open bars instead of a solid panel (12 triangles per bar)
    for (const v of [-0.3, -0.1, 0.1, 0.3]) bar(c, f.P(-(L / 2 - 0.05), v, 0.36), f.P(-(L / 2 - 0.05), v, 1.2), [f.U[0] * 0.03, 0, f.U[1] * 0.03], 0.03, MET)
    for (const y of [0.7, 1.05]) bar(c, f.P(-(L / 2 - 0.05), -W / 2 + 0.1, y), f.P(-(L / 2 - 0.05), W / 2 - 0.1, y), [f.U[0] * 0.03, 0, f.U[1] * 0.03], 0.03, MET_EDGE)
    blk(c, f, 0.2, -0.1, 0.53, 0.3, 0.2, 0.555, BLOOD, { ao: false })                   // stain on the sheet
    for (const [u, v, y] of [[-0.92, -W / 2, 0.8], [0.9, W / 2, 0.52]]) c.tube(f.P(u, v, y), f.P(u, v, 0.36), 0.02, MET) // posts
    // rails: one up, one down, bars between
    c.tube(f.P(-0.9, -W / 2 + 0.02, 0.92), f.P(0.9, -W / 2 + 0.02, 0.92), 0.022, MET_EDGE)
    for (const k of [-0.6, 0.1, 0.8]) c.tube(f.P(k, -W / 2 + 0.02, 0.92), f.P(k, -W / 2 + 0.02, 0.62), 0.012, MET)
    c.tube(f.P(-0.6, W / 2 - 0.02, 0.5), f.P(0.7, W / 2 - 0.02, 0.5), 0.022, MET)    // one side rail down
    // legs: one shorter, castors
    for (const [a, b, lo] of [[-1, -1, 0.02], [-1, 1, 0.02], [1, -1, 0.06], [1, 1, 0.02]]) {
        const u = a * (L / 2 - 0.14), v = b * (W / 2 - 0.08)
        blk(c, f, u, v, lo, 0.06, 0.06, 0.34, MET)
        c.cyl(f.P(u, v, lo / 2), 0.05, 0.04, RUBBER)
        blk(c, f, u, v, 0.26, 0.09, 0.09, 0.28, RUST, { ao: false })                   // rust at the joint
    }
    blk(c, f, 0.6, 0.02, 0.005, 0.12, 0.2, 0.01, BLOOD, { ao: false })              // drip on the floor
}

function wheelchair(c, x, z, along = 'z', turn = 0.61) {
    const f = frame(x, z, along, turn), cl = CLOTH_D
    c.shade?.([x, 0, z], 0.9, 0.9, 0.55)
    blk(c, f, 0, 0, 0.42, 0.46, 0.42, 0.5, cl)                                    // seat, sagging at one side
    blk(c, f, -0.22, 0, 0.5, 0.05, 0.42, [0.94, 0.9, 0.86, 0.96], cl)               // back
    for (const v of [-0.25, 0.25]) {
        c.tube(f.P(0.22, v, 0.42), f.P(-0.22, v, 0.42), 0.018, MET)                  // seat frame
        c.tube(f.P(-0.2, v, 0.44), f.P(-0.24, v, 0.96), 0.016, MET)                  // back post
        blk(c, f, -0.02, v, 0.7, 0.34, 0.04, 0.73, MET_EDGE)                        // armrest
        c.tube(f.P(-0.36, v, 0.98), f.P(-0.42, v, 0.48), 0.014, MET)                 // push handle
        wheelRing(c, f, 0, v * 1.12, 0.31, 0.31, RUBBER)                              // big wheel, a ring with spokes
        c.cyl(f.P(0.24, v, 0.06), 0.045, 0.05, RUBBER)                               // front caster
        c.tube(f.P(0.26, v, 0.16), f.P(0.26, v, 0.44), 0.014, MET)                   // front fork
    }
    blk(c, f, 0.34, 0.2, 0.16, 0.16, 0.36, 0.18, MET)                             // one footrest; the other is gone
    blk(c, f, -0.1, 0.25, 0.04, 0.12, 0.08, 0.12, RUST, { ao: false })
    blk(c, f, 0.12, -0.2, 0.01, 0.22, 0.2, 0.012, DIRT, { ao: false })
    blk(c, f, -0.1, 0.02, 0.52, 0.1, 0.06, 0.53, BLOOD, { ao: false })            // one smear on the seat
}

function gurney(c, x, z, along = 'z') {
    const L = 1.9, W = 0.62, f = frame(x, z, along)
    c.shade?.([x, 0, z], along === 'z' ? W * 1.18 : L * 1.18, along === 'z' ? L * 1.18 : W * 1.18, 0.55)
    blk(c, f, 0, 0, 0.57, L, W, 0.71, MET)                                        // long, low deck (raised 15 cm)
    blk(c, f, 0, 0, 0.71, L - 0.1, W - 0.08, 0.81, CLOTH_D)                       // pad
    blk(c, f, 0.2, 0.02, 0.81, 1.0, W - 0.12, 0.83, SHEET_C)                      // sheet over half of it
    blk(c, f, 0.1, W / 2 + 0.01, 0.46, 1.1, 0.02, 0.83, SHEET_C)                  // sheet hanging to knee height
    blk(c, f, 0.62, W / 2 + 0.01, 0.1, 0.08, 0.02, 0.6, STRAP)                    // strap hanging down one side
    blk(c, f, -0.45, 0, 1.062, 0.05, W - 0.12, 1.08, STRAP)                       // strap across the pad
    blk(c, f, -0.45, 0, 1.062, 0.05, W - 0.12, 1.08, STRAP)
    blk(c, f, 0.1, 0, 1.062, 0.05, W - 0.12, 1.08, STRAP)
    c.cyl(f.P(0, 0, 0.45), 0.05, 0.4, MET)                                       // column
    for (const u of [-0.65, 0.65]) {                                              // crossed legs on each side
        c.tube(f.P(u, -W / 2 + 0.06, 0.57), f.P(u + 0.22, W / 2 - 0.06, 0.12), 0.024, MET)
        c.tube(f.P(u + 0.22, -W / 2 + 0.06, 0.57), f.P(u, W / 2 - 0.06, 0.12), 0.024, MET)
        wheelRing(c, f, u, W / 2 + 0.02, 0.12, 0.12, RUBBER)                          // big wheel pair, one side
        wheelRing(c, f, u + 0.22, -W / 2 - 0.02, 0.12, 0.12, RUBBER)
        blk(c, f, u, 0, 0.12, 0.1, 0.1, 0.14, RUST, { ao: false })
    }
    blk(c, f, -0.2, -0.05, 0.928, 0.22, 0.14, 0.932, BLOOD, { ao: false })         // blood on the pad
}

function ivStand(c, x, z) {
    const p = { metal: MET, edge: MET_EDGE }
    c.shade?.([x, 0, z], 0.7, 0.7, 0.55)
    const f = { P: (u, v, y) => [x + u, y, z + v] }
    for (let i = 0; i < 3; i++) {                                                  // three legs, one bent
        const a = i / 3 * Math.PI * 2 + 0.2, r = i === 1 ? 0.36 : 0.3
        c.tube([x, 0.02, z], [x + Math.cos(a) * r, 0.02, z + Math.sin(a) * r], 0.015, MET)
        c.cyl([x + Math.cos(a) * r, 0.03, z + Math.sin(a) * r], 0.03, 0.03, RUBBER)
    }
    c.tube([x, 0, z], [x + 0.18, 2.0, z + 0.1], 0.018, p.metal)                   // pole, leaning
    c.tube([x + 0.18, 2.0, z + 0.1], [x + 0.5, 1.97, z + 0.1], 0.012, p.metal)     // hook arm
    panel(c, [x + 0.48, 1.6, z + 0.06], [x + 0.56, 1.6, z + 0.1], 0.24, 0.025, [0.6, 0.55, 0.3], { grad: true })   // flat bag, half full
    blk(c, f, 0.1, 0.02, 0.005, 0.12, 0.12, 0.012, RUST, { ao: false })
    c.spline([[x + 0.5, 1.6, z + 0.08], [x + 0.46, 1.1, z + 0.2], [x + 0.42, 0.7, z + 0.1], [x + 0.36, 0.08, z + 0.35]], 0.007, 0.006, [0.7, 0.68, 0.56], { segs: 5, steps: 14 })
}

// Tall medicine cabinet, 1.8 m, same footprint as before. Its body is ONE box (the only collider; only its height
// changed). The door is open 70 degrees towards the viewer. The inside is pale, with three rows of white bottles.
function drawers(c, x, z, along = 'z') {
    const L = 1.2, D = 0.6, H = 1.8, f = frame(x, z, along)
    const sz = along === 'z' ? [D, H, L] : [L, H, D]
    c.box([x, H / 2, z], sz, MET)                                                      // solid body, old footprint, 1.8 m tall
    const fv = D / 2 + 0.004                                                           // painted front face
    blk(c, f, 0, fv, 0.05, L - 0.1, 0.004, H - 0.08, [0.7, 0.72, 0.68], { ao: false })    // pale inside
    for (const y of [0.55, 1.05, 1.55]) {
        blk(c, f, 0, fv + 0.002, y, L - 0.16, 0.006, y + 0.025, [0.5, 0.5, 0.46], { ao: false })   // shelf
        for (const u of [-0.42, -0.2, 0.02, 0.24, 0.44]) c.cyl(f.P(u, fv + 0.03, y + 0.09), 0.03, 0.17, [0.92, 0.92, 0.9])   // white bottles
    }
    blk(c, f, -L / 2 + 0.04, 0, 0, 0.08, D, 0.04, RUST, { ao: false })                 // rust at the foot
    blk(c, f, L / 2 - 0.04, -D / 2, 0.05, 0.1, 0.02, H * 0.9, RUST, { ao: false })     // rust on the far side
    // door: hinge on the left edge, 70 degrees from closed, swung out towards the viewer
    const th = 70 * Math.PI / 180
    const A = f.P(-L / 2 + 0.03, D / 2 + 0.01, 0.03)
    const dl = L - 0.06
    const dir = [f.U[0] * Math.cos(th) + f.V[0] * Math.sin(th), 0, f.U[1] * Math.cos(th) + f.V[1] * Math.sin(th)]
    const B = [A[0] + dir[0] * dl, 0.03, A[2] + dir[2] * dl]
    panel(c, A, B, H - 0.1, 0.022, [0.72, 0.7, 0.64])                                  // door, pale inside
    blk(c, f, -L / 2 + 0.06, D / 2 + 0.04, 0.9, 0.03, 0.03, 1.2, MET_EDGE)            // handle on the hinge side
    // folders and bottles fallen out in front
    blk(c, f, 0.2, D / 2 + 0.42, 0.004, 0.32, 0.22, 0.012, [0.5, 0.45, 0.28])
    c.tube(f.P(-0.1, D / 2 + 0.62, 0.04), f.P(0.16, D / 2 + 0.6, 0.04), 0.04, [0.18, 0.3, 0.2])
}

// Monitor cart: drawer block, pole leaning, screen tilted, cable hanging.
function monitor(c, x, z, along = 'z') {
    const f = frame(x, z, along)
    c.shade?.([x, 0, z], 0.5, 0.45, 0.55)
    blk(c, f, 0, 0, 0.1, 0.46, 0.4, 0.42, MET)                                    // drawers
    blk(c, f, 0.02, 0, 0.42, 0.5, 0.42, 0.46, MET_EDGE)                            // worn shelf
    for (const v of [-0.19, 0.19]) for (const u of [-0.2, 0.22]) c.cyl(f.P(u, v, 0.035), 0.035, 0.05, RUBBER)
    c.tube(f.P(0, 0.1, 0.46), f.P(0.04, 0.12, 1.45), 0.02, MET)                    // pole, leaning
    hex(c, [f.P(-0.06, -0.16, 1.3), f.P(0.1, -0.16, 1.3), f.P(0.1, 0.16, 1.3), f.P(-0.06, 0.16, 1.3),
        f.P(-0.12, -0.16, 1.58), f.P(0.04, -0.16, 1.6), f.P(0.04, 0.16, 1.6), f.P(-0.12, 0.16, 1.58)], [0.05, 0.055, 0.055])
    c.lamp(f.P(0.0, 0.0, 1.43), [0.012, 0.22, 0.26], [0.4, 0.85, 0.5])               // dim screen
    c.spline([f.P(0.1, 0.18, 0.46), f.P(0.16, 0.22, 0.9), f.P(0.24, 0.2, 0.5), f.P(0.3, 0.26, 0.06)], 0.008, 0.008, RUBBER, { segs: 5, steps: 12 })
    blk(c, f, 0.2, -0.1, 0.005, 0.2, 0.2, 0.012, DIRT, { ao: false })
    blk(c, f, -0.2, 0.15, 0.3, 0.08, 0.08, 0.36, RUST, { ao: false })
}

function ivBag(c, x, z) { ivStand(c, x, z) }

function pod(c, x, z, facing = 'z+') {
    const p = c.pal
    const sgn = facing.endsWith('+') ? 1 : -1
    const ax = facing.startsWith('x') ? 'x' : 'z'
    c.box([x, 0.12, z], [1.2, 0.24, 1.2], p.metal)                      // base
    c.cyl([x, 1.45, z], 0.52, 2.5, p.trim)                              // body
    c.cyl([x, 2.72, z], 0.56, 0.08, p.metal)                            // cap
    // Front glass on the facing side; the inside glows and the figure stands in it.
    const fx = ax === 'x' ? x + sgn * 0.5 : x, fz = ax === 'z' ? z + sgn * 0.5 : z
    const sz = ax === 'x' ? [0.04, 2.0, 0.9] : [0.9, 2.0, 0.04]
    c.lamp([fx - (ax === 'x' ? sgn * 0.05 : 0), 1.45, fz - (ax === 'z' ? sgn * 0.05 : 0)], sz.map((v, k) => k === (ax === 'x' ? 0 : 2) ? 0.02 : v), [0.3, 0.75, 0.85])
    c.glass([fx, 1.45, fz], sz)
    // Empty harness hanging inside: straps and a waist ring, no figure.
    c.tube([x - 0.15, 2.0, z], [x - 0.12, 0.9, z], 0.02, p.metal)
    c.tube([x + 0.15, 2.0, z], [x + 0.12, 0.9, z], 0.02, p.metal)
    c.tube([x - 0.2, 1.3, z], [x + 0.2, 1.3, z], 0.02, p.metal)
    for (let i = 0; i < 6; i++) {                                       // frost on the outside of the glass
        const a = i * 1.1 + sgn
        c.blob([x + Math.cos(a) * 0.56, 0.9 + (i * 0.37) % 1.6, z + Math.sin(a) * 0.56], 0.05, p.accent, { segs: 4 })
    }
    c.tube([x + 0.5, 0.25, z - 0.5], [x + 0.5, 3.0, z - 0.5], 0.04, p.metal)
    c.tube([x + 0.5, 3.0, z - 0.5], [x + 1.6, 3.0, z - 0.5], 0.04, p.metal)
}

// Heart: two chambers, a cleft, thick vessels that flow into the ceiling and floor, surface veins.
function organ(c, x, y, z, r, floorY, ceilY) {
    const col = c.pal.heart || [0.32, 0.06, 0.08]
    const dark = col.map(v => v * 0.4)
    c.heart([x, y + r * 0.1, z], r, col, { segs: c.detail ? 18 : 12, rings: c.detail ? 8 : 5, tilt: 0.3, depth: 0.55 })   // asymmetric heart, tip down and tilted
    // Dark clefts across the body
    c.spline([[x - r * 0.9, y + r * 0.1, z + r * 0.45], [x, y + r * 0.3, z + r * 0.95], [x + r * 0.9, y - r * 0.05, z + r * 0.5]], r * 0.05, r * 0.03, dark, { segs: 4, steps: 10, bump: 0.2 })
    c.spline([[x - r * 0.4, y - r * 0.2, z + r * 0.85], [x + r * 0.2, y - r * 0.55, z + r * 0.95], [x + r * 0.55, y - r * 0.9, z + r * 0.6]], r * 0.04, r * 0.02, dark, { segs: 4, steps: 8, bump: 0.2 })
    // Aorta: one thick arch from the top, over and up into the ceiling
    const top = [x, y + r * 0.85, z]
    c.spline([top, [x + r * 0.15, y + r * 1.7, z], [x + r * 1.0, ceilY - 0.5, z], [x + r * 1.5, ceilY + 0.15, z]], r * 0.32, r * 0.26, col, { segs: c.detail ? 18 : 10, bump: 0, steps: 40 })
    // Two or three smaller vessels rising beside it
    for (let i = 0; i < 3; i++) {
        const sx = x - r * 0.3 + i * r * 0.25, sy = y + r * 0.7
        c.spline([[sx, sy, z + r * 0.2], [sx + r * 0.25 * (i - 1), ceilY - 1.0, z + r * 0.3], [sx + r * 0.4 * (i - 1), ceilY + 0.15, z + r * 0.3]], r * 0.14, r * 0.12, col, { segs: c.detail ? 10 : 7, bump: 0, steps: 24 })
    }
    // 8 thin veins hang from the base, spread over the floor for 3-4 m, tapering to nothing
    const nV = 8
    for (let i = 0; i < nV; i++) {
        const a = i / nV * Math.PI * 2 + 0.2
        const ca = Math.cos(a), sa = Math.sin(a)
        const reach = 3 + ((i * 37) % 11) / 10
        const sy = y - r * 0.7
        c.spline([
            [x + ca * r * 0.3, sy, z + sa * r * 0.3],
            [x + ca * (r + 0.4), floorY + (sy - floorY) * 0.35, z + sa * (r + 0.4)],
            [x + ca * (r + reach * 0.5), floorY + 0.05, z + sa * (r + reach * 0.5)],
            [x + ca * (r + reach), floorY + 0.02, z + sa * (r + reach)],
        ], 0.1, 0.008, col, { segs: c.detail ? 6 : 4, steps: 16, bump: 0.15 })
    }
}


function table(c, x, z, along = 'x', w = 1.6, d = 0.8, h = 0.9) {
    const p = c.pal
    c.box([x, h, z], sz(along, w, d, 0.08), p.metal)
    for (const a of [-1, 1]) for (const b of [-1, 1]) {
        const [dx, dz] = along === 'z' ? [b * (d / 2 - 0.05), a * (w / 2 - 0.1)] : [a * (w / 2 - 0.1), b * (d / 2 - 0.05)]
        c.box([x + dx, h / 2, z + dz], [0.06, h, 0.06], p.metal)
    }
}

function rack(c, x, z, along = 'z', shelves = 3) {
    const p = c.pal, L = 1.6, D = 0.45, H = 2.2
    c.box([x, H / 2, z], sz(along, L, D, H), p.prop)
    for (let i = 0; i < shelves; i++) {
        const y = 0.35 + i * (H - 0.4) / shelves
        c.box([x, y, z], sz(along, L - 0.05, D - 0.05, 0.03), p.metal)
        if (c.detail) for (let j = 0; j < 4; j++) {
            const t = -L / 2 + 0.25 + j * 0.37
            const [jx, jz] = along === 'z' ? [x + (j % 2 ? 0.08 : -0.08), z + t] : [x + t, z + (j % 2 ? 0.08 : -0.08)]
            c.cyl([jx, y + 0.12, jz], 0.05, 0.22, p.cloth)
        }
    }
}

// Bin: the same barrel cylinder (same collider), with a dark rim and a dented, rust-streaked lid edge.
function barrel(c, x, z) {
    c.cyl([x, 0.5, z], 0.36, 1.0, c.pal.prop)
    c.cyl([x, 1.0, z], 0.39, 0.05, [0.07, 0.07, 0.075])                          // dark rim
    c.cyl([x + 0.1, 0.62, z - 0.2], 0.1, 0.05, DIRT)                              // a dent of dirt on the side
}

// Darker than the room paint so it reads as a worn crate, not a white block.
// Crate: the same box (same collider). Slats are quads on each side, so it reads as planks, not a block.
function crate(c, x, z, s = 0.6) {
    const p = c.pal.prop, rgb = [p[0] * 0.5, p[1] * 0.45, p[2] * 0.4], h = s / 2 + 0.004
    c.box([x, s / 2, z], [s, s, s], rgb)
    const slat = [0.36, 0.25, 0.14]
    for (const y0 of [0.08, 0.36]) {
        const y1 = y0 + s * 0.2
        for (const k of [-1, 1]) {
            c.quad([[x - s / 2, y0, z + k * h], [x + s / 2, y0, z + k * h], [x + s / 2, y1, z + k * h], [x - s / 2, y1, z + k * h]], [0, 0, k], slat, { grad: true })
            c.quad([[x + k * h, y0, z - s / 2], [x + k * h, y0, z + s / 2], [x + k * h, y1, z + s / 2], [x + k * h, y1, z - s / 2]], [k, 0, 0], slat, { grad: true })
        }
    }
}

function cableRun(c, a, b) { c.tube([a[0], 0.02, a[1]], [b[0], 0.02, b[1]], 0.018, [0.07, 0.07, 0.075]) }

function debris(c, x, z, seed = 1) {
    for (let i = 0; i < 4; i++) {
        const s = 0.1 + ((seed * 37 + i * 91) % 17) / 60
        c.box([x + ((i * 53 + seed) % 9) * 0.07, 0, z + ((i * 29 + seed) % 7) * 0.08], [s, s * 0.6, s * 0.8], c.pal.prop)
    }
}

// Planter: the same pot box (same collider), then real leaves: thin tapered bars leaning out from the soil, in two greens.
function plant(c, x, z) {
    c.box([x, 0.2, z], [0.5, 0.4, 0.5], [0.22, 0.18, 0.13])   // dark soil-stained pot, same box
    const soil = [x, 0.42, z]
    for (let i = 0; i < 9; i++) {
        const a = i / 9 * Math.PI * 2 + (i % 3) * 0.2, r = 0.22 + (i % 4) * 0.05, h = 0.45 + (i % 3) * 0.22
        const tip = [x + Math.cos(a) * r, h, z + Math.sin(a) * r]
        const across = [-Math.sin(a) * 0.09, 0, Math.cos(a) * 0.09]
        bar(c, soil, tip, across, 0.012, i % 2 ? [0.14, 0.34, 0.12] : [0.2, 0.42, 0.16], { grad: true })
    }
}

// Laundry cart: a tall frame on castors with a sagging cloth bag, all tubes and quads (no collider).
function laundryCart(c, x, z) {
    const f = frame(x, z, 'z', 0.2), p = c.pal
    for (const [u, v] of [[-0.3, -0.25], [0.3, -0.25], [-0.3, 0.25], [0.3, 0.25]]) {
        c.tube(f.P(u, v, 0.02), f.P(u, v, 1.0), 0.02, MET)
        c.cyl(f.P(u, v, 0.03), 0.04, 0.04, RUBBER)
    }
    for (const y of [0.25, 0.95]) c.tube(f.P(-0.3, -0.25, y), f.P(0.3, -0.25, y), 0.015, MET_EDGE)
    blk(c, f, 0, 0, 0.3, 0.56, 0.42, 0.98, [0.45, 0.46, 0.44], { grad: true })    // cloth bag, lighter grey-white, worn
    blk(c, f, 0.1, 0.05, 0.62, 0.3, 0.2, 0.7, [0.36, 0.2, 0.18], { ao: false })   // a stain on the bag
}

// Chair on its back, legs up at an angle: tubes only, so no collider is added.
function overturnedChair(c, x, z, turn = 0.5) {
    const f = frame(x, z, 'z', typeof turn === 'number' ? turn : 0.5)
    blk(c, f, 0, 0, 0.0, 0.42, 0.42, 0.06, [0.3, 0.2, 0.12], { ao: false })   // seat, on its side
    for (const [u, v] of [[-0.18, -0.18], [0.18, -0.18], [-0.18, 0.18], [0.18, 0.18]]) c.tube(f.P(u, v, 0.03), f.P(u + 0.1, v, 0.5 + (v > 0 ? 0.2 : 0)), 0.018, MET)   // legs up
    blk(c, f, 0.25, 0, 0.0, 0.05, 0.42, 0.42, [0.3, 0.2, 0.12], { ao: false })    // back, lying flat
}

function chairs(c, x, z, along = 'x', n = 3) {
    for (let i = 0; i < n; i++) {
        const t = (i - (n - 1) / 2) * 0.6
        const [cx, cz] = along === 'x' ? [x + t, z] : [x, z + t]
        c.box([cx, 0.45, cz], [0.5, 0.08, 0.5], c.pal.prop)
        c.box([cx, 0.85, cz - 0.23], [0.5, 0.75, 0.06], c.pal.prop)
        c.tube([cx - 0.2, 0, cz + 0.2], [cx - 0.2, 0.42, cz + 0.2], 0.02, c.pal.metal)
    }
}

function lightCone(c, x, z) { c.cyl([x, 0.4, z], 0.15, 0.8, c.pal.metal) }

// Registry: name -> function. The dress table in themes.js refers to these names.
// Generic dressing: fills a room that has no hand-made landmark. Keeps 2.6 m clear of each opening.
export function dressRoom(c, r, kinds, openings, seed, count = 6) {
    let s = (seed * 2654435761) >>> 0 || 3
    const rnd = () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296 }
    let placed = 0
    for (let t = 0; t < count * 8 && placed < count; t++) {
        const x = r.x0 + 1.0 + rnd() * (r.w - 2.0), z = r.z0 + 1.0 + rnd() * (r.d - 2.0)
        if (openings.some(o => Math.hypot(o.x - x, o.z - z) < 2.6)) continue
        const name = kinds[Math.floor(rnd() * kinds.length)]
        PROPS[name](c, x, z, rnd() < 0.5 ? 'x' : 'z')
        placed++
    }
    return placed
}

// Open shelves with bottles and boxes, for pharmacies and stores.
function shelves(c, x, z, along = 'x', back = -1) {
    const p = c.pal, L = 2.0, D = 0.45, Ht = 2.1, half = D / 2
    const P = (t, d, y) => along === 'x' ? [x + t, y, z + d] : [x + d, y, z + t]
    const S = (len, wid, h) => along === 'x' ? [len, h, wid] : [wid, h, len]
    const bd = back * (half - 0.02), front = -back
    c.box(P(0, bd, Ht / 2), S(L, 0.03, Ht), p.prop)                       // back panel
    for (const t of [-0.5, 0.5]) c.box(P(t, bd - back * 0.01, Ht / 2), S(0.05, 0.03, Ht), p.metal)   // back stiles
    for (const t of [-L / 2 + 0.02, L / 2 - 0.02]) c.box(P(t, 0, Ht / 2), S(0.05, D, Ht), p.metal)   // side posts
    c.box(P(0, 0, Ht - 0.04), S(L, D, 0.06), p.metal)                    // top rail
    for (const y of [0.9, 1.5]) c.box(P(0, bd - back * 0.015, y), S(L - 0.1, 0.02, 0.03), p.trim)   // back panel seams
    for (const t of [-0.3, 0, 0.3]) c.box(P(t, bd - back * 0.03, 1.95), S(0.22, 0.01, 0.06), p.metal)   // back vent slats
    const bottle = [[0.45, 0.3, 0.08], [0.6, 0.66, 0.6], [0.2, 0.4, 0.22]]   // amber, pale, green glass
    for (let b = 0; b < 4; b++) {
        const y = 0.35 + b * 0.5
        c.box(P(0, 0, y), S(L - 0.04, D - 0.04, 0.03), p.metal)            // board
        for (let k = 0; k < 6; k++) {
            const t = -L / 2 + 0.2 + k * 0.32
            const d = front * (k % 2 ? 0.06 : 0.12)
            if ((b + k) % 3 === 0) c.box(P(t, d - front * 0.02, y + 0.1), S(0.18, 0.14, 0.2), k % 2 ? p.cloth : p.trim)   // boxes
            else c.cyl(P(t, d, y + 0.12), 0.04, 0.24, bottle[(b + k) % 3])                                             // bottles
        }
    }
}

// Light box on a wall: a bright frame, two glowing films.
function lightBox(c, x, z, along = 'x') {
    const p = c.pal, W = 1.6, Ht = 1.2
    const S = (a, b, dd) => along === 'x' ? [a, b, dd] : [dd, b, a]
    const P = (t, y, d) => along === 'x' ? [x + t, y, z + d] : [x + d, y, z + t]
    c.box(P(0, 1.6, 0), S(W, Ht, 0.12), p.metal)                           // frame
    c.lamp(P(0, 1.6, 0.075), S(W + 0.5, Ht + 0.5, 0.01), [0.3, 0.34, 0.38])  // soft halo on the wall
    c.lamp(P(0, 1.6, 0.08), S(W, Ht, 0.01), [0.78, 0.9, 1])               // cool white panel
    c.lamp(P(0, 1.6, 0.085), S(W - 0.3, Ht - 0.25, 0.01), [0.03, 0.04, 0.05])   // dark film
    for (const y of [1.45, 1.6, 1.75]) c.lamp(P(0, y, 0.09), S(W - 0.55, 0.035, 0.01), [0.85, 0.95, 1])   // rib bars
    c.lamp(P(-0.25, 1.6, 0.09), S(0.12, 0.3, 0.01), [0.82, 0.92, 1])     // dark-film hand shape, bright edge
}

// Server rack: a tall cabinet with rows of small coloured lights.
function serverRack(c, x, z, along = 'z', back = -1) {
    const p = c.pal
    const [sx, , sz_] = sz(along, 0.9, 0.7, 2.1)
    c.box([x, 1.05, z], [sx, 2.1, sz_], p.prop)
    const half = along === 'z' ? sz_ / 2 : sx / 2, latHalf = along === 'z' ? sx / 2 : sz_ / 2
    const at = (t, d, y) => along === 'z' ? [x + t, y, z + d] : [x + d, y, z + t]
    const sa = (lat, h, dep) => along === 'z' ? [lat, h, dep] : [dep, h, lat]
    const front = -back * (half + 0.01), bk = back * (half + 0.01)
    for (const t of [-latHalf + 0.02, latHalf - 0.02]) for (const d of [front, bk]) c.box(at(t, d, 1.05), sa(0.05, 2.12, 0.05), p.metal)   // corner posts
    for (const y of [0.7, 1.4]) for (const t of [-latHalf - 0.005, latHalf + 0.005]) c.box(at(t, 0, y), sa(0.012, 0.025, 2 * half * 0.96), p.trim)   // side seams
    for (let s = 0; s < 4; s++) c.box(at(0, bk, 1.75 + s * 0.07), sa(0.5, 0.025, 0.02), p.metal)   // back vent slats
    for (let row = 0; row < 9; row++) {
        const y = 0.2 + row * 0.2
        for (let k = 0; k < 4; k++) {
            const t = -0.22 + k * 0.15
            const col = (row + k) % 3 === 0 ? [0.3, 1, 0.5] : [0.4, 0.8, 1]
            c.lamp(at(t, front, y), sa(0.04, 0.04, 0.01), col)
        }
    }
    c.lamp(at(0, front, 1.9), sa(0.5, 0.12, 0.01), [0.08, 0.09, 0.1])   // front intake vent
}

// A ceiling tile fallen on the floor, with cables still hanging from above.
function fallenPanel(c, x, z, along = 'x') {
    const p = c.pal
    const [sx, , sz_] = sz(along, 1.2, 1.2, 0.05)
    c.box([x, 0.12, z], [sx, 0.05, sz_], p.trim)
    for (const t of [-0.35, 0.3]) c.tube([x + t, 3.85, z + t * 0.5], [x + t * 1.4, 0.3, z + t * 0.4], 0.018, [0.06, 0.06, 0.065])
}

// Curtain on a rail, hanging cloth in two panels.
function curtainRail(c, x, z, along = 'x') {
    const p = c.pal, L = 2.0, rgb = [0.72, 0.7, 0.62]
    c.tube(along === 'x' ? [x - L / 2, 2.7, z] : [x, 2.7, z - L / 2], along === 'x' ? [x + L / 2, 2.7, z] : [x, 2.7, z + L / 2], 0.025, p.metal)
    for (const t of [-0.5, 0.5]) {
        const top = along === 'x' ? [x + t, 2.72, z] : [x, 2.72, z + t]
        c.cloth(top, along, 0.95, 2.5, rgb, { torn: t > 0, cols: 22, rows: 6 })
    }
}

// Gurney lying on its side, against the floor.
function overturnedGurney(c, x, z, along = 'x') {
    const p = c.pal, L = 1.9
    const [sx, , sz_] = sz(along, L, 0.08, 0.8)
    c.box([x, 0.4, z], [sx, 0.8, sz_], p.metal)
    c.box([x + (along === 'x' ? 0 : 0.05), 0.4, z + (along === 'z' ? 0 : 0.05)], sz(along, L - 0.2, 0.02, 0.7), p.cloth)
    for (const t of [-0.8, 0.8]) c.cyl(along === 'x' ? [x + t, 0.85, z] : [x, 0.85, z + t], 0.06, 0.05, p.prop)
}

// Cover for big rooms: pieces along the walls first, then islands in the middle.
// Pieces stay 2.6 m from openings and about 2.8 m apart, so routes stay 1.6 m or wider.
// Distance from point p to segment a-b.
const segDist = (p, a, b) => {
    const dx = b.x - a.x, dz = b.z - a.z, L2 = dx * dx + dz * dz || 1
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / L2))
    return Math.hypot(a.x + dx * t - p.x, a.z + dz * t - p.z)
}

// Cover for big rooms: pieces along the walls first, then islands in the middle.
// Keeps 2.6 m from openings, 2.7 m from other pieces, clear of landmarks (marks: r = 3 m around hearts, 2 m else),
// and out of the line from each doorway to a landmark or to the room centre.
export function coverRoom(c, r, kinds, openings, seed, target = 14, marks = []) {
    let st = (seed * 2654435761) >>> 0 || 9
    const rnd = () => { st ^= st << 13; st >>>= 0; st ^= st >> 17; st ^= st << 5; st >>>= 0; return st / 4294967296 }
    const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]] } return a }
    const x0 = r.x0 + 0.35, x1 = r.x1 - 0.35, z0 = r.z0 + 0.35, z1 = r.z1 - 0.35
    const walls = []
    for (let x = x0; x <= x1 + 1e-6; x += 2.8) { walls.push({ x, z: z0, along: 'x', back: -1 }); walls.push({ x, z: z1, along: 'x', back: 1 }) }
    for (let z = z0; z <= z1 + 1e-6; z += 2.8) { walls.push({ x: x0, z, along: 'z', back: -1 }); walls.push({ x: x1, z, along: 'z', back: 1 }) }
    const islands = []
    for (let x = r.x0 + 2.4; x <= r.x1 - 2.4; x += 2.9) for (let z = r.z0 + 2.4; z <= r.z1 - 2.4; z += 2.9) {
        islands.push({ x: x + (rnd() - 0.5) * 0.5, z: z + (rnd() - 0.5) * 0.5, along: rnd() < 0.5 ? 'x' : 'z', back: rnd() < 0.5 ? -1 : 1 })
    }
    const placed = []
    const ok = (cand) => {
        if (openings.some(o => Math.hypot(o.x - cand.x, o.z - cand.z) < 2.6)) return false
        if (placed.some(q => Math.hypot(q.x - cand.x, q.z - cand.z) < 2.7)) return false
        if (marks.some(m => Math.hypot(m.x - cand.x, m.z - cand.z) < m.r)) return false
        for (const o of openings) {
            if (marks.some(m => segDist(cand, o, m) < 1.5)) return false
            if (segDist(cand, o, r) < 1.0) return false
        }
        return true
    }
    // Corridors keep their middle clear (the prey must be able to hide and run): only the walls get cover there.
    const isCorridor = /corridor/.test(r.id ?? '')
    for (const cand of [...shuffle(walls), ...(isCorridor ? [] : shuffle(islands))]) {
        if (placed.length >= target) break
        if (!ok(cand)) continue
        const name = kinds[Math.floor(rnd() * kinds.length)]
        PROPS[name](c, cand.x, cand.z, cand.along, cand.back)
        placed.push(cand)
    }
    return placed.length
}


// ── Lab and Overgrown additions. Each one keeps the solid of the piece it builds on (same collider), and adds visuals only.
// Work bench with a sink and tap: the table box is the solid part (unchanged); the sink and tap are small (no collider).
function benchSink(c, x, z, along = 'x') {
    table(c, x, z, along, 1.6, 0.8, 0.9)
    const sx = along === 'x' ? x + 0.4 : x, sz = along === 'x' ? z : z + 0.4
    c.box([sx, 0.92, sz], along === 'x' ? [0.4, 0.04, 0.3] : [0.3, 0.04, 0.4], [0.2, 0.21, 0.21])   // sink basin
    c.tube([sx, 0.94, sz], [sx, 1.2, sz], 0.02, [0.5, 0.5, 0.48])                                       // tap stem
    c.tube([sx, 1.2, sz], [sx + (along === 'x' ? 0.12 : 0), 1.2, sz + (along === 'x' ? 0 : 0.12)], 0.016, [0.5, 0.5, 0.48])   // spout
    const mx = along === 'x' ? x - 0.45 : x, mz = along === 'x' ? z : z - 0.45
    microscope(c, mx, 0.9, mz)                                                            // microscope on the bench
}

// Microscope on a bench: base, arm and head, all thin (no collider).
function microscope(c, x, y, z) {
    c.box([x, y + 0.03, z], [0.12, 0.06, 0.16], [0.06, 0.06, 0.065])
    c.tube([x, y + 0.06, z], [x, y + 0.26, z], 0.012, [0.2, 0.2, 0.2])
    c.cyl([x, y + 0.3, z], 0.04, 0.1, [0.35, 0.33, 0.28])
}

// Three specimen jars on a shelf: glass-coloured, a pale shape inside, and a faint glow at the base (lamp material, no light).
function specimenJars(c, x, z, along = 'x') {
    const p = c.pal, y = 0.92
    c.box([x, 0.45, z], sz(along, 0.95, 0.4, 0.9), p.prop)                       // the stand
    c.box([x, 0.905, z], sz(along, 1.02, 0.46, 0.03), p.metal, { solid: false })
    for (let i = 0; i < 3; i++) {
        const o = (i - 1) * 0.3, jx = along === 'x' ? x + o : x, jz = along === 'x' ? z : z + o
        c.lamp([jx, y + 0.02, jz], [0.2, 0.03, 0.2], [0.12, 0.42, 0.3])          // glowing base
        for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) c.tube([jx + a * 0.075, y + 0.03, jz + b * 0.075], [jx + a * 0.075, y + 0.36, jz + b * 0.075], 0.006, [0.4, 0.5, 0.46])
        c.blob([jx, y + 0.17, jz], 0.055, [0.78, 0.7, 0.6], { segs: 6, sy: 1.5 })   // something pale, curled up
        c.blob([jx + 0.02, y + 0.27, jz], 0.035, [0.78, 0.68, 0.58], { segs: 5 })
        c.cyl([jx, y + 0.38, jz], 0.09, 0.04, p.metal)                          // lid
    }
}

// Cable bundle on the floor: three cables side by side along the run.
function cableBundle(c, a, b) {
    for (const k of [-1, 0, 1]) c.tube([a[0], 0.02 + k * 0.012, a[1] + k * 0.02], [b[0], 0.02 + k * 0.012, b[1] + k * 0.02], 0.012, [0.07, 0.07, 0.075])
}

// Server rack with a few dim LEDs on the front (lamp material, no light).
function labRack(c, x, z, along = 'z') {
    rack(c, x, z, along, 3)
    for (let i = 0; i < 6; i++) {
        const lx = along === 'x' ? x - 0.3 + (i % 3) * 0.2 : x + 0.32, lz = along === 'x' ? z + 0.32 : z - 0.3 + (i % 3) * 0.2
        c.lamp([lx, 0.6 + Math.floor(i / 3) * 0.7, lz], [0.02, 0.02, 0.02], i % 2 ? [0.2, 0.8, 0.3] : [0.8, 0.3, 0.2])
    }
}

// Broken glass pod with an empty harness: the pod itself, unchanged solid, plus a cracked-glass look (tubes only).
function brokenPod(c, x, z, facing = 'z+') {
    pod(c, x, z, facing)
    c.tube([x - 0.45, 2.2, z + 0.2], [x - 0.1, 2.6, z + 0.45], 0.012, [0.7, 0.8, 0.82])   // crack
    c.tube([x + 0.1, 0.5, z + 0.5], [x + 0.4, 0.9, z + 0.5], 0.012, [0.7, 0.8, 0.82])     // crack
}

// Roots over a bed or a cabinet: three roots from the floor, arching over the top.
function roots(c, x, z) {
    const R = [0.13, 0.09, 0.05]
    c.tube([x - 0.9, 0.02, z - 0.2], [x - 0.1, 1.1, z], 0.04, R)
    c.tube([x - 0.1, 1.1, z], [x + 0.8, 0.8, z + 0.3], 0.035, R)
    c.tube([x - 0.6, 0.02, z + 0.4], [x + 0.2, 0.9, z + 0.1], 0.03, R)
}

// Hanging vines above a doorway, from 3 m down to 2 m, with a few leaves at the ends.
function vines(c, x, z) {
    for (const k of [-0.3, 0, 0.3]) {
        c.tube([x + k, 3.0, z], [x + k * 1.2, 2.0, z], 0.012, [0.12, 0.3, 0.12])
        c.blob([x + k * 1.2, 1.95, z], 0.06, [0.15, 0.38, 0.14], { segs: 4 })
    }
}

// Mushrooms: stems with domed caps, a faint teal glow under each cap (lamp material).
function mushrooms(c, x, z) {
    for (let i = 0; i < 4; i++) {
        const mx = x + ((i * 37) % 5 - 2) * 0.06, mz = z + ((i * 53) % 5 - 2) * 0.06, h = 0.08 + (i % 2) * 0.05
        c.cyl([mx, h / 2, mz], 0.018, h, [0.55, 0.5, 0.42])
        c.blob([mx, h, mz], 0.05, [0.4, 0.36, 0.3], { segs: 5, sy: 0.6 })
        c.lamp([mx, h - 0.02, mz], [0.05, 0.01, 0.05], [0.3, 0.9, 0.7])
    }
}

// A collapsed ceiling panel leaning against the wall, with the tile grid bars across it.
function ceilingPanel(c, x, z) {
    panel(c, [x - 0.6, 0.03, z], [x + 0.6, 0.03, z], 0.6, 0.03, [0.55, 0.56, 0.52])
    c.tube([x - 0.6, 0.6, z + 0.02], [x + 0.6, 0.6, z + 0.02], 0.012, [0.3, 0.3, 0.3])
}

export const PROPS = {
    shelves, lightBox, serverRack, fallenPanel, curtainRail, overturnedGurney,
    bed, wheelchair, gurney, ivStand, ivBag, drawers, pod, table, rack, barrel,
    crate: (c, x, z, s) => crate(c, x, z, typeof s === 'number' ? s : 0.6),          // dressRoom passes along here, not a size
    debris: (c, x, z, seed) => debris(c, x, z, typeof seed === 'number' ? seed : 1),
    plant, monitor, chairs, lightCone,
    laundryCart, overturnedChair,
    benchSink, microscope: (c, x, z) => microscope(c, x, 0.9, z), specimenJars, labRack, brokenPod, roots, vines, mushrooms, ceilingPanel,
    cableBundle: (c, x, z, along = 'x') => cableBundle(c, [x, z], along === 'x' ? [x + 2.2, z] : [x, z + 2.2]),
    cable: (c, x, z, along = 'x') => cableRun(c, [x, z], along === 'x' ? [x + 2.2, z] : [x, z + 2.2]),
    organ: (c, x, z, r = 1.5) => organ(c, x, 1.9, z, r, 0.2, 3.8, 5),
}
