// src/settingsPanel.js — the settings dialog. Opened with SETTINGS in the lobby and in the help overlay (I).
// It only reads and writes settings.js and the heartbeat setting; the parts of the game listen there themselves.
// During a match the game goes on behind it: the mouse is free and game keys do not reach the player.
import { getSetting, setSetting, onSetting, resetSettings, SETTING_NAMES } from './settings.js'
import { getHeartPref, setHeartPref, PREFS } from './heartSound.js'

const RANGES = [
    { name: 'sensitivity', label: 'Look speed', min: 0.2, max: 3, step: 0.1, show: v => `${v.toFixed(1)}×` },
    { name: 'fov', label: 'Field of view', min: 60, max: 95, step: 1, show: v => `${Math.round(v)}°` },
    { name: 'volume', label: 'Game volume', min: 0, max: 1, step: 0.05, show: v => `${Math.round(v * 100)}%`, note: 'Voice chat keeps its own volume.' },
]
const CHOICES = [
    { name: 'graphics', label: 'Graphics', options: [['auto', 'Auto'], ['low', 'Low'], ['high', 'High']], note: 'Used from the next time the page loads.' },
    { name: 'motion', label: 'Flashing and shake', options: [['auto', 'Follow device'], ['reduced', 'Reduced'], ['full', 'Full']] },
    { name: 'heartbeat', label: 'Heartbeat', options: [['full', 'Full'], ['quiet', 'Quiet'], ['off', 'Off']], note: 'The sound of your own heart and the red screen edge.' },
]
// the microphone is not on this panel, so RESET leaves it alone
const SHOWN = SETTING_NAMES.filter(n => n !== 'mic')

let panel = null, box = null, open = false, onCloseCb = null, opener = null, pressedOutside = false

const read = name => name === 'heartbeat' ? getHeartPref() : getSetting(name)
function write(name, value) {
    if (name !== 'heartbeat') return setSetting(name, value)
    if (setHeartPref(value)) window.dispatchEvent(new CustomEvent('heart-pref', { detail: value }))   // the match and the other buttons follow
}

function el(tag, props = {}, ...children) {
    const e = Object.assign(document.createElement(tag), props)
    e.append(...children)
    return e
}

function rangeRow({ name, label, min, max, step, show, note }) {
    const id = `set-${name}`
    const input = el('input', { type: 'range', id, min, max, step })
    input.dataset.setting = name
    const out = el('output', { className: 'set-value', htmlFor: id })
    input.addEventListener('input', () => write(name, Number(input.value)))
    // A finger that only scrolls the panel must not move the slider under it: the browser cancels the touch, the old value returns
    let before = null
    input.addEventListener('pointerdown', () => { before = read(name) })
    input.addEventListener('pointercancel', () => { if (before !== null) write(name, before); input.sync() })
    input.sync = () => {
        input.value = read(name)
        out.textContent = show(read(name))
        input.setAttribute('aria-valuetext', out.textContent)
    }
    const row = el('div', { className: 'set-row' }, el('label', { htmlFor: id, textContent: label }), out, input)
    if (note) addNote(row, input, id, note)
    return row
}

function checkRow(name, label) {
    const id = `set-${name}`
    const input = el('input', { type: 'checkbox', id })
    input.addEventListener('change', () => write(name, input.checked))
    input.sync = () => { input.checked = read(name) }
    return el('label', { className: 'set-row set-check', htmlFor: id }, label, input)
}

function choiceRow({ name, label, options, note }) {
    const row = el('fieldset', { className: 'set-row' }, el('legend', { textContent: label }))
    const group = el('div', { className: 'set-options' })
    for (const [value, text] of options) {
        const input = el('input', { type: 'radio', name: `set-${name}`, value })
        input.addEventListener('change', () => { if (input.checked) write(name, value) })
        input.sync = () => { input.checked = read(name) === value }
        group.append(el('label', {}, input, el('span', { textContent: text })))
    }
    row.append(group)
    if (note) addNote(row, row, `set-${name}`, note)
    return row
}

function addNote(row, described, id, text) {
    row.append(el('p', { className: 'set-note', id: `${id}-note`, textContent: text }))
    described.setAttribute('aria-describedby', `${id}-note`)
}

function sync() { panel?.querySelectorAll('input').forEach(i => i.sync()) }

function build() {
    const reset = el('button', { type: 'button', className: 'btn btn-credits', id: 'btn-settings-reset', textContent: 'RESET TO DEFAULTS' })
    reset.addEventListener('click', () => { resetSettings(SHOWN); write('heartbeat', PREFS[0]) })
    const back = el('button', { type: 'button', className: 'btn btn-host', id: 'btn-settings-close', textContent: 'BACK' })
    back.addEventListener('click', closeSettings)
    box = el('div', { className: 'credits-box settings-box', tabIndex: -1 },
        el('h2', { id: 'settings-title', className: 'credits-title', textContent: 'SETTINGS' }),
        rangeRow(RANGES[0]), checkRow('invertY', 'Invert up and down'), rangeRow(RANGES[1]), rangeRow(RANGES[2]),
        ...CHOICES.map(choiceRow),
        el('div', { className: 'set-buttons' }, reset, back))
    panel = el('div', { id: 'settings-panel', className: 'hidden' }, box)
    panel.setAttribute('role', 'dialog')
    panel.setAttribute('aria-modal', 'true')
    panel.setAttribute('aria-labelledby', 'settings-title')
    // A click beside the box closes, but not the end of a slider drag that left the box
    panel.addEventListener('pointerdown', e => { pressedOutside = e.target === panel })
    panel.addEventListener('click', e => { if (e.target === panel && pressedOutside) closeSettings() })
    document.body.appendChild(panel)
}

// On window, before every other key handler: nothing reaches the game while the panel is open. The browser's own
// handling (arrows on a slider, Space on a button, Tab) still happens.
function onKey(e) {
    if (!open) return
    e.stopPropagation()
    if (e.key === 'Escape') { e.preventDefault(); return closeSettings() }
    if (e.key !== 'Tab') return
    const stops = [...box.querySelectorAll('input, button')].filter(i => i.type !== 'radio' || i.checked)
    const at = stops.indexOf(document.activeElement)
    if (e.shiftKey ? at <= 0 : at === stops.length - 1) { e.preventDefault(); stops.at(e.shiftKey ? -1 : 0).focus() }
}

/** onClose runs after the panel is gone (the help overlay takes the mouse back there). */
export function openSettings({ onClose = null } = {}) {
    if (open) return
    if (!panel) build()
    open = true
    onCloseCb = onClose
    opener = document.activeElement
    sync()
    panel.classList.remove('hidden')
    document.body.classList.add('info-open')     // the game does not take the mouse while this is set (player.js)
    box.scrollTop = 0
    box.focus({ preventScroll: true })
}

export function closeSettings() {
    if (!open) return
    open = false
    panel.classList.add('hidden')
    document.body.classList.remove('info-open')
    if (opener?.isConnected) opener.focus?.({ preventScroll: true })
    onCloseCb?.()
}

export function settingsOpen() { return open }

export function setupSettingsPanel() {
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('heart-pref', sync)
    onSetting(sync)
    document.getElementById('btn-settings')?.addEventListener('click', () => openSettings())
}
