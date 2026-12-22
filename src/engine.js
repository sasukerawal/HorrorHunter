// src/engine.js — Three.js Scene Engine (flashlight toggle, BPM-driven beam, occlusion culling, lockers, extraction emergency)
import * as THREE from 'three'
import { generateMap } from './map.js'
import { buildRuntimeMapAsync, yieldTurn } from './mapRuntime.js'
import { warmGrime } from './world/grime.js'
import { ROLE_LIGHT, DARK_UNI } from './world/buildMap.js'
import { VolumetricFlashlight } from './volumetricFlashlight.js'
import { createFlicker, flickerAt, allDipAt } from './lampFlicker.js'
import { exitDoorOf } from '../shared/exit-door.js'
import { graphicsQuality } from './assets.js'
import { createHeart, beatHeart } from './heartMesh.js'

const FLASHLIGHT_BASE_INTENSITY = 70             // high so cone interior is clearly visible
const FLASHLIGHT_BASE_ANGLE     = Math.PI / 7.2 // 25 deg half angle — matches volumetric cone
const FLASH_DECAY       = 1.2             // softer falloff than 2: near and far differ less
const FLASH_STRENGTH    = 1.0             // share of FLASHLIGHT_BASE_INTENSITY on the maps
const LIGHT_LIMIT       = 0.42            // no surface gives back more direct light than this, however pale or close it is

// The flashlight cannot burn out a surface: per pixel, direct light is compressed towards LIGHT_LIMIT. Dark surfaces are
// far below the limit and hardly change, so one strength suits a white door and a black wall in the same cone.
if (!THREE.ShaderChunk.lights_fragment_end.includes('directLimit')) {
    THREE.ShaderChunk.lights_fragment_end += `
    float directLimit = max(reflectedLight.directDiffuse.r, max(reflectedLight.directDiffuse.g, reflectedLight.directDiffuse.b));
    reflectedLight.directDiffuse /= 1.0 + directLimit / ${LIGHT_LIMIT.toFixed(3)};
`
}
const HUNTER_EXPOSURE   = 1.7             // the hunter's eyes: the beam is bright, everything else is almost black
// The hunter's surroundings outside the beam: dim but readable (mean about 15 of 255). The maps differ in wall colour, so each has its own values.
const HUNTER_DIM        = { hospital: { base: 0.18, lamps: 0.22 }, lab: { base: 0.07, lamps: 0.1 }, overgrown: { base: 0.4, lamps: 0.32 } }
const HUNTER_UNLIT      = 0.3            // unlit pictures (exit doors, first aid boxes) for the hunter: no glow in the dark
const FLASHLIGHT_BASE_DISTANCE  = 18          // clear reach of the hunter's flashlight (m)
const HUNTER_BASE_EXPOSURE      = 1.3            // raised so lit surfaces read clearly
const TUNNEL_BPM_THRESHOLD      = 100
const TUNNEL_BPM_FULL           = 160
const VENT_CROUCH_REACH = 3.0 // m in front of a vent face where prey crouch
const DOOR_RISE                 = 2.6            // a door panel rises this far when it opens
const BAKED_LIGHT_SCALE         = 0.08           // ambient/hemi/moon on the new maps: the baked light does the work
// Tone and fog that match the dev page (dev/maps.js) so game and dev views look the same.
const MAP_EXPOSURE              = 1.15
const MAP_FOG                   = 0.03
const EXIT_COLOURS              = { closed: 0x551010, powering: 0xff9a1a, open: 0x33ff66 }
// sign face tint: closed is red but not glowing, readable against the dark wall
const SIGN_COLOURS              = { closed: 0xc03030, powering: 0xffa030, open: 0x40ff70 }

// Shared canvas textures for the exit doors, built once per page (no download).
// Shared canvas textures for the exit doors, built once per page (no download).
const EXIT_OPEN_ANGLE = 1.745  // 100 degrees: the panels stand open into the room, faces toward the front
let exitTexCache = null
const WALL_FACE = 0.15   // walls are centred on the room edge, WALL_T 0.3: the room-side face is at 0.15 m
function canvasTexture(w, h, draw) {
    const c = document.createElement('canvas')
    c.width = w; c.height = h
    draw(c.getContext('2d'), w, h)
    const t = new THREE.CanvasTexture(c)
    t.colorSpace = THREE.SRGBColorSpace   // painted colours are sRGB; without this they come out lighter
    return t
}
// the lobby calls this once so START does not draw the exit-sign canvases
export function prewarmEngineTextures() { exitTextures(); warmGrime() }

function exitTextures() {
    if (exitTexCache) return exitTexCache
    // door: dark steel, a small dark window, a push bar, warning stripes along the foot.
    // The right 8 px are a pale strip: the panel's free edges map to it, so the edge catches the light.
    const door = canvasTexture(256, 512, (x, w, h) => {
        x.fillStyle = '#2b3035'; x.fillRect(0, 0, w, h)
        x.fillStyle = '#23272b'; for (let i = 0; i < w - 8; i += 32) x.fillRect(i, 0, 3, h)
        x.fillStyle = '#9aa0a6'; x.fillRect(40, 60, 128, 140)
        x.fillStyle = '#0b0f12'; x.fillRect(50, 70, 108, 120)
        // push bar: a dark bar with a light top edge, across the middle
        x.fillStyle = '#16191c'; x.fillRect(30, 250, 180, 34)
        x.fillStyle = '#d4d9de'; x.fillRect(30, 250, 180, 5)
        // warning stripes: the bottom 110 px, yellow and black, diagonal
        x.save(); x.beginPath(); x.rect(0, 402, w - 8, 110); x.clip()
        x.fillStyle = '#111111'; x.fillRect(0, 402, w, 110)
        for (let i = -120; i < w + 120; i += 48) {
            x.fillStyle = '#f0b400'; x.beginPath(); x.moveTo(i, 512); x.lineTo(i + 24, 512); x.lineTo(i + 24 + 110, 402); x.lineTo(i + 110, 402); x.closePath(); x.fill()
        }
        x.restore()
        x.fillStyle = '#c8ffd8'; x.fillRect(w - 8, 0, 8, h)
    })
    // sign: EXIT with the running figure, centred, filling about 80% of the face. Canvas 648x160 matches the box face (1.7 x 0.42).
    const SW = 648, SH = 160
    const sign = canvasTexture(SW, SH, (x, w, h) => {
        x.fillStyle = '#0d0d0d'; x.fillRect(0, 0, w, h)
        x.font = 'bold 172px Arial, sans-serif'
        const textW = x.measureText('EXIT').width
        const figH = 140, figScale = figH / 100, figW = 56 * figScale, gap = 30
        const total = figW + gap + textW
        const x0 = (w - total) / 2
        x.fillStyle = '#ffffff'; x.strokeStyle = '#ffffff'; x.lineWidth = 9 * figScale; x.lineCap = 'round'
        x.save(); x.translate(x0 - 36 * figScale, (h - figH) / 2); x.scale(figScale, figScale)
        x.beginPath(); x.arc(70, 26, 13, 0, Math.PI * 2); x.fill()
        x.beginPath(); x.moveTo(72, 44); x.lineTo(58, 78); x.stroke()
        x.beginPath(); x.moveTo(60, 52); x.lineTo(40, 66); x.moveTo(62, 52); x.lineTo(92, 60); x.stroke()
        x.beginPath(); x.moveTo(58, 78); x.lineTo(36, 112); x.moveTo(58, 78); x.lineTo(92, 104); x.stroke()
        x.restore()
        x.textBaseline = 'middle'; x.textAlign = 'left'
        x.fillText('EXIT', x0 + figW + gap, h / 2 + 4)
    })
    // labels: the state in words, 1.5 times the old size; canvas 640x96 matches the plane (1.8 x 0.27)
    const words = (t) => canvasTexture(640, 96, (x, w, h) => {
        x.fillStyle = 'rgba(0,0,0,0.7)'; x.fillRect(0, 0, w, h)
        x.fillStyle = '#ffffff'; x.font = 'bold 66px Arial, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'
        x.fillText(t, w / 2, h / 2 + 3)
    })
    const labels = { closed: words('CLOSED'), powering: words('POWERING'), open: words('OPEN') }
    // glow: a soft radial falloff for the haze (additive: black edges add nothing)
    const glow = canvasTexture(128, 128, (x, w, h) => {
        const g = x.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2)
        g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.5, 'rgba(255,255,255,0.45)'); g.addColorStop(1, 'rgba(0,0,0,0)')
        x.fillStyle = g; x.fillRect(0, 0, w, h)
    })
    // fill: the bright corridor behind the open doorway. Almost white in the middle and at the floor, pale green at the edges, never black.
    const fill = canvasTexture(128, 256, (x, w, h) => {
        x.fillStyle = '#b9e6c8'; x.fillRect(0, 0, w, h)
        const g = x.createRadialGradient(w / 2, h * 0.62, 0, w / 2, h * 0.62, w * 0.75)
        g.addColorStop(0, '#f2fbf5'); g.addColorStop(0.6, '#e4f6ea'); g.addColorStop(1, 'rgba(220,245,228,0)')
        x.fillStyle = g; x.fillRect(0, 0, w, h)
        const f = x.createLinearGradient(0, h * 0.75, 0, h)
        f.addColorStop(0, 'rgba(242,251,245,0)'); f.addColorStop(1, '#f2fbf5')
        x.fillStyle = f; x.fillRect(0, h * 0.75, w, h * 0.25)
    })
    exitTexCache = { door, sign, labels, glow, fill }
    return exitTexCache
}

export class Engine {
    constructor() {
        this.scene           = new THREE.Scene()
        this.collisionMeshes = []
        this.doors           = []      // { mesh, collider, position, isOpen, rooms }
        this.ventZones       = []
        this.renderer        = null
        this.camera          = null
        this.volumetric      = null   // VolumetricFlashlight (owns SpotLight + visible cone)
        this.flashlightOn    = false   // toggled per-role in setRole()
        this._forcedFlashlightTimer   = 0
        this._forcedFlashlightRestore = false
        this.ambientLight    = null
        this.hemisphereLight = null
        this.moonLight       = null
        this.role            = null
        this.ghostLights     = []
        this.dustPoints      = null
        this.clock           = new THREE.Clock()
        this.onLoadComplete  = null
        this._swayTime       = 0
        this._raycaster      = new THREE.Raycaster()
        this._dustPhase      = 0
        this._ghostUpdateTimer = 0
        this.mapData         = null
        this._extractionPulse = 0
        this._newMap         = false   // true when the shared map (mapRuntime) is in use
        this._exitState      = 'closed'
        this._exitMeshes     = []

        // Dynamic resolution scaling
        this._fpsFrames  = 0
        this._fpsTimer   = 0
        this._currentFPS = 60
        this._lowspec    = new URLSearchParams(window.location.search).get('lowspec') === '1'
        // lowspec: start at minimum tier; normal: start at mid tier, scale up if FPS allows.
        // Top tier is native resolution — only reached while holding 58+ fps.
        // Phones: tiers are the long side of the canvas in px (480 floor, start 720), not a fraction
        // of the screen. Lowspec changes effects, not resolution, so it does not lower a phone's start.
        // Desktop keeps the fraction tiers: lowspec starts at the bottom step.
        this._phone = (window.matchMedia?.('(pointer: coarse)').matches ?? false) || Math.min(window.innerWidth, window.innerHeight) <= 500
        if (this._phone) {
            this._pixelScales = [480, 600, 720, 960]
            this._pixelTier   = 2
        } else {
            this._pixelScales = this._lowspec ? [0.35, 0.45, 0.55] : [0.5, 0.7, 0.85, 1.0]
            this._pixelTier   = this._lowspec ? 0 : 1
        }
        this._slowSecs    = 0      // consecutive seconds below 50 fps
        this._fastSecs    = 0      // consecutive seconds above 58 fps
        this._holdSecs    = 0      // no change while this runs down after any change
        this._upBlockSecs = 0      // no step up for 30 s after a step down (stops flip-flop)

        // WebGL context loss: callbacks for the game (optional)
        this.onContextLost      = null
        this.onContextRestored  = null
        this.contextLost        = false

        // Occlusion culling
        this.rooms             = []   // [{name, x, z, w, h}]
        this.roomConnections   = new Map()  // roomName -> [{neighbor, door}]
        this._lastVisibleRoom  = null
        this._occlusionDirty   = true
        this._occlusionInitialized = false
        this._visibleRooms     = new Set()
        this._roomObjects      = new Map()    // roomName -> Object3D[]
        this._allRoomObjects   = new Set()
        this.cachedCollisionMeshes = []
        this._collisionCacheDirty  = true
        this._collisionEntriesByRoom = new Map()
        this._globalCollisionEntries = []
        this._doorStateVersion = 0
        this._collisionNearCacheRoom = null
        this._collisionNearCacheVersion = -1
        this._collisionNearCacheEntries = []

        // Lockers
        this.lockers = []

        // Health pickups
        this.healthPickups = []

        // Cheap contact shadows
        this._localBlobShadow = null
        this._peerBlobShadow  = null

        // Extraction emergency
        this._emergencyActive = false
        this._emergencyLight  = null
        this._emergencyTimer  = 0

        // Final-minute tension — multiplies room light flicker strength
        this._tensionMult = 1
    }

    /** Final minute: the whole hospital's lighting gets unstable. */
    setTensionMode(on) { this._tensionMult = on ? 1.6 : 1 }
    // The blackout: 0..1 dims every lamp of one room (its light is multiplied by 1 - dim). Set by src/features.js.
    setRoomDim(room, dim) {
        for (const { light, name } of this.mapData?.roomLights ?? []) if (name === room) light.userData.dim = dim
        // Baked light and lamp housings of the room too (one blackout at a time: a newer room wins; a zero for an old room is ignored)
        if (dim > 0) {
            const b = this.mapData?.roomBoxes?.get(room)
            if (b) { DARK_UNI.uDarkBox.value.set(b[0], b[1], b[2], b[3]); DARK_UNI.uDarkAmount.value = Math.min(1, dim); this._darkRoom = room }
        } else if (room === this._darkRoom || !this._darkRoom) {
            DARK_UNI.uDarkAmount.value = 0; this._darkRoom = null
        }
    }

    // Resolves when the first frame is ready to draw. prebuilt (optional): { holder, mapData, mapId } from mapPrebuild.js,
    // built while the lobby waited. Without it the map is built here, in slices. Steps yield (yieldTurn) between them.
    async init(canvas, assetManager = null, mapName = null, prebuilt = null) {
        const params = new URLSearchParams(window.location.search)
        this._newMap = params.get('oldmap') !== '1'
        // MSAA is cheap for this geometry on non-lowspec GPUs and kills the
        // jagged edges that the sub-native pixel ratios otherwise amplify.
        this.renderer = new THREE.WebGLRenderer({ canvas, antialias: !this._lowspec, powerPreference: 'high-performance' })
        this.renderer.setSize(window.innerWidth, window.innerHeight)
        // the shader log check reads every program's info log at compile: a production build skips it
        if (import.meta.env.PROD) this.renderer.debug.checkShaderErrors = false
        this._applyPixelTier()
        const gl = this.renderer.domElement
        gl.addEventListener('webglcontextlost', (e) => {
            e.preventDefault()          // tells the browser we will restore it
            this.contextLost = true
            console.warn('[Engine] WebGL context lost')
            if (this.onContextLost) this.onContextLost()
        })
        gl.addEventListener('webglcontextrestored', () => {
            this.contextLost = false
            this._applyPixelTier()
            this._applyFov()
            console.log('[Engine] WebGL context restored')
            if (this.onContextRestored) this.onContextRestored()
        })
        await yieldTurn()
        this.renderer.shadowMap.enabled = false
        this.renderer.setClearColor('#050505')
        this.renderer.toneMapping         = THREE.ACESFilmicToneMapping
        this.renderer.toneMappingExposure = 1.8

        this.camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.05, 200)
        this._applyFov()
        this.camera.position.set(0, 1.7, 0)
        this.scene.add(this.camera)

        // lowspec: cheaper linear fog; normal: exponential for atmospheric depth
        this.scene.fog = this._lowspec
            ? new THREE.Fog('#050505', 18, 65)
            : new THREE.FogExp2('#050505', 0.025)

        this.ambientLight = new THREE.AmbientLight('#b9d5ff', 0.6)
        this.scene.add(this.ambientLight)

        this.hemisphereLight = new THREE.HemisphereLight('#2244aa', '#3d1500', 0.8)
        this.scene.add(this.hemisphereLight)

        // The new map has its own baked light: no moon there (it added nothing visible).
        if (!this._newMap) {
            this.moonLight = new THREE.DirectionalLight('#cce0ff', 0.5)
            this.moonLight.position.set(5, 12, -5)
            this.moonLight.castShadow = false
            this.scene.add(this.moonLight)
        }

        this.volumetric = new VolumetricFlashlight(this.scene, this.camera)

        if (!this._lowspec && !this._newMap) {
            const ghostColors = ['#00ffcc', '#ff6600']
            ghostColors.forEach((color) => {
                const g = new THREE.PointLight(color, 0.4, 10)
                g.userData.baseIntensity = 0.4
                this.scene.add(g)
                this.ghostLights.push({ light: g, offset: Math.random() * Math.PI * 2 })
            })
        }

        this._addDustMotes()

        const onResize = () => {
            this._applyFov()
            this.renderer.setSize(window.innerWidth, window.innerHeight)
            this._applyPixelTier()
        }
        window.addEventListener('resize', onResize)
        window.addEventListener('orientationchange', onResize)

        // ── GENERATE MAP (pass assetManager so GLB props are placed) ──
        const mapId = params.get('map') || mapName || 'hospital'
        await yieldTurn()
        if (this._newMap && prebuilt && prebuilt.mapId === mapId) {
            this.scene.add(prebuilt.holder)      // hand-over: the built meshes join the scene in one step
            this.mapData = prebuilt.mapData
        } else if (this._newMap) {
            this.mapData = await buildRuntimeMapAsync(this.scene, { quality: graphicsQuality(), mapId })
        } else {
            this.mapData = generateMap(this.scene, this.renderer, assetManager)
        }
        for (const d of this.mapData.doors ?? []) d.baseY = d.position.y
        this.collisionMeshes = this.mapData.collisionMeshes
        this.doors           = this.mapData.doors      ?? []
        this.ventZones       = this.mapData.ventZones  ?? []
        this.lockers         = this.mapData.lockers    ?? []
        this.healthPickups   = this.mapData.healthPickups ?? []
        this.rooms           = this.mapData.rooms      ?? []
        this._roomObjects    = this.mapData.roomObjects ?? new Map()
        this._allRoomObjects = this.mapData.allRoomObjects ?? new Set()

        // Cache meshes for raycasting
        this._rebuildCollisionCache()

        // Build room connections from each door's `rooms` pair
        for (const room of this.rooms) this.roomConnections.set(room.name, [])
        for (const door of this.doors) {
            if (!door.rooms || door.rooms.length !== 2) continue
            const [a, b] = door.rooms
            this.roomConnections.get(a)?.push({ neighbor: b, door })
            this.roomConnections.get(b)?.push({ neighbor: a, door })
        }
        // A vent passage is always open: it joins its two rooms for sight and collision.
        for (const v of this.mapData?.vents ?? []) {
            this.roomConnections.get(v.a)?.push({ neighbor: v.b, door: null })
            this.roomConnections.get(v.b)?.push({ neighbor: v.a, door: null })
        }

        await yieldTurn()
        if (this._newMap) this._buildExitIndicators()
        if (this._newMap) await this._buildHearts()

        // Emergency light over the extraction zone (off until activated)
        const ec = this.mapData.extractionCenter ?? new THREE.Vector3(0, 0, 0)
        // On the new map the exit indicator is emissive; no extra light is added.
        if (!this._newMap) {
            this._emergencyLight = new THREE.PointLight('#ff2200', 0, 14, 1.6)
            this._emergencyLight.position.set(ec.x, 3.6, ec.z)
            this.scene.add(this._emergencyLight)
        }

        console.log(
            `[Engine] Map ready — ${this.collisionMeshes.length} colliders | ` +
            `${this.doors.length} doors | ${this.lockers.length} lockers | ` +
            `${this.rooms.length} rooms | ${this._allRoomObjects.size} tagged objects` +
            (this._lowspec ? ' | LOWSPEC MODE' : '')
        )

        // shaders compile before the first frame, so the first draw does not stall
        await yieldTurn()
        await this.compileAll()
        setTimeout(() => { if (this.onLoadComplete) this.onLoadComplete() }, 50)
    }

    // Every material in the scene is compiled now, hidden ones too (rooms out of view, the exit light, effects,
    // bodies): a program compiled in the middle of play is the stutter. Lights stay visible, so the light count does not change.
    async compileAll() {
        const hidden = []
        this.scene.traverse((o) => { if (!o.visible) { hidden.push(o); o.visible = true } })
        // for the target the match draws into (the effects buffer, or the screen): a program for the other one is no use
        this.fx?.warm?.()
        const back = this.renderer.getRenderTarget()
        try {
            this.renderer.setRenderTarget(this.fx?.target?.() ?? null)
            const done = this.renderer.compileAsync(this.scene, this.camera)
            this.renderer.setRenderTarget(null)
            if (!this._lowspec && this.volumetric?.fxScene) this.renderer.compile(this.volumetric.fxScene, this.camera)
            this.renderer.setRenderTarget(back)
            await done
        } finally { for (const o of hidden) o.visible = false }
    }

    _addDustMotes() {
        if (this._lowspec) return   // skip particle shader on low-end devices
        const COUNT     = 150
        const positions = new Float32Array(COUNT * 3)
        for (let i = 0; i < COUNT; i++) {
            positions[i * 3]     = (Math.random() - 0.5) * 60
            positions[i * 3 + 1] = 0.2 + Math.random() * 3.5
            positions[i * 3 + 2] = (Math.random() - 0.5) * 60
        }
        const geo = new THREE.BufferGeometry()
        geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
        const mat = new THREE.ShaderMaterial({
            uniforms: {
                uTime: { value: 0 },
                uColor: { value: new THREE.Color('#ffe8c0') },
            },
            vertexShader: `
                uniform float uTime;
                varying float vAlpha;
                void main() {
                    vec3 p = position;
                    p.y += sin(uTime * 0.5 + position.x * 1.7 + position.z * 2.1) * 0.08;
                    vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
                    gl_PointSize = clamp(60.0 / -mvPosition.z, 1.0, 3.0);
                    gl_Position = projectionMatrix * mvPosition;
                    vAlpha = 0.35 + 0.2 * sin(uTime + position.x * 0.3);
                }
            `,
            fragmentShader: `
                uniform vec3 uColor;
                varying float vAlpha;
                void main() {
                    float dist = length(gl_PointCoord - vec2(0.5));
                    if (dist > 0.5) discard;
                    float alpha = (1.0 - smoothstep(0.15, 0.5, dist)) * vAlpha;
                    gl_FragColor = vec4(uColor, alpha);
                }
            `,
            transparent: true,
            depthWrite: false,
        })
        this.dustPoints = new THREE.Points(geo, mat)
        this.dustPoints.frustumCulled = false
        this.scene.add(this.dustPoints)
    }

    // ─────────────────────────────────────────────────────────────
    // FLASHLIGHT
    // ─────────────────────────────────────────────────────────────
    get flashlight() { return this.volumetric?.light ?? null }

    toggleFlashlight() {
        if (this._forcedFlashlightTimer > 0) {
            this.setFlashlightVisible(false)
            return false
        }
        this.flashlightOn = !this.flashlightOn
        this.setFlashlightVisible(this.flashlightOn)
        return this.flashlightOn
    }

    setFlashlightVisible(visible) {
        if (visible && this._forcedFlashlightTimer > 0) visible = false
        this.flashlightOn = visible
        if (this.volumetric) this.volumetric.toggle(visible)
    }

    forceFlashlightOff(duration = 2.0) {
        this._forcedFlashlightRestore = this.flashlightOn
        this._forcedFlashlightTimer = Math.max(this._forcedFlashlightTimer, duration)
        this.setFlashlightVisible(false)
    }

    _updateForcedFlashlight(dt) {
        if (this._forcedFlashlightTimer <= 0) return
        this._forcedFlashlightTimer = Math.max(0, this._forcedFlashlightTimer - dt)
        if (this._forcedFlashlightTimer === 0) {
            const shouldRestore = this._forcedFlashlightRestore
            this._forcedFlashlightRestore = false
            if (shouldRestore) this.setFlashlightVisible(true)
        }
    }

    _createBlobShadow(radius = 0.42, opacity = 0.34) {
        const geo = new THREE.CircleGeometry(radius, 24)
        const mat = new THREE.MeshBasicMaterial({
            color: '#000000',
            transparent: true,
            opacity,
            depthWrite: false,
        })
        const mesh = new THREE.Mesh(geo, mat)
        mesh.rotation.x = -Math.PI / 2
        mesh.position.y = 0.012
        mesh.renderOrder = -5
        mesh.frustumCulled = false
        mesh.userData.nonColliding = true
        this.scene.add(mesh)
        return mesh
    }

    updateBlobShadows(player) {
        if (!player) return
        if (!this._localBlobShadow) this._localBlobShadow = this._createBlobShadow(player.role === 'prey' ? 0.32 : 0.48, 0.28)
        this._localBlobShadow.position.set(player.position.x, 0.012, player.position.z)
        this._localBlobShadow.visible = !player.isHiding

        if (!this._peerBlobShadow) this._peerBlobShadow = this._createBlobShadow(player.peerRole === 'prey' ? 0.30 : 0.46, 0.30)
        this._peerBlobShadow.position.set(player.peerPosition.x, 0.012, player.peerPosition.z)
        this._peerBlobShadow.visible = !!player.peerMesh?.visible && !player.peerIsHiding
    }

    /** Apply BPM/Fear distortion to the spotlight. Called from update(). */
    _updateFlashlight(fearLevel, bpm, dt) {
        if (!this.volumetric) return

        // Keep the shader uniforms (time, cone transform, fear-flicker) in sync every frame.
        this.volumetric.update(dt, fearLevel)

        const light = this.volumetric.light
        const fill  = this.volumetric.fill

        if (!this.flashlightOn) {
            light.intensity = 0
            fill.intensity  = 0
            return
        }

        // Tunnel-vision factor — 0 below threshold, 1 at full panic.
        const tunnel = Math.min(1, Math.max(0, (bpm - TUNNEL_BPM_THRESHOLD) / (TUNNEL_BPM_FULL - TUNNEL_BPM_THRESHOLD)))

        light.angle    = FLASHLIGHT_BASE_ANGLE * (1 - tunnel * 0.4)
        light.decay    = FLASH_DECAY
        light.distance = FLASHLIGHT_BASE_DISTANCE

        const k = this._flashTune?.k ?? FLASH_STRENGTH
        const baseInt = FLASHLIGHT_BASE_INTENSITY * (1 - tunnel * 0.25) * k
        const flicker = this.volumetric.getCurrentFlicker()
        light.intensity = baseInt * flicker
        // The dev page has no camera fill on the maps: dark corners stay dark. Fill stays for the old map.
        fill.intensity  = this._newMap ? 0 : baseInt * flicker * 0.3

        // Sway only kicks in at very high BPM (130+) and stays subtle
        if (bpm > 130) {
            const sh = Math.min(0.025, (bpm - 130) / 1200)
            this._swayTime += dt
            const t = this._swayTime
            light.target.position.x = (Math.sin(t * 6.7) * 0.6 + Math.sin(t * 11.3) * 0.4) * sh
            light.target.position.y = (Math.sin(t * 5.1 + 1.7) * 0.6 + Math.sin(t * 9.7 + 0.6) * 0.4) * sh
            light.target.position.z = -10
        } else {
            light.target.position.set(0, 0, -10)
        }
    }

    // ─────────────────────────────────────────────────────────────
    // FRAME UPDATE
    // ─────────────────────────────────────────────────────────────
    /** Heart monitor state for the prey: state is wild | calming | calmed, progress 0..1 (calming only). */
    setMonitorState(key, state, progress = 0) {
        this.mapData?.setMonitorState?.(key, state, progress)
    }

    update(elapsed, fearLevel = 0, dt = 0.016, bpm = 75) {
        this._trackFPS(dt)
        this.mapData?.tickMonitors?.(dt)
        this.mapData?.setGrowth?.(elapsed, fearLevel, bpm, this._reducedMotion)   // Overgrown spread: clock + fear, forward only
        this._updateForcedFlashlight(dt)

        // Ghost lights — update every 3rd frame to save CPU/GPU uniform uploads.
        this._ghostUpdateTimer += dt
        if (this._ghostUpdateTimer >= 0.2) {
            this._ghostUpdateTimer = 0
            this.ghostLights.forEach(({ light, offset }, i) => {
                const angle  = elapsed * (0.1 + i * 0.06) + offset
                const radius = 8 + Math.sin(elapsed * 0.25 + i) * 3
                light.position.set(
                    Math.cos(angle) * radius,
                    2 + Math.sin(elapsed * 1.8 + i),
                    Math.sin(angle) * radius
                )
            })
        }

        this._updateFlashlight(fearLevel, bpm, dt)
        for (const h of this._hearts ?? []) beatHeart(h, elapsed, fearLevel, this._reducedMotion)
        this._animateDoors(dt)
        this._updateViewCulling()

        // Powering: amber sign pulsing slowly (1.2 per second, under the 3 per second limit).
        if (this._exitState === 'powering') {
            this._exitPhase = (this._exitPhase ?? 0) + dt
            const k = 0.55 + 0.45 * Math.sin(this._exitPhase * Math.PI * 2 * 1.2)
            for (const g of this._exitMeshes) if (g.userData.state === 'powering') g.userData.sign.material.color.setHex(SIGN_COLOURS.powering).multiplyScalar(k)
        }

        // Room lights flicker at a fixed low rate; occluded rooms do not pay update cost.
        if (this.mapData?.roomLights) {
            for (const { light } of this.mapData.roomLights) {
                if (light.userData.occluded) continue
                const fs    = Math.min(1, (light.userData.flickerStrength ?? 0.5) * this._tensionMult)
                const baseI = light.userData.baseIntensity ?? 5
                const mult  = light.userData.flickerMultiplier ?? 1.0
                light.userData.flicker ??= createFlicker()
                light.intensity = baseI * mult * flickerAt(light.userData.flicker, performance.now() / 1000, fs, 7) * allDipAt(performance.now() / 1000) * (1 - (light.userData.dim ?? 0))
            }
        }

        // Health pickup bob — consolidated logic
        for (const hp of this.healthPickups) {
            if (hp.collected) continue
            hp.mesh.position.y = 0.6 + Math.sin(elapsed * 2.5 + (hp.phaseOffset ?? 0)) * 0.12
            hp.mesh.rotation.y += dt * 1.5
            if (hp.glow) hp.glow.position.y = 0.02 - hp.mesh.position.y
        }

        // Dust drift runs on the GPU; the CPU only advances one uniform.
        if (this.dustPoints) {
            this._dustPhase += dt
            this.dustPoints.rotation.y += dt * 0.004
            this.dustPoints.material.uniforms.uTime.value = this._dustPhase
        }

        // Fear desaturation (role-relative)
        const baseExposure = this._newMap ? MAP_EXPOSURE : (this.role === 'prey' ? 2.6 : HUNTER_BASE_EXPOSURE)
        // Full fear costs 15% of the light. A share, not a fixed step: the new maps have a lower base exposure
        this.renderer.toneMappingExposure = baseExposure * (1 - 0.15 * Math.min(1, Math.max(0, (fearLevel - 0.8) / 0.2)))

        // Emergency light pulse
        if (this._emergencyActive && this._emergencyLight) {
            this._emergencyTimer += dt
            const pulse = 4 + Math.sin(this._emergencyTimer * 7) * 2.5
            // One short dropout every 2 s: with the 1.1 Hz pulse this stays below 3 flashes a second
            const calm  = window.matchMedia('(prefers-reduced-motion: reduce)').matches
            const flick = !calm && this._emergencyTimer % 2 < 0.07 ? 0 : 1
            this._emergencyLight.intensity = pulse * flick
        }
    }

    // ─────────────────────────────────────────────────────────────
    // ROLE — asymmetric vision (prey bright, hunter dark + flashlight)
    // ─────────────────────────────────────────────────────────────
    _trackFPS(dt) {
        this._fpsFrames++
        this._fpsTimer += dt
        if (this._fpsTimer < 1.0) return
        this._currentFPS = this._fpsFrames / this._fpsTimer
        this._fpsFrames = 0
        this._fpsTimer = 0
        this._adaptPixelRatio()
    }

    _adaptPixelRatio() {
        const fps = this._currentFPS
        const maxTier = this._pixelScales.length - 1
        this._holdSecs = Math.max(0, this._holdSecs - 1)
        this._upBlockSecs = Math.max(0, this._upBlockSecs - 1)
        this._slowSecs = fps < 50 ? this._slowSecs + 1 : 0
        this._fastSecs = fps > 58 ? this._fastSecs + 1 : 0
        if (this._holdSecs > 0) return

        let target = this._pixelTier
        if (fps < 40 && this._slowSecs >= 1) target = Math.max(0, this._pixelTier - 2)   // drop hard, at once
        else if (this._slowSecs >= 2)         target = Math.max(0, this._pixelTier - 1)  // 2 s below 50
        else if (this._fastSecs >= 8 && this._upBlockSecs === 0) target = Math.min(maxTier, this._pixelTier + 1)  // 8 s above 58
        if (target === this._pixelTier) return

        if (target < this._pixelTier) this._upBlockSecs = 30
        this._pixelTier = target
        this._holdSecs = 3
        this._slowSecs = 0
        this._fastSecs = 0
        this._applyPixelTier()
    }

    _applyPixelTier() {
        if (!this.renderer) return
        const base = Math.min(window.devicePixelRatio || 1, 2)
        if (this._phone) {
            // Canvas long side = tier px (never under 480, never above the screen's native px)
            const longCss = Math.max(window.innerWidth, window.innerHeight) || 1
            const ratio = this._pixelScales[this._pixelTier] / longCss
            this.renderer.setPixelRatio(Math.min(base, Math.max(ratio, 480 / longCss)))
            return
        }
        this.renderer.setPixelRatio(base * this._pixelScales[this._pixelTier])
    }

    /** Vertical FOV from the screen shape. Landscape keeps 75° vertical (about 108° wide at 16:9).
     *  Portrait keeps the horizontal view near the landscape 75° and limits the vertical FOV
     *  to 90° so it does not look fisheyed. */
    _applyFov() {
        if (!this.camera) return
        const aspect = window.innerWidth / window.innerHeight
        let vfov = 75
        if (aspect < 1) {
            const halfH = Math.tan(THREE.MathUtils.degToRad(37.5))
            vfov = Math.min(90, THREE.MathUtils.radToDeg(2 * Math.atan(halfH / aspect)))
        }
        this.camera.fov = vfov
        this.camera.aspect = aspect
        this.camera.updateProjectionMatrix()
    }

    _lightScale() { return this._newMap ? BAKED_LIGHT_SCALE : 1 }

    /** New map: the same levels as dev/maps.js. Prey has the torch off (ambient 0.1, hemi 0.08);
     *  hunter has it on (ambient 0.3, hemi 0.35). Room lamps keep full strength for both roles. */
    /** Exit doors (panels and frame) and first aid boxes with their glow: drawn without light. Signs are left alone, they are goals. */
    _unlitMats() {
        const mats = new Set()
        for (const p of this.mapData?.healthPickups ?? []) p.mesh?.traverse((o) => { if (o.material?.isMeshBasicMaterial) mats.add(o.material) })
        for (const g of this._exitMeshes ?? []) for (const m of g.userData.unlit ?? []) mats.add(m)
        return mats
    }

    _setRoleMapLights(role) {
        const prey = role === 'prey'
        // the prey has no lamp: 0.2 base light (was 0.1 and 0.08), so doors, edges and furniture stay readable away from lamps
        // the hunter sees by the flashlight; everything else is dim
        const dimmed = HUNTER_DIM[this.mapData?.mapId] ?? HUNTER_DIM.hospital
        if (this.ambientLight)    this.ambientLight.intensity = prey ? 0.2 : dimmed.base
        if (this.hemisphereLight) this.hemisphereLight.intensity = prey ? 0.2 : dimmed.base
        ROLE_LIGHT.value = prey ? 1 : dimmed.lamps
        if (this.scene.fog?.density !== undefined) this.scene.fog.density = MAP_FOG
        this.renderer.toneMappingExposure = prey ? MAP_EXPOSURE : HUNTER_EXPOSURE
        // fog and unlit pictures give light of their own: dimmed for the hunter, back to normal for the prey
        const dim = (c, k) => { if (c) c.copy(c.userColor ??= c.clone()).multiplyScalar(k) }
        dim(this.scene.fog?.color, prey ? 1 : 0.2)
        if (this.scene.background?.isColor) dim(this.scene.background, prey ? 1 : 0.2)
        for (const m of this._unlitMats()) dim(m.color, prey ? 1 : HUNTER_UNLIT)
        for (const { light } of this.mapData?.roomLights ?? []) {
            if (light.userData) light.userData.flickerMultiplier = prey ? 1.0 : dimmed.lamps
        }
        this.setFlashlightVisible(!prey)
    }

    setRole(role) {
        this.role = role
        if (this._newMap) return this._setRoleMapLights(role)
        if (role === 'prey') {
            if (this.scene.fog?.density !== undefined) this.scene.fog.density = this._newMap ? MAP_FOG : 0.013
            const ls = this._lightScale()
            if (this.ambientLight)     this.ambientLight.intensity = 1.2 * ls
            if (this.hemisphereLight)  this.hemisphereLight.intensity = 1.4 * ls
            if (this.moonLight)        this.moonLight.intensity = 0.5 * ls
            for (const { light } of this.ghostLights) light.intensity = light.userData.baseIntensity ?? 0.4
            this.renderer.toneMappingExposure = this._newMap ? MAP_EXPOSURE : 2.6
            if (this.mapData?.roomLights) {
                for (const { light } of this.mapData.roomLights) {
                    if (light.userData) light.userData.flickerMultiplier = 1.2
                }
            }
            this.setFlashlightVisible(false)   // Prey starts WITHOUT flashlight
        } else {
            // Hunter — world is dark; only the flashlight cone reveals geometry.
            // Fog at 0.055 keeps distant rooms black without cutting off the 40-unit beam.
            // A hair of ambient (0.04) lets the hunter barely read surfaces right in front.
            if (this.scene.fog?.density !== undefined) this.scene.fog.density = 0.032
            const ls = this._lightScale()
            if (this.ambientLight)     this.ambientLight.intensity = 0.04 * ls
            if (this.hemisphereLight)  this.hemisphereLight.intensity = 0.0
            if (this.moonLight)        this.moonLight.intensity = 0.0
            for (const { light } of this.ghostLights) light.intensity = 0.008
            this.renderer.toneMappingExposure = this._newMap ? MAP_EXPOSURE : HUNTER_BASE_EXPOSURE
            if (this.mapData?.roomLights) {
                for (const { light } of this.mapData.roomLights) {
                    if (light.userData) light.userData.flickerMultiplier = 0.015
                }
            }
            this.setFlashlightVisible(true)    // Hunter starts WITH flashlight
        }
    }

    render(scene, camera) {
        if (this.contextLost) return   // nothing can be drawn until the browser restores it
        const scn = scene ?? this.scene
        const cam = camera ?? this.camera

        // Pass 1: scene → canvas (depth buffer stays on the default framebuffer).
        // Post hook: when an effects layer is attached (engine.fx), it draws the scene itself.
        if (this.renderHook?.()) { /* the hook drew the scene */ }
        else if (this.fx) this.fx.render()
        else { this.renderer.setRenderTarget(null); this.renderer.render(scn, cam) }

        // Pass 2: volumetric cone composited on top (additive, no depth write).
        // Skip in lowspec — SpotLight still illuminates, just no visible cone mesh.
        if (!this._lowspec && this.volumetric?.isOn()) {
            const prev = this.renderer.autoClear
            this.renderer.autoClear = false
            this.renderer.render(this.volumetric.fxScene, cam)
            this.renderer.autoClear = prev
        }
    }

    _rebuildCollisionCache() {
        this.cachedCollisionMeshes.length = 0
        this._collisionEntriesByRoom = new Map()
        this._globalCollisionEntries = []
        for (const room of this.rooms) this._collisionEntriesByRoom.set(room.name, [])
        for (const { mesh } of this.collisionMeshes) {
            if (mesh) this.cachedCollisionMeshes.push(mesh)
        }
        for (const entry of this.collisionMeshes) {
            const rooms = entry.mesh?.userData?.rooms ?? null
            if (!rooms || rooms.length === 0) {
                this._globalCollisionEntries.push(entry)
                continue
            }
            for (const roomName of rooms) {
                this._collisionEntriesByRoom.get(roomName)?.push(entry)
            }
        }
        this._collisionCacheDirty = false
        this._collisionNearCacheRoom = null
        this._collisionNearCacheVersion = -1
        this._collisionNearCacheEntries = []
    }

    markCollisionCacheDirty() {
        this._collisionCacheDirty = true
        this._collisionNearCacheRoom = null
        this._collisionNearCacheVersion = -1
    }

    getCollisionMeshList() {
        if (this._collisionCacheDirty) this._rebuildCollisionCache()
        return this.cachedCollisionMeshes
    }

    getCollisionEntriesNear(pos) {
        if (this._collisionCacheDirty) this._rebuildCollisionCache()
        const roomName = this.findRoomContaining(pos)
        if (!roomName) return this.collisionMeshes

        if (
            this._collisionNearCacheRoom === roomName &&
            this._collisionNearCacheVersion === this._doorStateVersion
        ) {
            return this._collisionNearCacheEntries
        }

        const rooms = new Set([roomName])
        const conns = this.roomConnections.get(roomName) ?? []
        for (const conn of conns) {
            if (!conn.door || conn.door.isOpen) rooms.add(conn.neighbor)
        }

        const entries = [...this._globalCollisionEntries]
        const seen = new Set(entries)
        for (const rn of rooms) {
            const list = this._collisionEntriesByRoom.get(rn) ?? []
            for (const entry of list) {
                if (seen.has(entry)) continue
                entries.push(entry)
                seen.add(entry)
            }
        }
        this._collisionNearCacheRoom = roomName
        this._collisionNearCacheVersion = this._doorStateVersion
        this._collisionNearCacheEntries = entries
        return entries
    }

    getCollisionMeshListNear(pos) {
        return this.getCollisionEntriesNear(pos).map(entry => entry.mesh)
    }

    raycastCollision(ray) {
        this._raycaster.set(ray.origin, ray.direction)
        this._raycaster.near = 0
        this._raycaster.far  = 50
        const hits = this._raycaster.intersectObjects(this.getCollisionMeshList(), true)
        return hits.length > 0 ? hits[0] : null
    }

    // ─────────────────────────────────────────────────────────────
    // INTERACTIVE DOORS
    // ─────────────────────────────────────────────────────────────
    _applyDoorState(door, isOpen) {
        if (door.isOpen === isOpen) return false
        door.isOpen = isOpen
        // The panel rises (or drops) over DOOR_RISE_SECS; the collider changes at once.
        if (door.baseY === undefined) door.baseY = door.position.y
        door.anim = { t: 0 }
        door.mesh.visible = true
        if (isOpen) {
            const idx = this.collisionMeshes.indexOf(door.collider)
            if (idx !== -1) this.collisionMeshes.splice(idx, 1)
        } else {
            if (!this.collisionMeshes.includes(door.collider)) {
                this.collisionMeshes.push(door.collider)
            }
        }
        this.markCollisionCacheDirty()
        this._doorStateVersion += 1
        this._occlusionDirty = true
        return true
    }

    tryInteractDoor(playerPos) {
        let nearest = null
        let nearestDist = Infinity
        for (const door of this.doors) {
            const d = playerPos.distanceTo(door.position)
            if (d < 2.5 && d < nearestDist) { nearest = door; nearestDist = d }
        }
        if (!nearest) return null

        this._applyDoorState(nearest, !nearest.isOpen)
        this.updateOcclusion(playerPos, this.findRoomContaining(playerPos))
        // Use world position as the network key — immune to any ordering differences.
        return { key: nearest.key ?? null, x: nearest.position.x, z: nearest.position.z, isOpen: nearest.isOpen }
    }

    // Apply a door state from the server, by the map's own door key ("a+b"). Falls back to x/z.
    applyRemoteDoorByKey(key, isOpen) {
        const door = this.doors.find(d => d.key === key)
        if (!door) return false
        const changed = this._applyDoorState(door, !!isOpen)
        if (changed) this._occlusionDirty = true
        return changed
    }

    _animateDoors(dt) {
        for (const door of this.doors) {
            const a = door.anim
            if (!a) continue
            a.t = Math.min(1, a.t + dt / 0.35)
            const k = a.t * a.t * (3 - 2 * a.t)
            const y0 = door.baseY, y1 = door.baseY + DOOR_RISE
            const from = door.isOpen ? y0 : y1, to = door.isOpen ? y1 : y0
            door.mesh.position.y = from + (to - from) * k
            if (a.t >= 1) {
                door.anim = null
                // Stay where the panel finished: up when open (hidden), down when closed (shown). No jump.
                door.mesh.position.y = door.isOpen ? y1 : y0
                door.mesh.visible = !door.isOpen
                this._occlusionDirty = true
            }
        }
    }

    // Apply a door state received from a remote peer. Immediately refreshes occlusion.
    applyRemoteDoor(x, z, isOpen) {
        const door = this.doors.find(
            d => Math.abs(d.position.x - x) < 0.5 && Math.abs(d.position.z - z) < 0.5
        )
        if (!door) return false
        const changed = this._applyDoorState(door, !!isOpen)
        if (changed) {
            // Force occlusion to run on the next game-loop iteration.
            this._occlusionDirty = true
        }
        return changed
    }

    // ─────────────────────────────────────────────────────────────
    // LOCKERS — find nearest within range
    // ─────────────────────────────────────────────────────────────
    /** Eye height the camera should aim for: prey crawl to 0.6 m inside a vent, everyone else 1.7 m.
     *  main.js/player.js lerp toward this value. */
    eyeHeightFor(role, x, z) {
        if (role === 'prey' && this._newMap && this.mapData.ventNear(x, z, VENT_CROUCH_REACH)) return 0.6
        return 1.7
    }

    /** The vent rectangle at (x, z), or null. */
    ventAt(x, z) {
        return this.mapData?.ventAt ? this.mapData.ventAt(x, z) : null
    }

    findNearestMonitor(playerPos, range = 2.5) {
        return this.mapData?.findNearestMonitor ? this.mapData.findNearestMonitor(playerPos, range) : null
    }

    /** Spawn point from the server's `spawned` message (replaces the map's default). */
    setSpawnFromServer(role, x, z) {
        const target = role === 'hunter' ? this.mapData?.spawnHunter : this.mapData?.spawnPrey
        if (target) target.set(x, 1.7, z)
    }

    findNearestLocker(playerPos, range = 1.6) {
        let nearest = null
        let bestDist = range
        for (const locker of this.lockers) {
            const d = playerPos.distanceTo(locker.position)
            if (d < bestDist) {
                nearest = locker
                bestDist = d
            }
        }
        return nearest
    }

    // ─────────────────────────────────────────────────────────────
    // OCCLUSION — only render current room + adjacent open-door rooms
    // ─────────────────────────────────────────────────────────────
    findRoomContaining(pos) {
        for (const r of this.rooms) {
            if (pos.x >= r.x - r.w / 2 && pos.x <= r.x + r.w / 2 &&
                pos.z >= r.z - r.h / 2 && pos.z <= r.z + r.h / 2) {
                return r.name
            }
        }
        return null
    }

    _isObjectInVisibleRoom(obj, visibleRooms) {
        const roomNames = obj.userData.rooms ?? []
        for (const roomName of roomNames) {
            if (visibleRooms.has(roomName)) return true
        }
        return false
    }

    /** Hop 2 and 3 rooms cost draw calls when they are behind walls, so their objects are drawn only
     *  when the room's box is inside the camera frustum. Hop 0 and 1 rooms are always drawn. */
    _updateViewCulling(force = false) {
        if (!this._roomLevel || !this.camera || !this.rooms.length) return
        this._frustum ??= new THREE.Frustum()
        this._projScreen ??= new THREE.Matrix4()
        this._roomBoxes ??= new Map(this.rooms.map((r) => [r.name, new THREE.Box3(
            new THREE.Vector3(r.x - r.w / 2, 0, r.z - r.h / 2), new THREE.Vector3(r.x + r.w / 2, 4, r.z + r.h / 2))]))
        this.camera.updateMatrixWorld()   // the culling runs before render(), so refresh the matrices here
        this._projScreen.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse)
        this._frustum.setFromProjectionMatrix(this._projScreen)
        const want = new Set()
        const cam = this.camera.position
        for (const [name, level] of this._roomLevel) {
            const box = this._roomBoxes.get(name)
            if (level === 0 || !box) { want.add(name); continue }
            if (this._frustum.intersectsBox(box) && this._roomSeenFrom(cam.x, cam.z, name)) want.add(name)
        }
        const key = [...want].sort().join('|')
        if (!force && key === this._viewCullKey) return
        this._viewCullKey = key
        for (const obj of this._allRoomObjects) this._setRoomObjectVisibility(obj, want)
        for (const door of this.doors) this._setRoomObjectVisibility(door.mesh, want)
    }

    /** True when a sight line from (x, z) reaches the room's centre or one of its corners (0.5 m in)
     *  without crossing a wall: every change of room on the line must go through an open door or vent. */
    _roomSeenFrom(x, z, name) {
        const r = this.rooms.find((q) => q.name === name)
        if (!r) return false
        const e = 0.5
        const targets = [[r.x, r.z], [r.x - r.w / 2 + e, r.z - r.h / 2 + e], [r.x + r.w / 2 - e, r.z - r.h / 2 + e],
            [r.x - r.w / 2 + e, r.z + r.h / 2 - e], [r.x + r.w / 2 - e, r.z + r.h / 2 - e]]
        for (const [tx, tz] of targets) if (this._segmentOpen(x, z, tx, tz)) return true
        return false
    }

    _segmentOpen(ax, az, bx, bz) {
        const len = Math.hypot(bx - ax, bz - az)
        const steps = Math.max(1, Math.ceil(len / 0.25))
        let prev = this.findRoomContaining({ x: ax, z: az })
        if (!prev) return false
        for (let i = 1; i <= steps; i++) {
            const t = i / steps
            const cur = this.findRoomContaining({ x: ax + (bx - ax) * t, z: az + (bz - az) * t })
            if (!cur) return false
            if (cur !== prev) {
                const conn = (this.roomConnections.get(prev) ?? []).find((c) => c.neighbor === cur)
                if (!conn) return false
                if (conn.door && !conn.door.isOpen) return false
                prev = cur
            }
        }
        return true
    }

    _setRoomObjectVisibility(obj, visibleRooms) {
        if (obj.userData.gone) { obj.visible = false; return }     // a used first aid box stays away
        const doorState = obj.userData.doorState
        if (doorState?.anim) { obj.visible = this._isObjectInVisibleRoom(obj, visibleRooms); return }
        const inVisibleRoom = this._isObjectInVisibleRoom(obj, visibleRooms)
        obj.visible = doorState ? (!doorState.isOpen && inVisibleRoom) : inVisibleRoom
    }

    _setAllRoomObjectsVisible(visible) {
        for (const obj of this._allRoomObjects) obj.visible = visible && !obj.userData.gone
    }

    /** Room lights stay `visible` so the renderer's light count never changes
     *  (changing it forces a shader recompile → hitch on room transitions).
     *  Occluded rooms just have their light dimmed to zero instead. */
    _setRoomLightOcclusion(visibleRooms) {
        if (!this.mapData?.roomLights) return
        for (const { light, name } of this.mapData.roomLights) {
            const occluded = visibleRooms ? !visibleRooms.has(name) : false
            light.userData.occluded = occluded
            if (occluded) light.intensity = 0
            // un-occluded lights get intensity back on the next flicker tick (≤0.1 s)
        }
    }

    updateOcclusion(playerPos, currentRoom = null) {
        if (!this.rooms.length) return
        const here = currentRoom ?? this.findRoomContaining(playerPos)
        // Inside a vent or its crouch zone, both rooms it joins are "here".
        const vent = this.mapData?.ventNear ? this.mapData.ventNear(playerPos.x, playerPos.z, VENT_CROUCH_REACH) : null
        const seeds = vent ? [...new Set([vent.a, vent.b, ...(here ? [here] : [])])] : (here ? [here] : [])
        if (!seeds.length) {
            if (this._lastVisibleRoom !== null) {
                this._lastVisibleRoom = null
                this._visibleRooms.clear()
                this._occlusionInitialized = false
                this._setAllRoomObjectsVisible(true)
                this._setRoomLightOcclusion(null)
            }
            return
        }
        const key = seeds.join('|')
        if (!this._occlusionDirty && key === this._lastVisibleRoom) return
        this._lastVisibleRoom = key
        this._occlusionDirty  = false

        // Show the current room(s) + neighbours through open doors and vents
        const nextVisibleRooms = new Set(seeds)
        // Three hops through open doors and vents: a room seen through a chain of open doorways is drawn.
        // Each room keeps its hop number; hops 2 and 3 are drawn only while in the camera's view (_updateViewCulling).
        this._roomLevel = new Map(seeds.map((s) => [s, 0]))
        for (let hop = 0; hop < 3; hop++) {
            for (const r of [...nextVisibleRooms]) {
                for (const conn of this.roomConnections.get(r) ?? []) {
                    if (!conn.door || conn.door.isOpen) {
                        if (!nextVisibleRooms.has(conn.neighbor)) this._roomLevel.set(conn.neighbor, hop + 1)
                        nextVisibleRooms.add(conn.neighbor)
                    }
                }
            }
        }
        this._setRoomLightOcclusion(nextVisibleRooms)

        if (!this._occlusionInitialized) {
            for (const obj of this._allRoomObjects) {
                this._setRoomObjectVisibility(obj, nextVisibleRooms)
            }
            this._visibleRooms = nextVisibleRooms
            this._occlusionInitialized = true
            return
        }

        for (const roomName of this._visibleRooms) {
            if (nextVisibleRooms.has(roomName)) continue
            const list = this._roomObjects.get(roomName) ?? []
            for (const obj of list) {
                this._setRoomObjectVisibility(obj, nextVisibleRooms)
            }
        }

        for (const rName of nextVisibleRooms) {
            if (this._visibleRooms.has(rName)) continue
            const list = this._roomObjects.get(rName) ?? []
            for (const obj of list) this._setRoomObjectVisibility(obj, nextVisibleRooms)
        }

        for (const door of this.doors) {
            this._setRoomObjectVisibility(door.mesh, nextVisibleRooms)
        }

        this._visibleRooms = nextVisibleRooms
        this._updateViewCulling(true)
    }

    // ─────────────────────────────────────────────────────────────
    // EXTRACTION
    // ─────────────────────────────────────────────────────────────
    /** Exit door state from the server: 'closed' | 'powering' | 'open' | the state of the room, one door per exit room.
     *  Only that room's door changes; the others stay closed. With no room, 'powering' shows on every sign
     *  and 'open' on none. Shape and text carry the state too, not only colour:
     *  closed: panels shut, sign red, label CLOSED; powering: panels shut, sign amber pulsing, label POWERING;
     *  open: panels swung 100 degrees into the room, green sign, label OPEN, a bright corridor behind the frame. */
    setExitState(state, roomName) {
        if (!(state in EXIT_COLOURS)) return
        this._exitState = state
        this._exitRoom = roomName ?? null
        for (const g of this._exitMeshes) {
            const { leafL, leafR, sign, label, labels, floor, fill, haze } = g.userData
            const mine = roomName == null ? state === 'powering' : g.userData.room === roomName
            const shown = mine ? state : 'closed'
            g.userData.state = shown
            const open = shown === 'open'
            leafL.rotation.y = open ? -EXIT_OPEN_ANGLE : 0
            leafR.rotation.y = open ? EXIT_OPEN_ANGLE : 0
            sign.material.color.setHex(SIGN_COLOURS[shown])
            label.material.map = labels[shown]
            label.material.needsUpdate = true
            floor.visible = open
            fill.visible = open
            haze.visible = open
        }
    }

    /** The exit door that is powering or open, for the effects hook: { group, room, state } or null. */
    activeExit() {
        const g = this._exitMeshes.find(m => m.userData.state && m.userData.state !== 'closed')
        return g ? { group: g, room: g.userData.room, state: g.userData.state } : null
    }

    /** Exit door, one per exit room. Closed: two panels on hinges (window, push bar, warning stripes on one shared texture),
     *  a U-shaped frame (jambs and lintel as one mesh), a dark sign box (EXIT and the running figure) and a label strip.
     *  Open adds: an opaque fill filling the opening edge to edge (a bright corridor), one additive haze quad slightly larger
     *  than the frame, and the floor spill. The wall is the one whose middle is farthest from any door or vent.
     *  Draw calls: closed 5 (the old set was 5), open 8 (the old set was 6). No light is added. */
    /** The heart of the map: one mesh per heart room (heart-chamber in the lab, the-heart in the overgrown), beating by scale. */
    async _buildHearts() {
        this._hearts = []
        this._reducedMotion = typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
        const hearts = {
            'heart-chamber': { y: 1.9, scale: 0.95, glow: [0.75, 0.85, 0.9] },                    // hangs in the tank
            'the-heart': { y: 1.9, scale: 1.0, glow: [1.0, 0.45, 0.4] },                          // hangs from the ceiling
            'cardiac-lab': { y: 1.62, scale: 0.5, hang: false, detail: 11, glow: [0.6, 0.6, 0.6] }, // on the stand
        }
        for (const [name, o] of Object.entries(hearts)) {
            const r = this.rooms.find(q => q.name === name)
            if (!r) continue
            await yieldTurn()          // one heart per slice: the geometry of a heart is the costly part
            const mesh = createHeart(name, new THREE.Vector3(r.x, o.y, r.z), o)
            this.scene.add(mesh)
            this._roomObjects.get(name)?.push(mesh)
            this._allRoomObjects.add(mesh)
            this._hearts.push(mesh)
        }
    }

    _buildExitIndicators() {
        const tex = exitTextures()
        const noColl = (m) => { m.traverse((o) => { o.userData.nonColliding = true }); return m }
        // the runtime rooms and doors in the shape shared/exit-door.js reads (room depth is room.h, as in buildMap)
        const exitMap = { rooms: this.rooms.map(r => ({ id: r.name, x: r.x, z: r.z, w: r.w, d: r.h })), doors: this.doors.map(d => ({ x: d.position.x, z: d.position.z })) }
        for (const ex of this.mapData.exits ?? []) {
            const room = this.rooms.find(r => r.name === ex.room)
            if (!room) continue
            // the wall rule lives in shared/exit-door.js, the same one the map builder uses
            const door = exitDoorOf(exitMap, ex.room ?? ex)
            if (!door) continue
            const best = { x: door.x, z: door.z, rotY: Math.atan2(door.inX, door.inZ) }
            const g = new THREE.Group()
            g.position.set(best.x, 0, best.z)
            g.rotation.y = best.rotY
            const z = WALL_FACE
            // two panels, each turning on its own hinge at the jamb; the free edges map to the pale strip in the texture
            const doorMat = new THREE.MeshBasicMaterial({ map: tex.door })
            const leafL = new THREE.Group(), leafR = new THREE.Group()
            leafL.position.set(-0.645, 0, z + 0.025); leafR.position.set(0.645, 0, z + 0.025)
            const panelGeo = () => {
                const geo = new THREE.BoxGeometry(0.64, 2.3, 0.05)
                const uv = geo.attributes.uv
                for (let f = 0; f < 2; f++) for (let k = 0; k < 4; k++) uv.setX(f * 4 + k, 0.99)   // +x and -x faces: the pale strip
                uv.needsUpdate = true
                return geo
            }
            const panelL = new THREE.Mesh(panelGeo(), doorMat); panelL.position.set(0.32, 1.15, 0)
            const panelR = new THREE.Mesh(panelGeo(), doorMat); panelR.position.set(-0.32, 1.15, 0)
            leafL.add(panelL); leafR.add(panelR)
            // frame: a U of jambs and lintel in one flat shape, 0.12 thick, open at the floor
            const fs = new THREE.Shape()
            fs.moveTo(-0.82, 0); fs.lineTo(-0.82, 2.57); fs.lineTo(0.82, 2.57); fs.lineTo(0.82, 0)
            fs.lineTo(0.70, 0); fs.lineTo(0.70, 2.50); fs.lineTo(-0.70, 2.50); fs.lineTo(-0.70, 0); fs.closePath()
            const frame = new THREE.Mesh(new THREE.ShapeGeometry(fs), new THREE.MeshBasicMaterial({ color: 0x7a7a7a }))
            frame.position.set(0, 0, z + 0.03)
            // sign: a dark box 6 cm off the wall; all faces but the front use the box's dark corner of the texture
            const sgeo = new THREE.BoxGeometry(1.7, 0.42, 0.06)
            const suv = sgeo.attributes.uv
            for (let f = 0; f < 6; f++) if (f !== 4) for (let k = 0; k < 4; k++) suv.setXY(f * 4 + k, 0.01, 0.01)
            suv.needsUpdate = true
            const sign = new THREE.Mesh(sgeo, new THREE.MeshBasicMaterial({ map: tex.sign, color: SIGN_COLOURS.closed }))
            sign.position.set(0, 3.1, z + 0.09)
            const labelMat = new THREE.MeshBasicMaterial({ map: tex.labels.closed, transparent: true })
            const label = new THREE.Mesh(new THREE.PlaneGeometry(1.8, 0.27), labelMat)
            label.position.set(0, 2.735, z + 0.05)
            // open only: the bright corridor behind the frame, the haze in front of it, the floor spill
            const fillMat = new THREE.MeshBasicMaterial({ map: tex.fill })
            const fill = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 2.5), fillMat)
            fill.position.set(0, 1.25, z + 0.012)
            fill.visible = false
            const hazeMat = new THREE.MeshBasicMaterial({ map: tex.glow, color: 0xd6ffe4, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false })
            const haze = new THREE.Mesh(new THREE.PlaneGeometry(1.9, 2.75), hazeMat)
            haze.position.set(0, 1.3, z + 0.05)
            haze.visible = false
            const floorMat = new THREE.MeshBasicMaterial({ color: EXIT_COLOURS.open, transparent: true, opacity: 0.35, depthWrite: false })
            const floor = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 1.8), floorMat)
            floor.rotation.x = -Math.PI / 2
            floor.position.set(0, 0.02, 1.0)
            floor.visible = false
            for (const m of [leafL, leafR, frame, sign, label, fill, haze, floor]) { noColl(m); g.add(m) }
            g.userData = {
                leafL, leafR, sign, label, labels: tex.labels, floor, fill, haze,
                room: room.name, rooms: [room.name], state: 'closed',
                unlit: [doorMat, frame.material],
            }
            this.scene.add(g)
            this._exitMeshes.push(g)
            // Tagged to its room so the exit is hidden with the room (it must not show through walls).
            this._roomObjects.get(room.name)?.push(g)
            this._allRoomObjects.add(g)
        }
        this.setExitState('closed')
    }

    isInExtractionZone(playerPos) {
        if (this._newMap && this.mapData.exits) {
            return this.mapData.exits.some(ex => Math.hypot(playerPos.x - ex.x, playerPos.z - ex.z) < this.mapData.extractionRadius)
        }
        if (!this.mapData) return false
        const ec = this.mapData.extractionCenter
        const dx = playerPos.x - ec.x
        const dz = playerPos.z - ec.z
        return Math.sqrt(dx * dx + dz * dz) < this.mapData.extractionRadius
    }

    getExtractionDirection(playerPos) {
        if (!this.mapData) return new THREE.Vector3(0, 0, -1)
        const ec = this.activeExit()?.group.position ?? this.mapData.extractionCenter   // the exit the server opened
        return new THREE.Vector3(ec.x - playerPos.x, 0, ec.z - playerPos.z).normalize()
    }

    activateExtractionEmergency(roomName) {
        const room = this.rooms.find(r => r.name === roomName)
        if (room && this._emergencyLight) this._emergencyLight.position.set(room.x, 3.6, room.z)   // in the open exit's room
        this._emergencyActive = true
    }

    // ─────────────────────────────────────────────────────────────────
    // HEALTH PICKUPS
    // ─────────────────────────────────────────────────────────────────
    checkHealthPickup(playerPos, range = 1.8) {
        for (const hp of this.healthPickups) {
            if (hp.collected) continue
            const d = playerPos.distanceTo(hp.position)
            if (d < range) {
                hp.collected = true
                hp.mesh.visible = false
                hp.mesh.userData.gone = true
                return hp
            }
        }
        return null
    }
}
