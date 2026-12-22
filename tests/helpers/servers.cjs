// Test servers: the game's Socket.IO server (child process) and a static
// front end that serves a built dist/ folder and proxies /socket.io to the
// game server, like the Vite dev proxy does.
const http = require('http')
const net = require('net')
const fs = require('fs')
const path = require('path')
const { spawn } = require('child_process')

const MIME = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.glb': 'model/gltf-binary',
    '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml',
    '.wasm': 'application/wasm', '.ico': 'image/x-icon',
}

function waitForPort(port, timeout = 15000) {
    const deadline = Date.now() + timeout
    return new Promise((resolve, reject) => {
        const tryOnce = () => {
            const s = net.connect(port, '127.0.0.1')
            s.once('connect', () => { s.destroy(); resolve() })
            s.once('error', () => {
                s.destroy()
                if (Date.now() > deadline) reject(new Error(`port ${port} never opened`))
                else setTimeout(tryOnce, 200)
            })
        }
        tryOnce()
    })
}

// Starts the game server file with PORT and NODE_PATH set (so it finds the project's node_modules
// even when the file lives in another folder).
async function startGameServer({ serverFile, port, nodePath, env = {} }) {
    const child = spawn(process.execPath, [serverFile], {
        env: { ...process.env, PORT: String(port), NODE_PATH: nodePath, ...env },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
    })
    let log = ''
    child.stdout.on('data', d => { log += d })
    child.stderr.on('data', d => { log += d })
    child.on('exit', code => { child.exitedWith = code })
    await waitForPort(port)
    return { child, getLog: () => log }
}

function proxyHttp(req, res, port) {
    const up = http.request({ host: '127.0.0.1', port, path: req.url, method: req.method, headers: req.headers }, r => {
        res.writeHead(r.statusCode, r.headers)
        r.pipe(res)
    })
    up.on('error', () => { res.statusCode = 502; res.end() })
    req.pipe(up)
}

function proxyUpgrade(req, socket, head, port) {
    const up = net.connect(port, '127.0.0.1', () => {
        let raw = `${req.method} ${req.url} HTTP/1.1\r\n`
        for (let i = 0; i < req.rawHeaders.length; i += 2) raw += `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`
        raw += '\r\n'
        up.write(raw)
        if (head && head.length) up.write(head)
        socket.pipe(up)
        up.pipe(socket)
    })
    up.on('error', () => socket.destroy())
    socket.on('error', () => up.destroy())
}

// Serves distDir on port; /socket.io goes to backendPort.
function startFrontend({ distDir, port, backendPort }) {
    const root = path.resolve(distDir)
    const server = http.createServer((req, res) => {
        if (req.url.startsWith('/socket.io')) return proxyHttp(req, res, backendPort)
        let p = decodeURIComponent(req.url.split('?')[0])
        if (p === '/') p = '/index.html'
        const file = path.resolve(root, '.' + p)
        if (!file.startsWith(root)) { res.statusCode = 403; return res.end() }
        fs.readFile(file, (err, data) => {
            if (err) {
                // single-page fallback
                return fs.readFile(path.join(root, 'index.html'), (e2, html) => {
                    if (e2) { res.statusCode = 404; return res.end('not found') }
                    res.writeHead(200, { 'Content-Type': MIME['.html'] })
                    res.end(html)
                })
            }
            res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' })
            res.end(data)
        })
    })
    server.on('upgrade', (req, socket, head) => {
        if (req.url.startsWith('/socket.io')) proxyUpgrade(req, socket, head, backendPort)
        else socket.destroy()
    })
    return new Promise(resolve => server.listen(port, '127.0.0.1', () => resolve(server)))
}

module.exports = { startGameServer, startFrontend, waitForPort }
