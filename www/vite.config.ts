import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { pdsPlugin } from 'pnpm-dep-source/vite'

export default defineConfig({
  plugins: [react(), pdsPlugin()],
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
