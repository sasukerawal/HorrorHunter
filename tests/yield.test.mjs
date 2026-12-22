// tests/yield.test.mjs: several jobs may give the page a turn at the same time, and every one of them goes on.
// Regression: with a single slot, the map build and the model loading overwrote each other and the loading bar
// stood still for ever (seen after PLAY AGAIN).
// Run: node --test tests/yield.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

test('yieldTurn wakes every waiting job, in order', async () => {
    const src = fs.readFileSync(new URL('../src/mapRuntime.js', import.meta.url), 'utf8')
    const part = src.slice(src.indexOf('const channel = new MessageChannel()'), src.indexOf('export const yieldTurn'))
    const { nextTurn, channel } = new Function(part + '\nreturn { nextTurn, channel }')()
    const order = []
    const job = async (name) => { for (let i = 0; i < 20; i++) await nextTurn(); order.push(name) }
    const all = Promise.all(['a', 'b', 'c'].map(job)).then(() => 'done')
    const end = await Promise.race([all, new Promise((r) => setTimeout(() => r('stuck'), 2000))])
    channel.port1.close()
    assert.equal(end, 'done')
    assert.deepEqual(order, ['a', 'b', 'c'])
})
