// main.js cannot be loaded without a browser, so a call to a method that was removed is only found in play.
// This finds such calls by name: every method called on one of our own objects must be defined somewhere in src.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src')
const OWN = 'fearSystem|audio|hud|engine|player|netGun|voice|viewmodel|effectsHook|spectate|minimap|net|soundHooks|heartSound|steadyRing|peerBodies|scares|lobby|features|infoOverlay'
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((f) => f.isDirectory() ? walk(path.join(d, f.name)) : /\.js$/.test(f.name) ? [path.join(d, f.name)] : [])
const files = walk(SRC).map((f) => [path.basename(f), fs.readFileSync(f, 'utf8')])
const all = files.map((f) => f[1]).join('\n')
const defined = (n) => new RegExp('(^|[^.\\w])(async\\s+|get\\s+|function\\s+)?' + n + '\\s*(\\([^)]*\\)\\s*\\{|:|=[^=]|,|\\})', 'm').test(all) || new RegExp('\\.' + n + '\\s*=[^=]').test(all)

test('no call to a method that does not exist', () => {
    const missing = new Set()
    for (const [name, src] of files) {
        for (const m of src.matchAll(new RegExp('\\b(' + OWN + ')\\??\\.([a-zA-Z_]\\w*)\\s*\\(', 'g'))) if (!defined(m[2])) missing.add(name + ': ' + m[1] + '.' + m[2])
    }
    assert.deepEqual([...missing], [])
})
