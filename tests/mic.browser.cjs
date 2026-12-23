// tests/mic.browser.cjs — the microphone is asked for only at the first press of talk (V), with two browsers and a
// fake microphone. Checks: no microphone request and no new offer before the press; at the press the
// pressing page asks once and the other page does not; no new offer after the press (replaceTrack only);
// audio arrives at the other page while V is held. The game server runs in this process.
// Needs a built front end: DIST=<folder with index.html>. Usage: DIST=<dist> node tests/mic.browser.cjs
'use strict'
const path = require('path')
const SERVER_DIR = path.join(__dirname, '..', 'server')
// the match, so the test can place the two players close (voice links only between players who are near)
const { Match } = require(path.join(SERVER_DIR, 'match.cjs'))
const place = Match.prototype.place
Match.prototype.place = function (now) { global.__match = this; return place.call(this, now) }
process.env.PORT = process.env.PORT || '5621'
require(path.join(SERVER_DIR, 'index.cjs'))
const { openPage, closeAll } = require('./helpers/browser.cjs')
const { waitUntil, sleep } = require('./helpers/match.cjs')
const { startFrontend } = require('./helpers/servers.cjs')

const FRONT = Number(process.env.FRONT_PORT || 3621)
const DIST = process.env.DIST
if (!DIST) { console.error('set DIST to the built front end'); process.exit(2) }
const results = []
const check = (ok, text) => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${text}`) }

// installed on each page before the game loads: a timed trace of the voice link (no effect on the game)
const TRACE = () => {
    window.__trace = []
    const t0 = performance.now()
    const L = (k, d) => window.__trace.push({ t: Math.round(performance.now() - t0), k, d })
    window.__L = L
    const RPC = window.RTCPeerConnection
    let n = 0
    window.RTCPeerConnection = function (cfg) {
        const pc = new RPC(cfg)
        const id = ++n
        L('pc.new', { id, policy: cfg && cfg.iceTransportPolicy })
        pc.addEventListener('connectionstatechange', () => L('pc.conn', { id, s: pc.connectionState }))
        pc.addEventListener('iceconnectionstatechange', () => L('pc.ice', { id, s: pc.iceConnectionState }))
        pc.addEventListener('signalingstatechange', () => L('pc.sig', { id, s: pc.signalingState }))
        pc.addEventListener('icecandidate', (e) => { if (e.candidate) L('ice.local', { id, typ: (e.candidate.candidate.match(/typ (\w+)/) || [])[1] }); else L('ice.gathered', { id }) })
        pc.addEventListener('track', () => L('pc.track', { id }))
        const sld = pc.setLocalDescription.bind(pc)
        pc.setLocalDescription = async (d) => { L('sld', { id, type: d && d.type }); return sld(d) }
        const srd = pc.setRemoteDescription.bind(pc)
        pc.setRemoteDescription = async (d) => { L('srd.start', { id, type: d && d.type }); await srd(d); L('srd.done', { id, type: d && d.type }) }
        const aic = pc.addIceCandidate.bind(pc)
        pc.addIceCandidate = async (c) => { L('ice.addRemote', { id, typ: c && (c.candidate.match(/typ (\w+)/) || [])[1] }); try { return await aic(c) } catch (e) { L('ice.addRemote.err', { id, msg: String(e.message).slice(0, 90) }); throw e } }
        const ato = pc.addTransceiver.bind(pc)
        pc.addTransceiver = (...a) => { const tx = ato(...a); L('addTransceiver', { id, dir: a[1] && a[1].direction }); return tx }
        return pc
    }
    window.RTCPeerConnection.prototype = RPC.prototype
    const rep = RTCRtpSender.prototype.replaceTrack
    RTCRtpSender.prototype.replaceTrack = function (tr) { L('replaceTrack', { kind: tr && tr.kind }); return rep.call(this, tr) }
}
// installed after the game client is ready: the signalling messages and the voice calls
const TRACE_SOCKET = () => {
    const L = window.__L
    const s = window.__bh.socket
    const e0 = s.emit.bind(s)
    s.emit = (ev, ...a) => { if (ev.startsWith('voice')) L('sock.send', { ev, to: a[0] && a[0].targetId, hasDesc: !!(a[0] && a[0].description), type: a[0] && a[0].description && a[0].description.type }); return e0(ev, ...a) }
    let data = 0
    s.onAny((ev, d) => { if (ev === 'voiceData') { if (data++ === 0) L('sock.recv', { ev, first: true }) } else if (ev.startsWith('voice')) L('sock.recv', { ev, from: d && d.fromId, type: d && d.description && d.description.type }) })
    const v = window.__bh.voice
    for (const name of ['start', 'stop', 'pttHeld']) {
        const f = v[name].bind(v)
        v[name] = (...a) => { L('voice.' + name, { role: a[0] === true || a[0] === false ? undefined : a[0], held: a[0] }); return f(...a) }
    }
}
// installed on each page before the game loads: counts mic requests and SDP offers
const COUNT = () => {
    try { localStorage.setItem('hhMicNote', '1') } catch { /* about:blank */ }   // the mic text was seen: else the first press only shows it
    window.__mic = 0; window.__offers = 0
    const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia = (c) => { if (c && c.audio) window.__mic++; return gum(c) }
    const co = RTCPeerConnection.prototype.createOffer
    RTCPeerConnection.prototype.createOffer = function (...a) { window.__offers++; return co.apply(this, a) }
}

async function main() {
    const front = await startFrontend({ distDir: DIST, port: FRONT, backendPort: Number(process.env.PORT) })
    const host = await openPage(`http://127.0.0.1:${FRONT}/`, { width: 1100, height: 650 })
    const join = await openPage(`http://127.0.0.1:${FRONT}/`, { width: 1100, height: 650 })
    try {
        // install the counters before the page scripts run
        await host.page.evaluateOnNewDocument(TRACE)
        await join.page.evaluateOnNewDocument(TRACE)
        await host.page.evaluateOnNewDocument(COUNT)
        for (const [n, pg] of [['host', host.page], ['join', join.page]]) pg.on('console', m => { const t = m.text(); if (m.type() === 'error' || /Voice|WebRTC|ICE|peer/i.test(t)) console.log('  ' + n + ' ' + m.type() + ': ' + t.slice(0, 300)) })
        await join.page.evaluateOnNewDocument(COUNT)
        await host.page.reload(); await join.page.reload()
        await waitUntil(host.page, () => !!(window.__bh && window.__bh.net), null, 60000, 'host client')
        await waitUntil(host.page, () => !!(window.__bh && window.__bh.voice), null, 60000, 'host voice')
        await waitUntil(join.page, () => !!(window.__bh && window.__bh.net), null, 60000, 'join client')
        await waitUntil(join.page, () => !!(window.__bh && window.__bh.voice), null, 60000, 'join voice')
        await host.page.evaluate(TRACE_SOCKET); await join.page.evaluate(TRACE_SOCKET)
        await waitUntil(host.page, () => !!document.getElementById('btn-host'), null, 60000, 'host lobby')
        await host.page.evaluate(() => document.getElementById('btn-host').click())
        await waitUntil(host.page, () => { const t = document.getElementById('room-code')?.textContent || ''; return t.length > 0 && t !== '----' }, null, 20000, 'room code')
        const code = await host.page.$eval('#room-code', e => e.textContent.trim())
        await join.page.type('#code-input', code)
        await join.page.evaluate(() => document.getElementById('btn-join').click())
        await waitUntil(host.page, () => document.querySelectorAll('#player-list li').length === 2, null, 20000, 'two players')
        await host.page.evaluate(() => document.getElementById('btn-start-game').click())
        await waitUntil(host.page, () => window.__bh.net.match.state === 'ingame' || !!window.__bh.player, null, 60000, 'match')
        await waitUntil(host.page, () => window.__bh.player && window.__bh.player.role, null, 60000, 'host role')
        await waitUntil(join.page, () => window.__bh.player && window.__bh.player.role, null, 60000, 'join role')
        // fixture: the two players stand 2 m apart on the server (the walk is not what this test checks)
        {
            const hp = await host.page.evaluate(() => window.__bh.net.match.pid)
            const jp = await join.page.evaluate(() => window.__bh.net.match.pid)
            const a = global.__match.players.get(hp), b = global.__match.players.get(jp)
            b.x = a.x + 2; b.z = a.z
        }
        // let the voice links come up (offers from the start, no microphone)
        const linkT0 = Date.now()
        let linked = false
        try { await waitUntil(host.page, () => [...(window.__bh.voice.peerConnections?.values() ?? [])].some(p => p.connectionState === 'connected'), null, 40000, 'voice link'); linked = true } catch {}
        const linkMs = Date.now() - linkT0
        console.log(`LINK ${linked ? 'connected' : 'NOT connected'} after ${linkMs} ms (from the wait start)`)

        const before = async (p) => p.evaluate(() => ({ mic: window.__mic, offers: window.__offers, slots: (window.__bh.voice._micSlots?.size ?? 0), hasStream: !!window.__bh.voice.localStream }))
        const hb = await before(host.page), jb = await before(join.page)
        check(hb.mic === 0 && jb.mic === 0, `no microphone request at the start (host ${hb.mic}, join ${jb.mic})`)
        check(hb.slots >= 1 && jb.slots >= 1, `each page has a send-and-receive audio slot (host ${hb.slots}, join ${jb.slots})`)
        check(!hb.hasStream && !jb.hasStream, 'no microphone stream yet')

        // the first press on the host: the key V (real keyboard input)
        await host.page.keyboard.down('KeyV')
        await sleep(2500)
        const ha = await before(host.page), ja = await before(join.page)
        check(ha.mic === 1, `the pressing page asks for the microphone once (asks ${ha.mic})`)
        check(ja.mic === 0, `the other page does not ask (asks ${ja.mic})`)
        check(ha.offers === hb.offers && ja.offers === jb.offers, `no new offer for the attach (host ${hb.offers}->${ha.offers}, join ${jb.offers}->${ja.offers})`)

        // audio arrives on the other page while V is held
        const bytes = () => join.page.evaluate(async () => {
            let total = 0
            for (const pc of window.__bh.voice.peerConnections.values()) {
                const st = await pc.getStats()
                st.forEach(r => { if (r.type === 'inbound-rtp' && r.kind === 'audio') total += r.bytesReceived || 0 })
            }
            return total
        })
        const b0 = await bytes(); await sleep(2000); const b1 = await bytes()
        check(b1 > b0, `audio arrives at the other page while V is held (${b0} -> ${b1} bytes)`)
        await host.page.keyboard.up('KeyV')
        await sleep(500)
    } finally {
        if (process.env.TRACE_DIR) {
            const fs = require('fs')
            const tag = process.env.RUN || 'x'
            for (const [n, pg] of [['host', host.page], ['join', join.page]]) {
                const tr = await pg.evaluate(() => window.__trace || []).catch(() => [])
                fs.writeFileSync(path.join(process.env.TRACE_DIR, `run${tag}-${n}.json`), JSON.stringify(tr, null, 1))
            }
        }
        console.log('  page errors host:', JSON.stringify(host.page.__errors || []).slice(0, 400), 'join:', JSON.stringify(join.page.__errors || []).slice(0, 400))
        await closeAll(); await new Promise(r => front.close(r))
    }
    const passed = results.filter(Boolean).length
    console.log(`${passed}/${results.length} checks passed`)
    process.exit(passed === results.length ? 0 : 1)
}
main().catch(async (e) => { console.error('TEST ERROR', e.message); await closeAll().catch(() => {}); process.exit(1) })
