import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'

const backendTarget = process.env.BIO_HORROR_BACKEND || 'http://localhost:3001'

// On Vercel the page may only talk to the server named in vercel.json (Content-Security-Policy). When the
// variable names another one the game could not connect, so the build stops and the last good version stays up.
if (process.env.VERCEL) {
  const url = (process.env.VITE_BACKEND_URL || '').trim().replace(/\/+$/, '')
  const csp = JSON.parse(readFileSync(new URL('./vercel.json', import.meta.url), 'utf8')).headers
    .flatMap((h) => h.headers).find((h) => h.key === 'Content-Security-Policy').value
  const connect = csp.split(';').map((d) => d.trim().split(/\s+/)).find((d) => d[0] === 'connect-src')
  if (!connect.includes(url) || !connect.includes(url.replace(/^http/, 'ws'))) {
    throw new Error('VITE_BACKEND_URL is not the server allowed by connect-src in vercel.json: change them together (see .env.example)')
  }
}

export default defineConfig({
  root: '.',
  publicDir: 'public',
  server: {
    port: 5173,
    proxy: {
      '/socket.io': {
        target: backendTarget,
        ws: true,
        changeOrigin: true
      }
    }
  },
  build: {
    outDir: 'dist'
  }
})
