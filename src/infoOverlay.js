// src/infoOverlay.js — help overlay: how to win, controls for this device, abilities.
// Opened with I (or Esc to close), the small "i" button on phones, or the Back/View button on a controller.
// The match goes on underneath. Numbers come from the rules object the game passes in (setRules), never typed here.

import PUBLIC from '../shared/rules-public.json'
import { PHASE_DURATION, PHASE_COOLDOWN } from './player.js'
import { FULL_MS, REST_MS } from './steady.js'
import { getHeartPref, setHeartPref, PREFS } from './heartSound.js'
import { openSettings, closeSettings, settingsOpen } from './settingsPanel.js'

// every number the texts show: the public rules (one JSON file, read by server/match.cjs too), and the client constants of phase and steady heart
const rules = {
    exitOpenMin: PUBLIC.exit.openAfterMs / 60000,
    exitCalmCount: PUBLIC.exit.openCalmedCount,
    decoys: PUBLIC.decoy.count,
    decoyHearSec: PUBLIC.decoy.heardMs / 1000,
    phaseSec: PHASE_DURATION,
    phaseCooldownSec: PHASE_COOLDOWN,
    steadyFullSec: FULL_MS / 1000,
    steadyRestSec: REST_MS / 1000,
    netRangeM: PUBLIC.net.rangeM,
    netCooldownSec: PUBLIC.net.cooldownMs / 1000,
    pulseRangeM: PUBLIC.pulse.rangeM,
    loudFloorM: PUBLIC.floor.loudRangeM,
    pulseFearMin: PUBLIC.pulse.fearMin,
}

const TABS = ['prey', 'hunter']
let overlay = null, body = null, btn = null
let role = null, open = false, activeTab = 'prey'
let onOpenCb = null, onCloseCb = null, wasLocked = false, padBack = false, padA = false, rafId = 0

const isTyping = e => e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT')
// a missing number is an error, not a dash: the page error check catches it
const n = (v, suffix = '') => { if (v === undefined || v === null) throw new Error('help: number missing'); return `${v}${suffix}` }

// the device in use: a controller that was pressed last, touch, or keyboard
function device() {
    if (document.body.classList.contains('pad-on')) return 'controller'
    if (document.body.classList.contains('touch-ui')) return 'touch'
    return 'keyboard'
}

const CONTROLS = {
    keyboard: 'WASD move · mouse look · Space jump · Shift dash · Q phase shift · E hide in locker · V talk (voice) · I help',
    touch: 'Left stick move · right side look · ▲ jump · DASH · ⚡ phase · E hide · 🎙 talk · ⓘ help',
    controller: 'Left stick move · right stick look · A jump · Back / View help',
}

function sections(tab) {
    const r = rules
    if (tab === 'prey') return {
        win: [
            `The exit opens at ${n(r.exitOpenMin, ' min')} into the match, or sooner once ${n(r.exitCalmCount)} monitors are calmed.`,
            `Reach the exit once it is open and stay in it until you escape.`,
            `The hunter wins when every prey is caught.`,
        ],
        abilities: [
            ['Decoy', `${n(r.decoys)} per match. A thrown decoy makes a sound the hunter hears for ${n(r.decoyHearSec, ' s')}.`],
            ['Hold breath', `Hold the jump button in a locker to breathe quietly. A prey holding its breath is not picked up by the hunter's pulse.`],
            ['Phase shift', `Pass through walls for ${n(r.phaseSec, ' s')}. Ready again after ${n(r.phaseCooldownSec, ' s')}.`],
            ['Floors', `Running on metal grating, water or broken glass gives the hunter your direction within ${n(r.loudFloorM, ' m')}. Carpet and soil make your steps quiet. The map names the floor.`],
            ['Steady heart', `When your fear is high a ring appears. Three good presses in a row give ${n(r.steadyFullSec, ' s')} of calm, then the ring rests ${n(r.steadyRestSec, ' s')}.`],
        ],
    }
    return {
        win: [
            `Catch every prey before the time runs out.`,
            `Shoot a prey with the net gun to stop it.`,
            `Your pulse sense shows the direction of a frightened prey within ${n(r.pulseRangeM, ' m')}.`,
        ],
        abilities: [
            ['Net gun', `Range ${n(r.netRangeM, ' m')}. Fires again after ${n(r.netCooldownSec, ' s')}.`],
            ['Pulse sense', `Once a second, the direction of each prey above fear ${n(r.pulseFearMin)} within ${n(r.pulseRangeM, ' m')}. A decoy's sound replaces it for a few seconds.`],
            ['Loud floors', `Metal grating, water and broken glass: your pulse also points at a prey running there within ${n(r.loudFloorM, ' m')}.`],
            ['Flashlight', `Toggle with F (or the flashlight button). A lit prey is seen more easily.`],
        ],
    }
}

function render() {
    if (!body) return
    const tab = activeTab
    const s = sections(tab)
    const dev = device()
    const win = s.win.map(t => `<li>${t}</li>`).join('')
    const abil = s.abilities.map(([k, v]) => `<li><b>${k}:</b> ${v}</li>`).join('')
    body.innerHTML =
        `<h3>How to win</h3><ul class="info-win">${win}</ul>` +
        `<h3>Controls (${dev})</h3><p class="info-controls">${CONTROLS[dev]}</p>` +
        `<p class="info-controls">M hides the map.</p>` +
        `<h3>Minimap</h3><p class="info-controls">White arrow: you. Red squares: monitors to calm. Green room: open exit.</p>` +
        `<h3>Abilities</h3><ul class="info-abil">${abil}</ul>`
    overlay.querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === tab))
}

function setTab(t) { activeTab = TABS.includes(t) ? t : 'prey'; render() }

function openOverlay(tab) {
    if (open) return
    open = true
    activeTab = tab || (role === 'hunter' ? 'hunter' : 'prey')
    wasLocked = document.pointerLockElement === document.body
    if (wasLocked) document.exitPointerLock()     // the mouse can press the buttons here
    overlay.classList.remove('hidden')
    document.body.classList.add('info-open')
    render()
    overlay.querySelector('.info-close')?.focus?.()
    onOpenCb?.()                      // the game releases held keys and touches here
}

function hideOverlay() {
    open = false
    overlay.classList.add('hidden')
    document.body.classList.remove('info-open')
    onCloseCb?.()
}

function closeOverlay() {
    if (!open) return
    hideOverlay()
    takeMouse()
}

// back to the game: the mouse as it was before the help. If the browser refuses, the next click takes it (player.js)
function takeMouse() {
    if (wasLocked && role && role !== 'lobby') document.body.requestPointerLock?.()?.catch?.(() => {})
}

// the settings take the place of the help; closing them goes back to the game
function toSettings() { hideOverlay(); openSettings({ onClose: takeMouse }) }

function toggle(tab) { open ? closeOverlay() : openOverlay(tab) }

function buildDom() {
    overlay = document.createElement('div')
    overlay.id = 'info-overlay'
    overlay.className = 'hidden'
    overlay.setAttribute('role', 'dialog')
    overlay.setAttribute('aria-modal', 'true')
    overlay.setAttribute('aria-label', 'Help')
    overlay.innerHTML =
        '<div class="info-box">' +
        '<div class="info-head"><div class="info-tabs">' +
        '<button type="button" data-tab="prey">PREY</button><button type="button" data-tab="hunter">HUNTER</button>' +
        '</div><button type="button" class="info-close" aria-label="Close help">×</button></div>' +
        '<div class="info-body"></div>' +
        '<div class="info-heart" role="group" aria-label="Heartbeat"><span>Heartbeat</span>' +
        '<button type="button" data-heart="full">FULL</button><button type="button" data-heart="quiet">QUIET</button><button type="button" data-heart="off">OFF</button>' +
        '<button type="button" class="info-settings">SETTINGS</button></div>' +
        '<p class="info-foot">Press I or Esc to close · the match keeps running</p>' +
        '</div>'
    document.body.appendChild(overlay)
    body = overlay.querySelector('.info-body')
    overlay.querySelectorAll('[data-tab]').forEach(b => b.addEventListener('click', () => setTab(b.dataset.tab)))
    overlay.querySelector('.info-close').addEventListener('click', closeOverlay)
    overlay.querySelector('.info-settings').addEventListener('click', toSettings)
    window.addEventListener('heart-pref', syncHeartUi)
    overlay.querySelectorAll('[data-heart]').forEach(b => b.addEventListener('click', () => setHeart(b.dataset.heart)))
    syncHeartUi()
    btn = document.createElement('button')
    btn.id = 'info-btn'
    btn.type = 'button'
    btn.setAttribute('aria-label', 'Help (press I)')
    btn.textContent = 'i'
    btn.addEventListener('click', () => toggle())
    document.body.appendChild(btn)
    // PC: a small hint instead of the round button (the button is for touch only, see style.css)
    const hint = document.createElement('div')
    hint.id = 'info-hint'
    hint.textContent = 'I: help'
    document.body.appendChild(hint)
}

// the heartbeat setting: full, quiet (half volume) or off (no sound, no screen edge); saved; a running match follows at once
const HEART_LABEL = { full: 'FULL', quiet: 'QUIET', off: 'OFF' }
export function heartPref() { return getHeartPref() }
export function setHeart(v) {
    if (!setHeartPref(v)) return
    window.dispatchEvent(new CustomEvent('heart-pref', { detail: v }))
}
export function cycleHeart() { const i = PREFS.indexOf(getHeartPref()); setHeart(PREFS[(i + 1) % PREFS.length]) }
// the overlay buttons and the lobby button show the saved value
export function syncHeartUi() {
    const v = getHeartPref()
    overlay?.querySelectorAll('[data-heart]').forEach(b => b.classList.toggle('on', b.dataset.heart === v))
    const lb = document.getElementById('btn-heart')
    if (lb) lb.textContent = 'HEARTBEAT: ' + HEART_LABEL[v]
}

const SCROLL_KEYS = ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End']
function keepFocus(e) {
    const stops = [...overlay.querySelectorAll('button')]
    const at = stops.indexOf(document.activeElement)
    if (e.shiftKey ? at <= 0 : at === stops.length - 1 || at === -1) { e.preventDefault(); stops.at(e.shiftKey ? -1 : 0).focus() }
}

function pollPad() {
    const pads = navigator.getGamepads ? [...navigator.getGamepads()].filter(Boolean) : []
    const a = pads.some(p => p.buttons[0] && p.buttons[0].pressed)     // A: the heartbeat setting, while help is open
    if (open && a && !padA) cycleHeart()
    padA = a
    const back = pads.some(p => p.buttons[8] && p.buttons[8].pressed)   // Back / View
    if (back && !padBack) settingsOpen() ? closeSettings() : toggle()
    padBack = back
    rafId = requestAnimationFrame(pollPad)
}

/**
 * setupInfoOverlay({ getRules, getRole, onOpen, onClose })
 *  - getRules(): the numbers for the texts (exitHoldSec, decoys, phaseSec, phaseCooldownSec, netCooldownSec)
 *  - getRole(): 'prey' | 'hunter' | null (lobby)
 *  - onOpen / onClose: the game releases held keys and touches on open
 */
export function setupInfoOverlay({ getRules = () => ({}), getRole = () => null, onOpen = null, onClose = null } = {}) {
    if (overlay) return
    onOpenCb = onOpen
    onCloseCb = onClose
    buildDom()
    const refresh = () => { role = getRole(); if (open) render() }
    refresh()
    document.addEventListener('keydown', e => {
        // while the help is open, game keys do not reach the player (I and Esc still work; typing is left alone)
        // Tab and the keys that press a button work inside the help
        if (open && e.code !== 'KeyI' && e.code !== 'Escape' && !isTyping(e)) {
            e.stopPropagation()
            if (e.key === 'Tab') keepFocus(e)
            else if (!((e.key === 'Enter' || e.key === ' ') && overlay.contains(document.activeElement)) && !SCROLL_KEYS.includes(e.key)) e.preventDefault()
            return
        }
        if (e.code === 'KeyI' && !e.repeat && !isTyping(e)) { e.preventDefault(); toggle(); return }
        if (e.code === 'Escape' && open) { e.preventDefault(); closeOverlay() }
    }, true)
    setInterval(refresh, 500)        // the role and rules can arrive after the first call
    rafId = requestAnimationFrame(pollPad)
}

// what the game can call: open the overlay on a role tab
export function showInfo(tab) { openOverlay(tab) }
export function hideInfo() { closeOverlay() }
export function infoOpen() { return open }
