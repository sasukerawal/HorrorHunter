// src/settings.js — the player's own settings, kept on this device only (localStorage 'hhSettings').
// Read with getSetting(name); change with setSetting(name, value); onSetting(fn) hears every change.
// Heartbeat loudness is separate (heartSound.js).
const KEY = 'hhSettings'
const num = (min, max) => (v) => typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : undefined
const oneOf = (...list) => (v) => list.includes(v) ? v : undefined

const SPEC = {
    sensitivity: { def: 1, ok: num(0.2, 3) },                       // multiplies mouse, touch and gamepad look speed
    invertY:     { def: false, ok: oneOf(true, false) },
    fov:         { def: 75, ok: num(60, 95) },                      // vertical degrees in landscape
    volume:      { def: 0.7, ok: num(0, 1) },                       // game sounds, not voice
    graphics:    { def: 'auto', ok: oneOf('auto', 'low', 'high') }, // used from the next page load
    motion:      { def: 'auto', ok: oneOf('auto', 'reduced', 'full') }, // auto = what the device asks for
    mic:         { def: 'on', ok: oneOf('on', 'off') },             // off = the page never opens the microphone
}
export const SETTING_NAMES = Object.keys(SPEC)

let values = null
const listeners = new Set()
const store = () => { try { return globalThis.localStorage ?? null } catch { return null } }

function load() {
    let raw = null
    try { raw = JSON.parse(store()?.getItem(KEY) ?? 'null') } catch { /* damaged: use the defaults */ }
    values = {}
    for (const n of SETTING_NAMES) values[n] = SPEC[n].ok(raw?.[n]) ?? SPEC[n].def
}

export function getSetting(name) {
    if (!values) load()
    return values[name]
}

/** Returns false when the name or the value is not allowed. */
export function setSetting(name, value) {
    if (!values) load()
    const v = Object.hasOwn(SPEC, name) ? SPEC[name].ok(value) : undefined
    if (v === undefined) return false
    if (values[name] === v) return true
    values[name] = v
    try { store()?.setItem(KEY, JSON.stringify(values)) } catch { /* private mode: lasts until the page closes */ }
    for (const fn of listeners) fn(name, v)
    return true
}

/** Back to the defaults: all settings, or only the named ones. */
export function resetSettings(names = SETTING_NAMES) { for (const n of names) setSetting(n, SPEC[n].def) }

/** fn(name, value) on every change. Returns a function that stops it. */
export function onSetting(fn) { listeners.add(fn); return () => listeners.delete(fn) }

/** One answer for the whole game: calmer flashing, no camera shake. */
export function reducedMotion() {
    const m = getSetting('motion')
    if (m !== 'auto') return m === 'reduced'
    return !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches
}
