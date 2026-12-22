// Bytes per second of in-match traffic for 1v1 and 1v7 (everyone in one room, all moving at 20 Hz)
// Bytes per second of in-match traffic with real clients moving at 20 Hz (match time: 10 s)
const http = require('http')
const { Server } = require('socket.io')
const { io: connect } = require('socket.io-client')
const { attachSession } = require('../server/session.cjs')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function run(n) {
    const srv = http.createServer(); const io = new Server(srv)
    const s = attachSession(io, { manualClock: true, autoTick: false, seed: 3, log: () => {} })
    await new Promise((r) => srv.listen(0, r))
    const url = `http://localhost:${srv.address().port}`
    const cs = []
    for (let i = 0; i < n; i++) cs.push(await new Promise((res) => { const c = connect(url, { transports: ['websocket'], forceNew: true }); c.on('connect', () => res(c)) }))
    cs[0].emit('createLobby', { map: 'lab' }); await sleep(60)
    const code = s.lobbies.keys().next().value
    for (let i = 1; i < n; i++) cs[i].emit('joinLobby', { code })
    await sleep(60); cs[0].emit('startGame', {}); await sleep(60)
    const lobby = s.getLobby(code)
    // worst case: everyone in one room, in sight of each other
    const room = require('../shared/maps/lab.json').rooms.find((r) => r.id === 'specimen-store')
    lobby.match.players.forEach((p, pid) => { p.x = room.x + (pid.length % 3) * 0.5; p.z = room.z + ((pid.charCodeAt(0) % 5) - 2) * 0.5; p.room = 'specimen-store'; p.history = [{ t: 0, x: p.x, z: p.z }]; p.bank = 0; p.bankAt = 0 })
    const base = s.stats.bytes, baseMsg = s.stats.messages
    for (let step = 0; step < 200; step++) {         // 200 x 50 ms = 10 s of match time
        cs.forEach((c, i) => {
            const pid = lobby.players[i].pid
            const p = lobby.match.players.get(pid)
            const dx = (step % 2 ? 0.1 : -0.1)
            c.emit('playerMove', { x: p.x + dx, z: p.z, ry: 0 })
        })
        await sleep(4)
        s.step(50)
    }
    await sleep(60)
    const bytes = s.stats.bytes - base, msgs = s.stats.messages - baseMsg
    console.log(`${n === 2 ? '1v1' : '1v7'}: ${Math.round(bytes / 10)} bytes/s, ${Math.round(msgs / 10)} messages/s (JSON payload + event name, excludes socket.io framing)`)
    s.close(); cs.forEach((c) => c.close()); io.close(); srv.close()
}
(async () => { await run(2); await run(8); process.exit(0) })()
