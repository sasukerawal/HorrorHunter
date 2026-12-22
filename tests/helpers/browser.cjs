// Browser helpers: puppeteer-core with fake camera/mic, outside hosts blocked,
// optional phone/touch emulation and a fake gamepad.
const puppeteer = require('puppeteer-core')
const fs = require('fs')
const path = require('path')
// one new folder per run under the system temp folder, removed when the process exits
const PROFILES = fs.mkdtempSync(path.join(require('os').tmpdir(), 'hh-profiles-'))
process.on('exit', () => { try { fs.rmSync(PROFILES, { recursive: true, force: true }) } catch {} })

const CHROME = process.env.CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const ARGS = [
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
    '--mute-audio',
    '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows',
    '--no-first-run', '--no-default-browser-check',
    '--ignore-gpu-blocklist', '--enable-gpu-rasterization',
    '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost, EXCLUDE 127.0.0.1',
]

const open = new Set()

// Opens one browser on url. opts: width, height, mobile (phone emulation),
// touch (touch events on), gamepad (install a navigator.getGamepads stub).
async function openPage(url, opts = {}) {
    const { width = 480, height = 270, mobile = false, touch = false, gamepad = false } = opts
    // one browser process per player, each with its own profile folder; real GPU, as tests/measure.cjs
    const dir = path.join(PROFILES, `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`)
    fs.mkdirSync(dir, { recursive: true })
    const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: [...ARGS, `--user-data-dir=${dir}`], protocolTimeout: 120000 })
    browser.__profileDir = dir
    open.add(browser)
    const page = (await browser.pages())[0]
    page.__errors = []
    page.on('pageerror', e => page.__errors.push(String(e)))
    page.on('console', m => {
        const t = m.text()
        if (t.includes('[GAME ERROR]') || t.includes('[GAME PROMISE ERROR]')) page.__errors.push(t)
    })
    await page.setViewport({ width, height, isMobile: mobile, hasTouch: touch, deviceScaleFactor: 1 })
    if (gamepad) {
        await page.evaluateOnNewDocument(() => {
            window.__pads = null
            navigator.getGamepads = () => window.__pads || [null, null, null, null]
        })
    }
    await page.goto(url, { waitUntil: 'load', timeout: 60000 })
    return { browser, page }
}

async function closeBrowser(b) {
    if (!b) return
    open.delete(b)
    try { await b.close() } catch {}
    try { fs.rmSync(b.__profileDir, { recursive: true, force: true }) } catch {}
}

async function closeAll() {
    for (const b of [...open]) await closeBrowser(b)
}

// Standard-layout gamepad. buttons: { index: true }
function pad({ buttons = {}, axes = [0, 0, 0, 0] } = {}) {
    return {
        id: 'Fake Standard Pad', index: 0, connected: true, mapping: 'standard', axes,
        buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: !!buttons[i], value: buttons[i] ? 1 : 0, touched: !!buttons[i] })),
        timestamp: Date.now(),
    }
}

module.exports = { openPage, closeBrowser, closeAll, pad }
