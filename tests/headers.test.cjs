// tests/headers.test.cjs: the security headers in vercel.json, and that they name the documented game server.
// Run: node --test tests/headers.test.cjs
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const ROOT = path.join(__dirname, '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const rules = JSON.parse(read('vercel.json')).headers
const headersFor = (url) => Object.fromEntries(rules.filter((r) => new RegExp(`^${r.source}$`).test(url)).flatMap((r) => r.headers.map((h) => [h.key, h.value])))
const csp = Object.fromEntries(headersFor('/')['Content-Security-Policy'].split(';').map((d) => { const [name, ...v] = d.trim().split(/\s+/); return [name, v] }))
// the address in .env.example, the line "The live server is: ..."
const documented = /live server is: (https:\/\/[a-z0-9.-]+)/.exec(read('.env.example'))[1]

test('the page may connect only to itself and the documented game server, by https and wss', () => {
    assert.deepEqual(csp['connect-src'].filter((s) => /^(https?|wss?):/.test(s)).sort(), [documented, documented.replace(/^https/, 'wss')].sort(),
        'vercel.json and the address in .env.example differ: change them together')
})

test('scripts: own files only, no inline code and no eval', () => {
    assert.deepEqual(csp['default-src'], ["'none'"])
    assert.deepEqual([...csp['script-src']].sort(), ["'self'", "'wasm-unsafe-eval'"])
    assert.deepEqual(csp['frame-ancestors'], ["'none'"])
    for (const d of ['object-src', 'base-uri', 'frame-src', 'form-action']) assert.deepEqual(csp[d], ["'none'"], d)
    const html = read('index.html')
    assert.doesNotMatch(html, /\son[a-z]+\s*=\s*["']/i, 'an inline handler would be blocked')
    assert.doesNotMatch(html, /<script(?![^>]*\ssrc=)[^>]*>/i, 'an inline script would be blocked')
    assert.match(read('src/main.js'), /getElementById\('btn-play-again'\)/, 'PLAY AGAIN has its handler in main.js')
})

test('the other headers are on every path', () => {
    for (const url of ['/', '/index.html', '/assets/index-abc.js', '/models/a.glb']) {
        const h = headersFor(url)
        assert.equal(h['X-Frame-Options'], 'DENY')
        assert.equal(h['X-Content-Type-Options'], 'nosniff')
        assert.ok(h['Referrer-Policy'] && h['Cross-Origin-Opener-Policy'] && h['Content-Security-Policy'])
        assert.match(h['Permissions-Policy'], /microphone=\(self\)/)
        assert.match(h['Permissions-Policy'], /camera=\(\)/)
    }
})

test('only files with a hash in their name are kept for ever', () => {
    assert.match(headersFor('/assets/index-abc.js')['Cache-Control'], /immutable/)
    for (const url of ['/', '/index.html', '/models/a.glb']) assert.equal(headersFor(url)['Cache-Control'], undefined, url)
})

test('a build on Vercel stops when VITE_BACKEND_URL is not the server in the policy', () => {
    const load = (url) => spawnSync(process.execPath, ['--input-type=module', '-e', "await import('./vite.config.js')"],
        { cwd: ROOT, env: { ...process.env, VERCEL: '1', VITE_BACKEND_URL: url }, encoding: 'utf8' })
    assert.equal(load(documented).status, 0)
    assert.equal(load(documented + '/').status, 0)
    for (const url of ['', 'https://other.example']) {
        const r = load(url)
        assert.notEqual(r.status, 0, url)
        assert.match(r.stderr, /connect-src in vercel\.json/)
    }
})
