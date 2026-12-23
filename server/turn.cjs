// server/turn.cjs: short-lived logins for the voice relay (TURN), standard TURN REST scheme
// (coturn: use-auth-secret + static-auth-secret):
//   username   = the time the login ends, in Unix seconds
//   credential = base64(HMAC-SHA1(secret, username))
// The secret stays on the server. A login that leaks from a page stops working after LIFETIME_S.
//   TURN_URLS    comma-separated turn: or turns: addresses, e.g. turn:relay.example:3478,turns:relay.example:5349
//   TURN_SECRET  the secret shared with the TURN server
// Without both, there is no relay login and voice works with STUN and the socket relay.
'use strict'

const crypto = require('crypto')

const LIFETIME_S = 60 * 60        // well over a match (minutes); at most 2 hours by design
const ADDR_LIMIT = 40             // logins per address in one window: a full house of players that reload, not more
const ADDR_WINDOW_MS = 10 * 60 * 1000
const ADDR_MAX_ENTRIES = 10000    // hard cap on the address table

function turnConfig(env) {
    const urls = String(env.TURN_URLS || '').split(',').map((s) => s.trim()).filter((s) => /^turns?:[^\s/@]+$/i.test(s))
    const secret = String(env.TURN_SECRET || '')
    return urls.length && secret ? { urls, secret } : null
}

function turnLogin({ urls, secret }, nowMs) {
    const username = String(Math.floor(nowMs / 1000) + LIFETIME_S)
    const credential = crypto.createHmac('sha1', secret).update(username).digest('base64')
    return { urls, username, credential }
}

// Counts logins per address, so opening new connections does not give more of them
function createAddressLimit(limit = ADDR_LIMIT, windowMs = ADDR_WINDOW_MS, maxEntries = ADDR_MAX_ENTRIES) {
    const seen = new Map()   // address -> { count, since }, oldest first
    const allow = (addr, now) => {
        for (const [k, e] of seen) { if (now - e.since < windowMs) break; seen.delete(k) }
        let e = seen.get(addr)
        if (!e) {
            while (seen.size >= maxEntries) seen.delete(seen.keys().next().value)
            seen.set(addr, e = { count: 0, since: now })
        }
        if (e.count >= limit) return false
        e.count++
        return true
    }
    return { allow, size: () => seen.size }
}

module.exports = { turnConfig, turnLogin, createAddressLimit, LIFETIME_S, ADDR_LIMIT }
