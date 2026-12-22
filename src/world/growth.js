// src/world/growth.js: roots and veins that take over the Overgrown wing during the match.
// They are drawn by the wall, ceiling and floor materials themselves, so there is no extra geometry, no draw call and
// no collider, and nothing can stand in front of a door, an exit, a monitor or a first aid box.
// One small texture, made once in code, holds a network of strands that climb from the skirting line and hang from the
// ceiling edge. Each texel stores WHEN the strand gets there: the front moves along the strands and they grow thicker
// behind it. Rooms start one after the other, counted in doors from the heart, from the door they are entered by.
import * as THREE from 'three'
import { WALL_H } from './layout.js'

export const GROWTH_SPAN = 180          // match seconds from nothing to full growth
export const GROWTH_FEAR_SPEED = 1 / 3  // fear may speed the growth up by at most a third
export const GROWTH_TILE = 8            // metres of wall before the network repeats
const FILL = 0.42                       // share of the whole spread one place needs from first tip to full thickness
const SPREAD = 0.44                     // share between the first and the last place to start: all is full by about 2:40
const W = 512, H = 256                  // texels: 1.6 cm each way
const MAX_ROOMS = 24

function mulberry32(seed) {
    let s = seed >>> 0 || 1
    return () => {
        s = (s + 0x6d2b79f5) >>> 0
        let t = s
        t = Math.imul(t ^ (t >>> 15), t | 1)
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
}

// Distance in doors from the origin room. Each room remembers the door it is entered by, so growth comes in from that side.
export function growthPlan(L, origin) {
    const adj = new Map(L.rooms.map(r => [r.id, []]))
    for (const d of [...L.doors, ...L.vents]) { adj.get(d.a).push({ to: d.b, d }); adj.get(d.b).push({ to: d.a, d }) }
    const depth = new Map([[origin, 0]])
    const entry = new Map()
    const queue = [origin]
    for (let i = 0; i < queue.length; i++) {
        const cur = queue[i]
        for (const { to, d } of adj.get(cur) || []) {
            if (depth.has(to)) continue
            depth.set(to, depth.get(cur) + 1)
            entry.set(to, { x: d.x, z: d.z })
            queue.push(to)
        }
    }
    const maxD = Math.max(...depth.values())
    return { depth, entry, maxD }
}

// When growth reaches a point, 0..1 of the whole spread. The shader does the same sum per pixel.
export function growthStart(room, plan, x, z) {
    const d = plan.depth.get(room.id) ?? plan.maxD + 1
    const e = plan.entry.get(room.id) || { x: room.x, z: room.z }
    const f = Math.min(1, Math.hypot(x - e.x, z - e.z) / Math.max(room.w, room.d))
    return 0.02 + SPREAD * (d + f) / (plan.maxD + 1)
}

/** The strand network: birth[i] is 0..1 (the moment this texel is covered, 1 = never), kind[i] is 1 for a dark red vein. */
export function* growthNetworkSteps(seed = 7) {
    const rnd = mulberry32(seed)
    const birth = new Float32Array(W * H).fill(1), kind = new Uint8Array(W * H)
    const stamp = (x, y, r, t, k) => {
        const R = Math.ceil(r)
        for (let j = -R; j <= R; j++) {
            const yy = Math.round(y) + j
            if (yy < 0 || yy >= H) continue
            for (let i = -R; i <= R; i++) {
                const d = Math.hypot(i, j) / r
                if (d >= 1) continue
                const q = yy * W + ((Math.round(x) + i) % W + W) % W
                const b = t + 0.34 * d * d
                if (b < birth[q]) { birth[q] = b; kind[q] = k }
            }
        }
    }
    // a strand walks on, bends, gets thinner and sends out branches
    function* strand(x, y, dir, r, len, t, k, level) {
        const n = Math.round(len), bendTo = dir
        let turn = 0
        for (let i = 0; i < n; i++) {
            const f = i / n
            turn = turn * 0.94 + (rnd() - 0.5) * 0.075
            dir += turn * 0.5 + (bendTo - dir) * 0.012
            x += Math.cos(dir); y += Math.sin(dir)
            if (y < -4 || y > H + 4) return
            if (i % 32 === 31) yield             // a few dozen stamps at a time, so no build step runs long
            const now = t + f * 0.3 * (len / 230)
            stamp(x, y, Math.max(0.9, r * (1 - f * 0.88) * (0.88 + 0.12 * Math.sin(i * 0.21 + r))), now, k)
            if (level < 3 && i > 8 && rnd() < (level === 0 ? 0.05 : 0.04)) {
                const side = rnd() < 0.5 ? -1 : 1
                yield* strand(x, y, dir + side * (0.45 + rnd() * 0.6), Math.max(1, r * (1 - f * 0.8) * (0.4 + rnd() * 0.25)), len * (0.28 + rnd() * 0.3), now + 0.02, k, level + 1)
            }
        }
    }
    const roots = 11
    for (let i = 0; i < roots; i++) {               // up from the skirting line
        const x = (i + 0.2 + rnd() * 0.6) / roots * W, k = i % 4 === 2 ? 1 : 0
        yield* strand(x, -2, Math.PI / 2 + (rnd() - 0.5) * 0.9, k ? 3 : 4.5 + rnd() * 3.5, 120 + rnd() * 130, rnd() * 0.12, k, 0)
        yield
    }
    for (let i = 0; i < 8; i++) {                   // down from the ceiling edge
        const x = (i + rnd()) / 8 * W, k = i % 3 === 1 ? 1 : 0
        yield* strand(x, H + 2, -Math.PI / 2 + (rnd() - 0.5) * 1.1, k ? 2.6 : 3.4 + rnd() * 2.6, 70 + rnd() * 90, 0.1 + rnd() * 0.18, k, 0)
        yield
    }
    for (const y of [3, H - 3]) {                   // along both edges, so that everything hangs together
        for (let i = 0; i < 4; i++) yield* strand(i / 4 * W + rnd() * 30, y, (rnd() - 0.5) * 0.06, 4 + rnd() * 2, 170, rnd() * 0.08, 0, 2)
        yield
    }
    return { birth, kind, W, H }
}

let texture = null
/** Red: birth, green and blue: the slope across the strand (for its round shape), alpha: vein or root. */
function* growthTextureSteps() {
    if (texture) return texture
    const { birth, kind } = yield* growthNetworkSteps()
    const px = new Uint8Array(W * H * 4)
    const at = (x, y) => Math.min(birth[Math.min(H - 1, Math.max(0, y)) * W + ((x % W) + W) % W], 1)
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const i = y * W + x
            const gx = at(x + 1, y) - at(x - 1, y), gy = at(x, y + 1) - at(x, y - 1)
            px[i * 4] = Math.min(1, birth[i]) * 255
            px[i * 4 + 1] = 127.5 + 127.5 * Math.max(-1, Math.min(1, gx * 3)); px[i * 4 + 2] = 127.5 + 127.5 * Math.max(-1, Math.min(1, gy * 3))
            px[i * 4 + 3] = kind[i] ? 255 : 0
        }
        if (y % 64 === 63) yield
    }
    texture = new THREE.DataTexture(px, W, H)
    texture.wrapS = THREE.RepeatWrapping; texture.wrapT = THREE.ClampToEdgeWrapping
    texture.magFilter = THREE.LinearFilter; texture.minFilter = THREE.LinearMipmapLinearFilter
    texture.generateMipmaps = true; texture.anisotropy = 4; texture.needsUpdate = true
    return texture
}

/** Prepares the shared uniforms. Yields, so the map build can give the page a turn. */
export function* growthSetupSteps(L, origin, quality = 'high') {
    const plan = growthPlan(L, origin)
    const map = yield* growthTextureSteps()
    if (quality === 'low') map.anisotropy = 1
    const rect = [], from = []
    for (let i = 0; i < MAX_ROOMS; i++) {
        const r = L.rooms[i]
        const e = r && (plan.entry.get(r.id) || { x: r.x, z: r.z })
        rect.push(r ? new THREE.Vector4(r.x0, r.x1, r.z0, r.z1) : new THREE.Vector4())
        from.push(r ? new THREE.Vector4(e.x, e.z, (plan.depth.get(r.id) ?? plan.maxD + 1) / (plan.maxD + 1), Math.max(r.w, r.d)) : new THREE.Vector4())
    }
    return { plan, U: { uGrowth: { value: 0 }, uGrowBeat: { value: 0 }, uNet: { value: map }, uRect: { value: rect }, uFrom: { value: from }, uSteps: { value: plan.maxD + 1 } } }
}

/** Tells every triangle which room it faces (attribute aRid, 255 = none). */
export function tagRooms(geometry, L) {
    const p = geometry.attributes.position, n = geometry.attributes.normal, ix = geometry.index
    const rid = new Uint8Array(p.count).fill(255)
    const count = ix ? ix.count : p.count
    for (let i = 0; i < count; i += 3) {
        const v = [0, 1, 2].map(k => (ix ? ix.getX(i + k) : i + k))
        const x = (p.getX(v[0]) + p.getX(v[1]) + p.getX(v[2])) / 3 + n.getX(v[0]) * 0.2
        const z = (p.getZ(v[0]) + p.getZ(v[1]) + p.getZ(v[2])) / 3 + n.getZ(v[0]) * 0.2
        const k = L.rooms.findIndex(r => x > r.x0 && x < r.x1 && z > r.z0 && z < r.z1)
        if (k >= 0 && k < MAX_ROOMS) for (const q of v) rid[q] = k
    }
    geometry.setAttribute('aRid', new THREE.BufferAttribute(rid, 1))
}

/** Draws the growth in a wall, ceiling or floor material that already takes the baked lamp light.
 *  Low quality leaves out the relief: at worst (walls fill the view, 3:00) about 11% more GPU time instead of 28%. */
export function growthPatch(m, U, quality = 'high') {
    const relief = quality !== 'low'
    const before = m.onBeforeCompile, key = m.customProgramCacheKey()
    m.onBeforeCompile = (sh, r) => {
        before.call(m, sh, r)
        Object.assign(sh.uniforms, U)
        sh.vertexShader = sh.vertexShader
            .replace('#include <common>', `#include <common>
                attribute float aRid;
                uniform vec4 uRect[${MAX_ROOMS}], uFrom[${MAX_ROOMS}];
                varying vec3 vGp, vGn; varying vec4 vGr, vGf; varying float vGo;`)
            .replace('#include <begin_vertex>', `#include <begin_vertex>
                vGp = position; vGn = normal; vGo = aRid < 200.0 ? 1.0 : 0.0;
                int gi = aRid < 200.0 ? int(aRid + 0.5) : 0;
                vGr = uRect[gi]; vGf = uFrom[gi];`)
        sh.fragmentShader = sh.fragmentShader
            .replace('#include <common>', `#include <common>
                uniform float uGrowth, uGrowBeat, uSteps; uniform sampler2D uNet;
                varying vec3 vGp, vGn; varying vec4 vGr, vGf; varying float vGo;
                vec3 gSlope = vec3(0.0);`)
            .replace('#include <color_fragment>', `#include <color_fragment>
                if (vGo > 0.5) {
                    // u runs along the nearest wall, v up it. On ceiling and floor v runs from the wall into the room,
                    // so the strands carry on round the edge.
                    vec3 gn = abs(vGn);
                    vec2 lo = vGp.xz - vGr.xz, hi = vGr.yw - vGp.xz;
                    float ex = min(lo.x, hi.x), ez = min(lo.y, hi.y), late = 0.0;
                    vec2 uv; vec3 du, dv;
                    if (gn.y < 0.5) {
                        bool alongZ = gn.x > gn.z;
                        uv = vec2(alongZ ? vGp.z : vGp.x + 3.1, vGp.y / ${WALL_H.toFixed(1)});
                        uv.x += floor((alongZ ? vGp.x : vGp.z) * 0.5 + 0.5) * 1.7;
                        du = alongZ ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0); dv = vec3(0.0, 1.0, 0.0);
                    } else {
                        bool nearX = ex < ez;
                        float e = min(ex, ez), wall = nearX ? (lo.x < hi.x ? vGr.x : vGr.y) : (lo.y < hi.y ? vGr.z : vGr.w);
                        uv = vec2(nearX ? vGp.z : vGp.x + 3.1, e / ${WALL_H.toFixed(1)});
                        uv.x += floor(wall * 0.5 + 0.5) * 1.7;
                        du = nearX ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
                        dv = nearX ? vec3(lo.x < hi.x ? 1.0 : -1.0, 0.0, 0.0) : vec3(0.0, 0.0, lo.y < hi.y ? 1.0 : -1.0);
                        late = vGn.y > 0.0 ? 2.0 * smoothstep(0.5, 1.6, e) : 2.0 * smoothstep(1.3, 3.8, e);   // the middle of the floor stays free
                        late += 0.5 * (1.0 - smoothstep(0.0, 0.35, abs(ex - ez)));                       // thins out where two walls meet
                    }
                    vec4 net = texture2D(uNet, vec2(uv.x / ${GROWTH_TILE.toFixed(1)}, uv.y));
                    float start = 0.02 + ${SPREAD.toFixed(3)} * (vGf.z + min(1.0, distance(vGp.xz, vGf.xy) / vGf.w) / uSteps);
                    float g = clamp((uGrowth - start) / ${FILL.toFixed(3)}, 0.0, 1.0) - late;
                    float in_ = g - net.r, soft = max(fwidth(net.r), 0.012);
                    float on = smoothstep(0.0, soft, in_) * step(0.001, g);
                    float shade = smoothstep(-0.16, 0.0, in_) * step(0.001, g);
                    vec3 root = mix(vec3(0.115, 0.066, 0.036), vec3(0.24, 0.022, 0.026) * (1.0 + uGrowBeat * 0.35), net.a);
                    float ridge = smoothstep(0.0, 0.34, in_);
                    diffuseColor.rgb *= 1.0 - 0.45 * shade;                       // dark, damp edge on the surface
                    diffuseColor.rgb = mix(diffuseColor.rgb, root * (0.55 + 1.15 * ridge), on);
                    ${relief ? 'gSlope = (du * (net.g * 2.0 - 1.0) + dv * (net.b * 2.0 - 1.0)) * on;' : ''}
                }`)
            .replace('#include <normal_fragment_maps>', !relief ? '#include <normal_fragment_maps>' : `#include <normal_fragment_maps>
                normal = normalize(normal + (viewMatrix * vec4(gSlope, 0.0)).xyz * 1.6);`)
    }
    m.customProgramCacheKey = () => key + '|growth' + (relief ? '' : '-low')
    return m
}

// Returns setGrowth(elapsed, fear, bpm, reduced). elapsed is the shared match clock in seconds.
// The spread moves forward with the clock. Fear adds up to a third more speed. It never runs backwards, and a jump
// (a rejoin, or the clock being set) lands on the clock's value without a visible step.
export function growthDriver(U) {
    let last = -1, p = 0
    return (elapsed, fear = 0, bpm = 75, reduced = false) => {
        const t = Math.max(0, elapsed)
        if (last < 0 || t < last || t - last > 2) {
            p = Math.max(p, Math.min(1, t / GROWTH_SPAN))
        } else {
            p = Math.min(1, p + ((t - last) / GROWTH_SPAN) * (1 + GROWTH_FEAR_SPEED * Math.min(1, Math.max(0, fear))))
        }
        last = t
        U.uGrowth.value = p
        const beat = 0.5 + 0.5 * Math.sin(t * Math.PI * 2 * bpm / 60)
        U.uGrowBeat.value = reduced ? 0 : beat * (0.2 + 0.8 * p)
        return p
    }
}
