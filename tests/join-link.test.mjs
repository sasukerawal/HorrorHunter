// The shared room link: parsing, the same code rules as the server, and the texts a player sees.
// Usage: node --test tests/join-link.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { cleanCode, parseJoinHash, joinLink, codeFromText, joinProblem, startHint, waitText } from '../src/joinLink.js'

const server = readFileSync(new URL('../server/session.cjs', import.meta.url), 'utf8')
const alphabet = server.match(/CODE_ALPHABET = '([A-Z0-9]+)'/)[1]

test('the client accepts exactly the letters the server uses', () => {
    assert.equal(Number(server.match(/CODE_LENGTH = (\d+)/)[1]), 6)
    for (let i = 33; i < 127; i++) {
        const c = String.fromCharCode(i)
        assert.equal(cleanCode('ABCDE' + c) !== null, alphabet.includes(c.toUpperCase()), `letter ${c}`)
    }
})

test('parseJoinHash: only #join= with one whole code', () => {
    assert.deepEqual(parseJoinHash('#join=ABC234'), { code: 'ABC234' })
    assert.deepEqual(parseJoinHash('#join=abc234'), { code: 'ABC234' })
    for (const h of ['', '#', '#other', '#joined=ABC234', '#JOIN=ABC234', 'join=ABC234', null, undefined]) assert.equal(parseJoinHash(h), null, String(h))
    for (const h of ['#join=', '#join=ABC23', '#join=ABC2345', '#join=ABC10O', '#join=ABC234&x=1', '#join= ABC23', '#join=ABC23%20', '#join=<img>1', '#join=' + 'A'.repeat(5000)]) {
        assert.deepEqual(parseJoinHash(h), { code: null }, h.slice(0, 30))
    }
})

test('joinLink: the code is in the fragment only, and reads back', () => {
    const u = new URL(joinLink(new URL('https://example.test/game/?debug=1#old'), 'ABC234'))
    assert.equal(u.href, 'https://example.test/game/#join=ABC234')
    assert.equal(u.search, '')
    assert.deepEqual(parseJoinHash(u.hash), { code: 'ABC234' })
})

test('codeFromText: a link, a code with spaces, or nothing', () => {
    assert.equal(codeFromText('Play with me: https://example.test/#join=ABC234 now'), 'ABC234')
    assert.equal(codeFromText(' abc-234\n'), 'ABC234')
    for (const t of ['hello there', 'https://example.test/', 'https://example.test/#join=ABC2345', '', null]) assert.equal(codeFromText(t), null, String(t))
})

test('every reason the server gives for a failed join has its own text', () => {
    for (const m of ['no such lobby', 'lobby full', 'match in progress', 'too many attempts, wait a minute', 'too many lobbies']) {
        assert.ok(server.includes(`'${m}'`), `the server no longer says: ${m}`)
        assert.notEqual(joinProblem(m, 'ABC234'), m)
    }
    assert.equal(joinProblem('something new'), 'something new')
})

test('startHint and waitText', () => {
    assert.match(startHint({ isHost: true, all: 1, here: 1 }), /at least 2 players: share the link/)
    assert.match(startHint({ isHost: true, all: 2, here: 1 }), /PLAY AGAIN/)
    assert.match(startHint({ isHost: false, all: 2, here: 2 }), /host/)
    assert.equal(waitText({ waitedMs: 500 }), '')
    assert.match(waitText({ waitedMs: 500, want: 'host' }), /Connecting/)
    assert.match(waitText({ waitedMs: 5000, want: 'join', code: 'ABC234' }), /waking up.*minute.*ABC234/)
    assert.match(waitText({ waitedMs: 5000, dropped: true }), /Reconnecting/)
    assert.match(waitText({ waitedMs: 80000, want: 'host' }), /Still no answer/)
})
