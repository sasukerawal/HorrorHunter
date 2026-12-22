// The HUD match clock (src/matchClock.js): what it shows on a reload, before the start and after the exit opens.
// No browser: the pure functions only. Usage: node --test tests/match-clock.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
const { matchSecondsLeft, finalAtFromExit, MATCH_SECONDS } = await import('../src/matchClock.js')

test('the match is 180 s', () => assert.equal(MATCH_SECONDS, 180))

test('before the server has started the clock the time is not known (the HUD shows --:--, never 3:00)', () => {
    assert.equal(matchSecondsLeft({ startedAt: null, serverNow: 1e6, finalAt: null }), null)
    assert.equal(matchSecondsLeft({ startedAt: undefined, serverNow: 1e6, finalAt: null }), null)
})

test('a reloaded page right after the start shows the server time, not 3:00', () => {
    // started 23.8 s ago on the server: 156.2 s left
    assert.equal(matchSecondsLeft({ startedAt: 100000, serverNow: 123800, finalAt: null }), 156.2)
})

test('the clock stops at 0 and never goes negative', () => {
    assert.equal(matchSecondsLeft({ startedAt: 0, serverNow: 200000, finalAt: null }), 0)
})

test('after the exit opens, the end comes from the exit (last 90 s), not from the 3-minute clock', () => {
    // exit opened at server time 120000 with 70 s to go: the match ends at 190000; at 120000 that is 70 s left
    const finalAt = finalAtFromExit({ open: true, room: 'lab', finalLeftMs: 70000 }, 120000)
    assert.equal(finalAt, 190000)
    assert.equal(matchSecondsLeft({ startedAt: 0, serverNow: 120000, finalAt }), 70)   // the 3-minute clock would say 60
})

test('a reload during the last 90 s gets the same end time as a page that saw the exit open', () => {
    const live = matchSecondsLeft({ startedAt: 0, serverNow: 150000, finalAt: 190000 })
    const reloaded = matchSecondsLeft({ startedAt: 0, serverNow: 150000, finalAt: finalAtFromExit({ open: true, finalLeftMs: 40000 }, 150000) })
    assert.equal(reloaded, live)
    assert.equal(reloaded, 40)
})

test('no exit end time while the exit is closed or its end time is unknown', () => {
    assert.equal(finalAtFromExit({ open: false, room: null, finalLeftMs: null }, 5000), null)
    assert.equal(finalAtFromExit({ open: true, room: 'lab', finalLeftMs: null }, 5000), null)
    assert.equal(finalAtFromExit(null, 5000), null)
})
