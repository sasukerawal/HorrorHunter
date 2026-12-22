// src/floors.js: which room has which floor, and how loud it is (shared/floors.json; the server reads the same file).
// A room that is not in the list has the map's normal floor.
import FLOORS from '../shared/floors.json' with { type: 'json' }

// 'carpet' | 'soil' | 'grate' | 'water' | 'glass' | null (normal)
export const floorKind = (mapId, roomId) => FLOORS.rooms[mapId]?.[roomId] ?? null
// 'quiet' | 'loud' | 'normal'
export const floorLoudness = (kind) => FLOORS.loudness[kind] ?? 'normal'
// Footsteps: volume factor, and how far away others hear them (m)
export const STEP = { quiet: { vol: 0.45, dist: 7 }, normal: { vol: 1, dist: 15 }, loud: { vol: 1.5, dist: 20 } }
export const stepOf = (kind) => STEP[floorLoudness(kind)]
