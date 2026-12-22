// src/lobby.js — Lobby UI (host/join, copy code, multi-player, role assignment)
import { setupInfoOverlay, cycleHeart, syncHeartUi } from './infoOverlay.js'
export class Lobby {
    constructor(net) {
        this.net = net
        this.onGameStart = null
        this.isHost = false
        this.joinPending = false
        this._pulseTimer = null

        this._setupNetEvents()
        this._setupUI()
        this._setupRotateHint()
        setupInfoOverlay({
            getRole: () => { const t = document.getElementById('hud-role')?.textContent || ''; return /HUNTER/i.test(t) ? 'hunter' : /PREY/i.test(t) ? 'prey' : null },
            // nobody keeps running: keys and the touch stick are released when the help opens
            onOpen: () => { const pl = window.__bh?.player; if (pl?.keys) for (const name in pl.keys) pl.keys[name] = false; pl?.setTouchMove?.(0, 0) },
        })
    }

    // Portrait phone in the lobby: a dismissible tip, shown once per device, never during a match
    _setupRotateHint() {
        let seen = false
        try { seen = localStorage.getItem('hhRotateHintSeen') === '1' } catch { seen = false }
        if (seen || !matchMedia('(orientation: portrait) and (pointer: coarse)').matches) return
        const box = document.createElement('div')
        box.id = 'rotate-hint'
        box.setAttribute('role', 'status')
        box.innerHTML = '<span>Turn your phone sideways to see more</span><button type="button" class="btn btn-copy" id="rotate-hint-close">OK</button>'
        document.body.appendChild(box)
        box.querySelector('button').addEventListener('click', () => {
            this._hideRotateHint()
            try { localStorage.setItem('hhRotateHintSeen', '1') } catch { /* private mode: the tip may show again */ }
        })
    }

    _hideRotateHint() { document.getElementById('rotate-hint')?.remove() }

    _setupUI() {
        document.getElementById('btn-host').addEventListener('click', () => {
            this.net.createLobby(document.getElementById('map-select')?.value)
            document.getElementById('status-msg').textContent = 'Creating lobby…'
        })


        document.getElementById('btn-join').addEventListener('click', () => {
            if (this.joinPending) return
            const code = document.getElementById('code-input').value.trim().toUpperCase()
            if (code.length < 2) {
                document.getElementById('status-msg').textContent = '⚠ Enter a room code first'
                return
            }
            this.joinPending = true
            document.getElementById('btn-join').disabled = true
            this.net.joinLobby(code)
            document.getElementById('status-msg').textContent = `Joining ${code}…`
        })

        document.getElementById('code-input').addEventListener('keydown', (e) => {
            if (e.key === 'Enter') document.getElementById('btn-join').click()
        })

        // Copy code button
        const copyBtn = document.getElementById('btn-copy-code')
        if (copyBtn) {
            copyBtn.addEventListener('click', () => {
                const code = document.getElementById('room-code').textContent
                if (!code || code === '----') return
                navigator.clipboard.writeText(code).then(() => {
                    copyBtn.textContent = '✅ COPIED!'
                    setTimeout(() => { copyBtn.textContent = '📋 COPY' }, 1500)
                }).catch(() => {
                    const ta = document.createElement('textarea')
                    ta.value = code
                    document.body.appendChild(ta)
                    ta.select()
                    document.execCommand('copy')
                    document.body.removeChild(ta)
                    copyBtn.textContent = '✅ COPIED!'
                    setTimeout(() => { copyBtn.textContent = '📋 COPY' }, 1500)
                })
            })
        }

        // Paste code button — reads clipboard into the code input
        const pasteBtn = document.getElementById('btn-paste-code')
        if (pasteBtn) {
            pasteBtn.addEventListener('click', async () => {
                try {
                    const text = await navigator.clipboard.readText()
                    const code = text.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6)
                    if (code) {
                        document.getElementById('code-input').value = code
                        pasteBtn.textContent = '✅ PASTED!'
                        setTimeout(() => { pasteBtn.textContent = '📋 PASTE' }, 1200)
                    }
                } catch {
                    // Browser blocked clipboard read — prompt user to paste manually
                    const input = document.getElementById('code-input')
                    input.focus()
                    input.select()
                    pasteBtn.textContent = 'CTRL+V'
                    setTimeout(() => { pasteBtn.textContent = '📋 PASTE' }, 1500)
                }
            })
        }

        // Start game button (host only)
        const startBtn = document.getElementById('btn-start-game')
        if (startBtn) {
            startBtn.addEventListener('click', () => {
                const startMsg = document.getElementById('start-msg')
                if (startMsg) startMsg.textContent = ''
                this.net.startGame()
                startBtn.textContent = 'STARTING…'
                startBtn.disabled = true
            })
        }

        // Map choice: only the host can change it, and the server checks that too
        document.getElementById('map-select')?.addEventListener('change', (e) => this.net.setMap(e.target.value))

        document.getElementById('btn-leave-lobby')?.addEventListener('click', () => {
            this.net.leaveLobby()
            this._resetLobby()
        })

        this._setupCredits()
        this._setupTestPanel()
    }

    /** Credits panel: opens from the lobby, closes with its button, the backdrop or Escape */
    _setupCredits() {
        const panel = document.getElementById('credits-panel')
        const open  = () => {
            panel?.classList.remove('hidden')
            const box = panel?.querySelector('.credits-box')
            if (box) box.scrollTop = 0
            document.getElementById('btn-credits-close')?.focus({ preventScroll: true })
        }
        const close = () => { panel?.classList.add('hidden'); document.getElementById('btn-credits')?.focus({ preventScroll: true }) }
        document.getElementById('btn-credits')?.addEventListener('click', open)
        document.getElementById('btn-heart')?.addEventListener('click', () => { cycleHeart() })
        syncHeartUi()
        document.getElementById('btn-credits-close')?.addEventListener('click', close)
        panel?.addEventListener('click', (e) => { if (e.target === panel) close() })
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && panel && !panel.classList.contains('hidden')) close()
        })
    }

    _setupTestPanel() {
        this._testMicStream = null
        this._testMicCtx    = null
        this._testMicActive = false

        document.getElementById('btn-test-mic')?.addEventListener('click', () => this._testMic())
    }

    async _testMic() {
        const btn   = document.getElementById('btn-test-mic')
        const wrap  = document.getElementById('test-mic-bar-wrap')
        const fill  = document.getElementById('test-mic-fill')
        const micSt = document.getElementById('test-mic-status')

        if (this._testMicActive) {
            this._testMicActive = false
            this._testMicStream?.getTracks().forEach(t => t.stop())
            this._testMicStream = null
            try { this._testMicCtx?.close() } catch {}
            this._testMicCtx = null
            if (wrap) wrap.classList.add('hidden')
            if (btn)  { btn.textContent = '🎙 MIC'; btn.classList.remove('active') }
            return
        }

        if (btn) btn.textContent = '⏳ WAIT…'

        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
            this._testMicStream = stream
            const ctx      = new (window.AudioContext || window.webkitAudioContext)()
            this._testMicCtx = ctx
            const source   = ctx.createMediaStreamSource(stream)
            const analyser = ctx.createAnalyser()
            analyser.fftSize = 256
            source.connect(analyser)
            const buf = new Uint8Array(analyser.frequencyBinCount)

            if (wrap)  wrap.classList.remove('hidden')
            if (micSt) { micSt.textContent = 'MIC ACTIVE'; micSt.style.color = '#00ffcc' }
            if (btn)   { btn.textContent = '🎙 STOP'; btn.classList.add('active') }

            this._testMicActive = true
            const tick = () => {
                if (!this._testMicActive) { if (fill) fill.style.width = '0%'; return }
                analyser.getByteFrequencyData(buf)
                const avg = buf.reduce((a, b) => a + b, 0) / buf.length
                if (fill) fill.style.width = `${Math.min(100, avg * 2.8)}%`
                requestAnimationFrame(tick)
            }
            tick()
        } catch (e) {
            if (micSt) { micSt.textContent = 'MIC BLOCKED'; micSt.style.color = '#ff003c' }
            if (wrap)  wrap.classList.remove('hidden')
            if (btn)   { btn.textContent = '🎙 MIC'; btn.classList.remove('active') }
        }
    }

    _stopTestStreams() {
        this._testMicActive = false
        if (this._testMicStream) {
            this._testMicStream.getTracks().forEach(t => t.stop())
            this._testMicStream = null
        }
        try { this._testMicCtx?.close() } catch {}
        this._testMicCtx = null
    }

    _setupNetEvents() {
        const net = this.net
        net.on('lobbyCreated', (d) => {
            this.isHost = true
            this.joinPending = false
            this._setHostedView(true)
            this._showRoom(d.code)
            this._setStatus('👻 Waiting for players to join…')
            this._pulseCode()
        })

        net.on('lobbyJoined', (d) => {
            this.joinPending = false
            document.getElementById('btn-join').disabled = false
            this._setHostedView(true)
            this._showRoom(d.code)
            this._setStatus('⏳ Waiting for host to start…')
        })

        net.on('lobbyUpdate', () => this._renderLobby())

        net.on('lobbyError', ({ message }) => {
            this.joinPending = false
            document.getElementById('btn-join').disabled = false
            const startBtn = document.getElementById('btn-start-game')
            if (startBtn) { startBtn.textContent = '🎮 START GAME'; startBtn.disabled = false }
            const startMsg = document.getElementById('start-msg')
            if (startMsg) startMsg.textContent = `⚠ ${message}`
            this._renderLobby()
            this._setStatus(`⚠ ${message}`)
        })

        net.on('rejoinFailed', ({ message }) => { this._resetLobby(); this._setStatus(message) })

        net.on('matchStarted', () => clearInterval(this._pulseTimer))

        // Our own role comes with `spawned`, which follows `matchStarted`
        net.on('spawned', (d) => this._startGame(d.role))
        // the page was reloaded (or the phone closed it) during a match: go straight back in, not to the lobby
        net.on('state', () => {
            const m = net.match
            if (!this._started && m.state === 'ingame' && !m.ended && m.you?.role && m.hunterId) this._startGame(m.you.role)
        })
    }

    _setStatus(text) {
        document.getElementById('status-msg').textContent = text
    }

    _showRoom(code) {
        document.getElementById('room-code').textContent = code
        document.getElementById('room-code-panel').style.display = 'block'
        this._renderLobby()
    }

    // The player list, host, map and start button, all from the net copy of the lobby
    _renderLobby() {
        const m = this.net.match
        if (!m.code) return
        this.isHost = m.host === m.pid
        const list = document.getElementById('player-list')
        if (list) {
            list.innerHTML = ''
            m.roster.forEach((p, i) => {
                const li = document.createElement('li')
                const you = p.id === m.pid ? ' (you)' : ''
                const host = p.id === m.host ? ' 👑' : ''
                const away = p.connected ? '' : ' · away'
                li.textContent = `Player ${i + 1}${you}${host}${away}`
                list.appendChild(li)
            })
        }
        const n = m.roster.length
        const count = document.getElementById('player-count')
        if (count) count.textContent = `Players: ${n}/8`
        if (m.map && m.map !== this._lastMap) { this._lastMap = m.map; if (this.onMapKnown) this.onMapKnown(m.map) }
        const sel = document.getElementById('map-select')
        if (sel) {
            sel.value = m.map
            sel.disabled = !this.isHost
        }
        const startBtn = document.getElementById('btn-start-game')
        if (startBtn) {
            startBtn.classList.toggle('hidden', !this.isHost)
            startBtn.disabled = n < 2
        }
    }

    // Back to the first screen: after leaving a room
    _resetLobby() {
        this.isHost = false
        this.joinPending = false
        clearInterval(this._pulseTimer)
        document.getElementById('btn-join').disabled = false
        this._setHostedView(false)
        document.getElementById('room-code-panel').style.display = 'none'
        document.getElementById('btn-start-game').classList.add('hidden')
        this._setStatus('Choose to Host or Join a game')
    }

    /** Once in a room, hide HOST and JOIN so the code, player count and START fit on short screens */
    _setHostedView(on) {
        document.querySelector('.lobby-actions')?.classList.toggle('hosted', on)
    }

    _startGame(role) {
        this._started = true
        const m = this.net.match
        const peers = m.roster
            .filter((p) => p.id !== m.pid)
            .map((p) => ({ id: p.id, role: p.id === m.hunterId ? 'hunter' : 'prey' }))
        this._stopTestStreams()
        // Hide lobby
        document.getElementById('ui-overlay').classList.add('hidden')
        this._hideRotateHint()
        // Show HUD
        document.getElementById('hud').classList.remove('hidden')
        if (this.onGameStart) this.onGameStart(role, peers, m.pid)
    }

    _pulseCode() {
        const el = document.getElementById('room-code')
        let bright = true
        clearInterval(this._pulseTimer)
        this._pulseTimer = setInterval(() => {
            el.style.opacity = bright ? '1' : '0.4'
            bright = !bright
        }, 500)
    }
}
