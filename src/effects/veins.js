// src/effects/veins.js — vessels that grow over the walls and floor.
// A tileable vein texture is drawn once on a canvas at load: branching random walk, thick at the root and
// tapering, with a blurred height channel (for the raised look) and a growth-order channel.
// The shader samples it triplanar in world space. Growth starts at the floor and at seed points
// (corners, door frames, the heart). Each heartbeat sends a soft glow through the vessels.
import * as THREE from 'three'
import { damp, chainPatch, unchainPatch } from './shared.js'

const SIZE = 512
const MAX_SEEDS = 24
const TAG = 'fx-veins'

function rng(seed) {
    let s = seed >>> 0
    return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296)
}

// Branching walk, drawn with wrap offsets so the texture tiles.
// Output RGBA: R = blurred height, G = crisp mask, B = growth order (0 root .. 1 tips), A = 255.
export function makeVeinTexture(seed = 7) {
    const mk = () => {
        const c = document.createElement('canvas')
        c.width = c.height = SIZE
        return c
    }
    const mask = mk(), depth = mk(), height = mk()
    const mc = mask.getContext('2d'), dc = depth.getContext('2d')
    mc.fillStyle = '#000'; mc.fillRect(0, 0, SIZE, SIZE)
    dc.fillStyle = '#000'; dc.fillRect(0, 0, SIZE, SIZE)
    const rand = rng(seed)
    const MAXD = 6
    const OFFS = [-SIZE, 0, SIZE]

    const seg = (x, y, ang, len, w, d) => {
        const x2 = x + Math.cos(ang) * len, y2 = y + Math.sin(ang) * len
        const v = Math.round(255 * (d / MAXD))
        for (const ox of OFFS) for (const oy of OFFS) {
            mc.strokeStyle = '#fff'; mc.lineWidth = w; mc.lineCap = 'round'
            mc.beginPath(); mc.moveTo(x + ox, y + oy); mc.lineTo(x2 + ox, y2 + oy); mc.stroke()
            dc.strokeStyle = `rgb(${v},${v},${v})`; dc.lineWidth = w; dc.lineCap = 'round'
            dc.beginPath(); dc.moveTo(x + ox, y + oy); dc.lineTo(x2 + ox, y2 + oy); dc.stroke()
        }
        return [x2, y2]
    }
    const grow = (x, y, ang, w, d) => {
        if (d > MAXD || w < 0.9) return
        const len = (34 + rand() * 40) * (1 - d / (MAXD + 3))
        // occasional gap: the vessel stops and restarts further on
        if (d > 0 && rand() < 0.06) return
        const [x2, y2] = seg(x, y, ang, len, w, d)
        const kids = d < 2 ? 2 : rand() < 0.8 ? 2 : 1
        for (let k = 0; k < kids; k++) {
            const turn = (0.3 + rand() * 0.5) * (k === 0 ? -1 : 1)
            grow(x2, y2, ang + turn + (rand() - 0.5) * 0.4, w * (0.66 + rand() * 0.12), d + 1)
        }
    }
    // Thick roots: 4-8 cm in the world, about 18 px here, tapering over six branch levels.
    for (let i = 0; i < 7; i++) grow(rand() * SIZE, rand() * SIZE, rand() * Math.PI * 2, 14 + rand() * 6, 0)

    const hc = height.getContext('2d')
    hc.filter = 'blur(3px)'
    hc.drawImage(mask, 0, 0)
    const a = mc.getImageData(0, 0, SIZE, SIZE).data
    const b = dc.getImageData(0, 0, SIZE, SIZE).data
    const h = hc.getImageData(0, 0, SIZE, SIZE).data
    const out = new Uint8Array(SIZE * SIZE * 4)
    for (let i = 0; i < SIZE * SIZE; i++) {
        out[i * 4] = h[i * 4]
        out[i * 4 + 1] = a[i * 4]
        out[i * 4 + 2] = b[i * 4]
        out[i * 4 + 3] = 255
    }
    const tex = new THREE.DataTexture(out, SIZE, SIZE, THREE.RGBAFormat)
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping
    tex.minFilter = THREE.LinearMipmapLinearFilter
    tex.magFilter = THREE.LinearFilter
    tex.generateMipmaps = true
    tex.needsUpdate = true
    return tex
}

const GLSL_COMMON = `
varying vec3 vVeinPos;
uniform sampler2D uVeinTex;
uniform float uVeinOn;
uniform float uReach;
uniform float uVeinGlow;   // smoothed glow, see update()
uniform float uSeedN;
uniform float uVeinNrm;
uniform vec4 uSeeds[${MAX_SEEDS}];   // xyz seed, w = fear at which it starts to grow
uniform float uFear;
float gVeinM = 0.0;
float gVeinSd = 99.0;
vec3 gFn = vec3(0.0, 1.0, 0.0);
`

const GLSL_COLOR = `
#include <color_fragment>
if (uVeinOn > 0.5) {
    vec3 fn = normalize(cross(dFdx(vVeinPos), dFdy(vVeinPos)));
    gFn = fn;
    vec3 aw = abs(fn);
    vec2 uv = aw.y > 0.5 ? vVeinPos.xz : (aw.x > aw.z ? vVeinPos.zy : vVeinPos.xy);
    vec4 vt = texture2D(uVeinTex, uv * 0.55);
    // growth: from the floor, and from every seed point; tips (thin) appear later than the thick roots
    float sd = 99.0;
    for (int i = 0; i < ${MAX_SEEDS}; i++) {
        if (float(i) < uSeedN && uSeeds[i].w <= uFear) sd = min(sd, distance(vVeinPos, uSeeds[i].xyz));
    }
    gVeinSd = sd;
    float reach = uReach * (0.55 + 0.45 * vt.b);
    float grow = 1.0 - smoothstep(reach - 0.35, reach, sd);
    gVeinM = vt.g * grow;
    diffuseColor.rgb *= mix(vec3(1.0), vec3(0.09, 0.006, 0.007), gVeinM * 0.9);  // dark, wet tissue
}
`

const GLSL_NORMAL = `
#include <normal_fragment_maps>
if (uVeinOn > 0.5 && uVeinNrm > 0.5 && gVeinM > 0.01) {
    vec3 aw = abs(gFn);
    vec2 uv = aw.y > 0.5 ? vVeinPos.xz : (aw.x > aw.z ? vVeinPos.zy : vVeinPos.xy);
    vec2 ds = vec2(1.0 / 512.0, 0.0);
    float hu = texture2D(uVeinTex, uv * 0.55 + ds.xy).r - texture2D(uVeinTex, uv * 0.55 - ds.xy).r;
    float hv = texture2D(uVeinTex, uv * 0.55 + ds.yx).r - texture2D(uVeinTex, uv * 0.55 - ds.yx).r;
    // map the uv gradient back to world axes for this face
    vec3 ax = aw.y > 0.5 ? vec3(1.0, 0.0, 0.0) : (aw.x > aw.z ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0));
    vec3 bx = aw.y > 0.5 ? vec3(0.0, 0.0, 1.0) : vec3(0.0, 1.0, 0.0);
    vec3 gw = (ax * hu + bx * hv) * 2.4;
    vec3 nWorld = normalize(gFn - gw);
    vec3 nView = normalize((viewMatrix * vec4(nWorld, 0.0)).xyz);
    float s = sign(dot((viewMatrix * vec4(gFn, 0.0)).xyz, normal));
    normal = normalize(mix(normal, nView * s, gVeinM));
}
`

const GLSL_EMISSIVE = `
#include <emissivemap_fragment>
// glow runs through the vessels on each beat, strongest where they are thick and near the seeds
totalEmissiveRadiance += vec3(0.2, 0.01, 0.01) * gVeinM * uVeinGlow * (0.35 + 0.65 * (1.0 - smoothstep(0.0, uReach, gVeinSd)));
// wet highlight: vessel crests that face the flashlight
totalEmissiveRadiance += vec3(0.035, 0.032, 0.032) * gVeinM * pow(max(normal.z, 0.0), 10.0);
`

export function createVeins(ctx, heartbeat) {
    const tex = makeVeinTexture(7)
    const uniforms = {
        uVeinTex: { value: tex },
        uVeinOn: { value: 1 },
        uReach: { value: 0 },
        uVeinGlow: { value: 0 },   // not the heartbeat spike: a slow, smooth glow (no fast on/off)
        uSeedN: { value: 0 },
        uVeinNrm: { value: 1 },
        uSeeds: { value: Array.from({ length: MAX_SEEDS }, () => new THREE.Vector4(1e3, 1e3, 1e3, 0)) },
        uFear: { value: 0 },
    }
    const patched = []
    let on = true
    let fear = 0, match = 0
    let seedList = []
    let quality = 'high'
    // phones: fewer seeds, no raised normal, same texture
    const applySeeds = () => {
        const cap = quality === 'low' ? 4 : MAX_SEEDS
        // phones: pick seeds spread over the room (every other one), not the first corners only
        const step = seedList.length > cap ? Math.ceil(seedList.length / cap) : 1
        const list = seedList.filter((_, i) => i % step === 0).slice(0, cap)
        for (let i = 0; i < MAX_SEEDS; i++) {
            const p = list[i]
            if (p) uniforms.uSeeds.value[i].set(p.x, p.y, p.z, p.t ?? 0)
            else uniforms.uSeeds.value[i].set(1e3, 1e3, 1e3, 0)
        }
        uniforms.uSeedN.value = list.length
        uniforms.uVeinNrm.value = quality === 'low' ? 0 : 1
    }

    function patch(mat) {
        // surfaces only: floor, walls, doors. Glass, water and props are not patched (see wip/effects-integration.md)
        if (!mat || !mat.isMaterial || mat.transparent) return
        if (!mat.isMeshLambertMaterial && !mat.isMeshStandardMaterial) return
        chainPatch(mat, TAG, (sh) => {
            Object.assign(sh.uniforms, uniforms)
            sh.vertexShader = sh.vertexShader
                .replace('#include <common>', '#include <common>\nvarying vec3 vVeinPos;')
                .replace('#include <project_vertex>', '#include <project_vertex>\nvVeinPos = (modelMatrix * vec4(transformed, 1.0)).xyz;')
            sh.fragmentShader = sh.fragmentShader
                .replace('#include <common>', '#include <common>\n' + GLSL_COMMON)
                .replace('#include <color_fragment>', GLSL_COLOR)
                .replace('#include <normal_fragment_maps>', GLSL_NORMAL)
                .replace('#include <emissivemap_fragment>', GLSL_EMISSIVE)
        })
        patched.push(mat)
    }

    return {
        patch,
        // seeds: world points where growth starts (room corners, door frames, the heart)
        setSeeds(list) {
            seedList = list.slice()
            applySeeds()
        },
        setEnabled(v) {
            on = v
            uniforms.uVeinOn.value = v ? 1 : 0
        },
        setQuality(q) {
            quality = q
            uniforms.uVeinOn.value = on ? 1 : 0
            applySeeds()
        },
        update(dt, state) {
            // the glow follows the heartbeat only through a slow low-pass (time constant about 0.6 s), so a fast
            // heart does not switch the veins on and off; under reduced motion the glow stays off
            const raw = state.reducedFlashing ? 0 : Math.min(1, Math.max(0, heartbeat.uniforms.uPulse.value))
            uniforms.uVeinGlow.value = damp(uniforms.uVeinGlow.value, raw, 1 / 0.6, dt)
            fear = state.fear ?? 0
            uniforms.uFear.value = fear
            match = state.matchProgress ?? 0
            // calm: a few vessels at the corners and door frames (0.7 m); full fear: about 7.7 m from each seed
            const target = 0.7 + Math.pow(fear, 1.2) * 7 + match * 0.6
            uniforms.uReach.value = damp(uniforms.uReach.value, target, 0.6, dt)
        },
        dispose() {
            for (const m of patched) unchainPatch(m, TAG)
            patched.length = 0
            tex.dispose()
        },
    }
}
