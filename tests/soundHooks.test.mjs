// tests/soundHooks.test.mjs — the game's calls into src/audio.js, checked against a recording fake.
// Run: node --test tests/soundHooks.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSoundHooks, listenerYaw } from '../src/soundHooks.js'

// A fake AudioSystem: every method records its call; the old peer paths throw so a double step cannot pass.
function fakeAudio() {
    const calls = []
    const rec = (name) => (...args) => { calls.push([name, ...args]) }
    const audio = {
        calls,
        setMap: rec('setMap'), setListener: rec('setListener'), setRoom: rec('setRoom'),
        setMonitor: rec('setMonitor'), setBigHeart: rec('setBigHeart'), setExit: rec('setExit'),
        playAt: rec('playAt'), updatePeers: (list, dt) => { calls.push(['updatePeers', list, dt]) },
        update: (...a) => { calls.push(['update', ...a]) },
        playPeerFootstep: () => { throw new Error('old peer footstep path used') },
        updatePeerHeartbeat: () => { throw new Error('old peer heartbeat path used') },
        playFootstep: () => { throw new Error('footsteps are driven by update(), not called directly') },
    }
    return audio
}

const base = (over = {}) => ({
    listener: { x: 0, z: 0, yaw: 0 }, room: { name: 'r', w: 4, d: 4 }, fear: 0.3, bpm: 80, moving: true, speed: 1.2,
    monitors: [], hearts: [], exit: null, peers: [], ...over,
})

const named = (a, n) => a.calls.filter(c => c[0] === n)

test('each frame: the listener is passed, and audio.update runs once', () => {
    const a = fakeAudio()
    const h = createSoundHooks(a)
    h.update(0.016, base({ listener: { x: 3, z: -2, yaw: 1.5 } }))
    assert.deepEqual(named(a, 'setListener')[0], ['setListener', 3, -2, 1.5])
    const u = named(a, 'update')
    assert.equal(u.length, 1)
    assert.equal(u[0][1], 0.016)
    assert.equal(u[0][2], 0.3)          // fear
    assert.equal(u[0][3], true)         // moving
    assert.equal(u[0][7], 1.2)          // own speed drives own footsteps
})

test('other players: only the ones the server sent, never hidden ones', () => {
    const a = fakeAudio()
    const h = createSoundHooks(a)
    h.update(0.1, base({
        peers: [
            { id: 'p1', x: 4, z: 0, sent: true, los: true },
            { id: 'p2', x: 5, z: 0, sent: false },
            { id: 'p3', x: 6, z: 0, sent: true, hidden: true },
        ],
    }))
    const list = named(a, 'updatePeers')[0][1]
    assert.deepEqual(list.map(p => p.id), ['p1'])
})

test('other players: speed comes from sent positions, floor from the map, line of sight passed on', () => {
    const a = fakeAudio()
    const h = createSoundHooks(a)
    h.setMap('lab')
    h.update(0.5, base({ peers: [{ id: 'p1', x: 4, z: 0, sent: true, los: false }] }))
    h.update(0.5, base({ peers: [{ id: 'p1', x: 5, z: 0, sent: true, los: false }] }))
    const second = named(a, 'updatePeers')[1][1][0]
    assert.equal(second.speed, 2)       // 1 m in 0.5 s
    assert.equal(second.floor, 'metal')
    assert.equal(second.los, false)
})

test('a player who leaves the list is forgotten', () => {
    const a = fakeAudio()
    const h = createSoundHooks(a)
    h.update(0.1, base({ peers: [{ id: 'p1', x: 4, z: 0, sent: true }] }))
    h.update(0.1, base({ peers: [] }))
    h.update(0.1, base({ peers: [{ id: 'p1', x: 9, z: 0, sent: true }] }))
    assert.equal(named(a, 'updatePeers')[2][1][0].speed, 0)   // no old position to measure from
})

test('no old peer path: updatePeerHeartbeat and playPeerFootstep are never called', () => {
    const a = fakeAudio()
    const h = createSoundHooks(a)
    assert.doesNotThrow(() => h.update(0.1, base({ peers: [{ id: 'p1', x: 4, z: 0, sent: true }] })))
})

test('room: setRoom only when the room changes, hall when the area is over 80 m2', () => {
    const a = fakeAudio()
    const h = createSoundHooks(a)
    h.update(0.1, base({ room: { w: 4, d: 4 } }))
    h.update(0.1, base({ room: { w: 4, d: 4 } }))
    h.update(0.1, base({ room: { w: 10, d: 10 } }))
    h.update(0.1, base({ room: { w: 10, d: 10 } }))
    assert.deepEqual(named(a, 'setRoom').map(c => c[1]), ['corridor', 'hall'])
})

test('monitor: the nearest one in the room within 8 m is heard; none when out of range or in another room', () => {
    const a = fakeAudio()
    const h = createSoundHooks(a)
    h.update(0.1, base({ monitors: [{ x: 2, z: 1, room: 'r' }, { x: 3, z: 0, room: 'r' }, { x: 9, z: 9, room: 'other' }] }))
    h.update(0.1, base({ monitors: [{ x: 20, z: 0, room: 'r' }] }))
    h.update(0.1, base({ monitors: [{ x: 1, z: 0, room: 'other' }] }))
    assert.deepEqual(named(a, 'setMonitor').map(c => [c[1], c[2]]), [[2, 1], [null, null]])
})

test('big heart: Lab only, set when it appears, cleared off the Lab', () => {
    const a = fakeAudio()
    const h = createSoundHooks(a)
    h.setMap('lab')
    h.update(0.1, base({ hearts: [{ x: 14, z: 4 }] }))
    h.update(0.1, base({ hearts: [{ x: 14, z: 4 }] }))
    h.setMap('hospital')
    h.update(0.1, base({ hearts: [{ x: 14, z: 4 }] }))
    assert.deepEqual(named(a, 'setBigHeart').map(c => [c[1], c[2]]), [[14, 4], [null, null]])
})

test('exit: closed, powering, open each reach the audio once', () => {
    const a = fakeAudio()
    const h = createSoundHooks(a)
    for (const st of ['closed', 'closed', 'powering', 'powering', 'open', 'open']) {
        h.update(0.1, base({ exit: { x: -22, z: 6, state: st } }))
    }
    assert.deepEqual(named(a, 'setExit').map(c => c[3]), ['closed', 'powering', 'open'])
})

test('events: doors, lockers, first aid and other hunters\' nets play at their place; unknown kinds do nothing', () => {
    const a = fakeAudio()
    const h = createSoundHooks(a)
    h.event('door', 1, 2)
    h.event('locker', 3, 4)
    h.event('firstaid', 5, 6)
    h.event('net', 7, 8)
    h.event('nonsense', 9, 9)
    assert.deepEqual(named(a, 'playAt').map(c => c.slice(1)), [
        ['door', 1, 2], ['locker', 3, 4], ['firstaid', 5, 6], ['netshot', 7, 8],
    ])
})

test('exit opening event: the exit sound switches to open', () => {
    const a = fakeAudio()
    const h = createSoundHooks(a)
    h.event('exitOpen', -22, 6)
    assert.deepEqual(named(a, 'setExit')[0], ['setExit', -22, 6, 'open'])
})

test('map: the audio follows setMap', () => {
    const a = fakeAudio()
    const h = createSoundHooks(a)
    h.setMap('overgrown')
    assert.deepEqual(named(a, 'setMap')[0], ['setMap', 'overgrown'])
})

test('watching (caught): the listener is the watch camera, passed as it is', () => {
    const a = fakeAudio()
    const h = createSoundHooks(a)
    h.update(0.1, base({ listener: { x: -6, z: 12, yaw: 3.1 } }))
    assert.deepEqual(named(a, 'setListener')[0], ['setListener', -6, 12, 3.1])
})

// ---- yaw from the camera direction (YXZ camera: pitch tilts the view, not the heading) ----
// The camera's world forward for a given yaw and pitch (YXZ order, as three.js's camera uses).
const camDir = (yaw, pitch) => ({ x: -Math.sin(yaw) * Math.cos(pitch), y: Math.sin(pitch), z: -Math.cos(yaw) * Math.cos(pitch) })
// audio.js listener basis from yaw: forward f=(-sin,-cos), right=(-fz, fx)
const basis = (yaw) => { const fx = -Math.sin(yaw), fz = -Math.cos(yaw); return { fx, fz, rx: -fz, rz: fx } }

test('listenerYaw recovers the heading for 8 yaws at pitch -0.3 and 0.4, and a left sound pans left every time', () => {
    const yaws = [0, 0.8, 1.57, 2.2, 3, -2.5, -1.2, -0.4]
    for (const pitch of [-0.3, 0.4]) {
        for (const yaw of yaws) {
            const d = camDir(yaw, pitch)
            const got = listenerYaw(d.x, d.z)
            assert.ok(Math.abs(Math.atan2(Math.sin(got - yaw), Math.cos(got - yaw))) < 1e-9, `yaw ${yaw} pitch ${pitch} -> ${got}`)
            // Through the real hook path: the listener goes to audio.setListener with that yaw
            const a = fakeAudio()
            const h = createSoundHooks(a)
            h.update(0.016, base({ listener: { x: 0, z: 0, yaw: got }, peers: [] }))
            const [, lx, lz, ly] = named(a, 'setListener')[0]
            assert.equal(ly, got)
            // A sound 5 m to the camera's left, and one to the right: left must have negative pan (right-vector dot < 0)
            const b = basis(ly)
            const left = { x: lx - 5 * b.rx, z: lz - 5 * b.rz }
            const right = { x: lx + 5 * b.rx, z: lz + 5 * b.rz }
            const panL = (left.x - lx) * b.rx + (left.z - lz) * b.rz
            const panR = (right.x - lx) * b.rx + (right.z - lz) * b.rz
            assert.ok(panL < 0 && panR > 0, `yaw ${yaw} pitch ${pitch}`)
        }
    }
})

// ---- phasing and hidden peers: silent; prey heartbeat ----
test('phasing and hidden peers are not heard (no steps, not in updatePeers)', () => {
    const a = fakeAudio()
    const h = createSoundHooks(a)
    h.update(0.1, base({ peers: [
        { id: 'p', x: 3, z: 0, sent: true, phasing: true, los: true },
        { id: 'q', x: 4, z: 0, sent: true, hidden: true, los: true },
        { id: 'r', x: 5, z: 0, sent: true, los: true },
    ] }))
    const list = named(a, 'updatePeers')[0][1]
    assert.deepEqual(list.map(p => p.id), ['r'])
})

test('hunter hears the nearest audible prey heartbeat under 10 m at the prey bpm, positional', () => {
    const a = fakeAudio()
    const h = createSoundHooks(a)
    // prey 8 m away: heard; bpm 120 -> one beat every 0.5 s
    const st = (dt, peers, bpm = 120) => base({ preyBpm: bpm, peers })
    const far8 = [{ id: 'p', x: 8, z: 0, sent: true, los: true }]
    for (let i = 0; i < 31; i++) h.update(1 / 60, st(1 / 60, far8))   // ~0.52 s
    const beats = named(a, 'playAt').filter(c => c[1] === 'pulse')
    assert.equal(beats.length, 1)
    assert.equal(beats[0][2], 8)
    assert.equal(beats[0][3], 0)
    // phasing prey at 3 m: silent; prey at 12 m: silent
    const a2 = fakeAudio(); const h2 = createSoundHooks(a2)
    for (let i = 0; i < 120; i++) h2.update(1 / 60, st(1 / 60, [
        { id: 'p', x: 3, z: 0, sent: true, phasing: true, los: true },
        { id: 'q', x: 12, z: 0, sent: true, los: true },
    ]))
    assert.equal(named(a2, 'playAt').filter(c => c[1] === 'pulse').length, 0)
})

// ---- own door echo: skipped within 1 s, expired after, never swallows a later remote change ----
import { createOwnDoorGate } from '../src/soundHooks.js'
test('own door: the server echo within 1 s is skipped once; a rejected press expires and does not swallow a later change', () => {
    let t = 0
    const g = createOwnDoorGate(() => t)
    t = 1000; g.press('d1'); t = 1400
    assert.equal(g.echo('d1'), true, 'echo within 1 s is ours')
    assert.equal(g.echo('d1'), false, 'the echo is used once')
    t = 2000; g.press('d2')                      // press rejected: no echo arrives
    t = 3200                                     // 1.2 s later a remote change on the same door
    assert.equal(g.echo('d2'), false, 'expired press does not swallow the remote change')
    t = 4000; g.press('d3'); t = 5001
    assert.equal(g.echo('d3'), false, 'just over 1 s later is no longer an echo')
    t = 6000; g.press('d4'); t = 6999
    assert.equal(g.echo('d4'), true, 'just under 1 s is an echo')
})

// ---- blackout: the lamps die where the player stands (positional powerdown) ----
test('powerdown event plays the lamp sound at the place', () => {
    const a = fakeAudio()
    const h = createSoundHooks(a)
    h.event('powerdown', 3, -2)
    assert.deepEqual(named(a, 'playAt')[0], ['playAt', 'powerdown', 3, -2])
})
