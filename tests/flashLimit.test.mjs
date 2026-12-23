// The red hit flash and the voice panic glow share one gap: together at most 3 full-screen flashes in any second.
import test from 'node:test'
import assert from 'node:assert/strict'

globalThis.localStorage = { getItem: () => null, setItem: () => {} }
const { HUD } = await import('../src/hud.js')

test('hits and voice panic as fast as they can come: 3 flashes a second at most', () => {
    const at = []
    let now = 5000
    globalThis.performance.now = () => now
    globalThis.window = { clearTimeout() {}, setTimeout() {} }
    globalThis.setTimeout = () => 0
    const flash = { style: { set opacity(v) { if (v !== '0') at.push(now) } } }
    globalThis.document = { getElementById: () => flash }
    const hud = Object.assign(Object.create(HUD.prototype), {
        _hitFlashLast: -Infinity, _voicePulseLast: -Infinity,
        voicePulseEl: { classList: { add: () => at.push(now), remove() {} } },
    })
    for (; now < 65000; now += 16) { hud.showVoicePanicPulse(); hud.hitFlash() }
    assert.ok(at.length > 60, 'they do flash')
    const most = Math.max(...at.map((t, i) => at.slice(i).filter(u => u - t < 1000).length))
    assert.ok(most <= 3, `${most} in one second`)
})
