// The settings reach the game: camera angle, look speed and invert, camera shake, volume, graphics, reduced motion.
import test from 'node:test'
import assert from 'node:assert/strict'

const mem = { hhSettings: '{"graphics":"low"}' }
globalThis.localStorage = { getItem: k => mem[k] ?? null, setItem: (k, v) => { mem[k] = v } }
const device = { matches: false, addEventListener: (_t, fn) => { device.changed = fn } }
globalThis.matchMedia = q => q.includes('reduced-motion') ? device : { matches: false }
const page = new Set(['reduced-motion'])
globalThis.document = { documentElement: { classList: { toggle: (c, on) => on ? page.add(c) : page.delete(c) } } }
globalThis.window = { location: { search: '' }, matchMedia: globalThis.matchMedia }

const s = await import('../src/settings.js')
const motion = await import('../src/motion.js')
const { verticalFov, handScale } = await import('../src/fov.js')
const { Player } = await import('../src/player.js')
const { AudioSystem } = await import('../src/audio.js')
const { graphicsQuality } = await import('../src/assets.js')
const { dipAll, flickerAt, createFlicker } = await import('../src/lampFlicker.js')
const THREE = await import('three')

test('camera angle: the setting in landscape, limited in portrait, the old values at the default', () => {
    assert.equal(verticalFov(75, 16 / 9), 75)
    assert.equal(verticalFov(75, 375 / 667), 90)
    for (const aspect of [0.4, 0.56, 0.8, 0.99, 1.78]) {
        const v = [60, 75, 95].map(f => verticalFov(f, aspect))
        assert.ok(v[0] < v[1] && v[1] < v[2], `the slider works at ${aspect}: ${v}`)
        assert.ok(v[2] <= 102)
    }
    assert.ok(Math.abs(verticalFov(75, 0.999) - verticalFov(75, 1)) < 0.2, 'no jump when the phone is turned')
})
test('the hands keep their place on screen at every angle', () => {
    assert.equal(handScale(75, 1.78), 1)
    assert.equal(handScale(75, 0.56), 1)
    for (const f of [60, 95]) {
        const seen = -0.35 * handScale(f, 1.78) / (0.55 * Math.tan(f * Math.PI / 360))
        assert.ok(Math.abs(seen - -0.35 / (0.55 * Math.tan(75 * Math.PI / 360))) < 1e-9)
    }
})

// only the look and shake parts of the player, without a page or an engine
const looker = () => Object.assign(Object.create(Player.prototype), {
    euler: new THREE.Euler(0, 0, 0, 'YXZ'), camera: new THREE.PerspectiveCamera(), mouseSensitivity: 0.002, isHiding: false,
    shakeTimer: 0, shakeIntensity: 0, shakeAmount: 0, shakeDecay: 5,
})
test('look speed and invert', () => {
    const p = looker()
    p.applyLookDelta(100, 50)
    assert.deepEqual([p.euler.y, p.euler.x], [-0.2, -0.1])
    s.setSetting('sensitivity', 2); s.setSetting('invertY', true)
    const q = looker()
    q.applyLookDelta(100, 50)
    assert.deepEqual([q.euler.y, q.euler.x], [-0.4, 0.2])   // sideways is never inverted
    q.applyLookDelta(0, 1e5)
    assert.ok(q.euler.x < Math.PI / 2, 'never past straight up')
})
test('volume: kept until the sound starts', () => {
    const a = new AudioSystem()
    a.setMasterVolume(0.25)
    assert.equal(a.masterVolume, 0.25)
})
test('graphics: the URL first, then the setting at page load', () => {
    assert.equal(graphicsQuality(), 'low')
    s.setSetting('graphics', 'high')
    assert.equal(graphicsQuality(), 'low', 'a change waits for the next page load')
    window.location.search = '?quality=high'
    assert.equal(graphicsQuality(), 'high')
})
test('reduced motion: page class, listeners, lamps and shake follow at once; full beats the device', () => {
    assert.equal(page.has('reduced-motion'), false)
    const heard = []
    motion.onMotion(c => heard.push(c))
    const p = looker()
    p.shakeCamera(2, 0.3)
    assert.equal(p.shakeTimer, 2)
    device.matches = true; device.changed()
    assert.equal(motion.isCalm(), true)
    assert.equal(page.has('reduced-motion'), true)
    p._applyCameraShake(0.016)
    assert.deepEqual(p.camera.position.toArray(), [0, 0, 0], 'a running shake stops')
    p.shakeCamera(2, 0.3)
    assert.equal(p.shakeTimer, 0)
    assert.equal(dipAll(1000), false)
    const f = createFlicker(1)
    assert.equal(flickerAt(f, 1000, 1), flickerAt(f, 1000.4, 1))
    s.setSetting('motion', 'full')
    assert.equal(motion.isCalm(), false)
    assert.equal(page.has('reduced-motion'), false)
    s.setSetting('motion', 'reduced')
    assert.deepEqual(heard, [true, false, true])
})
test('reset can leave a setting alone', () => {
    s.setSetting('mic', 'off')
    const heard = []
    s.onSetting(n => heard.push(n))
    s.resetSettings(s.SETTING_NAMES.filter(n => n !== 'mic'))
    assert.equal(s.getSetting('mic'), 'off')
    assert.equal(heard.includes('mic'), false)
    assert.equal(s.getSetting('sensitivity'), 1)
})
