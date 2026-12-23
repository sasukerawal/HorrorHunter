import test from 'node:test'
import assert from 'node:assert/strict'
const mem = { hhSettings: '{"fov":500,"mic":"maybe","volume":0.3}' }
globalThis.localStorage = { getItem: k => mem[k] ?? null, setItem: (k, v) => { mem[k] = v } }
let calm = false
globalThis.matchMedia = () => ({ matches: calm })
const s = await import('../src/settings.js')

test('bad saved values are limited or replaced', () => {
    assert.equal(s.getSetting('fov'), 95)
    assert.equal(s.getSetting('mic'), 'on')
    assert.equal(s.getSetting('volume'), 0.3)
})
test('changes are saved and heard; wrong ones refused', () => {
    const heard = []
    const stop = s.onSetting((n, v) => heard.push([n, v]))
    assert.equal(s.setSetting('invertY', true), true)
    assert.equal(s.setSetting('graphics', 'ultra'), false)
    assert.equal(s.setSetting('toString', 1), false)
    stop(); s.setSetting('volume', 1)
    assert.deepEqual(heard, [['invertY', true]])
    assert.equal(JSON.parse(mem.hhSettings).invertY, true)
})
test('motion follows the device unless chosen', () => {
    assert.equal(s.reducedMotion(), false)
    calm = true; assert.equal(s.reducedMotion(), true)
    s.setSetting('motion', 'full'); assert.equal(s.reducedMotion(), false)
})
