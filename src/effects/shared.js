// src/effects/shared.js — helpers used by every effect module

// Flash budget: heartbeat visual rate is capped below 2.2 beats/s, and one-shot
// flashes (net impact glow) refill at 0.7/s, so the total stays under 3 per second.
export const HEARTBEAT_MAX_HZ = 2.2
export const EVENT_FLASH_RATE = 0.7

export const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x)

// Frame-rate independent approach: same result at 30, 60 or 144 fps.
export const damp = (cur, target, rate, dt) => cur + (target - cur) * (1 - Math.exp(-rate * dt))

// Pixels per world unit at distance 1 — used for gl_PointSize.
export function projScale(renderer, camera) {
    const h = renderer.domElement.height || 1
    return h / (2 * Math.tan((camera.fov * Math.PI) / 360))
}

// Small tileable value-noise RGBA texture (4 octaves), built once per manager.
// Each channel is an independent noise field, so shaders can sample different ones.
export function makeNoiseTexture(THREE, size = 128) {
    const data = new Uint8Array(size * size * 4)
    let seed = 1337
    const rnd = () => {
        seed = (seed * 16807) % 2147483647
        return seed / 2147483647
    }
    const cellsList = [4, 8, 16, 32]
    const weights = [0.5, 0.25, 0.15, 0.1]
    const smooth = (t) => t * t * (3 - 2 * t)
    for (let ch = 0; ch < 4; ch++) {
        const out = new Float32Array(size * size)
        for (let o = 0; o < 4; o++) {
            const c = cellsList[o]
            const lat = new Float32Array(c * c)
            for (let i = 0; i < lat.length; i++) lat[i] = rnd()
            for (let y = 0; y < size; y++) {
                const fy = (y / size) * c
                const y0 = Math.floor(fy)
                const ty = smooth(fy - y0)
                const ya = (y0 % c) * c
                const yb = ((y0 + 1) % c) * c
                for (let x = 0; x < size; x++) {
                    const fx = (x / size) * c
                    const x0 = Math.floor(fx)
                    const tx = smooth(fx - x0)
                    const xa = x0 % c
                    const xb = (x0 + 1) % c
                    const a = lat[ya + xa], b = lat[ya + xb]
                    const d = lat[yb + xa], e = lat[yb + xb]
                    out[y * size + x] += ((a + (b - a) * tx) * (1 - ty) + (d + (e - d) * tx) * ty) * weights[o]
                }
            }
        }
        let mn = Infinity, mx = -Infinity
        for (let i = 0; i < out.length; i++) {
            if (out[i] < mn) mn = out[i]
            if (out[i] > mx) mx = out[i]
        }
        const span = mx - mn || 1
        for (let i = 0; i < out.length; i++) data[i * 4 + ch] = Math.round(((out[i] - mn) / span) * 255)
    }
    const tex = new THREE.DataTexture(data, size, size)
    tex.wrapS = THREE.RepeatWrapping
    tex.wrapT = THREE.RepeatWrapping
    tex.magFilter = THREE.LinearFilter
    tex.minFilter = THREE.LinearFilter
    tex.generateMipmaps = false
    tex.needsUpdate = true
    return tex
}

// Leaky bucket for one-shot flashes: capacity 1, refills at EVENT_FLASH_RATE per second.
export class EventBudget {
    constructor() { this.tokens = 1 }
    update(dt) { this.tokens = Math.min(1, this.tokens + dt * EVENT_FLASH_RATE) }
    take() {
        if (this.tokens < 1) return false
        this.tokens -= 1
        return true
    }
}

// Chain a patch onto a material that already has one (the level's baked-light patch).
// The cache key gets the tag too, so both variants compile separately.
export function chainPatch(mat, tag, patch) {
    if (!mat.userData.fxBase) {
        mat.userData.fxBase = { ob: mat.onBeforeCompile, key: mat.customProgramCacheKey, tags: [] }
    }
    const base = mat.userData.fxBase
    base.tags.push(tag)
    const prev = mat.onBeforeCompile   // chain onto the current handler, so earlier patches stay
    mat.onBeforeCompile = (sh, r) => {
        prev?.(sh, r)
        patch(sh)
    }
    mat.customProgramCacheKey = () => (base.key ? base.key.call(mat) : 'std') + '|' + base.tags.join('+')
    mat.needsUpdate = true
}

// Remove our patches and restore the level's own patch and key.
export function unchainPatch(mat, tag) {
    const base = mat.userData.fxBase
    if (!base) return
    base.tags = base.tags.filter((t) => t !== tag)
    if (base.tags.length) return
    mat.onBeforeCompile = base.ob ?? (() => {})
    mat.customProgramCacheKey = base.key ?? (() => 'default')
    delete mat.userData.fxBase
    mat.needsUpdate = true
}
