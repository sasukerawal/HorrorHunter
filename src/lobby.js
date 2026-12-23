// src/lobby.js — Lobby UI (host/join, copy code, multi-player, role assignment)
import { setupInfoOverlay, cycleHeart, syncHeartUi } from './infoOverlay.js'
import { cleanCode, parseJoinHash, joinLink, codeFromText, joinProblem, startHint, waitText } from './joinLink.js'
import { getSetting, setSetting, onSetting } from './settings.js'

const MIC_NOTE_KEY = 'hhMicNote'   // localStorage: the mic text has been on screen on this device

export class Lobby {
    constructor(net) {
        this.net = net
        this.onGameStart = null
        this.isHost = false
        this._pulseTimer = null
        // What the player asked for, kept until the server answers: { kind: 'host' } | { kind: 'join', code }.
        // It is sent only while the connection is up, so nothing is lost while the server wakes up.
        this._want = null
        this._sent = false
        this._inRoom = false
        this._heldLink = null       // a link to another room, opened while this tab still had a seat
        this._offlineAt = performance.now()
        this._dropped = false       // there was a connection before

        this._setupNetEvents()
        this._setupUI()
        this._setupRotateHint()
        this._setupMic()
        this._setupPrivacy()
        this._takeLink()
        window.addEventListener('hashchange', () => this._takeLink())   // the link pasted into a tab that has the game open
        this._waitTimer = setInterval(() => this._showWait(), 1000)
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
            if (this._sent) return
            this._clearLink()
            this._ask({ kind: 'host' })
        })

        document.getElementById('btn-join').addEventListener('click', () => {
            if (this._sent) return
            const typed = document.getElementById('code-input').value
            const code = cleanCode(typed)
            if (!code) return this._setStatus(typed.trim() ? '⚠ A room code has 6 letters and numbers, without I, O, 0 and 1.' : '⚠ Enter a room code first')
            this._clearLink()
            this._ask({ kind: 'join', code })
        })
        // a whole link pasted into the code field: keep only its code
        document.getElementById('code-input').addEventListener('paste', (e) => {
            const code = codeFromText(e.clipboardData?.getData('text') ?? '')
            if (code) { e.preventDefault(); e.target.value = code }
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
                this._copy(code, copyBtn, '📋 COPY')
            })
        }

        // Share the link: the phone's own share sheet, else copy it
        const shareBtn = document.getElementById('btn-share-link')
        shareBtn?.addEventListener('click', async () => {
            const code = this.net.match.code
            if (!this._inRoom || !code) return
            const url = joinLink(location, code)
            if (navigator.share && matchMedia('(pointer: coarse)').matches) {
                try { await navigator.share({ title: 'BIO-HORROR', text: `Join my room ${code}`, url }); return }
                catch (err) { if (err?.name === 'AbortError') return }   // closed by the player; anything else: copy instead
            }
            this._copy(url, shareBtn, '🔗 SHARE LINK')
        })

        // Paste code button — reads clipboard into the code input
        const pasteBtn = document.getElementById('btn-paste-code')
        if (pasteBtn) {
            pasteBtn.addEventListener('click', async () => {
                try {
                    const text = await navigator.clipboard.readText()
                    const code = codeFromText(text)
                    if (!code) this._setStatus('⚠ There is no room code in the copied text.')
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
                this._heldLink = null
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

    /** Copy text; the button says so. When the browser refuses, the text is shown to copy by hand. */
    async _copy(text, btn, label) {
        let ok = false
        try { await navigator.clipboard.writeText(text); ok = true } catch {
            const ta = document.createElement('textarea')
            ta.value = text
            document.body.appendChild(ta)
            ta.select()
            try { ok = document.execCommand('copy') } catch { /* not allowed either */ }
            ta.remove()
            btn.focus({ preventScroll: true })
        }
        if (!ok) return this._say(`Copy this: ${text}`)
        btn.textContent = '✅ COPIED!'
        setTimeout(() => { btn.textContent = label }, 1500)
    }

    // ─── joining: by code, by link, and while the server wakes up ───

    /** Host or join: sent now when connected, else as soon as the connection is there. The last wish counts. */
    _ask(want) {
        this._want = want
        this._sent = false
        this._pump()
    }

    _pump() {
        const w = this._want
        if (!w || this._sent) return
        if (this.net.link() !== 'online') return this._showWait()
        if (this._inRoom) {   // the saved seat came back first: it is never given up without the player
            this._want = null
            if (w.kind === 'join') this._holdLink(w.code, true)
            return
        }
        this._sent = true
        document.getElementById('btn-join').disabled = true
        this._setStatus(w.kind === 'host' ? 'Opening a room…' : `Joining room ${w.code}…`)
        if (w.kind === 'host') this.net.createLobby(document.getElementById('map-select')?.value)
        else this.net.joinLobby(w.code)
        clearTimeout(this._answerTimer)
        this._answerTimer = setTimeout(() => {
            if (this._want !== w || !this._sent) return
            this._settle()
            this._setStatus('⚠ The server did not answer. Try again.')
        }, 12000)
    }

    /** The server has answered: the wish is done, one way or the other */
    _settle() {
        const w = this._want
        this._want = null
        this._sent = false
        this._clearLink()
        document.getElementById('btn-join').disabled = false
        return w
    }

    /** Read #join=CODE from the address. The code stays in the address until it is used, so a reload while waiting still works. */
    _takeLink() {
        const link = parseJoinHash(location.hash)
        if (!link) return
        if (!link.code) {
            this._clearLink()
            return this._say('⚠ This link has no valid room code. Ask for a new link, or type the code.')
        }
        if (this._inRoom) return this._holdLink(link.code)
        document.getElementById('code-input').value = link.code
        if (this._sent) return
        this._ask({ kind: 'join', code: link.code })
    }

    /** A link opened while we have a seat: stay, say so, and keep its code ready for after LEAVE ROOM.
     *  back: the seat was just taken back after a reload, so this may turn out to be a running match. */
    _holdLink(code, back = false) {
        this._clearLink()
        const mine = this.net.match.code
        if (code === mine) return
        document.getElementById('code-input').value = code
        if (back || this._started) this._heldLink = code
        if (this._started) return this._noticeHeldLink()
        this._say(`You are still in room ${mine}. To go to room ${code}: LEAVE ROOM, then JOIN.`)
    }

    _noticeHeldLink() {
        if (!this._heldLink) return
        this._notice(`You are still in your match in room ${this.net.match.code}. The link to room ${this._heldLink} was not used.`, 12000)
        this._heldLink = null
    }

    _clearLink() {
        if (location.hash.startsWith('#join=')) history.replaceState(history.state, '', location.pathname + location.search)
    }

    /** Once a second while there is no connection: say what is going on instead of nothing */
    _showWait() {
        if (this._started || this.net.link() !== 'offline') return
        const waitedMs = performance.now() - this._offlineAt
        const text = waitText({ waitedMs, want: this._want?.kind ?? null, code: this._want?.code, dropped: this._dropped })
        if (!text) return
        this._waiting = true
        this._say(text)
    }

    /** A message where the player is looking: inside the room panel, or under HOST and JOIN */
    _say(text) {
        const room = document.getElementById('start-msg')
        const first = document.getElementById('status-msg')
        const [on, off] = this._inRoom ? [room, first] : [first, room]
        if (off && off.textContent) off.textContent = ''
        if (on && on.textContent !== text) on.textContent = text   // only on change: screen readers read it once
    }

    /** A short line over the game. It takes no clicks and goes away by itself. */
    _notice(text, ms = 9000) {
        let box = document.getElementById('game-notice')
        if (!box) {
            box = document.createElement('div')
            box.id = 'game-notice'
            box.setAttribute('role', 'status')
            document.body.appendChild(box)
        }
        box.textContent = text
        box.classList.add('on')
        clearTimeout(this._noticeTimer)
        this._noticeTimer = setTimeout(() => box.classList.remove('on'), ms)
    }

    // ─── microphone: the switch, and the text that comes before the browser asks ───

    _setupMic() {
        const sw = document.getElementById('btn-mic')
        const sync = () => {
            const on = getSetting('mic') !== 'off'
            if (sw) { sw.textContent = `MICROPHONE: ${on ? 'ON' : 'OFF'}`; sw.setAttribute('aria-checked', String(on)) }
            document.getElementById('btn-test-mic')?.classList.toggle('hidden', !on)
            for (const el of document.querySelectorAll('.mic-when-on')) el.classList.toggle('hidden', !on)
            for (const el of document.querySelectorAll('.mic-when-off')) el.classList.toggle('hidden', on)
            if (!on) this._endMicTest()
        }
        sw?.addEventListener('click', () => setSetting('mic', getSetting('mic') === 'off' ? 'on' : 'off'))
        onSetting((name) => { if (name === 'mic') sync() })
        sync()

        this._micSeen = false
        try { this._micSeen = localStorage.getItem(MIC_NOTE_KEY) === '1' } catch { /* private mode */ }
        if (this._micSeen || typeof IntersectionObserver === 'undefined') return
        // Seen = one of the two mic texts was fully on screen for a moment
        const timers = new Map()
        // the loading screen may cover the text: the observer does not notice that
        const onTop = (el) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) }
        const io = new IntersectionObserver((list) => {
            for (const e of list) {
                clearTimeout(timers.get(e.target))
                if (e.intersectionRatio >= 0.95) timers.set(e.target, setTimeout(() => { if (onTop(e.target)) { this._markMicSeen(); io.disconnect() } }, 1500))
            }
        }, { threshold: [0, 0.95] })
        for (const el of document.querySelectorAll('.mic-short, .mic-note')) io.observe(el)
    }

    _markMicSeen() {
        this._micSeen = true
        try { localStorage.setItem(MIC_NOTE_KEY, '1') } catch { /* private mode: lasts until the page closes */ }
    }

    /** May the browser ask for the mic now? The first time without the text seen: show it as one line, and the next press asks. */
    micExplained() {
        if (this._micSeen) return true
        this._markMicSeen()
        this._notice('Voice chat: press talk again and your browser will ask for the microphone. Others hear you only while you hold it. Voice links can show players in your room your IP address.', 12000)
        return false
    }

    /** Privacy panel: like the credits panel, and the lobby behind it cannot be reached while it is open */
    _setupPrivacy() {
        const panel = document.getElementById('privacy-panel')
        const box = panel?.querySelector('.credits-box')
        if (!box) return
        const behind = [document.querySelector('.lobby-container'), document.getElementById('lobby-test-panel')]
        let from = null
        const show = (on) => {
            panel.classList.toggle('hidden', !on)
            for (const el of behind) if (el) el.inert = on
            if (on) { box.scrollTop = 0; box.focus({ preventScroll: true }) } else from?.focus({ preventScroll: true })
        }
        for (const b of document.querySelectorAll('.open-privacy')) b.addEventListener('click', () => { from = b; show(true) })
        document.getElementById('btn-privacy-close')?.addEventListener('click', () => show(false))
        panel.addEventListener('click', (e) => { if (e.target === panel) show(false) })
        document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !panel.classList.contains('hidden')) show(false) })
        this._closePrivacy = () => { if (!panel.classList.contains('hidden')) show(false) }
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

        if (this._testMicActive) return this._endMicTest()
        if (this._testMicAsking || getSetting('mic') === 'off') return

        if (btn) btn.textContent = '⏳ WAIT…'
        this._testMicAsking = true
        const test = this._testMicId = (this._testMicId ?? 0) + 1

        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
            this._testMicAsking = false
            if (test !== this._testMicId) return stream.getTracks().forEach(t => t.stop())   // switched off, or the match began, while the browser asked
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
            if (btn)   { btn.textContent = '🎙 STOP TEST'; btn.classList.add('active') }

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
            this._testMicAsking = false
            if (test !== this._testMicId) return
            if (micSt) { micSt.textContent = 'No microphone, or the browser blocked it. You can play without one.'; micSt.style.color = '#ffb35c' }
            if (wrap)  wrap.classList.remove('hidden')
            if (btn)   { btn.textContent = '🎙 TEST MIC'; btn.classList.remove('active') }
        }
    }

    /** Stop the test and put its button back */
    _endMicTest() {
        this._stopTestStreams()
        document.getElementById('test-mic-bar-wrap')?.classList.add('hidden')
        const btn = document.getElementById('btn-test-mic')
        if (btn) { btn.textContent = '🎙 TEST MIC'; btn.classList.remove('active') }
    }

    _stopTestStreams() {
        this._testMicId = (this._testMicId ?? 0) + 1   // a request still on its way is not wanted any more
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
        net.on('link', ({ state }) => {
            if (state === 'offline') {
                this._offlineAt = performance.now()
                this._dropped = true
                this._sent = false          // an answer that was on its way is lost: ask again
                document.getElementById('btn-join').disabled = false
                return
            }
            if (this._waiting && !this._want) this._say(this._inRoom ? '' : 'Choose to Host or Join a game')
            this._waiting = false
            this._pump()
        })

        net.on('lobbyCreated', (d) => {
            this._settle()
            this.isHost = true
            this._enterRoom(d.code)
            this._pulseCode()
        })

        net.on('lobbyJoined', (d) => {
            if (net.link() === 'online') this._settle()   // else: our saved seat is back; a link that is waiting is looked at next (_pump)
            this._enterRoom(d.code)
        })

        net.on('lobbyUpdate', (d) => {
            if (d.state !== 'ingame') this._heldLink = null
            this._renderLobby()
        })

        net.on('lobbyError', ({ message }) => {
            if (net.link() === 'rejoining') return   // rejoinFailed says it
            if (!this._inRoom) {
                const w = this._settle()
                return this._setStatus(`⚠ ${joinProblem(message, w?.code)}`)
            }
            const startBtn = document.getElementById('btn-start-game')
            if (startBtn) startBtn.textContent = '🎮 START GAME'
            this._renderLobby()
            this._say(`⚠ ${message}`)
        })

        net.on('rejoinFailed', ({ message }) => {
            this._resetLobby()
            const input = document.getElementById('code-input')
            if (!this._want && net.match.lostCode) input.value = net.match.lostCode   // one press on JOIN to try that room again
            this._setStatus(message)
        })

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

    _enterRoom(code) {
        this._inRoom = true
        this._say('')
        this._setHostedView(true)
        this._showRoom(code)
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
        const why = document.getElementById('start-why')
        const hint = m.state === 'ingame' ? 'The match is running. Taking you back in…'
            : startHint({ isHost: this.isHost, all: n, here: m.roster.filter((p) => p.connected).length })
        if (why && why.textContent !== hint) why.textContent = hint
    }

    // Back to the first screen: after leaving a room
    _resetLobby() {
        this.isHost = false
        this._inRoom = false
        this._sent = false
        this._heldLink = null
        clearInterval(this._pulseTimer)
        document.getElementById('btn-join').disabled = false
        document.getElementById('start-msg').textContent = ''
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
        this._closePrivacy?.()
        this._noticeHeldLink()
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
