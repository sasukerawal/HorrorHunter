// The match clock as the HUD shows it: seconds left in the match, or null while the server's start is not known.
// Pure functions, times in server milliseconds (net.serverNow()), so they can be tested without a page.

export const MATCH_SECONDS = 180   // the match runs this long, unless the exit opens: then the end time decides

// Server time at which the match ends, once the exit is open. A page that reloads after the exit opened has no
// exitOpened event, so the end time comes from the exit's finalLeftMs in the match state. null before the exit opens.
export function finalAtFromExit(exit, serverNow) {
    if (!exit || !exit.open || typeof exit.finalLeftMs !== 'number') return null
    return serverNow + exit.finalLeftMs
}

// Seconds left. finalAt (server ms, or null) wins over the 3-minute clock. Null when the start is not known yet:
// the HUD shows '--:--' then, never a made-up time.
export function matchSecondsLeft({ startedAt, serverNow, finalAt }) {
    if (finalAt !== null && finalAt !== undefined) return Math.max(0, (finalAt - serverNow) / 1000)
    if (startedAt === null || startedAt === undefined) return null
    return Math.max(0, MATCH_SECONDS - (serverNow - startedAt) / 1000)
}
