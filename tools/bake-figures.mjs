// Sculpts the prey and the hunter from soft shapes (distance fields), reduces them to game meshes and writes
// src/figures.data.js. Everything is made here in code: no outside models. Run: node tools/bake-figures.mjs
// Coordinates: metres, the floor is y = 0, the figure looks towards -z.
import fs from 'node:fs'

const V = (x, y, z) => [x, y, z]
const mix = (a, b, t) => a + (b - a) * t
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x))
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t) }
const hex = (h) => [16, 8, 0].map((s) => (((parseInt(h.slice(1), 16) >> s) & 255) / 255) ** 2.2)
const noise = (x, y, z) => Math.sin(x * 1.7 + Math.sin(y * 2.3 + z)) * Math.sin(y * 1.9 + Math.sin(z * 2.1 + x)) * Math.sin(z * 1.5 + Math.sin(x * 2.7 + y))

// ─── shapes: { d(p), bone, col, k } ───
const cone = (a, b, ra, rb, bone, col, k = 0.02) => {   // a round limb from a to b
    const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], l2 = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2
    return { bone, col, k, d: (x, y, z) => { const t = clamp(((x - a[0]) * ab[0] + (y - a[1]) * ab[1] + (z - a[2]) * ab[2]) / l2); return Math.hypot(x - a[0] - ab[0] * t, y - a[1] - ab[1] * t, z - a[2] - ab[2] * t) - mix(ra, rb, t) } }
}
const ball = (c, r, bone, col, k = 0.02, tilt = 0) => {   // an ellipsoid, r = [x, y, z], tilted around x
    const cs = Math.cos(tilt), sn = Math.sin(tilt)
    return { bone, col, k, d: (x, y, z) => { x -= c[0]; y -= c[1]; z -= c[2]; const yy = y * cs + z * sn, zz = z * cs - y * sn; const k0 = Math.hypot(x / r[0], yy / r[1], zz / r[2]), k1 = Math.hypot(x / r[0] ** 2, yy / r[1] ** 2, zz / r[2] ** 2); return k1 < 1e-9 ? -Math.min(...r) : k0 * (k0 - 1) / k1 } }
}
// cloth: rings = [[y, rx, rz, cz], ...] from top to bottom; hem(angle) = height of the torn edge; solid above, hollow (wall = thick) up to `hollow` above the hem
const cloth = (rings, hem, thick, bone, col, folds = 0, hollow = 0.1) => {
    const at = (y) => { let i = 0; while (i < rings.length - 2 && y < rings[i + 1][0]) i++; const a = rings[i], b = rings[i + 1], t = clamp((a[0] - y) / (a[0] - b[0])), s = t * t * (3 - 2 * t); return [mix(a[1], b[1], s), mix(a[2], b[2], s), mix(a[3], b[3], s)] }
    return { bone, col, k: 0.004, cloth: true, d: (x, y, z) => { const [rx, rz, cz] = at(y), an = Math.atan2(z - cz, x), low = clamp((rings[0][0] - y) / (rings[0][0] - rings.at(-1)[0])); const f = 1 + folds * low * (Math.sin(an * 7 + y * 3) * 0.6 + Math.sin(an * 11 + 1.3) * 0.4); const d = (Math.hypot(x / (rx * f), (z - cz) / (rz * f)) - 1) * Math.min(rx, rz); const hy = hem(an), solid = Math.max(d, y - rings[0][0], hy - y); return Math.max(solid, -Math.max(d + thick, y - hy - hollow)) } }
}
const both = (f) => [f(-1, 'L'), f(1, 'R')].flat()

// ─── the prey: a small hare-like test subject, hunched, in a torn gown ───
const SK = hex('#a4949b'), SKD = hex('#5c4a58'), EAR = hex('#8d5560'), GO = hex('#7f968c'), GOD = hex('#39422f'), BAND = hex('#e6e2d2'), BLOOD = hex('#5b1512')
const prey = {
    // where triangles matter most: the face, the ears, the hands
    detail: (x, y, z) => (y > 0.52 ? 9 : z < -0.07 && y > 0.3 ? 5 : y > 0.44 ? 2 : 1),
    top: 0.845, cell: 0.0095, tris: 3000, box: [[-0.26, -0.02, -0.26], [0.26, 0.88, 0.3]],
    bones: { hip: [null, V(0, 0.27, 0.05)], chest: ['hip', V(0, 0.34, 0.05)], head: ['chest', V(0, 0.5, -0.02)], earL: ['head', V(-0.035, 0.66, 0)], earR: ['head', V(0.035, 0.66, 0)], armL: ['chest', V(-0.075, 0.45, 0)], foreL: ['armL', V(-0.125, 0.34, 0.02)], armR: ['chest', V(0.075, 0.45, 0)], foreR: ['armR', V(0.125, 0.34, 0.02)], legL: ['hip', V(-0.055, 0.26, 0.04)], shinL: ['legL', V(-0.082, 0.155, -0.045)], legR: ['hip', V(0.055, 0.26, 0.04)], shinR: ['legR', V(0.082, 0.155, -0.045)] },
    shapes: [
        ball(V(0, 0.28, 0.05), [0.072, 0.07, 0.068], 'hip', SK, 0.04), cone(V(0, 0.3, 0.055), V(0, 0.44, 0.015), 0.055, 0.066, 'chest', SK, 0.04), cone(V(0, 0.45, 0.0), V(0, 0.53, -0.045), 0.035, 0.028, 'chest', SK, 0.03),
        ball(V(0, 0.6, -0.06), [0.078, 0.076, 0.088], 'head', SK, 0.02), ball(V(0, 0.572, -0.128), [0.036, 0.029, 0.04], 'head', SK, 0.03), ball(V(0, 0.58, -0.166), [0.011, 0.009, 0.008], 'head', EAR, 0.006),
        ...both((s, S) => [
            ball(V(s * 0.052, 0.565, -0.09), [0.034, 0.03, 0.036], 'head', SK, 0.02),
            cone(V(s * 0.034, 0.655, -0.03), V(s * 0.062, 0.76, 0.015), 0.019, 0.028, 'ear' + S, SK, 0.015), cone(V(s * 0.062, 0.76, 0.015), V(s * (S === 'L' ? 0.1 : 0.085), S === 'L' ? 0.815 : 0.72, S === 'L' ? 0.05 : 0.105), 0.027, 0.011, 'ear' + S, EAR, 0.012),
            cone(V(s * 0.07, 0.455, 0), V(s * 0.125, 0.34, 0.02), 0.021, 0.0155, 'arm' + S, SK, 0.02), cone(V(s * 0.125, 0.34, 0.02), V(s * 0.062, 0.345, -0.1), 0.0155, 0.012, 'fore' + S, SK, 0.01), ball(V(s * 0.05, 0.35, -0.117), [0.016, 0.018, 0.02], 'fore' + S, SKD, 0.01),
            ...[-0.012, 0.0, 0.012].map((o) => cone(V(s * 0.048 + o, 0.355, -0.128), V(s * 0.036 + o, 0.375, -0.15), 0.0066, 0.0048, 'fore' + S, SKD, 0.004)),
            cone(V(s * 0.055, 0.265, 0.04), V(s * 0.082, 0.155, -0.045), 0.04, 0.026, 'leg' + S, SK, 0.025), cone(V(s * 0.082, 0.155, -0.045), V(s * 0.078, 0.055, 0.045), 0.023, 0.014, 'shin' + S, SK, 0.012), cone(V(s * 0.078, 0.042, 0.045), V(s * 0.085, 0.02, -0.07), 0.018, 0.017, 'shin' + S, SKD, 0.015),
        ]),
        cone(V(0.104, 0.342, -0.02), V(0.092, 0.343, -0.043), 0.0185, 0.0182, 'foreR', BAND, 0.002),
        cloth([[0.478, 0.062, 0.05, 0.0], [0.43, 0.092, 0.08, 0.012], [0.32, 0.1, 0.098, 0.04], [0.14, 0.135, 0.128, 0.045]], (a) => 0.175 + 0.028 * Math.sin(a * 5 + 1) + 0.02 * Math.sin(a * 13) + 0.045 * Math.max(0, Math.sin(a + 2.2)), 0.02, 'chest', GO, 0.09, 0.05),
    ],
    paint(c, x, y, z, sh) {
        if (sh.cloth) {
            const g = smooth(0.32, 0.16, y) * 0.75 + 0.25 * clamp(noise(x * 30, y * 30, z * 30) + 0.3)
            c = c.map((v, i) => mix(v, GOD[i], g)); if (noise(x * 21 + 4, y * 17, z * 23) > 0.42) c = c.map((v, i) => mix(v, BLOOD[i], 0.55))
            const h = Math.hypot(x + 0.012, (y - 0.405) * 1.05); if (z < 0 && h < 0.036) return [1, 0.03, 0.03]     // the heart glows through the cloth (the shader looks for this red)
            return c
        }
        const around = Math.min(Math.hypot(x - 0.043, y - 0.612, (z + 0.12)), Math.hypot(x + 0.043, y - 0.612, (z + 0.12)))
        const v = clamp(0.75 * smooth(0.055, 0.028, around) + 0.55 * smooth(0.15, 0.6, Math.abs(noise(x * 40, y * 28, z * 40))) + 0.35 * smooth(0.12, 0.02, y))
        return c.map((q, i) => mix(q, SKD[i], v))
    },
}

// ─── the hunter: an orderly the building has grown into ───
const CO = hex('#3b403c'), COD = hex('#171a18'), AP = hex('#b3ab93'), RUST = hex('#4a2418'), WRAP = hex('#cfc6ae'), WRD = hex('#6f6650'), GL = hex('#5c2b26'), TR = hex('#1a1c1b'), BARK = hex('#4b3527'), METAL = hex('#3f5a5c'), HOLE = hex('#050404')
const path = (pts, ra, rb, bone, col, k = 0.012) => pts.slice(1).map((p, i) => cone(pts[i], p, mix(ra, rb, i / (pts.length - 1)), mix(ra, rb, (i + 1) / (pts.length - 1)), bone, col, k))
const hunter = {
    detail: (x, y, z) => (y > 1.7 && z < -0.03 ? 60 : z < -0.24 ? 14 : z > 0.13 && y > 1.6 ? 6 : y > 1.15 ? 2 : 1),
    top: 2.2, cell: 0.0165, tris: 4800, box: [[-0.62, -0.03, -0.72], [0.62, 2.28, 0.5]],
    bones: { hip: [null, V(0, 1.02, 0.03)], chest: ['hip', V(0, 1.16, 0.03)], head: ['chest', V(0, 1.72, -0.08)], armL: ['chest', V(-0.23, 1.62, 0.02)], foreL: ['armL', V(-0.4, 1.2, 0.1)], armR: ['chest', V(0.23, 1.62, 0.02)], foreR: ['armR', V(0.4, 1.2, 0.1)], legL: ['hip', V(-0.1, 0.98, 0.03)], shinL: ['legL', V(-0.12, 0.52, -0.02)], legR: ['hip', V(0.1, 0.98, 0.03)], shinR: ['legR', V(0.12, 0.52, -0.02)] },
    shapes: [
        ball(V(0, 1.02, 0.03), [0.15, 0.12, 0.11], 'hip', CO, 0.08), cone(V(0, 1.08, 0.03), V(0, 1.5, 0.05), 0.12, 0.17, 'chest', CO, 0.08), ball(V(0, 1.6, 0.09), [0.24, 0.17, 0.15], 'chest', CO, 0.08, 0.4), cone(V(0, 1.66, 0.0), V(0, 1.78, -0.13), 0.07, 0.055, 'chest', WRD, 0.04),
        ball(V(0, 1.86, -0.17), [0.088, 0.135, 0.105], 'head', WRAP, 0.03, 0.18), ball(V(0, 1.765, -0.215), [0.055, 0.06, 0.06], 'head', WRAP, 0.04),
        ...both((s, S) => [
            ball(V(s * 0.225, 1.63, 0.03), [0.085, 0.08, 0.08], 'arm' + S, CO, 0.05), cone(V(s * 0.235, 1.6, 0.02), V(s * 0.4, 1.2, 0.1), 0.072, 0.055, 'arm' + S, CO, 0.04), cone(V(s * 0.4, 1.2, 0.1), V(s * 0.32, 1.12, -0.27), 0.056, 0.05, 'fore' + S, CO, 0.03), cone(V(s * 0.32, 1.12, -0.27), V(s * 0.305, 1.115, -0.36), 0.032, 0.034, 'fore' + S, GL, 0.012), ball(V(s * 0.3, 1.11, -0.41), [0.042, 0.05, 0.058], 'fore' + S, GL, 0.02),
            ...[0, 1, 2].flatMap((i) => path([V(s * (0.335 - i * 0.002), 1.135 - i * 0.032, -0.43), V(s * (0.315 - i * 0.004), 1.13 - i * 0.034, -0.5), V(s * 0.268, 1.12 - i * 0.034, -0.485)], 0.0175, 0.0125, 'fore' + S, GL, 0.006)),
            cone(V(s * 0.1, 0.98, 0.03), V(s * 0.12, 0.52, -0.02), 0.095, 0.065, 'leg' + S, TR, 0.04), cone(V(s * 0.12, 0.52, -0.02), V(s * 0.125, 0.1, 0.05), 0.062, 0.045, 'shin' + S, TR, 0.03), cone(V(s * 0.125, 0.055, 0.06), V(s * 0.14, 0.045, -0.13), 0.052, 0.045, 'shin' + S, COD, 0.03),
        ]),
        cloth([[1.52, 0.2, 0.16, 0.05], [1.15, 0.185, 0.155, 0.035], [0.85, 0.245, 0.215, 0.04], [0.2, 0.36, 0.34, 0.07]], (a) => 0.3 + 0.05 * Math.sin(a * 4 + 0.5) + 0.05 * Math.sin(a * 9) + 0.035 * Math.sin(a * 17), 0.04, 'hip', CO, 0.07, 0.2),
        // what grew through the coat: branches from the back and a root around one arm
        ...path([V(-0.08, 1.62, 0.18), V(-0.17, 1.84, 0.26), V(-0.16, 2.02, 0.22), V(-0.27, 2.19, 0.25)], 0.034, 0.012, 'chest', BARK), ...path([V(-0.16, 1.95, 0.24), V(-0.05, 2.11, 0.24)], 0.02, 0.011, 'chest', BARK), ...path([V(-0.17, 1.84, 0.26), V(-0.33, 1.95, 0.29), V(-0.4, 1.93, 0.27)], 0.022, 0.011, 'chest', BARK),
        ...path([V(0.1, 1.62, 0.18), V(0.2, 1.8, 0.28), V(0.33, 1.9, 0.25), V(0.37, 2.06, 0.28)], 0.032, 0.011, 'chest', BARK), ...path([V(0.2, 1.8, 0.28), V(0.19, 1.97, 0.31)], 0.02, 0.011, 'chest', BARK),
        ...path([V(0.17, 1.7, 0.1), V(0.33, 1.56, 0.02), V(0.37, 1.42, 0.13), V(0.3, 1.32, 0.03), V(0.45, 1.22, 0.05)], 0.026, 0.013, 'armR', BARK, 0.02),
        // the net gun in the left hand
        cone(V(-0.29, 1.15, -0.3), V(-0.29, 1.16, -0.66), 0.028, 0.034, 'foreL', METAL, 0.004), cone(V(-0.29, 1.16, -0.6), V(-0.29, 1.16, -0.67), 0.052, 0.058, 'foreL', METAL, 0.01), cone(V(-0.29, 1.2, -0.36), V(-0.29, 1.2, -0.48), 0.028, 0.028, 'foreL', METAL, 0.006),
    ],
    carve: [ball(V(-0.036, 1.875, -0.272), [0.024, 0.02, 0.028], 'head', HOLE), ball(V(0.036, 1.875, -0.272), [0.024, 0.02, 0.028], 'head', HOLE), ball(V(0, 1.79, -0.282), [0.03, 0.009, 0.03], 'head', HOLE)],
    paint(c, x, y, z, sh) {
        if (sh.bone === 'head') {
            const hole = Math.min(Math.hypot(x - 0.036, y - 1.875), Math.hypot(x + 0.036, y - 1.875), Math.hypot(x * 0.4, (y - 1.79) * 1.6) + 0.008)
            if (z < -0.2 && hole < 0.026) return HOLE
            const w = Math.sin((y + x * 0.35) * 105) > 0.55 ? 0.7 : 0.12 * clamp(noise(x * 40, y * 40, z * 40) + 0.5)
            c = c.map((v, i) => mix(v, WRD[i], w)); const s = smooth(0.06, 0.02, Math.abs(x)) * smooth(1.85, 1.76, y) * (z < -0.1 ? 0.8 : 0); return c.map((v, i) => mix(v, RUST[i], s))
        }
        if (sh.col === CO) {
            const front = z < 0.02 && Math.abs(x) < 0.125 + 0.03 * smooth(1.2, 0.6, y) && y < 1.5 && y > 0.42 && !/arm|fore/.test(sh.bone)
            if (front) { const n = noise(x * 13, y * 9, 2) + 0.35 * noise(x * 40, y * 30, 5); return AP.map((v, i) => mix(v, RUST[i], clamp(smooth(0.0, 0.45, n) * 0.9 + smooth(0.75, 0.42, y) * 0.6))) }
            const g = clamp(0.35 * noise(x * 9, y * 6, z * 9) + 0.3 + smooth(0.8, 0.3, y) * 0.5); return c.map((v, i) => mix(v, COD[i], g))
        }
        return c.map((v) => v * (0.8 + 0.35 * noise(x * 35, y * 35, z * 35)))
    },
}

// ─── first-person hands (viewmodel space: metres, the camera looks towards -z) ───
// One mesh per hand, so each hand can follow its gun or lamp when the gun kicks back. Every shape hangs on one bone.
const HSK = hex('#b29ca6'), HSKD = hex('#6f5f69'), GLV = hex('#5a1a16'), CUFF = hex('#3a100e'), FIST = hex('#6a2420')
const handPrey = (x) => ({
    bones: { root: [null, V(0, 0, 0)] }, cell: 0.0032, tris: 700, detail: () => 1, box: [[x - 0.07, -0.7, -0.27], [x + 0.07, -0.02, 0.1]],
    shapes: [
        cone(V(x, -0.66, 0.08), V(x, -0.27, -0.01), 0.04, 0.034, 'root', GO, 0.012),                                         // the torn sleeve
        ball(V(x + 0.03, -0.268, -0.03), [0.011, 0.02, 0.01], 'root', GOD, 0.008), ball(V(x - 0.024, -0.265, -0.022), [0.01, 0.018, 0.011], 'root', GOD, 0.008),
        cone(V(x, -0.27, -0.01), V(x, -0.11, -0.08), 0.03, 0.02, 'root', HSK, 0.012),                                        // bare forearm
        cone(V(x, -0.112, -0.078), V(x, -0.095, -0.095), 0.0225, 0.0225, 'root', BAND, 0.003),                             // wristband
        ball(V(x, -0.13, -0.13), [0.026, 0.032, 0.016], 'root', HSK, 0.012, 0.3),                                             // palm
        cone(V(x + 0.03, -0.12, -0.12), V(x + 0.012, -0.15, -0.165), 0.0095, 0.0065, 'root', HSK, 0.006),                     // thumb
        ...[-0.016, 0, 0.016].map((o) => cone(V(x + o, -0.145, -0.15), V(x + o * 1.2, -0.18, -0.2), 0.0085, 0.0055, 'root', HSK, 0.005)),   // three fingers
        ball(V(x, -0.2, -0.205), [0.006, 0.006, 0.006], 'root', HSKD, 0.004),                                                // fingertips
    ],
    paint: (c, x, y, z, sh) => c,
})
// the gun hand: a long dark red glove on the grip, a coat sleeve, a root coiled round the forearm
const handGunner = () => ({
    bones: { root: [null, V(0, 0, 0)] }, cell: 0.0042, tris: 700, detail: () => 1, box: [[-0.14, -0.72, -0.06], [0.14, 0.12, 0.36]],
    shapes: [
        cone(V(0, -0.68, 0.3), V(0, -0.2, 0.2), 0.072, 0.062, 'root', CO, 0.03),                                              // coat sleeve
        ...path(Array.from({ length: 9 }, (_, k) => V(0.075 * Math.cos(k * 0.85), -0.3 - k * 0.018, 0.25 + 0.075 * Math.sin(k * 0.85))), 0.0145, 0.0125, 'root', BARK, 0.008),   // root round the forearm
        cone(V(0, -0.2, 0.19), V(0, -0.1, 0.13), 0.052, 0.047, 'root', GLV, 0.02),                                              // long glove
        ball(V(0, -0.05, 0.125), [0.046, 0.05, 0.046], 'root', FIST, 0.012),                                                    // fist round the grip
        ...[-0.024, -0.008, 0.008, 0.024].map((o) => cone(V(o, -0.002, 0.1), V(o, -0.085, 0.058), 0.0115, 0.0095, 'root', GLV, 0.006)),   // fingers over the grip
        cone(V(0.034, -0.03, 0.105), V(0.02, -0.075, 0.065), 0.0105, 0.009, 'root', GLV, 0.006),                             // thumb
    ],
    paint: (c, x, y, z, sh) => c,
})
// the lamp hand: the same glove and sleeve, fingers round the lamp body
const handLamp = () => ({
    bones: { root: [null, V(0, 0, 0)] }, cell: 0.0042, tris: 700, detail: () => 1, box: [[-0.7, -0.72, -0.08], [-0.4, 0.13, 0.36]],
    shapes: [
        cone(V(-0.55, -0.68, 0.3), V(-0.55, -0.16, 0.12), 0.07, 0.06, 'root', CO, 0.03),                                    // coat sleeve
        cone(V(-0.55, -0.16, 0.12), V(-0.55, -0.02, 0.07), 0.052, 0.047, 'root', GLV, 0.02),                                // long glove
        ball(V(-0.55, 0.04, 0.02), [0.046, 0.046, 0.046], 'root', FIST, 0.012),                                             // fist round the lamp
        ...[-0.022, -0.007, 0.008, 0.023].map((o) => cone(V(-0.55 + o, 0.085, 0.03), V(-0.55 + o, 0.045, -0.035), 0.0115, 0.0095, 'root', GLV, 0.006)),   // fingers over the lamp
        cone(V(-0.58, 0.02, 0.04), V(-0.6, 0.0, 0.0), 0.0105, 0.009, 'root', GLV, 0.006),                                    // thumb
    ],
    paint: (c, x, y, z, sh) => c,
})

// ─── field, mesh (surface nets), reduction (quadric), skin, colour ───
function bake(F) {
    const S = F.shapes, field = (x, y, z) => { let d = 1e9; for (const s of S) { const e = s.d(x, y, z), k = s.k; const h = Math.max(k - Math.abs(d - e), 0) / k; d = Math.min(d, e) - h * h * k * 0.25 } for (const c of F.carve ?? []) d = Math.max(d, -c.d(x, y, z)); return d }
    const [lo, hi] = F.box, h = F.cell, n = [0, 1, 2].map((i) => Math.ceil((hi[i] - lo[i]) / h) + 1), id = (i, j, k) => i + n[0] * (j + n[1] * k)
    const D = new Float32Array(n[0] * n[1] * n[2]); for (let k = 0; k < n[2]; k++) for (let j = 0; j < n[1]; j++) for (let i = 0; i < n[0]; i++) D[id(i, j, k)] = field(lo[0] + i * h, lo[1] + j * h, lo[2] + k * h)
    const vid = new Int32Array(D.length).fill(-1), P = [], T = []
    for (let k = 0; k < n[2] - 1; k++) for (let j = 0; j < n[1] - 1; j++) for (let i = 0; i < n[0] - 1; i++) {
        let m = 0, c = [0, 0, 0]
        for (let a = 0; a < 3; a++) for (let u = 0; u < 2; u++) for (let v = 0; v < 2; v++) { const o = [0, 0, 0]; o[(a + 1) % 3] = u; o[(a + 2) % 3] = v; const p = [...o]; p[a] = 1; const da = D[id(i + o[0], j + o[1], k + o[2])], db = D[id(i + p[0], j + p[1], k + p[2])]; if ((da < 0) !== (db < 0)) { const t = da / (da - db); c = c.map((q, x) => q + o[x] + (x === a ? t : 0)); m++ } }
        if (m) { vid[id(i, j, k)] = P.length; P.push([lo[0] + (i + c[0] / m) * h, lo[1] + (j + c[1] / m) * h, lo[2] + (k + c[2] / m) * h]) }
    }
    for (let k = 1; k < n[2] - 1; k++) for (let j = 1; j < n[1] - 1; j++) for (let i = 1; i < n[0] - 1; i++) for (let a = 0; a < 3; a++) {
        const e = [0, 0, 0]; e[a] = 1; const da = D[id(i, j, k)], db = D[id(i + e[0], j + e[1], k + e[2])]; if ((da < 0) === (db < 0)) continue
        const u = [0, 0, 0], v = [0, 0, 0]; u[(a + 1) % 3] = 1; v[(a + 2) % 3] = 1; const q = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([s, t]) => vid[id(i - s * u[0] - t * v[0], j - s * u[1] - t * v[1], k - s * u[2] - t * v[2])])
        if (da < 0) T.push([q[0], q[1], q[2]], [q[0], q[2], q[3]]); else T.push([q[0], q[2], q[1]], [q[0], q[3], q[2]])
    }
    const full = T.length; let { P: p, T: t } = reduce(P, T, F.tris, F.detail)
    const grad = (x, y, z) => { const e = h * 0.35, g = [field(x + e, y, z) - field(x - e, y, z), field(x, y + e, z) - field(x, y - e, z), field(x, y, z + e) - field(x, y, z - e)], l = Math.hypot(...g) || 1; return g.map((q) => q / l) }
    const names = Object.keys(F.bones), out = { pos: [], nor: [], col: [], si: [], sw: [], idx: t.flat() }
    for (const v of p) {
        for (let r = 0; r < 3; r++) { const g = grad(...v), d = field(...v); for (let a = 0; a < 3; a++) v[a] -= g[a] * clamp(d, -h / 2, h / 2) }
        const N = grad(...v), ds = S.map((s) => s.d(...v)); let best = 0; ds.forEach((d, i) => { if (d < ds[best]) best = i })
        let ao = 0; for (let s = 1; s <= 5; s++) { const e = s * h * 2.2; ao += (e - Math.min(e, field(v[0] + N[0] * e, v[1] + N[1] * e, v[2] + N[2] * e))) / e / 5 }
        const c = F.paint(S[best].col, ...v, S[best]); const heart = c[0] === 1 && c[1] < 0.05, shade = heart ? 1 : (1 - 0.88 * clamp(ao * 1.35)) * mix(0.5, 1.12, 0.5 + 0.5 * N[1])   // corners and undersides are dark: the beam comes from the viewer and flattens everything
        const w = {}; S.forEach((s, i) => { if (s.cloth) return; const q = Math.exp(-Math.max(0, ds[i] - Math.min(...ds.filter((_, j) => !S[j].cloth))) / (h * 1.6)); w[s.bone] = Math.max(w[s.bone] ?? 0, q) })
        if (S[best].cloth) {   // cloth follows the body above, and the legs a little below
            const hipY = F.bones.hip[1][1], low = clamp((hipY - v[1]) / (hipY * 0.7)); for (const k in w) delete w[k]
            const up = smooth(hipY - hipY * 0.05, hipY * 1.3, v[1]); w.chest = up; w.hip = 1 - up; const L = 0.6 * low * smooth(0.06 * hipY, -0.1 * hipY, v[0]), R = 0.6 * low * smooth(-0.06 * hipY, 0.1 * hipY, v[0]); w.hip *= 1 - Math.max(L, R); w.legL = L * 0.8; w.legR = R * 0.8
        }
        const top = Object.entries(w).sort((a, b) => b[1] - a[1]).slice(0, 4), sum = top.reduce((a, b) => a + b[1], 0)
        while (top.length < 4) top.push([names[0], 0])
        out.pos.push(...v); out.nor.push(...N); out.col.push(...c.map((q) => clamp(q * shade) ** (1 / 2.2))); out.si.push(...top.map((b) => names.indexOf(b[0]))); const b = top.map((q) => Math.round(q[1] / sum * 255)); b[0] += 255 - b.reduce((x, y) => x + y, 0); out.sw.push(...b)
    }
    const ys = p.map((v) => v[1]); console.log(`grid ${n.join('x')}, ${full} -> ${t.length} triangles, ${p.length} vertices, height ${Math.min(...ys).toFixed(3)}..${Math.max(...ys).toFixed(3)}`)
    return out
}

function reduce(P, T, target, detail = () => 1) {
    P = P.map((p) => [...p]); const Q = P.map(() => new Float64Array(10)), VT = P.map(() => new Set()), alive = T.map(() => true); let count = T.length
    const cross = (a, b, c) => { const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]]; return [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]] }
    T.forEach((t, i) => { const c = cross(...t.map((v) => P[v])), l = Math.hypot(...c) || 1e-12, [a, b, d] = c.map((q) => q / l), e = -(a * P[t[0]][0] + b * P[t[0]][1] + d * P[t[0]][2]), q = [a * a, a * b, a * d, a * e, b * b, b * d, b * e, d * d, d * e, e * e]; const w = l * detail(...P[t[0]]); for (const v of t) { VT[v].add(i); q.forEach((x, k) => { Q[v][k] += x * w }) } })
    const err = (q, [x, y, z]) => q[0] * x * x + 2 * q[1] * x * y + 2 * q[2] * x * z + 2 * q[3] * x + q[4] * y * y + 2 * q[5] * y * z + 2 * q[6] * y + q[7] * z * z + 2 * q[8] * z + q[9]
    const H = [], ver = new Int32Array(P.length), up = (i) => { while (i) { const p = (i - 1) >> 1; if (H[p][0] <= H[i][0]) break; [H[p], H[i]] = [H[i], H[p]]; i = p } }, down = () => { let i = 0; for (;;) { let c = 2 * i + 1; if (c >= H.length) break; if (c + 1 < H.length && H[c + 1][0] < H[c][0]) c++; if (H[i][0] <= H[c][0]) break; [H[c], H[i]] = [H[i], H[c]]; i = c } }
    const push = (a, b) => { const q = Q[a].map((x, i) => x + Q[b][i]); let best = null; for (const s of [0, 0.5, 1]) { const p = P[a].map((x, i) => mix(x, P[b][i], s)), e = err(q, p) + 1e-9 * Math.hypot(...P[a].map((x, i) => x - P[b][i])); if (!best || e < best[0]) best = [e, p] } H.push([best[0], a, b, ver[a], ver[b], best[1]]); up(H.length - 1) }
    const nb = (v) => { const s = new Set(); for (const t of VT[v]) for (const u of T[t]) if (u !== v) s.add(u); return s }
    for (let v = 0; v < P.length; v++) for (const u of nb(v)) if (u > v) push(v, u)
    while (count > target && H.length) {
        const [, a, b, va, vb, p] = H[0]; const last = H.pop(); if (H.length) { H[0] = last; down() } if (ver[a] !== va || ver[b] !== vb) continue
        const na = nb(a), nbb = nb(b); let common = 0; for (const x of na) if (nbb.has(x)) common++; if (common !== 2) continue
        let flip = false; for (const [v, o] of [[a, b], [b, a]]) for (const t of VT[v]) { if (T[t].includes(o)) continue; const old = cross(...T[t].map((x) => P[x])), nw = cross(...T[t].map((x) => (x === v ? p : P[x]))), l = Math.hypot(...old) * Math.hypot(...nw); if (old[0] * nw[0] + old[1] * nw[1] + old[2] * nw[2] < 0.25 * l) { flip = true; break } } if (flip) continue
        P[a] = p; Q[a].forEach((_, i) => { Q[a][i] += Q[b][i] }); for (const t of VT[b]) { if (T[t].includes(a)) { alive[t] = false; count--; for (const x of T[t]) VT[x].delete(t) } else { T[t] = T[t].map((x) => (x === b ? a : x)); VT[a].add(t) } } VT[b].clear(); ver[a]++; ver[b]++; for (const u of nb(a)) push(a, u)
    }
    const map = new Map(), NP = [], NT = []; T.forEach((t, i) => { if (alive[i]) NT.push(t.map((v) => { if (!map.has(v)) { map.set(v, NP.length); NP.push(P[v]) } return map.get(v) })) }); return { P: NP, T: NT }
}

const b64 = (a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('base64')
let js = '// Made by tools/bake-figures.mjs: do not edit by hand. pos: 0.1 mm, normals and colours: 8 bit.\n'
const data = (F) => { const m = bake(F); return { bones: F.bones, pos: b64(Int16Array.from(m.pos, (x) => Math.round(x * 1e4))), nor: b64(Int8Array.from(m.nor, (x) => Math.round(x * 127))), col: b64(Uint8Array.from(m.col, (x) => Math.round(x * 255))), si: b64(Uint8Array.from(m.si)), sw: b64(Uint8Array.from(m.sw)), idx: b64(Uint16Array.from(m.idx)) } }
for (const [name, F] of Object.entries({ prey, hunter })) js += `export const ${name} = ${JSON.stringify(data(F))}\n`
// hands: one mesh per hand (two draw calls per role)
for (const [name, pair] of Object.entries({ preyHands: { right: handPrey(0.05), left: handPrey(-0.55) }, hunterHands: { right: handGunner(), left: handLamp() } })) {
    const out = {}; for (const [side, F] of Object.entries(pair)) out[side] = data(F)
    js += `export const ${name} = ${JSON.stringify(out)}\n`
}
fs.writeFileSync(new URL('../src/figures.data.js', import.meta.url), js)
console.log('src/figures.data.js', (js.length / 1024).toFixed(0), 'KB')
