// tests/showpieces.test.cjs — landmark props keep clear of every door and vent, and stay out of the exit zones.
// Each landmark function is run against a recording context; every primitive is kept as a footprint box with its height range.
// Run: node --test tests/showpieces.test.cjs
const { test } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { LANDMARKS } = require('../src/world/themes.js')
const { PROPS } = require('../src/world/props.js')
const { zonesOf, inZone } = require('../shared/exit-door.js')

// The rule, as the coordinator set it:
//  - only parts between the floor and head height (2.2 m) count; anything higher is ignored
//  - solid parts (boxes, cylinders, blobs, organs, lumps, glass, lamps) must stay 2.6 m from every opening
//  - roots (tubes and splines) may stand against walls and around a door frame, but not in the passage: 1.0 m from an opening
//  - flat floor decals (shade, tiles, pools, puddles) are not objects and are not checked
const MIN_OPENING = 2.6
const PASSAGE = 1.0
const HEAD = 2.2
const NAMES = ['hospital', 'lab', 'overgrown']
const load = (name) => require(path.join(__dirname, '..', 'shared', 'maps', name + '.json'))
const ROOTS = ['tube', 'spline']
const DECALS = ['shade', 'patch', 'water', 'quad']

// Footprint and height range of every primitive a landmark draws. Point-like props (dress) get a 2 m box around their anchor from the floor up.
function record(room, fn, openings = []) {
    const prims = []
    const box = (x0, x1, z0, z1, what, y0 = 0, y1 = 2) => prims.push({ what, x0, x1, z0, z1, y0, y1 })
    const pt = (x, z, what) => box(x - 1, x + 1, z - 1, z + 1, what)
    const ring = (ps, r, what) => box(
        Math.min(...ps.map(p => p[0])) - r, Math.max(...ps.map(p => p[0])) + r,
        Math.min(...ps.map(p => p[2])) - r, Math.max(...ps.map(p => p[2])) + r,
        what, Math.min(...ps.map(p => p[1])) - r, Math.max(...ps.map(p => p[1])) + r)
    const around = (ct, rad, what) => box(ct[0] - rad, ct[0] + rad, ct[2] - rad, ct[2] + rad, what, ct[1] - rad, ct[1] + rad)
    const c = {
        x0: room.x - room.w / 2, x1: room.x + room.w / 2, z0: room.z - room.d / 2, z1: room.z + room.d / 2,
        cx: room.x, cz: room.z, w: room.w, d: room.d, detail: 1, pal: new Proxy({}, { get: () => [0.5, 0.5, 0.5] }),
        glass: (ct, sz) => box(ct[0] - sz[0] / 2, ct[0] + sz[0] / 2, ct[2] - sz[2] / 2, ct[2] + sz[2] / 2, 'glass', ct[1] - sz[1] / 2, ct[1] + sz[1] / 2),
        glassCyl: (ct, rad) => around(ct, rad, 'glass'),
        organ: (ct, rad) => around(ct, rad, 'organ'),
        heart: (ct, rad) => around(ct, rad, 'heart'),
        blob: (ct, rad) => around(ct, rad, 'blob'),
        cyl: (ct, rad, h) => box(ct[0] - rad, ct[0] + rad, ct[2] - rad, ct[2] + rad, 'cyl', ct[1] - h / 2, ct[1] + h / 2),
        box: (ct, sz) => box(ct[0] - sz[0] / 2, ct[0] + sz[0] / 2, ct[2] - sz[2] / 2, ct[2] + sz[2] / 2, 'box', ct[1] - sz[1] / 2, ct[1] + sz[1] / 2),
        lamp: (ct, sz) => box(ct[0] - sz[0] / 2, ct[0] + sz[0] / 2, ct[2] - sz[2] / 2, ct[2] + sz[2] / 2, 'lamp', ct[1] - sz[1] / 2, ct[1] + sz[1] / 2),
        tube: (a, b, rad) => ring([a, b], rad, 'tube'),
        spline: (pts, r0, r1) => ring(pts, Math.max(r0, r1), 'spline'),
        cloth: (top, along, w, h) => { const s = Math.max(w, h); box(top[0] - s, top[0] + s, top[2] - s, top[2] + s, 'cloth', top[1] - s, top[1] + s) },
        solid: (ct, sz) => box(ct[0] - sz[0] / 2, ct[0] + sz[0] / 2, ct[2] - sz[2] / 2, ct[2] + sz[2] / 2, 'solid', ct[1] - sz[1] / 2, ct[1] + sz[1] / 2),
        model: (d, x, z, X, Z, h) => box(x - h[0], x + h[0], z - h[1], z + h[1], 'model'),
        shade: (ce, w, d) => box(ce[0] - w / 2, ce[0] + w / 2, ce[2] - d / 2, ce[2] + d / 2, 'shade'),
        patch: (x0, x1, z0, z1) => box(x0, x1, z0, z1, 'patch'),
        water: (x0, x1, z0, z1) => box(x0, x1, z0, z1, 'water'),
        // lump quads (o.lump) are solid organ surface, not floor decals
        quad: (cs, n, rgb, o = {}) => ring(cs, 0, o.lump ? 'lump' : 'quad'),
        // the real prop code draws its own footprint through the same calls
        dress: (name, ...args) => PROPS[name](c, ...args),
        toward: (x, z) => {
            let best = null
            for (const o of openings) { const d = Math.hypot(o.x - x, o.z - z); if (!best || d < best.d) best = { o, d } }
            if (!best) return 'z+'
            const dx = best.o.x - x, dz = best.o.z - z
            return Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? 'x+' : 'x-') : (dz > 0 ? 'z+' : 'z-')
        },
    }
    fn(c, c.pal)
    return prims
}

// Distance from a point to the nearest edge of a footprint box (0 inside)
const distTo = (px, pz, b) => Math.hypot(Math.max(b.x0 - px, 0, px - b.x1), Math.max(b.z0 - pz, 0, pz - b.z1))

// The rooms whose showpieces this round changed: these must pass strictly.
const SHOWPIECE_ROOMS = {
    lab: ['heart-chamber', 'specimen-store', 'observation', 'decontamination', 'holding-cells', 'service-lift', 'west-ring', 'east-ring'],
    overgrown: ['vein-passage', 'records', 'quarantine-gate'],
    hospital: [],
}

// Checks every landmark room of a map (or only the listed ones) against the openings and the exit zones.
function violations(name, only, what) {
    const map = load(name)
    const openings = [...map.doors, ...map.vents].map(o => ({ x: o.x, z: o.z }))
    const zones = zonesOf(map)
    const bad = []
    for (const room of map.rooms) {
        const fn = (LANDMARKS[map.id] || {})[room.id]
        if (!fn || (only && !only.includes(room.id))) continue
        for (const p of record(room, fn, openings)) {
            if (what === 'opening') {
                if (DECALS.includes(p.what) || p.y0 >= HEAD) continue
                const need = ROOTS.includes(p.what) ? PASSAGE : MIN_OPENING
                for (const o of openings) {
                    const d = distTo(o.x, o.z, p)
                    if (d < need) bad.push(`${room.id}: ${p.what} ${d.toFixed(2)} m from opening (${o.x}, ${o.z}), needs ${need}`)
                }
            } else if (['glass', 'lamp', 'water'].includes(p.what) && zones.some(z => z.room === room.id && inZone(z, p.x0, p.x1, p.z0, p.z1, 0))) {
                // drawn without the zone check; the other helpers drop anything in the zone themselves
                bad.push(`${room.id}: ${p.what} in the exit zone`)
            }
        }
    }
    return bad
}

for (const name of NAMES) {
    const only = SHOWPIECE_ROOMS[name]
    test(`${name}: showpieces keep the opening rule (solids 2.6 m, roots out of the 1 m passage)`, () => {
        const bad = violations(name, only, 'opening')
        assert.deepEqual(bad, [], bad.length + ' showpiece primitive(s) break the opening rule')
    })
    test(`${name}: showpieces stay out of the exit zones`, () => {
        const bad = violations(name, only, 'zone')
        assert.deepEqual(bad, [], bad.join('\n'))
    })
    test(`${name}: every landmark room keeps the opening rule`, () => {
        const bad = violations(name, null, 'opening')
        assert.deepEqual(bad, [], bad.length + ' landmark primitive(s) break the opening rule')
    })
}
