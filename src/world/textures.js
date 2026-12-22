// src/world/textures.js — colour and normal maps made in code from one height field.
// Colour is greyscale so vertex colours tint it. Normal maps come from the same height, so bumps match the colour.
// Walls: u covers 2 m, v covers 4 m (full height). Floors: u and v cover 2 m.
// To swap in real art later, replace makeSurface() output through the table in buildMap.js (SURFACES).
// The work is written as generators that yield every ROWS rows, so the map build can give the page back in small steps.
// makeSurface() runs them to the end at once.
import * as THREE from 'three'

const ROWS = 16

function rng(seed) {
    let s = seed >>> 0 || 1
    return () => {
        s ^= s << 13; s >>>= 0
        s ^= s >> 17
        s ^= s << 5; s >>>= 0
        return s / 4294967296
    }
}

// Smooth value noise on a wrapping lattice, 0..1. Lattice indices and smoothing weights are computed once per column and row.
function* valueNoiseSteps(size, cells, rand) {
    const g = new Float32Array(cells * cells)
    for (let i = 0; i < g.length; i++) g[i] = rand()
    const out = new Float32Array(size * size)
    const cs = size / cells
    const xa = new Int32Array(size), xb = new Int32Array(size), sxs = new Float64Array(size)
    for (let x = 0; x < size; x++) {
        const fx = x / cs
        const x0 = Math.floor(fx)
        const tx = fx - x0
        xa[x] = x0 % cells; xb[x] = (x0 + 1) % cells; sxs[x] = tx * tx * (3 - 2 * tx)
    }
    for (let y = 0; y < size; y++) {
        if (y % ROWS === 0) yield { phase: 'textures', pass: 'noise', done: y, total: size }
        const fy = y / cs
        const y0 = Math.floor(fy)
        const ty = fy - y0
        const sy = ty * ty * (3 - 2 * ty)
        const ya = (y0 % cells) * cells, yc = ((y0 + 1) % cells) * cells
        for (let x = 0; x < size; x++) {
            const sx = sxs[x]
            const a = g[ya + xa[x]], b = g[ya + xb[x]], c = g[yc + xa[x]], d = g[yc + xb[x]]
            out[y * size + x] = (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy
        }
    }
    return out
}

// Height field per kind. h is 0..1, where 1 is the surface and lower is a groove or grout.
function* heightFieldSteps(kind, S, rand) {
    const h = new Float32Array(S * S)
    const n1 = yield* valueNoiseSteps(S, 6, rand), n2 = yield* valueNoiseSteps(S, 24, rand), n3 = yield* valueNoiseSteps(S, 64, rand)
    const stain = yield* valueNoiseSteps(S, 3, rand)
    const chip = yield* valueNoiseSteps(S, 40, rand)
    const extra = { stain: new Float32Array(S * S), roots: new Float32Array(S * S), moss: new Float32Array(S * S) }
    for (let y = 0; y < S; y++) {
        if (y % ROWS === 0) yield { phase: 'textures', pass: 'height', done: y, total: S }
        for (let x = 0; x < S; x++) {
            const k = y * S + x
            const u = x / S, v = y / S
            let v0 = 0.82 + (n1[k] - 0.5) * 0.12 + (n3[k] - 0.5) * 0.05 // painted plaster
            let s = 0
            if (kind === 'plaster-tile' || kind === 'roots') {
                // Tiled lower band, 1.2 m of the 4 m wall. Grout is a groove. Roots skip the tiles.
                const band = kind === 'plaster-tile' && v < 0.3
                if (band) {
                    const tu = (u * 12) % 1, tv = (v * 27) % 1
                    const grout = tu < 0.05 || tv < 0.06
                    v0 = grout ? 0.35 : 0.9 + (n2[k] - 0.5) * 0.04
                }
                // Rail: a ridge at the top of the band.
                if (kind === 'plaster-tile' && Math.abs(v - 0.31) < 0.012) v0 = 0.98
                // Chips cluster near the band's top edge and near corners of the texture.
                const edge = Math.max(0, 1 - Math.abs(v - 0.3) * 6) + Math.max(0, 1 - Math.min(u, 1 - u) * 6)
                if (chip[k] > 0.985 - 0.05 * edge) v0 = 0.62
                if (kind === 'roots') {
                    // Roots: thin ridges that wander across the wall.
                    const r = Math.abs(Math.sin((n2[k] * 6 + u * 4 + v * 2.5) * Math.PI * 2))
                    if (r < 0.04 && v > 0.3) { v0 = 0.45; extra.roots[k] = 1 }
                    // Moss grows up from the floor and gathers in the corners, with soft edges (0..1).
                    const grow = Math.max(0, 1 - v / 0.55)
                    const corner = Math.max(0, 1 - Math.min(u, 1 - u) * 5) * 0.6
                    extra.moss[k] = Math.max(0, Math.min(1, (grow * 0.8 + corner * 0.5 + (n1[k] - 0.5) * 0.9) * 1.6 - 0.45))
                }
            } else if (kind === 'panel') {
                // Clean lab panels with seams.
                const seam = (u * 2) % 1 < 0.02 || (v * 2) % 1 < 0.02
                v0 = seam ? 0.45 : 0.93 + (n2[k] - 0.5) * 0.02
            } else if (kind === 'tile') {
                // Hospital floor: 0.5 m tiles, worn corners, grout grooves.
                const tu = (u * 4) % 1, tv = (v * 4) % 1
                const grout = tu < 0.03 || tv < 0.03
                v0 = grout ? 0.4 : 0.88 + (n2[k] - 0.5) * 0.08
                if (n1[k] > 0.8) v0 *= 0.9
            } else if (kind === 'lab-floor') {
                const tu = (u * 4) % 1, tv = (v * 4) % 1
                const seam = tu < 0.015 || tv < 0.015
                v0 = seam ? 0.42 : 0.92 + (n2[k] - 0.5) * 0.03
            } else if (kind === 'moss') {
                v0 = 0.55 + (n1[k] - 0.5) * 0.5 + (n2[k] - 0.5) * 0.25
                extra.moss[k] = Math.max(0, Math.min(1, (n1[k] - 0.4) * 4))
            }
            // Stains: soft dark blobs, more of them low on the wall.
            const sb = Math.max(0, stain[k] - 0.62) * 3
            if (sb > 0 && kind !== 'panel') { extra.stain[k] = Math.min(1, sb) }
            v0 -= extra.stain[k] * 0.18
            h[k] = Math.max(0, Math.min(1, v0 + s))
        }
    }
    return { h, extra }
}

// Normal map from the height field (Sobel), packed as RGB.
function* normalFromSteps(h, S, strength) {
    const out = new Uint8ClampedArray(S * S * 4)
    // Wrapped neighbour rows and columns, computed once (same values as (k + S) % S).
    const xp = new Int32Array(S), xm = new Int32Array(S), yp = new Int32Array(S), ym = new Int32Array(S)
    for (let k = 0; k < S; k++) { xp[k] = (k + 1) % S; xm[k] = (k - 1 + S) % S; yp[k] = (k + 1) % S; ym[k] = (k - 1 + S) % S }
    for (let y = 0; y < S; y++) {
        if (y % ROWS === 0) yield { phase: 'textures', pass: 'normal', done: y, total: S }
        const r0 = ym[y] * S, r1 = y * S, r2 = yp[y] * S
        for (let x = 0; x < S; x++) {
            const xl = xm[x], xr = xp[x]
            const dx = (h[r0 + xr] + 2 * h[r1 + xr] + h[r2 + xr]) - (h[r0 + xl] + 2 * h[r1 + xl] + h[r2 + xl])
            const dy = (h[r2 + xl] + 2 * h[r2 + x] + h[r2 + xr]) - (h[r0 + xl] + 2 * h[r0 + x] + h[r0 + xr])
            let nx = -dx * strength, ny = -dy * strength, nz = 1
            const l = Math.hypot(nx, ny, nz)
            nx /= l; ny /= l; nz /= l
            const i = (y * S + x) * 4
            out[i] = (nx * 0.5 + 0.5) * 255
            out[i + 1] = (ny * 0.5 + 0.5) * 255
            out[i + 2] = (nz * 0.5 + 0.5) * 255
            out[i + 3] = 255
        }
    }
    return out
}

// Colour on top of the height field: two-tone hospital paint, rust-brown stains, green moss, dark roots.
// One pass over the pixels, plain numbers (no arrays per pixel); the mixes run in the same order as before.
function* colourSteps(kind, h, extra, S) {
    const cv = document.createElement('canvas')
    cv.width = cv.height = S
    const ctx = cv.getContext('2d')
    const img = ctx.createImageData(S, S)
    const d = img.data
    for (let y = 0; y < S; y++) {
        if (y % ROWS === 0) yield { phase: 'textures', pass: 'colour', done: y, total: S }
        const v = y / S
        for (let x = 0; x < S; x++) {
            const i = y * S + x
            const grey = Math.round(Math.max(0, Math.min(1, h[i] * (1 - extra.moss[i] * 0.15))) * 255)
            let tr = 1, tg = 1, tb = 1
            if (kind === 'plaster-tile') {
                if (v < 0.3) { tr = 1; tg = 1; tb = 0.94 } else if (v < 0.322) { tr = 0.42; tg = 0.5; tb = 0.47 } else { tr = 0.74; tg = 0.86; tb = 0.8 }
            }
            if (extra.stain[i] > 0) { const a = extra.stain[i] * 0.7; tr += (0.5 - tr) * a; tg += (0.36 - tg) * a; tb += (0.24 - tb) * a }
            if (extra.moss[i] > 0) { const a = 0.7 * extra.moss[i]; tr += (0.42 - tr) * a; tg += (0.62 - tg) * a; tb += (0.26 - tb) * a }
            if (extra.roots[i] > 0) { const a = 0.85; tr += (0.3 - tr) * a; tg += (0.2 - tg) * a; tb += (0.13 - tb) * a }
            d[i * 4] = grey * tr; d[i * 4 + 1] = grey * tg; d[i * 4 + 2] = grey * tb; d[i * 4 + 3] = 255
        }
    }
    ctx.putImageData(img, 0, 0)
    return cv
}

function toTexture(canvas, srgb) {
    const tex = new THREE.CanvasTexture(canvas)
    if (srgb) tex.colorSpace = THREE.SRGBColorSpace
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping
    tex.minFilter = THREE.LinearMipmapLinearFilter
    tex.anisotropy = 4
    tex.flipY = false   // height fields count rows from the floor up, like the UVs
    return tex
}

// Returns { map, normalMap } for one kind. Both are owned by the caller and must be disposed.
export function* makeSurfaceSteps(kind, S, seed = 1) {
    const rand = rng(seed * 7919 + kind.length * 31)
    const { h, extra } = yield* heightFieldSteps(kind, S, rand)
    const colour = yield* colourSteps(kind, h, extra, S)
    const nrm = yield* normalFromSteps(h, S, 4.0)
    const nc = document.createElement('canvas')
    nc.width = nc.height = S
    nc.getContext('2d').putImageData(new ImageData(nrm, S, S), 0, 0)
    return { map: toTexture(colour, true), normalMap: toTexture(nc, false) }
}

// Same result, all steps at once (for callers that do not need to yield).
export function makeSurface(kind, S, seed = 1) {
    const g = makeSurfaceSteps(kind, S, seed)
    for (;;) { const s = g.next(); if (s.done) return s.value }
}
