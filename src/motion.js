// src/motion.js — the flashing and shake setting, kept ready for code that runs every frame.
// reducedMotion() (settings.js) asks the browser each time; isCalm() is the same answer, kept up to date by events.
import { reducedMotion, onSetting } from './settings.js'

let calm = reducedMotion()
const listeners = new Set()

function refresh() {
    const now = reducedMotion()
    if (now === calm) return
    calm = now
    showOnPage()
    for (const fn of listeners) fn(calm)
}

// style.css: rules under html.reduced-motion. index.html starts with the class, so nothing moves before this runs.
function showOnPage() { globalThis.document?.documentElement?.classList.toggle('reduced-motion', calm) }

export function isCalm() { return calm }

/** fn(calm) when the answer changes, by the setting or by the device. Returns a function that stops it. */
export function onMotion(fn) { listeners.add(fn); return () => listeners.delete(fn) }

showOnPage()
onSetting((name) => { if (name === 'motion') refresh() })
globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').addEventListener?.('change', refresh)
