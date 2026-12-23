// src/netgun.js — Hunter Net Gun with projectile animation (enari-engine hitscan + visual net mesh)
import * as THREE from 'three'

// The prey's hit shape, as in server/match.cjs RULES.net (preyRadiusM, bodyTopM). Keep them equal.
const PREY_RADIUS_M = 0.45
const PREY_TOP_M = 0.855
const PROP_TRIM_M = 0.08      // furniture is this much smaller for shots than for walking
const HIT_PAD_M = 0.05        // the hit body is the drawn body padded this much (_preyHitBox)

export class NetGun {
    constructor(camera, engine, socket, audio = null) {
        this.camera = camera
        this.engine = engine
        this.socket = socket
        this.audio = audio
        this.cooldown = 0
        this.rateOfFire = 0.6
        this.accuracy = 1.0
        this.peerPlayerId = null
        this.preyMeshes = []       // array of prey meshes for multi-player hitscan
        this._activeNets = [] // animated net projectiles
        this._raycaster = new THREE.Raycaster()
        this._raycastTargets = []
        this._stunCheck = null     // optional () => bool, set by main.js (player.stunTimer > 0)

        // Fixed spread — aim is never degraded by fear or heart rate
        this.baseBloom  = 0          // no random spread: the net goes where the crosshair points
        this.peerFear   = 0          // tracked for HUD display only
        this.peerIsPhasing = false   // when prey is phasing, raycast cannot tag them

        this._setupInput()
        this._createMuzzleFlash()
        this._shotPrototypes = this._makeShotPrototypes()
    }

    // The materials of a shot, made once and kept hidden in the scene: their shaders compile with the rest of the
    // map at load, so the first shot does not stall. Each shot makes new objects that share these programs.
    _makeShotPrototypes() {
        const scene = this.engine.scene
        const line = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: '#00ffcc', linewidth: 2 }))
        const net = new THREE.Mesh(new THREE.SphereGeometry(0.18, 8, 8), new THREE.MeshBasicMaterial({ color: '#00ffcc', wireframe: true }))
        const ring = new THREE.Mesh(new THREE.RingGeometry(0.05, 0.15, 16), new THREE.MeshBasicMaterial({ color: '#00ffcc', side: THREE.DoubleSide, transparent: true, opacity: 0.9 }))
        return [line, net, ring].map((o) => { o.visible = false; scene.add(o); return o })
    }

    _createMuzzleFlash() {
        this.muzzleLight = new THREE.PointLight('#00ffcc', 0, 4)
        this.camera.add(this.muzzleLight)
        this.muzzleLight.position.set(0.3, -0.2, -0.5)
    }

    _setupInput() {
        document.addEventListener('mousedown', (e) => {
            if (e.button === 0 && this._uiClear()) this._fire()
        })
    }

    /** Never fire through the lobby / intro / game-over overlays —
     *  otherwise the click that dismisses the intro wastes a net + cooldown. */
    _uiClear() {
        for (const id of ['ui-overlay', 'controls-intro', 'gameover-overlay', 'info-overlay', 'settings-panel']) {
            const el = document.getElementById(id)
            if (el && !el.classList.contains('hidden')) return false
        }
        return true
    }

    setPeerPlayerId(id) { this.peerPlayerId = id }
    /** Optional: main.js passes () => player.stunTimer > 0 so a stunned hunter cannot fire. */
    setStunCheck(fn) { this._stunCheck = typeof fn === 'function' ? fn : null }
    /** main.js passes () => ({ x, z, ry, up }): where the hunter really stands this frame */
    setBody(fn) { this._body = typeof fn === 'function' ? fn : null }
    setPreyMesh(mesh) { this.preyMesh = mesh; this.preyMeshes = [mesh] }
    setPreyMeshes(meshes) { this.preyMeshes = meshes; this.preyMesh = meshes[0] ?? null }
    setAccuracy(accuracy) { this.accuracy = accuracy }
    setPeerFear(f)         { this.peerFear = Math.max(0, Math.min(1, f)) }
    setPeerPhasing(p)      { this.peerIsPhasing = !!p }
    /** Fixed bloom — crosshair and spread stay constant regardless of fear/BPM */
    getBloom()             { return this.baseBloom }
    /** Called from mobile tap-to-shoot and gamepad trigger */
    tryFireFromMobile()    { if (this._uiClear()) this._fire() }

    _fire() {
        if (this.cooldown > 0) return
        if (this._stunCheck?.()) return   // stunned hunter cannot shoot

        const spread = this.baseBloom
        this.camera.updateMatrixWorld(true)   // this frame's view, not the last one's
        const origin = new THREE.Vector3()
        this.camera.getWorldPosition(origin)

        const dir = new THREE.Vector3()
        this.camera.getWorldDirection(dir)
        dir.x += (Math.random() - 0.5) * spread * 2
        dir.y += (Math.random() - 0.5) * spread * 2
        dir.z += (Math.random() - 0.5) * spread * 2
        dir.normalize()

        // ---- Hitscan: walls by raycast, prey by an invisible body box ----
        // Walls and closed doors stop a shot, as on the server (match.cjs _reachBlocked). Furniture does too, but the
        // server has no furniture: the page tells it where the shot stopped (`stop`).
        const meshes = this.engine.getCollisionMeshList().filter((m) => m.userData?.shotBlock)
        this._raycaster.set(origin, dir)
        this._raycaster.near = 0
        this._raycaster.far = 30
        const wallHits = this._raycaster.intersectObjects(meshes, true)
        let wallDist = wallHits.length > 0 ? wallHits[0].distance : 30

        let preyDist = Infinity
        let preyPoint = null
        let hitId = null
        let nearId = null, nearDot = -2      // no hit: the prey closest to the aim still tells which picture we saw
        for (const pm of this.preyMeshes) {
            if (!pm || !pm.visible || this.peerIsPhasing) continue
            const box = this._preyHitBox(pm)
            if (!box) continue
            const c = box.getCenter(new THREE.Vector3())
            const dot = c.clone().sub(origin).normalize().dot(dir)
            if (dot > nearDot) { nearDot = dot; nearId = pm.userData.playerId ?? null }
            const feet = box.min.y + HIT_PAD_M          // the drawn feet, above the floor when the prey jumps
            const p = this._cylinderHit(origin, dir, c.x, c.z, feet, feet + PREY_TOP_M)
            if (!p) continue
            const d = origin.distanceTo(p)
            if (d < preyDist && d <= 30) { preyDist = d; preyPoint = p; hitId = pm.userData.playerId ?? null }
        }

        const propDist = this._propDistance(origin, dir)
        const byProp = propDist < wallDist && propDist < preyDist
        const hitPrey = preyPoint !== null && preyDist <= wallDist && !byProp
        const hitPoint = hitPrey ? preyPoint
            : byProp ? origin.clone().addScaledVector(dir, propDist)
            : (wallHits.length > 0 && wallDist <= 30 ? wallHits[0].point : null)

        const endpoint = hitPoint ? hitPoint.clone() : origin.clone().addScaledVector(dir, 28)

        // ---- Visual net projectile (thin cone traveling to endpoint) ----
        this._spawnNetProjectile(origin.clone(), endpoint, dir)

        // ---- Hitscan result ----
        let hitData = null
        if (hitPoint) {
            hitData = {
                position: { x: hitPoint.x, y: hitPoint.y, z: hitPoint.z },
                hasHit: true,
                hitPrey
            }
            // Name the prey that was hit, so one shot never hurts the others
            if (hitPrey && this.peerPlayerId) hitData.targetId = this.peerPlayerId
        }

        // the server tests the hit against what we saw, from where we stand right now
        const body = this._body?.()
        if (this.socket) this.socket.netFired(dir.x, dir.y, dir.z, {
            from: body ? { x: body.x, z: body.z, ry: body.ry } : null, up: body ? body.up : 0,
            target: hitPrey ? hitId : null, near: nearId, stop: byProp ? propDist : null,
        })

        // Audio
        if (this.audio) this.audio.playNetFire()

        // Muzzle flash
        this.muzzleLight.intensity = 6
        setTimeout(() => { this.muzzleLight.intensity = 0 }, 80)

        // Viewmodel recoil
        if (this.viewmodel) this.viewmodel.fireRecoil()

        this.cooldown = this.rateOfFire
    }

    /** Distance to the first piece of furniture in the way, or Infinity. Its boxes are cut a little smaller than the
     *  collider, so a shot that only grazes the edge still goes past. Floors and other flat slabs do not count. */
    _propDistance(origin, dir) {
        const ray = new THREE.Ray(origin, dir), box = new THREE.Box3(), p = new THREE.Vector3()
        let best = Infinity
        for (const e of this.engine.collisionMeshes) {
            if (!e.box || e.mesh?.userData?.shotBlock || e.box.max.y - e.box.min.y < 0.3) continue
            box.copy(e.box)
            box.min.x += PROP_TRIM_M; box.min.z += PROP_TRIM_M
            box.max.x -= PROP_TRIM_M; box.max.z -= PROP_TRIM_M; box.max.y -= PROP_TRIM_M
            if (box.isEmpty() || box.containsPoint(origin) || !ray.intersectBox(box, p)) continue
            best = Math.min(best, origin.distanceTo(p))
        }
        return best
    }

    /** The shot's test against a prey, the same shape as the server (match.cjs fire, claimed = false): a vertical
     *  cylinder PREY_RADIUS_M around the drawn body, from y0 to y1, tested where the ray enters it. Returns the entry
     *  point or null. The drawn box only gives the centre and height; the shape is the server's, so the page never
     *  shows a miss where the server counts a hit. */
    _cylinderHit(origin, dir, cx, cz, y0, y1) {
        const hl = Math.hypot(dir.x, dir.z)
        if (hl < 1e-6) return null                       // straight up or down: no body
        const ux = dir.x / hl, uz = dir.z / hl
        const fx = origin.x - cx, fz = origin.z - cz
        const b = fx * ux + fz * uz
        const c = fx * fx + fz * fz - PREY_RADIUS_M * PREY_RADIUS_M
        if (c <= 0) return null                          // origin inside the cylinder: not a shot at it
        const disc = b * b - c
        if (disc < 0) return null
        const tH = -b - Math.sqrt(disc)
        if (tH < 0) return null
        const p = origin.clone().addScaledVector(dir, tH / hl)
        if (p.y < y0 || p.y > y1) return null
        return p
    }

    /** Invisible hit body: box around the visible meshes of a prey, padded 0.05 m.
     *  Built each shot from the real geometry, so it follows the drawn body. */
    _preyHitBox(root) {
        root.updateWorldMatrix(true, true)
        const box = new THREE.Box3()
        let any = false
        root.traverse((o) => {
            if (!o.isMesh || !o.visible || !o.geometry) return
            if (o.isSkinnedMesh) o.boundingBox = null   // measure the pose that is drawn now
            box.union(new THREE.Box3().setFromObject(o))
            any = true
        })
        if (!any) return null
        return box.expandByScalar(HIT_PAD_M)
    }

    _spawnNetProjectile(from, to, dir) {
        // Net is a wireframe torus + trail line traveling to target
        const dist = from.distanceTo(to)

        // Trail line (LineSegments)
        const points = [from.clone(), from.clone()] // starts collapsed, expands in update
        const geo = new THREE.BufferGeometry().setFromPoints(points)
        const mat = new THREE.LineBasicMaterial({ color: '#00ffcc', linewidth: 2 })
        const line = new THREE.Line(geo, mat)
        this.engine.scene.add(line)

        // Small "net" mesh at tip: wireframe sphere
        const netGeo = new THREE.SphereGeometry(0.18, 8, 8)
        const netMat = new THREE.MeshBasicMaterial({ color: '#00ffcc', wireframe: true })
        const netMesh = new THREE.Mesh(netGeo, netMat)
        netMesh.position.copy(from)
        this.engine.scene.add(netMesh)

        this._activeNets.push({
            line, netMesh, geo,
            from: from.clone(),
            to: to.clone(),
            dir: dir.clone(),
            progress: 0,
            speed: 80, // units per second: the server decides at once, so the net must look instant
            dist,
            done: false
        })
    }

    _spawnImpactRing(point) {
        // Expanding ring at impact point
        const geo = new THREE.RingGeometry(0.05, 0.15, 16)
        const mat = new THREE.MeshBasicMaterial({ color: '#00ffcc', side: THREE.DoubleSide, transparent: true, opacity: 0.9 })
        const ring = new THREE.Mesh(geo, mat)
        ring.position.copy(point)
        ring.lookAt(point.clone().add(new THREE.Vector3(0, 1, 0)))
        this.engine.scene.add(ring)

        let scale = 1
        const expand = () => {
            scale += 0.18
            ring.scale.setScalar(scale)
            mat.opacity -= 0.07
            if (mat.opacity > 0.05) requestAnimationFrame(expand)
            else { this.engine.scene.remove(ring); geo.dispose(); mat.dispose() }
        }
        requestAnimationFrame(expand)
    }

    update(dt) {
        if (this.cooldown > 0) this.cooldown -= dt

        // Animate active net projectiles
        for (let i = this._activeNets.length - 1; i >= 0; i--) {
            const net = this._activeNets[i]
            if (net.done) {
                this.engine.scene.remove(net.line)
                this.engine.scene.remove(net.netMesh)
                net.geo.dispose()
                net.line.material.dispose()
                net.netMesh.geometry.dispose()
                net.netMesh.material.dispose()
                this._activeNets.splice(i, 1)
                continue
            }

            net.progress = Math.min(net.progress + net.speed * dt, net.dist)
            const tipPos = net.from.clone().addScaledVector(net.dir, net.progress)
            net.netMesh.position.copy(tipPos)

            // Update trail line endpoints
            const positions = net.geo.attributes.position
            positions.setXYZ(0, net.from.x, net.from.y, net.from.z)
            positions.setXYZ(1, tipPos.x, tipPos.y, tipPos.z)
            positions.needsUpdate = true

            // Arrival
            if (net.progress >= net.dist) {
                net.done = true
                this._spawnImpactRing(net.to)
            }
        }
    }
}
