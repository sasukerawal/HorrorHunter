// src/peers.js — the other players' bodies: one per player, cloned from one template per role.
// Geometry and materials are shared; a body gets its own materials only when it fades (phasing).
import * as THREE from 'three'
import * as effectsHook from './effectsHook.js'
import { buildPreyBody } from './preyBody.js'   // the prey: a small frightened subject, its own animated body, one per prey
import { buildHunterBody } from './hunterBody.js' // the hunter: its own animated body, one per hunter (a clone would lose its animation)

const MAX_BODIES = 7       // one per other player in the largest match (8 players)
const STAND_Y = 1.7        // the body origin sits at eye height, as before

export class PeerBodies {
    constructor(scene, player) {
        this.scene = scene
        this.player = player          // builds the templates (buildBodyTemplate)
        this.templates = new Map()    // role -> { group, head }
        this.bodies = new Map()       // id -> { id, role, group, head, opacity, ownMat }
    }

    // One body of each kind, built now and kept hidden: its shaders compile with the map, before anyone is seen
    warm() {
        this._warm = ['prey', 'hunter'].map((role) => {
            const g = role === 'hunter' ? buildHunterBody() : buildPreyBody()
            g.visible = false
            g.position.y = STAND_Y
            this.scene.add(g)
            // the prey is drawn with the dissolve patch (bodyFor): without it here, another shader is compiled and the
            // right one only when the first prey comes into view, a stop of 0.2 s on a slow phone
            if (role === 'prey') effectsHook.setPrey(g)
            return g
        })
    }

    _template(role) {
        if (!this.templates.has(role)) this.templates.set(role, this.player.buildBodyTemplate(role))
        return this.templates.get(role)
    }

    // The body for this player, created on first sight. null when all slots are taken.
    bodyFor(id, role) {
        let b = this.bodies.get(id)
        if (b) return b
        if (this.bodies.size >= MAX_BODIES) return null
        // prey: its own animated body (the animation state lives in its closure, so it is not cloned)
        // prey and hunter: each has its own animated body (the closure holds the animation state, so it is not cloned)
        const t = role === 'prey' || role === 'hunter' ? null : this._template(role)
        const group = t ? t.group.clone(true) : role === 'hunter' ? buildHunterBody() : buildPreyBody()
        group.visible = false
        group.userData.playerId = id     // the net gun tells the server whom it hit
        this.scene.add(group)
        const head = role === 'hunter' ? group.userData.head : t && t.head ? group.children[t.group.children.indexOf(t.head)] ?? null : null
        b = { id, role, group, head, opacity: 1, ownMat: false, lastX: null, lastZ: null, speed: 0 }
        this.bodies.set(id, b)
        group.position.y = STAND_Y                            // the dissolve measures its height in world space
        if (role === 'prey') effectsHook.setPrey(group)
        return b
    }

    // Animates the prey bodies (their breathing, legs and tail): speed comes from the body's own movement.
    tick(dt) {
        for (const b of this.bodies.values()) {
            if (!b.group.update) continue
            b.group.update(dt, b.speed)
        }
    }

    // the drawn prey's heart glows with the fear the hunter already gets (main.js peerFear): no new network data
    setHeartGlow(fear) {
        for (const b of this.bodies.values()) if (b.role === 'prey') b.group.userData.setHeartGlow?.(fear)
    }

    // pose: { x, z, ry, phasing, lit } from net.peerPose, or null to hide. A hunter with its light off is hidden from prey
    place(b, pose) {
        const hidden = !pose || (b.role === 'hunter' && pose.lit === false)
        b.group.visible = !hidden
        b.group.userData.phasing = !!pose?.phasing   // the net gun passes through this prey only
        if (hidden) return
        // real speed in m/s, smoothed: the walk cycle must match the ground
        const now = performance.now(), dt = Math.min(0.25, (now - (b.lastT ?? now)) / 1000)
        if (b.lastX !== null && dt > 0) {
            const v = Math.min(9, Math.hypot(pose.x - b.lastX, pose.z - b.lastZ) / dt)
            b.speed += (v - b.speed) * Math.min(1, dt * 12)
        }
        b.lastT = now; b.lastX = pose.x; b.lastZ = pose.z
        if ((pose.lift || 0) > 15 && !b.air) b.group.userData.setPose?.('jump')
        b.air = (pose.lift || 0) > 15
        b.group.position.set(pose.x, STAND_Y + (pose.lift || 0) / 100, pose.z)
        b.group.rotation.y = pose.ry
        if (b.head) b.head.rotation.x = THREE.MathUtils.degToRad(pose.rx || 0)
        // the dissolve effect shows phasing; without effects the body fades
        const dissolves = effectsHook.setPhasing(b.group, !!pose.phasing)
        this._fade(b, pose.phasing && !dissolves ? 0.3 : 1)
    }

    _fade(b, op) {
        if (b.opacity === op) return
        b.opacity = op
        b.group.traverse((c) => {
            if (!c.material) return
            if (!b.ownMat) c.material = c.material.clone()   // this body only, not the shared template
            c.material.opacity = op
            c.material.transparent = op < 1
        })
        b.ownMat = true
    }

    // Frees what this body owns: its cloned materials (when it faded), and for a prey its own geometry and the hook's entry.
    _release(b) {
        if (b.role === 'prey') effectsHook.forgetPrey(b.group)
        if (b.ownMat) b.group.traverse((c) => { if (c.material && c.material.dispose) c.material.dispose() })
        b.group.dispose?.()
    }

    remove(id) {
        const b = this.bodies.get(id)
        if (!b) return
        this.scene.remove(b.group)
        this._release(b)
        this.bodies.delete(id)
    }

    // a movement every other player should see: 'fire', 'grab', 'hit', 'stunned'
    pose(id, name) { this.bodies.get(id)?.group.userData.setPose?.(name) }

    groups() { return [...this.bodies.values()].map((b) => b.group) }
}
