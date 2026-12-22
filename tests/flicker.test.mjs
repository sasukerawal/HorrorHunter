// tests/flicker.test.mjs — lamps never flash 3 times a second, however many there are and however strong the fear.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createFlicker, flickerAt } from '../src/lampFlicker.js'

// Flash = a drop and a rise of at least 10% (WCAG 2.3.1). Counts the most in any one second.
function mostFlashesPerSecond(v, fps) {
    const turns = []
    let hi = v[0], lo = v[0], dir = 0
    v.forEach((x, i) => {
        hi = Math.max(hi, x); lo = Math.min(lo, x)
        if (dir >= 0 && hi - x >= 0.1) { dir = -1; lo = x; turns.push(i) }
        else if (dir <= 0 && x - lo >= 0.1) { dir = 1; hi = x; turns.push(i) }
    })
    let most = 0
    for (let i = 0; i < turns.length; i++) { let n = 0; while (i + n < turns.length && turns[i + n] - turns[i] < fps) n++; most = Math.max(most, n / 2) }
    return most
}

test('the counter itself: a 5 Hz lamp has 5 flashes a second, a steady one none', () => {
    const wave = (hz, a) => Array.from({ length: 600 }, (_, i) => 0.5 + a * Math.sin(i / 60 * hz * 2 * Math.PI))
    assert.ok(Math.abs(mostFlashesPerSecond(wave(5, 0.4), 60) - 5) <= 0.5)
    assert.equal(mostFlashesPerSecond(wave(5, 0.02), 60), 0)
})

for (const [lamps, strength] of [[1, 0.7], [1, 1], [8, 0.5], [8, 1]]) {
    test(`${lamps} lamp(s) at strength ${strength}: under 3 flashes a second over 10 minutes`, () => {
        const f = Array.from({ length: lamps }, () => createFlicker()), sum = []
        for (let i = 0; i < 600 * 60; i++) sum.push(f.reduce((s, l) => s + flickerAt(l, i / 60, strength, 3), 0) / lamps)
        const most = mostFlashesPerSecond(sum, 60)
        assert.ok(most < 3, 'most in one second: ' + most)
        assert.ok(Math.min(...sum) > 0.1 && Math.max(...sum) <= 1)
    })
}

test('strength 0 is a steady lamp', () => assert.equal(flickerAt(createFlicker(), 5, 0), 1))
