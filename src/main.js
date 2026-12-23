// src/main.js — Bootstrap and Game Loop
import { io } from 'socket.io-client'
import { createNet } from './net.js'
import { PeerBodies } from './peers.js'
import { Engine } from './engine.js'
import { Player } from './player.js'
import { NetGun } from './netgun.js'
import { FearSystem } from './fear.js'
import { SteadyRing } from './steady.js'
import { Minimap } from './minimap.js'
import { MAPS } from './mapRuntime.js'
import { HeartSound } from './heartSound.js'
import { HUD } from './hud.js'
import { Spectate } from './spectate.js'
import { Features } from './features.js'
import { Lobby } from './lobby.js'
import { AudioSystem } from './audio.js'
import { createSoundHooks, listenerYaw, createOwnDoorGate } from './soundHooks.js'
import { createScareDirector } from './scareDirector.js'
import { dipAll } from './lampFlicker.js'
import { graphicsQuality } from './assets.js'
import { Viewmodel } from './viewmodel.js'
import { preloadAssets, startPrebuild, takeMap, listenPrebuild, prebuildFraction, discardPrebuild } from './mapPrebuild.js'
import { yieldTurn } from './mapRuntime.js'
import { VoiceChat } from './voice.js'
import * as THREE from 'three'
import * as effectsHook from './effectsHook.js'
import { matchSecondsLeft, finalAtFromExit } from './matchClock.js'
import { getSetting, onSetting } from './settings.js'
import { isCalm, onMotion } from './motion.js'
import { setupSettingsPanel } from './settingsPanel.js'

// Surface any runtime error loudly — a crashed RAF loop otherwise looks like
// "nothing works" (no shooting, no movement) with an empty screen.
window.addEventListener('error', (e) =>
    console.error('[GAME ERROR]', e.message, '@', e.filename, ':', e.lineno))
window.addEventListener('unhandledrejection', (e) =>
    console.error('[GAME PROMISE ERROR]', e.reason))

// PLAY AGAIN reloads the page; the saved seat then leads back to the same room
document.getElementById('btn-play-again')?.addEventListener('click', () => location.reload())

const socket = io(import.meta.env.VITE_BACKEND_URL || undefined)
const net = createNet({ socket, storage: sessionStorage })
const spectate = new Spectate(net)   // a player who is out watches a living prey
net.on('playerLeft', ({ id }) => peerBodies?.remove(id))

const engine = new Engine()
const hud = new HUD()
const lobby = new Lobby(net)
const audio = new AudioSystem()
const soundHooks = createSoundHooks(audio)
// The player's settings, applied at once. Look speed and invert are read in player.js, graphics in assets.js.
audio.setMasterVolume(getSetting('volume'))
onSetting((name, value) => {
    if (name === 'volume') audio.setMasterVolume(value)
    if (name === 'fov') engine._applyFov()
})
onMotion((calm) => {
    effectsHook.setReducedFlashing(calm)
    if (steadyRing) steadyRing.reducedMotion = calm
    if (heartSound) heartSound.reducedMotion = calm
})
setupSettingsPanel()
// Small scares come at a chosen moment (src/scareDirector.js), not at random ones
audio.setDirected(true)
const scares = createScareDirector({
    onHush: (on) => audio.hush(on),
    onStrike: ({ kind, angle, dist, lamps }) => { audio.playScareAt(kind, angle, dist); if (lamps) dipAll(performance.now() / 1000) },
})
net.on('chaseStart', () => scares.chase(true))
net.on('chaseEnd', () => scares.chase(false))
const features = new Features(net, { audio, engine, hud })   // decoy, breath in a locker, blackout
features.bind()
// a blackout in the room we stand in: our lamps die, heard where we are
net.on('blackout', ({ room }) => { if (room && engine.findRoomContaining(player.position) === room) soundHooks.event('powerdown', player.position.x, player.position.z) })
const _camDir = new THREE.Vector3()        // the camera's forward direction, for the listener yaw
const ownDoor = createOwnDoorGate()                // our own door presses; the server echo of one is skipped
const voice = new VoiceChat(socket, audio)
// the mic setting: off = the page never opens the microphone, and phones show no talk button
const syncMic = () => {
    voice.setMicEnabled(getSetting('mic') !== 'off')
    document.getElementById('m-ptt')?.classList.toggle('hidden', getSetting('mic') === 'off')
}
syncMic()
onSetting((name) => { if (name === 'mic') syncMic() })
voice.mayAskMic = () => lobby.micExplained()
voice.talkHint = () => touchUi ? 'HOLD 🎙 TO TALK' : '🎙 HOLD V TO TALK'

// Graphics context lost: show a short notice and pause the loop and input until restored
let contextLost = false
let loopStarted = false
const ctxNotice = document.createElement('div')
ctxNotice.textContent = 'Graphics reset, restoring…'
ctxNotice.style.cssText = 'position:fixed;left:0;right:0;bottom:12%;text-align:center;color:#fff;background:rgba(0,0,0,.75);font:600 18px system-ui,sans-serif;padding:12px;z-index:9999;pointer-events:none;display:none'
document.body.appendChild(ctxNotice)
engine.onContextLost = () => {
    contextLost = true
    releaseTouchState()
    ctxNotice.style.display = 'block'
}
engine.onContextRestored = () => {
    contextLost = false
    ctxNotice.style.display = 'none'
}

// Debug handle for field diagnosis + automated tests (read-only inspection)
window.__bh = { socket, net, THREE, engine, audio, voice, get player() { return player }, get fear() { return fearSystem }, get steady() { return steadyRing }, get netGun() { return netGun }, get peerBodies() { return peerBodies }, get viewmodel() { return viewmodel }, get fearSystem() { return fearSystem }, get mobileSetup() { return setupMobileControls } }

let player = null
let netGun = null
let viewmodel = null
let fearSystem = null
let minimap = null      // the building plan under the timer (M hides it)
let steadyRing = null   // the prey's steady ring, see src/steady.js
let heartSound = null   // the heart as quiet sound and a soft screen edge, see src/heartSound.js
let role = 'prey'
let peers = []         // { id, role } from server
let trackedPeerId = null          // whose body player.peerMesh is (the first other player shown)
let peerBodies = null             // one body per other player (peers.js)
const peerPositions = new Map()   // socketId → latest peerMove payload (for per-peer voice)
let gameRunning = false
let serverLive = false      // the server has started the clock (matchLive)
let introDone = false       // the controls briefing has been dismissed
let gameStartedAt = 0
let elapsed = 0
// Match clock: real time since the match started (the gameStart event), so every client agrees
// whatever its frame rate or hidden time. Movement keeps the capped dt; the clock and cooldowns do not.
let matchStartMs = 0
let lastRealMs = 0
let extractionEmergencyTriggered = false

// Cached DOM references — never re-query these in the game loop
const gameCanvasEl     = document.getElementById('game-canvas')
const interactPromptEl = document.getElementById('interact-prompt')
const extractHudEl     = document.getElementById('extraction-hud')
const extractFillEl    = document.getElementById('extraction-fill')

const CATCH_DISTANCE = 1.8
const CATCH_FOV = 0.7
const JUMPSCARE_DISTANCE = 2.4
const JUMPSCARE_COOLDOWN = 18

let extractionTimer = 0
const EXTRACTION_REQUIRED = 5
let finalMinuteTriggered = false
const matchStats = { maxBPM: 0, maxFear: 0 }
const statsFor = () => ({ time: elapsed, maxBPM: matchStats.maxBPM, maxFear: matchStats.maxFear })

// Peer state mirrored from socket
let peerFear = 0
let peerBPM  = 75
// Motion per player (socket id): speed is smoothed from that player's own position changes
const peerTrack = new Map()   // id → { x, z, t, speed, yaw }
const _hunterToPrey = new THREE.Vector3()
function trackPeerSpeed(data) {
    const now = performance.now()
    const p = peerTrack.get(data.id)
    if (!p) { peerTrack.set(data.id, { x: data.x, z: data.z, t: now, speed: 0, yaw: data.ry ?? 0 }); return }
    const dt = (now - p.t) / 1000
    if (dt > 0.005) p.speed += (Math.hypot(data.x - p.x, data.z - p.z) / dt - p.speed) * 0.3
    p.x = data.x
    p.z = data.z
    p.t = now
    p.yaw = data.ry ?? p.yaw
}
// The player whose position player.peerPosition holds (set by the same peerMove)
const trackedPeer = () => (trackedPeerId === null ? null : peerTrack.get(trackedPeerId) ?? null)

const doorPromptPos  = new THREE.Vector3()
const doorPromptDir  = new THREE.Vector3()
const _catchToPrey   = new THREE.Vector3()
const _catchFacing   = new THREE.Vector3()
let jumpscareCooldown = 0

// E (interact), F (flashlight), V (hold-to-talk) — key edge/hold handlers
let eKeyPressed = false
let fKeyPressed = false
document.addEventListener('keydown', (e) => {
    if (e.repeat) return
    if (e.code === 'KeyE') eKeyPressed = true
    if (e.code === 'KeyF') fKeyPressed = true
    if (e.code === 'KeyV') voice.pttHeld(true)
})
document.addEventListener('keyup', (e) => {
    if (e.code === 'KeyV') voice.pttHeld(false)
})

// Autoplay policy: browsers only guarantee a running AudioContext when it is
// created/resumed INSIDE a real click. The lobby buttons are clicks every
// player necessarily makes before the game starts — unlock audio right there.
const unlockAudioFromGesture = () => {
    audio.init()
    voice.unlockAudio()
}
for (const id of ['btn-host', 'btn-join', 'btn-start-game']) {
    document.getElementById(id)?.addEventListener('click', unlockAudioFromGesture)
}
document.getElementById('ui-overlay')?.addEventListener('click', unlockAudioFromGesture, { once: true })   // a guest who came by link presses none of those

voice.onPanicCue = (_fromId, type = 'panic') => {
    const dist = player ? player.getPeerDistance() : Infinity
    if (dist > 22) return
    hud.showVoicePanicPulse()
    audio.playVoicePanicCue()
    if (player) player.triggerShake(type === 'breathing' ? 0.018 : 0.035)
}

// ─── INPUT MODE: whichever input was used last. Touchscreen laptops have both ───
let touchUi = false
let gameStarted = false
const syncMobileControls = () =>
    document.getElementById('mobile-controls')?.classList.toggle('hidden', !(touchUi && gameStarted))

function setTouchUi(on) {
    if (on === touchUi) return
    touchUi = on
    document.body.classList.toggle('touch-ui', on)
    syncMobileControls()
    if (on) requestWakeLock()
}
window.addEventListener('pointerdown', e => setTouchUi(e.pointerType === 'touch'), true)
window.addEventListener('pointermove', e => { if (e.pointerType === 'mouse' && (e.movementX || e.movementY)) setTouchUi(false) })
// A key switches touch wording off only where a mouse-like pointer exists (laptops). On a device without hover
// (phones, tablets) the on-screen keyboard also sends keys, so only a game key during a match counts.
const noHover = matchMedia('(hover: none)')
const GAME_KEYS = ['KeyW', 'KeyA', 'KeyS', 'KeyD']
window.addEventListener('keydown', e => {
    if (!noHover.matches) return setTouchUi(false)
    if (gameStarted && GAME_KEYS.includes(e.code)) setTouchUi(false)
})
setTouchUi(matchMedia('(pointer: coarse)').matches)   // phones start on touch until a mouse is used

// Keep the screen awake on phones during a match
let wakeLock = null
async function requestWakeLock() {
    if (!gameStarted || !touchUi || wakeLock || !('wakeLock' in navigator)) return
    if (document.visibilityState !== 'visible') return
    try {
        wakeLock = await navigator.wakeLock.request('screen')
        wakeLock.addEventListener('release', () => { wakeLock = null })
    } catch (err) { console.warn('[WakeLock]', err.message) }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') requestWakeLock() })
document.addEventListener('visibilitychange', () => { if (!document.hidden) net.resync() })

// Loading bar: the layout agent's hud helpers when present, else the old lobby bar
function setLoading(pct) {
    if (typeof hud.showLoading === 'function') return hud.showLoading(pct)
    const bar = document.getElementById('loading-bar')
    const txt = document.getElementById('loading-pct')
    if (bar) bar.style.display = 'block'
    if (txt) txt.textContent = `${pct}%`
}
function clearLoading() {
    if (typeof hud.hideLoading === 'function') return hud.hideLoading()
    const bar = document.getElementById('loading-bar')
    if (bar) bar.style.display = 'none'
}

// Every touch control registers here so a lost finger can be released
const touchZones = []
function releaseWakeLock() {
    const lock = wakeLock
    wakeLock = null
    lock?.release?.()
}
// Match over (any end): stop the touch controls and input, release the screen lock
function endMatchUi() {
    gameStarted = false
    releaseTouchState()
    releaseWakeLock()
    syncMobileControls()
}
function releaseTouchState() {
    for (const z of touchZones) z.reset()
    voice.pttHeld(false)   // V let go outside the window is never heard: do not keep sending
    player?.releaseInputs()
}
window.addEventListener('blur', releaseTouchState)
window.addEventListener('pagehide', releaseTouchState)
document.addEventListener('visibilitychange', () => { if (document.hidden) releaseTouchState() })

// One finger per zone, tracked by identifier. A finger is lost when it is no longer in
// e.touches, which also covers a missed touchend. touchcancel counts as cancelled
function makeTouchZone(el, { onStart, onMove, onEnd }) {
    let id = -1
    const find = list => { for (const t of list) if (t.identifier === id) return t; return null }
    const zone = {
        reset() { if (id === -1) return; id = -1; onEnd(true) },
        move(e) { if (id === -1) return false; const t = find(e.changedTouches); if (t) onMove(t); return true },
        end(e) {
            if (id === -1 || find(e.touches)) return
            id = -1
            onEnd(e.type === 'touchcancel')
        },
    }
    el?.addEventListener('touchstart', e => {
        e.preventDefault()
        if (id !== -1) return
        const t = e.changedTouches[0]
        id = t.identifier
        onStart(t)
    }, { passive: false })
    touchZones.push(zone)
    return zone
}

// ─── GAME START ───
// The map was built in the lobby (mapPrebuild.js). START takes it, sets up the engine (in steps), draws the first frame,
// then reports "ready" to the server. The match clock and the controls start with the server's "matchLive".
let loadShown = 0
function showLoadBar(pct) {
    const v = Math.max(loadShown, Math.min(100, Math.round(pct)))   // the bar never goes back
    loadShown = v
    setLoading(v)
}

// A lost connection rejoins with the same page: the world is already up, so only report ready again.
let worldUp = false

function showLoadFailed(err) {
    console.error('[load] failed', err)
    clearLoading()
    if (document.getElementById('load-failed')) return
    const box = document.createElement('div')
    box.id = 'load-failed'
    box.setAttribute('role', 'alert')
    box.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;background:#000;color:#eee;font:16px sans-serif;z-index:9999;padding:24px;text-align:center'
    const msg = document.createElement('div')
    msg.textContent = 'The map could not be loaded. Reload the page to try again.'
    const btn = document.createElement('button')
    btn.textContent = 'Reload'
    btn.style.cssText = 'font:inherit;padding:10px 22px'
    btn.addEventListener('click', () => location.reload())
    box.append(msg, btn)
    document.body.appendChild(box)
}

lobby.onMapKnown = (mapId) => { soundHooks.setMap(mapId); startPrebuild(mapId) }   // builds now; a host change stops and discards the old build
preloadAssets().catch(() => {})

net.on('lobbyUpdate', () => voice.prepare())   // sent to the host and to everyone who joins

lobby.onGameStart = async (assignedRole, assignedPeers, ownId) => {
    role = assignedRole
    peers = assignedPeers  // array of { id, role }
    // the frame loop runs from here, so the HUD clock and readouts are right while the map loads; the game itself waits for gameRunning
    if (!loopStarted) { loopStarted = true; gameLoop() }

    audio.init()
    audio.startAmbientDrone()

    voice.start(role, peers, ownId)

    if (worldUp) { socket.emit('ready', {}); return }   // rejoin on the same page

    resetMatchEvents()
    serverLive = net.match.startedAt !== null   // true when the page was reloaded during a live match
    lastRealMs = performance.now()
    gameStartedAt = performance.now()
    loadShown = 0
    showLoadBar(0)

    listenPrebuild((p) => showLoadBar(10 + 80 * prebuildFraction(p)))
    let assetManager, prebuilt
    try {
        assetManager = await preloadAssets()
        showLoadBar(10)
        prebuilt = await takeMap(net.match.map)
    } catch (err) {
        listenPrebuild(null)
        return showLoadFailed(err)
    }
    listenPrebuild(null)
    showLoadBar(90)

    engine.onLoadComplete = finishLoad
    try {
        await engine.init(gameCanvasEl, assetManager, net.match.map, prebuilt)
    } catch (err) {
        return showLoadFailed(err)
    }
    worldUp = true
    showLoadBar(98)
}

// called once the first frame can be drawn
async function finishLoad() {
    showLoadBar(100)
        player = new Player(engine.camera, engine)

        // the server's spawn point (spawned message), else the map's
        const you = net.match.you
        const spawn = you && you.x !== undefined
            ? new THREE.Vector3(you.x, 1.7, you.z)
            : role === 'hunter' ? engine.mapData?.spawnHunter : engine.mapData?.spawnPrey
        player.setRole(role, spawn)
        engine.setRole(role)
        await yieldTurn()

        // effects: ?fx=0 turns them all off, ?fx=veins,net keeps only those (to find faults). Failure is safe: see effectsHook.js
        const fxq = effectsHook.parseFxParam(location.search)
        if (!fxq.off) {
            try {
                effectsHook.attach(engine, engine.mapData, graphicsQuality(), isCalm())
                effectsHook.applyOnly(fxq.only)
            } catch (e) { console.error('[fx] attach failed, effects are off:', e) }
        }

        await yieldTurn()
        // 1v1: whichever peer exists has the opposite role — track it so the
        // prey can hide the hunter's body when their flashlight is off.
        player.peerRole = peers[0]?.role ?? null
        trackedPeerId = peers[0]?.id ?? null
        peerBodies = new PeerBodies(engine.scene, player)
        peerBodies.warm()

        await yieldTurn()
        fearSystem = new FearSystem()
        // the prey's steady ring (R / tap the heart / Y); the heard beat follows the server's beat
        if (role === 'prey') {
            steadyRing?.unmount()
            const reducedMotion = isCalm()
            steadyRing = new SteadyRing({ fear: fearSystem, send: (_t, d) => net.steady(d), reducedMotion, storage: localStorage })
            steadyRing.mount(document, document.getElementById('hud-bpm'))
            heartSound = new HeartSound({ audio, reducedMotion })   // pref from localStorage
            heartSound.mount(document)
            audio.setServerBeat(true)
        }
        viewmodel = new Viewmodel(engine.camera, role)

        await yieldTurn()
        if (role === 'hunter') {
            netGun = new NetGun(engine.camera, engine, net, audio)
            netGun.viewmodel = viewmodel   // recoil on fire (Viewmodel.fireRecoil)
            netGun.setStunCheck(() => !!player && player.stunTimer > 0)   // stunned hunter cannot shoot
            netGun.setBody(() => player && { x: player.position.x, z: player.position.z, ry: wrapAngle(player.euler.y), up: Math.max(0, player.position.y - 1.7) })
            netGun.setPeerPlayerId(trackedPeerId)   // the prey the shared mesh shows, stamped on each hit
            // Set all prey meshes for hitscan targeting
            netGun.setPreyMeshes([])
        }
        // every shader of the match is compiled before the loading screen goes away (see Engine.compileAll)
        await engine.compileAll()
        // one picture is drawn behind the loading screen: it sends the map to the graphics card, else the first frame of play does
        engine.updateOcclusion(player.position, engine.findRoomContaining(player.position))
        engine.render(engine.scene, engine.camera)
        clearLoading()

        // Phase / hide hooks → visuals
        player.onPhaseStart = (from) => {
            net.phase(from)
            if (gameCanvasEl) gameCanvasEl.classList.add('phase-active')
            if (viewmodel) viewmodel.setOpacity(0.3)
            audio.playFootstep(0.6)
        }
        player.onPhaseEnd = () => {
            if (gameCanvasEl) gameCanvasEl.classList.remove('phase-active')
            if (viewmodel) viewmodel.setOpacity(1.0)
        }
        player.onPhaseDenied = (reason) => {
            player.triggerShake(0.04)
            if (reason === 'nothing') lobby._notice('NOTHING BEHIND THIS WALL', 1800)
            else if (reason === 'space') lobby._notice('NO FREE SPACE BEHIND THIS WALL', 1800)
        }
        player.onHideEnter = () => {
            soundHooks.event('locker', player.position.x, player.position.z)
            if (viewmodel) viewmodel.setOpacity(0)
        }
        player.onHideExit  = () => {
            if (viewmodel) viewmodel.setOpacity(1.0)
        }

        await yieldTurn()
        hud.start(role)
        minimap ??= new Minimap(document.getElementById('hud-topleft'))
        minimap.setMap(MAPS[engine.mapData?.mapId] ?? MAPS.hospital)
        hud.setFlashlightStatus(engine.flashlightOn)
        setupMobileControls()
        gameStarted = true
        syncMobileControls()
        requestWakeLock()
        showControlsIntro(role)  // shows 3-second briefing then sets gameRunning = true

    // The match already runs (page reloaded during a match, or loading took longer than the server waits)
    if (serverLive) {
        matchStartMs = performance.now() - Math.max(0, net.serverNow() - net.match.startedAt)
        if (net.match.you) restoreYou(net.match.you)
    }
    socket.emit('ready', {})   // the server starts the match clock when every player is ready (or after 15 s)
}

// the server's start: the match clock and the controls run from here
// matchLive { at } from the server. At a normal start the elapsed time is 0. After a rejoin during a live match the server
// sends { at, you }: the clock resumes from the real start, and the player is put back where the server has them.
net.on('matchLive', (d) => {
    scares.reset()
    serverLive = true
    const elapsed = d && typeof d.at === 'number' ? Math.max(0, net.serverNow() - d.at) : 0
    matchStartMs = performance.now() - elapsed
    lastRealMs = performance.now()
    if (introDone) gameRunning = true
    if (d && d.you) restoreYou(d.you)
})

// The server's word is final: a phase it refuses is taken back
net.on('denied', (d) => {
    if (d && d.action === 'phase') player?.phaseRefused(d.reason, net.match.you?.phaseReadyInMs ?? 0)
})

// The server's own state for this player (the matchLive snapshot): position, facing, health, stamina, stun, fear, locker.
function restoreYou(you) {
    if (!player) return
    if (typeof you.x === 'number' && typeof you.z === 'number') { player.position.x = you.x; player.position.z = you.z }
    player.position.y = 1.7 + (typeof you.lift === 'number' ? you.lift / 100 : 0)   // lift is in cm above the floor
    if (typeof you.ry === 'number') player.euler.y = you.ry
    player.camera.quaternion.setFromEuler(player.euler)
    player.camera.position.copy(player.position)
    if (typeof you.hp === 'number') { player.hp = you.hp; hud.setHP?.(you.hp) }
    if (typeof you.stamina === 'number') player.stamina = you.stamina
    if (typeof you.phaseReadyInMs === 'number') player.phaseCooldown = you.phaseReadyInMs / 1000
    if (typeof you.stunned === 'boolean') player.stunTimer = you.stunned ? 2 : 0
    if (typeof you.fear === 'number' && fearSystem) fearSystem.currentFear = you.fear
    // hidden: the locker key from the server; the view loop does the same each frame
    if (you.hidden && !player.isHiding) { const locker = engine.lockers.find((l) => l.key === you.hidden); if (locker) player.enterHide(locker) }
}

// Other players: one body each, from net (server positions, smoothed)
// a player who left stays in the roster as 'left'; no body is built for them
const otherIds = () => [...net.match.players.values()].filter((p) => p.id !== net.match.pid && p.status !== 'left').map((p) => p.id)
const isOut = (id) => ['dead', 'escaped'].includes(net.match.players.get(id)?.status)
const roleOfPeer = (id) => net.match.players.get(id)?.role ?? (id === net.match.hunterId ? 'hunter' : 'prey')
function updatePeersFromNet() {
    if (!player || !peerBodies) return
    let shown = null
    const before = peerBodies.bodies.size
    for (const id of otherIds()) {
        // caught or escaped: no body stays standing in the map (the server still sends its last place)
        const pose = isOut(id) ? null : net.peerPose(id)
        const b = peerBodies.bodyFor(id, roleOfPeer(id))
        if (b) peerBodies.place(b, pose)
        if (!pose) { peerPositions.delete(id); continue }
        peerPositions.set(id, { id, x: pose.x, y: 1.7, z: pose.z, ry: pose.ry })
        trackPeerSpeed({ id, x: pose.x, z: pose.z, ry: pose.ry })
        if (!shown && b) shown = { id, pose, group: b.group }
    }
    if (peerBodies.bodies.size !== before && netGun) netGun.setPreyMeshes(peerBodies.groups())
    if (shown) {
        trackedPeerId = shown.id
        player.peerMesh = shown.group
        player.peerPosition.set(shown.pose.x, 1.7, shown.pose.z)
        player.peerIsPhasing = !!shown.pose.phasing
        player.peerIsHiding = false
    }
}
const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a))

// ─── MATCH EVENTS (from the server, through net) ───
const myId = () => net.match.pid
let matchOver = false
let exitTimer = 0
let escapeSent = 0
let pickupSent = 0
net.on('doorChanged', ({ key, isOpen }) => {
    const own = ownDoor.echo(key)                    // our own press already played its sound
    const door = engine.doors.find(d => d.key === key)
    if (!engine.applyRemoteDoorByKey(key, isOpen)) return
    if (own) return
    if (door) soundHooks.event('door', door.position.x, door.position.z)
    else { audio.playDoorCreak(); audio.playDoorThud(0) }
})
function takeHit() {
    hud.hitFlash()
    audio.playNetHit()
    audio.playDamageTaken()
    if (player) player.triggerShake(0.12)   // the fear of a hit comes from the server's heart
}
// hp comes only from the server; a drop is the hit feedback
net.on('hp', ({ id, hp }) => {
    if (id !== myId() || !player) return
    if (hp < player.hp) { takeHit(); scares.shock() }
    player.hp = hp
    hud.setHP(hp, player.getMaxHP())
})
net.on('pickupTaken', ({ key, id }) => {
    const hp = engine.healthPickups[Number(String(key).slice(1))]
    if (hp && !hp.collected) { hp.collected = true; hp.mesh.visible = false; hp.mesh.userData.gone = true }
    if (hp) soundHooks.event('firstaid', hp.mesh.position.x, hp.mesh.position.z)
    if (id === myId()) audio.playHealthPickup()
})
net.on('pulled', ({ id, x, z }) => {
    if (id !== myId() || !player) return
    player.exitHide()
    player.position.set(x, 1.7, z)
})
// Effects from server events only: a shot that the server did not count shows nothing
const _fxPos = new THREE.Vector3()
const _fxDir = new THREE.Vector3()
const _fxUp = new THREE.Vector3()
net.on('netHit', ({ target, protected: isProtected }) => {
    peerBodies?.pose(target, 'hit')
    if (!player || spectate.active) return
    if (role === 'hunter' && !isProtected) hud.hitMarker()
    const b = target === myId() ? null : peerBodies?.bodies.get(target)
    if (b && b.group.visible) {
        _fxPos.set(b.group.position.x, b.group.position.y - 1.3, b.group.position.z)   // the middle of the low body
        _fxDir.subVectors(engine.camera.position, _fxPos).setY(0).normalize()
        effectsHook.netHit(_fxPos.clone(), _fxDir.clone(), _fxPos.clone(), 0.55)
    }
    if (isProtected) return
    const at = b ? (b.group.visible ? b.group.position : null) : target === myId() ? player.position : null
    if (at) effectsHook.blood(new THREE.Vector3(at.x, 0, at.z))
})
// Pulse sense: the server names only the direction (one of 8), never the place. On screen: up = ahead, down = behind
const PULSE_BANDS = ['front', 'front-right', 'right', 'back-right', 'back', 'back-left', 'left', 'front-left']
let pulseTurn = 0
net.on('netFired', ({ shooter }) => {
    peerBodies?.pose(shooter, 'fire')
    if (shooter === myId()) return          // our own shot: the net gun plays it
    const p = peerPositions.get(shooter)
    if (p) soundHooks.event('net', p.x, p.z)
})
// The prey's heart from the server: the fear reader keeps the smoothed bpm (only the prey gets these)
net.on('heart', (d) => { if (role === 'prey') fearSystem?.setHeart(d) })
net.on('steadyResult', (d) => { if (role === 'prey') steadyRing?.result(d) })
net.on('mine', (d) => { if (role === 'prey') fearSystem?.setMine(d) })
net.on('pulse', ({ bands }) => {
    if (role !== 'hunter' || !bands?.length) return
    const i = PULSE_BANDS.indexOf(bands[pulseTurn++ % bands.length])   // several prey: one after the other
    if (i < 0) return
    engine.camera.updateMatrixWorld()
    _fxDir.setFromMatrixColumn(engine.camera.matrixWorld, 0).multiplyScalar(Math.sin(i * Math.PI / 4))
    _fxUp.setFromMatrixColumn(engine.camera.matrixWorld, 1)
    effectsHook.pulse(_fxDir.addScaledVector(_fxUp, Math.cos(i * Math.PI / 4)), 0.8)
})
// Who ripples the wet floor: this player and the bodies that are shown
const _movers = []
function fxMovers() {
    _movers.length = 0
    if (!player) return _movers
    const { x, z } = player.position
    _movers.push({ x, z, speed: player.isMoving() ? 3 : 0 })
    if (peerBodies) for (const b of peerBodies.bodies.values()) if (b.group.visible) _movers.push({ x: b.group.position.x, z: b.group.position.z, speed: b.speed })
    return _movers
}
net.on('hunterStunned', ({ id, ms }) => { peerBodies?.pose(id, 'stunned'); if (id === myId() && player) player.stunHunter(ms / 1000) })
net.on('jumpscare', ({ hunter, prey }) => {
    scares.shock()
    peerBodies?.pose(hunter, 'grab')
    if (spectate.active) return   // no scare flash while watching
    if (hunter !== myId() && prey !== myId()) return
    audio.playJumpscareStinger()
    hud.showJumpscare(2000, Math.random() > 0.5 ? 1 : 0)
    if (player) player.shakeCamera(2.0, 0.32)
    if (hunter === myId()) {
        engine.forceFlashlightOff(2.0)
        hud.setFlashlightStatus(false)
    }
})
// The exit room is known from here on; the last 90 s run on the server clock after the exit opens
let finalAt = null
let appliedExitRoom = null
// Per-match state, cleared at each game start so a second match needs no page reload
const CALM_HINT_RANGE = 2.0   // m: the hint shows this close to an unpowered monitor in the same room
const CALM_NEEDED = 2           // monitors to calm before the exit powers up (server: openCalmedCount)
const calmHintEl = document.getElementById('calm-hint')
const calmFillEl = document.getElementById('calm-fill')
const calmCountEl = document.getElementById('calm-count')
let calmBeepAt = 0
// Monitor screens from the server (prey only; the hunter gets no monitor data), the calm hint and its beep
function updateCalmHint() {
    const monitors = net.match.monitors || []   // the screens themselves are set in syncServerHud
    document.body.classList.toggle('pad-on', !!player?._gpConnected)
    let near = null, nearD = Infinity
    if (role === 'prey' && player && !player.isHiding && !matchOver) {
        const room = engine.findRoomContaining(player.position)
        for (const m of monitors) {
            if (m.calmed || m.room !== room) continue
            const d = Math.hypot(player.position.x - m.x, player.position.z - m.z)
            if (d <= CALM_HINT_RANGE && d < nearD) { near = m; nearD = d }
        }
    }
    if (!calmHintEl) return
    calmHintEl.classList.toggle('visible', !!near)
    if (!near) { calmFillEl.style.width = '0%'; return }
    calmFillEl.style.width = `${Math.round(near.progress * 100)}%`
    calmCountEl.textContent = `${net.match.calmed} / ${CALM_NEEDED}`
    const now = performance.now()
    if (now >= calmBeepAt) {
        audio.playCalmBeep()
        calmBeepAt = now + 700 + 900 * (nearD / CALM_HINT_RANGE)   // closer: faster beeps
    }
}
function resetMatchEvents() {
    matchOver = false
    exitTimer = 0
    escapeSent = 0
    pickupSent = 0
    finalAt = null
    appliedExitRoom = null
    hud.setExtractionArrow(false)
}
net.on('exitOpened', ({ room, finalMs }) => {
    finalAt = net.serverNow() + finalMs
    engine.setExitState('open', room)
})
net.on('exitPowering', () => engine.setExitState('powering', net.match.exit.room))
net.on('playerEliminated', ({ id }) => {
    if (id === myId() && role === 'prey' && player) { player.releaseInputs(); _spawnCaughtNet(engine.camera, null) }
})
net.on('matchEnded', ({ winner, reason }) => endMatch(winner, reason))
function endMatch(winner, reason) {
    if (matchOver) return
    matchOver = true
    gameRunning = false
    spectate.leave()
    endMatchUi()
    audio.playGameOver(winner)
    hud.showGameOver(winner, statsFor(), reason)
}

let catchCheckTimer = 0
let moveEmitTimer = 0
const systemTimers = { voice: 0, bpm: 0, prompt: 0 }
let cachedPeerLineOfSight = true
const losFrom = new THREE.Vector3()
const losTo   = new THREE.Vector3()
const losDir  = new THREE.Vector3()
const _spatialFwd = new THREE.Vector3()
const _spatialUp  = new THREE.Vector3()
const _voicePeers = new Map()   // rebuilt at 10 Hz: peerId → { distance, lineOfSight, position }

function checkHunterCatch() {
    if (role !== 'hunter' || !player || matchOver || net.match.you?.stunned) return
    engine.camera.getWorldDirection(_catchFacing)
    for (const id of otherIds()) {
        const pose = isOut(id) ? null : net.peerPose(id)
        if (!pose || pose.phasing) continue
        _catchToPrey.set(pose.x - player.position.x, 0, pose.z - player.position.z)
        const dist = _catchToPrey.length()
        if (dist > 1.0 || dist === 0) continue
        _catchToPrey.multiplyScalar(1 / dist)
        if (_catchFacing.dot(_catchToPrey) >= CATCH_FOV) { net.catchPrey(id); return }
    }
}

// Prey only: is the hunter close, with line of sight, and facing us?
function hunterSeesPrey() {
    if (!player || player.isHiding || player.isPhasing) return false
    if (player.getPeerDistance() > 15 || !cachedPeerLineOfSight) return false
    _hunterToPrey.subVectors(player.position, player.peerPosition).normalize()
    const yaw = trackedPeer()?.yaw ?? 0
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw)   // hunter's facing (yaw only)
    return fx * _hunterToPrey.x + fz * _hunterToPrey.z > 0.6
}

let caughtNetOnCamera = null   // the caught net, on the camera: removed when the player watches
function _spawnCaughtNet(camera, peerMesh) {
    const netGeo = new THREE.SphereGeometry(0.65, 10, 10)
    const netMat = new THREE.MeshBasicMaterial({
        color: '#00ffcc', wireframe: true, transparent: true, opacity: 0.75,
    })
    const netMesh = new THREE.Mesh(netGeo, netMat)
    if (camera)   { netMesh.position.set(0, 0, -0.5); camera.add(netMesh); caughtNetOnCamera = netMesh }
    if (peerMesh) { netMesh.position.set(0, 0.3, 0); peerMesh.add(netMesh) }
}

// ─── CONTROLS INTRO// ─── CONTROLS INTRO (3-second role briefing before game starts) ───
function showControlsIntro(assignedRole) {
    const overlay = document.getElementById('controls-intro')
    if (!overlay) { introDone = true; gameRunning = serverLive; return }

    // Key names, or on-screen button names when the touch UI is active. Checked against player.js and main.js
    const touch = document.body.classList.contains('touch-ui')
    const DATA = {
        prey: {
            title:     'YOU ARE THE PREY',
            color:     '#00ffcc',
            obj:       'Survive until the exit opens · Hold the exit room for 5 s',
            controls: touch ? [
                ['Left stick',     'Move'],
                ['Right side',     'Look'],
                ['▲',              'Jump'],
                ['DASH',           'Dash'],
                ['⚡',             'Phase Shift'],
                ['E',              'Interact · Hide'],
            ] : [
                ['WASD / L. Stick',  'Move'],
                ['Mouse / R. Stick', 'Look'],
                ['SPACE / A',        'Jump'],
                ['SHIFT / LB',       'Dash'],
                ['E / B',            'Interact · Hide in Locker'],
                ['Q / X',            'Phase Shift'],
                ['V (hold)',         'Voice Chat'],
            ],
            abilities: [
                [touch ? '⚡ PHASE SHIFT [⚡ button]' : '⚡ PHASE SHIFT [Q / X]', 'Go through a wall that has a room behind it, or dodge a net. 1.5 s, 10 s cooldown'],
                [touch ? '🚪 HIDE [E button]' : '🚪 HIDE [E / B]',        'Conceal yourself inside lockers'],
                ['💉 HEALTH PICKUPS',      'Red syringes scattered around the map restore HP'],
            ],
        },
        hunter: {
            title:     'YOU ARE THE HUNTER',
            color:     '#ff003c',
            obj:       'Catch every Prey before time runs out',
            controls: touch ? [
                ['Left stick',     'Move'],
                ['Right side',     'Look'],
                ['▲',              'Jump'],
                ['🎯',             'Fire Net Gun'],
                ['🔦',             'Flashlight'],
                ['E',              'Interact'],
            ] : [
                ['WASD / L. Stick',    'Move'],
                ['Mouse / R. Stick',   'Look'],
                ['SPACE / A',          'Jump'],
                ['CLICK / R. Trigger', 'Fire Net Gun'],
                ['F / Y',              'Toggle Flashlight'],
                ['E / B',              'Interact'],
                ['V (hold)',           'Voice Chat'],
            ],
            abilities: [
                [touch ? '🎯 NET GUN [🎯 button]' : '🎯 NET GUN [CLICK]',     'Each net hit costs the prey 1 HP. Three hits catch them'],
                [touch ? '🔦 FLASHLIGHT [🔦 button]' : '🔦 FLASHLIGHT [F / Y]',  'Lights the dark ahead'],
                ['👁 FEAR',       'Your fear % shows top-right. Fear comes from the game, not from a camera.'],
                ['♥ STEADY',      'Prey: press R on a beat (or tap the heart, or Y) to steady your heart.'],
            ],
        },
    }

    const d = DATA[assignedRole] ?? DATA.prey

    document.getElementById('ci-role').textContent  = d.title
    document.getElementById('ci-role').style.color  = d.color
    document.getElementById('ci-objective').textContent = d.obj

    document.getElementById('ci-body').innerHTML = `
        <div><div class="ci-section-label">CONTROLS</div>
        ${d.controls.map(([k, a]) => `
            <div class="ci-row">
                <span class="ci-key">${k}</span>
                <span class="ci-action">${a}</span>
            </div>`).join('')}</div>
        <div><div class="ci-section-label">ABILITIES</div>
        ${d.abilities.map(([n, desc]) => `
            <div class="ci-ability-row">
                <div class="ci-ability-name">${n}</div>
                <div class="ci-ability-desc">${desc}</div>
            </div>`).join('')}</div>
    `

    overlay.classList.remove('hidden')

    let count = 3
    const cdownEl = document.getElementById('ci-cdown')
    let dismissed = false

    const dismiss = () => {
        if (dismissed) return
        dismissed = true
        clearInterval(iv)
        overlay.classList.add('hidden')
        introDone = true
        gameRunning = serverLive
        // Click-dismiss is a real gesture — one more chance to unlock audio
        unlockAudioFromGesture()
    }

    const iv = setInterval(() => {
        count--
        if (cdownEl) cdownEl.textContent = count
        if (count <= 0) dismiss()
    }, 1000)

    overlay.addEventListener('click', dismiss, { once: true })
}

// ─── MOBILE CONTROLS ───
let mobileBound = false
function setupMobileControls() {
    syncMobileControls()

    // Role-specific buttons, every match (the role can change between matches)
    document.getElementById('m-phase')?.classList.toggle('hidden', role !== 'prey')
    document.getElementById('m-flashlight')?.classList.toggle('hidden', role !== 'hunter')
    document.getElementById('m-fire')?.classList.toggle('hidden', role !== 'hunter')
    document.getElementById('btn-mobile-dash')?.classList.toggle('hidden', role !== 'prey')

    // Listeners and zones are registered once per page, however many matches are played
    if (mobileBound) return
    mobileBound = true

    // Only a finger a control owns is held still; scrolling elsewhere (lobby, menus) still works
    document.addEventListener('touchmove', e => {
        if (!gameStarted) return
        for (const z of touchZones) if (z.move(e)) e.preventDefault()
    }, { passive: false })
    document.addEventListener('touchend', e => { for (const z of touchZones) z.end(e) })
    document.addEventListener('touchcancel', e => { for (const z of touchZones) z.end(e) })

    // ── Left stick: analogue, with dead zone (player.setTouchMove) ──
    const joyKnob = document.getElementById('joy-left-knob')
    const JOY_R   = 52
    let joyOx = 0, joyOy = 0
    makeTouchZone(document.getElementById('joy-left-zone'), {
        onStart: t => { joyOx = t.clientX; joyOy = t.clientY },
        onMove: t => {
            const dx = t.clientX - joyOx
            const dy = t.clientY - joyOy
            const len = Math.hypot(dx, dy)
            const k = len > JOY_R ? JOY_R / len : 1
            if (joyKnob) joyKnob.style.transform = `translate(calc(-50% + ${dx * k}px), calc(-50% + ${dy * k}px))`
            player?.setTouchMove((dx * k) / JOY_R, (dy * k) / JOY_R)
        },
        onEnd: () => {
            if (joyKnob) joyKnob.style.transform = 'translate(-50%, -50%)'
            player?.setTouchMove(0, 0)
        },
    })

    // ── Right zone: look + tap-to-shoot ──
    let lx = 0, ly = 0, lookMoved = 0, lookStart = 0
    makeTouchZone(document.getElementById('look-zone'), {
        onStart: t => { lx = t.clientX; ly = t.clientY; lookMoved = 0; lookStart = Date.now() },
        onMove: t => {
            const dx = t.clientX - lx
            const dy = t.clientY - ly
            lx = t.clientX
            ly = t.clientY
            lookMoved += Math.hypot(dx, dy)
            player?.applyLookDelta(dx * 1.6, dy * 1.6)
        },
        onEnd: cancelled => {
            // Tap = shoot for hunter (< 300ms, < 20px movement). A cancelled touch never fires
            if (!cancelled && role === 'hunter' && netGun && lookMoved < 20 && Date.now() - lookStart < 300) {
                netGun.tryFireFromMobile()
            }
        },
    })

    // ── Action buttons ──
    makeTouchZone(document.getElementById('m-jump'), {
        onStart: () => { if (player) { player.keys.space = true; player.jumpBufferTimer = 0.15 } },
        onEnd:   () => { if (player) player.keys.space = false },
    })

    // Dash: the on-screen button added in index.html, prey only (Shift / LB)
    const mDash = document.getElementById('btn-mobile-dash')
    if (mDash) {
        makeTouchZone(mDash, {
            onStart: () => { if (role === 'prey') player?.setTouchDash(true) },
            onEnd:   () => player?.setTouchDash(false),
        })
    }

    // One-shot taps: no state to lose
    document.getElementById('m-interact')?.addEventListener('touchstart', e => {
        e.preventDefault(); eKeyPressed = true
    }, { passive: false })

    document.getElementById('m-flashlight')?.addEventListener('touchstart', e => {
        e.preventDefault(); fKeyPressed = true
    }, { passive: false })

    // Dedicated fire button — more reliable than tap-to-shoot on the look zone
    document.getElementById('m-fire')?.addEventListener('touchstart', e => {
        e.preventDefault()
        if (netGun) netGun.tryFireFromMobile()
    }, { passive: false })

    document.getElementById('m-phase')?.addEventListener('touchstart', e => {
        e.preventDefault(); if (player) player.tryPhase(player.lastFear)
    }, { passive: false })

    const mPtt = document.getElementById('m-ptt')
    if (mPtt) {
        syncMic()
        makeTouchZone(mPtt, {
            onStart: () => voice.pttHeld(true),
            onEnd:   () => voice.pttHeld(false),
        })
    }
}

// ─── HUD FROM THE SERVER ───
// The heart rate on the HUD: the prey's game heart, from the server. '--' until the first value, and always for the hunter.
function heartReadout() {
    return role === 'prey' && fearSystem?.getActiveSource() === 'Heart' ? fearSystem.getRealBPM() : '--'
}
// The readouts that come from the server's state: the clock, heart rate, monitors, exit, stamina and minimap. They run
// every frame, also while the loop is paused (controls intro, before the start) and while watching, so a page that was
// reloaded shows the same values as one that never reloaded. Nothing here changes the match; it only shows it.
function syncServerHud() {
    if (matchOver) return
    const ex = net.match.exit
    if (finalAt === null) finalAt = finalAtFromExit(ex, net.serverNow())   // reloaded after the exit opened: the server's end time
    hud.setClock(matchSecondsLeft({ startedAt: net.match.startedAt, serverNow: net.serverNow(), finalAt }))   // '--:--' until the start is known
    hud.setBpm(heartReadout())
    if (!gameStarted) return   // the map is still loading: the world is not there yet
    for (const m of net.match.monitors || []) engine.setMonitorState(m.key, m.calmed ? 'calmed' : m.progress > 0 ? 'calming' : 'wild', m.progress)
    if (ex.open && ex.room && appliedExitRoom !== ex.room) {   // re-applied from the match state (also after a reload, when the exitOpened event was missed)
        appliedExitRoom = ex.room
        engine.setExitState('open', appliedExitRoom)
        engine.activateExtractionEmergency(appliedExitRoom)
    }
    if (!player || spectate.active) return
    // own position; the monitors are the prey's (the server sends the hunter none), the exit once it is known
    minimap?.update({ x: player.position.x, z: player.position.z, ry: player.euler.y, room: engine.findRoomContaining(player.position), monitors: net.match.monitors || [], exitRoom: ex.room ?? null, exitOpen: !!appliedExitRoom })
    if (role === 'prey') {
        hud.setStamina(player.getStamina())
        hud.setPhaseState(player.getPhaseCooldown(), player.isPhasing, (fearSystem ? fearSystem.getFear() : 0) > 0.5, player.phaseWalk.hint === 'through')
    }
    // the exit arrow leads to the open exit; inside its room the green door is in view (the hold itself is in the loop)
    const active = role === 'prey' && ex.open
    const inExit = active && engine.findRoomContaining(player.position) === ex.room
    const exitDir = active && !inExit ? engine.getExtractionDirection(player.position) : null
    if (extractHudEl) extractHudEl.classList.toggle('hidden', !inExit)
    hud.setExtractionArrow(!!exitDir, exitDir, player.euler.y)
}

// ─── GAME LOOP ───
let _lastFrameTs = 0
function gameLoop(ts = 0) {
    requestAnimationFrame(gameLoop)
    const nowMs = performance.now()
    syncServerHud()   // every frame, in every state (see above)
    // Paused (intro, lost graphics, menus): keep the real-time reference current, so nothing jumps on resume
    if (!gameRunning || contextLost) { lastRealMs = nowMs; return }
    // Cap to ~60 fps — prevents 2× GPU load on 120/144 Hz displays with no horror benefit
    if (ts - _lastFrameTs < 14) return
    _lastFrameTs = ts

    // Movement and physics use the capped dt. The clock and cooldowns use real time, uncapped
    const dt = Math.min(engine.clock.getDelta(), 0.05)
    const realDt = (nowMs - lastRealMs) / 1000
    lastRealMs = nowMs
    elapsed = net.matchClock() / 1000
    // Out (dead or escaped): no controls, the camera is the watched prey's eyes
    const you = net.match.you
    if (role === 'prey' && you && (you.status === 'dead' || you.status === 'escaped')) {
        if (!spectate.active) {
            spectate.enter()
            if (caughtNetOnCamera) { caughtNetOnCamera.removeFromParent(); caughtNetOnCamera = null }   // no net over the watch view
        }
        // what the watched prey sees: the same frame as its own screen, driven by the prey's fear (watchYou.fear)
        const wy = net.match.watchYou
        const wf = wy && typeof wy.fear === 'number' ? wy.fear : 0
        const wbpm = 75 + 75 * wf
        spectate.update(engine.camera, dt, key => { const l = engine.lockers.find(x => x.key === key); return l ? { x: l.viewX, z: l.viewZ, ry: l.lockedYaw, locker: l } : null })
        engine.update(elapsed, wf, dt, wbpm)
        effectsHook.update(dt, { fear: wf, viewFear: wf, bpm: wbpm, phasing: false, matchProgress: Math.min(1, elapsed / 180), movers: fxMovers() })
        updatePeersFromNet()   // the other players, as the watched prey sees them
        peerBodies?.tick(dt)
        const room = engine.findRoomContaining(spectate.pos)
        if (engine._occlusionDirty || spectate.lastRoom !== room) {
            engine.updateOcclusion(spectate.pos, room)
            spectate.lastRoom = room
        }
        engine.render(engine.scene, engine.camera)
        return
    }
    spectate.leave()
    if (role === 'hunter') { peerFear = net.match.preyFear ?? 0; peerBPM = 75 + 75 * peerFear }   // the server's fear for the hunter
    if (jumpscareCooldown > 0) jumpscareCooldown = Math.max(0, jumpscareCooldown - realDt)

    // No camera: the heart rate is not measured on the device. Fear uses the other sources.
    systemTimers.bpm += dt
    if (systemTimers.bpm >= 1.0) {
        systemTimers.bpm = 0
        if (fearSystem) hud.setFearSource(fearSystem.getActiveSource())
    }
    const biometricEmotion = null

    const manualBPM = hud.getManualBPM()
    if (role === 'prey' && player) {
        fearSystem.setHunterDistance(player.getPeerDistance())
        fearSystem.setBeingSeen(hunterSeesPrey() ? 1 : 0)
        const manualOrNull = manualBPM && manualBPM !== 75 ? manualBPM : null
        fearSystem.update(dt, manualOrNull, null, null, 0)
    }
    if (steadyRing) {
        steadyRing.update(dt); steadyRing.draw()
        if (heartSound) { heartSound.update(dt, fearSystem.getFear(), steadyRing.beatFired); heartSound.draw() }
    }

    const localFear = fearSystem ? fearSystem.getFear() : 0
    const localBPM  = fearSystem ? fearSystem.getBPM() : 75
    const mods      = fearSystem ? fearSystem.getGameplayModifiers() : {}

    // Hunter's flashlight responds to PREY's biometrics
    const flashlightFear = role === 'prey' ? localFear : peerFear
    const flashlightBPM  = role === 'prey' ? localBPM  : peerBPM

    if (player) {
        const fixed = net.reconcile(player.position, dt)   // the server's correction, if any
        player.position.x = fixed.x
        player.position.z = fixed.z
        if (role === 'prey') features.update(dt)
        player.update(dt, role === 'prey' ? mods : {}, localFear, realDt)
        if (role === 'prey') player.phaseWalk.updateHint(realDt, !player.isPhasing && !player.isHiding && player.phaseCooldown <= 0)
        if (netGun) netGun.update(realDt)
        // jump height (cm above the floor) and head pitch (deg) go with the position, so others see the jump
        net.move(player.position.x, player.position.z, wrapAngle(player.euler.y), undefined,
            { lift: Math.max(0, Math.round((player.position.y - 1.7) * 100)), rx: Math.round(player.euler.x * 180 / Math.PI) })   // throttled by net
        updatePeersFromNet()
    }

    if (viewmodel && player && !player.isHiding && !player.isPhasing) {
        viewmodel.update(dt, player.isMoving(), player.isDashing)
    }

    engine.update(elapsed, flashlightFear, dt, flashlightBPM)
    if (role === 'hunter') peerBodies?.setHeartGlow(peerFear)     // the prey's heart glows with the fear the hunter sees
    peerBodies?.tick(dt)                                          // prey bodies: breathing and legs
    // Effects (no-op when off). The building answers to the prey's fear on every screen: the hunter gets the server's value
    effectsHook.update(dt, {
        fear: flashlightFear,
        viewFear: role === 'prey' ? localFear : 0,   // tunnel vision and colour drain are the prey's own
        bpm: flashlightBPM,
        phasing: !!player?.isPhasing,
        matchProgress: Math.min(1, elapsed / 180),
        movers: fxMovers(),
    })
    if (role === 'hunter') hud.setFlashlightStatus(engine.flashlightOn)

    // Occlusion culling only does visibility work on room changes or door state changes.
    if (player) {
        const currentRoom = engine.findRoomContaining(player.position)
        if (engine._occlusionDirty || player._lastOccRoomName !== currentRoom) {
            engine.updateOcclusion(player.position, currentRoom)
            player._lastOccRoomName = currentRoom
        }
    }

    // ─── Health pickup (Prey): the server applies it ───
    pickupSent += dt
    if (role === 'prey' && player && player.getHP() < player.getMaxHP() && pickupSent >= 0.5) {
        const pickup = engine.checkHealthPickup(player.position)
        const idx = pickup ? engine.healthPickups.indexOf(pickup) : -1
        // checkHealthPickup has just marked it collected: send whenever it returned one
        if (idx !== -1) { pickupSent = 0; net.pickup('p' + idx) }
    }
    // Hide: the server says where the prey is hidden; the view follows it
    if (player && net.match.you) {
        const me = net.match.you
        if (me.hidden && !player.isHiding) {
            const locker = engine.lockers.find((l) => l.key === me.hidden)
            if (locker) player.enterHide(locker)
        } else if (!me.hidden && player.isHiding) player.exitHide()
    }

    // Audio
    const peerDist = player ? player.getPeerDistance() : Infinity
    const moving   = player ? player.isMoving() : false

    systemTimers.voice += dt
    if (systemTimers.voice >= 0.1) {
        const voiceDt = systemTimers.voice
        systemTimers.voice = 0
        cachedPeerLineOfSight = true
        if (player && player.peerPosition && peerDist < 15) {
            losFrom.copy(player.position)
            losTo.copy(player.peerPosition)
            losDir.subVectors(losTo, losFrom).normalize()
            const hit = engine.raycastCollision({ origin: losFrom, direction: losDir })
            if (hit && hit.distance < peerDist) cachedPeerLineOfSight = false
        }

        // Per-peer distance + LOS so EVERY player's voice attenuates from their
        // own position — not from whichever peer happened to move last.
        _voicePeers.clear()
        if (player) {
            for (const [pid, pp] of peerPositions) {
                losTo.set(pp.x, pp.y, pp.z)
                const d = player.position.distanceTo(losTo)
                let los = true
                if (d < 15) {
                    losFrom.copy(player.position)
                    losDir.subVectors(losTo, losFrom).normalize()
                    const hit = engine.raycastCollision({ origin: losFrom, direction: losDir })
                    if (hit && hit.distance < d) los = false
                }
                _voicePeers.set(pid, { distance: d, lineOfSight: los, position: pp })
            }
        }
        voice.update(voiceDt, _voicePeers)
        voice.applyFearDistortion(role === 'prey' ? localFear : peerFear)

        // HRTF 3D spatial audio — listener pose + per-peer speaker positions
        if (player && engine.camera) {
            engine.camera.getWorldDirection(_spatialFwd)
            _spatialUp.copy(engine.camera.up)
            voice.updateSpatialAudio(player.position, _spatialFwd, _spatialUp, _voicePeers)
        }
        hud.setMicTransmit(voice.isTransmitting())
    }
    // Real speeds drive footsteps. Peer speed decays to 0 when updates stop
    const tp = trackedPeer()
    if (tp && performance.now() - tp.t > 300) tp.speed *= 0.9
    const localSpeed = player && !player.isHiding ? Math.hypot(player.velocity.x, player.velocity.z) : 0
    const lp = engine.camera.position                       // the watch camera while watching
    const rn = engine.findRoomContaining(lp)
    const rm = rn && engine.rooms.find(q => q.name === rn)
    const exitG = engine._exitMeshes[0]
    engine.camera.getWorldDirection(_camDir)
    scares.update(dt, { fear: role === 'prey' ? localFear : 0, map: engine.mapData?.mapId, paused: spectate.active || matchOver || document.body.classList.contains('info-open') })
    soundHooks.update(dt, {
        listener: { x: lp.x, z: lp.z, yaw: listenerYaw(_camDir.x, _camDir.z) },
        room: rm ? { name: rn, w: rm.w, d: rm.h } : null,
        fear: localFear, bpm: localBPM, moving, speed: localSpeed,
        monitors: (engine.mapData?.monitors || []).map(m => ({ x: m.position.x, z: m.position.z, room: m.roomName })),
        hearts: (engine._hearts || []).map(h => ({ x: h.position.x, z: h.position.z })),
        exit: exitG ? { x: exitG.position.x, z: exitG.position.z, state: engine._exitState || 'closed' } : null,
        peers: [...peerPositions.values()].map(p => {
            const pose = net.peerPose(p.id)          // null while the server hides this player
            return { id: p.id, x: p.x, z: p.z, room: engine.findRoomContaining(p), sent: true, hidden: pose === null, phasing: !!pose?.phasing, los: _voicePeers.get(p.id)?.lineOfSight ?? true }
        }),
        preyBpm: role === 'hunter' ? peerBPM : null,   // the hunter hears the prey's heart
    })

    // Jump scares and stuns come from the server (jumpscare, hunterStunned)

    // the clock, heart rate and stamina readouts are set in syncServerHud (every frame)
    hud.update(dt, localFear)

    // Match stats for the end screen
    if (fearSystem) matchStats.maxBPM = Math.max(matchStats.maxBPM, fearSystem.getRealBPM())
    matchStats.maxFear = Math.max(matchStats.maxFear, localFear)

    // Final minute — the hospital's lighting destabilizes, timer pulses
    if (!finalMinuteTriggered && hud.timeLeft <= 60 && hud.timeLeft > 0) {
        finalMinuteTriggered = true
        engine.setTensionMode(true)
        hud.setFinalMinute()
    }

    // Fear glitch overlays — change-guarded so classList mutation only happens on transitions
    if (gameCanvasEl) {
        const fs = localFear > 0.7, fg = localFear > 0.8
        if (gameCanvasEl.classList.contains('fear-state') !== fs) gameCanvasEl.classList.toggle('fear-state', fs)
        if (gameCanvasEl.classList.contains('fear-glitch') !== fg) gameCanvasEl.classList.toggle('fear-glitch', fg)
        if (gameCanvasEl.classList.contains('high-panic')  !== fg) gameCanvasEl.classList.toggle('high-panic',  fg)
    }

    // Vignette: Prey gets BPM tunnel vision; Hunter gets weaker peer-fear radio bleed.
    hud.updatePanicVignette(role === 'prey' ? localBPM : peerBPM, role, peerFear)

    // Hunter crosshair bloom from prey's fear
    if (role === 'hunter' && netGun) hud.setCrosshairBloom(netGun.getBloom())


    // ─── Gamepad button edges (read + clear from player) ───
    if (player?.gpFlashJustPressed) {
        player.gpFlashJustPressed = false
        if (role === 'prey') steadyRing?.press()   // Y: the prey steadies (the flashlight is the hunter's)
        else fKeyPressed = true
    }
    if (player?.gpFireJustPressed) {
        player.gpFireJustPressed = false
        if (role === 'hunter' && netGun) netGun.tryFireFromMobile()
    }
    if (player?.gpInteractJustPressed) {
        player.gpInteractJustPressed = false
        eKeyPressed = true
    }

    // ─── F (flashlight) ───
    if (fKeyPressed) {
        fKeyPressed = false
        if (role === 'hunter' && player && !player.isHiding) {
            const on = engine.toggleFlashlight()
            hud.setFlashlightStatus(on)
            net.setFlashlight(on)
        }
    }

    // ─── E: door, hide or leave a locker, or pull a prey out (hunter) ───
    if (eKeyPressed && player) {
        eKeyPressed = false
        if (net.match.you?.hidden) {
            net.leaveLocker()
            audio.playDoorCreak()
        } else {
            let door = null, best = 2.5
            for (const d of engine.doors) {
                const dist = player.position.distanceTo(d.position)
                if (dist < best) { door = d; best = dist }
            }
            if (door) {
                net.doorToggle(door.key, !door.isOpen)
                ownDoor.press(door.key)
                soundHooks.event('door', door.position.x, door.position.z)
            } else {
                const locker = engine.findNearestLocker(player.position)
                if (locker && role === 'prey') net.hideInLocker(locker.key)
                else if (locker) net.pullPrey(locker.key)
            }
        }
    }

    // Door / Hide proximity prompts — throttled to ~8 Hz (pure UI, no need per-frame)
    systemTimers.prompt += dt
    if (systemTimers.prompt >= 0.12 && player) {
        systemTimers.prompt = 0
        if (interactPromptEl) {
            // the reach of E (2.5 m), and in front of the view (about 37 degrees either side, level) or right beside the player
            const viewDir = engine.camera.getWorldDirection(doorPromptDir).setY(0).normalize()
            let nearDoor = false
            for (const door of engine.doors) {
                const dist = player.position.distanceTo(door.position)
                if (dist >= 2.5) continue
                const toDoor = doorPromptPos.copy(door.position).sub(player.position).setY(0)
                if (toDoor.length() < 1 || toDoor.normalize().dot(viewDir) > 0.8) { nearDoor = true; break }
            }
            interactPromptEl.classList.toggle('visible', nearDoor && !player.isHiding)
        }
        const nearLocker = engine.findNearestLocker(player.position) !== null
        hud.setHideHint(nearLocker || player.isHiding, player.isHiding, role)
        updateCalmHint()
    }

    // ─── Exit: stand in the open exit room for 5 s (the server confirms; the bar is ours) ───
    // The exit state and the arrow are set in syncServerHud; only the hold and the escape message are here
    if (role === 'prey' && player && net.match.exit.open && !matchOver) {
        const inExit = engine.findRoomContaining(player.position) === net.match.exit.room
        exitTimer = inExit ? exitTimer + dt : 0
        escapeSent += dt
        if (inExit && escapeSent >= 0.5) { escapeSent = 0; net.escape() }
        if (extractFillEl) extractFillEl.style.width = `${Math.min(100, (exitTimer / 5) * 100)}%`
    }

    if (role === 'hunter') {
        catchCheckTimer += dt
        if (catchCheckTimer >= 0.1) {
            catchCheckTimer = 0
            checkHunterCatch()
        }
    }

    if (player) engine.updateBlobShadows(player)

    engine.render(engine.scene, engine.camera)
}
