// tests/loudness.browser.cjs: renders the game's sounds in Chrome (tests/audio.browser.html) and checks how loud they are.
// Nobody hears anything: the sounds are rendered offline. Usage: node tests/loudness.browser.cjs [part ...]
const http = require('http')
const fs = require('fs')
const path = require('path')
const puppeteer = require('puppeteer-core')

const ROOT = path.resolve(__dirname, '..')
const PARTS = process.argv.length > 2 ? process.argv.slice(2) : ['loudness', 'levels', 'gasp', 'walk', 'ambience20']
const CHROME = process.env.CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const TYPES = { '.js': 'text/javascript', '.html': 'text/html', '.json': 'application/json' }

const server = http.createServer((req, res) => {
    const file = path.join(ROOT, path.normalize(req.url.split('?')[0]))
    if (!file.startsWith(ROOT + path.sep)) { res.writeHead(403); return res.end() }
    fs.readFile(file, (err, buf) => {
        res.writeHead(err ? 404 : 200, { 'Content-Type': TYPES[path.extname(file)] || 'text/plain' })
        res.end(err ? '' : buf)
    })
})

async function main() {
    await new Promise((r) => server.listen(0, '127.0.0.1', r))
    const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--mute-audio'] })
    let failed = 0
    try {
        for (const part of PARTS) {
            const page = await browser.newPage()
            await page.goto(`http://127.0.0.1:${server.address().port}/tests/audio.browser.html?part=${part}`)
            await page.waitForFunction('window.__audioDone', { timeout: 60000 })
            const { checks } = await page.evaluate('({ checks: window.__audio.checks })')
            for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'} ${part} ${c.name}: ${c.detail}`)
            failed += checks.filter((c) => !c.ok).length
            await page.close()
        }
    } finally { await browser.close(); server.close() }
    console.log(failed ? `${failed} failed` : 'all pass')
    process.exitCode = failed ? 1 : 0
}
main().catch((e) => { console.error(e); process.exit(1) })
