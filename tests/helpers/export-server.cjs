// Exports one commit of this repository (git archive, nothing uncommitted) into a new folder under the
// system temp folder, and starts the game server from that export on 127.0.0.1. The export's node_modules
// is a link to this repository's own node_modules. Nothing is read from any other copy.
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync, spawn } = require('child_process')

const REPO = path.resolve(__dirname, '..', '..')
const LISTEN = path.join(__dirname, 'listen127.cjs')

function exportCommit(commit = 'HEAD') {
    const sha = execFileSync('git', ['-C', REPO, 'rev-parse', '--short', commit]).toString().trim()
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `hh-export-${sha}-`))
    const tar = path.join(dir, 'src.tar')
    fs.writeFileSync(tar, execFileSync('git', ['-C', REPO, 'archive', commit], { maxBuffer: 1 << 30 }))
    execFileSync('tar', ['-xf', 'src.tar'], { cwd: dir })
    fs.unlinkSync(tar)
    const nm = path.join(dir, 'node_modules')
    if (!fs.existsSync(nm)) fs.symlinkSync(path.join(REPO, 'node_modules'), nm, 'junction')
    registerCleanup(dir)
    return { dir, sha }
}

// Removes an exported folder at the end of the run. node_modules is a link to the repo's own folder: only the
// link is removed (unlinkSync never follows it), then the rest of the export is deleted.
function removeExport(dir) {
    const nm = path.join(dir, 'node_modules')
    try { if (fs.lstatSync(nm).isSymbolicLink()) fs.unlinkSync(nm) } catch {}
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
}
const registered = new Set()
function registerCleanup(dir) {
    if (registered.has(dir)) return
    registered.add(dir)
    process.once('exit', () => removeExport(dir))
    for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => { removeExport(dir); process.exit(130) })
}

// starts server/index.cjs from dir on 127.0.0.1:port; resolves when it prints its start line
function startServer(dir, port, env = {}) {
    const e = { ...process.env, PORT: String(port), NODE_PATH: path.join(REPO, 'node_modules'), ...env }
    delete e.ALLOWED_ORIGINS
    delete e.TRUST_PROXY
    Object.assign(e, env)
    const child = spawn(process.execPath, ['-r', LISTEN, 'server/index.cjs'], { cwd: dir, env: e, stdio: ['ignore', 'pipe', 'pipe'] })
    return new Promise((resolve, reject) => {
        let out = ''
        const onData = (d) => { out += d; if (out.includes('running')) resolve(child) }
        child.stdout.on('data', onData)
        child.stderr.on('data', onData)
        child.on('exit', (c) => reject(new Error(`server exited ${c}: ${out.slice(0, 200)}`)))
        setTimeout(() => reject(new Error('server did not start in 8 s')), 8000)
    })
}

// Builds the export's frontend (its own vite.config.js, the repo's vite) into <export>/dist. The backend URL is the
// test server on 127.0.0.1. Nothing is installed; node_modules is the repo's. Returns the dist folder.
function buildFrontend(dir, backendPort) {
    const { execFileSync } = require('child_process')
    const vite = path.join(REPO, 'node_modules', 'vite', 'bin', 'vite.js')
    const out = path.join(dir, 'dist')
    execFileSync(process.execPath, [vite, 'build', '--outDir', out, '--emptyOutDir'], {
        cwd: dir,
        env: { ...process.env, VITE_BACKEND_URL: `http://127.0.0.1:${backendPort}` },
        stdio: ['ignore', 'ignore', 'inherit'],
    })
    return out
}

module.exports = { exportCommit, startServer, buildFrontend, REPO }
