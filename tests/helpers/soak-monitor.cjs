// Preloaded into the server process by tests/soak.cjs (node -r). Every SOAK_EVERY_MS it writes one
// line to stderr: SOAK {...} with memory, CPU share of one core, event-loop delay since the last line,
// and the correction tally by reason. SOAK_STALL_MS blocks the event loop for that long every SOAK_STALL_EVERY_MS.
const fs = require('node:fs')
const { monitorEventLoopDelay } = require('node:perf_hooks')
const { correctionStats } = require('../../server/match.cjs')

const every = Number(process.env.SOAK_EVERY_MS || 10000)
const loop = monitorEventLoopDelay({ resolution: 10 })
loop.enable()

let lastCpu = process.cpuUsage()
let lastWall = Date.now()
const timer = setInterval(() => {
    const now = Date.now()
    const cpu = process.cpuUsage(lastCpu)
    lastCpu = process.cpuUsage()
    const wallMs = Math.max(1, now - lastWall)
    lastWall = now
    const mem = process.memoryUsage()
    const line = {
        t: now,
        rssMB: +(mem.rss / 1048576).toFixed(1),
        heapMB: +(mem.heapUsed / 1048576).toFixed(1),
        cpuPct: +(((cpu.user + cpu.system) / 1000) / wallMs * 100).toFixed(1),
        loopP99Ms: +(loop.percentile(99) / 1e6).toFixed(2),
        loopMaxMs: +(loop.max / 1e6).toFixed(2),
        corrections: correctionStats(),
    }
    loop.reset()
    process.stderr.write('SOAK ' + JSON.stringify(line) + '\n')
}, every)
timer.unref()

// a stall: the event loop is blocked, as a long tick would block it
const stallMs = Number(process.env.SOAK_STALL_MS || 0)
if (stallMs > 0) {
    const stallEvery = Number(process.env.SOAK_STALL_EVERY_MS || 5000)
    setInterval(() => {
        const end = Date.now() + stallMs
        while (Date.now() < end) { /* busy */ }
    }, stallEvery).unref()
}

// SOAK_GC_FILE: when this file appears, run a full collection (needs --expose-gc) and log the memory before and after
const gcFile = process.env.SOAK_GC_FILE
if (gcFile && typeof global.gc === 'function') {
    setInterval(() => {
        if (!fs.existsSync(gcFile)) return
        fs.unlinkSync(gcFile)
        const before = process.memoryUsage()
        global.gc()
        const after = process.memoryUsage()
        const mb = (n) => +(n / 1048576).toFixed(1)
        process.stderr.write('SOAK ' + JSON.stringify({ t: Date.now(), gc: true, rssBeforeMB: mb(before.rss), rssMB: mb(after.rss), heapBeforeMB: mb(before.heapUsed), heapMB: mb(after.heapUsed) }) + '\n')
    }, 200).unref()
}
