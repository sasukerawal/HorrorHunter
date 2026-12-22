// src/world/grime.js: dirt, runs and scratches for all furniture and doors, in the material itself.
// One small tiling texture is drawn once in code (no download) and read by position, so no part needs UVs and
// nothing is drawn twice. Dirt gathers near the floor, runs go down the sides, moss or dust lies on top.
import * as THREE from 'three'

const S = 128
let texture = null

// value noise that repeats after S texels
function noise(cells, seed) {
    const g = new Float32Array(cells * cells)
    let s = seed
    for (let i = 0; i < g.length; i++) { s = (s * 16807) % 2147483647; g[i] = s / 2147483647 }
    return (x, y) => {
        const fx = x / S * cells, fy = y / S * cells, x0 = Math.floor(fx), y0 = Math.floor(fy)
        let u = fx - x0, v = fy - y0
        u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v)
        const a = g[(y0 % cells) * cells + x0 % cells], b = g[(y0 % cells) * cells + (x0 + 1) % cells]
        const c = g[((y0 + 1) % cells) * cells + x0 % cells], d = g[((y0 + 1) % cells) * cells + (x0 + 1) % cells]
        return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v
    }
}

// red: blotches, green: scratches, blue: fine speckle
function grimeTexture() {
    if (texture) return texture
    const n = [noise(4, 11), noise(9, 23), noise(20, 37), noise(48, 53)]
    const scratch = new Float32Array(S * S)
    let s = 97
    const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647)
    for (let k = 0; k < 46; k++) {
        let x = rnd() * S, y = rnd() * S
        const a = rnd() * 6.28, len = 6 + rnd() * 30, w = 0.4 + rnd() * 0.6
        for (let i = 0; i < len; i++) { scratch[(Math.floor(y + S) % S) * S + Math.floor(x + S) % S] = w; x += Math.cos(a); y += Math.sin(a) }
    }
    const px = new Uint8Array(S * S * 4)
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
        const i = y * S + x
        const v = n[0](x, y) * 0.42 + n[1](x, y) * 0.3 + n[2](x, y) * 0.18 + n[3](x, y) * 0.1
        px[i * 4] = Math.min(255, Math.max(0, (v - 0.2) / 0.6 * 255)); px[i * 4 + 1] = scratch[i] * 255
        px[i * 4 + 2] = n[3](x, y) * 255; px[i * 4 + 3] = 255
    }
    texture = new THREE.DataTexture(px, S, S)
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping
    texture.magFilter = THREE.LinearFilter; texture.minFilter = THREE.LinearMipmapLinearFilter
    texture.generateMipmaps = true; texture.needsUpdate = true
    return texture
}

// the lobby calls this once: the texture is drawn ~20 ms at 6x, so START does not draw it
export function warmGrime() { grimeTexture() }

// dirt: colour of the dirt, run: colour of the runs, top: what lies on flat tops, amount 0..1
export const GRIME = {
    hospital: { dirt: [0.05, 0.038, 0.025], run: [0.16, 0.06, 0.02], top: [0.1, 0.09, 0.075], amount: 0.85 },
    lab: { dirt: [0.035, 0.042, 0.05], run: [0.09, 0.07, 0.05], top: [0.1, 0.11, 0.12], amount: 0.6 },
    overgrown: { dirt: [0.06, 0.06, 0.025], run: [0.1, 0.07, 0.025], top: [0.06, 0.12, 0.03], amount: 0.5 },
}

/** Adds the dirt to a Lambert material, after any change the material already makes to its shader. */
export function addGrime(material, look) {
    const before = material.onBeforeCompile, key = material.customProgramCacheKey?.() ?? ''
    material.onBeforeCompile = (sh, r) => {
        before?.call(material, sh, r)
        Object.assign(sh.uniforms, {
            uGrime: { value: grimeTexture() }, uDirt: { value: new THREE.Color(...look.dirt) }, uRun: { value: new THREE.Color(...look.run) },
            uTop: { value: new THREE.Color(...look.top) }, uAmount: { value: look.amount },
        })
        sh.vertexShader = sh.vertexShader
            .replace('#include <common>', '#include <common>\nvarying vec3 vGrimeP;\nvarying vec3 vGrimeN;')
            .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGrimeP = position;\nvGrimeN = normal;')
        sh.fragmentShader = sh.fragmentShader
            .replace('#include <common>', '#include <common>\nvarying vec3 vGrimeP;\nvarying vec3 vGrimeN;\nuniform sampler2D uGrime;\nuniform vec3 uDirt, uRun, uTop;\nuniform float uAmount;')
            .replace('#include <color_fragment>', `#include <color_fragment>
                {
                    vec3 gn = abs(vGrimeN);
                    float up = step(max(gn.x, gn.z), gn.y);
                    vec2 gp = mix(gn.x > gn.z ? vGrimeP.zy : vGrimeP.xy, vGrimeP.xz, up);
                    vec3 big = texture2D(uGrime, gp * 0.42 + 0.13).rgb;
                    vec3 fine = texture2D(uGrime, gp * 1.7).rgb;
                    float run = texture2D(uGrime, vec2(gp.x * 1.3, gp.y * 0.09)).r * (1.0 - up);
                    float low = (1.0 - up) * exp(-max(vGrimeP.y, 0.0) * 3.2);
                    float dirt = smoothstep(0.42, 0.95, big.r * 0.7 + fine.r * 0.3 + low * 0.45);
                    float runs = smoothstep(0.6, 0.85, run) * smoothstep(0.25, 0.7, big.r);
                    float dust = up * smoothstep(0.3, 0.75, big.r * 0.6 + fine.r * 0.4);
                    vec3 c = diffuseColor.rgb;
                    c *= 1.0 - uAmount * (0.12 + 0.22 * fine.r * big.r + 0.1 * fine.b);
                    c = mix(c, uRun, uAmount * runs * 0.6);
                    c = mix(c, uDirt, uAmount * dirt * 0.78);
                    c = mix(c, uTop, uAmount * dust * 0.6);
                    c += c * fine.g * uAmount * 0.7;
                    diffuseColor.rgb = c;
                }`)
    }
    material.customProgramCacheKey = () => key + '|grime'
    return material
}
