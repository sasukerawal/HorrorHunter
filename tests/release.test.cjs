// tests/release.test.cjs: nothing private goes out with a release. Looks at the tracked files and at a fresh build
// (or the folder in RELEASE_DIST) for things that look like keys, tokens, personal paths or source maps.
// Prints the file name and the rule only, never what was found. It does not look at the Git history.
// Run: node --test tests/release.test.cjs
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const ROOT = path.join(__dirname, '..')
const RULES = {
    'private key': /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    'AWS key': /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
    'GitHub token': /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/,
    'Google key': /\bAIza[0-9A-Za-z_-]{35}/,
    'Slack token': /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
    'sk- key': /(?<![A-Za-z0-9-])sk[-_](?:live[-_]|test[-_]|ant-|proj-)?[A-Za-z0-9_]{20,}/,
    'web token (JWT)': /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\./,
    'key or login given a value': /(?:api[_-]?key|secret|passw(?:or)?d|credential|(?:access|auth)[_-]?token)["']?\s*[:=]\s*["'`]?(?=[A-Za-z0-9+/_-]*\d)[A-Za-z0-9+/_-]{20,}/i,
    'login in an address': /\bhttps?:\/\/[^\s/:@"'`<>${}]+:[^\s/@"'`<>${}]+@/,
    'personal Windows path': /\b[A-Za-z]:[\\/]{1,4}Users[\\/]{1,4}(?!Public\b|<|\.\.\.)[\w.-]+/i,
    'personal path': /(?<![\w.])\/(?:c\/Users|Users|home)\/(?!<)[a-z][\w.-]+\//i,
}
const DIST_RULES = { 'source map link': /[#@]\s*sourceMappingURL=/ }
const PRIVATE_NAME = /(?:^|\/)(?:\.env(?!\.example$)[^/]*|[^/]*\.(?:pem|key|p12|pfx)|id_(?:rsa|ed25519)[^/]*)$/i

function check(base, files, rules) {
    const found = []
    for (const f of files) {
        if (PRIVATE_NAME.test(f)) found.push(`${f}: private file name`)
        if (/\.map$/.test(f)) found.push(`${f}: source map`)
        const full = path.join(base, f)
        if (!fs.existsSync(full) || !fs.statSync(full).isFile()) continue
        const text = fs.readFileSync(full, 'latin1')   // binary files too: models carry text
        for (const [name, re] of Object.entries(rules)) if (re.test(text)) found.push(`${f}: ${name}`)
    }
    return found
}
const report = (found) => assert.ok(found.length === 0, `${found.length} finding(s), values not shown:\n${found.join('\n')}`)

test('the rules find made-up examples and leave ordinary text alone', () => {
    const j = (...a) => a.join('')   // put together here, so this file does not find itself
    const bad = [j('-----BEGIN RSA PRIV', 'ATE KEY-----'), j('AK', 'IA', 'A'.repeat(16)), j('gh', 'p_', 'a1'.repeat(18)), j('AI', 'za', 'b2'.repeat(18)).slice(0, 39), j('xo', 'xb-', '1'.repeat(12)),
        j('"s', 'k-', 'a1'.repeat(12)), j('ey', 'J', 'a'.repeat(12), '.ey', 'J', 'b'.repeat(12), '.c'), j('api', 'Key=', 'a1'.repeat(12)), j('https://me', ':pass1@', 'host.example'),
        j('C:', '\\\\Users\\\\someone\\\\x'), j('C:', '/Us', 'ers/someone/x'), j('"/c/', 'Users/someone/x"')]
    const rules = Object.entries(RULES)
    for (const [i, s] of bad.entries()) assert.ok(rules.some(([, re]) => re.test(s)), `example ${i} is not found`)
    for (const s of ['horror-mask-0123456789abcdef0123456789abcdef', 'token.length === d.token.length', 'https://relay.example:5349/a@b', 'C:/Program Files/Google']) {
        assert.deepEqual(rules.filter(([, re]) => re.test(s)).map(([n]) => n), [], s)
    }
})

test('tracked files', () => {
    const files = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean)
    assert.ok(files.length > 50)
    report(check(ROOT, files, RULES))
})

test('the built page', { timeout: 120000 }, () => {
    let dist = process.env.RELEASE_DIST
    const made = !dist
    if (made) {
        dist = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-release-'))
        const vite = path.join(path.dirname(require.resolve('vite/package.json')), 'bin', 'vite.js')
        execFileSync(process.execPath, [vite, 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, stdio: 'pipe' })
    }
    try {
        const files = fs.readdirSync(dist, { recursive: true }).map((f) => String(f).replace(/\\/g, '/'))
        assert.ok(files.includes('index.html'))
        report(check(dist, files, { ...RULES, ...DIST_RULES }))
    } finally { if (made) fs.rmSync(dist, { recursive: true, force: true }) }
})
