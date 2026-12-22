// tests/run-export.cjs: runs browser groups of tests/game.test.cjs on a clean export of one named commit.
//   node tests/run-export.cjs --commit 49a6bd8 --group scare,scare-reduced
// The export (git archive) and its built frontend live in a new folder under the system temp folder; they are
// removed when the run ends. Ports: the game's own defaults (server 3551, page 5551). Nothing is installed.
const path = require('path')
const { spawnSync } = require('child_process')
const { exportCommit, buildFrontend } = require('./helpers/export-server.cjs')

const args = process.argv.slice(2)
const val = (flag, def) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : def }
const commit = val('--commit', 'HEAD')
const group = val('--group', 'scare')
const serverPort = Number(process.env.CHECK_SERVER_PORT || 3551)

const { dir, sha } = exportCommit(commit)
console.log(`commit ${sha} exported to ${dir}; building the frontend`)
const dist = buildFrontend(dir, serverPort)
const r = spawnSync(process.execPath, [path.join(__dirname, 'game.test.cjs'), '--group', group,
    '--server', path.join(dir, 'server', 'index.cjs'), '--dist', dist], { stdio: 'inherit' })
process.exitCode = r.status === null ? 2 : r.status
