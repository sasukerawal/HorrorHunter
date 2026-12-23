// src/world/themes.js — palette, per-room light, surface kinds, and dressing.
// Colours are 0..1 vertex-colour values. Surfaces are height-field textures (see textures.js).
// Rooms without an entry in LANDMARKS get generic dressing from DRESS (props.js dressRoom).

const H = (hex) => [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255]

export const THEMES = {
    hospital: {
        laundry: (c, p) => {
            for (let i = 0; i < 3; i++) {
                const x = c.x0 + 1.2 + i * 1.5
                c.box([x, 0.5, c.z0 + 0.6], [1.0, 1.0, 0.9], p.metal)              // washers
                c.cyl([x, 0.55, c.z0 + 1.07], 0.3, 0.06, [0.1, 0.12, 0.14])        // round door
            }
            for (let i = 0; i < 2; i++) c.dress('barrel', c.x1 - 0.9 - i * 0.9, c.z1 - 0.9)  // linen bins
            c.dress('table', c.cx + 1.0, c.cz + 1.2, 'x', 2.0, 0.9, 0.9)
            c.box([c.cx + 1.0, 1.0, c.cz + 1.2], [1.2, 0.2, 0.7], p.cloth)       // folded cloth
            c.dress('rack', c.x1 - 0.6, c.cz - 1.2, 'z', 3)
            c.dress('crate', c.x0 + 1.0, c.cz + 1.5, 0.7)
            c.tube([c.x0 + 0.2, 2.6, c.cz - 1.6], [c.x1 - 0.2, 2.6, c.cz - 1.6], 0.02, p.metal)   // line
            for (let i = 0; i < 4; i++) c.box([c.x0 + 1.5 + i * 1.5, 2.45, c.cz - 1.6], [0.7, 0.5, 0.02], p.cloth)  // hung sheets
        },
        chapel: (c, p) => {
            for (let i = 0; i < 3; i++) {
                c.dress('chairs', c.cx - 1.4, c.cz - 0.6 + i * 1.3, 'x', 3)
            }
            c.box([c.cx, 0.6, c.z0 + 1.3], [1.6, 1.2, 0.8], p.prop)               // altar
            c.box([c.cx, 1.22, c.z0 + 1.3], [1.7, 0.06, 0.9], p.trim)
            c.box([c.cx, 1.7, c.z0 + 0.25], [0.08, 0.9, 0.08], p.metal)           // cross
            c.box([c.cx, 1.9, c.z0 + 0.25], [0.5, 0.08, 0.08], p.metal)
            for (const dx of [-0.5, 0.5]) { c.cyl([c.cx + dx, 1.4, c.z0 + 1.0], 0.04, 0.4, p.trim); c.lamp([c.cx + dx, 1.67, c.z0 + 1.0], [0.06, 0.1, 0.06], [1, 0.8, 0.5]) }
            c.dress('plant', c.x1 - 0.9, c.z1 - 0.9)
            c.dress('plant', c.x0 + 0.9, c.z1 - 0.9)
            c.dress('chairs', c.x1 - 1.2, c.cz + 1.5, 'z', 2)
        },
        tex: { floor: 'tile', wall: 'plaster-tile' },
        pal: { wall: H(0x8a9a93), floor: H(0x6f7a74), ceil: H(0x4a5350), trim: H(0xb9c4bd), prop: H(0xa9b4ad), metal: H(0x6b7470), accent: H(0xa3261d), cloth: H(0x3d7f7b), door: H(0x4f6a72) },
        glassRooms: [],
        rooms: {
            'ambulance-bay': { lamp: H(0xe8f3ff), level: 0.5, tint: [0.9, 1, 1] },
            triage: { lamp: H(0xf2f7ff), level: 0.6, tint: [1, 1, 1] },
            'operating-theatre': { lamp: H(0xffffff), level: 1.0, tint: [1, 1, 1], light: { color: 0xdfeaff, intensity: 3.2, distance: 14 } },
            'x-ray': { lamp: H(0xcfe0ff), level: 0.7, tint: [0.95, 1, 1] },
            'west-corridor': { lamp: H(0xe7eef0), level: 0.4, tint: [1, 1, 1] },
            'east-corridor': { lamp: H(0xe7eef0), level: 0.3, tint: [1, 1, 1] },
            reception: { lamp: H(0xf0f5e2), level: 0.6, tint: [1, 1, 0.95] },
            'waiting-room': { lamp: H(0xf2e9c4), level: 0.5, tint: [1, 0.97, 0.9] },
            'icu-ward': { lamp: H(0xc6ffe0), level: 0.55, tint: [0.92, 1, 0.95] },
            pharmacy: { lamp: H(0xe2f7ff), level: 0.6, tint: [0.95, 1, 1] },
            chapel: { lamp: H(0xffd9a0), level: 0.35, tint: [1, 0.9, 0.8] },
            laundry: { lamp: H(0xdfe8ff), level: 0.4, tint: [0.9, 0.95, 1] },
            morgue: { lamp: H(0x9fb8ff), level: 0.3, tint: [0.8, 0.85, 1], light: { color: 0xff5a4a, intensity: 2.2, distance: 12 } },
            'boiler-room': { lamp: H(0xffb070), level: 0.35, tint: [1, 0.85, 0.7] },
        },
        heroLights: ['operating-theatre', 'morgue'],
    },
    lab: {
        tex: { floor: 'lab-floor', wall: 'panel' },
        pal: { wall: H(0xc9d8df), floor: H(0x8fa0aa), ceil: H(0xdfe8ec), trim: H(0x6c7c86), prop: H(0xb4c2c9), metal: H(0x58646c), accent: H(0x33d6ff), cloth: H(0x2c5e6a), door: H(0xd7e2e8), heart: [0.72, 0.55, 0.5] },
        lampPower: 0.6,   // pale walls need less light
        glassRooms: ['heart-chamber'],
        rooms: {
            'specimen-store': { lamp: H(0xe9fbff), level: 0.6, tint: [1, 1, 1] },
            observation: { lamp: H(0xf3fdff), level: 0.8, tint: [1, 1, 1] },
            'north-ring': { lamp: H(0xf1fbff), level: 0.6, tint: [1, 1, 1] },
            'cardiac-lab': { lamp: H(0xdff8ff), level: 0.75, tint: [1, 1, 1] },
            'west-ring': { lamp: H(0xf1fbff), level: 0.55, tint: [1, 1, 1] },
            'heart-chamber': { lamp: H(0x7ff0ff), level: 0.18, tint: [0.45, 0.5, 0.5], light: { color: 0x33d6ff, intensity: 0.8, distance: 12 } },
            'east-ring': { lamp: H(0xf1fbff), level: 0.55, tint: [1, 1, 1] },
            'cryo-room': { lamp: H(0xbfeaff), level: 0.4, tint: [0.9, 0.97, 1] },
            'service-lift': { lamp: H(0xfff3d6), level: 0.5, tint: [1, 1, 0.95] },
            'server-room': { lamp: H(0xbde0ff), level: 0.35, tint: [0.9, 0.95, 1] },
            'south-ring': { lamp: H(0xf1fbff), level: 0.55, tint: [1, 1, 1] },
            'holding-cells': { lamp: H(0xf4f7ff), level: 0.4, tint: [1, 1, 1] },
            decontamination: { lamp: H(0xe4fff4), level: 0.6, tint: [1, 1, 1], light: { color: 0xbfffe0, intensity: 2.0, distance: 10 } },
        },
        heroLights: ['heart-chamber', 'decontamination'],
    },
    overgrown: {
        records: (c, p) => {
            for (let i = 0; i < 3; i++) c.dress('rack', c.x0 + 0.8, c.z0 + 1.5 + i * 2.2, 'z', 4)
            for (let i = 0; i < 2; i++) c.dress('drawers', c.x1 - 0.8, c.z0 + 2 + i * 2.6, 'z', 4, i)
            c.dress('table', c.cx + 1.5, c.cz, 'z', 1.8, 0.9, 0.9)
            c.dress('chairs', c.cx + 1.5, c.cz + 1.6, 'x', 2)
            c.dress('crate', c.cx - 1.5, c.z1 - 0.9, 0.6)
            c.dress('crate', c.cx - 0.8, c.z1 - 0.9, 0.6)
            c.dress('debris', c.cx - 2.5, c.cz + 1.6, 3)
        },
        tex: { floor: 'moss', wall: 'roots' },
        lampPower: 1.6,   // dark moss needs more
        pal: { wall: H(0x8a6a4c), floor: H(0x5f7a3e), ceil: H(0x3a3a2a), trim: H(0x7a5a3c), prop: H(0x6a5238), metal: H(0x4a4439), accent: H(0x9c2434), cloth: H(0x2c6b52), door: H(0x5a3a24), heart: [0.3, 0.05, 0.07] },
        glassRooms: [],
        rooms: {
            'quarantine-gate': { lamp: H(0xffe7b0), level: 0.5, tint: [1, 0.95, 0.85] },
            greenhouse: { lamp: H(0xd8ffd0), level: 0.6, tint: [0.9, 1, 0.85] },
            dormitory: { lamp: H(0xffe9c4), level: 0.4, tint: [1, 0.92, 0.8] },
            'flooded-baths': { lamp: H(0xa8fff0), level: 0.5, tint: [0.85, 1, 0.95] },
            'root-tunnel': { lamp: H(0xffcf9a), level: 0.3, tint: [1, 0.85, 0.7] },
            'the-heart': { lamp: H(0xff5a6a), level: 0.5, tint: [1, 0.8, 0.8], light: { color: 0xff3d4f, intensity: 2.6, distance: 13 } },
            'vein-passage': { lamp: H(0xff9c8c), level: 0.35, tint: [1, 0.9, 0.85] },
            kitchen: { lamp: H(0xffe2a0), level: 0.5, tint: [1, 0.95, 0.8] },
            records: { lamp: H(0xf5e6c0), level: 0.45, tint: [1, 0.95, 0.85] },
            cellar: { lamp: H(0xffb27a), level: 0.3, tint: [1, 0.85, 0.7] },
            generator: { lamp: H(0xc8e8ff), level: 0.55, tint: [0.95, 1, 1], light: { color: 0x9ad8ff, intensity: 1.6, distance: 9 } },
        },
        heroLights: ['the-heart', 'generator'],
        growth: { origin: 'the-heart' },   // roots, veins and moss spread from here during the match (world/growth.js)
    },
}

// Generic dressing kinds per map (props.js PROPS names).
export const DRESS = {
    hospital: ['bed', 'gurney', 'drawers', 'ivStand', 'barrel', 'crate', 'chairs', 'rack', 'monitor', 'cable', 'laundryCart', 'overturnedChair', 'plant'],
    lab: ['rack', 'crate', 'drawers', 'monitor', 'chairs', 'pod', 'cable', 'table', 'benchSink', 'specimenJars', 'labRack', 'brokenPod'],
    overgrown: ['barrel', 'crate', 'plant', 'rack', 'table', 'cable', 'bed', 'roots', 'mushrooms', 'ceilingPanel'],
}

// Rooms that get extra cover (props.js coverRoom), by map.
export const COVER = {
    hospital: ['shelves', 'curtainRail', 'overturnedGurney', 'fallenPanel', 'rack', 'gurney'],
    lab: ['serverRack', 'curtainRail', 'fallenPanel', 'rack', 'crate', 'table'],
    overgrown: ['curtainRail', 'overturnedGurney', 'crate', 'barrel', 'plant'],
}

// Hand-built landmark rooms. Each gets c (see buildMap.js) and the palette p.
// c.box(ct, sz, rgb) · c.cyl(ct, r, h, rgb) · c.tube(a, b, r, rgb, o, r1) · c.blob(ct, r, rgb, o)
// c.glass(ct, sz) · c.glassCyl(ct, r, h) · c.organ(ct, r, rgb) · c.lamp(ct, sz, rgb) · c.dress(name, ...args)
// c.water(x0, x1, z0, z1, rgb) · c.cx/cz/x0/x1/z0/z1 · c.detail (high quality only)
export const LANDMARKS = {
    hospital: {
            pharmacy: (c, p) => {
            c.dress('shelves', c.x1 - 0.5, c.cz - 2.5, 'z')
            c.dress('shelves', c.x1 - 0.5, c.cz + 0.5, 'z')
            c.dress('shelves', c.x1 - 1.0, c.z0 + 0.5, 'x')
            c.dress('shelves', c.x0 + 1.0, c.z0 + 0.5, 'x')
            c.box([c.cx + 1.2, 0.5, c.cz + 1.6], [2.2, 1.0, 0.8], p.prop)          // dispensing counter
            c.box([c.cx + 1.2, 1.02, c.cz + 1.6], [2.3, 0.05, 0.9], p.metal)
            c.dress('chairs', c.cx - 3.0, c.cz + 3.0, 'x', 2)
            c.dress('crate', c.x1 - 0.8, c.z1 - 0.8, 0.6)
            c.dress('plant', c.x1 - 0.8, c.cz + 3.5)
        },
        'icu-ward': (c, p) => {
            c.dress('bed', c.cx - 2.4, c.cz - 1.2, 'z')
            c.dress('ivStand', c.cx - 1.4, c.cz - 2.0)
            c.dress('bed', c.cx + 2.4, c.cz - 1.2, 'z')
            c.dress('ivStand', c.cx + 3.4, c.cz - 2.0)
            c.dress('drawers', c.cx - 4.5, c.z1 - 0.5, 'x', 4, 1)   // was in front of the morgue door at x 7
            c.dress('plant', c.cx + 2.6, c.cz + 2.6)
        },
        morgue: (c, p) => {
            c.dress('drawers', c.cx - 2.8, c.z1 - 0.4, 'x', 5, 2)
            c.dress('drawers', c.cx - 1.2, c.z1 - 0.4, 'x', 5, -1)
            c.dress('drawers', c.cx + 0.4, c.z1 - 0.4, 'x', 5, -1)
            c.dress('drawers', c.cx + 2.0, c.z1 - 0.4, 'x', 5, 0)
            c.dress('table', c.cx + 0.2, c.cz, 'x', 2.0, 0.8, 0.9)
            c.blob([c.cx + 0.2, 1.0, c.cz], 0.32, p.cloth, { sy: 0.22, segs: 6 })
            c.dress('monitor', c.x0 + 0.8, c.z0 + 1.0, 'x')
            c.dress('barrel', c.x0 + 2.5, c.z0 + 2.6)
        },
        'operating-theatre': (c, p) => {
            c.dress('table', c.cx, c.cz, 'x', 2.0, 0.8, 0.95)
            c.cyl([c.cx, 0.45, c.cz], 0.18, 0.9, p.metal)
            c.tube([c.cx, 3.8, c.cz], [c.cx, 3.0, c.cz], 0.06, p.metal)
            c.cyl([c.cx, 2.95, c.cz], 0.45, 0.12, p.trim)
            c.lamp([c.cx, 2.88, c.cz], [0.75, 0.04, 0.75], [1, 1, 1])
            c.dress('ivStand', c.cx + 1.5, c.cz + 0.5)
            c.dress('shelves', c.cx - 2.8, c.cz - 2.2, 'z')                  // instruments on open shelves
            c.dress('monitor', c.cx + 2.6, c.cz - 1.0, 'z')
            c.dress('drawers', c.cx - 2.8, c.cz + 2.0, 'z', 4, 2)
        },
        triage: (c, p) => {
            c.dress('gurney', c.cx, c.z0 + 2.7, 'z')
            c.dress('gurney', c.cx, c.cz + 1.2, 'z')
            c.dress('ivStand', c.cx - 1.6, c.z0 + 1.2)
            c.dress('monitor', c.cx + 2.0, c.z0 + 1.6, 'z')
            c.box([c.cx, 1.5, c.z0 + 0.2], [0.8, 0.06, 0.06], p.metal)
        },
        'x-ray': (c, p) => {
            c.dress('lightBox', c.cx, c.z0 + 0.15, 'x')                        // glowing film on the wall
            c.dress('lightBox', c.cx + 2.2, c.z0 + 0.15, 'x')
            c.dress('table', c.cx, c.cz + 0.6, 'x', 2.0, 0.9, 0.9)              // exam table
            c.cyl([c.cx + 2.8, 0.9, c.cz - 0.5], 0.18, 1.8, p.metal)           // stand
            c.dress('monitor', c.cx + 2.8, c.cz + 1.2, 'z')
            c.dress('chairs', c.cx + 2.4, c.cz + 1.5, 'x', 2)
            c.dress('shelves', c.x1 - 0.5, c.cz, 'z')
        },
        'west-corridor': (c, p) => {
            c.dress('wheelchair', c.x0 + 3.0, c.cz - 0.6, 'x')   // under the corridor lamp, seen from far off
            c.dress('gurney', c.cx + 3.0, c.cz + 0.4, 'z')
            c.dress('barrel', c.cx - 1.0, c.cz - 0.8)
            // ceiling pipe, kept 2.6 m from the door openings: two runs
            c.tube([c.x0 + 0.5, 2.7, c.z0 + 0.1], [c.x0 + 3.4, 2.7, c.z0 + 0.1], 0.03, p.metal)
            c.tube([c.cx - 2.2, 2.7, c.z0 + 0.1], [c.cx + 4.2, 2.7, c.z0 + 0.1], 0.03, p.metal)
        },
        'east-corridor': (c, p) => {
            c.dress('wheelchair', c.x1 - 1.8, c.cz, 'z')
            c.dress('crate', c.cx - 1, c.cz, 0.7)
            c.dress('chairs', c.cx + 2.5, c.z0 + 0.7, 'x', 3)
            c.box([c.cx, 3.2, c.z1 - 0.12], [1.2, 0.5, 0.08], p.accent)
        },
        reception: (c, p) => {
            c.box([c.cx - 2.2, 0.55, c.cz - 1.0], [3.2, 1.1, 0.8], p.prop)
            c.box([c.cx - 2.2, 1.15, c.cz - 1.0], [3.3, 0.08, 0.9], p.trim)
            c.dress('plant', c.cx + 2.6, c.cz + 2.2)
            c.dress('chairs', c.cx + 1.0, c.cz + 1.6, 'x', 2)
        },
        'waiting-room': (c, p) => {
            for (let i = 0; i < 2; i++) {
                c.dress('chairs', c.cx - 4.0, c.z0 + 1.6 + i * 2.4, 'x', 3)
                c.dress('chairs', c.cx + 1.2, c.z0 + 3.6 + i * 2.2, 'x', 3)
            }
            c.box([c.x0 + 1.0, 1.7, c.z1 - 0.2], [2.0, 1.1, 0.1], p.metal)
        },
        'boiler-room': (c, p) => {
            // a dark iron boiler: riveted bands, a round fire door with a glow behind a grille (facing the west door), a gauge, a pipe with a valve
            const IRON = [0.11, 0.1, 0.09], BAND = [0.2, 0.19, 0.18], RIVET = [0.28, 0.26, 0.24], EDGE = [0.25, 0.22, 0.2]
            const bx = c.cx, bz = c.cz - 0.5, FX = bx - 1.33
            c.cyl([bx, 1.4, bz], 1.3, 2.8, IRON)
            for (const y of [0.5, 1.4, 2.3]) {
                c.cyl([bx, y, bz], 1.36, 0.12, BAND)
                for (let k = 0; k < 12; k++) {
                    const a = k / 12 * Math.PI * 2
                    c.box([bx + Math.cos(a) * 1.38, y, bz + Math.sin(a) * 1.38], [0.07, 0.07, 0.07], RIVET)
                }
            }
            // fire door: a ring of iron on the west face, a glow behind the grille
            for (let k = 0; k < 14; k++) {
                const a = k / 14 * Math.PI * 2, b = (k + 1) / 14 * Math.PI * 2
                c.tube([FX, 1.0 + Math.sin(a) * 0.42, bz + Math.cos(a) * 0.42], [FX, 1.0 + Math.sin(b) * 0.42, bz + Math.cos(b) * 0.42], 0.04, EDGE)
            }
            c.lamp([FX + 0.06, 1.0, bz], [0.08, 0.6, 0.6], [1, 0.45, 0.12])
            for (const dz of [-0.3, -0.1, 0.1, 0.3]) c.box([FX - 0.04, 1.0, bz + dz], [0.04, 0.55, 0.04], IRON)
            // gauge above the door
            c.box([FX - 0.02, 2.0, bz + 0.65], [0.05, 0.34, 0.34], [0.5, 0.5, 0.45])
            c.box([FX - 0.05, 2.0, bz + 0.65], [0.03, 0.22, 0.03], [0.5, 0.05, 0.04])
            // pipe out of the east side, with a valve wheel
            c.tube([bx + 1.2, 0.4, bz], [c.x1 - 0.3, 0.4, bz], 0.14, p.accent)
            c.cyl([bx + 3.0, 0.9, bz], 0.04, 0.5, IRON)
            for (let k = 0; k < 8; k++) {
                const a = k / 8 * Math.PI * 2, b = (k + 1) / 8 * Math.PI * 2
                c.tube([bx + 3.0, 0.9 + Math.sin(a) * 0.22, bz + Math.cos(a) * 0.22], [bx + 3.0, 0.9 + Math.sin(b) * 0.22, bz + Math.cos(b) * 0.22], 0.03, EDGE)
            }
            c.dress('barrel', c.x1 - 0.7, c.z1 - 0.8)
            c.dress('barrel', c.x1 - 1.5, c.z1 - 0.9)
        },
    },
    lab: {
        'server-room': (c, p) => {
            for (let i = 0; i < 3; i++) c.dress('serverRack', c.x0 + 0.8, c.z0 + 1.6 + i * 1.4, 'z')
            for (let i = 0; i < 3; i++) c.dress('serverRack', c.x1 - 0.8, c.z0 + 1.6 + i * 1.4, 'z')
            c.dress('table', c.cx, c.cz, 'x', 1.8, 0.9, 0.9)
            c.dress('chairs', c.cx, c.cz + 1.4, 'x', 2)
        },
        'heart-chamber': (c, p) => {
            // the heart tank: nearly clear glass (edge rings and a few upright highlights, no solid wall), a dark red heart with vessels
            const R = 2.3, hi = [0.75, 0.92, 1]
            for (const y of [0.3, 3.7]) {
                for (let k = 0; k < 24; k++) {
                    const a = k / 24 * Math.PI * 2, b = (k + 1) / 24 * Math.PI * 2
                    c.tube([c.cx + Math.cos(a) * R, y, c.cz + Math.sin(a) * R], [c.cx + Math.cos(b) * R, y, c.cz + Math.sin(b) * R], 0.03, hi)
                }
            }
            for (let k = 0; k < 8; k++) {
                const a = (k + 0.5) / 8 * Math.PI * 2, x = c.cx + Math.cos(a) * R, z = c.cz + Math.sin(a) * R
                c.tube([x, 0.3, z], [x, 3.7, z], 0.025, hi)
            }
            c.cyl([c.cx, 0.15, c.cz], 2.4, 0.3, p.metal)
            c.cyl([c.cx, 3.85, c.cz], 2.4, 0.2, p.metal)
            for (let i = 0; i < 6; i++) {
                const a = i / 6 * Math.PI * 2
                c.cyl([c.cx + Math.cos(a) * 3.8, 0.3, c.cz + Math.sin(a) * 3.8], 0.35, 0.6, p.metal)
            }
        },
        'cryo-room': (c, p) => {
            // Glass fronts face the nearest door.
            for (const [x, z] of [[c.cx + 2.6, c.cz - 2.8], [c.cx, c.cz + 2.0]]) c.dress('pod', x, z, c.toward(x, z))
            c.dress('wheelchair', c.x1 - 2.0, c.z0 + 2.0, 'z')   // alone in the pod room's light
            c.dress('cable', c.cx, c.cz - 4.4, 'x')
        },
        'cardiac-lab': (c, p) => {
            // an open chest rig: the heart, three times the old size, on a stand in an open rib frame at 1.4 m, wired to the ECG
            c.dress('table', c.cx, c.cz, 'z', 1.8, 0.9, 0.9)
            const hy = 1.4
            for (let k = 0; k < 5; k++) {
                const a = -0.9 + k * 0.45
                c.spline([[c.cx - 1.1, 0.95, c.cz + a], [c.cx - 0.6, hy + 0.9, c.cz + a], [c.cx + 0.6, hy + 0.9, c.cz + a], [c.cx + 1.1, 0.95, c.cz + a]], 0.04, 0.03, p.metal, { segs: 8, bump: 0 })
            }
            c.tube([c.cx, 0.95, c.cz], [c.cx, hy - 0.8, c.cz], 0.06, p.metal)
            // the heart itself is src/heartMesh.js, placed by the engine
            c.box([c.x0 + 0.5, 1.3, c.cz - 2.6], [0.5, 0.5, 0.1], p.metal)
            c.lamp([c.x0 + 0.5, 1.3, c.cz - 2.54], [0.4, 0.3, 0.02], [0.3, 1, 0.4])
            c.tube([c.cx - 0.8, hy, c.cz], [c.x0 + 0.6, 1.3, c.cz - 2.6], 0.015, [0.2, 0.8, 0.3])
            c.tube([c.cx - 0.8, hy + 0.05, c.cz], [c.x0 + 0.6, 1.35, c.cz - 2.6], 0.015, [0.2, 0.8, 0.3])
            c.dress('wheelchair', c.x0 + 2.0, c.z0 + 2.0, 'z')
        },        observation: (c, p) => {
            // a window onto the room, a desk turned to the window, chairs beside the desk, a chart on the wall 1.5 m wide
            c.box([c.cx, 0.75, c.z0 + 1.8], [3.0, 0.8, 0.8], p.metal)
            c.glass([c.cx - 3.3, 1.6, c.z0 + 0.1], [1.5, 1.2, 0.08])
            c.glass([c.cx + 3.3, 1.6, c.z0 + 0.1], [1.5, 1.2, 0.08])
            c.quad([[c.cx + 3.2, 1.0, c.z0 + 0.1], [c.cx + 4.7, 1.0, c.z0 + 0.1], [c.cx + 4.7, 1.8, c.z0 + 0.1], [c.cx + 3.2, 1.8, c.z0 + 0.1]], [0, 0, 1], [0.92, 0.92, 0.86])
            for (const dx of [-2.3, 2.3]) c.dress('chairs', c.cx + dx, c.z0 + 1.8, 'z', 1)
        },
        'specimen-store': (c, p) => {
            // a shelf wall five metres wide, opposite the door: three rows of jars 1.5 times the old size, dark hearts inside, lit from behind
            const zW = c.z0 + 0.4
            c.lamp([c.cx, 1.6, c.z0 + 0.12], [5.2, 2.2, 0.04], [0.7, 1, 0.9])
            // low cabinet under the shelves: solid, gets a collider, so the wall cannot be walked into
            c.box([c.cx, 0.3, zW], [5.0, 0.6, 0.5], p.metal)
            for (const y of [0.9, 1.7, 2.5]) {
                c.box([c.cx, y - 0.3, zW], [5.0, 0.06, 0.5], p.metal, { solid: false })
                for (let i = 0; i < 4; i++) {
                    const x = c.cx - 2.0 + i * 1.5
                    c.cyl([x, y + 0.3, zW], 0.3, 0.63, [0.62, 0.9, 0.8])
                    c.heart([x, y + 0.27, zW], 0.13, [0.12, 0.01, 0.02])
                }
            }
        },
        'holding-cells': (c, p) => {
            // two real cells along the back wall: bars on the front, a bunk and a toilet; one door bent open from the inside
            const zf = c.z1 - 3.4
            for (let i = 0; i < 2; i++) {
                const x0 = c.x0 + 0.5 + i * 5.2, x1 = x0 + 4.4, cx = (x0 + x1) / 2
                if (i > 0) c.box([x0 - 0.15, 1.4, c.z1 - 1.7], [0.3, 2.8, 3.4], p.metal)
                for (let j = 0; j <= 14; j++) c.box([x0 + j * 0.3, 1.3, zf], [0.05, 2.6, 0.05], p.metal)
                c.box([cx, 2.65, zf], [x1 - x0, 0.06, 0.06], p.metal)
                c.box([cx, 0.25, c.z1 - 1.0], [1.6, 0.5, 0.9], p.metal)
                c.box([cx, 0.55, c.z1 - 1.0], [1.6, 0.1, 0.85], p.prop, { solid: false })
                c.cyl([x1 - 0.5, 0.2, c.z1 - 0.6], 0.2, 0.4, p.metal)
            }
            // the first door: hinged at its left bar, bent open into the room
            for (const y of [0.3, 1.0, 1.7, 2.4]) c.tube([c.x0 + 0.5, y, zf], [c.x0 + 1.6, y, zf - 1.1], 0.04, p.metal)
        },
        'service-lift': (c, p) => {
            // a lift cage: a solid floor, four corner posts and a top rail
            const x = c.cx, z = c.cz
            c.box([x, 0.15, z], [2.2, 0.3, 2.2], p.metal)
            for (const [dx, dz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
                c.tube([x + dx, 0.3, z + dz], [x + dx, 2.6, z + dz], 0.05, p.metal)
                c.tube([x + dx, 2.6, z + dz], [x - dx, 2.6, z + dz], 0.05, p.metal)
            }
        },
        'west-ring': (c, p) => {
            // three cable spools lying on their sides, round flanges in light wood facing the door, the wound cable between them;
            // two thick cables run across the floor into the chamber wall
            const wood = [0.78, 0.6, 0.38], wound = [0.22, 0.2, 0.19], cab = [0.1, 0.1, 0.11]
            const x = c.x1 - 2.4
            for (const z of [-2.7, 2.8]) {
                c.tube([x, 0.46, z - 0.28], [x, 0.46, z - 0.22], 0.46, wood)
                c.tube([x, 0.46, z + 0.22], [x, 0.46, z + 0.28], 0.46, wood)
                c.tube([x, 0.46, z - 0.25], [x, 0.46, z + 0.25], 0.3, wound)
            }
            for (const z of [-2.7, 2.8]) {
                c.tube([x + 0.3, 0.1, z], [c.x1 - 0.2, 0.1, z], 0.09, cab)
                c.tube([c.x1 - 0.2, 0.1, z], [c.x1 - 0.2, 1.3, z], 0.09, cab)
            }
        },
        'east-ring': (c, p) => {
            // coolant pipes in light grey metal with near-white frost, three red wheels 0.4 m across facing the corridor
            const pipe = [0.58, 0.6, 0.62], frost = [0.97, 0.99, 1], red = [0.85, 0.1, 0.08]
            for (const y of [0.7, 1.4, 2.1]) {
                c.tube([c.x1 - 0.35, y, c.z0 + 1.2], [c.x1 - 0.35, y, c.z1 - 1.2], 0.09, pipe)
                for (let k = 0; k < 4; k++) c.blob([c.x1 - 0.35, y, c.z0 + 2.2 + k * 2.0], 0.17, frost)
            }
            for (const z of [-3, 0, 3]) {
                c.tube([c.x1 - 0.35, 1.4, z], [c.x1 - 0.7, 1.4, z], 0.04, pipe)
                c.tube([c.x1 - 0.7, 1.4, z - 0.03], [c.x1 - 0.7, 1.4, z + 0.03], 0.2, red)
            }
        },
    },
    overgrown: {
        'root-tunnel': (c, p) => {
            c.dress('wheelchair', c.x0 + 1.85, c.z0 + 2.6, 'z')   // at the west end, clear of the doors
            const R = [0.34, 0.24, 0.13]
            let seed = 17
            const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5
            // Thick roots come down a long wall from the ceiling and bend onto the floor. Only where they stay out of the doors' passages.
            const hang = (x0, zW, sg) => c.spline([
                [x0, 3.95, zW], [x0 + rnd() * 0.5, 3.4, zW + sg * 0.15], [x0 + rnd() * 0.6, 2.6, zW + sg * 0.2],
                [x0 + rnd() * 0.7, 1.6, zW + sg * 0.25], [x0 + rnd() * 0.8, 0.8, zW + sg * 0.2], [x0 + rnd() * 0.9, 0.1, zW + sg * 0.6],
            ], 0.26, 0.1, R, { segs: c.detail ? 9 : 6, bump: 0.16 })
            hang(c.x0 + 1.0, c.z0 + 0.2, 1)              // north wall, clear of the north door
            hang(c.x1 - 1.0, c.z0 + 0.2, 1)
            hang(c.x0 + 3.0, c.z1 - 0.2, -1)             // south wall: frames the door at (-9, 6)
            // One framing root beside each door, against the wall and out of the passage.
            const frame = (x, z) => c.spline([[x, 3.95, z], [x + 0.08, 2.6, z], [x - 0.08, 1.2, z], [x, 0.1, z]], 0.22, 0.09, R, { segs: c.detail ? 7 : 5, bump: 0.12 })
            frame(c.x0 + 2.5, c.z0 + 0.3)                // north door (-6, -6)
            frame(c.x1 - 0.3, c.cz - 1.5)                // east door (-2, 0)
            frame(c.x0 + 0.3, c.cz + 1.5)                // west door (-10, 0)
            frame(c.x1 - 1.5, c.z1 - 0.3)                // south door (-5, 6)
            // Roots across the ceiling (above head height).
            for (let k = 0; k < 3; k++) {
                const z = c.z0 + (k + 0.5) / 3 * c.d
                c.spline([[c.x0 + 0.3, 3.85, z], [c.cx, 3.25 + rnd() * 0.3, z + rnd() * 0.8], [c.x1 - 0.3, 3.7, z + rnd()]], 0.2, 0.08, R, { segs: c.detail ? 8 : 5, bump: 0.14 })
            }
            // One crossing at head height.
            c.spline([[c.x0 + 1.2, 1.75, c.z0 + c.d * 0.3], [c.cx, 1.95, c.cz], [c.x1 - 1.2, 1.6, c.z1 - c.d * 0.3]], 0.14, 0.07, R, { segs: c.detail ? 7 : 5, bump: 0.14 })
        },
        'vein-passage': (c, p) => {
            // the vein wall: veins run down the east wall, spread over its whole length; the monitor band (z -3.4 to -0.6) stays clear
            const R = [0.5, 0.1, 0.14], dark = [0.25, 0.03, 0.05]
            for (const z of [-7.6, -6.5, -5.4, -0.2, 0.9, 2.2, 3.5, 4.9]) {
                c.spline([[c.x1 - 0.6, 0.1, z - 0.3], [c.x1 - 0.5, 1.2, z + 0.25], [c.x1 - 0.6, 2.4, z - 0.15], [c.x1 - 0.5, 3.8, z + 0.3]], 0.12, 0.06, R, { segs: 8, bump: 0.12 })
            }
            for (const z of [-7.0, -0.9, 2.9, 4.2]) c.spline([[c.x1 - 0.6, 1.6, z], [c.x1 - 0.9, 1.9, z + 0.6], [c.x1 - 0.7, 2.3, z + 1.2]], 0.06, 0.03, dark, { segs: 6, bump: 0.05 })
        },
        dormitory: (c, p) => {
            for (let i = 0; i < 3; i++) c.dress('bed', c.x1 - 1.6, c.z0 + 1.8 + i * 2.2, 'z')   // beds down one wall, clear of the door
            for (let i = 0; i < 3; i++) c.dress('crate', c.x1 - 3.2, c.z0 + 1.8 + i * 2.2, 0.55) // footlockers
            c.dress('chairs', c.cx - 1.5, c.cz, 'z', 2)
            c.dress('drawers', c.x0 + 0.6, c.z1 - 0.6, 'x', 4, 1)
            c.dress('plant', c.x0 + 1.0, c.z0 + 0.9)
            c.dress('barrel', c.x0 + 3.5, c.z1 - 1.5)
        },
        'flooded-baths': (c, p) => {
            c.dress('wheelchair', c.x0 + 2.0, c.z0 + 2.0, 'z')
            const tile = [0.5, 0.56, 0.54]
            c.water(c.x0 + 0.6, c.x1 - 0.6, c.z0 + 0.6, c.z1 - 0.6, [0.3, 0.55, 0.52])
            // Tiled pool edge, a ring around the water.
            c.patch(c.x0 + 0.1, c.x1 - 0.1, c.z0 + 0.1, c.z0 + 0.6, tile)
            c.patch(c.x0 + 0.1, c.x1 - 0.1, c.z1 - 0.6, c.z1 - 0.1, tile)
            c.patch(c.x0 + 0.1, c.x0 + 0.6, c.z0 + 0.6, c.z1 - 0.6, tile)
            c.patch(c.x1 - 0.6, c.x1 - 0.1, c.z0 + 0.6, c.z1 - 0.6, tile)
            // Lamp reflections on the water, under each ceiling lamp.
            for (const dx of [-3.2, 0, 3.2]) c.water(c.cx + dx - 0.5, c.cx + dx + 0.5, c.cz - 0.2, c.cz + 0.2, [0.85, 1, 0.95])
            c.dress('crate', c.cx - 3, c.cz - 2.4, 0.9)
            c.dress('barrel', c.cx - 3, c.cz + 2.6)
            c.dress('barrel', c.cx + 2.2, c.cz - 2.6)
            c.tube([c.x0 + 0.4, 3.2, c.cz], [c.cx + 3.2, 3.2, c.cz], 0.06, p.trim)
        },
        kitchen: (c, p) => {
            const w = c.w, d = c.d
            // counter runs down the west wall, clear of the two north-wall doors
            c.box([c.x0 + 0.5, 0.45, c.cz - 0.5], [0.6, 0.9, d - 4], p.prop)           // counter
            c.box([c.x0 + 0.5, 0.93, c.cz - 0.5], [0.7, 0.06, d - 4], p.metal)         // worktop
            c.box([c.x0 + 0.5, 0.95, c.cz - 2.0], [0.5, 0.1, 0.6], [0.1, 0.12, 0.13]) // sink
            c.tube([c.x0 + 0.2, 1.0, c.cz - 2.0], [c.x0 + 0.2, 1.35, c.cz - 2.0], 0.03, p.metal)
            c.box([c.x0 + 0.5, 0.95, c.cz + 1.5], [0.6, 0.08, 0.9], p.metal)  // hob
            for (const dz of [-0.2, 0.2]) for (const dx of [-0.15, 0.15]) c.cyl([c.x0 + 0.5 + dx, 1.0, c.cz + 1.5 + dz], 0.09, 0.03, [0.05, 0.05, 0.05])
            c.box([c.x0 + 0.2, 2.3, c.cz], [0.4, 0.7, d - 4], p.prop)            // wall cupboards
            c.cyl([c.x0 + 0.6, 1.05, c.cz - 0.5], 0.18, 0.22, p.metal)              // pots
            c.cyl([c.x0 + 0.6, 1.04, c.cz + 0.3], 0.12, 0.18, p.metal)
            c.dress('table', c.cx + 0.5, c.cz + 1.4, 'x', 1.8, 0.9, 0.9)
            c.dress('chairs', c.cx + 0.5, c.cz + 2.3, 'x', 2)
            c.dress('rack', c.x0 + 0.6, c.z1 - 1.5, 'z')
            c.dress('barrel', c.x0 + 0.8, c.z1 - 0.8)
            c.dress('crate', c.x0 + 0.8, c.z1 - 1.8, 0.6)
            c.dress('plant', c.x0 + 0.9, c.cz - 1.2)
        },
        records: (c, p) => {
            // filing cabinets burst open by the roots: drawers pulled out, roots coming out of them onto the floor
            const R = [0.32, 0.22, 0.1]
            for (const x of [-6.6, -4.6, -3.0]) {
                c.box([x, 0.9, c.z1 - 0.35], [0.7, 1.8, 0.5], p.prop)
                for (const dy of [0.5, 1.1]) c.box([x, dy, c.z1 - 0.8], [0.6, 0.18, 0.4], p.metal)
                c.spline([[x - 0.6, 1.3, c.z1 - 0.8], [x - 0.9, 0.8, c.z1 - 1.2], [x - 1.2, 0.1, c.z1 - 1.6]], 0.1, 0.05, R, { segs: 5, bump: 0.08 })
            }
        },
        cellar: (c, p) => {
            // wine racks along the south wall, 2 m high: open X frames, lighter wood, dark bottles with a small highlight, a root through the frames, two broken bottles on the floor
            const GLASS = [0.07, 0.16, 0.1], WOOD = [0.42, 0.28, 0.16], R = [0.25, 0.16, 0.08], HI = [0.9, 0.95, 0.75]
            const zr = c.z1 - 0.5
            c.box([c.x0 + 5.95, 0.15, zr], [8.6, 0.3, 0.6], p.prop)           // solid base, the collider
            for (const x of [c.x0 + 2.5, c.x0 + 4.8, c.x0 + 7.1, c.x0 + 9.4]) {
                c.tube([x - 0.8, 0.35, zr], [x + 0.8, 2.0, zr], 0.04, WOOD)
                c.tube([x + 0.8, 0.35, zr], [x - 0.8, 2.0, zr], 0.04, WOOD)
                c.tube([x - 0.8, 2.0, zr], [x + 0.8, 2.0, zr], 0.04, WOOD)
                for (const y of [0.35, 0.95, 1.55]) {
                    c.box([x, y, zr], [1.6, 0.05, 0.5], WOOD)
                    for (const dx of [-0.5, 0, 0.5]) {
                        c.cyl([x + dx, y + 0.2, zr], 0.06, 0.3, GLASS)
                        c.box([x + dx + 0.02, y + 0.38, zr], [0.03, 0.03, 0.03], HI)
                    }
                }
            }
            c.spline([[c.x0 + 3.0, 0.1, zr - 0.2], [c.x0 + 3.6, 1.0, zr - 0.3], [c.x0 + 4.4, 2.0, zr - 0.4]], 0.08, 0.04, R, { segs: c.detail ? 6 : 4, bump: 0.05 })
            c.cyl([c.x0 + 7.0, 0.05, c.cz - 1.0], 0.07, 0.1, GLASS)           // broken bottles
            c.cyl([c.x0 + 7.2, 0.05, c.cz - 0.8], 0.06, 0.08, GLASS)
        },
        generator: (c, p) => {
            // diesel set: dark green engine block with cooling fins, flywheel on the side, exhaust to the ceiling, control panel with two lit dials
            const G = [0.1, 0.17, 0.1], FIN = [0.07, 0.12, 0.07], STEEL = [0.16, 0.16, 0.17]
            c.box([c.cx - 0.6, 0.8, c.cz], [2.2, 1.4, 1.2], G)
            for (let i = 0; i < 5; i++) c.box([c.cx - 1.3 + i * 0.5, 1.6, c.cz], [0.08, 0.3, 1.3], FIN)
            for (let k = 0; k < 10; k++) {
                const a = k / 10 * Math.PI * 2, b = (k + 1) / 10 * Math.PI * 2
                c.tube([c.cx + 0.9, 1.0 + Math.sin(a) * 0.45, c.cz + Math.cos(a) * 0.45], [c.cx + 0.9, 1.0 + Math.sin(b) * 0.45, c.cz + Math.cos(b) * 0.45], 0.05, STEEL)
            }
            c.box([c.cx - 1.72, 1.2, c.cz], [0.06, 0.5, 0.8], [0.12, 0.12, 0.12])
            c.lamp([c.cx - 1.76, 1.3, c.cz - 0.2], [0.02, 0.1, 0.1], [0.4, 0.9, 1])
            c.lamp([c.cx - 1.76, 1.3, c.cz + 0.2], [0.02, 0.1, 0.1], [0.4, 0.9, 1])
            c.tube([c.cx + 0.2, 1.5, c.cz - 0.4], [c.cx + 0.2, 3.9, c.cz - 0.4], 0.07, STEEL)
            c.tube([c.cx + 0.4, 0.1, c.cz + 0.6], [c.cx + 0.4, 0.1, c.z1 - 0.15], 0.05, [0.05, 0.05, 0.05])
            c.dress('barrel', c.x1 - 1, c.z1 - 1)
        },
        'quarantine-gate': (c, p) => {
            // a gate across the room: two posts, a solid kerb, and a striped arm between the posts
            for (const z of [-16.2, -10.4]) c.box([-19.2, 0.6, z], [0.35, 1.2, 0.35], p.metal)
            c.box([-19.2, 0.2, -13.3], [0.4, 0.4, 5.0], p.prop)
            for (let k = 0; k < 6; k++) c.box([-19.2, 1.25, -15.8 + k * 0.9], [0.3, 0.5, 0.9], k % 2 ? [0.9, 0.7, 0.1] : [0.1, 0.1, 0.1])
        },
    },
}
