// src/hud.js — HUD (timer, fear pulse-wave, crosshair, BPM debug)
// Inspired by 3d-force-graph data-binding pattern: canvas redraws on each data update
import { isCalm } from './motion.js'

/**
 * Screen angle from the view centre to dirVec, in radians, clockwise positive
 * (CSS rotate convention). yaw is the camera's Y rotation: forward is (-sin, -cos)
 * on the xz plane and screen right is (cos, -sin). Projecting onto both axes
 * keeps left and right correct.
 */
export function extractionArrowAngle(dirVec, yaw) {
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw)
    const rx = Math.cos(yaw),  rz = -Math.sin(yaw)
    return Math.atan2(dirVec.x * rx + dirVec.z * rz, dirVec.x * fx + dirVec.z * fz)
}

export class HUD {
    constructor() {
        this.timerEl = document.getElementById('hud-timer')
        this.bpmEl = document.getElementById('hud-bpm')
        this.roleEl = document.getElementById('hud-role')
        this.fearCanvas = document.getElementById('fear-graph')
        this.fearCtx = this.fearCanvas ? this.fearCanvas.getContext('2d') : null
        this.crosshair = document.getElementById('crosshair')
        this.debugSlider = document.getElementById('bpm-slider')
        this.debugBpmDisplay = document.getElementById('bpm-display')

        // New panels (added in index.html)
        this.vignetteEl     = document.getElementById('vignette')
        this.jumpscareEl    = document.getElementById('jumpscare-overlay')
        // decoded ahead, so the first scare is not a black screen
        this.jumpscareEl?.querySelectorAll('img').forEach(im => im.decode?.().catch(() => {}))
        this.voicePulseEl   = document.getElementById('voice-panic-pulse')
        this.staminaFillEl  = document.getElementById('stamina-fill')
        this.staminaWrapEl  = document.getElementById('stamina-wrap')
        this.phaseFillEl    = document.getElementById('phase-fill')
        this.phaseWrapEl    = document.getElementById('phase-wrap')
        this.phaseLabelEl   = document.getElementById('phase-label')
        this.extractArrowEl = document.getElementById('extraction-arrow')
        this.flashlightEl   = document.getElementById('flashlight-status')
        this.hideHintEl     = document.getElementById('hide-hint')
        this.hpEl           = document.getElementById('hud-hp')
        this.micIndicatorEl  = document.getElementById('mic-indicator')
        this.fearSourceEl    = document.getElementById('fear-source')
        this.loadingEl       = document.getElementById('loading-bar')
        this.loadFillEl      = document.getElementById('load-fill')
        this.loadPctEl       = document.getElementById('loading-pct')
        this.dashBtnEl       = document.getElementById('btn-mobile-dash')
        this.decoyBtnEl      = document.getElementById('touch-decoy')
        this.decoyLeftEl     = document.getElementById('decoy-left')
        this.jumpBtnEl       = document.getElementById('m-jump')

        this.totalTime = 180 // 3 minutes
        this.timeLeft = this.totalTime
        this.role = 'prey'
        this.fearHistory = new Array(200).fill(0)
        this.running = false
        this._graphTimer = 0

        // Net gun bloom (sized by Prey fear, set by main.js)
        this.crosshairBloom = 0

        // Change-guards — skip DOM writes when the displayed value hasn't changed
        this._lastTimerStamp     = -1
        this._lastBpmShown       = null
        this._lastDebugBpm       = null
        this._lastFlashState     = null
        this._lastVignetteKey    = null
        this._lastCrosshairBloom = null
        this._lastFearSource     = null

        this._voicePulseLast = -Infinity
        this._hitFlashLast = -Infinity
        this._hitFlashTimer = null
        this._jumpscareTimer = null
        this._voicePulseTimer = null

        this._setupDebugSlider()
        this._bindDashButton()
    }

    /** Keyboard wording on PC; touch wording once the controls set body.touch-ui */
    _hint(kb, touch) {
        return document.body.classList.contains('touch-ui') ? touch : kb
    }

    /**
     * Mobile dash: the button presses Shift, which player.js already reads as dash.
     * Dispatching the key event avoids touching main.js.
     */
    _bindDashButton() {
        const btn = this.dashBtnEl
        if (!btn) return
        const press = (type) => (e) => {
            e.preventDefault()
            document.dispatchEvent(new KeyboardEvent(type, { code: 'ShiftLeft', key: 'Shift', bubbles: true }))
        }
        btn.addEventListener('touchstart', press('keydown'), { passive: false })
        btn.addEventListener('touchend', press('keyup'), { passive: false })
        btn.addEventListener('touchcancel', press('keyup'), { passive: false })
    }

    _setupDebugSlider() {
        const params = new URLSearchParams(window.location.search)
        if (params.get('debug') === '1') {
            const container = document.getElementById('debug-panel')
            if (container) container.style.display = 'block'
        }
    }

    start(role) {
        this.role = role
        this.running = true
        this.roleEl.textContent = role === 'hunter' ? '🔦 HUNTER' : '👻 PREY'
        this.roleEl.style.color = role === 'hunter' ? '#ff3333' : '#33ccff'

        if (this.crosshair) {
            this.crosshair.style.display = role === 'hunter' ? 'flex' : 'none'
        }
        // Phase + stamina bars are Prey-only
        if (this.staminaWrapEl) this.staminaWrapEl.classList.toggle('hidden', role !== 'prey')
        if (this.phaseWrapEl)   this.phaseWrapEl.classList.toggle('hidden',   role !== 'prey')
        // only the hunter has a flashlight (F / the touch button); the prey has no flashlight box
        if (this.flashlightEl) this.flashlightEl.classList.toggle('hidden', role !== 'hunter')
        // HP display is Prey-only
        if (this.hpEl) this.hpEl.classList.toggle('hidden', role !== 'prey')
        // Dash is Prey-only (player.js: role === 'prey' for Shift)
        if (this.dashBtnEl) this.dashBtnEl.classList.toggle('hidden', role !== 'prey')
        if (this.decoyBtnEl) this.decoyBtnEl.classList.toggle('hidden', role !== 'prey')
        if (role === 'prey') this.setHP(3, 3)
    }

    /** Loading bar over everything. percent 0..100. */
    showLoading(percent = 0) {
        const pct = Math.max(0, Math.min(100, Math.round(percent)))
        if (this.loadingEl) this.loadingEl.style.display = 'flex'
        if (this.loadFillEl) this.loadFillEl.style.width = `${pct}%`
        if (this.loadPctEl) this.loadPctEl.textContent = `${pct}%`
    }

    hideLoading() {
        if (this.loadingEl) this.loadingEl.style.display = 'none'
    }

    setHP(hp, maxHp = 3) {
        if (!this.hpEl) return
        let hearts = ''
        for (let i = 0; i < maxHp; i++) {
            hearts += i < hp ? '❤️' : '🖤'
        }
        this.hpEl.textContent = hearts
        if (hp <= 1 && hp > 0) {
            this.hpEl.classList.add('hp-critical')
        } else {
            this.hpEl.classList.remove('hp-critical')
        }
    }

    /** Bloom drives crosshair size + a CSS scale. */
    setCrosshairBloom(bloom) {
        if (bloom === this._lastCrosshairBloom) return
        this._lastCrosshairBloom = bloom
        this.crosshairBloom = bloom
        if (!this.crosshair || this.role !== 'hunter') return
        const scale = 1 + Math.min(4, bloom * 18)
        this.crosshair.style.transform = `translate(-50%, -50%) scale(${scale})`
        this.crosshair.style.opacity   = String(Math.max(0.5, 1 - bloom * 1.5))
    }

    /** The server confirmed a hit: the crosshair turns into a red cross for a moment */
    hitMarker() {
        if (!this.crosshair) return
        this.crosshair.classList.add('hit')
        clearTimeout(this._hitMarkerT)
        this._hitMarkerT = setTimeout(() => this.crosshair.classList.remove('hit'), 260)
    }

    /** Vignette darkens the screen borders as Prey fear rises */
    setVignetteFear(fear) {
        if (!this.vignetteEl) return
        const op = 0.55 + Math.min(0.4, fear * 0.55)
        this.vignetteEl.style.setProperty('--vignette-opacity', op.toFixed(2))
        this.vignetteEl.style.setProperty('--vignette-clear-radius', fear > 0.7 ? '22%' : '38%')
        this.vignetteEl.style.setProperty('--vignette-blood-opacity', fear > 0.7 ? '0.24' : '0')
        this.vignetteEl.classList.toggle('high', fear > 0.7)
    }

    updatePanicVignette(bpm = 75, role = 'prey', peerFear = 0) {
        if (!this.vignetteEl) return
        const clampedBpm = Math.max(60, Math.min(180, Number(bpm) || 75))
        const panic = Math.max(0, Math.min(1, (clampedBpm - 85) / 60))
        const radioBleed = role === 'hunter' ? Math.max(0, Math.min(1, peerFear)) * 0.35 : 0
        const amount = role === 'prey' ? panic : radioBleed

        // All CSS vars derive from `amount` — skip the style writes if it hasn't moved
        const key = Math.round(amount * 100)
        if (key === this._lastVignetteKey) return
        this._lastVignetteKey = key

        // Fear closes in from the edges; the middle of the picture stays clear enough to run
        const clear = 42 - amount * 12
        const opacity = 0.50 + amount * 0.32
        const blood = amount * 0.2

        this.vignetteEl.style.setProperty('--vignette-clear-radius', `${clear.toFixed(1)}%`)
        this.vignetteEl.style.setProperty('--vignette-opacity', opacity.toFixed(2))
        this.vignetteEl.style.setProperty('--vignette-blood-opacity', blood.toFixed(2))
        this.vignetteEl.classList.toggle('high', amount > 0.65)
    }

    /**
     * The creature lunges and its mouth tears open (three pictures, CSS scareLunge). No shake and no
     * strobe: flashing stays under 3 per second. Reduced-motion users get a short fade (CSS).
     */
    showJumpscare(duration = 2000, imageIndex = 0) {
        if (!this.jumpscareEl) return
        this.jumpscareEl.style.setProperty('--scare-flip', imageIndex % 2 ? -1 : 1)   // half of the scares are mirrored
        this.jumpscareEl.classList.remove('hidden', 'active')
        void this.jumpscareEl.offsetWidth   // restart the push-in if already playing
        this.jumpscareEl.classList.add('active')
        window.clearTimeout(this._jumpscareTimer)
        this._jumpscareTimer = window.setTimeout(() => {
            this.jumpscareEl.classList.remove('active')
            this.jumpscareEl.classList.add('hidden')
        }, duration)
    }

    /**
     * Show which cascade tier is driving fear: 'BPM' | 'Face' | 'Voice' | 'Proximity'.
     * Called once per second after biometrics.triggerEstimate().
     */
    setFearSource(source) {
        if (!this.fearSourceEl || source === this._lastFearSource) return
        this._lastFearSource = source
        const COLORS = { BPM: '#00ffcc', Face: '#ff9900', Voice: '#ffff00', Proximity: '#888888' }
        this.fearSourceEl.textContent = `FEAR ← ${source.toUpperCase()}`
        this.fearSourceEl.style.color = COLORS[source] ?? '#888888'
        this.fearSourceEl.classList.remove('hidden')
    }

    /** Show/hide the mic transmit indicator — lights up when VAD gate is open or V held. */
    setMicTransmit(on) {
        if (!this.micIndicatorEl) return
        this.micIndicatorEl.classList.toggle('hidden', !on)
        this.micIndicatorEl.classList.toggle('active', !!on)
    }

    /**
     * Hit flash on the Prey's screen. Rate-limited: at most one flash per 350 ms, so the
     * screen never flashes more than about 2.8 times a second, even when hits land close
     * together. Reduced motion gets a gentler, slower tint.
     */
    hitFlash() {
        const el = document.getElementById('hit-flash')
        if (!el) return
        const now = performance.now()
        if (now - this._hitFlashLast < 350) return
        this._hitFlashLast = now
        const calm = isCalm()
        el.style.transition = calm ? 'opacity 0.5s ease-out' : 'opacity 0.12s ease-out'
        el.style.opacity = calm ? '0.25' : '0.45'
        clearTimeout(this._hitFlashTimer)
        this._hitFlashTimer = setTimeout(() => {
            el.style.transition = calm ? 'opacity 0.5s ease-in' : 'opacity 0.3s ease-in'
            el.style.opacity = '0'
        }, calm ? 300 : 200)
    }

    showVoicePanicPulse(duration = 350) {
        if (!this.voicePulseEl) return
        // At most one pulse per 1.2 s: each pulse is two full-screen changes
        const now = performance.now()
        if (now - this._voicePulseLast < 1200 || now - this._hitFlashLast < 350) return
        this._voicePulseLast = this._hitFlashLast = now   // one shared gap, so both together stay under 3 a second
        this.voicePulseEl.classList.add('active')
        window.clearTimeout(this._voicePulseTimer)
        this._voicePulseTimer = window.setTimeout(() => {
            this.voicePulseEl.classList.remove('active')
        }, duration)
    }

    // decoys left (prey touch button count)
    setDecoysLeft(n) { if (this.decoyLeftEl) this.decoyLeftEl.textContent = String(Math.max(0, n)) }
    // in a locker the jump button becomes BREATH (hold to breathe quietly); small label so it fits the round button
    setLockerBreath(on) {
        if (!this.jumpBtnEl) return
        this.jumpBtnEl.classList.toggle('breath', !!on)
        this.jumpBtnEl.textContent = on ? 'BREATH' : '▲'
        this.jumpBtnEl.setAttribute('aria-label', on ? 'Hold breath' : 'Jump')
    }
    setFlashlightStatus(on) {
        if (!this.flashlightEl || on === this._lastFlashState) return
        this._lastFlashState = on
        this.flashlightEl.textContent = on ? '🔦 FLASHLIGHT ON' : '🔦 FLASHLIGHT OFF'
        this.flashlightEl.classList.toggle('off', !on)
    }

    setStamina(stamina, max = 100) {
        if (!this.staminaFillEl) return
        const pct = Math.max(0, Math.min(1, stamina / max))
        this.staminaFillEl.style.width = `${pct * 100}%`
    }

    setPhaseState(cooldown, isPhasing, hasFear, through = false) {
        if (!this.phaseFillEl) return
        if (isPhasing) {
            this.phaseFillEl.style.width = '100%'
            this.phaseLabelEl.textContent = 'PHASING'
            this.phaseWrapEl.classList.add('active')
            this.phaseWrapEl.classList.remove('locked')
        } else if (cooldown > 0) {
            const pct = 1 - (cooldown / 10)
            this.phaseFillEl.style.width = `${pct * 100}%`
            this.phaseLabelEl.textContent = `PHASE ${cooldown.toFixed(1)}s`
            this.phaseWrapEl.classList.remove('active')
            this.phaseWrapEl.classList.add('locked')
        } else if (through) {   // a wall in front that can be crossed
            this.phaseFillEl.style.width = '100%'
            this.phaseLabelEl.textContent = this._hint('PHASE THROUGH WALL [Q]', 'THROUGH WALL · TAP ⚡')
            this.phaseWrapEl.classList.remove('active', 'locked')
        } else if (!hasFear) {
            this.phaseFillEl.style.width = '100%'
            this.phaseLabelEl.textContent = this._hint('PHASE [Q]', 'PHASE · TAP ⚡')
            this.phaseWrapEl.classList.remove('active')
            this.phaseWrapEl.classList.add('locked')
        } else {
            this.phaseFillEl.style.width = '100%'
            this.phaseLabelEl.textContent = this._hint('PHASE READY [Q]', 'PHASE READY · TAP ⚡')
            this.phaseWrapEl.classList.remove('active', 'locked')
        }
    }

    /** Show + rotate the extraction arrow toward dirVec (xz Vector3). yaw is camera yaw (radians). */
    setExtractionArrow(visible, dirVec = null, cameraYaw = 0) {
        if (!this.extractArrowEl) return
        if (!visible || !dirVec) {
            this.extractArrowEl.classList.add('hidden')
            return
        }
        this.extractArrowEl.classList.remove('hidden')
        const rel = extractionArrowAngle(dirVec, cameraYaw)
        this.extractArrowEl.style.transform = `translate(-50%, -50%) rotate(${rel}rad)`
    }

    setHideHint(visible, isHiding, role = 'prey') {
        if (!this.hideHintEl) return
        if (!visible && !isHiding) { this.hideHintEl.classList.remove('visible'); return }
        this.hideHintEl.classList.add('visible')
        this.hideHintEl.textContent = isHiding
            ? this._hint('[E] EXIT LOCKER', 'TAP E · EXIT LOCKER')
            : role === 'hunter' ? this._hint('[E] SEARCH LOCKER', 'TAP E · SEARCH LOCKER')
            : this._hint('[E] HIDE IN LOCKER', 'TAP E · HIDE IN LOCKER')
    }

    getManualBPM() {
        if (this.debugSlider) return parseInt(this.debugSlider.value)
        return null
    }

    /** Match clock: seconds left, or null while the server's start is not known ('--:--', never a made-up time). Set from the server every frame (main.js syncServerHud). */
    setClock(seconds) {
        this.timeLeft = seconds === null ? this.totalTime : seconds
        if (!this.timerEl) return
        const stamp = seconds === null ? -1 : Math.floor(seconds)   // only touch the DOM when the displayed second changes
        if (stamp === this._lastTimerStamp) return
        this._lastTimerStamp = stamp
        if (seconds === null) { this.timerEl.textContent = '--:--'; this.timerEl.style.color = ''; return }
        const minutes = Math.floor(seconds / 60)
        const secs = Math.floor(seconds % 60)
        this.timerEl.textContent = `${minutes}:${secs.toString().padStart(2, '0')}`
        this.timerEl.style.color = seconds < 30 ? '#ff0000' : ''
    }

    /** Heart rate readout: a number, or '--' when there is no reading. Same guard as before. */
    setBpm(bpm) {
        if (!this.bpmEl || bpm === this._lastBpmShown) return
        this._lastBpmShown = bpm
        this.bpmEl.textContent = `♥ ${bpm} BPM`
    }

    update(dt, fearLevel) {
        if (!this.running) return

        if (this.debugBpmDisplay && this.debugSlider && this.debugSlider.value !== this._lastDebugBpm) {
            this._lastDebugBpm = this.debugSlider.value
            this.debugBpmDisplay.textContent = this.debugSlider.value
        }

        // Fear pulse wave — throttled to 15 fps (canvas 2D draws are expensive)
        this._graphTimer += dt
        if (this._graphTimer >= 0.066) {
            this._graphTimer = 0
            this.fearHistory.shift()
            this.fearHistory.push(fearLevel)
            this._drawFearGraph(fearLevel)
        }
    }

    _drawFearGraph(fearLevel) {
        if (!this.fearCtx) return
        const w = this.fearCanvas.width
        const h = this.fearCanvas.height
        const ctx = this.fearCtx

        ctx.clearRect(0, 0, w, h)

        // Background
        ctx.fillStyle = 'rgba(0,0,0,0.7)'
        ctx.fillRect(0, 0, w, h)

        // Border glow
        const r = Math.floor(fearLevel * 255)
        const g = Math.floor((1 - fearLevel) * 80)
        ctx.strokeStyle = `rgb(${r},${g},0)`
        ctx.lineWidth = 1
        ctx.strokeRect(0, 0, w, h)

        // Pulse wave line — gradient cached per quantized fear step (creating
        // one every draw was measurable garbage churn)
        ctx.beginPath()
        ctx.lineWidth = 1.5
        const gradQ = Math.round(fearLevel * 20)
        if (gradQ !== this._lastGradQ || !this._cachedGrad) {
            this._lastGradQ = gradQ
            const grad = ctx.createLinearGradient(0, 0, w, 0)
            grad.addColorStop(0, `rgba(${r},${g},50,0)`)
            grad.addColorStop(0.5, `rgb(${r},${g},50)`)
            grad.addColorStop(1, `rgba(${r},${g},50,0.3)`)
            this._cachedGrad = grad
        }
        ctx.strokeStyle = this._cachedGrad
        // shadowBlur is the most expensive canvas op — only pay for it at real fear
        ctx.shadowBlur = fearLevel > 0.25 ? fearLevel * 12 : 0
        ctx.shadowColor = `rgb(${r},${g},0)`

        const step = w / this.fearHistory.length
        this.fearHistory.forEach((v, i) => {
            const x = i * step
            // Heartbeat-style: base wave + spike at peak
            const base = h / 2
            const amp = v * (h / 2 - 4)
            const wave = amp * Math.sin((i / this.fearHistory.length) * Math.PI * 2 * 4 + Date.now() * 0.003)
            const y = base - wave - (v > 0.7 ? Math.random() * v * 6 : 0)
            if (i === 0) ctx.moveTo(x, y)
            else ctx.lineTo(x, y)
        })
        ctx.stroke()

        // Fear % text
        ctx.shadowBlur = 0
        ctx.fillStyle = `rgb(${r},${g},80)`
        ctx.font = 'bold 10px monospace'
        ctx.fillText(`FEAR ${Math.round(fearLevel * 100)}%`, 6, h - 5)
    }

    /** Timer goes into panic mode for the final minute. */
    setFinalMinute() {
        this.timerEl?.classList.add('timer-panic')
    }

    showGameOver(winner, stats = null, reason = null) {
        const overlay = document.getElementById('gameover-overlay')
        const msg = document.getElementById('gameover-msg')
        if (overlay) overlay.classList.remove('hidden')
        const LINES = {
            escaped: '👻 PREY ESCAPED — PREY WINS',
            preysDown: '🔦 ALL PREY CAUGHT — HUNTER WINS',
            hunterLeft: 'HUNTER LEFT — PREY WIN',
            deadline: 'TIME RAN OUT — HUNTER WINS',
        }
        if (msg) {
            msg.textContent = LINES[reason] ?? (winner === 'hunter' ? '🔦 HUNTER WINS' : '👻 PREY WINS')
            msg.style.color = winner === 'hunter' ? '#ff3333' : '#33ccff'
        }
        const statsEl = document.getElementById('gameover-stats')
        if (statsEl && stats) {
            const m = Math.floor(stats.time / 60)
            const s = Math.floor(stats.time % 60)
            statsEl.textContent =
                `SURVIVED ${m}:${String(s).padStart(2, '0')}  ·  ` +
                `PEAK ♥ ${Math.round(stats.maxBPM)} BPM  ·  ` +
                `PEAK FEAR ${Math.round(stats.maxFear * 100)}%`
        }
    }
}
