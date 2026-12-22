// The page never asks for the camera, and loads no code from outside the game.
// Static check of the shipped source. Usage: node --test tests/no-camera.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const files = [
    ...readdirSync(join(root, 'src'), { recursive: true }).filter(f => /\.(js|cjs|mjs)$/.test(f)).map(f => join(root, 'src', f)),
    join(root, 'index.html'),
]
const text = files.map(f => readFileSync(f, 'utf8')).join('\n')

test('no video camera request anywhere in the client', () => {
    // every getUserMedia call must be audio only
    const calls = [...text.matchAll(/getUserMedia\(\s*\{([^}]*)\}/g)].map(m => m[1])
    for (const c of calls) assert.ok(!/video\s*:\s*(true|\{)/.test(c), `video requested: ${c.trim().slice(0, 80)}`)
    assert.ok(calls.length >= 1, 'the microphone request should still exist (voice chat)')
})

test('no camera code or camera elements are left', () => {
    for (const word of ['biometric-cam', 'btn-test-cam', 'test-cam', 'VitalLens', 'vitallens', 'FaceLandmarker', 'id="bpm-source"', 'Pulsoid']) {
        assert.ok(!text.includes(word), `still present: ${word}`)
    }
})

test('no code is loaded from outside the game (jsDelivr, Google storage)', () => {
    assert.ok(!text.includes('jsdelivr'), 'jsdelivr referenced')
    assert.ok(!text.includes('storage.googleapis'), 'storage.googleapis referenced')
})
