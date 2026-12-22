// tests/exit-arrow.test.cjs: the extraction arrow points at the exit, for 8 directions around the player and 4 yaws.
// Reads extractionArrowAngle from src/hud.js of a clean export (HH_COMMIT, default HEAD); no browser.
// Convention (CSS): the arrow image points up at 0 rad; rotate(+a) turns it clockwise on screen, so the arrow
// points to screen (sin a, -cos a). The camera at yaw y looks along (-sin y, -cos y); screen right is (cos y, -sin y).
// Expected: the arrow's screen direction equals the true direction on screen, within 1 degree.
const fs = require('fs')
const path = require('path')
const { exportCommit } = require('./helpers/export-server.cjs')

const COMMIT = process.env.HH_COMMIT || 'HEAD'
const { dir, sha } = exportCommit(COMMIT)
console.log(`commit ${sha} exported to ${dir}`)
const src = fs.readFileSync(path.join(dir, 'src', 'hud.js'), 'utf8')
const m = src.match(/export function extractionArrowAngle\(dirVec, yaw\) \{[\s\S]*?\n\}/)
if (!m) { console.log('FAIL ARROW-LOAD extractionArrowAngle not found in src/hud.js'); process.exit(1) }
const extractionArrowAngle = new Function(m[0].replace('export function', 'return function'))()

let fails = 0, cases = 0, worst = 0
for (const yaw of [0, Math.PI / 2, -0.7, 2.5]) {
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw)   // camera forward
    const rx = Math.cos(yaw), rz = -Math.sin(yaw)    // camera right
    for (let k = 0; k < 8; k++) {
        const w = k * Math.PI / 4                    // true direction, world xz, 45 degrees apart
        const dir = { x: Math.sin(w), z: Math.cos(w) }
        const rel = extractionArrowAngle(dir, yaw)
        // what is on screen: arrow at (sin rel, -cos rel); true target at its screen projection
        const sx = Math.sin(rel), sy = -Math.cos(rel)
        const tx = dir.x * rx + dir.z * rz, ty = -(dir.x * fx + dir.z * fz)
        const tl = Math.hypot(tx, ty)
        const ex = tx / tl, ey = ty / tl
        const err = Math.acos(Math.max(-1, Math.min(1, sx * ex + sy * ey))) * 180 / Math.PI
        worst = Math.max(worst, err)
        cases++
        if (err > 1) fails++
    }
}
console.log(`${fails === 0 ? 'PASS' : 'FAIL'} ARROW-8 ${cases} cases (8 directions x 4 yaws): worst error ${worst.toFixed(2)} degrees (limit 1)`)
process.exitCode = fails ? 1 : 0
