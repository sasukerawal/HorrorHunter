// src/audio.js — all game sound, generated in code with WebAudio: oscillators, filtered noise, one generated impulse response.
// Chain: sounds -> (positional: lowpass + panner) -> bus -> dry + convolver send -> tone (soft lowpass) -> limiter -> trim
//        -> ceiling -> master (the player's volume) -> speakers. Volume 0 is silence: nothing connects after the master.
// How loud each sound is: LEVEL below, one number per sound. tests/loudness.test.mjs and tests/loudness.browser.cjs guard it.
// Voice chat bypasses this chain (voice.js connects its own nodes). No files are loaded.

const STEP_LEN = 2.0          // metres per footstep (other players)
const OWN_STEP_LEN = 2.6      // own steps come less often: about 2.4 a second when running
const OWN_STEP_MAX = 0.1      // no own step is louder than this, whatever the caller asks for
const MIN_ATTACK = 0.006      // seconds; no sound starts harder than this
const PULSE_NEAR = 4          // m: a prey's heartbeat gets no louder than it is here
const MONITOR_GAP = 2.4       // seconds at least between two beeps of a heart monitor
const HUM_RANGE = 24          // m: the hum of the opening exit fades out up to here
const HEART_FROM = 0.35       // own heartbeat by bpm: silent below this fear (as in heartSound.js)
const MOVE_MIN_SPEED = 0.5    // m/s, below this nobody is walking
const MAX_NODES = 24          // sources playing at once
const MAX_PEER_DIST = 15      // other players are not heard beyond this
const HEART_LUB = 0.06        // beat shape of src/heartMesh.js: the lub peaks at phase 0.06, the dub at 0.24
const HEART_DUB = 0.24

// The mix, in dB: how much each sound is turned up or down before the limiter. Measured at the output with volume 0.7:
// ambience about -43 dBFS, own steps -34, others' steps at 5 m -30, jump scare -27 (loudest 100 ms, RMS).
export const LEVEL = {
    footstep: -11, own: -12, creak: 3, thud: 0, door: 5, locker: 5, firstaid: 13, monitor: -2, beep: -6, hiss: -1,
    netshot: 0, nethit: 1, hurt: 1, chime: -4, panic: -6, chord: -8, pulse: 3, heart: 0, drip: 0, wood: 6, clang: 5,
    knock: 1, whisper: 9, glass: -8, jump: -7, gasp: 0, powerdown: 2,
}
const FLOOR_LEVEL = { tile: 0, metal: -2, moss: 2, water: 12, carpet: 2, soil: 0, grate: -3, glass: 9 }   // dB, evens out the floors
const BED = { calm: 0.018, fear: 0.014, hum: 0.5, fan: 0.6, period: 50 }
const HUM = 0.08              // the exit's hum, close to it
const LIMIT = { threshold: -12, knee: 6, ratio: 12, makeup: 5.43 }   // dB; makeup: what the compressor adds by itself with these numbers (measured)
const fromDb = (d) => Math.pow(10, d / 20)

// Hard-bounded curve: |out| <= ceiling for any input in [-1, 1], soft knee below it
export const CEILING = 0.4
function ceilingCurve(c) {
    const n = 2048, k = 1.43, curve = new Float32Array(n)
    for (let i = 0; i < n; i++) {
        const x = -1 + (2 * i) / (n - 1)
        curve[i] = c * Math.tanh(x * k) / Math.tanh(k)
    }
    return curve
}

const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
const isPhone = () => typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod|Mobi/i.test(navigator.userAgent || '')

// Decay time of each floor's footstep envelope (seconds)
const FLOOR_DECAY = { tile: 0.18, metal: 0.26, moss: 0.22, water: 0.24, carpet: 0.16, soil: 0.18, grate: 0.28, glass: 0.2 }

export class AudioSystem {
    /** opts.ctx: an AudioContext to use instead of creating one (tests use OfflineAudioContext). */
    constructor(opts = {}) {
        this.ctx = opts.ctx || null
        this.phone = opts.phone ?? isPhone()
        this.enabled = false
        this.masterGain = null
        this.masterVolume = 0.7                          // the player's game volume, also before the context exists
        this.bus = null
        this.limiter = null
        this.convolver = null
        this.roomSize = 'corridor'
        this.mapId = 'hospital'
        this.fear = 0
        this.listener = { x: 0, z: 0, yaw: 0 }

        // Own footsteps: metres since the last step; single-peer path (kept for callers that pass one peer)
        this._stepDist = 0
        this._peerStepDist = 0
        this._peerSteps = new Map()     // per server-sent peer: metres since its last step
        this._usePeerList = false
        this.heartbeatTimer = 0
        this.heartbeatInterval = 0.8

        this._stats = { created: 0, ended: 0 }
        this._noiseBuffer = null
        this._bed = null                // persistent ambience nodes, see startAmbientDrone()
        this._bedNodes = []
        this._bedGain = null            // everything in the ambience goes through this one
        this._bedTarget = -1
        this._bedTime = 0
        this._evLeft = 0
        this._exit = null
        this._heart = null
        this._heartPhase = 0
        this._jumpCurve = null
        this._monitor = null
        this._monitorTimer = 0
        this._clock = null
    }

    /** Idempotent. Creating the context inside a real click means it starts 'running' (autoplay policy). */
    init() {
        if (this.ctx) { this._resume(); return }
        try {
            this.ctx = new (window.AudioContext || window.webkitAudioContext)()
            this._graph()
            this._watchState()
        } catch (e) {
            console.warn('[Audio] Web Audio API not available:', e)
        }
    }

    /** Builds the output chain on this.ctx. Also used by the offline tests. */
    _graph() {
        const c = this.ctx
        // tone: takes the edge off everything above 4.5 kHz
        this.tone = this._filter('lowpass', 4500, 0.5, null)
        // Limiter: sounds that pile up are pressed together above -12 dBFS. A DynamicsCompressor adds make-up gain by
        // itself (fixed by the Web Audio spec), trim takes it off again.
        this.limiter = c.createDynamicsCompressor()
        this.limiter.threshold.value = LIMIT.threshold
        this.limiter.knee.value = LIMIT.knee
        this.limiter.ratio.value = LIMIT.ratio
        this.limiter.attack.value = 0.003
        this.limiter.release.value = 0.2
        this.trim = c.createGain()
        this.trim.gain.value = fromDb(-LIMIT.makeup)
        this.ceiling = c.createWaveShaper()              // no overlap can pass it
        this.ceiling.curve = ceilingCurve(CEILING)
        this.ceiling.oversample = 'none'                 // no oversampler: its ringing overshot the clamp
        this.masterGain = c.createGain()
        this.masterGain.gain.value = this.masterVolume   // user volume (setMasterVolume), the last node before the speakers
        this.tone.connect(this.limiter)
        this.limiter.connect(this.trim)
        this.trim.connect(this.ceiling)
        this.ceiling.connect(this.masterGain)
        this.masterGain.connect(c.destination)
        this.bus = c.createGain()
        this.wet = c.createGain()
        this.wet.gain.value = 0
        this._send = c.createGain()
        this._send.gain.value = 0
        this.bus.connect(this.tone)                      // dry
        this.bus.connect(this._send)                     // send to the reverb
        this._send.connect(this.wet)
        this.wet.connect(this.tone)
        this.enabled = true
        this.setRoom(this.phone ? 'none' : this.roomSize)
    }

    _watchState() {
        if (typeof document !== 'undefined') {
            // after a tab change or a phone call the context may come back suspended
            document.addEventListener('visibilitychange', () => { if (!document.hidden) this._resume() })
        }
        if (this.ctx && 'onstatechange' in this.ctx) {
            this.ctx.onstatechange = () => { if (this.ctx.state === 'suspended' && !(typeof document !== 'undefined' && document.hidden)) this._resume() }
        }
    }

    _resume() {
        if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {})
    }

    /** 'corridor' (short), 'hall' (long), or 'none'. Only one ConvolverNode exists at a time. Phones: always 'none'. */
    setRoom(size) {
        this.roomSize = size
        if (!this.ctx || !this.enabled) return
        if (this.convolver) { this._send.disconnect(); this.convolver.disconnect(); this.convolver = null }
        if (size === 'none' || this.phone) { this._send.gain.value = 0; this.wet.gain.value = 0; return }
        const seconds = size === 'hall' ? 1.6 : 0.7
        const conv = this.ctx.createConvolver()
        conv.buffer = this._impulse(seconds)
        this._send.connect(conv)
        conv.connect(this.wet)
        this.convolver = conv
        this._send.gain.value = 1
        this.wet.gain.value = size === 'hall' ? 0.3 : 0.2
    }

    // Generated impulse response: decaying noise with a few early reflections. Stereo.
    _impulse(seconds) {
        const sr = this.ctx.sampleRate, len = Math.max(1, Math.floor(sr * seconds))
        const buf = this.ctx.createBuffer(2, len, sr)
        const k = 6.9 / seconds                           // 60 dB decay over `seconds`
        for (let ch = 0; ch < 2; ch++) {
            const d = buf.getChannelData(ch)
            let lp = 0
            for (let i = 0; i < len; i++) {
                const t = i / sr
                const early = t < 0.03 && Math.random() < 0.02 ? 0.8 : 0
                lp = lp * 0.6 + (Math.random() * 2 - 1) * 0.4        // one-pole: the tail is darker, like a real room
                d[i] = lp * Math.exp(-k * t) * 0.8 + early * (Math.random() < 0.5 ? 1 : -1)
            }
        }
        return buf
    }

    // ─── node helpers (every source is counted; no source is created past MAX_NODES) ───

    // Clock for scheduling. Tests set _clock to place events on an offline timeline.
    _now() { return this._clock ?? this.ctx.currentTime }

    get nodesLive() { return this._stats.created - this._stats.ended }
    get stats() { return { live: this.nodesLive, created: this._stats.created, ended: this._stats.ended } }

    _free() { return this.nodesLive < MAX_NODES }

    _track(src) {
        this._stats.created++
        src.onended = () => { this._stats.ended++ }
        return src
    }

    _osc(type, f0, t, dur, dest, f1 = null) {
        if (!this._free()) return null
        const o = this.ctx.createOscillator()
        o.type = type
        o.frequency.setValueAtTime(f0, t)
        if (f1 !== null) o.frequency.exponentialRampToValueAtTime(f1, t + dur)
        o.connect(dest)
        o.start(t)
        o.stop(t + dur)
        return this._track(o)
    }

    _noise(t, dur, dest) {
        if (!this._free()) return null
        const s = this.ctx.createBufferSource()
        s.buffer = this._noiseBuf()
        s.connect(dest)
        s.start(t, Math.random() * 1.2)
        s.stop(t + dur)
        return this._track(s)
    }

    _noiseBuf() {
        if (!this._noiseBuffer) {
            const sr = this.ctx.sampleRate, b = this.ctx.createBuffer(1, sr * 2, sr), d = b.getChannelData(0)
            for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1
            this._noiseBuffer = b
        }
        return this._noiseBuffer
    }

    _filter(type, f, q, dest) {
        const b = this.ctx.createBiquadFilter()
        b.type = type
        b.frequency.value = f
        b.Q.value = q
        if (dest) b.connect(dest)
        return b
    }

    /** A gain node with a fixed envelope: attack to `peak`, then exponential decay. Sources feed it. */
    _env(dest, peak, t, attack, decay) {
        attack = Math.max(attack, MIN_ATTACK)
        const g = this.ctx.createGain()
        g.gain.setValueAtTime(0.0001, t)
        g.gain.linearRampToValueAtTime(Math.max(0.0002, peak), t + attack)
        g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay)
        g.connect(dest)
        return g
    }

    // ─── placement ───

    // Listener frame: facing = (-sin yaw, -cos yaw); right = (-facing.z, facing.x). yaw 0 looks -z.
    _rel(x, z) {
        const fx = -Math.sin(this.listener.yaw), fz = -Math.cos(this.listener.yaw)
        const dx = x - this.listener.x, dz = z - this.listener.z
        return { fwd: dx * fx + dz * fz, right: dx * -fz + dz * fx, dist: Math.hypot(dx, dz) }
    }

    _spatial(x, z) {
        const r = this._rel(x, z)
        if (this.phone) {
            const p = this.ctx.createStereoPanner()
            p.pan.value = clamp(r.right / Math.max(0.5, r.dist), -1, 1)
            p.connect(this.bus)
            return p
        }
        const p = this.ctx.createPanner()
        p.panningModel = 'HRTF'
        p.distanceModel = 'inverse'
        p.refDistance = 1
        p.rolloffFactor = 0                              // distance is done by _distanceMix, not the panner
        p.positionX.value = r.right
        p.positionY.value = 0
        p.positionZ.value = -r.fwd                       // Web Audio listeners look down -z
        p.connect(this.bus)
        return p
    }

    /** Distance makes sound quieter and duller. No line of sight (walls): quieter and much duller. */
    _distanceMix(distance = 0, lineOfSight = true) {
        const d = Math.max(0, distance)
        let gain = 1 / (1 + d * 0.35)                    // 1.0 at 0 m, ~0.19 at 15 m
        let cutoff = 6000 / (1 + d * 0.1)                // 6000 Hz at 0 m, ~2400 Hz at 15 m (footsteps keep their band at 5 m)
        if (!lineOfSight) { gain *= 0.4; cutoff *= 0.5 }
        return { gain, cutoff: Math.max(200, cutoff) }
    }

    /** Positional one-shot. (x, z) in world metres. o: {vol, los, floor, t, maxDist, ...}. Returns false if not played. */
    _emit(kind, x, z, o = {}) {
        if (!this.enabled || !this.ctx) return false
        const r = this._rel(x, z)
        if (r.dist > (o.maxDist ?? (kind === 'gasp' ? 13 : 22))) return false   // a gasp is sent to 12 m and fades out by 13 m
        const mix = this._distanceMix(r.dist, o.los ?? true)
        const out = this.ctx.createGain()
        // a gasp fades out between 12 m (its send range) and 13 m
        const fade = kind === 'gasp' && r.dist > 12 ? Math.max(0, 13 - r.dist) : 1
        const gain = kind === 'pulse' ? Math.min(mix.gain, this._distanceMix(PULSE_NEAR).gain) : mix.gain
        out.gain.value = gain * fade * fromDb(LEVEL[kind] ?? 0)
        const lp = this.ctx.createBiquadFilter()
        lp.type = 'lowpass'
        lp.frequency.value = Math.min(mix.cutoff, 18000)
        out.connect(lp)
        lp.connect(this._spatial(x, z))
        return this._play(kind, o.t ?? this._now(), out, o)
    }

    /** Non-positional one-shot, straight into the bus (so it gets the room). */
    _center(kind, o = {}) {
        if (!this.enabled || !this.ctx) return false
        const out = this.ctx.createGain()
        out.gain.value = fromDb(LEVEL[kind === 'footstep' ? 'own' : kind] ?? 0)
        out.connect(this.bus)
        return this._play(kind, o.t ?? this._now(), out, o)
    }

    _play(kind, t, dest, o) {
        const fn = this['_k_' + kind]
        if (!fn) return false
        fn.call(this, t, dest, o)
        return true
    }

    // ─── the sounds (each takes its start time, its output node and options) ───

    // Every step differs a little in pitch and level, so that running is not a machine
    _k_footstep(t, dest, o) {
        const floor = o.floor || 'tile', r = 0.9 + Math.random() * 0.2
        const v = 7.5 * (o.vol ?? 0.3) * fromDb(FLOOR_LEVEL[floor] ?? 0) * (0.75 + Math.random() * 0.25)
        const len = FLOOR_DECAY[floor] ?? FLOOR_DECAY.tile
        const g = this._env(dest, v, t, 0.01, len)
        if (floor === 'metal') {                                   // a dull plate, no bright ring
            this._osc('sine', 610 * r, t, len, g, 540 * r)
            this._osc('sine', 170 * r, t, len, g, 110 * r)
            this._noise(t, 0.08, this._filter('bandpass', 1700 * r, 1, g))
        } else if (floor === 'moss') {
            this._noise(t, len, this._filter('lowpass', 600 * r, 0.7, g))
            this._osc('sine', 75 * r, t, len, g, 45)
        } else if (floor === 'carpet' || floor === 'soil') {      // a dull, soft thump
            this._noise(t, len, this._filter('lowpass', (floor === 'soil' ? 480 : 320) * r, 0.7, g))
            this._osc('sine', 70 * r, t, len, g, 48)
        } else if (floor === 'grate') {                            // a loose metal grid: a low clank and a short ring
            this._osc('sine', 410 * r, t, len, g, 370 * r)
            this._osc('sine', 760 * r, t, len, g, 700 * r)
            this._noise(t, 0.08, this._filter('bandpass', 1900 * r, 1, g))
        } else if (floor === 'glass') {                            // a crunch: two short bursts
            this._noise(t, 0.05, this._filter('bandpass', 1900 * r, 0.8, g))
            this._noise(t + 0.045, len - 0.04, this._filter('bandpass', 2300 * r, 0.9, g))
        } else if (floor === 'water') {
            this._noise(t, len, this._filter('bandpass', 700 * r, 0.9, g))
            this._osc('sine', 900 * r, t + 0.06, 0.06, this._env(dest, v * 0.2, t + 0.06, 0.008, 0.05), 600 * r)
        } else {                                                   // tile: a soft sole, no click
            this._noise(t, len, this._filter('bandpass', 1400 * r, 0.7, g))
            this._osc('sine', 180 * r, t, len, g, 110 * r)
        }
    }

    _k_creak(t, dest, o) {
        const v = o.vol ?? 0.3
        const g = this._env(dest, 0.25 * v, t, 0.05, 0.9)
        const f = this._filter('lowpass', 380, 1.2, g)
        const s = this._osc('sawtooth', 110, t, 0.9, f)
        if (s) { s.frequency.linearRampToValueAtTime(80, t + 0.6); s.frequency.linearRampToValueAtTime(150, t + 0.9) }
    }

    _k_thud(t, dest, o) {
        const v = o.vol ?? 0.3
        this._noise(t, 0.18, this._filter('lowpass', 250, 0.7, this._env(dest, 0.45 * v, t, 0.002, 0.16)))
        const g = this._env(dest, 0.5 * v, t, 0.002, 0.2)
        const s = this._osc('sine', 85, t, 0.22, g)
        if (s) s.frequency.exponentialRampToValueAtTime(35, t + 0.18)
    }

    _k_door(t, dest, o) { this._k_creak(t, dest, o); this._k_thud(t, dest, o) }

    _k_locker(t, dest, o) {
        const v = o.vol ?? 0.3
        const g = this._env(dest, 0.12 * v, t, 0.008, 0.3)
        for (const f of [310, 540, 860]) this._osc('sine', f, t, 0.3, g)
        this._noise(t, 0.08, this._filter('bandpass', 1300, 1, this._env(dest, 0.3 * v, t, 0.006, 0.08)))
    }

    _k_firstaid(t, dest, o) {
        const v = o.vol ?? 0.3
        this._noise(t, 0.05, this._filter('bandpass', 1500, 1, this._env(dest, 0.4 * v, t, 0.006, 0.04)))
        this._noise(t + 0.05, 0.2, this._filter('bandpass', 1900, 0.7, this._env(dest, 0.15 * v, t + 0.05, 0.03, 0.16)))
        this._osc('sine', 440, t + 0.12, 0.3, this._env(dest, 0.12 * v, t + 0.12, 0.02, 0.28))
    }

    _k_monitor(t, dest, o) {
        this._osc('sine', 660, t, 0.12, this._env(dest, 0.6 * (o.vol ?? 0.3), t, 0.015, 0.1))
    }

    _k_hiss(t, dest, o) {                                          // the exit opens: air, not a whistle
        const f = this._filter('bandpass', 1300, 0.6, this._env(dest, 2.5 * (o.vol ?? 0.3), t, 0.35, 1.4))
        f.frequency.setValueAtTime(1300, t)
        f.frequency.exponentialRampToValueAtTime(500, t + 1.7)
        this._noise(t, 1.75, f)
    }

    _k_netshot(t, dest, o) {                                       // a thump of air and a falling tone
        const v = o.vol ?? 1
        this._noise(t, 0.12, this._filter('bandpass', 700, 0.8, this._env(dest, 4 * v, t, 0.006, 0.11)))
        this._osc('triangle', 380, t, 0.17, this._env(dest, 2 * v, t, 0.006, 0.16), 90)
    }

    _k_nethit(t, dest) {
        this._osc('triangle', 190, t, 0.26, this._env(dest, 0.6, t, 0.008, 0.25), 55)
    }

    _k_hurt(t, dest) {
        this._osc('sawtooth', 120, t, 0.25, this._filter('lowpass', 300, 0.7, this._env(dest, 0.6, t, 0.01, 0.24)), 40)
    }

    _k_chime(t, dest) {
        [392, 494, 587].forEach((f, i) => this._osc('sine', f, t + i * 0.1, 0.36, this._env(dest, 0.25, t + i * 0.1, 0.04, 0.32)))
    }

    _k_panic(t, dest) {
        this._osc('triangle', 420, t, 0.4, this._filter('lowpass', 900, 0.7, this._env(dest, 0.35, t, 0.03, 0.36)), 160)
    }

    _k_beep(t, dest) {                                             // calming a monitor: a soft, low blip
        this._osc('sine', 520, t, 0.14, this._env(dest, 0.24, t, 0.02, 0.12))
    }

    _k_chord(t, dest, o) {
        (o.freqs || []).forEach((f, i) => {
            const s = t + i * 0.15
            this._osc('sine', f, s, 0.8, this._env(dest, 0.3, s, 0.08, 0.72))
        })
    }

    /** Heart pulse: two low thumps. o.vol (peak), o.bright (lowpass cutoff). */
    _k_pulse(t, dest, o) {
        const vol = o.vol ?? 0.2, bright = o.bright ?? 300
        for (const [dt, f] of [[0, 55], [0.13, 48]]) {
            const lp = this._filter('lowpass', bright, 0.7, dest)
            this._osc('sine', f, t + dt, 0.12, this._env(lp, vol, t + dt, 0.018, 0.1))
        }
    }

    /** One lub of the big heart (src/heartMesh.js beat). o.amp = peak. */
    _k_heart(t, dest, o) {
        const g = this._env(dest, o.amp ?? 0.5, t, 0.02, 0.18)
        const s = this._osc('sine', 42, t, 0.2, g)
        if (s) s.frequency.exponentialRampToValueAtTime(30, t + 0.18)
    }

    _k_drip(t, dest, o) {
        this._osc('sine', 1100, t, 0.07, this._env(dest, 1.2 * (o.vol ?? 0.3), t, 0.006, 0.06), 650)
    }

    _k_wood(t, dest, o) {
        const g = this._env(dest, 0.12 * (o.vol ?? 0.3), t, 0.2, 1.2)
        const f = this._filter('lowpass', 300, 1, g)
        const s = this._osc('sawtooth', 90, t, 1.4, f)
        if (s) s.frequency.linearRampToValueAtTime(130, t + 0.7)
    }

    _k_clang(t, dest, o) {
        const v = o.vol ?? 0.3, g = this._env(dest, 0.1 * v, t, 0.002, 0.9)
        this._osc('sine', 270, t, 0.9, g)
        this._osc('sine', 430, t, 0.9, g)
        this._noise(t, 0.05, this._filter('bandpass', 1300, 1, this._env(dest, 0.15 * v, t, 0.006, 0.05)))
    }

    _k_knock(t, dest, o) {
        const v = o.vol ?? 0.3
        this._osc('sine', 330, t, 0.12, this._env(dest, 0.6 * v, t, 0.006, 0.11), 210)
    }

    /** Three short breaths without words, close by. */
    _k_whisper(t, dest, o) {
        const v = o.vol ?? 0.3
        for (const [at, len, f] of [[0, 0.22, 1700], [0.27, 0.16, 2200], [0.48, 0.4, 1400]]) {
            this._noise(t + at, len, this._filter('bandpass', f, 1.8, this._env(dest, 0.5 * v, t + at, 0.07, len)))
        }
    }

    _k_glass(t, dest, o) {
        this._osc('sine', 980, t, 1.6, this._env(dest, 0.5 * (o.vol ?? 0.3), t, 0.12, 1.4))
    }

    /** Jump scare, timed to the picture: 0 face appears (low hit), 0-0.12 s short breath in, 0.12-0.5 s the mouth tears
     *  open (layered scream: tanh-driven voice, tearing noise sweep), 0.5-1.6 s it stays, then it fades. Attack 60 ms. */
    _k_jump(t, dest, o) {
        const amp = o.vol ?? 1
        if (!this._jumpCurve) {
            this._jumpCurve = new Float32Array(512)
            for (let i = 0; i < 512; i++) this._jumpCurve[i] = Math.tanh((i / 511 * 2 - 1) * 4)
        }
        // the whole scream goes through one level envelope (the ceiling is set after it, not here)
        const g = this.ctx.createGain()
        g.gain.setValueAtTime(0.0001, t)
        g.gain.exponentialRampToValueAtTime(JUMP_PEAK * amp, t + 0.06)     // attack 60 ms
        g.gain.setValueAtTime(JUMP_PEAK * amp * 0.85, t + 0.12)           // the tear starts
        g.gain.exponentialRampToValueAtTime(JUMP_PEAK * amp, t + 0.5)      // mouth fully open
        g.gain.setValueAtTime(JUMP_PEAK * amp * 0.9, t + 1.0)
        g.gain.exponentialRampToValueAtTime(0.0001, t + 1.6)
        g.connect(dest)
        // voiced layer: a driven sawtooth that rises through the tear and falls away
        const shaper = this.ctx.createWaveShaper()
        shaper.curve = this._jumpCurve
        shaper.oversample = '4x'
        shaper.connect(this._filter('lowpass', 1800, 0.6, g))   // a scream from the throat, not a screech
        this._osc('sawtooth', 170, t + 0.12, 1.48, shaper, 300)
        // tearing layer: noise through a bandpass that sweeps up as the mouth opens, then down
        const tear = this.ctx.createBiquadFilter()
        tear.type = 'bandpass'
        tear.Q.value = 5
        tear.frequency.setValueAtTime(1200, t + 0.12)
        tear.frequency.exponentialRampToValueAtTime(2000, t + 0.5)
        tear.frequency.exponentialRampToValueAtTime(700, t + 1.6)
        tear.connect(shaper)
        this._noise(t + 0.12, 1.48, tear)
        // breath in, 0 to 0.12 s: noise rising through the band
        const br = this._filter('bandpass', 900, 1.2, this._env(dest, 0.3 * amp, t, 0.01, 0.14))
        br.frequency.exponentialRampToValueAtTime(2000, t + 0.12)
        this._noise(t, 0.14, br)
        // the low hit on the face's appearance
        this._osc("sine", 60, t, 0.35, this._env(dest, 0.4 * amp, t, 0.012, 0.35), 28)
        this._noise(t, 0.05, this._filter("lowpass", 300, 0.7, this._env(dest, 0.3 * amp, t, 0.008, 0.05)))
    }

    /** Positional breath in (gasp): a rising band of noise, about 0.35 s. */
    _k_gasp(t, dest, o) {
        const v = o.vol ?? 0.3
        const f = this._filter('bandpass', 900, 1.5, this._env(dest, 8.5 * v, t, 0.04, 0.35))   // the gasp: the hunter hears a held breath at 6 m (+8 dB) and 12 m (+3 dB)
        f.frequency.exponentialRampToValueAtTime(2200, t + 0.3)
        this._noise(t, 0.35, f)
    }

    /** Positional lamps dying, about 1 s: a falling hum, three flicker clicks and a last pop. */
    _k_powerdown(t, dest, o) {
        const v = o.vol ?? 0.3
        this._osc('sawtooth', 100, t, 1.0, this._filter('lowpass', 400, 0.7, this._env(dest, 0.5 * v, t, 0.02, 1.0)), 28)
        for (const dt of [0.15, 0.42, 0.66]) {
            this._noise(t + dt, 0.05, this._filter('bandpass', 1700, 1.2, this._env(dest, 3.5 * v, t + dt, 0.006, 0.04)))
        }
        this._osc('sine', 700, t + 0.8, 0.14, this._env(dest, 0.4 * v, t + 0.8, 0.01, 0.12), 420)
    }

    // ─── public API used by main.js ───

    /** Idempotent — safe to call from every user gesture. */
    setListener(x, z, yaw) {
        this.listener = { x, z, yaw }
        this._repanExit()
    }

    /** Positional one-shot, e.g. playAt('door', x, z), playAt('footstep', x, z, {floor: 'metal', los}).
     *  kinds: footstep, door, locker, firstaid, netshot, monitor, hiss, heart, drip, wood, clang, knock, glass. */
    playAt(kind, x, z, o = {}) {
        if (!this.enabled) return false
        this._resume()
        return this._emit(kind, x, z, o)
    }

    /** Server-sent peers only. Each item: {id, x, z, speed, floor, los, hidden}. Hidden or still players are silent. */
    updatePeers(list, dt = 0) {
        if (!this.enabled) return
        this._usePeerList = true
        const seen = new Set()
        for (const p of list || []) {
            if (!p || p.hidden) continue
            seen.add(p.id)
            const sp = p.speed ?? 0
            if (sp <= MOVE_MIN_SPEED) { this._peerSteps.set(p.id, 0); continue }
            const maxDist = p.stepDist ?? MAX_PEER_DIST        // a quiet floor is heard less far, a loud one farther
            if (Math.hypot(p.x - this.listener.x, p.z - this.listener.z) > maxDist) { this._peerSteps.set(p.id, 0); continue }
            const acc = (this._peerSteps.get(p.id) || 0) + sp * dt
            if (acc >= STEP_LEN) {
                this._peerSteps.set(p.id, 0)
                this._resume()
                this._emit('footstep', p.x, p.z, { floor: p.floor || 'tile', vol: 0.3 * (p.stepVol ?? 1), los: p.los !== false, maxDist })
            } else this._peerSteps.set(p.id, acc)
        }
        for (const id of this._peerSteps.keys()) if (!seen.has(id)) this._peerSteps.delete(id)
    }

    /** Heart monitor: beeps once per beat, so it slows down as the player calms. */
    setMonitor(x, z) { this._monitor = x == null ? null : { x, z } }

    /** The big heart (lab / cardiac room). Beats follow the phase of src/heartMesh.js beatHeart. */
    setBigHeart(x, z) { this._heart = x == null ? null : { x, z } }

    /** The exit: state 'closed' | 'powering' (hum) | 'open' (hiss once on opening). */
    setExit(x, z, state) {
        if (!this.enabled) return
        if (!this._exit) this._exit = { x, z, state: 'closed', nodes: null }
        this._exit.x = x; this._exit.z = z
        const prev = this._exit.state
        if (state === prev) { this._repanExit(); return }
        this._exit.state = state
        if (state === 'powering' && !this._exit.nodes) this._startExitHum()
        if (state !== 'powering' && this._exit.nodes) this._stopExitHum()
        if (state === 'open' && prev !== 'open') this._emit('hiss', x, z, { vol: 0.5, maxDist: 40 })
    }

    _startExitHum() {
        const c = this.ctx
        const out = c.createGain()
        out.gain.value = 0
        const pan = this._spatial(this._exit.x, this._exit.z)
        out.connect(pan)
        // a slow throb inside, so that the distance gain (out) stays one plain number
        const throb = c.createGain()
        throb.gain.value = 0.7
        throb.connect(out)
        const a = this._persistOsc('sine', 58, throb), b = this._persistOsc('sine', 116, throb)
        const lfo = this._persistOsc('sine', 0.6, null)
        const lg = c.createGain(); lg.gain.value = 0.3
        if (lfo) { lfo.connect(lg); lg.connect(throb.gain) }
        this._exit.nodes = { out, pan, level: -1, nodes: [a, b, lfo].filter(Boolean) }
        this._repanExit()
    }

    _stopExitHum() {
        const n = this._exit.nodes, t = this._now()
        n.out.gain.setTargetAtTime(0, t, 0.3)                 // fades, then stops
        for (const s of n.nodes) { try { s.stop(t + 1.5) } catch (e) { /* already stopped */ } }
        this._exit.nodes = null
    }

    _repanExit() {
        const n = this._exit && this._exit.nodes
        if (!n) return
        const r = this._rel(this._exit.x, this._exit.z)
        // heard near the exit, gone at HUM_RANGE; only real changes are written to the node
        const level = HUM * this._distanceMix(r.dist).gain * clamp(1 - r.dist / HUM_RANGE, 0, 1)
        if (Math.abs(level - n.level) > 0.05 * HUM * (n.level < 0 ? 0 : 1)) {
            n.level = level
            n.out.gain.setTargetAtTime(level, this._now(), 0.4)
        }
        if (this.phone) n.pan.pan.value = clamp(r.right / Math.max(0.5, r.dist), -1, 1)
        else { n.pan.positionX.value = r.right; n.pan.positionZ.value = -r.fwd }
    }

    // A persistent source (ambience bed, hum). Counted like any source; never stopped unless the bed is rebuilt.
    _persistOsc(type, f, dest) {
        if (!this._free()) return null
        const o = this.ctx.createOscillator()
        o.type = type
        o.frequency.value = f
        if (dest) o.connect(dest)
        o.start()
        return this._track(o)
    }

    _persistNoiseLoop(dest) {
        if (!this._free()) return null
        const s = this.ctx.createBufferSource()
        s.buffer = this._noiseBuf()
        s.loop = true
        s.connect(dest)
        s.start()
        return this._track(s)
    }

    /** Starts the map's ambience bed and its one-shot events. Safe to call again (does nothing while running). */
    startAmbientDrone() {
        if (!this.enabled) return
        this._resume()
        if (this._bed) return
        this._buildBed()
        this._evLeft = 20 + Math.random() * 5
    }

    /** Hospital: hum. Lab: fans (a filtered noise loop). Overgrown: a low room tone only. Every map: a low drone.
     *  All of it goes through one gain (_tickBed): quiet, coming and going, a little stronger with fear. */
    _buildBed() {
        const c = this.ctx
        this._bed = true
        const bed = c.createGain()
        bed.gain.value = 0                                    // fades in
        bed.connect(this.bus)
        this._bedGain = bed
        this._bedTarget = -1
        this._bedNodes.push(bed, this._persistOsc('sine', 48, bed))
        if (this.mapId === 'hospital') {
            const hum = c.createGain(); hum.gain.value = BED.hum; hum.connect(bed)
            this._bedNodes.push(hum, this._persistOsc('sine', 100, hum))
        }
        if (this.mapId === 'lab') {
            const fan = c.createGain(); fan.gain.value = BED.fan; fan.connect(bed)
            this._bedNodes.push(fan, this._persistNoiseLoop(this._filter('lowpass', 420, 0.5, fan)))   // a low rumble
        }
    }

    /** The ambience comes and goes over 50 s (never the same constant tone) and is gone before a scare (hush). */
    _tickBed(dt) {
        if (!this._bedGain) return
        this._bedTime += dt
        const swell = 0.3 + 0.7 * (0.5 - 0.5 * Math.cos(this._bedTime * 2 * Math.PI / BED.period))
        const target = this._hushed ? 0.0001 : (BED.calm + this.fear * BED.fear) * swell
        // only real changes are written to the node, not one per frame
        if (this._bedTarget >= 0 && Math.abs(target - this._bedTarget) < 0.08 * BED.calm) return
        this._bedTarget = target
        this._bedGain.gain.setTargetAtTime(target, this._now(), this._hushed ? 0.5 : 2.5)
    }

    _stopBed() {
        for (const n of this._bedNodes) { if (n && n.stop) { try { n.stop() } catch (e) { /* stopped already */ } } if (n && n.disconnect) n.disconnect() }
        this._bedNodes = []
        this._bed = null
        this._bedGain = null
    }

    /** Switch the ambience to another map. */
    setMap(id) {
        if (this.mapId === id) return
        this.mapId = id
        if (this._bed) { this._stopBed(); this._buildBed() }
    }

    // Rare one-shots at random places, at least 20 s apart. Faster as fear rises.
    _tickAmbience(dt) {
        if (!this._bed || this._directed) return
        this._evLeft -= dt
        if (this._evLeft > 0) return
        this._evLeft = 20 + Math.random() * 15 * (1 - clamp(this.fear, 0, 1))
        const kinds = { hospital: ['clang', 'knock'], lab: ['glass', 'clang'], overgrown: ['drip', 'wood'] }[this.mapId] || ['drip']
        const kind = kinds[Math.floor(Math.random() * kinds.length)]
        const a = Math.random() * Math.PI * 2, d = 9 + Math.random() * 9
        this._emit(kind, this.listener.x + Math.cos(a) * d, this.listener.z + Math.sin(a) * d, { vol: 0.5, maxDist: 40, los: false })
    }

    // ─── LOCAL PLAYER SOUNDS (non-positional) ───

    playCalmBeep() { if (this.enabled) { this._resume(); this._center('beep') } }

    /** The floor under the player: its sound and how loud a step is there. */
    setOwnFloor(floor, vol = 1) { this._ownFloor = floor; this._ownStepVol = vol }

    playFootstep(volume = 0.3) { if (this.enabled) { this._resume(); this._center('footstep', { vol: Math.min(volume, OWN_STEP_MAX) * (this._ownStepVol ?? 1), floor: this._ownFloor }) } }

    /** Before a scare the background goes away (true) and comes back slowly (false). */
    hush(on) { this._hushed = !!on }

    /** true: src/scareDirector.js decides when the odd noises happen, not the timer here. */
    setDirected(on) { this._directed = !!on }

    /** A scare close to the player. angle: radians from the view direction (PI = behind), dist in metres. */
    playScareAt(kind, angle, dist) {
        if (!this.enabled) return false
        this._resume()
        const yaw = this.listener.yaw + angle
        return this._emit(kind, this.listener.x - Math.sin(yaw) * dist, this.listener.z - Math.cos(yaw) * dist, { vol: 0.9, maxDist: 40 })
    }

    /** fearLevel 0..1: the player's own heartbeat, duller at rest and sharper with fear. */
    /** true: the heartbeat sound follows the server beat (the steady ring calls playHeartbeat), not the bpm */
    setServerBeat(on) { this._serverBeat = !!on }

    playHeartbeat(fearLevel = 0, volume = null) {
        if (!this.enabled) return
        this._resume()
        const fear = clamp(fearLevel, 0, 1)
        // volume: an explicit level (the heart is kept quiet, see heartSound.js) or the old curve
        this._center('pulse', { vol: volume ?? 0.02 + fear * 0.03, bright: 140 + fear * 260 })
    }

    playNetFire() { if (this.enabled) { this._resume(); this._center('netshot', { vol: 1 }) } }

    playNetHit() { if (this.enabled) { this._resume(); this._center('nethit') } }

    playJumpscareStinger() { if (this.enabled) { this._resume(); this._center('jump', { vol: 1 }) } }

    playVoicePanicCue() { if (this.enabled) { this._resume(); this._center('panic') } }

    playGameOver(winner) {
        if (!this.enabled) return
        this._resume()
        this._center('chord', { freqs: winner === 'hunter' ? [440, 554, 659, 880] : [220, 185, 165, 140] })
    }

    playDoorCreak() { if (this.enabled) { this._resume(); this._center('creak', { vol: 0.3 }) } }

    /** Heavy thud for a door; distance attenuates it when given (no position). */
    playDoorThud(distance = 0) {
        if (!this.enabled) return
        this._resume()
        this._center('thud', { vol: Math.max(0.05, this._distanceMix(distance).gain) })
    }

    playDamageTaken() { if (this.enabled) { this._resume(); this._center('hurt') } }

    playHealthPickup() { if (this.enabled) { this._resume(); this._center('chime') } }

    /** Single peer (kept for callers that only know one distance). Prefer updatePeers(). */
    playPeerFootstep(peerDistance, isLineOfSight) {
        if (!this.enabled || peerDistance > MAX_PEER_DIST) return
        this._resume()
        const mix = this._distanceMix(peerDistance, isLineOfSight)
        this._center('footstep', { vol: 0.3 * mix.gain, floor: 'tile' })
    }

    /** Main loop. Footsteps follow real movement. fearLevel moves the drone, events and the big heart. */
    update(dt, fearLevel, isMoving, bpm, peerDistance = Infinity, isLineOfSight = true, moveSpeed = null, peerSpeed = null) {
        if (!this.enabled) return
        this.fear = clamp(fearLevel, 0, 1)

        // Own footsteps: one per OWN_STEP_LEN metres travelled
        if (moveSpeed !== null && moveSpeed > MOVE_MIN_SPEED) {
            this._stepDist += moveSpeed * dt
            if (this._stepDist >= OWN_STEP_LEN) { this._stepDist = 0; this.playFootstep(0.08 + this.fear * 0.01) }
        } else this._stepDist = 0
        void isMoving

        // Heartbeat: from the bpm, unless the server beat drives it (setServerBeat)
        this.heartbeatInterval = 60 / Math.max(bpm, 40)
        if (!this._serverBeat) {
            this.heartbeatTimer += dt
            if (this.heartbeatTimer >= this.heartbeatInterval) { this.heartbeatTimer = 0; if (this.fear >= HEART_FROM) this.playHeartbeat(this.fear) }
        }

        // Single peer (only when main does not use updatePeers)
        if (!this._usePeerList && peerDistance < MAX_PEER_DIST && peerSpeed !== null && peerSpeed > MOVE_MIN_SPEED) {
            this._peerStepDist += peerSpeed * dt
            if (this._peerStepDist >= STEP_LEN) { this._peerStepDist = 0; this.playPeerFootstep(peerDistance, isLineOfSight) }
        } else this._peerStepDist = 0

        // Heart monitor: a beep on every few beats of the player's pulse, MONITOR_GAP seconds apart at least
        if (this._monitor) {
            this._monitorTimer += dt
            const beat = 60 / clamp(bpm, 40, 190), iv = beat * Math.ceil(MONITOR_GAP / beat)
            if (this._monitorTimer >= iv) { this._monitorTimer = 0; this._emit('monitor', this._monitor.x, this._monitor.z, { vol: 0.35, maxDist: 18 }) }
        }

        this._tickBed(dt)

        // Big heart: same phase clock as heartMesh.beatHeart (period 1.2 s / (1 + 0.9 fear))
        if (this._heart) {
            const rate = (1 + 0.9 * this.fear) / 1.2
            const prev = this._heartPhase
            this._heartPhase = prev + dt * rate
            for (let n = Math.floor(prev) - 1; n <= Math.floor(this._heartPhase); n++) {
                for (const [k, amp] of [[HEART_LUB, 0.5], [HEART_DUB, 0.25]]) {
                    const target = n + k
                    if (target > prev && target <= this._heartPhase) this._emit('heart', this._heart.x, this._heart.z, { amp, maxDist: 14 })
                }
            }
        }

        this._tickAmbience(dt)
    }

    setMasterVolume(v) {
        this.masterVolume = v
        if (this.masterGain) this.masterGain.gain.value = v
    }
}

const JUMP_PEAK = 0.23     // the scream's own peak before LEVEL.jump; the voice is saturated (tanh), so this gain is its level
