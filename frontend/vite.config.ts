import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// The Python API runs on :8000. In development Vite forwards /api calls to it,
// so the browser talks to a single origin and no CORS setup is needed.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': { target: 'http://127.0.0.1:8000', changeOrigin: true },
    },
  },
})
