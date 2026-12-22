// src/effects/postfx.js — final screen pass: colour drain, tunnel vision, lens darkening, grain and hunter pulse
// in ONE full-screen quad. Medium/high only: the scene renders into one half-float target at 0.75–1.0 scale.
// Low: no render target and no full-screen pass; a CSS overlay approximates vignette and pulse.
import * as THREE from 'three'
import { ShaderChunk } from 'three'
import { damp, clamp01 } from './shared.js'

const VS = `
varying vec2 vUv;
void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
}`

// Three's own ACES and sRGB curves, so the scene keeps the look it has without the pass
const CURVES = '#define saturate(a) clamp(a, 0.0, 1.0)\n' + ShaderChunk.tonemapping_pars_fragment
// exact sRGB encode (same curve as three's LinearTosRGB)
const SRGB = 'vec3 toSRGB(vec3 c) { return mix(12.92 * c, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }'

const FS = `
uniform sampler2D tScene;
uniform vec2 uRes;
uniform float uDrain;
uniform float uClear;
uniform float uDark;
uniform float uVig;
uniform float uSplit;
uniform float uTone;
uniform float uGrain;
uniform float uGrainSeed;
uniform float uHeart;
uniform float uPulseAngle;
uniform float uPulseAmp;
uniform float uPulseWidth;
varying vec2 vUv;
${CURVES}
${SRGB}
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
    // colour split toward the screen edges, only in the tunnel zone
    vec2 q = vUv - 0.5;
    vec2 d = q * vec2(uRes.x / uRes.y, 1.0);
    float r = length(d);
    vec2 off = q * smoothstep(0.3, 0.75, r) * uSplit * 0.012;
    vec3 c;
    c.r = texture2D(tScene, vUv + off).r;
    c.g = texture2D(tScene, vUv).g;
    c.b = texture2D(tScene, vUv - off).b;
    float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
    c = mix(vec3(lum), c, 1.0 - uDrain);            // uDrain: saturation loss, at most 25%
    // split tone: shadows cold green-blue, lights sick warm red
    float shade = (1.0 - smoothstep(0.0, 0.45, lum)) * uTone;
    float light = smoothstep(0.4, 1.0, lum) * uTone;
    c *= mix(vec3(1.0), vec3(0.78, 0.98, 0.95), shade);
    c *= mix(vec3(1.0), vec3(1.18, 0.86, 0.8), light);
    // tunnel vignette that breathes with the heartbeat
    float clear = uClear - uHeart * 0.035;
    float tun = smoothstep(clear, clear + 0.5, r);
    c *= 1.0 - tun * (0.22 + 0.15 * uDark) * uVig;   // light: the page's own vignette (hud.js) lies on top of it
    float ang = atan(d.y, d.x);
    float da = atan(sin(ang - uPulseAngle), cos(ang - uPulseAngle));
    float band = exp(-da * da / (uPulseWidth * uPulseWidth)) * smoothstep(0.2, 0.55, r) * uPulseAmp;
    c += vec3(0.06, 0.09, 0.14) * band;   // subtle: a direction hint, not a wash
    // exposure, then clamp: the same brightness as the direct render (ACES washed the lab out)
    // Three's own filmic curve (what renderer.toneMapping gives): the same picture as without effects
    c = ACESFilmicToneMapping(max(c, 0.0));
    c = toSRGB(c);
    // grain in display space: uGrain is the full swing, so 0.05 is +-2.5%
    c += (hash(gl_FragCoord.xy + uGrainSeed) - 0.5) * uGrain;
    gl_FragColor = vec4(c, 1.0);
}`

export function createFinalPass(ctx, heartUniforms, pulseUniforms) {
    const { renderer } = ctx
    const halfOk = renderer.extensions.has('EXT_color_buffer_float')
    const uniforms = {
        tScene: { value: null },
        uRes: { value: new THREE.Vector2(1, 1) },
        uDrain: { value: 0 },
        uClear: { value: 0.75 },
        uDark: { value: 0.2 },
        uVig: { value: 0 },
        uSplit: { value: 0 },
        uTone: { value: 0 },
        uGrain: { value: 0.05 },
        uGrainSeed: { value: 0 },
        toneMappingExposure: { value: renderer.toneMappingExposure },
        uHeart: heartUniforms.uPulse,          // shared {value} from the heartbeat module
        uPulseAngle: pulseUniforms.uPulseAngle,
        uPulseAmp: pulseUniforms.uPulseAmp,
        uPulseWidth: pulseUniforms.uPulseWidth,
    }

    const mat = new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: FS, uniforms, toneMapped: false, depthWrite: false })
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat)
    quad.frustumCulled = false
    const quadScene = new THREE.Scene()
    quadScene.add(quad)
    const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)

    let rt = null
    let scale = 1
    let mode = 'shader' // 'shader' | 'css'
    let enabled = true

    // CSS fallback (low)
    let overlay = null
    let pulseEl = null
    if (typeof document !== 'undefined') {
        overlay = document.createElement('div')
        overlay.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2;opacity:0;background:radial-gradient(ellipse at 50% 50%, rgba(0,0,0,0) 45%, rgba(0,0,0,0.92) 100%)'
        pulseEl = document.createElement('div')
        pulseEl.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2;opacity:0'
        document.body.appendChild(overlay)
        document.body.appendChild(pulseEl)
    }
    let lastPulseKey = ''

    function ensureRT() {
        const w = Math.max(1, Math.floor(renderer.domElement.width * scale))
        const h = Math.max(1, Math.floor(renderer.domElement.height * scale))
        if (!rt) {
            rt = new THREE.WebGLRenderTarget(w, h, {
                type: halfOk ? THREE.HalfFloatType : THREE.UnsignedByteType,
                depthBuffer: true,
                samples: 0,
            })
        } else if (rt.width !== w || rt.height !== h) {
            rt.setSize(w, h)
        }
        uniforms.uRes.value.set(w, h)
    }

    function applyQuality(q) {
        scale = q === 'high' ? 1 : 0.75
        if (q === 'low') {
            mode = 'css'
            if (rt) { rt.dispose(); rt = null }
        } else {
            mode = 'shader'
        }
        if (overlay) overlay.style.display = mode === 'css' ? 'block' : 'none'
        if (pulseEl) pulseEl.style.display = mode === 'css' ? 'block' : 'none'
    }
    applyQuality(ctx.quality)

    return {
        get mode() { return mode },
        quad,
        quadScene,
        quadCam,
        setEnabled(v) { enabled = v },
        setQuality: applyQuality,
        update(dt, state) {
            // this player's own fear: the hunter keeps a clear view while the building shows the prey's fear
            const fear = clamp01(state.viewFear ?? state.fear ?? 0)
            const reduced = !!state.reducedFlashing
            const clearTarget = 0.75 - 0.3 * clamp01((fear - 0.25) / 0.75)
            // saturation never below 75%; split tone and colour split grow with fear
            uniforms.uDrain.value = damp(uniforms.uDrain.value, enabled ? 0.25 * fear : 0, 3, dt)
            uniforms.uTone.value = damp(uniforms.uTone.value, enabled ? 0.55 * fear : 0, 3, dt)
            uniforms.uSplit.value = damp(uniforms.uSplit.value, enabled ? fear : 0, 3, dt)
            uniforms.uClear.value = damp(uniforms.uClear.value, clearTarget, 3, dt)
            // fear pulls the exposure down a little: shadows deepen, the picture does not wash out
            uniforms.toneMappingExposure.value = damp(uniforms.toneMappingExposure.value, renderer.toneMappingExposure * (1 - (enabled ? 0.05 * fear : 0)), 3, dt)
            uniforms.uDark.value = damp(uniforms.uDark.value, 0.2 + 0.4 * fear, 3, dt)
            uniforms.uGrain.value = 0.06 * fear   // zero at fear 0; at most about 3% of full scale
            uniforms.uVig.value = damp(uniforms.uVig.value, enabled ? clamp01(fear * 1.5) : 0, 3, dt)
            // Reduced flashing: grain is frozen instead of re-rolled every frame.
            uniforms.uGrainSeed.value = reduced ? 0 : Math.floor(ctx.now() * 24)
            if (mode === 'css' && overlay) {
                overlay.style.opacity = String(enabled ? clamp01(fear * 0.3) : 0)
                const a = pulseUniforms.uPulseAmp.value
                const ang = pulseUniforms.uPulseAngle.value
                const key = (a * 100).toFixed(0) + ':' + (ang * 10).toFixed(0)
                if (key !== lastPulseKey) {
                    lastPulseKey = key
                    const x = 50 + Math.cos(ang) * 50
                    const y = 50 - Math.sin(ang) * 50
                    pulseEl.style.background = `radial-gradient(circle at ${x.toFixed(1)}% ${y.toFixed(1)}%, rgba(120,160,255,${(a * 0.35).toFixed(3)}) 0%, rgba(0,0,0,0) 55%)`
                    pulseEl.style.opacity = '1'
                }
            }
        },
        // What the game renders into: programs differ by target, so Engine.compileAll compiles for this one
        target() { if (mode !== 'shader' || !enabled) return null; ensureRT(); return rt },
        // Compiles the scene for the target the game renders into (the half-float target, or the screen on low).
        // Programs differ by target colour space, so a compile on the screen does not cover the game.
        warm(scene, camera) {
            if (mode === 'shader' && enabled) {
                ensureRT()
                renderer.setRenderTarget(rt)
                renderer.compile(scene, camera)
                renderer.setRenderTarget(null)
            } else {
                renderer.setRenderTarget(null)
                renderer.compile(scene, camera)
            }
        },
        // Scene -> target -> final quad. Returns false when the caller should render the scene directly (low).
        render(scene, camera) {
            if (mode !== 'shader' || !enabled) {
                renderer.setRenderTarget(null)
                renderer.render(scene, camera)
                return false
            }
            ensureRT()
            renderer.setRenderTarget(rt)
            renderer.clear()
            renderer.render(scene, camera)
            renderer.setRenderTarget(null)
            uniforms.tScene.value = rt.texture
            renderer.render(quadScene, quadCam)
            return true
        },
        dispose() {
            if (rt) rt.dispose()
            rt = null
            mat.dispose()
            quad.geometry.dispose()
            if (overlay) overlay.remove()
            if (pulseEl) pulseEl.remove()
        },
    }
}
