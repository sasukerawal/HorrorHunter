// src/fov.js — the camera angle from the player's setting and the screen shape. No three.js here, so it can be tested alone.
export const DEFAULT_FOV = 75
const rad = Math.PI / 180

/**
 * Vertical angle in degrees. Landscape: the setting itself (75 is about 108 wide at 16:9).
 * Portrait: wide enough to keep the setting's angle sideways, up to a limit so it does not look like a fisheye.
 * The limit is 90 at the default and moves with the setting (81 at 60, 102 at 95), so the slider works there too.
 */
export function verticalFov(setting, aspect) {
    if (aspect >= 1) return setting
    const limit = 90 + (setting - DEFAULT_FOV) * 0.6
    return Math.min(limit, 2 * Math.atan(Math.tan(setting * rad / 2) / aspect) / rad)
}

/** How much wider the picture is than at the default setting. The gun and hands grow by this, so they keep their place and size on screen. */
export function handScale(setting, aspect) {
    return Math.tan(verticalFov(setting, aspect) * rad / 2) / Math.tan(verticalFov(DEFAULT_FOV, aspect) * rad / 2)
}
