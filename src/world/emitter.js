// src/world/emitter.js — collects boxes, quads and tubes into per-bucket vertex arrays.
// One bucket becomes one merged BufferGeometry, so a room costs a few draw calls.
import * as THREE from 'three'

const NO_LIGHT = new Set(['lamp', 'pick', 'glass', 'water', 'shade'])
const AXES = { x: [1, 2], y: [2, 0], z: [0, 1] } // tangent pairs with t1 x t2 = +axis
const SUB = 1.0 // lit surfaces are cut into cells this size, so light pools show

export class Emitter {
    constructor(opts = {}) {
        this.buckets = new Map()
        this.cornerPts = opts.cornerPts || []  // [x, z] pairs that get corner occlusion
        this.uvScale = 2                          // metres per texture tile
        this.segs = opts.segs ?? 10
        this.detail = opts.detail ?? true
        this.light = null                         // (p, n) -> [r, g, b] baked lamp light, set by buildMap
        this.curMat = ''
        this.curRooms = []
    }

    bucket(key) {
        // Remember the bucket's material and rooms, so the light function can use them.
        this.curMat = key.slice(0, key.indexOf('|'))
        this.curRooms = key.slice(key.indexOf('|') + 1).split('+')
        let b = this.buckets.get(key)
        if (!b) { b = { p: [], n: [], uv: [], c: [], rooms: this.curRooms }; this.buckets.set(key, b) }
        return b
    }

    // Vertex occlusion at floor, ceiling and corners. Lamp light is baked separately in finish().
    _ao(x, y, z, ao) {
        let k = 1
        if (!ao) return k
        if (y < 0.6) k *= 0.55 + 0.45 * (y / 0.6)
        if (y > 3.85) k *= 0.82
        if (this.curMat === 'wall' && y < 1.2) k *= 0.8 // lower wall is scuffed
        for (const [cx, cz] of this.cornerPts) {
            if (Math.abs(x - cx) < 0.25 && Math.abs(z - cz) < 0.25) { k *= 0.8; break }
        }
        return k
    }

    _vert(b, p, n, uv, col, k) {
        // A broken point makes the whole object vanish without a word, so name the caller
        if (!Number.isFinite(p[0] + p[1] + p[2]) && !this._warned) { this._warned = true; console.error('[map] broken coordinates in ' + this.curMat + '|' + this.curRooms, new Error().stack) }
        b.p.push(p[0], p[1], p[2])
        b.n.push(n[0], n[1], n[2])
        b.uv.push(uv[0], uv[1])
        b.c.push(col[0] * k, col[1] * k, col[2] * k)
    }

    // UV rule: walls get a full-height texture (tile band at the bottom), other faces use metres.
    _uv(p, n) {
        if (this.curMat === 'wall' || this.curMat === 'glass') {
            if (Math.abs(n[1]) > 0.5) return [p[0] / this.uvScale, p[2] / this.uvScale]
            const u = Math.abs(n[0]) > 0.5 ? p[2] : p[0]
            return [u / this.uvScale, p[1] / WALL_UV_H]
        }
        const ax = n.findIndex(v => v !== 0)
        const [i1, i2] = AXES[['x', 'y', 'z'][ax]]
        return [p[i1] / this.uvScale, p[i2] / this.uvScale]
    }

    // Four corners given CCW from the normal side. Large faces are cut into cells for lighting.
    quad(key, corners, n, rgb, o = {}) {
        this.bucket(key)
        const b = this.buckets.get(key)
        const [c0, c1, c3] = [corners[0], corners[1], corners[3]]
        const lenU = Math.hypot(c1[0] - c0[0], c1[1] - c0[1], c1[2] - c0[2])
        const lenV = Math.hypot(c3[0] - c0[0], c3[1] - c0[1], c3[2] - c0[2])
        const nu = o.noSub ? 1 : Math.max(1, Math.min(12, Math.round(lenU / SUB)))
        const nv = o.noSub ? 1 : Math.max(1, Math.min(12, Math.round(lenV / SUB)))
        const at = (s, t) => [
            c0[0] + (c1[0] - c0[0]) * s + (c3[0] - c0[0]) * t,
            c0[1] + (c1[1] - c0[1]) * s + (c3[1] - c0[1]) * t,
            c0[2] + (c1[2] - c0[2]) * s + (c3[2] - c0[2]) * t,
        ]
        for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
            const s0 = i / nu, s1 = (i + 1) / nu, t0 = j / nv, t1 = (j + 1) / nv
            const q = [at(s0, t0), at(s1, t0), at(s1, t1), at(s0, t1)]
            for (const idx of [0, 1, 2, 0, 2, 3]) {
                const p = q[idx]
                const k = this._ao(p[0], p[1], p[2], o.ao) * (o.grad ? gradK(p, n) : 1)
                this._vert(b, p, n, this._uv(p, n), rgb, k)
            }
        }
    }

    // Axis-aligned box. Faces use the corner order of quad().
    box(key, min, max, rgb, o = {}) {
        const [x0, y0, z0] = min, [x1, y1, z1] = max
        const P = (x, y, z) => [x, y, z]
        this.quad(key, [P(x1, y0, z0), P(x1, y1, z0), P(x1, y1, z1), P(x1, y0, z1)], [1, 0, 0], rgb, o)
        this.quad(key, [P(x0, y0, z1), P(x0, y1, z1), P(x0, y1, z0), P(x0, y0, z0)], [-1, 0, 0], rgb, o)
        this.quad(key, [P(x0, y1, z0), P(x0, y1, z1), P(x1, y1, z1), P(x1, y1, z0)], [0, 1, 0], rgb, o)
        this.quad(key, [P(x0, y0, z1), P(x0, y0, z0), P(x1, y0, z0), P(x1, y0, z1)], [0, -1, 0], rgb, o)
        this.quad(key, [P(x1, y0, z1), P(x1, y1, z1), P(x0, y1, z1), P(x0, y0, z1)], [0, 0, 1], rgb, o)
        this.quad(key, [P(x0, y0, z0), P(x0, y1, z0), P(x1, y1, z0), P(x1, y0, z0)], [0, 0, -1], rgb, o)
    }

    // Soft contact shadow: a fan on the floor, darkest at the centre (strength), 0 at the edge. Alpha in its own bucket.
    // All shadows of a map share the bucket 'shade|all', so the map draws them in one call.
    shade(centre, w, d, strength = 0.5, segs = 10, room = 'all') {
        const b = this.bucket('shade|' + room)
        if (!b.a) b.a = []
        const y = 0.012
        const P = (k, a) => [centre[0] + Math.cos(a) * w / 2 * k, y, centre[2] + Math.sin(a) * d / 2 * k]
        const v = (p, al) => { b.p.push(p[0], p[1], p[2]); b.n.push(0, 1, 0); b.uv.push(0, 0); b.c.push(0, 0, 0); b.a.push(al) }
        const C = [centre[0], y, centre[2]]
        for (let i = 0; i < segs; i++) {
            // reversed order: the normal points up, so the fan is seen from above (single-sided material)
            const a0 = -i / segs * Math.PI * 2, a1 = -(i + 1) / segs * Math.PI * 2
            const in0 = P(0.45, a0), in1 = P(0.45, a1), out0 = P(1, a0), out1 = P(1, a1)
            // centre fan: strongest at the centre, 70 % on the inner ring
            v(C, strength); v(in0, strength * 0.7); v(in1, strength * 0.7)
            // ring to the edge: fades to 0 at the outer ring
            v(in0, strength * 0.7); v(out0, 0); v(out1, 0)
            v(in0, strength * 0.7); v(out1, 0); v(in1, strength * 0.7)
        }
    }

    // Box from centre and size.
    cbox(key, c, s, rgb, o = {}) {
        this.box(key, [c[0] - s[0] / 2, c[1] - s[1] / 2, c[2] - s[2] / 2],
            [c[0] + s[0] / 2, c[1] + s[1] / 2, c[2] + s[2] / 2], rgb, o)
    }

    // Tube between two points, radius r0 at a and r1 at b. Sides and flat caps.
    tube(key, a, b, r0, rgb, o = {}, r1 = r0) {
        const dir = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2])
        const len = dir.length()
        if (len < 1e-4) return
        dir.divideScalar(len)
        const ref = Math.abs(dir.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0)
        const u = new THREE.Vector3().crossVectors(dir, ref).normalize()
        const v = new THREE.Vector3().crossVectors(dir, u).normalize()
        const segs = o.segs ?? this.segs
        const ring = (base, r) => {
            const out = []
            for (let i = 0; i <= segs; i++) {
                const ang = (i / segs) * Math.PI * 2
                const cs = Math.cos(ang), sn = Math.sin(ang)
                out.push([
                    base[0] + (u.x * cs + v.x * sn) * r, base[1] + (u.y * cs + v.y * sn) * r, base[2] + (u.z * cs + v.z * sn) * r,
                    u.x * cs + v.x * sn, u.y * cs + v.y * sn, u.z * cs + v.z * sn,
                ])
            }
            return out
        }
        const q0 = ring(a, r0), q1 = ring(b, r1)
        const bk = this.bucket(key)
        for (let i = 0; i < segs; i++) {
            const A = q0[i], B = q0[i + 1], C = q1[i + 1], D = q1[i]
            for (const w of [A, B, C, A, C, D]) {
                this._vert(bk, [w[0], w[1], w[2]], [w[3], w[4], w[5]], [(w[0] + w[2]) / this.uvScale, w[1] / this.uvScale], rgb, this._ao(w[0], w[1], w[2], o.ao))
            }
        }
        const cap = (ring0, centre, sgn) => {
            const nrm = [dir.x * sgn, dir.y * sgn, dir.z * sgn]
            for (let i = 0; i < segs; i++) {
                for (const w of [[centre[0], centre[1], centre[2]], ring0[i], ring0[i + 1]]) {
                    this._vert(bk, [w[0], w[1], w[2]], nrm, [w[0] / this.uvScale, w[2] / this.uvScale], rgb, 1)
                }
            }
        }
        cap(q0, a, -1)
        cap(q1, b, 1)
    }

    // Upright cylinder with flat caps.
    cyl(key, c, r, h, rgb, o = {}) {
        this.tube(key, [c[0], c[1] - h / 2, c[2]], [c[0], c[1] + h / 2, c[2]], r, rgb, { ...o, segs: o.segs ?? this.segs })
    }

    // Flat soft-edged stain on the floor. The outer ring takes the floor colour, so the edge fades.
    disc(key, c, r, rgb, floorRGB, seed = 1, segs = 12) {
        const b = this.bucket(key)
        const n = [0, 1, 0]
        const rad = (i) => r * (0.7 + 0.35 * Math.abs(Math.sin(i * 1.7 + seed) * Math.cos(i * 0.9 + seed * 2)) + 0.12 * Math.sin(i * 3.1 + seed))
        const ring = (scale, col) => {
            const out = []
            for (let i = 0; i < segs; i++) {
                const a = i / segs * Math.PI * 2
                const rr = rad(i) * scale
                out.push({ p: [c[0] + Math.cos(a) * rr, c[1], c[2] + Math.sin(a) * rr], col })
            }
            return out
        }
        const inner = ring(0.45, rgb), mid = ring(0.8, mix(rgb, floorRGB, 0.5)), outer = ring(1, floorRGB)
        const emit = (p, col) => this._vert(b, p, n, [p[0] / this.uvScale, p[2] / this.uvScale], col, this._ao(p[0], p[1], p[2], false))
        for (let i = 0; i < segs; i++) {
            const j = (i + 1) % segs
            emit([c[0], c[1], c[2]], rgb)
            emit(inner[i].p, inner[i].col); emit(inner[j].p, inner[j].col)
            emit(inner[i].p, inner[i].col); emit(mid[i].p, mid[i].col); emit(mid[j].p, mid[j].col)
            emit(inner[i].p, inner[i].col); emit(mid[j].p, mid[j].col); emit(inner[j].p, inner[j].col)
            emit(mid[i].p, mid[i].col); emit(outer[i].p, outer[i].col); emit(outer[j].p, outer[j].col)
            emit(mid[i].p, mid[i].col); emit(outer[j].p, outer[j].col); emit(mid[j].p, mid[j].col)
        }
    }

    // Lumpy organ: a sphere with radial noise, so it looks grown rather than cut.
    organ(key, c, r, rgb, o = {}) {
        const n = o.segs ?? 9
        const bk = this.bucket(key)
        const R = (ph, th) => r * (1 + 0.14 * Math.sin(3 * th + 1.3 * ph) + 0.09 * Math.cos(5 * ph - 2 * th) + 0.05 * Math.sin(7 * th + 4 * ph))
        const pt = (ph, th) => {
            const rr = R(ph, th)
            const x = c[0] + rr * Math.sin(ph) * Math.cos(th), y = c[1] + rr * Math.cos(ph), z = c[2] + rr * Math.sin(ph) * Math.sin(th)
            const nx = Math.sin(ph) * Math.cos(th), ny = Math.cos(ph), nz = Math.sin(ph) * Math.sin(th)
            return [x, y, z, nx, ny, nz]
        }
        for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
            const p0 = i / n * Math.PI, p1 = (i + 1) / n * Math.PI, t0 = j / n * Math.PI * 2, t1 = (j + 1) / n * Math.PI * 2
            for (const w of [pt(p0, t0), pt(p0, t1), pt(p1, t1), pt(p0, t0), pt(p1, t1), pt(p1, t0)]) {
                this._vert(bk, [w[0], w[1], w[2]], [w[3], w[4], w[5]], [w[0] / this.uvScale, w[2] / this.uvScale], rgb, this._ao(w[0], w[1], w[2], o.ao))
            }
        }
    }

    // Low-poly blob for plants, bulbs and bags.
    blob(key, c, r, rgb, o = {}) {
        const n = o.segs ?? Math.max(4, Math.round(this.segs / 2))
        const sy = o.sy ?? 1
        const bk = this.bucket(key)
        for (let i = 0; i < n; i++) {
            for (let j = 0; j < n; j++) {
                const p = (i / n) * Math.PI, t0 = (j / n) * Math.PI * 2, t1 = ((j + 1) / n) * Math.PI * 2
                const pt = (ph, th) => {
                    const x = c[0] + r * Math.sin(ph) * Math.cos(th)
                    const y = c[1] + r * sy * Math.cos(ph)
                    const z = c[2] + r * Math.sin(ph) * Math.sin(th)
                    return [x, y, z, Math.sin(ph) * Math.cos(th), Math.cos(ph) / sy, Math.sin(ph) * Math.sin(th)]
                }
                const p1 = (i + 1) / n * Math.PI
                const A = pt(p, t0), B = pt(p, t1), C = pt(p1, t1), D = pt(p1, t0)
                for (const w of [A, B, C, A, C, D]) {
                    this._vert(bk, [w[0], w[1], w[2]], [w[3], w[4], w[5]], [w[0] / this.uvScale, w[2] / this.uvScale], rgb, this._ao(w[0], w[1], w[2], o.ao))
                }
            }
        }
    }

    // Heart body: a heart outline, domed at the front and back, tilted, darker in the top notch.
    // c: centre, r: half width. o.tilt rotates it about the view axis; o.depth is the dome height / r.
    heartBody(key, c, r, rgb, o = {}) {
        const N = o.segs ?? 16, S = o.rings ?? 6
        const tilt = o.tilt ?? 0.25, depth = (o.depth ?? 0.55) * r
        const bk = this.bucket(key)
        const outline = (t) => {
            const x = 16 * Math.sin(t) ** 3
            const y = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t) + 6
            return [x / 16 * r, y / 17 * r]
        }
        const pt = (t, s, side) => {
            const [ox, oy] = outline(t)
            const k = 1 + 0.05 * Math.sin(3 * t + 1.3) + 0.03 * Math.sin(5 * t + s * 4)
            const x = ox * s * k, y = oy * s * k
            const xr = x * Math.cos(tilt) - y * Math.sin(tilt), yr = x * Math.sin(tilt) + y * Math.cos(tilt)
            return [c[0] + xr, c[1] + yr, c[2] + side * depth * (1 - s * s)]
        }
        const vert = (t, s, side) => {
            const p = pt(t, s, side), e = 0.01
            const a = pt(t + e, s, side), b = pt(t - e, s, side), u = pt(t, s + e, side), v = pt(t, s - e, side)
            const T = [a[0] - b[0], a[1] - b[1], a[2] - b[2]], Sv = [u[0] - v[0], u[1] - v[1], u[2] - v[2]]
            let n = [T[1] * Sv[2] - T[2] * Sv[1], T[2] * Sv[0] - T[0] * Sv[2], T[0] * Sv[1] - T[1] * Sv[0]]
            const l = Math.hypot(n[0], n[1], n[2]) || 1
            n = n.map(q => q / l * (side < 0 ? -1 : 1))
            // darker in the top notch and toward the edges, lighter on the dome
            const groove = Math.exp(-t * t * 6) * s * s
            const shade = (1 - 0.45 * groove) * (0.85 + 0.15 * s)
            return { p, n, col: rgb.map(q => q * shade) }
        }
        for (const side of [1, -1]) for (let i = 0; i < S; i++) for (let j = 0; j < N; j++) {
            const s0 = Math.max(0.03, i / S), s1 = (i + 1) / S
            const t0 = j / N * Math.PI * 2, t1 = (j + 1) / N * Math.PI * 2
            const A = vert(t0, s0, side), B = vert(t1, s0, side), C = vert(t1, s1, side), D = vert(t0, s1, side)
            for (const w of [A, B, C, A, C, D]) this._vert(bk, w.p, w.n, [w.p[0] / this.uvScale, w.p[1] / this.uvScale], w.col, 1)
        }
    }

    // Smooth tube along a Catmull-Rom curve. Radius tapers r0 -> r1 with bark-like bumps.
    // pts: [[x,y,z], ...]. Flat caps at both ends. No ball ends.
    spline(key, pts, r0, r1, rgb, o = {}) {
        const curve = new THREE.CatmullRomCurve3(pts.map(p => new THREE.Vector3(p[0], p[1], p[2])), false, 'centripetal')
        const n = o.steps ?? Math.max(8, Math.round(curve.getLength() / 0.25))
        const segs = o.segs ?? this.segs
        const bump = o.bump ?? 0.1
        const frames = curve.computeFrenetFrames(n, false)
        const bk = this.bucket(key)
        const rings = []
        for (let i = 0; i <= n; i++) {
            const t = i / n
            const c = curve.getPointAt(t), N = frames.normals[i], B = frames.binormals[i]
            const r = r0 + (r1 - r0) * t
            const ring = []
            for (let j = 0; j <= segs; j++) {
                const a = j / segs * Math.PI * 2
                const k = 1 + bump * (0.6 * Math.sin(5 * a + 31 * t) + 0.4 * Math.sin(3 * a - 17 * t))
                const dx = N.x * Math.cos(a) + B.x * Math.sin(a), dy = N.y * Math.cos(a) + B.y * Math.sin(a), dz = N.z * Math.cos(a) + B.z * Math.sin(a)
                const rr = r * k
                ring.push([c.x + dx * rr, c.y + dy * rr, c.z + dz * rr, dx, dy, dz, t])
            }
            rings.push(ring)
        }
        for (let i = 0; i < n; i++) for (let j = 0; j < segs; j++) {
            const A = rings[i][j], B2 = rings[i][j + 1], C = rings[i + 1][j + 1], D = rings[i + 1][j]
            for (const w of [A, B2, C, A, C, D]) {
                this._vert(bk, [w[0], w[1], w[2]], [w[3], w[4], w[5]], [(j / segs) * 2, w[6] * n * 0.25], rgb, this._ao(w[0], w[1], w[2], o.ao))
            }
        }
        for (const [ring, end, sgn] of [[rings[0], curve.getPointAt(0), -1], [rings[n], curve.getPointAt(1), 1]]) {
            const T = curve.getTangentAt(sgn < 0 ? 0 : 1)
            const nrm = [T.x * sgn, T.y * sgn, T.z * sgn]
            for (let j = 0; j < segs; j++) {
                for (const w of [[end.x, end.y, end.z], ring[j], ring[j + 1]]) this._vert(bk, w, nrm, [0, 0], rgb, 1)
            }
        }
    }

    // Cloth hanging from a point at top = [x, y, z]: vertical folds, uneven lower edge, optional torn gaps.
    // along 'x' hangs in the x-y plane (folds in z); along 'z' hangs in the z-y plane (folds in x).
    cloth(key, top, along, w, h, rgb, o = {}) {
        const N = o.cols ?? 22, R = o.rows ?? 6
        const bk = this.bucket(key)
        const nf = Math.max(3, Math.round(w / 0.2))
        const floorY = top[1] - h
        const ybot = (u) => floorY + 0.18 + 0.025 * Math.sin(u * 11) + 0.015 * Math.sin(u * 27 + 1)
        const at = (u, v) => {
            const y = top[1] + (ybot(u) - top[1]) * v
            const lat = (u - 0.5) * w
            const fold = (0.04 + 0.03 * v) * Math.sin(u * Math.PI * 2 * nf + 0.6 * v)
            return along === 'x' ? [top[0] + lat, y, top[2] + fold] : [top[0] + fold, y, top[2] + lat]
        }
        const side = along === 'x' ? [0, 0, 1] : [1, 0, 0]
        const nrm = (u, v) => {
            const e = 0.01
            const T1 = [at(u + e, v)[0] - at(u - e, v)[0], at(u + e, v)[1] - at(u - e, v)[1], at(u + e, v)[2] - at(u - e, v)[2]]
            const T2 = [at(u, v + e)[0] - at(u, v - e)[0], at(u, v + e)[1] - at(u, v - e)[1], at(u, v + e)[2] - at(u, v - e)[2]]
            let n = [T1[1] * T2[2] - T1[2] * T2[1], T1[2] * T2[0] - T1[0] * T2[2], T1[0] * T2[1] - T1[1] * T2[0]]
            const l = Math.hypot(n[0], n[1], n[2]) || 1
            n = n.map(q => q / l)
            if (n[0] * side[0] + n[2] * side[2] < 0) n = n.map(q => -q)
            return n
        }
        const col = (u, v) => rgb.map(q => q * (1 - 0.3 * v) * (0.9 + 0.1 * Math.sin(u * 41 + v * 7)))
        for (let i = 0; i < N; i++) for (let j = 0; j < R; j++) {
            const u0 = i / N, u1 = (i + 1) / N, v0 = j / R, v1 = (j + 1) / R
            if (o.torn && ((u0 > 0.58 && u1 < 0.74 && j < 2) || (u0 > 0.82 && j === 0 && i % 2 === 0))) continue
            const C = [[u0, v0], [u1, v0], [u1, v1], [u0, v1]]
            const V = C.map(([u, v]) => ({ p: at(u, v), n: nrm(u, v), c: col(u, v) }))
            for (const [a, b, c] of [[0, 1, 2], [0, 2, 3]]) {
                // front face
                for (const k of [a, b, c]) this._vert(bk, V[k].p, V[k].n, [0, 0], V[k].c, this._ao(V[k].p[0], V[k].p[1], V[k].p[2], o.ao))
                // back face: reversed winding, flipped normal
                for (const k of [c, b, a]) this._vert(bk, V[k].p, V[k].n.map(q => -q), [0, 0], V[k].c, this._ao(V[k].p[0], V[k].p[1], V[k].p[2], o.ao))
            }
        }
    }

    // Build one BufferGeometry per bucket. Returns [{key, geometry, tris}].
    // A modelled piece (models.data.js), added to a room's bucket like any other shape. at: [x, z] on the floor;
    // X and Z: where the model's own x and z axes point in the room, as [x, z]. tint multiplies the painted colours.
    model(key, data, at, X, Z, tint = [1, 1, 1]) {
        const b = this.bucket(key), m = unpack(data)
        const vert = (i) => {
            const a = i * 3, px = m.pos[a], py = m.pos[a + 1], pz = m.pos[a + 2], nx = m.nor[a], ny = m.nor[a + 1], nz = m.nor[a + 2]
            const p = [at[0] + X[0] * px + Z[0] * pz, py, at[1] + X[1] * px + Z[1] * pz]
            const n = [X[0] * nx + Z[0] * nz, ny, X[1] * nx + Z[1] * nz]
            const ax = Math.abs(n[1]) > 0.6 ? 1 : Math.abs(n[0]) > Math.abs(n[2]) ? 0 : 2   // flat texture along the main side
            const uv = [ax === 0 ? p[2] : p[0], ax === 1 ? p[2] : p[1]].map((v) => v / this.uvScale)
            this._vert(b, p, n, uv, [m.col[a] * tint[0], m.col[a + 1] * tint[1], m.col[a + 2] * tint[2]], this._ao(p[0], p[1], p[2], true))
        }
        const n = this.detail ? m.idx.length : data.core   // low quality leaves the small parts out
        for (let k = 0; k < n; k++) vert(m.idx[k])
    }

    finish() {
        const out = []
        for (const [key, b] of this.buckets) {
            if (!b.p.length) continue
            fixWinding(b)
            const g = new THREE.BufferGeometry()
            g.setAttribute('position', new THREE.Float32BufferAttribute(b.p, 3))
            g.setAttribute('normal', new THREE.Float32BufferAttribute(b.n, 3))
            g.setAttribute('uv', new THREE.Float32BufferAttribute(b.uv, 2))
            if (b.a) {
                // shadows: rgb and alpha per vertex
                const rgba = new Float32Array(b.a.length * 4)
                for (let i = 0; i < b.a.length; i++) { rgba[i * 4] = b.c[i * 3]; rgba[i * 4 + 1] = b.c[i * 3 + 1]; rgba[i * 4 + 2] = b.c[i * 3 + 2]; rgba[i * 4 + 3] = b.a[i] }
                g.setAttribute('color', new THREE.BufferAttribute(rgba, 4))
            } else g.setAttribute('color', new THREE.Float32BufferAttribute(b.c, 3))
            // Lamp light, computed last so every prop can cast a baked shadow.
            if (this.light && !NO_LIGHT.has(key.slice(0, key.indexOf('|')))) {
                const bake = new Float32Array(b.p.length)
                const memo = new Map()   // shared corners are computed once (numeric keys)
                for (let i = 0; i < b.p.length; i += 3) {
                    // Numeric hash of position (1 cm) and normal sign: cheap, and shared corners hit the memo.
                    const id = ((Math.round(b.p[i] * 100) * 73856093) ^ (Math.round(b.p[i + 1] * 100) * 19349663) ^ (Math.round(b.p[i + 2] * 100) * 83492791) ^ (Math.sign(b.n[i]) + 2 * Math.sign(b.n[i + 1]) + 4 * Math.sign(b.n[i + 2]) + 8 * (Math.abs(b.n[i + 1]) > 0.5 ? 1 : 0)) * 1000003)
                    let L = memo.get(id)
                    if (!L) { L = this.light([b.p[i], b.p[i + 1], b.p[i + 2]], [b.n[i], b.n[i + 1], b.n[i + 2]], b.rooms); memo.set(id, L) }
                    bake[i] = L[0]; bake[i + 1] = L[1]; bake[i + 2] = L[2]
                }
                g.setAttribute('aBake', new THREE.BufferAttribute(bake, 3))
            }
            g.computeBoundingSphere()
            g.computeBoundingBox()
            out.push({ key, geometry: g, tris: b.p.length / 9 })
        }
        return out
    }
}

const unpacked = new Map()
function unpack(d) {
    if (unpacked.has(d)) return unpacked.get(d)
    const bytes = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
    const m = {
        pos: Float32Array.from(new Int16Array(bytes(d.pos).buffer), (v) => v / 1e4), nor: Float32Array.from(new Int8Array(bytes(d.nor).buffer), (v) => v / 127),
        col: Float32Array.from(bytes(d.col), (v) => (v / 255) ** 2.2), idx: new Uint16Array(bytes(d.idx).buffer),
    }
    unpacked.set(d, m)
    return m
}

// Per-vertex wear for props (option grad): darker towards the floor and on side faces; top faces keep full colour.
function gradK(p, n) {
    const h = Math.min(1, Math.max(0, p[1]) / 0.9)
    if (n[1] > 0.5) return 1
    return 0.42 + 0.58 * h
}

// Wall texture covers the full height once, so the tile band sits at the bottom.
const WALL_UV_H = 4

function mix(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t] }

// Turn triangles whose corner order disagrees with their normal. The materials are double-sided: three.js would take such
// a triangle for a back face, flip its normal, and the flashlight would leave it dark.
function fixWinding(b) {
    const p = b.p, n = b.n
    const swap = (a, i, j, size) => { for (let k = 0; k < size; k++) { const t = a[i * size + k]; a[i * size + k] = a[j * size + k]; a[j * size + k] = t } }
    for (let v = 0; v + 2 < p.length / 3; v += 3) {
        const i = v * 3
        const ux = p[i + 3] - p[i], uy = p[i + 4] - p[i + 1], uz = p[i + 5] - p[i + 2]
        const wx = p[i + 6] - p[i], wy = p[i + 7] - p[i + 1], wz = p[i + 8] - p[i + 2]
        const facing = (uy * wz - uz * wy) * (n[i] + n[i + 3] + n[i + 6]) + (uz * wx - ux * wz) * (n[i + 1] + n[i + 4] + n[i + 7]) + (ux * wy - uy * wx) * (n[i + 2] + n[i + 5] + n[i + 8])
        if (facing >= 0) continue
        swap(p, v + 1, v + 2, 3); swap(n, v + 1, v + 2, 3); swap(b.uv, v + 1, v + 2, 2); swap(b.c, v + 1, v + 2, 3)
        if (b.a) swap(b.a, v + 1, v + 2, 1)
    }
}
