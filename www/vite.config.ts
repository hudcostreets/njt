import { readFileSync } from 'node:fs'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { pdsPlugin } from 'pnpm-dep-source/vite'
import { BRT_DATA } from './src/lib/brt'

/** The draft BRT lines at a fixed path under `/brt`, not in the bundle: read fresh in dev, copied into `dist/` */
function brtData(): Plugin {
  const src = new URL('../brt/lines.geojson', import.meta.url)
  return {
    name: 'brt-data',
    configureServer(server) {
      server.middlewares.use(BRT_DATA, (_req, res) => {
        res.setHeader('content-type', 'application/geo+json')
        res.end(readFileSync(src))
      })
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: BRT_DATA.slice(1), source: readFileSync(src) })
    },
  }
}

export default defineConfig({
  plugins: [react(), pdsPlugin(), brtData()],
  server: {
    port: 8466,
    host: true,
    allowedHosts: true,
    // `../corridors` and `../ridership` hold the map's data
    fs: { allow: ['..'] },
    // `pnpm dev:worker`: the API, reading the live R2 bucket
    proxy: { '/api': 'http://localhost:8467', '/og': 'http://localhost:8467' },
  },
})
