// The view from inside a locker: a static dark frame with three slots, over the picture. No animation.
// The room shows through the three slots only.
let el = null

export function showHideFrame(on) {
    if (on && !el) {
        el = document.createElement('div')
        el.id = 'hide-frame'
        el.setAttribute('aria-hidden', 'true')
        el.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:3;display:none'
        el.innerHTML = '<svg viewBox="0 0 100 100" preserveAspectRatio="none" width="100%" height="100%" style="display:block">'
            + '<path fill="#030202" fill-rule="evenodd" d="M0 0H100V100H0Z M26 14H34V86H26Z M46 14H54V86H46Z M66 14H74V86H66Z"/></svg>'
        document.body.appendChild(el)
    }
    if (el) el.style.display = on ? 'block' : 'none'
}
