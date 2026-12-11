import { defineConfig } from 'vite'

const apiProxy = {
  target: 'http://127.0.0.1:' + (process.env.PORT || '4173'),
  // Keep the browser-facing host and port for the service's same-origin checks.
  changeOrigin: false,
}

export default defineConfig({
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: { '/api': apiProxy, '/mcp': apiProxy },
  },
})
