// src/joinLink.js — room codes, the shared link and the texts for join problems. No DOM, no network.
// The code travels in the URL fragment (https://site/#join=ABC123): browsers never send that part to a server.

// The same letters as CODE_ALPHABET in server/session.cjs: no I, O, 0, 1
export const CODE_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/

/** A typed or received code in capitals, or null when it cannot be a room code. */
export function cleanCode(text) {
    if (typeof text !== 'string' || text.length > 64) return null
    const code = text.trim().toUpperCase()
    return CODE_RE.test(code) ? code : null
}

/** location.hash -> null (not a join link), { code } or { code: null } (a join link with a damaged code). */
export function parseJoinHash(hash) {
    if (typeof hash !== 'string' || !hash.startsWith('#join=')) return null
    const code = hash.slice(6)
    return { code: code.length === 6 ? cleanCode(code) : null }
}

/** The link to share, from the page's own address. */
export const joinLink = (loc, code) => `${loc.origin}${loc.pathname}#join=${code}`

/** Pasted text: a whole link or a bare code (spaces and dashes are dropped). null: no code in it. */
export function codeFromText(text) {
    if (typeof text !== 'string') return null
    const link = text.match(/#join=([A-Za-z0-9]+)/)
    if (link) return cleanCode(link[1])
    return cleanCode(text.slice(0, 64).replace(/[\s-]/g, ''))
}

/** The server's short reasons in words a player can act on. Unknown messages are shown as they are. */
export function joinProblem(message, code = '') {
    const room = code ? `Room ${code}` : 'That room'
    switch (message) {
        case 'no such lobby': return `${room} was not found. Check the code or ask for a new link: a room closes when everyone has left it.`
        case 'lobby full': return `${room} is full. Ask the host to open another room, or host one yourself.`
        case 'match in progress': return `${room} is already playing. Press JOIN again when the match is over.`
        case 'too many attempts, wait a minute': return 'Too many wrong codes. Wait a minute, then press JOIN again.'
        case 'too many lobbies': return 'The server has no free rooms right now. Try again in a few minutes.'
        default: return String(message ?? 'Something went wrong. Try again.')
    }
}

/** Why START is off or what the room waits for. here: players connected, all: players in the list. */
export function startHint({ isHost, all, here }) {
    if (!isHost) return 'Waiting for the host to start the match.'
    if (all < 2) return 'Needs at least 2 players: share the link.'
    if (here < 2) return 'Waiting for the other players to come back (PLAY AGAIN).'
    return `${here} players are here. You can start.`
}

/** What to say while there is no connection. waitedMs: since the connection was missing. want: 'host', 'join' or null. */
export function waitText({ waitedMs, want = null, code = '', dropped = false }) {
    if (waitedMs < 2000) return want ? 'Connecting…' : ''
    const then = want === 'host' ? ' Your room opens automatically.' : want === 'join' ? ` You will join room ${code} automatically.` : ''
    if (waitedMs >= 75000) return `Still no answer from the server. Check your internet connection; the game keeps trying.${then}`
    if (dropped && waitedMs < 10000) return `Connection lost. Reconnecting…${then}`
    return `The server is waking up. This can take up to a minute.${then}`
}
