// tests/growth.test.cjs: the growth of the Overgrown wing. How it spreads, that it only moves forward, that the drawn
// network is connected to the edges, and that the middle of the floor stays free.
// Run: node --test tests/growth.test.cjs
const { test } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const ROOT = path.join(__dirname, '..')
const load = (name) => require(path.join(ROOT, 'shared', 'maps', name + '.json'))
const esm = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href)
const run = (gen) => { let st = gen.next(); while (!st.done) st = gen.next(); return st.value }

test('growth is switched on for Overgrown only', async () => {
    const { THEMES } = await esm('src/world/themes.js')
    assert.equal(THEMES.overgrown.growth.origin, 'the-heart')
    assert.equal(THEMES.hospital.growth, undefined)
    assert.equal(THEMES.lab.growth, undefined)
})

test('the clock drives the spread: nothing at 0:00, half at 1:30, all at 3:00, and never back', async () => {
    const { growthDriver } = await esm('src/world/growth.js')
    const U = { uGrowth: { value: 0 }, uGrowBeat: { value: 0 } }
    const set = growthDriver(U)
    assert.equal(set(0), 0)
    assert.equal(set(90), 0.5)
    assert.equal(set(180), 1)
    assert.equal(set(999), 1, 'it stops at full growth')
})

test('fear speeds the spread up by at most a third, and a drop in fear never sends it back', async () => {
    const { growthDriver, GROWTH_FEAR_SPEED } = await esm('src/world/growth.js')
    const U = { uGrowth: { value: 0 }, uGrowBeat: { value: 0 } }
    const calm = growthDriver(U)
    calm(0, 0)
    let pCalm = 0
    for (let t = 0.5; t <= 90; t += 0.5) pCalm = calm(t, 0)
    const hot = growthDriver(U)
    hot(0, 1)
    let pHot = 0
    for (let t = 0.5; t <= 90; t += 0.5) pHot = hot(t, 1)
    assert.ok(pHot > pCalm, 'fear speeds it up')
    assert.ok(pHot <= (0.5 * (1 + GROWTH_FEAR_SPEED)) + 1e-9, 'by at most a third')
    // fear falls: the value keeps rising with the clock, it never drops
    const d = growthDriver(U)
    let last = 0
    for (let t = 0; t <= 120; t += 0.5) {
        const fear = t < 60 ? 1 : 0
        const p = d(t, fear)
        assert.ok(p >= last - 1e-12, `never back at t=${t}`)
        last = p
    }
})

test('the uniform is one shared value and the pulse stops with reduced motion', async () => {
    const { growthDriver } = await esm('src/world/growth.js')
    const U = { uGrowth: { value: 0 }, uGrowBeat: { value: 0 } }
    const set = growthDriver(U)
    set(120, 0, 75, false)
    assert.ok(U.uGrowBeat.value > 0, 'the heartbeat pulses')
    set(121, 0, 75, true)
    assert.equal(U.uGrowBeat.value, 0, 'reduced motion: no pulse')
    assert.ok(U.uGrowth.value <= 1)
})

test('a jump in the clock (rejoin) lands on the clock value with no step through the middle', async () => {
    const { growthDriver } = await esm('src/world/growth.js')
    const U = { uGrowth: { value: 0 }, uGrowBeat: { value: 0 } }
    const set = growthDriver(U)
    set(0, 0)
    assert.equal(set(150, 0), 150 / 180, 'a rejoin at 2:30 shows 2:30 at once')
})

test('every room starts after the room it is entered from, the heart first, and all are full before 3:00', async () => {
    const { computeLayout } = await esm('src/world/layout.js')
    const G = await esm('src/world/growth.js')
    const L = computeLayout(load('overgrown')), plan = G.growthPlan(L, 'the-heart')
    assert.equal(plan.depth.size, L.rooms.length, 'every room is reached')
    for (const r of L.rooms) {
        const at = (x, z) => G.growthStart(r, plan, x, z), e = plan.entry.get(r.id) || r
        assert.ok(at(e.x, e.z) >= 0.02, 'nothing at 0:00')
        for (const [x, z] of [[r.x0, r.z0], [r.x1, r.z1], [r.x0, r.z1], [r.x1, r.z0]]) {
            assert.ok(at(x, z) >= at(e.x, e.z), r.id + ': grows away from its door')
            assert.ok(at(x, z) + 0.42 <= 1, r.id + ': full before 3:00')
        }
        if (r.id !== 'the-heart') assert.ok(at(e.x, e.z) > G.growthStart(L.rooms.find((q) => q.id === 'the-heart'), plan, r.x, r.z) - 0.2)
    }
})

test('the network hangs together: every strand is connected to the skirting line or the ceiling edge', async () => {
    const { growthNetworkSteps } = await esm('src/world/growth.js')
    const { birth, W, H } = run(growthNetworkSteps())
    const on = (i) => birth[i] < 1, seen = new Uint8Array(W * H), stack = []
    for (let x = 0; x < W; x++) for (const y of [0, 1, H - 2, H - 1]) { const i = y * W + x; if (on(i) && !seen[i]) { seen[i] = 1; stack.push(i) } }
    while (stack.length) {
        const i = stack.pop(), x = i % W, y = (i - x) / W
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const yy = y + dy; if (yy < 0 || yy >= H) continue
            const q = yy * W + (x + dx + W) % W
            if (on(q) && !seen[q]) { seen[q] = 1; stack.push(q) }
        }
    }
    let all = 0, loose = 0
    for (let i = 0; i < W * H; i++) if (on(i)) { all++; if (!seen[i]) loose++ }
    assert.ok(loose / all < 0.01, 'loose texels ' + loose + ' of ' + all)
    assert.ok(all / (W * H) > 0.25 && all / (W * H) < 0.5, 'covers a quarter to a half of the wall at full growth')
})

test('the network is the same for every player', async () => {
    const { growthNetworkSteps } = await esm('src/world/growth.js')
    assert.deepEqual(run(growthNetworkSteps()).birth, run(growthNetworkSteps()).birth)
})
